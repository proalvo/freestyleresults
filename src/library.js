// Rule set and progression system library: JSON import / export.
//
// Files (see rulesets/*.json):
//   { "format": "freestyleresults.ruleset",     "formatVersion": 1, "code", "version", ... }
//   { "format": "freestyleresults.progression", "formatVersion": 2, "code", "version",
//     "group", "description", "athletes": { "min", "max" }, "phases": [...] }   (formatVersion 1 is still read)
//
// Identity is the code. Import rules:
//   not in database                      -> imported
//   same or older version                -> skipped
//   start-up scan, not locked            -> skipped (may have been edited here)
//   rule set already used for scored runs-> skipped (publish a new rule set instead)
//   otherwise                            -> updated in place
//
// Rule sets and progression systems are independent of each other: an event picks
// one of each. A "progression" field in an older rule set file is ignored.
const fs = require('fs');
const path = require('path');
const { insertRow, updateRow, softDelete, upsertChild, uuidv7 } = require('./repo');

const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,49}$/;
const RANKINGS = { best: { ranking_method: 'best_run', counted_runs: 1 }, sum2: { ranking_method: 'sum_best_n', counted_runs: 2 } };
const START_ORDERS = ['seed', 'reverse_rank', 'random'];
const PHASE_TYPES = ['prelim', 'quarter', 'semi', 'final', 'custom'];
const DISCIPLINES = ['surface', 'squirt'];

const rankingKey = (p) => (p.ranking_method === 'sum_best_n' && p.counted_runs === 2 ? 'sum2' : 'best');

