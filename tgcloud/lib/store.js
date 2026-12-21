import { db } from 'sdk';
import { and, desc, eq, isNull, lt, or } from 'sdk/db';
import { devices, settings, meta, commands, versions, logs, audit } from '../schema.js';
import { mergeSettings, normalizePatch, effectiveChannels, settingsConflicts } from './settings.js';
import { isoDate, deviceView, devicesView, rowView, rowsView } from './serialize.js';
import {
  MAX_DEVICES,
  COMMAND_MAX_ATTEMPTS,
  COMMAND_REDELIVER_SEC,
  nowSec,
  sanitizeKey,
  sanitizeText,
  clampLimit,
  maskPhone,
} from './config.js';

// ---------- устройства ----------

export async function countDevices() {
  return Number(await db.$count(devices));
}

export async function findDevice(key) {
  const safe = sanitizeKey(key);
  if (!safe) return null;
  return db.select().from(devices).where(eq(devices.key, safe)).get();
}

export async function listDevices(limit = 200) {
  return db.select().from(devices).orderBy(desc(devices.lastSeen)).limit(clampLimit(limit, 200, 500)).all();
}

export async function upsertDevice(input) {
  const key = sanitizeKey(input?.device_key);
  if (!key) {
    const err = new Error('Некорректный ключ устройства');
    err.code = 'BAD_DEVICE_KEY';
    throw err;
  }
  const token = sanitizeText(input?.token, 128);
  const now = new Date();
  let row = await findDevice(key);
  const common = {
    model: sanitizeText(input?.model, 120),
    android: sanitizeText(input?.android, 80),
    abi: sanitizeText(input?.abi, 120),
    appVersion: sanitizeText(input?.app_version, 40),
    appCode: Math.max(0, Number(input?.app_code) || 0),
    battery: Math.max(-1, Math.min(100, Number(input?.battery) || -1)),
    queueLen: Math.max(0, Number(input?.queue_len) || 0),
    sentTotal: Math.max(0, Number(input?.sent_total) || 0),
    errorsTotal: Math.max(0, Number(input?.errors_total) || 0),
    running: Boolean(input?.running),
    lastError: sanitizeText(input?.last_error, 500),
    lastSeen: now,
    online: true,
    updatedAt: now,
  };

  if (!row) {
    if (await countDevices() >= MAX_DEVICES) {
      const err = new Error('Достигнут лимит устройств');
      err.code = 'DEVICE_LIMIT';
      throw err;
    }
    const title = sanitizeText(input?.title, 80) || common.model || key;
    const inserted = await db.insert(devices).values({
      key,
      token,
      title,
      groupName: 'all',
      settingsRev: await getSettingsRev(),
      createdAt: now,
      ...common,
    }).returning();
    row = inserted?.[0] || (await findDevice(key));
    await addLog({
      deviceKey: key,
      action: 'device',
      result: 'ok',
      message: 'новое устройство: ' + (common.model || key),
    });
    return { device: row, created: true };
  }

  if (row.token && token && row.token !== token) {
    const err = new Error('Токен устройства не совпадает');
    err.code = 'DEVICE_TOKEN';
    throw err;
  }
  if (row.token && !token) {
    const err = new Error('Токен устройства не передан');
    err.code = 'DEVICE_TOKEN';
    throw err;
  }
  const patch = { ...common };
  if (!row.token && token) patch.token = token;
  if (input?.title && String(input.title).trim()) patch.title = sanitizeText(input.title, 80);
  if (input?.note !== undefined) patch.note = sanitizeText(input.note, 300);
  if (input?.group_name !== undefined) patch.groupName = sanitizeText(input.group_name, 40) || 'all';
  if (input?.settings_rev !== undefined) patch.settingsRev = Math.max(1, Number(input.settings_rev) || row.settingsRev);
  await db.update(devices).set(patch).where(eq(devices.id, row.id)).run();
  row = await findDevice(key);
  return { device: row, created: false };
}

export async function renameDevice(key, patch) {
  const row = await findDevice(key);
  if (!row) return null;
  const next = {};
  if (patch?.title !== undefined) next.title = sanitizeText(patch.title, 80);
  if (patch?.note !== undefined) next.note = sanitizeText(patch.note, 300);
  if (patch?.group_name !== undefined) next.groupName = sanitizeText(patch.group_name, 40) || 'all';
  next.updatedAt = new Date();
  await db.update(devices).set(next).where(eq(devices.id, row.id)).run();
  return findDevice(key);
}

