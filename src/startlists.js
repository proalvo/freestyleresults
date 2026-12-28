// Start lists: groups (heat rows) and start order (phase_entry rows) of each phase.
//
// - The first held phase gets its start list straight from the entries: the groups
//   and seeding of the imported file. It follows changes to the entries until its
//   first run is made. With a group size set on the phase, the athletes are instead
//   split by seeding into groups of that size.
// - A later phase gets its start list when the admin advances the qualified
//   athletes on the Results page: best ranked athlete last, groups of the phase's
//   group size (5 when not set).
const { upsertChild, updateRow, softDelete } = require('./repo');
const { rankPhase } = require('./ranking');

const DEFAULT_GROUP_SIZE = 5;

const heldPhases = (db, eventId) => db.prepare(`
  SELECT * FROM phase WHERE event_id = ? AND deleted_at IS NULL AND status <> 'skipped' ORDER BY sequence`).all(eventId);

function previousHeld(db, phase) {
  const held = heldPhases(db, phase.event_id);
  const i = held.findIndex((p) => p.id === phase.id);
  return i > 0 ? held[i - 1] : null;
}

function nextHeld(db, phase) {
  return heldPhases(db, phase.event_id).find((p) => p.sequence > phase.sequence) || null;
}

const isFirstHeld = (db, phase) => phase.status !== 'skipped' && !previousHeld(db, phase);

const phaseHasRuns = (db, phaseId) => Boolean(db.prepare(`
  SELECT 1 FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
   WHERE pe.phase_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL LIMIT 1`).get(phaseId));

const hasStartList = (db, phaseId) => Boolean(db.prepare(
  'SELECT 1 FROM heat WHERE phase_id = ? AND deleted_at IS NULL LIMIT 1').get(phaseId));

