// Test of the score details on the Results page (Moves): the highest scoring move of
// the phase and every run's moves as mean values, against the real judging routes
// (head judge + judge tablets), the results routes and db/schema.sql.
// Run: node tests/test-score-details.js
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow, upsertChild, uuidv7 } = require('../src/repo');
const { judgingRouter } = require('../src/api/judging');
const { judgeRouter } = require('../src/api/judge');
const { resultsRouter } = require('../src/api/results');
const { computeRanking } = require('../src/ranking');

// ---- Database: a rule set with ICF 2026 points ----------------------------
function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
  db.pragma('foreign_keys = ON');
  return db;
}

function seed(db, { judges = 3, athletes = 2, ranking = 'best' } = {}) {
  const rs = insertRow(db, 'rule_set', { code: 'ICF', name: 'ICF', discipline: 'surface' });
  const bonus = (code, name, sort) => insertRow(db, 'bonus', { rule_set_id: rs.id, code, name, short_label: name, sort_order: sort });
  const b = { clean: bonus('CLEAN', 'Clean', 1), air: bonus('AIR', 'Air', 3), link: bonus('LINK', 'Link', 5), style: bonus('STYLE', 'Style', 6) };
  const move = (code, name, base, sided, sort, points, maxPerRun = 1) => {
    const m = insertRow(db, 'move', { rule_set_id: rs.id, code, name, short_label: name, base_points: base, is_sided: sided ? 1 : 0, sort_order: sort, max_per_run: maxPerRun });
    for (const [bon, p] of points) upsertChild(db, 'move_bonus', { move_id: m.id, bonus_id: bon.id }, { points: p });
    return m;
  };
  const m = {
    loop: move('LOOP', 'Loop', 60, false, 1, [[b.clean, 30], [b.air, 30]]),
    godzilla: move('SPACE_GODZILLA', 'Space Godzilla', 100, true, 2, [[b.clean, 50], [b.link, 30], [b.style, 30]]),
    blunt: move('BLUNT', 'Blunt', 50, true, 3, [[b.clean, 30], [b.air, 30]])
  };
  const comp = insertRow(db, 'competition', { name: 'Test Open' });
  const ev = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, code: 'K1M', name: 'K1 Men' });
  const phase = insertRow(db, 'phase', {
    event_id: ev.id, phase_type: 'final', name: 'Final', sequence: 1, judge_count: judges,
    ranking_method: ranking === 'sum2' ? 'sum_best_n' : 'best_run', counted_runs: ranking === 'sum2' ? 2 : 1
  });
  const heat = insertRow(db, 'heat', { phase_id: phase.id, heat_number: 1 });
  const pes = [];
  for (let i = 1; i <= athletes; i++) {
    const a = insertRow(db, 'athlete', { first_name: `First${i}`, last_name: `Last${i}` });
    const en = insertRow(db, 'entry', { event_id: ev.id, athlete_id: a.id, bib: String(i), seed: i, start_group: 1 });
    pes.push(insertRow(db, 'phase_entry', { phase_id: phase.id, entry_id: en.id, heat_id: heat.id, start_order: i }).id);
  }
  return { comp, phase, pes, m, b };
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
  app.use('/api', resultsRouter({ db, settings, emit }));
  const server = await new Promise((done) => { const s = app.listen(0, () => done(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { close: () => server.close(), get: (u) => call('GET', u), post: (u, body) => call('POST', u, body), store };
}

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

// One athlete's run. sheets: { slot: [[move, side, [bonuses]], …] } – a slot left out scores nothing.
async function makeRun(api, s, peId, runNumber, sheets, { accept = true, judges = 3 } = {}) {
  const run = ok(await api.post('/judging/current', { phase_entry_id: peId, run_number: runNumber }));
  const runId = run.run.id;
  for (let slot = 1; slot <= judges; slot++) {
    for (const [mv, side, bonuses] of sheets[slot] || []) {
      ok(await api.post(`/judge/${slot}/runs/${runId}/moves`, { id: uuidv7(), move_id: mv.id, side, bonuses: (bonuses || []).map((x) => x.id) }));
    }
    if (accept) {
      ok(await api.post(`/judge/${slot}/runs/${runId}/review`));
      ok(await api.post(`/judge/${slot}/runs/${runId}/confirm`));
    }
  }
  if (accept) ok(await api.post(`/judging/runs/${runId}/accept`));
  return runId;
}

const details = async (api, s, peId) => {
  const d = ok(await api.get(`/results/phases/${s.phase.id}/score-details?entry=${peId}`));
  return d.entries[peId];
};
const sumMeans = (run) => Math.round(run.moves.reduce((t, m) => t + m.mean, 0) * 100) / 100;

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
test('a move given by 2 of 3 judges is shown with the mean of all 3 (Loop 60 → 40)', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m } = s;
    await makeRun(api, s, s.pes[0], 1, { 1: [[m.loop]], 2: [[m.loop]], 3: [] });
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.runs.length, 1);
    const [loop] = d.runs[0].moves;
    assert.equal(loop.name, 'Loop');
    assert.equal(loop.side, null);
    assert.equal(loop.judges, 2);
    assert.equal(loop.mean, 40);
    assert.equal(d.runs[0].score, 40);
    assert.equal(d.runs[0].state, 'scored');
    assert.equal(d.runs[0].counted, true);
  } finally { api.close(); }
});

