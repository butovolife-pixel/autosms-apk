// GitHub Actions bot runner: длинный long-poll (по умолчанию ~5.5 ч) в одном job.
// Работает 24/7: tgcloud task dispatchBot каждые 5 минут держит в очереди следующий
// запуск (concurrency group), а cron */15 — резерв. Как только текущий job завершается,
// следующий стартует сразу; обновления Telegram обрабатываются в реальном времени.
// Secrets: TG_BOT_TOKEN (Telegram bot token), TGCLOUD_TOKEN (tgcloud manage token).
// Никакие токены не печатаются в лог.
const BOT = process.env.TG_BOT_TOKEN;
const CLOUD = process.env.TGCLOUD_TOKEN;
const APP = 'app8948689086';
const PANEL_URL = 'https://app8948689086.tgcloud.ai/';
const TG = 'https://api.telegram.org/bot' + BOT;
const CLOUD_BASE = 'https://cloud.telegram.org/' + APP + '/manage';

const RUN_BUDGET_MS = Number(process.env.RUN_BUDGET_MS || (5.5 * 60 * 60 * 1000)); // 5.5 ч < 6 ч лимита GitHub Actions
const POLL_TIMEOUT_SEC = 25;        // getUpdates timeout
const POLL_HTTP_TIMEOUT_MS = 35000; // > timeout + запас
const SOURCES_TTL_MS = 60_000;      // перечитывать код из tgcloud раз в минуту (обновления деплоя подхватываются без рестарта)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BOT_COMMANDS = [
  { command: 'panel', description: 'Открыть панель управления' },
  { command: 'status', description: 'Сводка по парку устройств' },
  { command: 'devices', description: 'Список устройств' },
  { command: 'device', description: 'Карточка устройства: /device <ключ>' },
  { command: 'settings', description: 'Текущие настройки и предупреждения' },
  { command: 'sms', description: 'SMS: /sms on|off|status' },
  { command: 'messenger', description: 'Мессенджеры: /messenger on|off|status' },
  { command: 'on', description: 'Включить рассылку на всех устройствах' },
  { command: 'off', description: 'Выключить рассылку на всех устройствах' },
  { command: 'update', description: 'Последняя версия APK' },
  { command: 'apk', description: 'Получить APK файлом' },
  { command: 'logs', description: 'Последние записи журнала' },
  { command: 'devicelog', description: 'Журнал устройства: /devicelog <ключ>' },
  { command: 'broadcast', description: 'Текст массовой рассылки: /broadcast <текст>' },
  { command: 'rename', description: 'Переименовать устройство' },
  { command: 'beep', description: 'Звуковой сигнал устройству' },
  { command: 'identify', description: 'Найти устройство звуком' },
  { command: 'start', description: 'Помощь и подключение' },
  { command: 'help', description: 'Список команд' },
];

async function request(url, options = {}, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
      if (res.ok || res.status < 500) return res;
      last = new Error('HTTP ' + res.status);
    } catch (e) {
      last = new Error('network ' + (e?.name || 'error'));
    }
    if (i < attempts - 1) await sleep(1000 + i * 2000);
  }
  throw last || new Error('request failed');
}

// Telegram Bot API: ошибки без URL/токена в тексте.
async function tgCall(method, params = {}, timeoutMs = 20000) {
  let res;
  try {
    res = await fetch(TG + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const err = new Error('telegram ' + method + ': network ' + (e?.name || 'error'));
    err.network = true;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!data || !data.ok) {
    const err = new Error((data && data.description) || ('telegram ' + method + ': HTTP ' + res.status));
    err.code = (data && data.error_code) || res.status;
    err.httpStatus = res.status;
    throw err;
  }
  return data.result;
}

// Однократная (best-effort) настройка команд и кнопки меню за запуск.
async function setupOnce() {
  try {
    await tgCall('setMyCommands', { commands: BOT_COMMANDS });
    console.log('setMyCommands: ok (' + BOT_COMMANDS.length + ')');
  } catch (e) {
    console.warn('setMyCommands failed: ' + (e.code || '') + ' ' + e.message);
  }
  try {
    await tgCall('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Панель', web_app: { url: PANEL_URL } },
    });
    console.log('setChatMenuButton: ok');
  } catch (e) {
    console.warn('setChatMenuButton failed: ' + (e.code || '') + ' ' + e.message);
  }
}

