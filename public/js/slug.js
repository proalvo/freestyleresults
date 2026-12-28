// Competition addresses on the public website ("slugs"), for the Competitions form.
// The same rules as src/slug.js (the app server) and web/lib/slug.php (the website).
export const SLUG_MAX = 80;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// First path segments the website itself uses.
export const RESERVED = [
  'admin', 'api', 'assets', 'athletes', 'auth', 'competition', 'competitions', 'data', 'event', 'events', 'img', 'index',
  'install', 'lib', 'live', 'login', 'logout', 'pages', 'pair', 'results', 'site', 'teams'
];
const MAP = {
  ß: 'ss', æ: 'ae', Æ: 'ae', ø: 'o', Ø: 'o', œ: 'oe', Œ: 'oe', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', þ: 'th', Þ: 'th', ð: 'd', Ð: 'd', ı: 'i',
  '&': ' and ', '@': ' at '
};

function cut(s, max = SLUG_MAX) {
  if (s.length <= max) return s;
  const c = s.slice(0, max);
  const at = c.lastIndexOf('-');
  return (at > max / 2 ? c.slice(0, at) : c).replace(/-+$/, '');
}

// "Hämeenlinna Freestyle Open 2026!" → "hameenlinna-freestyle-open-2026"
export function slugify(text) {
  const s = String(text || '').replace(/[ßæÆøØœŒłŁđĐþÞðÐı&@]/g, (ch) => MAP[ch])
    .normalize('NFKD').replace(/\p{Mn}+/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cut(s);
}

// null when fine, otherwise the problem: 'format' or 'reserved'.
export function slugProblem(slug) {
  const s = String(slug || '');
  if (s.length < 2 || s.length > SLUG_MAX || !SLUG_RE.test(s)) return 'format';
  if (RESERVED.includes(s)) return 'reserved';
  return null;
}

// A slug from the name that can be used (never empty or reserved).
export function slugFromName(name) {
  const s = slugify(name);
  return slugProblem(s) ? cut(`competition-${s}`.replace(/-+$/, '')) : s;
}

