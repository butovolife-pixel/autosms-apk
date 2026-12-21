// Приведение записей БД к безопасному JSON.
// Драйвер отдаёт timestamp-колонки как Date; в ответах панели удобнее ISO-строка,
// а токен устройства наружу не отдаём вообще.

export function isoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return new Date(value * 1000).toISOString();
  if (value && typeof value.toISOString === 'function') {
    try { return value.toISOString(); } catch (e) { return null; }
  }
  return null;
}

const DATE_KEYS = ['createdAt', 'updatedAt', 'lastSeen', 'deliveredAt', 'doneAt'];

export function rowView(row, extraDateKeys = []) {
  if (!row) return row;
  const out = { ...row };
  for (const key of DATE_KEYS.concat(extraDateKeys)) {
    if (key in out) out[key] = isoDate(out[key]);
  }
  return out;
}

export function rowsView(rows, extraDateKeys = []) {
  return (rows || []).map((row) => rowView(row, extraDateKeys));
}

/** Устройство для панели: без device_token. */
export function deviceView(device) {
  if (!device) return null;
  const out = rowView(device);
  delete out.token;
  return out;
}

export function devicesView(devices) {
  return (devices || []).map(deviceView);
}
