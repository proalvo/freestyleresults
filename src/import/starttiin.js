// starttiin.fi integration: start lists → normalized athlete rows.
//
// starttiin.fi is the online registration system of the Finnish Canoeing and Rowing
// Federation. Its JSON interface gives the start lists of one race (competition):
//
//   GET https://www.starttiin.fi/api/public/races/{raceId}/starts
//   Authorization: Bearer {API-avain}
//
// Every competition has its own raceId and API key (API-avain).
//
// Mapping (one row per competitor, in the same row format as ./csv.js):
//   startLists[].name                          → class code (= event code, must exist)
//   startLists[].competitors[].startOrder      → seed (rows are sorted by it)
//   startLists[].competitors[].competitionNumber → bib
//   startLists[].competitors[].participants[0].name → first name + last name, split at
//                                                the last space ("Mette Maarit Mäkinen" →
//                                                "Mette Maarit" + "Mäkinen")
//   startLists[].competitors[].teamName        → club
//   country                                    → FIN (not in the data)
//   group                                      → by start order, groups of `groupSize`
//                                                (the start lists have no groups)
const { splitGroups } = require('../startlists');

const BASE_URL = 'https://www.starttiin.fi';
const DEFAULT_COUNTRY = 'FIN';
const DEFAULT_GROUP_SIZE = 5;
const TIMEOUT_MS = 20000;
const RACE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

class StarttiinError extends Error {
  constructor(key, status, detail) {
    super(detail || key);
    this.key = key;          // i18n key for the UI
    this.status = status;    // HTTP status for our own answer
  }
}

const startsUrl = (raceId, baseUrl = BASE_URL) =>
  `${baseUrl.replace(/\/+$/, '')}/api/public/races/${encodeURIComponent(raceId)}/starts`;

// "Mette Maarit Mäkinen" → { firstName: "Mette Maarit", lastName: "Mäkinen" }
function splitName(full) {
  const name = String(full || '').trim().replace(/\s+/g, ' ');
  const at = name.lastIndexOf(' ');
  if (at < 0) return { firstName: '', lastName: name };
  return { firstName: name.slice(0, at), lastName: name.slice(at + 1) };
}

// Fetches the start lists. Returns the parsed JSON; throws StarttiinError.
async function fetchStarts({ raceId, apiKey, fetchImpl = globalThis.fetch, baseUrl = BASE_URL, timeoutMs = TIMEOUT_MS }) {
  const id = String(raceId || '').trim();
  const key = String(apiKey || '').trim();
  if (!id) throw new StarttiinError('starttiin.err.raceIdRequired', 422);
  if (!RACE_ID_RE.test(id)) throw new StarttiinError('starttiin.err.raceIdInvalid', 422);
  if (!key) throw new StarttiinError('starttiin.err.apiKeyRequired', 422);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(startsUrl(id, baseUrl), {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
      signal: ctrl.signal
    });
  } catch (err) {
    throw new StarttiinError(err && err.name === 'AbortError' ? 'starttiin.err.timeout' : 'starttiin.err.network', 502, err && err.message);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new StarttiinError('starttiin.err.unauthorized', 409);
  if (res.status === 404) throw new StarttiinError('starttiin.err.notFound', 409);
  if (res.status === 429) throw new StarttiinError('starttiin.err.tooMany', 409);
  if (!res.ok) throw new StarttiinError('starttiin.err.server', 502, `HTTP ${res.status}`);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new StarttiinError('starttiin.err.notJson', 502);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.startLists)) throw new StarttiinError('starttiin.err.format', 502);
  return data;
}

// Start lists (the `startLists` array of the answer) → athlete rows, event by event in
// the order of the data, athletes by start order. Nothing is limited here: the usual
// answer has up to about 100 athletes, but any number is handled.
function rowsFromStartLists(startLists, { groupSize = DEFAULT_GROUP_SIZE } = {}) {
  const size = Number.isInteger(groupSize) && groupSize >= 1 ? groupSize : DEFAULT_GROUP_SIZE;
  const rows = [];
  const lists = [];
  let line = 0;
  for (const list of Array.isArray(startLists) ? startLists : []) {
    if (!list || typeof list !== 'object') continue;
    const code = String(list.name ?? '').trim();
    const competitors = (Array.isArray(list.competitors) ? list.competitors : [])
      .filter((c) => c && typeof c === 'object')
      .map((c, i) => ({ c, i }))
      // By start order; competitors without one keep their place after the others.
      .sort((a, b) => (Number.isFinite(Number(a.c.startOrder)) ? Number(a.c.startOrder) : Infinity)
        - (Number.isFinite(Number(b.c.startOrder)) ? Number(b.c.startOrder) : Infinity) || a.i - b.i)
      .map((x) => x.c);
    lists.push({ id: list.id ?? null, code, date: list.date ?? null, type: list.type ?? null, athletes: competitors.length });
    const groups = splitGroups(competitors, size);
    groups.forEach((members, g) => {
      for (const c of members) {
        line += 1;
        const people = Array.isArray(c.participants) ? c.participants.filter((p) => p && p.name) : [];
        const { firstName, lastName } = splitName(people[0] && people[0].name);
        const warnings = [];
        if (people.length > 1) warnings.push({ key: 'starttiin.warn.moreParticipants', params: { n: people.length } });
        rows.push({
          line,
          classCode: code,
          startOrder: c.startOrder ?? null,
          firstName,
          lastName,
          bib: c.competitionNumber == null ? '' : String(c.competitionNumber),
          group: String(g + 1),
          country: DEFAULT_COUNTRY,
          club: String(c.teamName || (people[0] && people[0].club) || '').trim(),
          icfId: '',
          nfId: '',
          sourceWarnings: warnings
        });
      }
    });
  }
  return { rows, lists };
}

module.exports = {
  fetchStarts, rowsFromStartLists, splitName, startsUrl, StarttiinError,
  BASE_URL, DEFAULT_COUNTRY, DEFAULT_GROUP_SIZE
};
