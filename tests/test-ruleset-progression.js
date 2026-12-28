// Test: rule sets and progression systems are independent of each other.
// An event picks its rule set and its (optional) progression system separately;
// the rule set has no progression. Covers db/schema.sql, the migration from
// schema version 10, the JSON library and the rule set, progression and event routes.
// Run: node tests/test-ruleset-progression.js
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { insertRow } = require('../src/repo');
const { runMigrations, SCHEMA_VERSION } = require('../src/migrations');
const lib = require('../src/library');
const { rulesetsRouter } = require('../src/api/rulesets');
const { eventsRouter } = require('../src/api/events');

const ROOT = path.join(__dirname, '..');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8').replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, '');

function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(SCHEMA);
  db.pragma('foreign_keys = ON');
  runMigrations(db, { isNew: true });
  return db;
}

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

// A database as it was at schema version 10: rule_set still has progression_system_id.
function v10Db() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec(SCHEMA);
  db.exec(`
    CREATE TABLE rule_set_old (
        id CHAR(36) NOT NULL PRIMARY KEY, code VARCHAR(50) NOT NULL UNIQUE, name VARCHAR(200) NOT NULL,
        discipline VARCHAR(20) NOT NULL, version VARCHAR(20),
        is_official INTEGER NOT NULL DEFAULT 0, is_locked INTEGER NOT NULL DEFAULT 0,
        copied_from_id CHAR(36) REFERENCES rule_set (id),
        progression_system_id CHAR(36) REFERENCES progression_system (id),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        deleted_at TEXT, row_version INTEGER NOT NULL DEFAULT 1);
    DROP TABLE rule_set;
    ALTER TABLE rule_set_old RENAME TO rule_set;`);
  db.pragma('user_version = 10');
  db.pragma('foreign_keys = ON');
  return db;
}

function bundled(db) {
  const report = lib.scanFolders(db, [path.join(ROOT, 'rulesets')]);
  const bad = report.filter((r) => r.action === 'error');
  assert.deepEqual(bad, [], 'every bundled file imports');
  return report;
}

const progressionByCode = (db, code) => db.prepare('SELECT * FROM progression_system WHERE code = ? AND deleted_at IS NULL').get(code);
const ruleSetByCode = (db, code) => db.prepare('SELECT * FROM rule_set WHERE code = ? AND deleted_at IS NULL').get(code);

// ---- Server ---------------------------------------------------------------
async function start(db) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const emit = () => {};
  app.use('/api', rulesetsRouter({ db, emit }));
  app.use('/api', eventsRouter({ db, emit }));
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    close: () => server.close(),
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b),
    put: (u, b) => call('PUT', u, b),
    del: (u) => call('DELETE', u)
  };
}

const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body;
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------------------
test('a new database has no progression on rule sets', () => {
  const db = newDb();
  assert.equal(SCHEMA_VERSION, 11);
  assert.ok(!columns(db, 'rule_set').includes('progression_system_id'));
  assert.ok(columns(db, 'event').includes('progression_system_id'));
});

test('migration 11 moves the rule set progression to the events and drops the column', () => {
  const db = v10Db();
  const prog = insertRow(db, 'progression_system', { code: 'P10', name: 'P 10', tie_at_cut: 'tie_break' });
  const other = insertRow(db, 'progression_system', { code: 'P20', name: 'P 20', tie_at_cut: 'tie_break' });
  const rs = insertRow(db, 'rule_set', { code: 'RS', name: 'Rules', discipline: 'surface', progression_system_id: prog.id });
  const plain = insertRow(db, 'rule_set', { code: 'RS2', name: 'Rules 2', discipline: 'surface' });
  const copy = insertRow(db, 'rule_set', { code: 'RS3', name: 'Copy', discipline: 'surface', copied_from_id: rs.id });
  const comp = insertRow(db, 'competition', { name: 'Old Open' });
  const viaRuleSet = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, code: 'A', name: 'A' });
  const own = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: rs.id, progression_system_id: other.id, code: 'B', name: 'B' });
  const none = insertRow(db, 'event', { competition_id: comp.id, rule_set_id: plain.id, code: 'C', name: 'C' });
  const outboxBefore = db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE table_name = 'event'").get().n;

  runMigrations(db, { isNew: false });

  assert.equal(db.pragma('user_version', { simple: true }), 11);
  assert.ok(!columns(db, 'rule_set').includes('progression_system_id'));
  const ev = (id) => db.prepare('SELECT * FROM event WHERE id = ?').get(id);
  assert.equal(ev(viaRuleSet.id).progression_system_id, prog.id, 'took the rule set\'s progression');
  assert.equal(ev(own.id).progression_system_id, other.id, 'own progression kept');
  assert.equal(ev(none.id).progression_system_id, null, 'still a single final');
  // The rule sets and their links survive the rebuild.
  assert.equal(db.prepare('SELECT COUNT(*) n FROM rule_set').get().n, 3);
  assert.equal(db.prepare('SELECT copied_from_id FROM rule_set WHERE id = ?').get(copy.id).copied_from_id, rs.id);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  // The changed event goes to the website.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE table_name = 'event'").get().n, outboxBefore + 1);
  // Foreign keys from other tables still point at rule_set.
  insertRow(db, 'move', { rule_set_id: rs.id, code: 'LOOP', name: 'Loop', short_label: 'Loop', base_points: 50 });
  assert.throws(() => insertRow(db, 'move', { rule_set_id: 'no-such-rule-set', code: 'X', name: 'X', short_label: 'X', base_points: 1 }));
});

