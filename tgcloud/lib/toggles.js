import { createCommands, effectiveSettings, saveSettings } from './store.js';
import { normalizePatch, settingsConflicts } from './settings.js';

/** Разбор on/off для команд бота. Возвращает true/false или null. */
export function parseOnOff(arg) {
  const s = String(arg ?? '').trim().toLowerCase();
  if (['on', 'вкл', '1', 'true', 'да'].includes(s)) return true;
  if (['off', 'выкл', '0', 'false', 'нет'].includes(s)) return false;
  return null;
}

/**
 * Меняет глобальный мастер-тумблер (sms_enabled / messenger_enabled),
 * сохраняет настройки и рассылает set_settings на все устройства.
 */
export async function setGlobalToggle(which, want, by) {
  const raw = which === 'sms'
    ? { sms_enabled: Boolean(want) }
    : which === 'messenger'
      ? { messenger_enabled: Boolean(want) }
      : null;
  if (!raw) return null;
  const current = await effectiveSettings('');
  const norm = normalizePatch(raw, current);
  if (!Object.keys(norm.patch).length) return null;
  await saveSettings('*', norm.patch, by, { normalized: true });
  const created = await createCommands(['*'], 'set_settings', norm.patch, by);
  const settings = await effectiveSettings('');
  return { patch: norm.patch, count: created.count, settings, warnings: settingsConflicts(settings) };
}

/**
 * /on и /off: синхронизирует глобальную настройку running и рассылает
 * команды on/off на все устройства.
 */
export async function setGlobalRunning(want, by) {
  const current = await effectiveSettings('');
  const norm = normalizePatch({ running: Boolean(want) }, current);
  await saveSettings('*', norm.patch, by, { normalized: true });
  const created = await createCommands(['*'], want ? 'on' : 'off', {}, by);
  const settings = await effectiveSettings('');
  return { patch: norm.patch, count: created.count, settings };
}
