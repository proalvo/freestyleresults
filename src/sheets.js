// Judges' sheets: which scored moves count, the sheet total, and making sure
// every judge has a sheet on a run.
//
// A move counts at most max_per_run times per side in a run (ICF: once per side).
// When a move is repeated, the attempts with the most points (base + bonuses)
// count; on equal points the earlier attempt counts. Voided (removed) moves never count.
//
// Every judge of the phase gets an open sheet when the athlete goes on the water
// (ensureSheets). A judge with nothing to enter (a 0 run) still has a sheet, so
// the judge tablet brings the judge back to it even after the head judge has put
// the next athlete on the water, and the head judge can accept or reopen it.
const { insertRow, updateRow, upsertChild, uuidv7, nowIso } = require('./repo');

function recountSheet(db, judgeScoreId) {
  const sheet = db.prepare('SELECT * FROM judge_score WHERE id = ? AND deleted_at IS NULL').get(judgeScoreId);
  if (!sheet) return null;
  const moves = db.prepare(`
    SELECT sm.*, m.max_per_run FROM scored_move sm JOIN move m ON m.id = sm.move_id
     WHERE sm.judge_score_id = ? AND sm.deleted_at IS NULL ORDER BY sm.sequence`).all(judgeScoreId);

  const byKey = new Map();
  for (const sm of moves) {
    if (sm.is_void) continue;
    const key = `${sm.move_id}|${sm.side || ''}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(sm);
  }
  const counted = new Set();
  for (const list of byKey.values()) {
    const limit = Math.max(1, list[0].max_per_run || 1);
    list.slice()
      .sort((a, b) => (b.base_points + b.bonus_points) - (a.base_points + a.bonus_points) || a.sequence - b.sequence)
      .slice(0, limit)
      .forEach((sm) => counted.add(sm.id));
  }

  let total = 0;
  for (const sm of moves) {
    const isCounted = counted.has(sm.id) ? 1 : 0;
    if (isCounted) total += sm.base_points + sm.bonus_points;
    if (sm.is_counted !== isCounted) updateRow(db, 'scored_move', sm.id, { is_counted: isCounted });
  }
  if (sheet.total_points !== total) return updateRow(db, 'judge_score', sheet.id, { total_points: total });
  return sheet;
}

// The local user row for a judge slot (judge_score needs one; app_user is never synced).
function judgeUserId(db, slot) {
  const username = `judge${slot}`;
  const row = db.prepare('SELECT id FROM app_user WHERE username = ?').get(username);
  if (row) return row.id;
  const id = uuidv7();
  db.prepare('INSERT INTO app_user (id, username, display_name) VALUES (?, ?, ?)').run(id, username, `Judge ${slot}`);
  return id;
}

// Gives the judge in `slot` a sheet on the run, with `status` (open, or reopened by the
// head judge), when the judge has none. A sheet removed earlier is brought back empty;
// a sheet replaced by a rerun stays as it is and the judge gets a new one.
// Returns the judge's sheet.
function ensureSheet(db, runId, slot, status = 'open') {
  const live = db.prepare('SELECT * FROM judge_score WHERE run_id = ? AND judge_slot = ? AND deleted_at IS NULL').get(runId, slot);
  if (live) return live;
  const fields = { user_id: judgeUserId(db, slot), status, total_points: 0, submitted_at: null };
  const removed = db.prepare(`SELECT * FROM judge_score WHERE run_id = ? AND judge_slot = ? AND status <> 'replaced'
     ORDER BY created_at DESC LIMIT 1`).get(runId, slot);
  if (removed) return upsertChild(db, 'judge_score', { id: removed.id }, fields);
  return insertRow(db, 'judge_score', { run_id: runId, judge_slot: slot, ...fields });
}

// Rerun: the run's live sheets are kept as replaced (they no longer count) and every
// judge gets a new empty sheet. Returns the replaced sheets.
function replaceSheets(db, runId, judgeCount) {
  const ts = nowIso();
  const old = db.prepare('SELECT * FROM judge_score WHERE run_id = ? AND deleted_at IS NULL').all(runId);
  for (const js of old) updateRow(db, 'judge_score', js.id, { status: 'replaced', deleted_at: ts });
  for (let slot = 1; slot <= judgeCount; slot++) ensureSheet(db, runId, slot);
  return old;
}

// Totals of the sheets the last rerun replaced, by judge slot: { 1: 825, 2: 760, … }.
function replacedTotals(db, runId) {
  const rows = db.prepare(`SELECT judge_slot, total_points FROM judge_score
     WHERE run_id = ? AND status = 'replaced' ORDER BY deleted_at, created_at`).all(runId);
  const out = {};
  for (const r of rows) out[r.judge_slot] = r.total_points;   // the latest per slot wins
  return out;
}

// Open sheets for judges 1..judgeCount on a run whose score isn't accepted yet.
function ensureSheets(db, runId, judgeCount) {
  const run = db.prepare('SELECT status FROM run WHERE id = ? AND deleted_at IS NULL').get(runId);
  if (!run || run.status === 'confirmed') return 0;
  let made = 0;
  for (let slot = 1; slot <= judgeCount; slot++) {
    const had = db.prepare('SELECT 1 FROM judge_score WHERE run_id = ? AND judge_slot = ? AND deleted_at IS NULL').get(runId, slot);
    if (!had) { ensureSheet(db, runId, slot); made++; }
  }
  return made;
}

module.exports = { recountSheet, judgeUserId, ensureSheet, ensureSheets, replaceSheets, replacedTotals };

