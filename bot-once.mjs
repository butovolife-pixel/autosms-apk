// GitHub Actions bot runner: long-poll-independent, every 5 minutes.
const BOT = process.env.TG_BOT_TOKEN;
const CLOUD = process.env.TGCLOUD_TOKEN;
const APP = 'app8948689086';
const TG = 'https://api.telegram.org/bot' + BOT;
const CLOUD_BASE = 'https://cloud.telegram.org/' + APP + '/manage';

let sourcesCache = null;

async function sources() {
  if (sourcesCache) return sourcesCache;
  const res = await fetch(CLOUD_BASE + '/get', {
    headers: { Authorization: 'Bearer ' + CLOUD },
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.description || 'get failed');
  sourcesCache = data.result.canonical_modules;
  return sourcesCache;
}

async function runModule(module, payload, ctx) {
  const src = await sources();
  const res = await fetch(CLOUD_BASE + '/run', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CLOUD, 'Content-Type': 'application/json' },
    body: JSON.stringify({ module, sources: src, args: payload, ctx }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.description || 'run failed');
  return data.result;
}

async function main() {
  if (!BOT || !CLOUD) {
    console.error('missing secrets');
    process.exit(1);
  }
  const updRes = await fetch(TG + '/getUpdates?timeout=0&limit=50&offset=0');
  const upd = await updRes.json();
  if (!upd.ok) {
    console.error('getUpdates:', upd.description);
    process.exit(1);
  }
  const updates = upd.result || [];
  if (!updates.length) return;

  let maxId = 0;
  let ok = 0;
  let failed = 0;
  for (const u of updates) {
    if (typeof u.update_id === 'number' && u.update_id > maxId) maxId = u.update_id;
    try {
      if (u.message) {
        await runModule('handlers/message', u.message, { update: u });
        ok++;
      } else if (u.callback_query) {
        await runModule('handlers/callback_query', u.callback_query, { update: u });
        ok++;
      }
    } catch (e) {
      failed++;
      console.error('update ' + u.update_id + ':', e.message);
    }
  }
  // Confirm the batch so the next run sees only new updates.
  await fetch(TG + '/getUpdates?timeout=0&limit=1&offset=' + (maxId + 1));
  console.log('processed ' + ok + ', failed ' + failed + ', confirmed through ' + maxId);
}

main().catch((e) => {
  console.error('fatal:', e.message);
  process.exit(1);
});
