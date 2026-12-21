import { sendMessage, sendDocument } from '../lib/botapi.js';
import {
  isAdmin, adminIds, escapeHtml, fmtDate, parseVersion, PANEL_URL, PROVISION_URL,
  sanitizeKey, sanitizeText,
} from '../lib/config.js';
import {
  overview, listDevicesWithSettings, listLogs, createCommands, addVersion, latestVersion,
  effectiveSettings, saveSettings, renameDevice, upsertDevice, findDevice,
} from '../lib/store.js';
import { helpText } from '../lib/telegram.js';
import { mainKeyboard, deviceKeyboard, deviceCard, devicesKeyboard } from '../lib/views.js';
import { normalizePatch, settingsSummary, settingsConflicts } from '../lib/settings.js';
import { parseOnOff, setGlobalToggle, setGlobalRunning } from '../lib/toggles.js';

function isApk(message) {
  const doc = message?.document;
  if (!doc) return null;
  const name = String(doc.file_name || '').toLowerCase();
  if (name.endsWith('.apk')) return doc;
  return null;
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  return (Math.round(n / 1024 / 1024 * 10) / 10) + ' МБ';
}

async function settingsBlock(title = '⚙️ <b>Текущие настройки</b>') {
  const s = await effectiveSettings('');
  const warnings = settingsConflicts(s);
  const text = title + '\n' + escapeHtml(settingsSummary(s)) +
    (warnings.length ? '\n\n⚠️ <b>Предупреждения</b>\n' + warnings.map((w) => '• ' + escapeHtml(w)).join('\n') : '');
  return { s, warnings, text };
}

