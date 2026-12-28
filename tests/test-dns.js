// Test of the DNS (did not start) button against the real judging routes (head judge + judge tablets)
// and db/schema.sql. Run: node tests/test-dns.js
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow, uuidv7 } = require('../src/repo');
const { judgingRouter } = require('../src/api/judging');
const { judgeRouter } = require('../src/api/judge');
const { overlayRouter } = require('../src/api/overlay');
const { runMigrations } = require('../src/migrations');

// ---- Database and a small competition ------------------------------------
function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
  db.pragma('foreign_keys = ON');
  return db;
}

function seed(db, { judges = 3, athletes = 3 } = {}) {
  const rs = insertRow(db, 'rule_set', { code: 'TEST', name: 'Test rules', discipline: 'surface' });
  const loop = insertRow(db, 'move', { rule_set_id: rs.id, code: 'LOOP', name: 'Loop', short_label: 'Loop', base_points: 50 });
  const comp = insertRow(db, 'competition', { name: 'Test Open' });
  const ev = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, code: 'K1M', name: 'K1 Men' });
  const phase = insertRow(db, 'phase', { event_id: ev.id, phase_type: 'final', name: 'Final', sequence: 1, judge_count: judges });
  const heat = insertRow(db, 'heat', { phase_id: phase.id, heat_number: 1 });
  const pes = [];
  for (let i = 1; i <= athletes; i++) {
    const a = insertRow(db, 'athlete', { first_name: `First${i}`, last_name: `Last${i}` });
    const en = insertRow(db, 'entry', { event_id: ev.id, athlete_id: a.id, bib: String(i), seed: i, start_group: 1 });
    pes.push(insertRow(db, 'phase_entry', { phase_id: phase.id, entry_id: en.id, heat_id: heat.id, start_order: i }).id);
  }
  return { comp, phase, loop, pes };
}

// ---- Server ---------------------------------------------------------------
async function start(db, competitionId) {
  const store = { activeCompetitionId: competitionId };
  const settings = { get: (k) => store[k], set: (k, v) => { store[k] = v; } };
  const app = express();
  app.use(express.json());
  const emit = () => {};
  app.use('/api', judgingRouter({ db, settings, emit }));
  app.use('/api', judgeRouter({ db, settings, emit }));
  app.use('/api', overlayRouter({ db, settings }));
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    close: () => server.close(),
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b)
  };
}

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const task = async (api, slot) => (ok(await api.get(`/judge/${slot}/state`)).task || {}).run_id || null;
const zero = async (api, slot, runId) => {             // judge with nothing to enter: Review score, Confirm score
  ok(await api.post(`/judge/${slot}/runs/${runId}/review`));
  ok(await api.post(`/judge/${slot}/runs/${runId}/confirm`));
};
const scoreLoop = async (api, slot, runId, moveId) => {
  ok(await api.post(`/judge/${slot}/runs/${runId}/moves`, { id: uuidv7(), move_id: moveId, bonuses: [] }));
  ok(await api.post(`/judge/${slot}/runs/${runId}/review`));
  ok(await api.post(`/judge/${slot}/runs/${runId}/confirm`));
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });


// ---------------------------------------------------------------------------
test('DNS: head judge sets 0 without the judges, judges skip to the next athlete', async () => {
  const db = newDb();
  const { comp, phase, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    // Judge 1 already started entering moves; DNS still wins.
    ok(await api.post(`/judge/1/runs/${a.run.id}/moves`, { id: uuidv7(), move_id: loop.id, bonuses: [] }));
    const d = ok(await api.post(`/judging/runs/${a.run.id}/dns`));
    assert.equal(d.run.status, 'confirmed');
    assert.equal(d.run.final_score, 0);
    assert.equal(d.run.is_dns, true);
    assert.equal(ok(await api.post(`/judging/runs/${a.run.id}/dns`)).run.is_dns, true, 'a second tap is harmless');
    assert.equal((await api.post(`/judging/runs/${a.run.id}/accept`)).status, 409, 'DNS run is not accepted');
    assert.equal((await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 1 })).status, 409, 'DNS run is not reopened');
    assert.equal((await api.post(`/judge/1/runs/${a.run.id}/review`)).status, 409, 'judge cannot edit a DNS run');

    // Judges have no task for the DNS run; next athlete goes straight to them.
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), b.run.id, `judge ${s} scores athlete B`);
    for (const s of [1, 2, 3]) await scoreLoop(api, s, b.run.id, loop.id);
    ok(await api.post(`/judging/runs/${b.run.id}/accept`));

    // Undo DNS: the run goes back to judging and the judges get their sheets back.
    const u = ok(await api.post(`/judging/runs/${a.run.id}/undo-dns`));
    assert.equal(u.run.is_dns, false);
    assert.notEqual(u.run.status, 'confirmed');
    assert.equal((await api.post(`/judging/runs/${a.run.id}/undo-dns`)).status, 409, 'not DNS any more');
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), a.run.id, `judge ${s} is brought back to athlete A`);
    for (const s of [2, 3]) await zero(api, s, a.run.id);
    ok(await api.post(`/judge/1/runs/${a.run.id}/review`));
    ok(await api.post(`/judge/1/runs/${a.run.id}/confirm`));
    ok(await api.post(`/judging/runs/${a.run.id}/accept`));

    // DNS again for athlete C; the phase can be finished and C ranks with 0.
    const c = ok(await api.post('/judging/current', { phase_entry_id: pes[2], run_number: 1 }));
    ok(await api.post(`/judging/runs/${c.run.id}/dns`));
    ok(await api.post(`/judging/phases/${phase.id}/finish`));
    const row = db.prepare('SELECT rank, total_score FROM phase_entry WHERE id = ?').get(pes[2]);
    assert.equal(row.total_score, 0);
    assert.equal(row.rank, 3);
    const { phaseDetail } = require('../src/results-data');
    const pd = phaseDetail(db, db.prepare('SELECT * FROM phase WHERE id = ?').get(phase.id));
    const json = JSON.stringify(pd);
    assert.ok(/"dns":true/.test(json), 'results data marks the DNS run');
  } finally { api.close(); }
});

test('migrations add run.is_dns to an older database', async () => {
  const db = newDb();
  db.exec('ALTER TABLE run DROP COLUMN is_dns; ALTER TABLE run DROP COLUMN rerun_count');
  db.pragma('user_version = 8');
  runMigrations(db, { isNew: false });
  const cols = db.prepare('PRAGMA table_info(run)').all().map((c) => c.name);
  assert.ok(cols.includes('is_dns'));
  assert.equal(db.pragma('user_version', { simple: true }), require('../src/migrations').SCHEMA_VERSION);
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log(`ok    ${t.name}`); }
    catch (err) { failed++; console.log(`FAIL  ${t.name}\n      ${err.message}`); }
  }
  console.log(`\n${tests.length - failed} / ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();


