// Шлюз устройств (Cloudflare Worker): регистрация и синхронизация без Telegram initData.
// Вызывается только через manage /run с секретным токеном; сам модуль ничего не знает о Worker.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { devices } from '../schema.js';
import {
  findDevice,
  countDevices,
  upsertDevice,
  effectiveSettings,
  getSettingsRev,
  pullCommands,
  latestVersion,
  addLog,
  addLogs,
  finishCommand,
} from './store.js';
import { MAX_DEVICES, nowSec, sanitizeKey, sanitizeText } from './config.js';

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}

function deviceView(d) {
  return {
    key: d.key,
    title: d.title || '',
    model: d.model || '',
    app_version: d.appVersion || '',
    app_code: Number(d.appCode) || 0,
  };
}

function commonFields(input, key, tokenHash) {
  const model = sanitizeText(input?.model || input?.title, 120);
  return {
    device_key: key,
    token: tokenHash,
    title: sanitizeText(input?.title || model, 80),
    model,
    android: sanitizeText(input?.android, 80),
    abi: sanitizeText(input?.abi, 120),
    app_version: sanitizeText(input?.app_version, 40),
    app_code: Math.max(0, Number(input?.app_code) || 0),
    battery: Math.max(-1, Math.min(100, Number(input?.battery) || -1)),
    queue_len: Math.max(0, Number(input?.queue_len) || 0),
    sent_total: Math.max(0, Number(input?.sent_total) || 0),
    errors_total: Math.max(0, Number(input?.errors_total) || 0),
    running: Boolean(input?.running),
    last_error: sanitizeText(input?.last_error, 500),
    settings_rev: Number(input?.settings_rev) || 0,
  };
}

export default async function (input) {
  const action = String(input?.action || '').trim();
  const key = sanitizeKey(input?.device_key);
  const tokenHash = sanitizeText(input?.token_hash, 200);
  if (!key) fail('BAD_DEVICE_KEY', 'Некорректный ключ устройства');
  if (!tokenHash || tokenHash.length < 32) fail('DEVICE_TOKEN', 'Некорректный токен устройства');

  if (action === 'register') {
    let row = await findDevice(key);
    if (!row) {
      if (await countDevices() >= MAX_DEVICES) fail('DEVICE_LIMIT', 'Достигнут лимит устройств');
      const created = await upsertDevice(commonFields(input, key, tokenHash));
      return {
        ok: true,
        created: true,
        device: deviceView(created.device),
        settings_rev: await getSettingsRev(),
      };
    }
    if (row.token === tokenHash) {
      const updated = await upsertDevice(commonFields(input, key, tokenHash));
      return {
        ok: true,
        created: false,
        device: deviceView(updated.device),
        settings_rev: await getSettingsRev(),
      };
    }
    // Обновление старого устройства: разрешаем привязать новый секрет только
    // по действующему legacy-токену, который устройство уже хранит.
    const legacy = sanitizeText(input?.legacy_token, 128);
    if (legacy && row.token && row.token === legacy) {
      await db.update(devices).set({ token: tokenHash, updatedAt: new Date() }).where(eq(devices.id, row.id)).run();
      const updated = await upsertDevice(commonFields(input, key, tokenHash));
      return {
        ok: true,
        created: false,
        migrated: true,
        device: deviceView(updated.device),
        settings_rev: await getSettingsRev(),
      };
    }
    fail('DEVICE_TOKEN', 'Токен устройства не совпадает');
  }

  // Все остальные действия — только с действующим секретом.
  const row = await findDevice(key);
  if (!row) fail('DEVICE_NOT_FOUND', 'Устройство не найдено');
  if (row.token !== tokenHash) fail('DEVICE_TOKEN', 'Токен устройства не совпадает');

  if (action === 'sync') {
    const updated = await upsertDevice(commonFields(input, key, tokenHash));
    const device = updated.device;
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

  if (action === 'result') {
    const id = Number(input?.command_id);
    if (!id) fail('BAD_COMMAND', 'Нет command_id');
    const ok = Boolean(input?.ok);
    const text = sanitizeText(input?.result, 1000);
    await finishCommand(id, key, ok, text);
    await addLog({
      deviceKey: key,
      action: sanitizeText(input?.command, 40) || 'command',
      result: ok ? 'ok' : 'error',
      message: text || (ok ? 'выполнено' : 'ошибка'),
    });
    return { ok: true, command_id: id, applied: ok };
  }

  if (action === 'log') {
    const saved = await addLogs(key, input?.items);
    return { ok: true, saved };
  }

  fail('BAD_ACTION', 'Неизвестное действие');
}
