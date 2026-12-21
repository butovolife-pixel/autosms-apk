import { EndpointError } from 'sdk';
import {
  overview, listDevices, listDevicesWithSettings, findDevice, listLogs, listCommands, cancelCommand,
  effectiveSettings, getSettingRows, saveSettings, createCommands,
  addVersion, listVersions, deleteVersion, renameDevice, deleteDevice, resetDeviceToken,
  writeAudit, addLog,
} from '../lib/store.js';
import {
  isAdmin, sanitizeKey, sanitizeText, PANEL_URL, clampLimit, normalizeUrl, normalizeSha256,
} from '../lib/config.js';
import { normalizePatch, settingsConflicts, effectiveChannels } from '../lib/settings.js';
import { deviceView, rowView, rowsView } from '../lib/serialize.js';

const COMMANDS = ['status', 'full_log', 'on', 'off', 'check_update', 'ping', 'cleanup', 'set_settings', 'install_version', 'identify', 'rename'];

function actor(ctx) {
  const u = ctx?.initData?.user;
  if (!u?.id) return null;
  return { id: Number(u.id), name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id) };
}

function settingsPayload(settings) {
  const warnings = settingsConflicts(settings);
  return {
    settings,
    warnings,
    conflicts: warnings,
    effectiveChannels: effectiveChannels(settings),
  };
}

