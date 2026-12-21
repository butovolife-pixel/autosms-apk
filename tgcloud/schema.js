import { table, integer, text, boolean, json, unique, index, sql } from 'sdk/db';

// Схема облачной панели AutoSMS (tgcloud / SQLite).
// Внешних ключей нет: целостность поддерживается кодом (см. lib/store.js).

export const devices = table('devices', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('device_key').notNull().unique(),
  token: text('device_token').default(''),
  title: text('title').default(''),
  model: text('model').default(''),
  android: text('android').default(''),
  abi: text('abi').default(''),
  appVersion: text('app_version').default(''),
  appCode: integer('app_code').default(0),
  battery: integer('battery').default(-1),
  queueLen: integer('queue_len').default(0),
  sentTotal: integer('sent_total').default(0),
  errorsTotal: integer('errors_total').default(0),
  running: boolean('running').default(false),
  online: boolean('online').default(false),
  lastError: text('last_error').default(''),
  note: text('note').default(''),
  groupName: text('group_name').default('all'),
  settingsRev: integer('settings_rev').default(1),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  lastSeen: integer('last_seen', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  idxSeen: index('idx_devices_seen').on(t.lastSeen),
  idxGroup: index('idx_devices_group').on(t.groupName),
}));

// Настройки: scope = '*' (все устройства) или ключ устройства.
export const settings = table('settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  scope: text('scope').notNull().default('*'),
  key: text('key').notNull(),
  value: text('value').notNull().default(''),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  uq: unique('uq_settings_scope_key').on(t.scope, t.key),
}));

// Служебные значения: ревизия настроек, версия панели и т.п.
export const meta = table('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull().default(''),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

export const commands = table('commands', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  deviceKey: text('device_key').notNull(),
  command: text('command').notNull(),
  args: json('args'),
  status: text('status').notNull().default('pending'),
  batchId: text('batch_id').default(''),
  attempts: integer('attempts').default(0),
  result: text('result').default(''),
  createdBy: text('created_by').default(''),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
  doneAt: integer('done_at', { mode: 'timestamp' }),
}, (t) => ({
  idxDevice: index('idx_commands_device').on(t.deviceKey, t.doneAt),
  idxStatus: index('idx_commands_status').on(t.status),
  idxBatch: index('idx_commands_batch').on(t.batchId),
}));

export const versions = table('versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  versionCode: integer('version_code').notNull(),
  versionName: text('version_name').notNull().default(''),
  url: text('url').default(''),
  fileId: text('file_id').default(''),
  sha256: text('sha256').default(''),
  size: integer('size').default(0),
  notes: text('notes').default(''),
  mandatory: boolean('mandatory').default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  publishedBy: text('published_by').default(''),
}, (t) => ({
  uqCode: unique('uq_versions_code').on(t.versionCode),
}));

export const logs = table('logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  deviceKey: text('device_key').notNull().default(''),
  level: text('level').notNull().default('info'),
  action: text('action').default(''),
  result: text('result').default(''),
  phone: text('phone').default(''),
  channel: text('channel').default(''),
  message: text('message').default(''),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  idxDevice: index('idx_logs_device').on(t.deviceKey, t.createdAt),
}));

export const admins = table('admins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').notNull().unique(),
  name: text('name').default(''),
  role: text('role').default('owner'),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

export const audit = table('audit', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').default(0),
  action: text('action').notNull().default(''),
  payload: json('payload'),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});
