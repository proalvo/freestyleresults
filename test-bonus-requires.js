// Test of bonus "Requires" (Super Clean requires Clean) against the real judge routes,
// db/schema.sql and the judge tablet page in a headless browser.
//
//   - every bonus the move allows can be selected;
//   - selecting a bonus also selects the bonus it requires (also through a chain);
//   - a required bonus can't be taken off while a bonus that requires it is on;
//   - a bonus whose required bonus the move doesn't allow can't be selected.
//
// Run: node test-bonus-requires.js            (API tests only)
//      PUPPETEER=<path to puppeteer> node test-bonus-requires.js   (also the tablet page)
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert/strict');
const express = require('express');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');
const { insertRow, upsertChild, uuidv7 } = require('./src/repo');
const { judgingRouter } = require('./src/api/judging');
const { judgeRouter } = require('./src/api/judge');

// ---- Database and a small competition ------------------------------------
function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(fs.readFileSync(path.join(__dirname, 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
  db.pragma('foreign_keys = ON');
  db.prepare("INSERT OR IGNORE INTO language (code, name, is_default) VALUES ('en', 'English', 1)").run();
  return db;
}

// Bonuses: Clean; Super Clean requires Clean; Mega requires Super Clean (a chain); Air; Huge requires Air.
// Loop allows them all. Spin allows Super Clean and Air but not Clean.
function seed(db) {
  const rs = insertRow(db, 'rule_set', { code: 'TEST', name: 'Test rules', discipline: 'surface' });
  const bonus = (code, name, sort, requires = null) => insertRow(db, 'bonus', {
    rule_set_id: rs.id, code, name, short_label: name, sort_order: sort, requires_bonus_id: requires
  });
  const clean = bonus('CLEAN', 'Clean', 1);
  const superClean = bonus('SUPER', 'Super Clean', 2, clean.id);
  const mega = bonus('MEGA', 'Mega', 3, superClean.id);
  const air = bonus('AIR', 'Air', 4);
  const huge = bonus('HUGE', 'Huge', 5, air.id);
  const move = (code, name, base, points) => {
    const m = insertRow(db, 'move', { rule_set_id: rs.id, code, name, short_label: name, base_points: base });
    for (const [b, p] of points) upsertChild(db, 'move_bonus', { move_id: m.id, bonus_id: b.id }, { points: p });
    return m;
  };
  const loop = move('LOOP', 'Loop', 60, [[clean, 30], [superClean, 10], [mega, 5], [air, 30], [huge, 40]]);
  const spin = move('SPIN', 'Spin', 20, [[superClean, 10], [air, 10]]);
  const comp = insertRow(db, 'competition', { name: 'Test Open' });
  const ev = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, code: 'K1M', name: 'K1 Men' });
  const phase = insertRow(db, 'phase', { event_id: ev.id, phase_type: 'final', name: 'Final', sequence: 1, judge_count: 3 });
  const heat = insertRow(db, 'heat', { phase_id: phase.id, heat_number: 1 });
  const a = insertRow(db, 'athlete', { first_name: 'Anna', last_name: 'Paddler' });
  const en = insertRow(db, 'entry', { event_id: ev.id, athlete_id: a.id, bib: '7', seed: 1, start_group: 1 });
  const pe = insertRow(db, 'phase_entry', { phase_id: phase.id, entry_id: en.id, heat_id: heat.id, start_order: 1 });
  return { comp, loop, spin, pe, b: { clean, superClean, mega, air, huge } };
}

// ---- Server (API + the public pages + Socket.io, like src/server.js) -------
async function start(db, competitionId) {
  const store = { activeCompetitionId: competitionId };
  const settings = { get: (k) => store[k], set: (k, v) => { store[k] = v; } };
  const app = express();
  app.use(express.json());
  let io = null;
  const emit = (event, data) => { if (io) io.emit(event, data); };
  app.get('/api/app-state', (_req, res) => res.json({ language: 'en', activeCompetition: null }));
  app.use('/api', judgingRouter({ db, settings, emit }));
  app.use('/api', judgeRouter({ db, settings, emit }));
  app.use(express.static(path.join(__dirname, 'public')));
  const server = http.createServer(app);
  io = new Server(server);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(origin + '/api' + url, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    origin,
    close: () => new Promise((ok) => { io.close(); server.closeAllConnections(); ok(); }),
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b),
    put: (u, b) => call('PUT', u, b)
  };
}

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const sameSet = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort());

// A competition with Anna on the water; returns { db, s, api, runId }.
async function setup() {
  const db = newDb();
  const s = seed(db);
  const api = await start(db, s.comp.id);
  const runId = ok(await api.post('/judging/current', { phase_entry_id: s.pe.id, run_number: 1 })).run.id;
  return { db, s, api, runId };
}

const addMove = (api, runId, moveId, bonuses) =>
  api.post(`/judge/1/runs/${runId}/moves`, { id: uuidv7(), move_id: moveId, bonuses });