export default async function (input, ctx) {
  const user = actor(ctx);
  if (!user || !(await isAdmin(user.id))) {
    throw new EndpointError('Панель доступна только администраторам', { code: 'FORBIDDEN' });
  }
  const action = sanitizeText(input?.action, 40);

  switch (action) {
    case 'overview': {
      const data = await overview();
      data.isAdmin = true;
      data.me = user;
      data.panelUrl = PANEL_URL;
      return data;
    }

    case 'devices':
      return { devices: await listDevicesWithSettings(500) };

    case 'device': {
      const key = sanitizeKey(input?.device_key);
      const device = await findDevice(key);
      if (!device) throw new EndpointError('Устройство не найдено', { code: 'NOT_FOUND' });
      const settings = await effectiveSettings(device.key);
      const globalSettings = await effectiveSettings('');
      return {
        device: deviceView(device),
        ...settingsPayload(settings),
        globalSettings,
        logs: rowsView(await listLogs({ deviceKey: device.key, limit: 50 })),
        commands: rowsView(await listCommands({ deviceKey: device.key, limit: 50 })),
      };
    }

    case 'logs':
      return { logs: rowsView(await listLogs({ deviceKey: sanitizeKey(input?.device_key), limit: clampLimit(input?.limit, 100, 300) })) };

    case 'commands':
      return { commands: rowsView(await listCommands({ deviceKey: sanitizeKey(input?.device_key), limit: clampLimit(input?.limit, 100, 300) })) };

    case 'settings': {
      const settings = await effectiveSettings('');
      return {
        ...settingsPayload(settings),
        rows: rowsView(await getSettingRows('*')),
      };
    }

    case 'saveSettings': {
      const rawPatch = input?.patch;
      if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
        throw new EndpointError('Нет настроек для сохранения', { code: 'BAD_PATCH' });
      }
      const scope = input?.scope === 'selected' ? 'selected' : 'global';

      // Нормализуем патч один раз; в команды уходит именно saved.patch (с производным channel_after_call).
      const base = await effectiveSettings('');
      const norm = normalizePatch(rawPatch, base);
      if (!Object.keys(norm.patch).length) {
        throw new EndpointError(
          norm.errors.length ? 'Нет корректных настроек для сохранения: ' + norm.errors.join('; ') : 'Нет настроек для сохранения',
          { code: 'BAD_PATCH' },
        );
      }

      let devices = ['*'];
      if (scope === 'selected') {
        const keys = Array.isArray(input?.devices) ? input.devices.map(sanitizeKey).filter(Boolean) : [];
        const existing = [];
        for (const key of [...new Set(keys)]) {
          const device = await findDevice(key);
          if (device) existing.push(device.key);
        }
        if (!existing.length) {
          throw new EndpointError('Выбранные устройства не найдены', { code: 'NO_DEVICES' });
        }
        devices = existing;
      }

      const saved = [];
      if (scope === 'global') {
        saved.push(await saveSettings('*', norm.patch, user.name, { normalized: true }));
      } else {
        for (const key of devices) {
          saved.push(await saveSettings(key, norm.patch, user.name, { normalized: true }));
        }
      }
      const savedPatch = (saved[0] && saved[0].patch) || norm.patch;
      const command = await createCommands(devices, 'set_settings', savedPatch, user.name);
      await writeAudit(user.id, 'save_settings', { scope, devices, patch: savedPatch, by: user.name, batch: command.batchId });

      let settingsOut;
      let warnings;
      if (scope === 'global') {
        settingsOut = await effectiveSettings('');
        warnings = settingsConflicts(settingsOut);
      } else {
        settingsOut = await effectiveSettings(devices[0]);
        const all = new Set();
        for (const key of devices) {
          const eff = await effectiveSettings(key);
          for (const w of settingsConflicts(eff)) all.add(w);
        }
        warnings = [...all];
      }
      return {
        ok: true,
        scope,
        applied: saved.length,
        errors: [...norm.errors],
        warnings,
        conflicts: warnings,
        settings: settingsOut,
        effectiveChannels: effectiveChannels(settingsOut),
        commandCount: command.count,
        batchId: command.batchId,
        devices: command.devices || devices,
      };
    }

    case 'command': {
      const command = sanitizeText(input?.command, 40);
      if (!COMMANDS.includes(command)) {
        throw new EndpointError('Неизвестная команда: ' + command, { code: 'BAD_COMMAND' });
      }
      const devices = Array.isArray(input?.devices) ? input.devices.map(sanitizeKey).filter(Boolean) : [];
      if (!devices.length) throw new EndpointError('Выберите устройства', { code: 'NO_DEVICES' });
      let args = input?.args && typeof input.args === 'object' && !Array.isArray(input.args) ? { ...input.args } : {};
      let errors = [];
      if (command === 'set_settings' || command === 'broadcast') {
        const base = await effectiveSettings('');
        const norm = normalizePatch(args, base);
        if (!Object.keys(norm.patch).length) {
          throw new EndpointError(
            norm.errors.length ? 'Нет корректных настроек для команды: ' + norm.errors.join('; ') : 'Пустые настройки для команды',
            { code: 'BAD_PATCH' },
          );
        }
        args = norm.patch;
        errors = norm.errors;
      }
      const created = await createCommands(devices, command, args, user.name);
      await writeAudit(user.id, 'command', { command, devices: created.devices, batch: created.batchId, args });
      return { ok: true, ...created, ...(errors.length ? { errors } : {}) };
    }

    case 'publish': {
      const url = normalizeUrl(input?.url);
      if (url === null) throw new EndpointError('Некорректная ссылка на APK: нужен http(s)-URL', { code: 'BAD_URL' });
      const sha256 = normalizeSha256(input?.sha256);
      if (sha256 === null) throw new EndpointError('SHA-256 должен состоять из 64 hex-символов', { code: 'BAD_SHA256' });
      if (url && !sha256) throw new EndpointError('Для публикации по ссылке укажите SHA-256 APK (64 hex-символа)', { code: 'BAD_SHA256' });
      const version = await addVersion({ ...input, url, sha256 }, user.name);
      let pushed = null;
      if (input?.push) {
        const devices = Array.isArray(input?.devices) && input.devices.length ? input.devices : ['*'];
        pushed = await createCommands(devices, 'install_version', {
          version_code: version.versionCode,
          version_name: version.versionName,
          url: version.url,
          file_id: version.fileId,
          sha256: version.sha256 || '',
          mandatory: version.mandatory,
        }, user.name);
      }
      return { ok: true, version: rowView(version), pushed };
    }

    case 'identify': {
      const devices = Array.isArray(input?.devices) ? input.devices.map(String) : ['*'];
      const pattern = Math.max(1, Math.min(5, Number(input?.pattern) || 1));
      const created = await createCommands(devices, 'identify', { pattern }, user.name);
      await writeAudit(user.id, 'identify', { devices, pattern, batch: created.batchId });
      return { ok: true, ...created };
    }

    case 'rename': {
      const key = sanitizeKey(input?.device_key);
      const title = sanitizeText(input?.title, 80);
      if (!key || !title) throw new EndpointError('Нужны key и title', { code: 'BAD_RENAME' });
      const device = await renameDevice(key, { title });
      if (!device) throw new EndpointError('Устройство не найдено', { code: 'NOT_FOUND' });
      const created = await createCommands([key], 'rename', { title }, user.name);
      return { ok: true, device: deviceView(device), ...created };
    }

    case 'deviceLogs': {
      const key = sanitizeKey(input?.device_key);
      return { logs: rowsView(await listLogs({ deviceKey: key, limit: clampLimit(input?.limit, 300, 300) })) };
    }

    case 'pushVersion': {
      const code = Number(input?.version_code);
      const all = await listVersions(100);
      const v = all.find((x) => Number(x.versionCode) === code);
      if (!v) throw new EndpointError('Версия не найдена', { code: 'NOT_FOUND' });
      if (!v.url) throw new EndpointError('У версии нет ссылки на APK', { code: 'NO_URL' });
      const devices = Array.isArray(input?.devices) && input.devices.length ? input.devices : ['*'];
      const created = await createCommands(devices, 'install_version', {
        version_code: v.versionCode,
        version_name: v.versionName,
        url: v.url,
        file_id: v.fileId,
        sha256: v.sha256 || '',
        mandatory: v.mandatory,
      }, user.name);
      return { ok: true, pushed: created };
    }

    case 'deleteVersion': {
      await deleteVersion(input?.id);
      return { ok: true };
    }

    case 'renameDevice': {
      const key = sanitizeKey(input?.device_key);
      const device = await renameDevice(key, input || {});
      if (!device) throw new EndpointError('Устройство не найдено', { code: 'NOT_FOUND' });
      return { ok: true, device: deviceView(device) };
    }

    case 'deleteDevice': {
      const key = sanitizeKey(input?.device_key);
      const ok = await deleteDevice(key);
      if (!ok) throw new EndpointError('Устройство не найдено', { code: 'NOT_FOUND' });
      await writeAudit(user.id, 'delete_device', { key });
      return { ok: true };
    }

    case 'resetDeviceToken': {
      const key = sanitizeKey(input?.device_key);
      const ok = await resetDeviceToken(key);
      if (!ok) throw new EndpointError('Устройство не найдено', { code: 'NOT_FOUND' });
      await writeAudit(user.id, 'reset_device_token', { key });
      return { ok: true };
    }

    case 'cancelCommand': {
      const ok = await cancelCommand(input?.id);
      return { ok };
    }

    case 'broadcast': {
      const text = sanitizeText(input?.text, 1200);
      if (!text) throw new EndpointError('Пустой текст', { code: 'BAD_TEXT' });
      const base = await effectiveSettings('');
      const norm = normalizePatch({ broadcast_text: text }, base);
      const patch = norm.patch;
      if (!Object.keys(patch).length) throw new EndpointError('Не удалось нормализовать текст рассылки', { code: 'BAD_PATCH' });
      await saveSettings('*', patch, user.name, { normalized: true });
      let pushed = null;
      if (input?.apply) {
        pushed = await createCommands(['*'], 'set_settings', patch, user.name);
      }
      const settings = await effectiveSettings('');
      return { ok: true, pushed, settings, warnings: settingsConflicts(settings) };
    }

    case 'log': {
      await addLog({
        deviceKey: sanitizeKey(input?.device_key),
        action: sanitizeText(input?.action, 40) || 'panel',
        result: sanitizeText(input?.result, 40) || 'ok',
        message: sanitizeText(input?.message, 1000),
      });
      return { ok: true };
    }

    default:
      throw new EndpointError('Неизвестное действие: ' + action, { code: 'BAD_ACTION' });
  }
}