test('bonuses are counted per judge; the run\'s means add up to the run score', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, {
      1: [[m.loop, null, [b.air, b.clean]], [m.blunt, 'R', [b.clean]], [m.blunt, 'L']],
      2: [[m.loop, null, [b.air]], [m.blunt, 'R'], [m.blunt, 'L']],
      3: [[m.loop, null, [b.air]], [m.blunt, 'R', [b.clean]]]
    });
    const d = await details(api, s, s.pes[0]);
    const run = d.runs[0];
    assert.deepEqual(run.moves.map((x) => `${x.name}${x.side ? ` ${x.side}` : ''}`), ['Loop', 'Blunt R', 'Blunt L']);
    const [loop, bluntR, bluntL] = run.moves;
    assert.equal(loop.mean, 100);                          // (120 + 90 + 90) / 3
    assert.deepEqual(loop.bonuses.map((x) => [x.name, x.judges]), [['Clean', 1], ['Air', 3]]);
    assert.equal(bluntR.mean, 70);                         // (80 + 50 + 80) / 3
    assert.deepEqual(bluntR.bonuses.map((x) => [x.name, x.judges]), [['Clean', 2]]);
    assert.equal(bluntL.judges, 2);
    assert.equal(bluntL.mean, 33.33);
    assert.equal(run.score, 203.33);                       // mean of 220, 190, 200 … = 610 / 3
    assert.ok(Math.abs(sumMeans(run) - run.score) <= 0.02, `${sumMeans(run)} vs ${run.score}`);
  } finally { api.close(); }
});

test('highest scoring move: full points as one judge gave it, the same value the tie-break uses', async () => {
  const db = newDb();
  const s = seed(db, { ranking: 'sum2' });
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, { 1: [[m.loop, null, [b.air]]], 2: [[m.loop, null, [b.air]]], 3: [[m.loop]] });
    await makeRun(api, s, s.pes[0], 2, {
      1: [[m.loop], [m.godzilla, 'R', [b.clean, b.link, b.style]]],
      2: [[m.loop]],
      3: [[m.loop], [m.godzilla, 'R']]
    });
    const d = await details(api, s, s.pes[0]);
    assert.deepEqual(d.best_move, {
      name: 'Space Godzilla', full_name: 'Space Godzilla', side: 'R', points: 210, base_points: 100,
      bonuses: [{ name: 'Clean', points: 50 }, { name: 'Link', points: 30 }, { name: 'Style', points: 30 }],
      run_number: 2, judges: 1, mean_in_run: 103.33           // (210 + 0 + 100) / 3
    });
    const row = computeRanking(db, s.phase.id).rows.find((r) => r.pe.id === s.pes[0]);
    assert.equal(row.bestMove, d.best_move.points);
    assert.deepEqual(d.runs.map((r) => r.counted), [true, true]);   // best 2 added
  } finally { api.close(); }
});

test('highest scoring move: judges counts every judge who gave the move with those points', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, {
      1: [[m.godzilla, 'L', [b.clean]]], 2: [[m.godzilla, 'L', [b.clean]]], 3: [[m.godzilla, 'L']]
    });
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.best_move.points, 150);
    assert.equal(d.best_move.judges, 2);
    assert.equal(d.best_move.mean_in_run, 133.33);
  } finally { api.close(); }
});

test('a repeated move is shown once with each judge\'s counted attempt', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, {
      1: [[m.loop], [m.loop, null, [b.air]]], 2: [[m.loop, null, [b.air]]], 3: [[m.loop]]
    });
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.runs[0].moves.length, 1);
    const [loop] = d.runs[0].moves;
    assert.equal(loop.attempts, 2);
    assert.equal(loop.mean, 80);                           // (90 + 90 + 60) / 3
    assert.equal(d.runs[0].score, 80);
  } finally { api.close(); }
});