// All of the phase's athletes have an accepted score and no run is left open.
function isComplete(db, phase) {
  if (['finished', 'official'].includes(phase.status)) return true;
  const row = db.prepare(`
    SELECT COUNT(*) AS athletes,
           SUM(CASE WHEN EXISTS (SELECT 1 FROM run r WHERE r.phase_entry_id = pe.id AND r.deleted_at IS NULL
                                   AND r.status = 'confirmed') THEN 1 ELSE 0 END) AS scored,
           SUM((SELECT COUNT(*) FROM run r WHERE r.phase_entry_id = pe.id AND r.deleted_at IS NULL
                  AND r.status <> 'confirmed')) AS open_runs
      FROM phase_entry pe WHERE pe.phase_id = ? AND pe.deleted_at IS NULL AND pe.status = 'ok'`).get(phase.id);
  return row.athletes > 0 && row.scored === row.athletes && !row.open_runs;
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Splits a start order into groups of at most `size`, as even as possible, bigger groups last.
function splitGroups(list, size) {
  if (!list.length) return [];
  const count = Math.ceil(list.length / Math.max(1, size));
  const base = Math.floor(list.length / count);
  const extra = list.length % count;
  const groups = [];
  let at = 0;
  for (let g = 0; g < count; g++) {
    const n = base + (g >= count - extra ? 1 : 0);
    groups.push(list.slice(at, at + n));
    at += n;
  }
  return groups;
}

// Writes a start list: `groups` = arrays of entry ids in start order. Only changed rows are written.
function writeStartList(db, phaseId, groups) {
  const keep = new Set();
  let order = 0;
  groups.forEach((members, gi) => {
    const heat = upsertChild(db, 'heat', { phase_id: phaseId, heat_number: gi + 1 });
    for (const entryId of members) {
      order += 1;
      const pe = upsertChild(db, 'phase_entry', { phase_id: phaseId, entry_id: entryId }, {
        heat_id: heat.id, start_order: order, status: 'ok',
        total_score: null, tie_break_score: null, rank: null, is_qualified: 0, q_override: null
      });
      keep.add(pe.id);
    }
  });
  for (const pe of db.prepare('SELECT id FROM phase_entry WHERE phase_id = ? AND deleted_at IS NULL').all(phaseId)) {
    if (!keep.has(pe.id)) softDelete(db, 'phase_entry', 'id = ?', [pe.id]);
  }
  softDelete(db, 'heat', 'phase_id = ? AND heat_number > ?', [phaseId, groups.length]);
}

function clearStartList(db, phaseId) {
  softDelete(db, 'phase_entry', 'phase_id = ?', [phaseId]);
  softDelete(db, 'heat', 'phase_id = ?', [phaseId]);
}

// First phase: the imported groups and seeding, or groups of the phase's group size by seeding.
function firstPhaseGroups(db, phase) {
  const entries = db.prepare(`
    SELECT id, COALESCE(start_group, 1) AS grp FROM entry
     WHERE event_id = ? AND deleted_at IS NULL AND status = 'entered'
     ORDER BY ${phase.group_size ? '' : 'grp, '}COALESCE(seed, 999999), bib`).all(phase.event_id);
  if (phase.group_size) return splitGroups(entries.map((e) => e.id), phase.group_size);
  const numbers = [...new Set(entries.map((e) => e.grp))];
  return numbers.map((n) => entries.filter((e) => e.grp === n).map((e) => e.id));
}

// Keeps the first held phase's start list in step with the entries until its first run.
// Skipped phases without runs lose any start list they had.
function syncFirstPhase(db, eventId) {
  for (const p of db.prepare("SELECT id FROM phase WHERE event_id = ? AND deleted_at IS NULL AND status = 'skipped'").all(eventId)) {
    if (hasStartList(db, p.id) && !phaseHasRuns(db, p.id)) clearStartList(db, p.id);
  }
  const first = heldPhases(db, eventId)[0];
  if (!first || phaseHasRuns(db, first.id)) return;
  const groups = firstPhaseGroups(db, first);
  if (groups.length) writeStartList(db, first.id, groups);
  else if (hasStartList(db, first.id)) clearStartList(db, first.id);
}

// Sets the group size of a phase (null = imported groups in the first phase, 5 later)
// and regroups its start list while no run has been made in it.
function setGroupSize(db, phase, size) {
  if (phaseHasRuns(db, phase.id)) return 'results.groupsLocked';
  updateRow(db, 'phase', phase.id, { group_size: size });
  const fresh = db.prepare('SELECT * FROM phase WHERE id = ?').get(phase.id);
  if (isFirstHeld(db, fresh)) {
    syncFirstPhase(db, fresh.event_id);
  } else if (hasStartList(db, fresh.id)) {
    const order = db.prepare(`
      SELECT entry_id FROM phase_entry WHERE phase_id = ? AND deleted_at IS NULL ORDER BY start_order`).all(fresh.id);
    writeStartList(db, fresh.id, splitGroups(order.map((r) => r.entry_id), size || DEFAULT_GROUP_SIZE));
  }
  return null;
}

// Advances the athletes with Q to the next held phase: best ranked last, athletes
// tied on rank in random order (ICF B.1 / C.1), groups of the next phase's group size.
function advance(db, phase) {
  const next = nextHeld(db, phase);
  if (!next) return 'results.noNextPhase';
  if (phaseHasRuns(db, next.id)) return 'results.nextStarted';
  if (!isComplete(db, phase)) return 'results.notComplete';
  const rows = rankPhase(db, phase.id).filter((r) => r.q);
  if (!rows.length) return 'results.noneSelected';
  const order = shuffle(rows).sort((a, b) => b.rank - a.rank).map((r) => r.pe.entry_id);
  writeStartList(db, next.id, splitGroups(order, next.group_size || DEFAULT_GROUP_SIZE));
  if (!['finished', 'official'].includes(phase.status)) updateRow(db, 'phase', phase.id, { status: 'finished' });
  return null;
}

function undoAdvance(db, phase) {
  const next = nextHeld(db, phase);
  if (!next || !hasStartList(db, next.id)) return 'results.notAdvanced';
  if (phaseHasRuns(db, next.id)) return 'results.nextStarted';
  clearStartList(db, next.id);
  return null;
}

module.exports = {
  DEFAULT_GROUP_SIZE, heldPhases, previousHeld, nextHeld, isFirstHeld, phaseHasRuns, hasStartList,
  isComplete, splitGroups, syncFirstPhase, setGroupSize, advance, undoAdvance
};

