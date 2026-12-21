import { getMeta, upsertMeta } from '../lib/store.js';
import { getUpdates, sendMessage, setChatMenuButton } from '../lib/botapi.js';
import { PANEL_URL } from '../lib/config.js';
import messageHandler from '../handlers/message.js';
import callbackHandler from '../handlers/callback_query.js';

/**
 * Резервный polling, пока платформа не перепривязала webhook.
 * Запускается раз в минуту. Как только webhook снова заработает, getUpdates
 * вернёт 409 — задача просто залогирует это и ничего не сделает.
 */
export default async function (input, ctx) {
  // Кнопка меню «Панель» — один раз.
  try {
    if (!(await getMeta('menu_button_set'))) {
      await setChatMenuButton({
        menu_button: { type: 'web_app', text: 'Панель', web_app: { url: PANEL_URL } },
      });
      await upsertMeta('menu_button_set', '1');
    }
  } catch (e) {
    console.error('menu button:', e?.description || e?.message || e);
  }

  const savedOffset = await getMeta('tg_offset');
  const offset = savedOffset == null ? 0 : Number(savedOffset) || 0;
  let updates;
  try {
    updates = await getUpdates({ timeout: 0, limit: 100, offset });
  } catch (e) {
    console.error('getUpdates:', e?.description || e?.message || e);
    return;
  }
  if (!Array.isArray(updates) || !updates.length) return;

  let maxId = offset;
  for (const upd of updates) {
    if (typeof upd.update_id === 'number' && upd.update_id >= maxId) maxId = upd.update_id + 1;
  }

  // Первый запуск: не переигрываем старые /start пачкой. Отвечаем один раз
  // на последнее сообщение и запоминаем хвост очереди.
  if (savedOffset == null) {
    await upsertMeta('tg_offset', String(maxId));
    const last = updates[updates.length - 1];
    const msg = last.message;
    if (msg?.chat?.id && String(msg.text || '').startsWith('/start')) {
      try {
        await sendMessage({
          chat_id: msg.chat.id,
          text: [
            '🤖 <b>АвтоSMS на связи</b>',
            '',
            'Сервер работает 24/7, компьютер можно выключать.',
            'Откройте панель кнопкой ниже или командами:',
            '/status — сводка по парку',
            '/devices — устройства',
            '/logs — журнал',
            '/update — версия APK',
            '/on и /off — рассылка на всех',
            '/settings — настройки',
            '/broadcast &lt;текст&gt; — текст массовой рассылки',
            '',
            'Пришлите APK — сохраню версию и предложу разослать обновление.',
          ].join('\n'),
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '📊 Открыть панель', web_app: { url: PANEL_URL } }]] },
        });
      } catch (e) {
        console.error('welcome:', e?.description || e?.message || e);
      }
    }
    return;
  }

  for (const upd of updates) {
    try {
      if (upd.message) {
        await messageHandler(upd.message, { update: upd });
      } else if (upd.callback_query) {
        await callbackHandler(upd.callback_query, { update: upd });
      }
    } catch (e) {
      console.error('update ' + upd.update_id + ':', e?.description || e?.message || e);
    }
  }
  await upsertMeta('tg_offset', String(maxId));
}
