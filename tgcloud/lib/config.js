import { db } from 'sdk';
import { eq } from 'sdk/db';
import { admins } from '../schema.js';

export const APP_ID = 'app8948689086';
export const PANEL_URL = 'https://app8948689086.tgcloud.ai/';
export const PROVISION_URL = 'https://app8948689086.tgcloud.ai/provision.html';
export const BOT_USERNAME = 'savediscbot';
export const BOT_TITLE = 'Спаси и Сохрани 2';
export const APP_VERSION = '1.69.0';
export const MAX_DEVICES = 500;
export const MAX_LOGS_PER_POST = 200;
export const COMMAND_MAX_ATTEMPTS = 6;
export const COMMAND_REDELIVER_SEC = 300;
export const ONLINE_WINDOW_SEC = 15 * 60;

// Владельцы заданы при первом запуске; дальше список хранится в таблице admins.
export const DEFAULT_ADMIN_IDS = [7660440345, 6786149185];

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function toDate(sec) {
  return new Date(Number(sec || 0) * 1000);
}

export function sanitizeText(value, max = 500) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, max);
}

export function sanitizeKey(value) {
  const key = String(value ?? '').trim();
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(key)) return '';
  return key;
}

export { clampLimit, maskPhone, normalizeUrl, normalizeSha256 } from './validate.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function adminIds() {
  const ids = new Set(DEFAULT_ADMIN_IDS.map(Number));
  try {
    const rows = await db.select().from(admins).all();
    for (const row of rows) ids.add(Number(row.tgId));
  } catch (e) {
    // Таблица ещё не создана при первом деплое — работаем по умолчанию.
  }
  return [...ids].filter((n) => Number.isFinite(n) && n > 0);
}

export async function isAdmin(tgId) {
  const id = Number(tgId);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (DEFAULT_ADMIN_IDS.includes(id)) return true;
  try {
    const row = await db.select().from(admins).where(eq(admins.tgId, id)).get();
    return Boolean(row);
  } catch (e) {
    return false;
  }
}

export async function ensureAdmin(user) {
  const id = Number(user?.id);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (DEFAULT_ADMIN_IDS.includes(id)) return true;
  try {
    const row = await db.select().from(admins).where(eq(admins.tgId, id)).get();
    if (row) return true;
    // Первый незнакомый пользователь не становится админом автоматически:
    // доступ выдаётся только из панели/кода. Это защита от перехвата бота.
    return false;
  } catch (e) {
    return false;
  }
}

export function isOnline(lastSeen) {
  if (!lastSeen) return false;
  return nowSec() - Math.floor(new Date(lastSeen).getTime() / 1000) <= ONLINE_WINDOW_SEC;
}

export function fmtDate(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false });
}

export function fmtAgo(value) {
  if (!value) return 'никогда';
  const d = value instanceof Date ? value : new Date(value);
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 0) return 'только что';
  if (sec < 60) return sec + ' с назад';
  if (sec < 3600) return Math.floor(sec / 60) + ' мин назад';
  if (sec < 86400) return Math.floor(sec / 3600) + ' ч назад';
  return Math.floor(sec / 86400) + ' дн назад';
}

export { versionFromName, parseVersion } from './version.js';