export async function deleteDevice(key) {
  const row = await findDevice(key);
  if (!row) return false;
  await db.delete(settings).where(eq(settings.scope, row.key)).run();
  await db.delete(commands).where(eq(commands.deviceKey, row.key)).run();
  await db.delete(devices).where(eq(devices.id, row.id)).run();
  return true;
}

export async function resetDeviceToken(key) {
  const row = await findDevice(key);
  if (!row) return false;
  await db.update(devices).set({ token: '', updatedAt: new Date() }).where(eq(devices.id, row.id)).run();
  return true;
}

// ---------- настройки ----------

export async function getSettingsRev() {
  try {
    const row = await db.select().from(meta).where(eq(meta.key, 'settings_rev')).get();
    return Math.max(1, Number(row?.value) || 1);
  } catch (e) {
    return 1;
  }
}

export async function bumpSettingsRev() {
  const curr = await getSettingsRev();
  const next = curr + 1;
  await upsertMeta('settings_rev', String(next));
  return next;
}

export async function upsertMeta(key, value) {
  const safeKey = sanitizeText(key, 80);
  if (!safeKey) return;
  const row = await db.select().from(meta).where(eq(meta.key, safeKey)).get();
  if (row) {
    await db.update(meta).set({ value: sanitizeText(value, 10000), updatedAt: new Date() }).where(eq(meta.key, safeKey)).run();
  } else {
    await db.insert(meta).values({ key: safeKey, value: sanitizeText(value, 10000) }).run();
  }
}

export async function getMeta(key) {
  const row = await db.select().from(meta).where(eq(meta.key, key)).get();
  return row?.value ?? null;
}

export async function getSettingRows(scope) {
  return db.select().from(settings).where(eq(settings.scope, scope)).all();
}

export async function effectiveSettings(deviceKey) {
  const globalRows = await getSettingRows('*');
  const deviceRows = deviceKey ? await getSettingRows(deviceKey) : [];
  return mergeSettings(globalRows, deviceRows);
}

/**
 * Сохраняет патч настроек.
 * options.normalized=true — патч уже нормализован вызывающим (не нормализуем второй раз);
 * options.base — текущие эффективные настройки для вычисления производного канала.
 */
export async function saveSettings(scope, input, by = '', options = {}) {
  const safeScope = scope === '*' ? '*' : sanitizeKey(scope);
  if (!safeScope) {
    const err = new Error('Некорректная область настроек');
    err.code = 'BAD_SCOPE';
    throw err;
  }
  const normalized = options && options.normalized === true;
  // Частичный патч (например, только sms_enabled) выводит channel_after_call из
  // ТЕКУЩИХ эффективных настроек, а не из дефолтов.
  const base = normalized ? null : (options && options.base ? options.base : await effectiveSettings(safeScope === '*' ? '' : safeScope));
  const result = normalized
    ? { patch: input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {}, errors: [] }
    : normalizePatch(input, base);
  const { patch, errors } = result;
  for (const [key, value] of Object.entries(patch)) {
    const existing = await db.select().from(settings)
      .where(and(eq(settings.scope, safeScope), eq(settings.key, key))).get();
    const textValue = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
    if (existing) {
      await db.update(settings).set({ value: textValue, updatedAt: new Date() })
        .where(eq(settings.id, existing.id)).run();
    } else {
      await db.insert(settings).values({ scope: safeScope, key, value: textValue }).run();
    }
  }
  const rev = await bumpSettingsRev();
  await writeAudit(0, 'save_settings', { scope: safeScope, patch, by });
  return { patch, errors, rev };
}

// ---------- команды ----------

