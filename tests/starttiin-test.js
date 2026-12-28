// Test of the starttiin.fi integration against the real routes and db/schema.sql.
// A local server stands in for starttiin.fi (same path, Bearer API key, the example
// answer in tests/fixtures/starttiin.json). Run: node tests/starttiin-test.js
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow } = require('../src/repo');
const { runMigrations } = require('../src/migrations');
const { starttiinRouter } = require('../src/api/starttiin');
const { athletesRouter } = require('../src/api/athletes');
const { splitName, rowsFromStartLists, startsUrl } = require('../src/import/starttiin');

const ROOT = path.join(__dirname, '..');
const EXAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/starttiin.json'), 'utf8'));
const RACE = '59h3i8h5ei9c4';
const KEY = 'sk_test_0123456789abcdef';

function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(fs.readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
  db.pragma('foreign_keys = ON');
  runMigrations(db, { isNew: true });
  return db;
}

function seed(db, codes) {
  const rs = insertRow(db, 'rule_set', { code: 'TEST', name: 'Test rules', discipline: 'surface' });
  const comp = insertRow(db, 'competition', { name: 'Test Open', slug: 'test-open' });
  const events = {};
  for (const code of codes) events[code] = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, code, name: code });
  return { comp, rs, events };
}

// starttiin.fi stand-in. `answer` can be swapped per test.
async function fakeStarttiin() {
  const state = { answer: EXAMPLE, status: 200, requests: [] };
  const server = http.createServer((req, res) => {
    state.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    const m = req.url.match(/^\/api\/public\/races\/([^/]+)\/starts$/);
    if (req.method !== 'GET' || !m) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"not found"}'); }
    if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"unauthorized"}'); }
    if (decodeURIComponent(m[1]) !== RACE) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"no race"}'); }
    if (state.status !== 200) { res.writeHead(state.status); return res.end('oops'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(typeof state.answer === 'string' ? state.answer : JSON.stringify(state.answer));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { state, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function start(db, baseUrl) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const emitted = [];
  const emit = (e, d) => emitted.push([e, d]);
  app.use('/api', athletesRouter({ db, emit }));
  app.use('/api', starttiinRouter({ db, emit, baseUrl }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: 'error.server' }); });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { emitted, close: () => server.close(), get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
}

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const entries = (db, eventId) => db.prepare(`
  SELECT en.bib, en.seed, en.start_group, a.first_name, a.last_name, a.country_code, c.name AS club
    FROM entry en JOIN athlete a ON a.id = en.athlete_id LEFT JOIN club c ON c.id = a.club_id
   WHERE en.event_id = ? AND en.deleted_at IS NULL ORDER BY en.seed`).all(eventId);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
test('name is split at the last space', () => {
  assert.deepEqual(splitName('Mette Maarit Mäkinen'), { firstName: 'Mette Maarit', lastName: 'Mäkinen' });
  assert.deepEqual(splitName('  Kari   Nykänen '), { firstName: 'Kari', lastName: 'Nykänen' });
  assert.deepEqual(splitName('Madonna'), { firstName: '', lastName: 'Madonna' });
  assert.deepEqual(splitName(''), { firstName: '', lastName: '' });
});

test('URL is the starttiin.fi start lists of the race', () => {
  assert.equal(startsUrl(RACE), 'https://www.starttiin.fi/api/public/races/59h3i8h5ei9c4/starts');
});

test('mapping of the example answer', () => {
  const { rows, lists } = rowsFromStartLists(EXAMPLE.startLists);
  assert.equal(rows.length, 11);
  assert.deepEqual(lists.map((l) => [l.code, l.athletes]), [['K1W45', 3], ['K1M45', 8]]);
  const kari = rows.find((r) => r.lastName === 'Nykänen');
  assert.deepEqual(
    { c: kari.classCode, f: kari.firstName, bib: kari.bib, club: kari.club, country: kari.country, so: kari.startOrder, g: kari.group },
    { c: 'K1M45', f: 'Kari', bib: '401', club: 'Tuus-Melojat', country: 'FIN', so: 1, g: '1' });
  // 8 athletes in groups of at most 5 → 4 + 4
  assert.deepEqual(rows.filter((r) => r.classCode === 'K1M45').map((r) => r.group), ['1', '1', '1', '1', '2', '2', '2', '2']);
  assert.deepEqual(rows.filter((r) => r.classCode === 'K1W45').map((r) => r.group), ['1', '1', '1']);
});

test('athletes are put in start order; groups follow the group size', () => {
  const list = { name: 'K1M', competitors: [3, 1, 2].map((n) => ({ startOrder: n, competitionNumber: 100 + n, teamName: 'X', participants: [{ name: `A B${n}` }] })) };
  const { rows } = rowsFromStartLists([list], { groupSize: 2 });
  assert.deepEqual(rows.map((r) => r.bib), ['101', '102', '103']);
  assert.deepEqual(rows.map((r) => r.group), ['1', '2', '2']);
});

test('more than one paddler in a boat gives a warning', () => {
  const list = { name: 'C2', competitors: [{ startOrder: 1, competitionNumber: 1, teamName: 'X', participants: [{ name: 'A One' }, { name: 'B Two' }] }] };
  const { rows } = rowsFromStartLists([list]);
  assert.equal(rows[0].lastName, 'One');
  assert.equal(rows[0].sourceWarnings[0].key, 'starttiin.warn.moreParticipants');
});

test('no hard limit on the number of athletes (500 in one start list)', () => {
  const competitors = Array.from({ length: 500 }, (_, i) => ({ startOrder: i + 1, competitionNumber: i + 1, teamName: 'Club', participants: [{ name: `Paddler Number${i}` }] }));
  const { rows } = rowsFromStartLists([{ name: 'K1M', competitors }]);
  assert.equal(rows.length, 500);
  assert.equal(new Set(rows.map((r) => r.group)).size, 100);
});

// ---------------------------------------------------------------------------
test('wrong API key and wrong raceId are reported; the key goes in the Authorization header', async () => {
  const db = newDb();
  const { comp } = seed(db, ['K1M45', 'K1W45']);
  const fake = await fakeStarttiin();
  const api = await start(db, fake.base);
  try {
    const bad = await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: 'sk_wrong' });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error, 'starttiin.err.unauthorized');
    assert.equal(fake.state.requests[0].auth, 'Bearer sk_wrong');
    assert.equal(fake.state.requests[0].method, 'GET');
    assert.equal(fake.state.requests[0].url, `/api/public/races/${RACE}/starts`);

    const nf = await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: 'nosuchrace', api_key: KEY });
    assert.equal(nf.body.error, 'starttiin.err.notFound');

    const empty = await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: '', api_key: '' });
    assert.equal(empty.status, 422);
    assert.deepEqual(empty.body.errors, { race_id: 'starttiin.err.raceIdRequired', api_key: 'starttiin.err.apiKeyRequired' });

    const slash = await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: '../x', api_key: KEY });
    assert.equal(slash.body.errors.race_id, 'starttiin.err.raceIdInvalid');

    fake.state.status = 500;
    assert.equal((await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY })).body.error, 'starttiin.err.server');
    fake.state.status = 200;
    fake.state.answer = '<html>maintenance</html>';
    assert.equal((await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY })).body.error, 'starttiin.err.notJson');
    fake.state.answer = { raceId: RACE, startLists: [] };
    assert.equal((await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY })).body.error, 'starttiin.err.noStartLists');
  } finally { api.close(); fake.close(); }
});

