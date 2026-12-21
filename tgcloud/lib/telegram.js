import { sendMessage } from './botapi.js';
import { adminIds, escapeHtml, PANEL_URL } from './config.js';

export function panelKeyboard(extraRows = []) {
  return {
    inline_keyboard: [
      [{ text: '📊 Открыть панель', web_app: { url: PANEL_URL } }],
      ...extraRows,
    ],
  };
}

export async function sendTo(chatId, text, replyMarkup) {
  const payload = {
    chat_id: chatId,
    text: String(text ?? '').slice(0, 4000),
    disable_web_page_preview: true,
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  try {
    await sendMessage(payload);
    return true;
  } catch (e) {
    console.error('sendTo failed', chatId, e?.description || e?.message || e);
    return false;
  }
}

export async function notifyAdmins(text, replyMarkup) {
  const ids = await adminIds();
  const sent = [];
  for (const id of ids) {
    if (await sendTo(id, text, replyMarkup)) sent.push(id);
  }
  return sent;
}

export function deviceLine(device) {
  const online = device.online ? '🟢' : '⚪️';
  const run = device.running ? 'работает' : 'стоп';
  return (
    online + ' <b>' + escapeHtml(device.title || device.model || device.key) + '</b>\n' +
    '   ' + escapeHtml(device.model || '—') + ' · Android ' + escapeHtml(device.android || '—') + '\n' +
    '   версия ' + escapeHtml(device.appVersion || '—') + ' · ' + run + ' · очередь ' + Number(device.queueLen || 0) + '\n' +
    '   ' + escapeHtml(device.key)
  );
}

export function helpText() {
  return [
    '🤖 <b>АвтоSMS — сервер управления</b>',
    '',
    'Бот работает 24/7 на сервере, компьютер можно выключать.',
    '',
    '<b>Команды</b>',
    '/panel — открыть мини-приложение (панель)',
    '/status — сводка по парку',
    '/devices — устройства',
    '/device &lt;ключ&gt; — карточка устройства',
    '/logs — последние записи журнала',
    '/devicelog &lt;ключ&gt; — журнал устройства',
    '/apk — получить последний APK файлом',
    '/update — последняя версия APK и рассылка обновления',
    '/on — включить рассылку на всех',
    '/off — выключить рассылку на всех',
    '/sms on|off|status — SMS после звонка и в массовой рассылке',
    '/messenger on|off|status — мессенджеры после звонка',
    '/settings — текущие настройки и предупреждения',
    '/broadcast &lt;текст&gt; — текст массовой рассылки',
    '/rename &lt;ключ&gt; &lt;имя&gt; — переименовать устройство',
    '/beep [ключ] [1–5] — звуковой сигнал (то же /identify)',
    '/identify [ключ] [1–5] — найти устройство звуком',
    '',
    'Пришлите APK — бот сохранит версию и предложит разослать обновление.',
  ].join('\n');
}
