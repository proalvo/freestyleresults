// Minimal i18n: one JSON dictionary per language in /i18n/<code>.json.
let dict = {};
let fallback = {};
export let locale = 'en-GB';

async function fetchDict(code) {
  const res = await fetch(`i18n/${encodeURIComponent(code)}.json`);
  if (!res.ok) throw new Error(`No translations for ${code}`);
  return res.json();
}

export async function loadLanguage(code) {
  fallback = await fetchDict('en');
  try {
    dict = code === 'en' ? fallback : await fetchDict(code);
  } catch {
    dict = fallback;
  }
  locale = dict._locale || fallback._locale || code;
  document.documentElement.lang = code;
}

// t('edit.created', { date: '1.1.2026' })
export function t(key, vars) {
  let s = dict[key] ?? fallback[key] ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  return s;
}

// Fills elements marked with data-i18n (text) / data-i18n-aria (aria-label).
export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
}

// "2026-06-12" → localized short date, without time-zone shifts.
export function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' })
    .format(new Date(y, m - 1, d));
}

export function formatDateTime(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
}
