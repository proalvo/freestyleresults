// Test of the 0-score fix against the real judging routes (head judge + judge tablets)
// and db/schema.sql. Run: node test-zero-run.js
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow, uuidv7 } = require('./src/repo');
const { judgingRouter } = require('./src/api/judging');
const { judgeRouter } = require('./src/api/judge');
const { overlayRouter } = require('./src/api/overlay');
const { runMigrations } = require('./src/migrations');

// ---- Database and a small competition ------------------------------------
function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(fs.readFileSync(path.join(__dirname, 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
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
test('the reported case: 0 run, Next athlete before the judges confirm', async () => {
  const db = newDb();
  const { comp, phase, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    assert.equal(a.sheets.length, 3);
    assert.ok(a.sheets.every((s) => s.judge_score_id), 'every judge has a sheet as soon as the athlete is on the water');
    assert.ok(a.sheets.every((s) => s.state === 'scoring' && !s.started), 'empty sheets still show "waiting for the judge"');

    // Head judge sends the next athlete before anyone pressed anything.
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    assert.equal(b.is_current, true);

    // The judges are brought back to athlete A first.
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), a.run.id, `judge ${s} goes back to athlete A`);
    for (const s of [1, 2, 3]) await zero(api, s, a.run.id);

    // Head judge accepts 0.
    const accepted = ok(await api.post(`/judging/runs/${a.run.id}/accept`));
    assert.equal(accepted.run.status, 'confirmed');
    assert.equal(accepted.run.final_score, 0);

    // Then the judges move on to athlete B.
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), b.run.id, `judge ${s} then scores athlete B`);
    for (const s of [1, 2, 3]) await scoreLoop(api, s, b.run.id, loop.id);
    assert.equal(ok(await api.post(`/judging/runs/${b.run.id}/accept`)).run.final_score, 50);

    // The 0 can be reopened and accepted again.
    const reopened = ok(await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 2 }));
    assert.equal(reopened.run.status, 'review');
    assert.equal(await task(api, 2), a.run.id, 'judge 2 is brought back to the reopened 0 run');
    ok(await api.post(`/judge/2/runs/${a.run.id}/confirm`));
    assert.equal(ok(await api.post(`/judging/runs/${a.run.id}/accept`)).run.final_score, 0);

    // Athlete C scores 0 the normal way; the phase can be finished.
    const c = ok(await api.post('/judging/current', { phase_entry_id: pes[2], run_number: 1 }));
    for (const s of [1, 2, 3]) await zero(api, s, c.run.id);
    ok(await api.post(`/judging/runs/${c.run.id}/accept`));
    ok(await api.post(`/judging/phases/${phase.id}/finish`));
    const ranks = db.prepare('SELECT start_order, rank, total_score FROM phase_entry WHERE phase_id = ? ORDER BY start_order').all(phase.id);
    assert.deepEqual(ranks.map((r) => [r.rank, Number(r.total_score)]), [[2, 0], [1, 50], [2, 0]]);
  } finally { api.close(); }
});

test('two athletes skipped in a row: judges score them oldest first', async () => {
  const db = newDb();
  const { comp, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    ok(await api.post('/judging/current', { phase_entry_id: pes[2], run_number: 1 }));
    assert.equal(await task(api, 1), a.run.id);
    await zero(api, 1, a.run.id);
    assert.equal(await task(api, 1), b.run.id);
  } finally { api.close(); }
});

test('one judge entered moves, another had nothing: both can finish after Next athlete', async () => {
  const db = newDb();
  const { comp, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    ok(await api.post(`/judge/1/runs/${a.run.id}/moves`, { id: uuidv7(), move_id: loop.id, bonuses: [] }));
    const detail = ok(await api.get(`/judging/runs/${a.run.id}`));
    assert.equal(detail.run.status, 'judging', 'first move puts the run in judging');
    assert.equal(detail.sheets[0].started, true);
    assert.equal(detail.sheets[1].started, false);
    ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), a.run.id);
    ok(await api.post(`/judge/1/runs/${a.run.id}/review`));
    ok(await api.post(`/judge/1/runs/${a.run.id}/confirm`));
    await zero(api, 2, a.run.id);
    await zero(api, 3, a.run.id);
    assert.equal(ok(await api.post(`/judging/runs/${a.run.id}/accept`)).run.final_score, 16.67);
  } finally { api.close(); }
});

test('a phase with 2 judges gets 2 sheets; judge 3 is not used', async () => {
  const db = newDb();
  const { comp, pes } = seed(db, { judges: 2 });
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score WHERE run_id = ?').get(a.run.id).n, 2);
    const s3 = ok(await api.get('/judge/3/state'));
    assert.equal(s3.task, null);
    assert.equal(s3.not_judging, true);
  } finally { api.close(); }
});

test('putting the same athlete on the water again makes no extra sheets', async () => {
  const db = newDb();
  const { comp, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score WHERE run_id = ?').get(a.run.id).n, 3);
  } finally { api.close(); }
});

