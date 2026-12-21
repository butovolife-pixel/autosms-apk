import { PANEL_URL, escapeHtml, fmtAgo, fmtDate } from './config.js';
import { effectiveSettings, listCommands, findDevice } from './store.js';
import { settingsSummary, settingsConflicts } from './settings.js';

function toggleRow(label, prefix, on) {
  if (on === null) {
    return [
      { text: label + ': вкл', callback_data: 'toggle:' + prefix + ':on' },
      { text: label + ': выкл', callback_data: 'toggle:' + prefix + ':off' },
    ];
  }
  return [{
    text: (on ? '🟢 ' : '🔴 ') + label + ': ' + (on ? 'вкл' : 'выкл'),
    callback_data: 'toggle:' + prefix + ':' + (on ? 'off' : 'on'),
  }];
}

function toggleRows(settings) {
  const smsOn = settings ? Boolean(settings.sms_enabled) : null;
  const msgOn = settings ? Boolean(settings.messenger_enabled) : null;
  return [
    toggleRow('SMS', 'sms', smsOn),
    toggleRow('Мессенджеры', 'messenger', msgOn),
  ];
}

export function mainKeyboard(settings = null) {
  return {
    inline_keyboard: [
      [{ text: '📊 Панель', web_app: { url: PANEL_URL } }],
      ...toggleRows(settings),
      [
        { text: '🟢 Включить', callback_data: 'all:on' },
        { text: '🔴 Выключить', callback_data: 'all:off' },
      ],
      [
        { text: '📋 Устройства', callback_data: 'list:devices' },
        { text: '🧾 Журнал', callback_data: 'list:logs' },
      ],
    ],
  };
}

export function deviceKeyboard(key, settings = null) {
  return {
    inline_keyboard: [
      [{ text: '📊 Открыть панель', web_app: { url: PANEL_URL } }],
      ...toggleRows(settings),
      [
        { text: '🟢 Вкл', callback_data: 'dev:on:' + key },
        { text: '🔴 Выкл', callback_data: 'dev:off:' + key },
        { text: '🔄 Статус', callback_data: 'dev:status:' + key },
      ],
      [
        { text: '🧾 Лог', callback_data: 'dev:full_log:' + key },
        { text: '⬆️ Обновить', callback_data: 'dev:check_update:' + key },
        { text: '🗑 Забыть', callback_data: 'dev:forget:' + key },
      ],
      [{ text: '← Все устройства', callback_data: 'list:devices' }],
    ],
  };
}

export function devicesKeyboard(devices) {
  const rows = devices.slice(0, 20).map((d) => {
    const title = String(d.title || d.model || d.key || '').slice(0, 28);
    return [{
      text: (d.online ? '🟢 ' : '⚪️ ') + title + ' · ' + d.key,
      callback_data: 'dev:show:' + d.key,
    }];
  });
  return { inline_keyboard: rows };
}

export async function deviceCard(key) {
  const d = await findDevice(key);
  if (!d) return null;
  const s = await effectiveSettings(d.key);
  const warnings = settingsConflicts(s);
  const cmds = await listCommands({ deviceKey: d.key, limit: 5 });
  const smsOn = Boolean(s.sms_enabled);
  const msgOn = Boolean(s.messenger_enabled);
  return [
    '<b>' + escapeHtml(d.title || d.model || d.key) + '</b>',
    'ключ: <code>' + escapeHtml(d.key) + '</code>',
    'модель: ' + escapeHtml(d.model || '—'),
    'Android: ' + escapeHtml(d.android || '—') + ' · ABI: ' + escapeHtml(d.abi || '—'),
    'версия: ' + escapeHtml(d.appVersion || '—') + ' (' + Number(d.appCode || 0) + ')',
    'состояние: ' + (d.online ? '🟢 онлайн' : '⚪️ офлайн') + ' · ' + (d.running ? 'рассылка включена' : 'рассылка выключена'),
    'SMS: ' + (smsOn ? '🟢 включены' : '🔴 выключены') + ' · мессенджеры: ' + (msgOn ? '🟢 включены' : '🔴 выключены'),
    'очередь: ' + Number(d.queueLen || 0) + ' · отправлено: ' + Number(d.sentTotal || 0) + ' · ошибок: ' + Number(d.errorsTotal || 0),
    'последний контакт: ' + fmtAgo(d.lastSeen) + ' (' + fmtDate(d.lastSeen) + ')',
    d.lastError ? 'последняя ошибка: ' + escapeHtml(d.lastError) : '',
    '',
    '<b>Настройки</b>',
    escapeHtml(settingsSummary(s)),
    warnings.length ? '<b>⚠️ Предупреждения</b>' : '',
    ...warnings.map((w) => '• ' + escapeHtml(w)),
    '',
    '<b>Последние команды</b>',
    cmds.length
      ? cmds.map((c) => '#' + c.id + ' ' + escapeHtml(c.command) + ' — ' + escapeHtml(c.status) + (c.result ? ' · ' + escapeHtml(c.result).slice(0, 80) : '')).join('\n')
      : 'нет',
  ].filter(Boolean).join('\n');
}