function compareVersions(a, b) {
  const pa = String(a ?? '').split(/[.\-]/);
  const pb = String(b ?? '').split(/[.\-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    const c = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x.localeCompare(y);
    if (c) return c;
  }
  return 0;
}

// Uses the file's id unless that id is already taken in the table.
function freeId(db, table, id) {
  if (id && /^[0-9a-f-]{36}$/i.test(id) && !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) return id;
  return uuidv7();
}

const live = (db, table, where, ...params) =>
  db.prepare(`SELECT * FROM ${table} WHERE deleted_at IS NULL AND ${where}`).get(...params);

function hasScoredRuns(db, ruleSetId) {
  return Boolean(db.prepare(`SELECT 1 FROM scored_move sm JOIN move m ON m.id = sm.move_id
                              WHERE m.rule_set_id = ? AND sm.deleted_at IS NULL LIMIT 1`).get(ruleSetId));
}

// Codes are UNIQUE including deleted rows: free the code when a top-level row is deleted.
function softDeleteFreeingCode(db, table, id) {
  db.prepare(`UPDATE ${table} SET code = ? WHERE id = ?`).run(`~${id.slice(-12)}`, id);
  softDelete(db, table, 'id = ?', [id]);
}

// ---------------------------------------------------------------------
// Validation (messages are technical English; they are shown in the import report)
// ---------------------------------------------------------------------
function validateProgression(j) {
  const e = [];
  if (j.format !== 'freestyleresults.progression') e.push('format must be "freestyleresults.progression"');
  if (![1, 2].includes(j.formatVersion)) e.push('formatVersion must be 1 or 2');
  if (!CODE_RE.test(String(j.code || ''))) e.push('code: capital letters, digits, - or _');
  if (!j.name) e.push('name is required');
  const a = j.athletes || {};
  const wholeOrNull = (v) => v == null || (Number.isInteger(v) && v >= 1);
  if (!wholeOrNull(a.min)) e.push('athletes.min: whole number >= 1 or null');
  if (!wholeOrNull(a.max)) e.push('athletes.max: whole number >= 1 or null');
  if (Number.isInteger(a.min) && Number.isInteger(a.max) && a.max < a.min) e.push('athletes.max must be >= athletes.min');
  if (!Array.isArray(j.phases) || !j.phases.length) e.push('phases: at least one phase');
  (j.phases || []).forEach((p, i) => {
    if (!p.name) e.push(`phases[${i}].name is required`);
    if (p.type && !PHASE_TYPES.includes(p.type)) e.push(`phases[${i}].type: ${PHASE_TYPES.join(', ')}`);
    if (p.ranking && !RANKINGS[p.ranking]) e.push(`phases[${i}].ranking: best or sum2`);
    if (p.startOrder && !START_ORDERS.includes(p.startOrder)) e.push(`phases[${i}].startOrder: ${START_ORDERS.join(', ')}`);
    if (p.advance != null && !(Number.isInteger(p.advance) && p.advance > 0)) e.push(`phases[${i}].advance: whole number > 0 or null`);
    if (p.zeroScoreAdvance != null && typeof p.zeroScoreAdvance !== 'boolean') e.push(`phases[${i}].zeroScoreAdvance: true or false`);
  });
  if (j.tieAtCut && !['tie_break', 'advance_all'].includes(j.tieAtCut)) e.push('tieAtCut: tie_break or advance_all');
  return e;
}

function validateRuleSet(j) {
  const e = [];
  if (j.format !== 'freestyleresults.ruleset') e.push('format must be "freestyleresults.ruleset"');
  if (j.formatVersion !== 1) e.push('formatVersion must be 1');
  if (!CODE_RE.test(String(j.code || ''))) e.push('code: capital letters, digits, - or _');
  if (!j.name) e.push('name is required');
  if (j.discipline && !DISCIPLINES.includes(j.discipline)) e.push('discipline: surface or squirt');
  const bonusCodes = new Set();
  (j.bonuses || []).forEach((b, i) => {
    if (!CODE_RE.test(String(b.code || ''))) e.push(`bonuses[${i}].code is invalid`);
    if (bonusCodes.has(b.code)) e.push(`bonuses[${i}].code ${b.code} is duplicated`);
    bonusCodes.add(b.code);
    if (!b.name) e.push(`bonuses[${i}].name is required`);
  });
  (j.bonuses || []).forEach((b, i) => {
    if (b.requires && (!bonusCodes.has(b.requires) || b.requires === b.code)) e.push(`bonuses[${i}].requires: unknown bonus ${b.requires}`);
  });
  const moveCodes = new Set();
  (j.moves || []).forEach((m, i) => {
    if (!CODE_RE.test(String(m.code || ''))) e.push(`moves[${i}].code is invalid`);
    if (moveCodes.has(m.code)) e.push(`moves[${i}].code ${m.code} is duplicated`);
    moveCodes.add(m.code);
    if (!m.name) e.push(`moves[${i}].name is required`);
    if (!(Number.isInteger(m.base) && m.base >= 0)) e.push(`moves[${i}].base: whole number >= 0`);
    if (m.maxPerRun != null && !(Number.isInteger(m.maxPerRun) && m.maxPerRun >= 1)) e.push(`moves[${i}].maxPerRun: whole number >= 1`);
    for (const [code, pts] of Object.entries(m.bonuses || {})) {
      if (!bonusCodes.has(code)) e.push(`moves[${i}].bonuses: unknown bonus ${code}`);
      if (!(Number.isInteger(pts) && pts >= 0)) e.push(`moves[${i}].bonuses.${code}: whole number >= 0`);
    }
  });
  (j.groups || []).forEach((g, i) => {
    if (!CODE_RE.test(String(g.code || ''))) e.push(`groups[${i}].code is invalid`);
    for (const mc of g.moves || []) if (!moveCodes.has(mc)) e.push(`groups[${i}]: unknown move ${mc}`);
  });
  return e;
}

// ---------------------------------------------------------------------
// Writing contents (shared by import, copy and the editor's save)
// ---------------------------------------------------------------------

// phases: [{ id?, name, phase_type, ranking, advance_count, zero_score_advance, start_order_method }] in order
function setProgressionPhases(db, progressionId, phases) {
  const existing = db.prepare('SELECT * FROM progression_phase WHERE progression_system_id = ?').all(progressionId);
  const byId = new Map(existing.map((p) => [p.id, p]));
  // Move live sequences out of the way so the new order can't collide with UNIQUE(system, sequence).
  existing.filter((p) => !p.deleted_at).forEach((p, i) =>
    db.prepare('UPDATE progression_phase SET sequence = ? WHERE id = ?').run(-100000 - i, p.id));
  const kept = new Set();
  phases.forEach((p, i) => {
    const fields = {
      sequence: i + 1,
      phase_type: p.phase_type || 'custom',
      name: p.name,
      ...RANKINGS[p.ranking || 'best'],
      advance_count: i === phases.length - 1 ? null : (p.advance_count ?? null),
      zero_score_advance: p.zero_score_advance === false || p.zero_score_advance === 0 ? 0 : 1,
      start_order_method: p.start_order_method || 'seed'
    };
    const old = p.id && byId.get(p.id);
    if (old) {
      upsertChild(db, 'progression_phase', { id: old.id }, fields);
      kept.add(old.id);
    } else {
      const row = insertRow(db, 'progression_phase', {
        id: freeId(db, 'progression_phase', p.id), progression_system_id: progressionId, ...fields
      });
      kept.add(row.id);
    }
  });
  for (const p of existing) {
    if (!kept.has(p.id) && !p.deleted_at) softDelete(db, 'progression_phase', 'id = ?', [p.id]);
  }
}

// contents: { bonuses: [{ id?, code, name, short_label, exclusive_group, requires }],
//             moves:   [{ id?, code, name, short_label, base_points, is_sided, max_per_run, is_active, points: {code: n}, names }],
//             groups:  [{ id?, code, name, moves: [moveCode] }] }
// Items are matched by code; anything not listed is removed (soft delete).
function setRuleSetContents(db, ruleSetId, contents) {
  const lang = new Set(db.prepare('SELECT code FROM language WHERE deleted_at IS NULL').all().map((l) => l.code));
  const names = (entityType, entityId, map) => {
    for (const [code, value] of Object.entries(map || {})) {
      if (lang.has(code) && value) {
        upsertChild(db, 'translation', { entity_type: entityType, entity_id: entityId, field: 'name', language_code: code }, { value: String(value) });
      }
    }
  };
  const upsertByCode = (table, item, fields) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE rule_set_id = ? AND code = ?`).get(ruleSetId, item.code);
    if (row) return upsertChild(db, table, { id: row.id }, fields);
    return insertRow(db, table, { id: freeId(db, table, item.id), rule_set_id: ruleSetId, code: item.code, ...fields });
  };
  const removeMissing = (table, codes) => {
    for (const r of db.prepare(`SELECT id, code FROM ${table} WHERE rule_set_id = ? AND deleted_at IS NULL`).all(ruleSetId)) {
      if (!codes.has(r.code)) softDelete(db, table, 'id = ?', [r.id]);
    }
  };

  // Bonuses (requires is resolved in a second pass, once every bonus has an id)
  const bonusIds = new Map();
  (contents.bonuses || []).forEach((b, i) => {
    const row = upsertByCode('bonus', b, {
      name: b.name, short_label: b.short_label || b.name.slice(0, 20),
      exclusive_group: b.exclusive_group || null, sort_order: i
    });
    bonusIds.set(b.code, row.id);
    names('bonus', row.id, b.names);
  });
  for (const b of contents.bonuses || []) {
    upsertChild(db, 'bonus', { id: bonusIds.get(b.code) }, { requires_bonus_id: b.requires ? bonusIds.get(b.requires) : null });
  }
  removeMissing('bonus', new Set(bonusIds.keys()));

  // Moves and their bonus points
  const moveIds = new Map();
  (contents.moves || []).forEach((m, i) => {
    const row = upsertByCode('move', m, {
      name: m.name, short_label: m.short_label || m.name.slice(0, 20),
      base_points: m.base_points, is_sided: m.is_sided ? 1 : 0, max_per_run: m.max_per_run || 1,
      sort_order: i, is_active: m.is_active === false || m.is_active === 0 ? 0 : 1
    });
    moveIds.set(m.code, row.id);
    names('move', row.id, m.names);
    const keep = new Set();
    for (const [code, pts] of Object.entries(m.points || {})) {
      const bonusId = bonusIds.get(code);
      if (!bonusId || pts === null || pts === undefined || pts === '') continue;
      upsertChild(db, 'move_bonus', { move_id: row.id, bonus_id: bonusId }, { points: Number(pts) });
      keep.add(bonusId);
    }
    for (const mb of db.prepare('SELECT id, bonus_id FROM move_bonus WHERE move_id = ? AND deleted_at IS NULL').all(row.id)) {
      if (!keep.has(mb.bonus_id)) softDelete(db, 'move_bonus', 'id = ?', [mb.id]);
    }
  });
  removeMissing('move', new Set(moveIds.keys()));

  // Tablet groups
  const groupCodes = new Set();
  (contents.groups || []).forEach((g, i) => {
    const row = upsertByCode('move_group', g, { name: g.name, sort_order: i });
    groupCodes.add(g.code);
    const keep = new Set();
    (g.moves || []).forEach((code, k) => {
      const moveId = moveIds.get(code);
      if (!moveId) return;
      upsertChild(db, 'move_group_member', { move_group_id: row.id, move_id: moveId }, { sort_order: k });
      keep.add(moveId);
    });
    for (const gm of db.prepare('SELECT id, move_id FROM move_group_member WHERE move_group_id = ? AND deleted_at IS NULL').all(row.id)) {
      if (!keep.has(gm.move_id)) softDelete(db, 'move_group_member', 'id = ?', [gm.id]);
    }
  });
  removeMissing('move_group', groupCodes);
}

// File format -> contents
function contentsFromFile(j) {
  return {
    bonuses: (j.bonuses || []).map((b) => ({ id: b.id, code: b.code, name: b.name, short_label: b.label,
      exclusive_group: b.exclusiveGroup, requires: b.requires, names: b.names })),
    moves: (j.moves || []).map((m) => ({ id: m.id, code: m.code, name: m.name, short_label: m.label, base_points: m.base,
      is_sided: Boolean(m.sided), max_per_run: m.maxPerRun || 1, is_active: m.active !== false, points: m.bonuses || {}, names: m.names })),
    groups: (j.groups || []).map((g) => ({ id: g.id, code: g.code, name: g.name, moves: g.moves || [] }))
  };
}

const phasesFromFile = (j) => j.phases.map((p) => ({
  id: p.id, name: p.name, phase_type: p.type || 'custom', ranking: p.ranking || 'best',
  advance_count: p.advance ?? null, zero_score_advance: p.zeroScoreAdvance !== false,
  start_order_method: p.startOrder || 'seed'
}));

const progressionFields = (j) => ({
  name: j.name, version: j.version ?? null,
  group_name: j.group || null, description: j.description || null,
  min_athletes: (j.athletes && j.athletes.min) ?? null, max_athletes: (j.athletes && j.athletes.max) ?? null,
  is_official: j.official ? 1 : 0, is_locked: j.locked ? 1 : 0, tie_at_cut: j.tieAtCut || 'tie_break'
});

// ---------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------
function importProgression(db, j, { startup = false, fresh = false } = {}) {
  const report = { kind: 'progression', code: j.code, name: j.name, version: j.version ?? null };
  const errors = validateProgression(j);
  if (errors.length) return { ...report, action: 'error', errors };
  const existing = fresh ? null : live(db, 'progression_system', 'code = ?', j.code);
  const fields = progressionFields(j);
  if (!existing) {
    if (live(db, 'progression_system', 'code = ?', j.code)) return { ...report, action: 'error', errors: [`code ${j.code} is already used`] };
    const row = insertRow(db, 'progression_system', { id: freeId(db, 'progression_system', fresh ? null : j.id), code: j.code, ...fields });
    setProgressionPhases(db, row.id, phasesFromFile(j).map((p) => (fresh ? { ...p, id: null } : p)));
    return { ...report, id: row.id, action: 'imported' };
  }
  if (compareVersions(j.version, existing.version) <= 0) return { ...report, id: existing.id, action: 'skipped', reason: 'library.sameVersion' };
  if (startup && !existing.is_locked) return { ...report, id: existing.id, action: 'skipped', reason: 'library.editedHere' };
  updateRow(db, 'progression_system', existing.id, fields);
  setProgressionPhases(db, existing.id, phasesFromFile(j));
  return { ...report, id: existing.id, action: 'updated' };
}

function importRuleSet(db, j, { startup = false, fresh = false } = {}) {
  const report = { kind: 'ruleset', code: j.code, name: j.name, version: j.version ?? null };
  const errors = validateRuleSet(j);
  if (errors.length) return { ...report, action: 'error', errors };

  const fields = {
    name: j.name, discipline: j.discipline || 'surface', version: j.version ?? null,
    is_official: j.official ? 1 : 0, is_locked: j.locked ? 1 : 0
  };
  let contents = contentsFromFile(j);
  if (fresh) contents = stripIds(contents);
  const existing = fresh ? null : live(db, 'rule_set', 'code = ?', j.code);
  if (!existing) {
    if (live(db, 'rule_set', 'code = ?', j.code)) return { ...report, action: 'error', errors: [`code ${j.code} is already used`] };
    const row = insertRow(db, 'rule_set', { id: freeId(db, 'rule_set', fresh ? null : j.id), code: j.code, ...fields });
    setRuleSetContents(db, row.id, contents);
    return { ...report, id: row.id, action: 'imported' };
  }
  // An older placeholder without moves can be filled in even if the version matches.
  const empty = !db.prepare('SELECT 1 FROM move WHERE rule_set_id = ? AND deleted_at IS NULL').get(existing.id);
  if (!empty && compareVersions(j.version, existing.version) <= 0) return { ...report, id: existing.id, action: 'skipped', reason: 'library.sameVersion' };
  if (!empty && startup && !existing.is_locked) return { ...report, id: existing.id, action: 'skipped', reason: 'library.editedHere' };
  if (hasScoredRuns(db, existing.id)) return { ...report, id: existing.id, action: 'skipped', reason: 'library.usedForScores' };
  updateRow(db, 'rule_set', existing.id, fields);
  setRuleSetContents(db, existing.id, contents);
  return { ...report, id: existing.id, action: 'updated' };
}

function stripIds(c) {
  return {
    bonuses: c.bonuses.map((b) => ({ ...b, id: null })),
    moves: c.moves.map((m) => ({ ...m, id: null })),
    groups: c.groups.map((g) => ({ ...g, id: null }))
  };
}

// Any file content (string or object). Runs in one transaction per file.
function importJson(db, content, opts = {}) {
  let j;
  try {
    j = typeof content === 'string' ? JSON.parse(content) : content;
  } catch (err) {
    return { action: 'error', errors: [`not valid JSON: ${err.message}`] };
  }
  const run = db.transaction(() => {
    if (j && j.format === 'freestyleresults.progression') return importProgression(db, j, opts);
    if (j && j.format === 'freestyleresults.ruleset') return importRuleSet(db, j, opts);
    return { action: 'error', errors: ['unknown format (expected freestyleresults.ruleset or freestyleresults.progression)'] };
  });
  try {
    return run();
  } catch (err) {
    return { code: j && j.code, action: 'error', errors: [err.message] };
  }
}

// Reads every *.json in the folders, in file name order; unreadable files are reported last.
function scanFolders(db, dirs) {
  const files = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json')).sort()) {
      const file = path.join(dir, name);
      try {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'));
        files.push({ file, j, order: 0 });
      } catch (err) {
        files.push({ file, error: err.message, order: 1 });
      }
    }
  }
  files.sort((a, b) => a.order - b.order);
  return files.map(({ file, j, error }) => (error
    ? { file, action: 'error', errors: [`not valid JSON: ${error}`] }
    : { file, ...importJson(db, j, { startup: true }) }));
}

// ---------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------
function exportProgression(db, id) {
  const p = live(db, 'progression_system', 'id = ?', id);
  if (!p) return null;
  const phases = db.prepare(`SELECT * FROM progression_phase WHERE progression_system_id = ? AND deleted_at IS NULL
                              ORDER BY sequence`).all(id);
  return JSON.parse(JSON.stringify({   // drops undefined fields
    format: 'freestyleresults.progression', formatVersion: 2,
    id: p.id, code: p.code, name: p.name, version: p.version || '1',
    group: p.group_name || undefined, description: p.description || undefined,
    athletes: { min: p.min_athletes, max: p.max_athletes },
    official: Boolean(p.is_official), locked: Boolean(p.is_locked), tieAtCut: p.tie_at_cut,
    phases: phases.map((ph) => ({
      id: ph.id, type: ph.phase_type, name: ph.name, ranking: rankingKey(ph),
      advance: ph.advance_count, zeroScoreAdvance: Boolean(ph.zero_score_advance), startOrder: ph.start_order_method
    }))
  }));
}

function exportRuleSet(db, id) {
  const rs = live(db, 'rule_set', 'id = ?', id);
  if (!rs) return null;
  const tr = (type, entityId) => {
    const rows = db.prepare(`SELECT language_code, value FROM translation WHERE entity_type = ? AND entity_id = ?
                              AND field = 'name' AND deleted_at IS NULL`).all(type, entityId);
    return rows.length ? Object.fromEntries(rows.map((r) => [r.language_code, r.value])) : undefined;
  };
  const bonuses = db.prepare('SELECT * FROM bonus WHERE rule_set_id = ? AND deleted_at IS NULL ORDER BY sort_order, code').all(id);
  const codeOfBonus = new Map(bonuses.map((b) => [b.id, b.code]));
  const moves = db.prepare('SELECT * FROM move WHERE rule_set_id = ? AND deleted_at IS NULL ORDER BY sort_order, code').all(id);
  const codeOfMove = new Map(moves.map((m) => [m.id, m.code]));
  const pointsStmt = db.prepare('SELECT bonus_id, points FROM move_bonus WHERE move_id = ? AND deleted_at IS NULL');
  const groups = db.prepare('SELECT * FROM move_group WHERE rule_set_id = ? AND deleted_at IS NULL ORDER BY sort_order, code').all(id);
  const memberStmt = db.prepare(`SELECT move_id FROM move_group_member WHERE move_group_id = ? AND deleted_at IS NULL
                                  ORDER BY sort_order`);
  const clean = (o) => JSON.parse(JSON.stringify(o));   // drops undefined fields
  return clean({
    format: 'freestyleresults.ruleset', formatVersion: 1,
    id: rs.id, code: rs.code, name: rs.name, version: rs.version || '1', discipline: rs.discipline,
    official: Boolean(rs.is_official), locked: Boolean(rs.is_locked),
    bonuses: bonuses.map((b) => ({
      id: b.id, code: b.code, name: b.name, label: b.short_label,
      exclusiveGroup: b.exclusive_group || undefined,
      requires: b.requires_bonus_id ? codeOfBonus.get(b.requires_bonus_id) : undefined,
      names: tr('bonus', b.id)
    })),
    moves: moves.map((m) => ({
      id: m.id, code: m.code, name: m.name, label: m.short_label, base: m.base_points,
      sided: Boolean(m.is_sided), maxPerRun: m.max_per_run, active: m.is_active ? undefined : false,
      bonuses: Object.fromEntries(pointsStmt.all(m.id).filter((p) => codeOfBonus.has(p.bonus_id))
        .map((p) => [codeOfBonus.get(p.bonus_id), p.points])),
      names: tr('move', m.id)
    })),
    groups: groups.map((g) => ({
      id: g.id, code: g.code, name: g.name,
      moves: memberStmt.all(g.id).map((x) => codeOfMove.get(x.move_id)).filter(Boolean)
    }))
  });
}

module.exports = {
  importJson, scanFolders, exportRuleSet, exportProgression,
  importRuleSet, importProgression, setRuleSetContents, setProgressionPhases,
  hasScoredRuns, softDeleteFreeingCode, compareVersions, rankingKey, RANKINGS, CODE_RE
};

