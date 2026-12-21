import { db } from 'sdk';
import { eq } from 'sdk/db';
import { meta } from '../schema.js';

// Секреты хранятся в таблице meta под ключами "secret:<имя>".
// Значения засеиваются скриптом tools/seed-secrets.mjs (через tgcloud run)
// и никогда не попадают в исходники и логи.

const PREFIX = 'secret:';
const ALLOWED = /^[a-z0-9_]{1,40}$/;

function secretKey(name) {
  const safe = String(name ?? '').trim().toLowerCase();
  if (!ALLOWED.test(safe)) return '';
  return PREFIX + safe;
}

/** Возвращает значение секрета или '' (никогда не бросает: удобно для проверок). */
export async function getSecret(name) {
  const key = secretKey(name);
  if (!key) return '';
  try {
    const row = await db.select().from(meta).where(eq(meta.key, key)).get();
    return String(row?.value ?? '').trim();
  } catch (e) {
    return '';
  }
}

/** Есть ли секрет (без раскрытия значения). */
export async function hasSecret(name) {
  return Boolean(await getSecret(name));
}

export const SECRET_NAMES = ['bot_token', 'github_token'];