function newBatchId() {
  return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export async function createCommands(deviceKeys, command, args, by = '', batchId = '') {
  let keys = Array.isArray(deviceKeys) ? deviceKeys : [];
  if (keys.includes('*') || keys.includes('all')) {
    const all = await listDevices(500);
    keys = all.map((d) => d.key);
  }
  keys = [...new Set(keys.map(sanitizeKey).filter(Boolean))].slice(0, MAX_DEVICES);
  const batch = batchId || newBatchId();
  const rows = [];
  for (const key of keys) {
    rows.push({
      deviceKey: key,
      command: sanitizeText(command, 40),
      args: args && typeof args === 'object' ? args : {},
      status: 'pending',
      batchId: batch,
      createdBy: sanitizeText(by, 80),
    });
  }
  if (rows.length) await db.insert(commands).values(rows).run();
  await writeAudit(0, 'command', { batch, command, devices: keys.length, by });
  return { batchId: batch, count: rows.length, devices: keys };
}

export async function pullCommands(deviceKey) {
  const key = sanitizeKey(deviceKey);
  if (!key) return [];
  const stale = Math.floor(Date.now() / 1000) - COMMAND_REDELIVER_SEC;
  const rows = await db.select().from(commands)
    .where(and(
      eq(commands.deviceKey, key),
      isNull(commands.doneAt),
      lt(commands.attempts, COMMAND_MAX_ATTEMPTS),
      or(isNull(commands.deliveredAt), lt(commands.deliveredAt, stale)),
    ))
    .orderBy(commands.id)
    .limit(20)
    .all();
  const out = [];
  for (const row of rows) {
    await db.update(commands).set({
      attempts: Number(row.attempts || 0) + 1,
      deliveredAt: new Date(),
      status: 'delivered',
    }).where(eq(commands.id, row.id)).run();
    out.push({
      id: row.id,
      command: row.command,
      args: row.args || {},
      created_at: isoDate(row.createdAt),
      attempts: Number(row.attempts || 0) + 1,
    });
  }
  return out;
}

export async function finishCommand(id, deviceKey, ok, result) {
  const key = sanitizeKey(deviceKey);
  const row = await db.select().from(commands)
    .where(and(eq(commands.id, Number(id)), eq(commands.deviceKey, key))).get();
  if (!row) return false;
  await db.update(commands).set({
    status: ok ? 'done' : 'error',
    result: sanitizeText(result, 1000),
    doneAt: new Date(),
  }).where(eq(commands.id, row.id)).run();
  return true;
}

export async function listCommands({ deviceKey = '', limit = 100 } = {}) {
  const safe = sanitizeKey(deviceKey);
  const max = clampLimit(limit, 100, 300);
  const q = db.select().from(commands);
  const rows = safe
    ? await q.where(eq(commands.deviceKey, safe)).orderBy(desc(commands.id)).limit(max).all()
    : await q.orderBy(desc(commands.id)).limit(max).all();
  return rows;
}

export async function cancelCommand(id) {
  const row = await db.select().from(commands).where(eq(commands.id, Number(id))).get();
  if (!row || row.doneAt) return false;
  await db.update(commands).set({ status: 'cancelled', doneAt: new Date(), result: 'отменено администратором' })
    .where(eq(commands.id, row.id)).run();
  return true;
}

export async function sweepCommands() {
  const rows = await db.select().from(commands).where(isNull(commands.doneAt)).all();
  let failed = 0;
  for (const row of rows) {
    if (Number(row.attempts || 0) >= COMMAND_MAX_ATTEMPTS) {
      await db.update(commands).set({
        status: 'error',
        doneAt: new Date(),
        result: 'нет ответа устройства после ' + COMMAND_MAX_ATTEMPTS + ' попыток',
      }).where(eq(commands.id, row.id)).run();
      failed++;
    }
  }
  return failed;
}

// ---------- версии ----------

export async function addVersion(input, by = '') {
  const code = Math.max(1, Number(input?.version_code) || 0);
  const name = sanitizeText(input?.version_name, 40);
  if (!code) {
    const err = new Error('Нужен version_code');
    err.code = 'BAD_VERSION';
    throw err;
  }
  const existing = await db.select().from(versions).where(eq(versions.versionCode, code)).get();
  const data = {
    versionName: name || String(code),
    url: sanitizeText(input?.url, 1000),
    fileId: sanitizeText(input?.file_id, 300),
    sha256: sanitizeText(String(input?.sha256 ?? '').trim().toLowerCase(), 64),
    size: Math.max(0, Number(input?.size) || 0),
    notes: sanitizeText(input?.notes, 1000),
    mandatory: Boolean(input?.mandatory),
    publishedBy: sanitizeText(by, 80),
  };
  if (existing) {
    await db.update(versions).set(data).where(eq(versions.id, existing.id)).run();
  } else {
    await db.insert(versions).values({ versionCode: code, ...data }).run();
  }
  const row = await db.select().from(versions).where(eq(versions.versionCode, code)).get();
  await writeAudit(0, 'publish_version', { code, name, by });
  return row;
}

export async function listVersions(limit = 30) {
  return db.select().from(versions).orderBy(desc(versions.versionCode)).limit(Math.min(limit, 100)).all();
}

export async function latestVersion() {
  return db.select().from(versions).orderBy(desc(versions.versionCode)).limit(1).get();
}

export async function deleteVersion(id) {
  await db.delete(versions).where(eq(versions.id, Number(id))).run();
  return true;
}

// ---------- журнал ----------

export async function addLog(entry) {
  const row = {
    deviceKey: sanitizeKey(entry?.deviceKey) || '',
    level: sanitizeText(entry?.level || 'info', 20),
    action: sanitizeText(entry?.action, 40),
    result: sanitizeText(entry?.result, 40),
    phone: sanitizeText(entry?.phone, 40),
    channel: sanitizeText(entry?.channel, 20),
    message: sanitizeText(entry?.message, 1000),
  };
  await db.insert(logs).values(row).run();
}

export async function addLogs(deviceKey, items) {
  const key = sanitizeKey(deviceKey);
  if (!key || !Array.isArray(items)) return 0;
  const rows = items.slice(0, 300).map((item) => {
    const ts = Number(item?.ts);
    const row = {
      deviceKey: key,
      level: sanitizeText(item?.level || 'info', 20),
      action: sanitizeText(item?.action, 40),
      result: sanitizeText(item?.result, 40),
      phone: sanitizeText(item?.phone, 40),
      channel: sanitizeText(item?.channel, 20),
      message: sanitizeText(item?.message || item?.text, 1000),
    };
    if (Number.isFinite(ts) && ts > 1_000_000_000_000) row.createdAt = new Date(ts);
    return row;
  });
  if (!rows.length) return 0;
  await db.insert(logs).values(rows).run();
  return rows.length;
}

export async function listLogs({ deviceKey = '', limit = 100 } = {}) {
  const safe = sanitizeKey(deviceKey);
  const max = clampLimit(limit, 100, 300);
  const q = db.select().from(logs);
  const rows = safe
    ? await q.where(eq(logs.deviceKey, safe)).orderBy(desc(logs.id)).limit(max).all()
    : await q.orderBy(desc(logs.id)).limit(max).all();
  // Телефоны в журнале маскируем при отдаче в панель/бот; в БД остаётся полный номер.
  return rows.map((row) => ({ ...row, phone: maskPhone(row.phone) }));
}

export async function writeAudit(tgId, action, payload) {
  try {
    await db.insert(audit).values({
      tgId: Number(tgId) || 0,
      action: sanitizeText(action, 80),
      payload: payload && typeof payload === 'object' ? payload : {},
    }).run();
  } catch (e) {
    // Аудит не должен ломать основное действие.
  }
}

export async function recentAudit(limit = 30) {
  return db.select().from(audit).orderBy(desc(audit.id)).limit(Math.min(limit, 100)).all();
}

/**
 * Устройства + эффективные тумблеры/каналы для списка в панели/боте.
 * Один запрос к settings на весь список (не N+1).
 */
export async function listDevicesWithSettings(limit = 500) {
  const all = await listDevices(limit);
  if (!all.length) return [];
  const rows = await db.select().from(settings).all();
  const globalRows = [];
  const byScope = new Map();
  for (const row of rows) {
    if (row.scope === '*') {
      globalRows.push(row);
    } else {
      if (!byScope.has(row.scope)) byScope.set(row.scope, []);
      byScope.get(row.scope).push(row);
    }
  }
  return all.map((device) => {
    const eff = mergeSettings(globalRows, byScope.get(device.key) || []);
    return {
      ...deviceView(device),
      sms_enabled: eff.sms_enabled,
      messenger_enabled: eff.messenger_enabled,
      effectiveChannels: effectiveChannels(eff),
    };
  });
}

export async function overview() {
  const all = await listDevices(500);
  const online = all.filter((d) => d.online).length;
  const running = all.filter((d) => d.running).length;
  const queued = all.reduce((n, d) => n + Number(d.queueLen || 0), 0);
  const sent = all.reduce((n, d) => n + Number(d.sentTotal || 0), 0);
  const errors = all.reduce((n, d) => n + Number(d.errorsTotal || 0), 0);
  const pending = await db.$count(commands, isNull(commands.doneAt));
  const settings = await effectiveSettings('');
  const warnings = settingsConflicts(settings);
  return {
    devices: all.length,
    online,
    offline: all.length - online,
    running,
    queued,
    sent,
    errors,
    pendingCommands: Number(pending),
    settingsRev: await getSettingsRev(),
    settings,
    warnings,
    conflicts: warnings,
    effectiveChannels: effectiveChannels(settings),
    latestVersion: rowView(await latestVersion()),
    versions: rowsView(await listVersions(10)),
    logs: rowsView(await listLogs({ limit: 30 })),
    commands: rowsView(await listCommands({ limit: 30 })),
    audit: rowsView(await recentAudit(10)),
    devicesList: await listDevicesWithSettings(500),
    serverTime: nowSec(),
  };
}