let sourcesCache = null;
let sourcesAt = 0;

async function sources() {
  if (sourcesCache && Date.now() - sourcesAt < SOURCES_TTL_MS) return sourcesCache;
  const res = await request(CLOUD_BASE + '/get', {
    headers: { Authorization: 'Bearer ' + CLOUD },
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.description || 'get failed');
  sourcesCache = data.result.canonical_modules;
  sourcesAt = Date.now();
  return sourcesCache;
}

async function runModule(module, payload, ctx) {
  const src = await sources();
  const res = await request(CLOUD_BASE + '/run', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CLOUD, 'Content-Type': 'application/json' },
    body: JSON.stringify({ module, sources: src, args: payload, ctx }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.description || 'run failed');
  return data.result;
}

function isFatalPollError(e) {
  const code = Number(e?.code);
  // 409 = установлен webhook или другой getUpdates; 401/403/404 = токен/бот.
  return code === 409 || code === 401 || code === 403 || code === 404;
}

async function main() {
  if (!BOT || !CLOUD) {
    console.error('missing secrets: TG_BOT_TOKEN / TGCLOUD_TOKEN');
    process.exit(1);
  }
  const startedAt = Date.now();
  await setupOnce();

  let offset = 0;
  let processed = 0;
  let failed = 0;

  while (Date.now() - startedAt < RUN_BUDGET_MS) {
    const callStart = Date.now();
    let updates;
    try {
      updates = await tgCall('getUpdates', { timeout: POLL_TIMEOUT_SEC, limit: 100, offset }, POLL_HTTP_TIMEOUT_MS);
    } catch (e) {
      if (isFatalPollError(e)) {
        console.error('getUpdates остановлен: ' + (e.code || '') + ' ' + e.message + ' — выходим без цикла');
        return;
      }
      console.warn('getUpdates error: ' + (e.code || '') + ' ' + e.message);
      if (Date.now() - startedAt + 3000 >= RUN_BUDGET_MS) break;
      await sleep(3000);
      continue;
    }
    if (!Array.isArray(updates) || !updates.length) {
      // long-poll обычно возвращается через timeout; если пришло сразу — не долбим API
      if (Date.now() - callStart < 1000) await sleep(1000);
      continue;
    }

    updates.sort((a, b) => Number(a.update_id) - Number(b.update_id));
    let failedUpdate = null;
    for (const u of updates) {
      const id = Number(u.update_id);
      if (Number.isFinite(id) && id < offset) continue;
      try {
        if (u.message) {
          await runModule('handlers/message', u.message, { update: u });
        } else if (u.callback_query) {
          await runModule('handlers/callback_query', u.callback_query, { update: u });
        }
        processed++;
        if (Number.isFinite(id)) offset = Math.max(offset, id + 1);
      } catch (e) {
        failed++;
        failedUpdate = u;
        // НЕ подтверждаем упавший апдейт: offset = его id (все предыдущие, < id, будут подтверждены).
        if (Number.isFinite(id)) offset = Math.max(offset, id);
        console.error('update ' + u.update_id + ' failed: ' + (e?.message || e));
        break;
      }
    }

    if (failedUpdate) {
      // Подтверждаем предыдущие апдейты и оставляем упавший в очереди; не крутим его до конца запуска.
      try {
        await tgCall('getUpdates', { timeout: 0, limit: 1, offset }, 15000);
      } catch (e) {
        console.warn('confirm previous failed: ' + (e?.message || e));
      }
      console.log('stopped on failed update ' + failedUpdate.update_id + '; processed=' + processed + ', failed=' + failed);
      return;
    }
    // Успешная пачка: offset = maxId + 1. Следующий getUpdates (или финальное подтверждение) подтвердит её.
  }

  // Финальное подтверждение обработанных апдейтов (offset = last ok + 1), чтобы не переигрывать их.
  try {
    await tgCall('getUpdates', { timeout: 0, limit: 1, offset }, 15000);
  } catch (e) {
    console.warn('final confirm failed: ' + (e?.message || e));
  }
  console.log('done: processed=' + processed + ', failed=' + failed + ', offset=' + offset + ', elapsed=' + Math.round((Date.now() - startedAt) / 1000) + 's');
}

main().catch((e) => {
  console.error('fatal: ' + (e?.message || e));
  process.exit(1);
});
