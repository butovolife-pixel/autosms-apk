// Чистые вспомогательные функции (без SDK) — можно проверять обычным Node.

/** Ограничение limit для выборок из БД: 1..max (по умолчанию 1..300). */
export function clampLimit(value, fallback = 100, max = 300) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

/** Маска телефона для отдачи в панель/бот: +7***2878. Полный номер остаётся в БД. */
export function maskPhone(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length <= 4) return '***';
  const prefix = raw.startsWith('+') ? '+' + digits.slice(0, 1) : digits.slice(0, 1);
  return prefix + '***' + digits.slice(-4);
}

/** Валидация ссылки на APK: пусто => '', http/https => строка, иначе null. */
export function normalizeUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : null;
}

/** Валидация SHA-256: пусто => '', 64 hex => нижний регистр, иначе null. */
export function normalizeSha256(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return '';
  return /^[a-f0-9]{64}$/.test(s) ? s : null;
}