test('starttiin.fi not reachable', async () => {
  const db = newDb();
  const { comp } = seed(db, ['K1M45']);
  const api = await start(db, 'http://127.0.0.1:1');
  try {
    const r = await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY });
    assert.equal(r.status, 502);
    assert.equal(r.body.error, 'starttiin.err.network');
  } finally { api.close(); }
});

test('missing event: warning in the check, saving is refused even with skip errors', async () => {
  const db = newDb();
  const { comp } = seed(db, ['K1M45']);          // K1W45 is missing
  const fake = await fakeStarttiin();
  const api = await start(db, fake.base);
  try {
    const check = ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY, group_size: 5 }));
    assert.deepEqual(check.starttiin.missing_events, ['K1W45']);
    assert.ok(check.events.find((e) => e.code === 'K1W45' && e.unknown));
    assert.equal(check.counts.errors, 3);
    assert.equal(check.data.length, 2);
    const before = db.prepare('SELECT COUNT(*) n FROM athlete').get().n;
    const imp = await api.post(`/competitions/${comp.id}/import/starttiin`, { race_id: RACE, data: check.data, group_size: 5, skipErrors: true });
    assert.equal(imp.status, 409);
    assert.equal(imp.body.error, 'starttiin.missingEvents');
    assert.deepEqual(imp.body.codes, ['K1W45']);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM athlete').get().n, before, 'nothing saved');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM athlete_import').get().n, 0);
  } finally { api.close(); fake.close(); }
});

