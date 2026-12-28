// Translations on the server (printed results). Uses the same dictionaries as the
// web UI: public/i18n/<code>.json, with English as the fallback.
const fs = require('fs');
const path = require('path');

const cache = new Map();

function load(dir, code) {
  const file = path.join(dir, `${code}.json`);
  const key = `${file}`;
  try {
    const mtime = fs.statSync(file).mtimeMs;
    const hit = cache.get(key);
    if (hit && hit.mtime === mtime) return hit.dict;
    const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache.set(key, { mtime, dict });
    return dict;
  } catch {
    return null;
  }
}

// → { t(key, vars), locale }
function translator(i18nDir, code) {
  const fallback = load(i18nDir, 'en') || {};
  const safe = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(code || '') ? code : 'en';
  const dict = (safe !== 'en' && load(i18nDir, safe)) || fallback;
  const t = (key, vars) => {
    let s = dict[key] ?? fallback[key] ?? key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
    return s;
  };
  return { t, locale: dict._locale || fallback._locale || 'en-GB' };
}

module.exports = { translator };