test('DNS: no moves, 0 points, and nothing from it counts for the highest move', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, { 1: [[m.loop]], 2: [[m.loop]], 3: [[m.loop]] });
    // Run 2: a judge starts scoring a big move, then the head judge sets DNS.
    const runId = await makeRun(api, s, s.pes[0], 2, { 1: [[m.godzilla, 'R', [b.clean]]] }, { accept: false });
    ok(await api.post(`/judging/runs/${runId}/dns`));
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.runs[1].state, 'dns');
    assert.equal(d.runs[1].score, 0);
    assert.deepEqual(d.runs[1].moves, []);
    assert.equal(d.best_move.name, 'Loop');
    assert.equal(d.best_move.points, 60);
  } finally { api.close(); }
});

test('rerun: only the new attempt is shown; the replaced sheets don\'t count', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    const runId = await makeRun(api, s, s.pes[0], 1, {
      1: [[m.godzilla, 'R', [b.clean]]], 2: [[m.godzilla, 'R']], 3: [[m.godzilla, 'R']]
    });
    ok(await api.post(`/judging/runs/${runId}/rerun`));
    for (let slot = 1; slot <= 3; slot++) {
      ok(await api.post(`/judge/${slot}/runs/${runId}/moves`, { id: uuidv7(), move_id: m.blunt.id, side: 'L', bonuses: [] }));
      ok(await api.post(`/judge/${slot}/runs/${runId}/review`));
      ok(await api.post(`/judge/${slot}/runs/${runId}/confirm`));
    }
    ok(await api.post(`/judging/runs/${runId}/accept`));
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.runs[0].rerun, true);
    assert.deepEqual(d.runs[0].moves.map((x) => x.name), ['Blunt']);
    assert.equal(d.runs[0].score, 50);
    assert.equal(d.best_move.name, 'Blunt');
    assert.equal(d.best_move.points, 50);
  } finally { api.close(); }
});

test('a run not accepted yet is provisional and not used for the highest move', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m, b } = s;
    await makeRun(api, s, s.pes[0], 1, { 1: [[m.loop]], 2: [[m.loop]], 3: [[m.loop]] });
    await makeRun(api, s, s.pes[0], 2, { 1: [[m.godzilla, 'L', [b.clean]]], 2: [[m.loop]] }, { accept: false });
    const d = await details(api, s, s.pes[0]);
    assert.equal(d.runs[1].state, 'provisional');
    assert.equal(d.runs[1].counted, false);
    assert.equal(d.runs[1].score, 70);                     // (150 + 60 + 0) / 3, so far
    // Each move is the only one on its judge's sheet, so their order is not tested here.
    assert.deepEqual(d.runs[1].moves.map((x) => [x.name, x.side, x.mean]).sort(), [['Loop', null, 20], ['Space Godzilla', 'L', 50]]);
    assert.equal(d.best_move.points, 60);
  } finally { api.close(); }
});

test('the divisor is the phase\'s judge count (2 judges)', async () => {
  const db = newDb();
  const s = seed(db, { judges: 2 });
  const api = await start(db, s.comp.id);
  try {
    await makeRun(api, s, s.pes[0], 1, { 1: [[s.m.loop]], 2: [] }, { judges: 2 });
    const d = ok(await api.get(`/results/phases/${s.phase.id}/score-details`));
    assert.equal(d.judge_count, 2);
    assert.equal(d.entries[s.pes[0]].runs[0].moves[0].mean, 30);
    // Without ?entry every athlete of the phase is there, also one with no runs.
    assert.deepEqual(d.entries[s.pes[1]], { best_move: null, runs: [] });
  } finally { api.close(); }
});

test('moves are in the order the judges entered them', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    const { m } = s;
    const order = [[m.blunt, 'R'], [m.loop], [m.godzilla, 'L'], [m.blunt, 'L']];
    await makeRun(api, s, s.pes[0], 1, { 1: order, 2: order, 3: [order[0], order[1], order[3]] });
    const d = await details(api, s, s.pes[0]);
    assert.deepEqual(d.runs[0].moves.map((x) => `${x.name}${x.side || ''}`), ['BluntR', 'Loop', 'Space GodzillaL', 'BluntL']);
  } finally { api.close(); }
});

test('a phase outside the active competition is not found', async () => {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  try {
    api.store.activeCompetitionId = 'other';
    const r = await api.get(`/results/phases/${s.phase.id}/score-details`);
    assert.equal(r.status, 404);
  } finally { api.close(); }
});

// ---------------------------------------------------------------------------
(async () => {
  let passed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`ok    ${name}`);
    } catch (err) {
      console.log(`FAIL  ${name}\n      ${err.stack}`);
    }
  }
  console.log(`\n${passed} / ${tests.length} passed`);
  process.exit(passed === tests.length ? 0 : 1);
})();
