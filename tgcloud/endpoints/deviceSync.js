import { EndpointError } from 'sdk';
import {
  upsertDevice, pullCommands, effectiveSettings, getSettingsRev, latestVersion, addLog, findDevice,
} from '../lib/store.js';
import { notifyAdmins, deviceLine } from '../lib/telegram.js';
import { PANEL_URL, isAdmin, nowSec, sanitizeText } from '../lib/config.js';

// Вызывается устройством каждые 2 минуты (и при старте).
// Транспорт — подписанный Telegram initData, поэтому платформа уже проверила вызов.
export default async function (input, ctx) {
  // Endpoint доступен только администраторам бота (initData платформы проверен).
  // Устройство подключается через provision.html, открытый из бота админа.
  if (!(await isAdmin(ctx?.initData?.user?.id))) {
    throw new EndpointError('Доступ только администраторам', { code: 'FORBIDDEN' });
  }
  const token = sanitizeText(input?.token, 128);
  if (!token || token.length < 8) {
    throw new EndpointError('Не передан токен устройства', { code: 'DEVICE_TOKEN_REQUIRED' });
  }
  let result;
  try {
    result = await upsertDevice({ ...input, token });
  } catch (e) {
    if (e?.code === 'DEVICE_TOKEN') {
      throw new EndpointError('Токен устройства не совпадает. Сбросьте токен в панели.', { code: 'DEVICE_TOKEN' });
    }
    if (e?.code === 'DEVICE_LIMIT') {
      throw new EndpointError('Достигнут лимит устройств', { code: 'DEVICE_LIMIT' });
    }
    throw e;
  }

  const device = result.device;
  const [settings, rev, commands, version] = await Promise.all([
    effectiveSettings(device.key),
    getSettingsRev(),
    pullCommands(device.key),
    latestVersion(),
  ]);

  await addLog({
    deviceKey: device.key,
    action: 'sync',
    result: 'ok',
    message: 'sync: очередь ' + Number(input?.queue_len || 0) + ', ошибок ' + Number(input?.errors_total || 0) +
      ', команд ' + commands.length + (commands.length ? ' [' + commands.map((c) => c.id + ':' + c.command).join(',') + ']' : ''),
  });

  if (result.created) {
    try {
      await notifyAdmins(
        '🆕 Новое устройство в парке\n\n' + deviceLine(device) +
          '\n\nОткройте панель, чтобы настроить его.',
        { inline_keyboard: [[{ text: '📊 Панель', web_app: { url: PANEL_URL } }]] },
      );
    } catch (e) {
      console.error('notify new device', e?.message || e);
    }
  }

  return {
    ok: true,
    server_time: nowSec(),
    device: {
      key: device.key,
      title: device.title,
      settings_rev: rev,
      online: true,
    },
    settings,
    settings_rev: rev,
    commands,
    latest_version: version
      ? {
          version_code: version.versionCode,
          version_name: version.versionName,
          url: version.url,
          file_id: version.fileId,
          sha256: version.sha256 || '',
          size: Number(version.size || 0),
          mandatory: version.mandatory,
          notes: version.notes,
        }
      : null,
  };
}