test('bundled files import; rule set export has no progression', () => {
  const db = newDb();
  bundled(db);
  const rs = ruleSetByCode(db, 'ICF-2026-SURFACE') || db.prepare('SELECT * FROM rule_set WHERE deleted_at IS NULL').get();
  assert.ok(rs, 'a bundled rule set');
  const file = lib.exportRuleSet(db, rs.id);
  assert.equal(file.progression, undefined);
  assert.ok(file.moves.length > 0);
});

test('a rule set file with an old "progression" field imports without it', () => {
  const db = newDb();
  const report = lib.importJson(db, {
    format: 'freestyleresults.ruleset', formatVersion: 1, code: 'OLD', name: 'Old file', version: '1',
    progression: 'NO-SUCH-PROGRESSION',
    bonuses: [{ code: 'AIR', name: 'Air' }],
    moves: [{ code: 'LOOP', name: 'Loop', base: 50, bonuses: { AIR: 10 } }]
  });
  assert.equal(report.action, 'imported', JSON.stringify(report));
  assert.ok(ruleSetByCode(db, 'OLD'));
});

test('a rule set file can be read before the progression files (file order)', () => {
  const db = newDb();
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fr-lib-'));
  try {
    fs.writeFileSync(path.join(dir, 'a-rules.json'), JSON.stringify({
      format: 'freestyleresults.ruleset', formatVersion: 1, code: 'A-RULES', name: 'A', version: '1',
      moves: [{ code: 'LOOP', name: 'Loop', base: 50 }]
    }));
    fs.copyFileSync(path.join(ROOT, 'rulesets/progression-final-only.json'), path.join(dir, 'b-prog.json'));
    fs.writeFileSync(path.join(dir, 'c-broken.json'), '{ not json');
    const report = lib.scanFolders(db, [dir]);
    assert.deepEqual(report.map((r) => [path.basename(r.file), r.action]),
      [['a-rules.json', 'imported'], ['b-prog.json', 'imported'], ['c-broken.json', 'error']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rule set routes have no progression; copy keeps the contents', async () => {
  const db = newDb();
  bundled(db);
  const api = await start(db);
  try {
    const created = ok(await api.post('/rule-sets', { name: 'Fun rules', code: 'FUN', discipline: 'surface', progression_system_id: 'ignored' }), 201);
    assert.equal(created.progression_system_id, undefined);
    assert.equal(created.progressions, undefined);

    const list = ok(await api.get('/rule-sets')).items;
    assert.ok(list.length >= 2);
    for (const r of list) assert.equal(r.progression_name, undefined);

    const saved = ok(await api.put(`/rule-sets/${created.id}`, {
      row_version: created.row_version, name: 'Fun rules', code: 'FUN', discipline: 'surface', version: '1',
      progression_system_id: progressionByCode(db, 'ICF-2026-10-19').id,
      bonuses: [{ key: 'b1', name: 'Air' }],
      moves: [{ key: 'm1', name: 'Loop', base_points: 50, max_per_run: 1, is_active: true, points: { b1: 10 } }],
      groups: []
    }));
    assert.equal(saved.moves.length, 1);
    assert.equal(saved.progression_system_id, undefined);

    const copy = ok(await api.post(`/rule-sets/${created.id}/copy`, { name: 'Fun copy', code: 'FUN-COPY' }), 201);
    assert.equal(copy.moves.length, 1);
    assert.equal(copy.copied_from_id, created.id);
    assert.equal(lib.exportRuleSet(db, copy.id).progression, undefined);
  } finally { api.close(); }
});

test('progression list counts events, not rule sets; delete is blocked only by events', async () => {
  const db = newDb();
  bundled(db);
  const api = await start(db);
  try {
    const items = ok(await api.get('/progressions')).items;
    assert.ok(items.length >= 9);
    for (const p of items) {
      assert.equal(p.rule_set_count, undefined);
      assert.equal(typeof p.event_count, 'number');
    }

    const fresh = ok(await api.post('/progressions', { name: 'Spare', code: 'SPARE' }), 201);
    const used = ok(await api.post('/progressions', { name: 'Used', code: 'USED' }), 201);
    const rs = ruleSetByCode(db, 'ICF-2026-SURFACE') || db.prepare('SELECT * FROM rule_set WHERE deleted_at IS NULL').get();
    const comp = insertRow(db, 'competition', { name: 'Open' });
    ok(await api.post(`/competitions/${comp.id}/events`, { code: 'K1M', name: 'K1 Men', rule_set_id: rs.id, progression_system_id: used.id }), 201);

    assert.equal((await api.del(`/progressions/${used.id}`)).body.error, 'progressions.inUse');
    assert.equal((await api.del(`/progressions/${fresh.id}`)).status, 204);
  } finally { api.close(); }
});

test('events: the progression is optional and independent of the rule set', async () => {
  const db = newDb();
  bundled(db);
  const api = await start(db);
  try {
    const rs = ruleSetByCode(db, 'ICF-2026-SURFACE') || db.prepare('SELECT * FROM rule_set WHERE deleted_at IS NULL').get();
    const other = ok(await api.post('/rule-sets', { name: 'Other', code: 'OTHER', discipline: 'surface' }), 201);
    const semi = progressionByCode(db, 'ICF-2026-10-19');
    const comp = insertRow(db, 'competition', { name: 'Open' });

    const lookups = ok(await api.get('/event-lookups'));
    for (const r of lookups.ruleSets) assert.equal(r.progression_system_id, undefined);

    // No progression: a single final.
    const plain = ok(await api.post(`/competitions/${comp.id}/events`, { code: 'C1M', name: 'C1 Men', rule_set_id: rs.id }), 201);
    assert.equal(plain.progression_system_id, null);
    assert.deepEqual(plain.phases.map((p) => p.name), ['Final']);

    // With a progression: its phases.
    const ev = ok(await api.post(`/competitions/${comp.id}/events`, {
      code: 'K1M', name: 'K1 Men', rule_set_id: rs.id, progression_system_id: semi.id
    }), 201);
    assert.equal(ev.progression_system_id, semi.id);
    assert.deepEqual(ev.phases.map((p) => p.name), ['Semi-final', 'Final']);

    const body = (e, changes) => ({
      row_version: e.row_version, code: e.code, name: e.name, status: e.status,
      rule_set_id: e.rule_set_id, progression_system_id: e.progression_system_id || '',
      phases: e.phases.map((p) => ({
        id: p.id, row_version: p.row_version, name: p.name, judge_count: p.judge_count, ranking: p.ranking,
        advance_count: p.advance_count, scheduled_start: p.scheduled_start, status: p.status
      })),
      ...changes
    });

    // Changing the rule set keeps the phases.
    const sameIds = ev.phases.map((p) => p.id);
    const rsChanged = ok(await api.put(`/events/${ev.id}`, body(ev, { rule_set_id: other.id })));
    assert.equal(rsChanged.rule_set_id, other.id);
    assert.equal(rsChanged.progression_system_id, semi.id);
    assert.deepEqual(rsChanged.phases.map((p) => p.id), sameIds);

    // Changing the progression recreates them; clearing it gives a single final.
    const cleared = ok(await api.put(`/events/${ev.id}`, body(rsChanged, { progression_system_id: '' })));
    assert.equal(cleared.progression_system_id, null);
    assert.deepEqual(cleared.phases.map((p) => p.name), ['Final']);
    assert.ok(!sameIds.includes(cleared.phases[0].id));

    // Saving the event again without changes keeps its phases.
    const again = ok(await api.put(`/events/${ev.id}`, body(cleared)));
    assert.deepEqual(again.phases.map((p) => p.id), cleared.phases.map((p) => p.id));
  } finally { api.close(); }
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
