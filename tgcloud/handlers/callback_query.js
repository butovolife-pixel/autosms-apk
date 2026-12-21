import { answerCallbackQuery, editMessageText, sendMessage } from '../lib/botapi.js';
import { isAdmin, escapeHtml, fmtDate, sanitizeText } from '../lib/config.js';
import {
  listDevicesWithSettings, findDevice, listLogs, createCommands, deleteDevice, latestVersion, effectiveSettings,
} from '../lib/store.js';
import { deviceCard, deviceKeyboard, devicesKeyboard, mainKeyboard } from '../lib/views.js';
import { settingsSummary, settingsConflicts } from '../lib/settings.js';
import { parseOnOff, setGlobalToggle, setGlobalRunning } from '../lib/toggles.js';

async function answer(id, text = '') {
  try {
    await answerCallbackQuery({ callback_query_id: id, text: sanitizeText(text, 180) });
  } catch (e) {
    // callback мог устареть — не критично
  }
}

async function editOrSend(query, text, keyboard) {
  const msg = query.message;
  if (msg?.chat?.id && msg?.message_id) {
    try {
      await editMessageText({
        chat_id: msg.chat.id,
        message_id: msg.message_id,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: keyboard,
      });
      return;
    } catch (e) {
      // сообщение могли удалить — отправим новое
    }
  }
  if (msg?.chat?.id) {
    await sendMessage({
      chat_id: msg.chat.id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: keyboard,
    });
  }
}

export default async function (query, ctx) {
  const id = query?.id;
  const fromId = query?.from?.id;
  const data = String(query?.data || '');
  if (!id || !fromId) return;
  if (!(await isAdmin(fromId))) {
    await answer(id, 'Доступ закрыт');
    return;
  }
  const by = 'bot:' + fromId;

  const parts = data.split(':');
  const kind = parts[0] || '';
  const action = parts[1] || '';
  const key = parts.slice(2).join(':');

  try {
    if (kind === 'toggle') {
      const which = action;
      const want = parseOnOff(key);
      if (!['sms', 'messenger'].includes(which) || want === null) {
        await answer(id, 'Неизвестное действие');
        return;
      }
      const res = await setGlobalToggle(which, want, by);
      if (!res) {
        await answer(id, 'Не удалось изменить настройку');
        return;
      }
      const label = which === 'sms' ? 'SMS' : 'Мессенджеры';
      await answer(id, label + (want ? ' включены' : ' выключены'));
      const text = [
        (want ? '✅ ' : '⛔️ ') + label + ': ' + (want ? 'включены' : 'выключены'),
        'Команда set_settings отправлена на ' + res.count + ' устройств.',
        '',
        escapeHtml(settingsSummary(res.settings)),
        res.warnings.length ? '\n⚠️ <b>Предупреждения</b>\n' + res.warnings.map((w) => '• ' + escapeHtml(w)).join('\n') : '',
      ].filter(Boolean).join('\n');
      await editOrSend(query, text, mainKeyboard(res.settings));
      return;
    }

    if (kind === 'all') {
      const command = action === 'on' ? 'on' : action === 'off' ? 'off' : '';
      if (!command) {
        await answer(id, 'Неизвестное действие');
        return;
      }
      const res = await setGlobalRunning(command === 'on', by);
      await answer(id, (command === 'on' ? 'Включено: ' : 'Выключено: ') + res.count);
      const text = [
        (command === 'on' ? '🟢 Команда «включить» отправлена на ' : '🔴 Команда «выключить» отправлена на ') + res.count + ' устройств.',
        'Глобальная настройка «рассылка»: ' + (res.settings.running ? 'включена' : 'выключена'),
        '',
        escapeHtml(settingsSummary(res.settings)),
      ].join('\n');
      await editOrSend(query, text, mainKeyboard(res.settings));
      return;
    }

    if (kind === 'list' && action === 'devices') {
      const all = await listDevicesWithSettings(200);
      const s = await effectiveSettings('');
      await answer(id);
      if (!all.length) {
        await editOrSend(query, 'Устройств пока нет.', mainKeyboard(s));
        return;
      }
      await editOrSend(query, '📱 <b>Устройства: ' + all.length + '</b>\nSMS✓/✗ и мес✓/✗ — эффективные тумблеры. Выберите устройство:', devicesKeyboard(all));
      return;
    }

    if (kind === 'list' && action === 'logs') {
      const rows = await listLogs({ limit: 20 });
      const s = await effectiveSettings('');
      const body = rows.length
        ? rows.map((r) => [
            fmtDate(r.createdAt),
            r.deviceKey ? '[' + r.deviceKey + ']' : '',
            r.action || '',
            r.result || '',
            r.phone || '',
            r.channel || '',
            (r.message || '').slice(0, 120),
          ].filter(Boolean).join(' · ')).join('\n')
        : 'Журнал пуст.';
      await answer(id);
      await editOrSend(query, '🧾 <b>Последние записи</b>\n<pre>' + escapeHtml(body) + '</pre>', mainKeyboard(s));
      return;
    }

    if (kind === 'dev') {
      const device = await findDevice(key);
      if (!device) {
        await answer(id, 'Устройство не найдено');
        return;
      }
      const s = await effectiveSettings('');
      if (action === 'show') {
        const card = await deviceCard(device.key);
        await answer(id);
        await editOrSend(query, card, deviceKeyboard(device.key, s));
        return;
      }
      if (action === 'forget') {
        await answer(id, 'Удаляю устройство');
        await deleteDevice(device.key);
        await editOrSend(query, '🗑 Устройство <code>' + escapeHtml(device.key) + '</code> удалено из парка.', mainKeyboard(s));
        return;
      }
      if (['on', 'off', 'status', 'full_log', 'check_update', 'cleanup'].includes(action)) {
        const created = await createCommands([device.key], action, {}, by);
        await answer(id, 'Команда ' + action + ' поставлена');
        const card = await deviceCard(device.key);
        await editOrSend(query, card + '\n\n✅ Команда «' + action + '» поставлена (' + created.count + ').', deviceKeyboard(device.key, s));
        return;
      }
      await answer(id, 'Неизвестное действие');
      return;
    }

    if (kind === 'pushver') {
      const code = Number(action);
      const v = await latestVersion();
      if (!v || v.versionCode !== code) {
        await answer(id, 'Версия не найдена');
        return;
      }
      if (!v.url) {
        await answer(id, 'У версии нет https-ссылки');
        await sendMessage({
          chat_id: query.message?.chat?.id,
          text: 'У версии ' + escapeHtml(v.versionName) + ' нет ссылки на APK. Опубликуйте файл в панели и укажите URL.',
        }).catch(() => {});
        return;
      }
      const created = await createCommands(['*'], 'install_version', {
        version_code: v.versionCode,
        version_name: v.versionName,
        url: v.url,
        file_id: v.fileId,
        sha256: v.sha256 || '',
        mandatory: v.mandatory,
      }, by);
      const s = await effectiveSettings('');
      await answer(id, 'Разослано: ' + created.count);
      await editOrSend(query,
        '⬆️ Команда обновления до ' + escapeHtml(v.versionName) + ' разослана на ' + created.count + ' устройств.' +
        (v.sha256 ? '\nSHA-256: <code>' + escapeHtml(v.sha256) + '</code>' : ''),
        mainKeyboard(s));
      return;
    }

    await answer(id, 'Неизвестная кнопка');
  } catch (e) {
    console.error('callback handler', e?.description || e?.message || e);
    await answer(id, 'Ошибка: ' + sanitizeText(e?.description || e?.message || String(e), 150));
  }
}