const lastMove = (state) => state.task.sheet.moves[state.task.sheet.moves.length - 1];

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---- API ------------------------------------------------------------------
test('API: a bonus without a requirement is saved on its own', async () => {
  const { s, api, runId } = await setup();
  try {
    const m = lastMove(ok(await addMove(api, runId, s.loop.id, [s.b.air.id])));
    sameSet(m.bonuses, [s.b.air.id]);
    assert.equal(m.points, 90);
  } finally { await api.close(); }
});

test('API: sending only Super Clean also saves Clean (the bonus it requires)', async () => {
  const { s, api, runId } = await setup();
  try {
    const st = ok(await addMove(api, runId, s.loop.id, [s.b.superClean.id]));
    const m = lastMove(st);
    sameSet(m.bonuses, [s.b.clean.id, s.b.superClean.id]);
    assert.equal(m.points, 60 + 30 + 10);
    assert.equal(st.task.sheet.total, 100);
  } finally { await api.close(); }
});

test('API: a chain – Mega brings Super Clean and Clean with it', async () => {
  const { s, api, runId } = await setup();
  try {
    const m = lastMove(ok(await addMove(api, runId, s.loop.id, [s.b.mega.id, s.b.huge.id])));
    sameSet(m.bonuses, [s.b.clean.id, s.b.superClean.id, s.b.mega.id, s.b.air.id, s.b.huge.id]);
    assert.equal(m.points, 60 + 30 + 10 + 5 + 30 + 40);
  } finally { await api.close(); }
});

test('API: a required bonus can\'t be taken off while the bonus that requires it is on', async () => {
  const { s, api, runId } = await setup();
  try {
    const m = lastMove(ok(await addMove(api, runId, s.loop.id, [s.b.clean.id, s.b.superClean.id])));
    const after = lastMove(ok(await api.put(`/judge/1/moves/${m.id}`, { bonuses: [s.b.superClean.id] })));
    sameSet(after.bonuses, [s.b.clean.id, s.b.superClean.id]);
    // Taking Super Clean off first, then Clean, works.
    const step1 = lastMove(ok(await api.put(`/judge/1/moves/${m.id}`, { bonuses: [s.b.clean.id] })));
    sameSet(step1.bonuses, [s.b.clean.id]);
    const step2 = lastMove(ok(await api.put(`/judge/1/moves/${m.id}`, { bonuses: [] })));
    sameSet(step2.bonuses, []);
    assert.equal(step2.points, 60);
  } finally { await api.close(); }
});

test('API: a bonus whose required bonus the move doesn\'t allow is refused', async () => {
  const { s, api, runId } = await setup();
  try {
    const r = await addMove(api, runId, s.spin.id, [s.b.superClean.id]);
    assert.equal(r.status, 422);
    assert.equal(r.body.error, 'judge.bonusRequires');
    const notAllowed = await addMove(api, runId, s.spin.id, [s.b.clean.id]);
    assert.equal(notAllowed.body.error, 'judge.bonusNotAllowed');
    const fine = lastMove(ok(await addMove(api, runId, s.spin.id, [s.b.air.id])));
    sameSet(fine.bonuses, [s.b.air.id]);
  } finally { await api.close(); }
});

test('API: the tablet gets requires_bonus_id in the rules', async () => {
  const { s, api } = await setup();
  try {
    const st = ok(await api.get('/judge/1/state'));
    const sc = st.rules.bonuses.find((b) => b.id === s.b.superClean.id);
    assert.equal(sc.requires_bonus_id, s.b.clean.id);
  } finally { await api.close(); }
});

