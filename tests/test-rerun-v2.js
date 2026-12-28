// Test of the Rerun button (the athlete makes the same run again) against the real judging routes (head judge + judge tablets)
// and db/schema.sql. Run: node tests/test-rerun-v2.js
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow, uuidv7 } = require('../src/repo');
const { judgingRouter } = require('../src/api/judging');
const { judgeRouter } = require('../src/api/judge');
const { overlayRouter } = require('../src/api/overlay');
const { runMigrations, SCHEMA_VERSION } = require('../src/migrations');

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



const sheetRows = (db, runId) => db.prepare('SELECT * FROM judge_score WHERE run_id = ? ORDER BY judge_slot, created_at').all(runId);

// ---------------------------------------------------------------------------
test('rerun while the judges are scoring: empty sheets, first attempt kept as replaced', async () => {
  const db = newDb();
  const { comp, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    await scoreLoop(api, 1, a.run.id, loop.id);                                    // J1 final 50
    ok(await api.post(`/judge/2/runs/${a.run.id}/moves`, { id: uuidv7(), move_id: loop.id, bonuses: [] }));  // J2 scoring 50

    const r = ok(await api.post(`/judging/runs/${a.run.id}/rerun`));
    assert.equal(r.run.rerun_count, 1);
    assert.equal(r.run.status, 'on_water');
    assert.equal(r.run.number, 1, 'same run number');
    assert.equal(r.is_current, true);
    assert.ok(r.sheets.every((s) => s.state === 'scoring' && !s.started && s.total === 0 && s.moves.length === 0), 'empty sheets');
    assert.deepEqual(r.sheets.map((s) => s.replaced_total), [50, 50, 0]);
    assert.equal(r.run.replaced_score, 33.33);

    const rows = sheetRows(db, a.run.id);
    assert.equal(rows.length, 6, 'three replaced + three new sheets');
    assert.equal(rows.filter((x) => x.status === 'replaced' && x.deleted_at).length, 3);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM scored_move sm JOIN judge_score js ON js.id = sm.judge_score_id
       WHERE js.run_id = ? AND js.status = 'replaced' AND sm.deleted_at IS NULL`).get(a.run.id).n, 2, 'first attempt moves are kept');

    // Every judge (also J1 who had confirmed) scores the run again.
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), a.run.id, `judge ${s} scores the rerun`);
    for (const s of [1, 2]) await zero(api, s, a.run.id);
    await scoreLoop(api, 3, a.run.id, loop.id);
    const acc = ok(await api.post(`/judging/runs/${a.run.id}/accept`));
    assert.equal(acc.run.final_score, 16.67, 'only the rerun counts');
  } finally { api.close(); }
});

test('rerun after the score was accepted, and a second rerun', async () => {
  const db = newDb();
  const { comp, phase, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    for (const s of [1, 2, 3]) await scoreLoop(api, s, a.run.id, loop.id);
    ok(await api.post(`/judging/runs/${a.run.id}/accept`));
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    for (const s of [1, 2, 3]) await zero(api, s, b.run.id);
    ok(await api.post(`/judging/runs/${b.run.id}/accept`));
    assert.equal(db.prepare('SELECT total_score FROM phase_entry WHERE id = ?').get(pes[0]).total_score, 50);

    // The head judge goes back to athlete A and sets a rerun.
    const r = ok(await api.post(`/judging/runs/${a.run.id}/rerun`));
    assert.equal(r.run.final_score, null, 'accepted score taken back');
    assert.equal(r.is_current, true, 'athlete A is on the water again');
    const pe = db.prepare('SELECT total_score, rank FROM phase_entry WHERE id = ?').get(pes[0]);
    assert.ok(pe.total_score == null || pe.total_score === 0, 'A has no score while the rerun is pending');
    const { phaseDetail } = require('../src/results-data');
    const phaseRow = db.prepare('SELECT * FROM phase WHERE id = ?').get(phase.id);
    const rowA = phaseDetail(db, phaseRow).rows.find((x) => x.bib === '1') || null;
    if (rowA) assert.ok(!JSON.stringify(rowA).includes('"score":50'), 'results don\'t show the replaced 50');

    // Second rerun before anyone scores: the sheets of the first rerun (all 0) are replaced.
    const r2 = ok(await api.post(`/judging/runs/${a.run.id}/rerun`));
    assert.equal(r2.run.rerun_count, 2);
    assert.equal(sheetRows(db, a.run.id).length, 9);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score WHERE run_id = ? AND deleted_at IS NULL').get(a.run.id).n, 3);
    for (const s of [1, 2, 3]) await scoreLoop(api, s, a.run.id, loop.id);
    assert.equal(ok(await api.post(`/judging/runs/${a.run.id}/accept`)).run.final_score, 50);

    // Then DNS on a run is refused for a rerun, and a finished phase can't be rerun.
    const c = ok(await api.post('/judging/current', { phase_entry_id: pes[2], run_number: 1 }));
    ok(await api.post(`/judging/runs/${c.run.id}/dns`));
    assert.equal((await api.post(`/judging/runs/${c.run.id}/rerun`)).status, 409, 'DNS run: undo DNS first');
    ok(await api.post(`/judging/phases/${phase.id}/finish`));
    assert.equal((await api.post(`/judging/runs/${a.run.id}/rerun`)).status, 409, 'finished phase');
  } finally { api.close(); }
});

test('a rerun can still be set as DNS; Undo DNS gives empty sheets, never the replaced ones', async () => {
  const db = newDb();
  const { comp, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    await scoreLoop(api, 1, a.run.id, loop.id);
    ok(await api.post(`/judging/runs/${a.run.id}/rerun`));
    const d = ok(await api.post(`/judging/runs/${a.run.id}/dns`));
    assert.equal(d.run.final_score, 0);
    const u = ok(await api.post(`/judging/runs/${a.run.id}/undo-dns`));
    assert.ok(u.sheets.every((s) => s.total === 0 && s.moves.length === 0));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM judge_score WHERE run_id = ? AND status = 'replaced'").get(a.run.id).n, 3);
  } finally { api.close(); }
});

test('migration 10: an existing database keeps its sheets and allows replaced ones', async () => {
  const db = newDb();
  const { comp, pes } = seed(db);
  // Rebuild the old shape: UNIQUE (run_id, judge_slot), no rerun_count, version 9.
  db.pragma('foreign_keys = OFF');
  db.exec(`DROP INDEX ux_judge_score_live; DROP INDEX ix_judge_score_run; ALTER TABLE run DROP COLUMN rerun_count;
    CREATE TABLE js_old AS SELECT * FROM judge_score; DROP TABLE judge_score;
    CREATE TABLE judge_score (id CHAR(36) NOT NULL PRIMARY KEY, run_id CHAR(36) NOT NULL REFERENCES run (id),
      judge_slot INTEGER NOT NULL, user_id CHAR(36) NOT NULL REFERENCES app_user (id), status VARCHAR(20) NOT NULL DEFAULT 'open',
      total_points INTEGER NOT NULL DEFAULT 0, submitted_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), deleted_at TEXT, row_version INTEGER NOT NULL DEFAULT 1,
      UNIQUE (run_id, judge_slot));
    DROP TABLE js_old; CREATE INDEX ix_judge_score_updated ON judge_score (updated_at);`);
  db.pragma('foreign_keys = ON');
  db.pragma('user_version = 9');
  for (const key of ['data.competitionSlugs', 'data.retireIcf2026Formula', 'data.missingJudgeSheets']) {
    db.prepare('INSERT OR IGNORE INTO sync_setting (key, value) VALUES (?, ?)').run(key, 'done');
  }
  const run = insertRow(db, 'run', { phase_entry_id: pes[0], run_number: 1, status: 'on_water' });
  const user = { id: require('../src/sheets').judgeUserId(db, 1) };
  insertRow(db, 'judge_score', { run_id: run.id, judge_slot: 1, user_id: user.id, total_points: 40, status: 'confirmed' });
  runMigrations(db, { isNew: false });
  assert.equal(db.pragma('user_version', { simple: true }), SCHEMA_VERSION);
  assert.equal(db.prepare('SELECT total_points FROM judge_score WHERE run_id = ?').get(run.id).total_points, 40);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  const api = await start(db, comp.id);
  try {
    ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    const r = ok(await api.post(`/judging/runs/${run.id}/rerun`));
    assert.equal(r.sheets[0].replaced_total, 40);
    assert.throws(() => insertRow(db, 'judge_score', { run_id: run.id, judge_slot: 1, user_id: user.id }), /UNIQUE/, 'only one live sheet per judge');
  } finally { api.close(); }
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



