import { overview, listDevices } from '../lib/store.js';
import { notifyAdmins } from '../lib/telegram.js';
import { escapeHtml, fmtAgo, PANEL_URL } from '../lib/config.js';

// Утренняя сводка по парку (09:00 МСК = 06:00 UTC).
export default async function (input, ctx) {
  const o = await overview();
  const devices = await listDevices(500);
  const offline = devices.filter((d) => !d.online).slice(0, 15);
  const lines = [
    '☀️ <b>Сводка AutoSMS за сутки</b>',
    '',
    'устройств: ' + o.devices + ' · онлайн: ' + o.online + ' · офлайн: ' + o.offline,
    'очередь: ' + o.queued + ' · отправлено: ' + o.sent + ' · ошибок: ' + o.errors,
    'команд в работе: ' + o.pendingCommands,
    'версия: ' + (o.latestVersion ? escapeHtml(o.latestVersion.versionName) + ' (' + o.latestVersion.versionCode + ')' : 'не опубликована'),
  ];
  if (offline.length) {
    lines.push('', '<b>Нет связи</b>');
    for (const d of offline) {
      lines.push('• ' + escapeHtml(d.title || d.model || d.key) + ' — ' + fmtAgo(d.lastSeen));
    }
  }
  if (o.errors > 0) lines.push('', '⚠️ Ошибок на устройствах: ' + o.errors + '. Откройте журнал в панели.');
  await notifyAdmins(lines.join('\n'), {
    inline_keyboard: [[{ text: '📊 Открыть панель', web_app: { url: PANEL_URL } }]],
  });
}