// ---- The judge tablet page --------------------------------------------------
const PUPPETEER = process.env.PUPPETEER;
if (PUPPETEER) {
  const puppeteer = require(PUPPETEER);

  // Reads the bonus buttons of the open window: { name: { on, disabled, held } }.
  const modalBonuses = (page) => page.$$eval('.jt-mbonus', (els) => Object.fromEntries(els.map((el) => [
    el.querySelector('span').textContent.trim(),
    { on: el.classList.contains('on'), disabled: el.disabled, held: el.classList.contains('held') }
  ])));
  const rowBonuses = (page) => page.$$eval('.jt-rbonus', (els) => Object.fromEntries(els.map((el) => [
    el.querySelector('span').textContent.trim(),
    { on: el.classList.contains('on'), disabled: el.disabled, held: el.classList.contains('held') }
  ])));
  // Clicks in the page (the tablet re-renders on live updates, so no element handle is kept)
  // and waits for the tablet to finish what the press started.
  const press = async (page, sel) => {
    await page.waitForSelector(sel);
    await page.evaluate((q) => document.querySelector(q).click(), sel);
    await new Promise((r) => setTimeout(r, 400));
  };
  const pressBonus = (page, cls, bonusId) => press(page, `.${cls}[data-bonus="${bonusId}"]`);

  async function withPage(fn) {
    const env = await setup();
    const browser = await puppeteer.launch({
      executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu']
    });
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewport({ width: 1180, height: 820 });
      await page.goto(`${env.api.origin}/judge.html?judge=1`, { waitUntil: 'networkidle0' });
      await page.waitForSelector('[data-act="move"]');
      await fn(page, env);
      assert.deepEqual(errors, [], 'no errors on the page');
    } finally {
      await browser.close();
      await env.api.close();
    }
  }

  test('tablet: all bonuses of the move can be selected at the start', () => withPage(async (page, { s }) => {
    await press(page, `[data-act="move"][data-id="${s.loop.id}"]`);
    const b = await modalBonuses(page);
    for (const name of ['Clean', 'Super Clean', 'Mega', 'Air', 'Huge']) {
      assert.equal(b[name].disabled, false, `${name} can be pressed`);
      assert.equal(b[name].on, false, `${name} is off`);
    }
  }));

  test('tablet: pressing Super Clean selects Clean too; Clean is held until Super Clean is off', () => withPage(async (page, { s }) => {
    await press(page, `[data-act="move"][data-id="${s.loop.id}"]`);
    await pressBonus(page, 'jt-mbonus', s.b.superClean.id);
    let b = await modalBonuses(page);
    assert.equal(b['Super Clean'].on, true);
    assert.equal(b.Clean.on, true, 'Clean selected with Super Clean');
    assert.equal(b.Clean.held, true, 'Clean shown as held');
    assert.equal(await page.$eval('.jt-modal-head .mono', (el) => el.textContent), '100');

    await pressBonus(page, 'jt-mbonus', s.b.clean.id);        // can't take Clean off now
    b = await modalBonuses(page);
    assert.equal(b.Clean.on, true, 'Clean stays on');
    assert.equal(b['Super Clean'].on, true);

    await pressBonus(page, 'jt-mbonus', s.b.superClean.id);   // Super Clean off first…
    b = await modalBonuses(page);
    assert.equal(b['Super Clean'].on, false);
    assert.equal(b.Clean.on, true, 'Clean stays when Super Clean goes off');
    assert.equal(b.Clean.held, false);

    await pressBonus(page, 'jt-mbonus', s.b.clean.id);        // …then Clean can go
    b = await modalBonuses(page);
    assert.equal(b.Clean.on, false);
  }));

  test('tablet: Mega selects the whole chain, and the move is saved with it', () => withPage(async (page, { s, db }) => {
    await press(page, `[data-act="move"][data-id="${s.loop.id}"]`);
    await pressBonus(page, 'jt-mbonus', s.b.mega.id);
    const b = await modalBonuses(page);
    assert.deepEqual([b.Clean.on, b['Super Clean'].on, b.Mega.on, b.Air.on], [true, true, true, false]);
    assert.deepEqual([b.Clean.held, b['Super Clean'].held, b.Mega.held], [true, true, false]);
    await press(page, '[data-act="modal-add"]');
    const saved = db.prepare(`SELECT b.code FROM scored_move_bonus smb JOIN bonus b ON b.id = smb.bonus_id
                               WHERE smb.deleted_at IS NULL ORDER BY b.sort_order`).all().map((r) => r.code);
    assert.deepEqual(saved, ['CLEAN', 'SUPER', 'MEGA']);
    assert.equal(await page.$eval('.jt-total b', (el) => el.textContent), '105');
  }));

  test('tablet: Super Clean is inactive on a move without Clean', () => withPage(async (page, { s }) => {
    await press(page, `[data-act="move"][data-id="${s.spin.id}"]`);
    const b = await modalBonuses(page);
    assert.equal(b['Super Clean'].disabled, true, 'Super Clean needs Clean, which Spin does not have');
    assert.equal(b.Clean.disabled, true);
    assert.equal(b.Air.disabled, false);
  }));

  test('tablet review page: same rules when changing a scored move', () => withPage(async (page, { s }) => {
    await press(page, `[data-act="move"][data-id="${s.loop.id}"]`);
    await pressBonus(page, 'jt-mbonus', s.b.huge.id);
    await press(page, '[data-act="modal-add"]');
    await press(page, '[data-act="review"]');
    await page.waitForSelector('.jt-rbonus');
    let b = await rowBonuses(page);
    assert.equal(b.Air.on && b.Huge.on, true, 'Huge brought Air');
    assert.equal(b.Air.held, true);

    await pressBonus(page, 'jt-rbonus', s.b.air.id);          // held: stays
    b = await rowBonuses(page);
    assert.equal(b.Air.on, true);

    await pressBonus(page, 'jt-rbonus', s.b.superClean.id);   // Super Clean brings Clean
    b = await rowBonuses(page);
    assert.equal(b.Clean.on && b['Super Clean'].on, true);
    assert.equal(await page.$eval('.jt-row-pts', (el) => el.textContent), String(60 + 30 + 40 + 30 + 10));

    await pressBonus(page, 'jt-rbonus', s.b.huge.id);         // Huge off, then Air can go
    await pressBonus(page, 'jt-rbonus', s.b.air.id);
    b = await rowBonuses(page);
    assert.equal(b.Air.on || b.Huge.on, false);
  }));
}

// ---------------------------------------------------------------------------
(async () => {
  let passed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`ok    ${name}`);
    } catch (err) {
      console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
    }
  }
  console.log(`\n${passed} / ${tests.length} passed`);
  process.exit(passed === tests.length ? 0 : 1);
})();