test('preview, then import saves exactly the previewed start lists', async () => {
  const db = newDb();
  const { comp, events } = seed(db, ['K1M45', 'K1W45']);
  const fake = await fakeStarttiin();
  const api = await start(db, fake.base);
  try {
    const check = ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY, group_size: 5 }));
    assert.deepEqual(check.starttiin.missing_events, []);
    assert.equal(check.counts.rows, 11);
    assert.equal(check.counts.newAthletes, 11);
    assert.equal(check.counts.errors, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM athlete').get().n, 0, 'the check saves nothing');
    const row = check.rows.find((r) => r.lastName === 'Hämäläinen');
    assert.equal(row.startOrder, 8);
    assert.equal(row.seed, 8);

    // starttiin.fi changes after the preview: the import still uses the previewed data.
    fake.state.answer = { raceId: RACE, startLists: [] };
    const requests = fake.state.requests.length;
    const s = ok(await api.post(`/competitions/${comp.id}/import/starttiin`, { race_id: RACE, data: check.data, group_size: 5, mode: 'keep' }));
    assert.equal(fake.state.requests.length, requests, 'import does not fetch again');
    assert.deepEqual({ added: s.added, updated: s.updated, removed: s.removed, skipped: s.skipped }, { added: 11, updated: 0, removed: 0, skipped: 0 });

    const men = entries(db, events.K1M45.id);
    assert.deepEqual(men.map((e) => [e.seed, e.bib, e.start_group, e.first_name, e.last_name, e.country_code, e.club]), [
      [1, '401', 1, 'Kari', 'Nykänen', 'FIN', 'Tuus-Melojat'],
      [2, '402', 1, 'Ville', 'Eronen', 'FIN', 'Melanvilauttajat'],
      [3, '403', 1, 'Olli', 'Nyrhilä', 'FIN', 'Kyrönjoen Koskihäjyt'],
      [4, '404', 1, 'Mikko', 'Pahkala', 'FIN', 'Oulun Seudun Melojat'],
      [5, '405', 2, 'Juhani', 'Kalsi', 'FIN', 'Joensuun Kauhojat'],
      [6, '406', 2, 'Tommi', 'Matila', 'FIN', 'Oulun Seudun Melojat'],
      [7, '407', 2, 'Tuomo', 'Rautio', 'FIN', 'Kohina -koskimelonta'],
      [8, '408', 2, 'Jyri', 'Hämäläinen', 'FIN', 'Merimelojat']
    ]);
    assert.deepEqual(entries(db, events.K1W45.id).map((e) => e.last_name), ['Virtanen', 'Mela', 'Koskinen']);
    // "Oulun Seudun Melojat" and "Tuus-Melojat" appear twice but are one club each.
    assert.equal(db.prepare("SELECT COUNT(*) n FROM club WHERE name = 'Tuus-Melojat'").get().n, 1);

    const hist = db.prepare('SELECT * FROM athlete_import').all();
    assert.equal(hist.length, 1);
    assert.equal(hist[0].method, 'starttiin');
    assert.equal(hist[0].source, `starttiin.fi · ${RACE}`);
    assert.ok(api.emitted.some(([e]) => e === 'athletes:changed'));

    // Same start lists again: athletes are found and updated, not duplicated.
    fake.state.answer = EXAMPLE;
    const again = ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY }));
    assert.equal(again.counts.found, 11);
    const s2 = ok(await api.post(`/competitions/${comp.id}/import/starttiin`, { race_id: RACE, data: again.data }));
    assert.equal(s2.added, 0);
    assert.equal(s2.updated, 11);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM athlete').get().n, 11);
  } finally { api.close(); fake.close(); }
});

