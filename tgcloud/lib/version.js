// Чистый модуль разбора имени APK (без SDK) — можно проверять обычным Node.

export function versionFromName(name) {
  const s = String(name ?? '');
  const m = s.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return { versionName: m[1] + '.' + m[2] + '.' + m[3], versionCode: Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) };
}

export function parseVersion(input) {
  const raw = String(input ?? '');
  // Поддерживаем "Avtosms-1.64.0-109.apk" и "109-Avtosms-1.64.0.apk".
  // Сначала вырезаем фрагмент x.y.z, иначе из "1.64.0" извлекается "64".
  const byName = versionFromName(raw);
  const stripped = raw.replace(/\d+\.\d+\.\d+/g, ' ');
  const codeMatch = stripped.match(/(?:^|[^\d])(\d{2,6})(?:[^\d]|$)/g);
  let code = byName ? byName.versionCode : 0;
  if (codeMatch) {
    for (const part of codeMatch) {
      const n = Number(part.replace(/\D/g, ''));
      // Код версии приложения сейчас трёхзначный; не путаем его с номером версии.
      if (Number.isFinite(n) && n >= 1 && n <= 99999) { code = n; break; }
    }
  }
  return { versionName: byName ? byName.versionName : raw.replace(/\.apk$/i, ''), versionCode: code };
}
