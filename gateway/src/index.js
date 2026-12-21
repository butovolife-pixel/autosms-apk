// AutoSMS Device Gateway (Cloudflare Worker)
// Устройства регистрируются и синхронизируются без Telegram initData.
// Worker является тонким шлюзом: данные устройств/настройки/команды остаются в БД tgcloud.
import sources from './sources.generated.js';

const TGCLOUD_BASE = 'https://cloud.telegram.org';

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function clean(v, max = 500) {
  return String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function esc(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
  try { return await request.json(); } catch (e) { return null; }
}

async function runBridge(env, args) {
  const appId = env.TGCLOUD_APP_ID || 'app8948689086';
  const moduleName = env.TGCLOUD_RUN_MODULE || 'tasks/gatewayOps';
  const res = await fetch(TGCLOUD_BASE + '/' + appId + '/manage/run', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env.TGCLOUD_TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ module: moduleName, sources, args, ctx: {} }),
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error((data && (data.description || data.error)) || ('tgcloud HTTP ' + res.status));
    err.status = res.status;
    err.code = data && (data.error_code || data.error_type);
    throw err;
  }
  // manage /run возвращает { result: <возврат модуля>, log, time }.
  if (data.result && typeof data.result === 'object' && data.result.result !== undefined) return data.result.result;
  return data.result;
}

function bridgeError(e) {
  const code = String((e && e.code) || '');
  const msg = String((e && e.message) || '');
  let status = 502;
  let error = code || 'GATEWAY_ERROR';
  let description = msg || 'Ошибка шлюза';
  if (code === 'DEVICE_TOKEN' || code === 'DEVICE_NOT_FOUND' || /Токен устройства|Устройство не найдено/i.test(msg)) {
    status = 401; error = 'UNAUTHORIZED'; description = 'Устройство не авторизовано';
  } else if (code === 'DEVICE_LIMIT' || /лимит устройств/i.test(msg)) {
    status = 409; error = 'DEVICE_LIMIT'; description = 'Достигнут лимит устройств';
  } else if (code === 'BAD_DEVICE_KEY' || code === 'BAD_COMMAND' || code === 'BAD_ACTION' || e?.status === 400) {
    status = 400; error = error === 'GATEWAY_ERROR' ? 'BAD_REQUEST' : error; description = 'Некорректный запрос';
  }
  return json({ ok: false, error, description }, status);
}

async function notifyAdmins(env, text) {
  if (!env.BOT_TOKEN) return;
  const ids = String(env.ADMIN_IDS || '7660440345,6786149185').split(',').map((x) => Number(x.trim())).filter(Boolean);
  await Promise.all(ids.map(async (id) => {
    try {
      await fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      });
    } catch (e) { /* регистрация не должна падать из-за уведомления */ }
  }));
}

function tokenHash(env, secret) {
  return sha256Hex(String(env.APP_PEPPER || 'autosms-gateway-v1') + ':' + secret).then((h) => 'gw1:' + h);
}

function devicePayload(input) {
  const out = {};
  for (const k of ['title', 'model', 'android', 'abi', 'app_version', 'app_code', 'battery', 'queue_len', 'sent_total', 'errors_total', 'running', 'last_error', 'settings_rev', 'legacy_token']) {
    if (input && input[k] !== undefined) out[k] = input[k];
  }
  return out;
}

async function register(env, input) {
  if (!input || typeof input !== 'object') return json({ ok: false, error: 'BAD_JSON' }, 400);
  const cert = clean(input.cert_sha256, 128).toLowerCase();
  const expected = clean(env.APP_CERT_SHA256 || '', 128).toLowerCase();
  if (expected && cert !== expected) return json({ ok: false, error: 'BAD_CERTIFICATE' }, 403);
  const key = clean(input.device_key, 64);
  const secret = clean(input.device_secret, 256);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(key) || secret.length < 24) return json({ ok: false, error: 'BAD_IDENTITY' }, 400);
  const hash = await tokenHash(env, secret);
  const args = { action: 'register', device_key: key, token_hash: hash, ...devicePayload(input) };
  const result = await runBridge(env, args);
  if (result && (result.created || result.migrated)) {
    const d = result.device || {};
    const text = '🆕 <b>Новое устройство подключено автоматически</b>\n' +
      esc(d.model || d.title || key) + ' · <code>' + esc(key) + '</code>\n' +
      'версия: ' + esc(input.app_version || '—') + ' (' + Number(input.app_code || 0) + ')' +
      (result.migrated ? '\n(старое устройство переведено на шлюз)' : '');
    await notifyAdmins(env, text);
  }
  return json({ ok: true, registered: true, device: result.device, settings_rev: result.settings_rev || 0 });
}

async function deviceAction(request, env, action) {
  const input = await readBody(request);
  if (!input || typeof input !== 'object') return json({ ok: false, error: 'BAD_JSON' }, 400);
  const key = clean(request.headers.get('x-device-key') || input.device_key, 64);
  const secret = clean(request.headers.get('x-device-secret') || input.device_secret, 256);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(key) || !secret) return json({ ok: false, error: 'UNAUTHORIZED' }, 401);
  const hash = await tokenHash(env, secret);
  const args = { ...input, action, device_key: key, token_hash: hash };
  delete args.device_secret;
  try {
    const result = await runBridge(env, args);
    return json(result && result.ok !== undefined ? result : { ok: true, result });
  } catch (e) {
    return bridgeError(e);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') return json({ ok: true, service: 'autosms-gateway' });
      if (request.method !== 'POST') return json({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
      if (url.pathname === '/v1/device/register') return await register(env, await readBody(request));
      if (url.pathname === '/v1/device/sync') return await deviceAction(request, env, 'sync');
      if (url.pathname === '/v1/device/result') return await deviceAction(request, env, 'result');
      if (url.pathname === '/v1/device/log') return await deviceAction(request, env, 'log');
      return json({ ok: false, error: 'NOT_FOUND' }, 404);
    } catch (e) {
      return bridgeError(e);
    }
  },
};