test('raceId and API key are remembered per competition', async () => {
  const db = newDb();
  const { comp } = seed(db, ['K1M45', 'K1W45']);
  const other = insertRow(db, 'competition', { name: 'Other Open', slug: 'other-open' });
  const fake = await fakeStarttiin();
  const api = await start(db, fake.base);
  try {
    assert.deepEqual(ok(await api.get(`/competitions/${comp.id}/import/starttiin`)), { race_id: '', has_api_key: false, api_key_hint: '', group_size: 5 });
    ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY, group_size: 4 }));
    const saved = ok(await api.get(`/competitions/${comp.id}/import/starttiin`));
    assert.deepEqual(saved, { race_id: RACE, has_api_key: true, api_key_hint: `…${KEY.slice(-4)}`, group_size: 4 });
    assert.ok(!JSON.stringify(saved).includes(KEY), 'the key itself is never sent to the browser');
    // Empty key = the remembered one
    ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: '' }));
    assert.equal(fake.state.requests.at(-1).auth, `Bearer ${KEY}`);
    // Another competition has its own (none yet)
    assert.equal(ok(await api.get(`/competitions/${other.id}/import/starttiin`)).has_api_key, false);
    const r = await api.post(`/competitions/${other.id}/import/starttiin/check`, { race_id: RACE, api_key: '' });
    assert.equal(r.body.errors.api_key, 'starttiin.err.apiKeyRequired');
  } finally { api.close(); fake.close(); }
});

test('bib already used in the competition is an error the admin can skip', async () => {
  const db = newDb();
  const { comp, events } = seed(db, ['K1M45', 'K1W45']);
  const a = insertRow(db, 'athlete', { first_name: 'Someone', last_name: 'Else', country_code: 'FIN' });
  insertRow(db, 'entry', { event_id: events.K1M45.id, athlete_id: a.id, bib: '401', seed: 1, start_group: 1, status: 'entered' });
  const fake = await fakeStarttiin();
  const api = await start(db, fake.base);
  try {
    const check = ok(await api.post(`/competitions/${comp.id}/import/starttiin/check`, { race_id: RACE, api_key: KEY }));
    assert.equal(check.counts.errors, 1);
    assert.equal((await api.post(`/competitions/${comp.id}/import/starttiin`, { race_id: RACE, data: check.data })).body.error, 'import.hasErrors');
    const s = ok(await api.post(`/competitions/${comp.id}/import/starttiin`, { race_id: RACE, data: check.data, skipErrors: true }));
    assert.equal(s.added, 10);
    assert.equal(s.skipped, 1);
  } finally { api.close(); fake.close(); }
});

// ---------------------------------------------------------------------------
(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (err) {
      failed++;
      console.log(`FAIL ${name}\n     ${err.stack.split('\n').slice(0, 4).join('\n     ')}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