export default async function (message, ctx) {
  const chatId = message?.chat?.id;
  const fromId = message?.from?.id;
  if (!chatId || !fromId) return;

  if (!(await isAdmin(fromId))) {
    await sendMessage({
      chat_id: chatId,
      text: 'Доступ закрыт. Этот бот управляет парком устройств и доступен только администраторам.',
    }).catch(() => {});
    return;
  }
  const by = 'bot:' + fromId;

  const doc = isApk(message);
  if (doc) {
    const name = String(doc.file_name || 'update.apk');
    const parsed = parseVersion(name);
    if (!parsed.versionCode) {
      await sendMessage({
        chat_id: chatId,
        text: 'Не понял версию из имени файла. Назовите APK как Avtosms-1.64.0-109.apk.',
      }).catch(() => {});
      return;
    }
    const caption = sanitizeText(message.caption || '', 1000);
    const urlMatch = caption.match(/https?:\/\/[^\s]+/);
    const shaMatch = caption.match(/\b[a-fA-F0-9]{64}\b/);
    if (urlMatch && !shaMatch) {
      await sendMessage({
        chat_id: chatId,
        text: '⚠️ В подписи есть ссылка, но нет SHA-256 APK. Пришлите файл ещё раз с подписью, где указаны и https-ссылка, и 64 hex-символа SHA-256 — без этого устройства не смогут проверить целостность обновления.',
      }).catch(() => {});
      return;
    }
    const version = await addVersion({
      version_code: parsed.versionCode,
      version_name: parsed.versionName,
      file_id: doc.file_id,
      size: doc.file_size || 0,
      notes: caption,
      url: urlMatch ? urlMatch[0] : '',
      sha256: shaMatch ? shaMatch[0].toLowerCase() : '',
    }, by);
    // Автоматическая рассылка обновления: как только APK загружен в бота и у версии
    // есть ссылка для скачивания, все устройства получают команду install_version.
    let pushed = null;
    if (version.url) {
      pushed = await createCommands(['*'], 'install_version', {
        version_code: version.versionCode,
        version_name: version.versionName,
        url: version.url,
        file_id: version.fileId,
        sha256: version.sha256 || '',
        mandatory: version.mandatory,
      }, by);
    }
    const sizeText = formatSize(doc.file_size || 0);
    const summaryText = [
      '🚀 <b>Вышла новая версия AutoSMS ' + escapeHtml(version.versionName) + '</b> (код ' + version.versionCode + ')',
      sizeText ? 'размер: ' + sizeText : '',
      version.sha256 ? 'SHA-256: <code>' + escapeHtml(version.sha256) + '</code>' : '',
      version.url ? 'ссылка: ' + escapeHtml(version.url) : 'ссылка для устройств не задана — укажите https://… в подписи к файлу',
      pushed ? 'команда обновления разослана на ' + pushed.count + ' устройств — приложение обновится автоматически' : '',
      version.url ? '' : 'Без https-ссылки автообновление недоступно.',
    ].filter(Boolean).join('\n');
    await sendMessage({
      chat_id: chatId,
      text: summaryText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          ...(version.url ? [[{ text: '⬆️ Разослать повторно', callback_data: 'pushver:' + version.versionCode }]] : []),
          [{ text: '📊 Панель', web_app: { url: PANEL_URL } }],
        ],
      },
    }).catch(() => {});
    // Уведомляем остальных администраторов о новой версии.
    try {
      for (const adminId of await adminIds()) {
        if (String(adminId) === String(chatId)) continue;
        await sendMessage({
          chat_id: adminId,
          text: summaryText,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [[{ text: '📊 Панель', web_app: { url: PANEL_URL } }]] },
        }).catch(() => {});
      }
    } catch (e) {
      console.error('notify admins', e?.message || e);
    }
    return;
  }

  const text = String(message.text || '').trim();
  if (!text) return;
  const [rawCmd, ...rest] = text.split(/\s+/);
  const cmd = rawCmd.toLowerCase().split('@')[0];
  const arg = rest.join(' ').trim();
  const current = await effectiveSettings('');

  try {
    switch (cmd) {
      case '/start':
      case '/help': {
        // Deep link из APK: /start dev_<device_key> — так бот узнаёт,
        // что программа запустилась на конкретном телефоне.
        if (arg.startsWith('connect')) {
          const rawConnect = arg.startsWith('connect_') ? arg.slice(8).trim() : '';
          const connectKey = sanitizeKey(rawConnect);
          if (arg.startsWith('connect_') && !connectKey) {
            await sendMessage({
              chat_id: chatId,
              text: 'Некорректный ключ устройства в ссылке подключения. Откройте приложение и нажмите «Подключить» ещё раз.',
              reply_markup: mainKeyboard(current),
            });
            return;
          }
          if (connectKey) {
            try {
              await upsertDevice({
                device_key: connectKey,
                title: 'Новое устройство ' + connectKey,
                model: '',
                android: '',
                app_version: '',
                app_code: 0,
                running: false,
              });
            } catch (e) {
              // уже есть — не мешает подключению
            }
          }
          await sendMessage({
            chat_id: chatId,
            text: '🔗 Нажмите кнопку ниже — приложение получит доступ к панели и появится в списке устройств.',
            reply_markup: { inline_keyboard: [[{ text: 'Подключить устройство', web_app: { url: PROVISION_URL } }]] },
          });
          return;
        }
        if (arg.startsWith('dev_')) {
          const startKey = sanitizeKey(arg.slice(4).trim());
          if (!startKey) {
            await sendMessage({
              chat_id: chatId,
              text: 'Некорректный ключ устройства в ссылке. Откройте приложение и нажмите «Подключить» ещё раз.',
              reply_markup: mainKeyboard(current),
            });
            return;
          }
          try {
            const existing = await findDevice(startKey);
            let created = false;
            if (!existing) {
              const r = await upsertDevice({
                device_key: startKey,
                title: 'Новое устройство ' + startKey,
                model: '',
                android: '',
                app_version: '',
                app_code: 0,
                running: false,
              });
              created = Boolean(r.created);
            }
            await sendMessage({
              chat_id: chatId,
              text: created
                ? '📱 Устройство добавлено в панель: <code>' + escapeHtml(startKey) + '</code>\nПереименуйте его в панели или командой /rename.'
                : '📱 Устройство <code>' + escapeHtml(startKey) + '</code> уже в панели.',
              parse_mode: 'HTML',
              reply_markup: mainKeyboard(current),
            });
            return;
          } catch (e) {
            await sendMessage({
              chat_id: chatId,
              text: 'Не удалось добавить устройство: ' + sanitizeText(e?.message || String(e), 200),
            });
            return;
          }
        }
        await sendMessage({ chat_id: chatId, text: helpText(), parse_mode: 'HTML', reply_markup: mainKeyboard(current) });
        return;
      }

      case '/panel':
        await sendMessage({
          chat_id: chatId,
          text: 'Панель управления парком. Открывается внутри Telegram, работает 24/7.',
          reply_markup: { inline_keyboard: [[{ text: '📊 Открыть панель', web_app: { url: PANEL_URL } }]] },
        });
        return;

      case '/status': {
        const o = await overview();
        const warnings = settingsConflicts(o.settings);
        await sendMessage({
          chat_id: chatId,
          text: [
            '📊 <b>Сводка парка</b>',
            'устройств: ' + o.devices + ' · онлайн: ' + o.online + ' · офлайн: ' + o.offline,
            'рассылка включена: ' + (o.running ? 'да' : 'нет'),
            'SMS: ' + (o.settings.sms_enabled ? 'вкл' : 'выкл') + ' · мессенджеры: ' + (o.settings.messenger_enabled ? 'вкл' : 'выкл'),
            'очередь: ' + o.queued + ' · отправлено: ' + o.sent + ' · ошибок: ' + o.errors,
            'команд в работе: ' + o.pendingCommands,
            'последняя версия: ' + (o.latestVersion ? escapeHtml(o.latestVersion.versionName) + ' (' + o.latestVersion.versionCode + ')' : 'нет'),
            'настройки: ревизия ' + o.settingsRev,
            warnings.length ? '⚠️ предупреждений: ' + warnings.length + ' (/settings)' : '',
          ].filter(Boolean).join('\n'),
          parse_mode: 'HTML',
          reply_markup: mainKeyboard(o.settings),
        });
        return;
      }

      case '/devices': {
        const all = await listDevicesWithSettings(200);
        if (!all.length) {
          await sendMessage({ chat_id: chatId, text: 'Пока нет ни одного устройства. Установите APK и откройте приложение.', reply_markup: mainKeyboard(current) });
          return;
        }
        await sendMessage({
          chat_id: chatId,
          text: '📱 <b>Устройства: ' + all.length + '</b>\nSMS✓/✗ и мес✓/✗ — эффективные тумблеры. Выберите устройство:',
          parse_mode: 'HTML',
          reply_markup: devicesKeyboard(all),
        });
        return;
      }

      case '/device': {
        const key = sanitizeKey(arg);
        if (!key) {
          await sendMessage({ chat_id: chatId, text: 'Укажите ключ: /device d1a2b3c4', reply_markup: mainKeyboard(current) });
          return;
        }
        const card = await deviceCard(key);
        if (!card) {
          await sendMessage({ chat_id: chatId, text: 'Устройство не найдено.', reply_markup: mainKeyboard(current) });
          return;
        }
        await sendMessage({ chat_id: chatId, text: card, parse_mode: 'HTML', reply_markup: deviceKeyboard(key, current) });
        return;
      }

      case '/logs': {
        const rows = await listLogs({ limit: 20 });
        const body = rows.length
          ? rows.map((r) => [
              fmtDate(r.createdAt),
              r.deviceKey ? '[' + r.deviceKey + ']' : '',
              r.action || '',
              r.result || '',
              r.phone || '',
              r.channel || '',
              (r.message || '').slice(0, 120),
            ].filter(Boolean).join(' · '))
              .join('\n')
          : 'Журнал пуст.';
        await sendMessage({ chat_id: chatId, text: '🧾 <b>Последние записи</b>\n' + escapeHtml(body), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: mainKeyboard(current) });
        return;
      }

      case '/devicelog': {
        const key = sanitizeKey(arg);
        if (!key) {
          await sendMessage({ chat_id: chatId, text: 'Укажите ключ: /devicelog d1a2b3c4', reply_markup: mainKeyboard(current) });
          return;
        }
        const rows = await listLogs({ deviceKey: key, limit: 50 });
        const body = rows.length
          ? rows.map((r) => [
              fmtDate(r.createdAt),
              r.action || '',
              r.result || '',
              r.phone || '',
              r.channel || '',
              (r.message || '').slice(0, 160),
            ].filter(Boolean).join(' · ')).join('\n')
          : 'Журнал устройства пуст.';
        await sendMessage({ chat_id: chatId, text: '🧾 <b>Аудит ' + escapeHtml(key) + '</b>\n' + escapeHtml(body), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: mainKeyboard(current) });
        return;
      }

      case '/update': {
        const v = await latestVersion();
        if (!v) {
          await sendMessage({ chat_id: chatId, text: 'Версий пока нет. Пришлите APK или опубликуйте его в панели.', reply_markup: mainKeyboard(current) });
          return;
        }
        const sizeText = formatSize(v.size);
        const keyboard = { inline_keyboard: [] };
        if (v.url) keyboard.inline_keyboard.push([{ text: '⬆️ Разослать ' + v.versionName, callback_data: 'pushver:' + v.versionCode }]);
        keyboard.inline_keyboard.push([{ text: '📊 Панель', web_app: { url: PANEL_URL } }]);
        await sendMessage({
          chat_id: chatId,
          text: [
            '⬆️ <b>Последняя версия</b>',
            'версия: ' + escapeHtml(v.versionName) + ' (код ' + v.versionCode + ')',
            'обязательное: ' + (v.mandatory ? 'да' : 'нет'),
            sizeText ? 'размер: ' + sizeText : '',
            v.sha256 ? 'SHA-256: <code>' + escapeHtml(v.sha256) + '</code>' : '',
            'ссылка: ' + (v.url ? escapeHtml(v.url) : 'не задана'),
            v.fileId ? 'Telegram file_id: есть (/apk)' : '',
            v.notes ? 'что нового: ' + escapeHtml(v.notes) : '',
            '',
            v.url ? 'Можно разослать команду обновления на все устройства.' : 'Чтобы устройства могли скачать APK, укажите публичную https-ссылку в панели.',
          ].filter(Boolean).join('\n'),
          parse_mode: 'HTML',
          reply_markup: keyboard,
        });
        return;
      }

      case '/rename': {
        const parts = arg.split(/\s+/).filter(Boolean);
        const key = sanitizeKey(parts.shift() || '');
        const title = parts.join(' ').trim();
        if (!key || !title) {
          await sendMessage({ chat_id: chatId, text: 'Использование: /rename &lt;ключ&gt; &lt;новое имя&gt;', parse_mode: 'HTML', reply_markup: mainKeyboard(current) });
          return;
        }
        const d = await renameDevice(key, { title });
        if (!d) {
          await sendMessage({ chat_id: chatId, text: 'Устройство не найдено.', reply_markup: mainKeyboard(current) });
          return;
        }
        const created = await createCommands([key], 'rename', { title }, by);
        await sendMessage({
          chat_id: chatId,
          text: '✏️ Устройство <code>' + escapeHtml(key) + '</code> переименовано в «' + escapeHtml(title) + '». Команда отправлена (' + created.count + ').',
          parse_mode: 'HTML',
          reply_markup: mainKeyboard(current),
        });
        return;
      }

      case '/beep':
      case '/identify': {
        const parts = arg.split(/\s+/).filter(Boolean);
        const rawKey = parts[0] || '';
        const key = rawKey ? sanitizeKey(rawKey) : '';
        if (rawKey && !key) {
          await sendMessage({ chat_id: chatId, text: 'Некорректный ключ устройства.', reply_markup: mainKeyboard(current) });
          return;
        }
        const pattern = Math.max(1, Math.min(5, Number(parts[1]) || 1));
        const devices = key ? [key] : ['*'];
        const created = await createCommands(devices, 'identify', { pattern }, by);
        await sendMessage({
          chat_id: chatId,
          text: '🔊 Аудио-сигнал №' + pattern + ' отправлен: ' + created.count + ' устройств.' + (key ? '' : ' (всем)'),
          reply_markup: mainKeyboard(current),
        });
        return;
      }

      case '/apk': {
        const v = await latestVersion();
        if (!v || (!v.fileId && !v.url)) {
          await sendMessage({ chat_id: chatId, text: 'APK ещё не опубликован. Пришлите файл боту или опубликуйте версию в панели.', reply_markup: mainKeyboard(current) });
          return;
        }
        const sizeText = formatSize(v.size);
        const caption = [
          'Avtosms ' + v.versionName + ' (код ' + v.versionCode + ')',
          sizeText ? 'размер: ' + sizeText : '',
          v.sha256 ? 'SHA-256: ' + v.sha256 : '',
          v.notes || '',
        ].filter(Boolean).join('\n');
        await sendDocument({
          chat_id: chatId,
          document: v.fileId || v.url,
          caption: caption.slice(0, 1000),
        });
        return;
      }

      case '/on':
      case '/off': {
        const want = cmd === '/on';
        const res = await setGlobalRunning(want, by);
        const warnings = settingsConflicts(res.settings);
        await sendMessage({
          chat_id: chatId,
          text: [
            want ? '🟢 Рассылка включена (глобально)' : '🔴 Рассылка выключена (глобально)',
            'команда «' + (want ? 'включить' : 'выключить') + '» отправлена на ' + res.count + ' устройств.',
            '',
            escapeHtml(settingsSummary(res.settings)),
            warnings.length ? '\n⚠️ ' + escapeHtml(warnings.join(' ')) : '',
          ].join('\n'),
          parse_mode: 'HTML',
          reply_markup: mainKeyboard(res.settings),
        });
        return;
      }

      case '/sms':
      case '/messenger': {
        const which = cmd === '/sms' ? 'sms' : 'messenger';
        const label = which === 'sms' ? 'SMS' : 'Мессенджеры';
        const sub = (rest[0] || '').toLowerCase();
        if (!sub || sub === 'status' || sub === 'статус') {
          const block = await settingsBlock((which === 'sms' ? '📱 <b>SMS</b>' : '💬 <b>Мессенджеры</b>') + ' — текущее состояние');
          await sendMessage({ chat_id: chatId, text: block.text, parse_mode: 'HTML', reply_markup: mainKeyboard(block.s) });
          return;
        }
        const want = parseOnOff(sub);
        if (want === null) {
          await sendMessage({ chat_id: chatId, text: 'Использование: /' + which + ' on|off|status', reply_markup: mainKeyboard(current) });
          return;
        }
        const res = await setGlobalToggle(which, want, by);
        if (!res) throw new Error('Не удалось изменить настройку');
        await sendMessage({
          chat_id: chatId,
          text: [
            (want ? '✅ ' : '⛔️ ') + label + ': ' + (want ? 'включены' : 'выключены') + ' на всех устройствах',
            'команда set_settings отправлена: ' + res.count + ' устройств.',
            '',
            escapeHtml(settingsSummary(res.settings)),
            res.warnings.length ? '\n⚠️ <b>Предупреждения</b>\n' + res.warnings.map((w) => '• ' + escapeHtml(w)).join('\n') : '',
          ].filter(Boolean).join('\n'),
          parse_mode: 'HTML',
          reply_markup: mainKeyboard(res.settings),
        });
        return;
      }

      case '/settings': {
        const block = await settingsBlock();
        await sendMessage({ chat_id: chatId, text: block.text, parse_mode: 'HTML', reply_markup: mainKeyboard(block.s) });
        return;
      }

      case '/broadcast': {
        if (!arg) {
          const s = await effectiveSettings('');
          await sendMessage({
            chat_id: chatId,
            text: 'Текст рассылки сейчас:\n' + escapeHtml(s.broadcast_text) + '\n\nЧтобы изменить: /broadcast новый текст',
            parse_mode: 'HTML',
            reply_markup: mainKeyboard(current),
          });
          return;
        }
        const base = await effectiveSettings('');
        const norm = normalizePatch({ broadcast_text: sanitizeText(arg, 1200) }, base);
        if (!Object.keys(norm.patch).length) throw new Error('Не удалось сохранить текст рассылки');
        await saveSettings('*', norm.patch, by, { normalized: true });
        const created = await createCommands(['*'], 'set_settings', norm.patch, by);
        const s = await effectiveSettings('');
        const warnings = settingsConflicts(s);
        await sendMessage({
          chat_id: chatId,
          text: '✅ Текст рассылки сохранён и отправлен на ' + created.count + ' устройств.' +
            (warnings.length ? '\n\n⚠️ ' + escapeHtml(warnings.join(' ')) : ''),
          parse_mode: 'HTML',
          reply_markup: mainKeyboard(s),
        });
        return;
      }

      default:
        await sendMessage({
          chat_id: chatId,
          text: 'Неизвестная команда. /help — список.',
          reply_markup: mainKeyboard(current),
        });
    }
  } catch (e) {
    console.error('bot message handler', e?.description || e?.message || e);
    await sendMessage({ chat_id: chatId, text: 'Ошибка: ' + sanitizeText(e?.description || e?.message || String(e), 300) }).catch(() => {});
  }
}