test('a stuck run from before the fix: Reopen gives the judge a sheet', async () => {
  const db = newDb();
  const { comp, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    db.prepare('DELETE FROM judge_score WHERE run_id = ?').run(a.run.id);          // as the old version left it
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    assert.equal(await task(api, 1), b.run.id, 'without a sheet the judge follows the new athlete');
    const r = ok(await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 1 }));
    assert.equal(r.sheets[0].reopened, true);
    assert.equal(await task(api, 1), a.run.id, 'after Reopen the judge is brought back');
    const state = ok(await api.get('/judge/1/state'));
    assert.equal(state.task.screen, 'review');
    ok(await api.post(`/judge/1/runs/${a.run.id}/confirm`));
    assert.equal((await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 9 })).status, 404);
  } finally { api.close(); }
});

test('start-up data step repairs stuck runs in an existing database', async () => {
  const db = newDb();
  const { comp, pes } = seed(db);
  // An existing database at the current structure level; old data steps are done; it has
  // a run with no sheets and an accepted one.
  db.pragma(`user_version = ${require('./src/migrations').SCHEMA_VERSION}`);
  for (const key of ['data.competitionSlugs', 'data.retireIcf2026Formula']) {
    db.prepare('INSERT INTO sync_setting (key, value) VALUES (?, ?)').run(key, 'done');
  }
  const stuck = insertRow(db, 'run', { phase_entry_id: pes[0], run_number: 1, status: 'on_water' });
  const done = insertRow(db, 'run', { phase_entry_id: pes[1], run_number: 1, status: 'confirmed', final_score: 10 });
  runMigrations(db, { isNew: false });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score WHERE run_id = ?').get(stuck.id).n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score WHERE run_id = ?').get(done.id).n, 0, 'accepted runs are left alone');
  runMigrations(db, { isNew: false });   // runs once
  assert.equal(db.prepare('SELECT COUNT(*) n FROM judge_score').get().n, 3);

  const api = await start(db, comp.id);
  try {
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), stuck.id);
    for (const s of [1, 2, 3]) await zero(api, s, stuck.id);
    assert.equal(ok(await api.post(`/judging/runs/${stuck.id}/accept`)).run.final_score, 0);
  } finally { api.close(); }
});

test('athlete overlay: judges started / done and the live score with sheets made up front', async () => {
  const db = newDb();
  const { comp, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  const run = async () => ok(await api.get('/overlay/athlete')).run;
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    let r = await run();
    assert.deepEqual([r.judges, r.judges_started, r.judges_done, r.live_score], [3, 0, 0, 0], 'nobody has started yet');

    ok(await api.post(`/judge/1/runs/${a.run.id}/moves`, { id: uuidv7(), move_id: loop.id, bonuses: [] }));
    r = await run();
    assert.deepEqual([r.judges_started, r.judges_done, r.live_score], [1, 0, 16.67], 'judge 1 entered a move');

    ok(await api.post(`/judge/2/runs/${a.run.id}/review`));   // judge 2: nothing to enter, goes to review
    r = await run();
    assert.deepEqual([r.judges_started, r.judges_done], [2, 1], 'judge 2 started by moving the empty sheet to review');

    // Judge 3 enters a move and goes to review.
    ok(await api.post(`/judge/3/runs/${a.run.id}/moves`, { id: uuidv7(), move_id: loop.id, bonuses: [] }));
    ok(await api.post(`/judge/3/runs/${a.run.id}/review`));
    r = await run();
    assert.deepEqual([r.judges_started, r.judges_done, r.live_score], [3, 2, 33.33]);

    for (const s of [1, 2, 3]) ok(await api.post(`/judge/${s}/runs/${a.run.id}/confirm`));
    ok(await api.post(`/judging/runs/${a.run.id}/accept`));
    r = await run();
    assert.deepEqual([r.scored, r.score, r.judges_started, r.judges_done], [true, 33.33, 3, 3]);

    // Next athlete: the overlay starts from zero again.
    ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    r = await run();
    assert.deepEqual([r.scored, r.judges_started, r.judges_done, r.live_score], [false, 0, 0, 0]);
  } finally { api.close(); }
});

test('normal flow is unchanged: judges confirm before Next athlete', async () => {
  const db = newDb();
  const { comp, loop, pes } = seed(db);
  const api = await start(db, comp.id);
  try {
    const a = ok(await api.post('/judging/current', { phase_entry_id: pes[0], run_number: 1 }));
    for (const s of [1, 2, 3]) await scoreLoop(api, s, a.run.id, loop.id);
    assert.equal((await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 1 })).status, 200);
    assert.equal((await api.post(`/judging/runs/${a.run.id}/reopen`, { slot: 1 })).status, 409, 'already open');
    ok(await api.post(`/judge/1/runs/${a.run.id}/confirm`));
    assert.equal(ok(await api.post(`/judging/runs/${a.run.id}/accept`)).run.final_score, 50);
    const b = ok(await api.post('/judging/current', { phase_entry_id: pes[1], run_number: 1 }));
    for (const s of [1, 2, 3]) assert.equal(await task(api, s), b.run.id);
    assert.equal((await api.post(`/judge/1/runs/${a.run.id}/confirm`)).status, 409, 'confirmed sheet stays closed');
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
