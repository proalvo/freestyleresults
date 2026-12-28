// REST API for the judge tablets (judge 1–3). There are no logins yet: each
// tablet is one judge slot, chosen when the page is opened (judge.html?judge=2).
//
// A judge works on one sheet (judge_score) at a time:
//   1. a sheet of theirs that is open, reopened by the head judge, or in review, oldest first;
//   2. otherwise the athlete the head judge put on the water, if this judge hasn't confirmed it yet;
//   3. otherwise the judge waits for the next athlete.
// Every judge gets an open sheet when the head judge puts the athlete on the water
// (src/sheets.js ensureSheets), so a run the judges haven't finished – also one with
// nothing to enter, a 0 run – brings the judges back to it under rule 1.
// Sheet status: open (scoring) -> submitted (review) -> confirmed (final score);
// the head judge can set a sheet back to reopened, which the judge sees as the review page.
//
// Every change sends `judging:changed` { competitionId, phaseId, runId } so the
// head judge and the judge's own tablet refresh.
const express = require('express');
const { insertRow, updateRow, softDelete, upsertChild, nowIso } = require('../repo');
const { recountSheet, ensureSheet } = require('../sheets');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCREEN = { open: 'scoring', reopened: 'review', submitted: 'review', confirmed: 'done' };

function judgeRouter({ db, settings, emit }) {
  const router = express.Router();

  const fail = (res, status, key) => res.status(status).json({ error: key });
  const activeId = () => settings.get('activeCompetitionId') || null;

  // Run → phase → event, or null when the run isn't in the active competition.
  function runContext(runId) {
    const r = db.prepare(`
      SELECT r.*, pe.id AS phase_entry_id, p.id AS phase_id, p.judge_count, e.id AS event_id,
             e.rule_set_id, e.competition_id, en.bib, a.first_name, a.last_name
        FROM run r
        JOIN phase_entry pe ON pe.id = r.phase_entry_id
        JOIN phase p ON p.id = pe.phase_id
        JOIN event e ON e.id = p.event_id
        JOIN entry en ON en.id = pe.entry_id
        JOIN athlete a ON a.id = en.athlete_id
       WHERE r.id = ? AND r.deleted_at IS NULL`).get(runId);
    return r && r.competition_id === activeId() ? r : null;
  }

  function currentRunId() {
    const cur = settings.get('judgingCurrent');
    return cur && cur.competitionId === activeId() ? cur.runId : null;
  }

  const sheetOf = (runId, slot) => db.prepare(
    'SELECT * FROM judge_score WHERE run_id = ? AND judge_slot = ? AND deleted_at IS NULL').get(runId, slot);

  // The run this judge should work on now (see the top of this file), or null.
  function taskRunId(slot) {
    const cid = activeId();
    if (!cid) return null;
    const pending = db.prepare(`
      SELECT js.run_id FROM judge_score js
        JOIN run r ON r.id = js.run_id
        JOIN phase_entry pe ON pe.id = r.phase_entry_id
        JOIN phase p ON p.id = pe.phase_id
        JOIN event e ON e.id = p.event_id
       WHERE js.judge_slot = ? AND js.deleted_at IS NULL AND js.status IN ('open', 'reopened', 'submitted')
         AND r.deleted_at IS NULL AND r.is_dns = 0 AND pe.deleted_at IS NULL AND p.deleted_at IS NULL
         AND e.deleted_at IS NULL AND e.competition_id = ? AND p.judge_count >= js.judge_slot
       ORDER BY r.created_at LIMIT 1`).get(slot, cid);
    if (pending) return pending.run_id;
    const cur = currentRunId();
    const ctx = cur && runContext(cur);
    if (!ctx || ctx.judge_count < slot || ctx.is_dns) return null;
    const sheet = sheetOf(cur, slot);
    return sheet && sheet.status === 'confirmed' ? null : cur;
  }

  // Moves, bonuses and tablet groups of a rule set, in tablet order.
  function rulesOf(ruleSetId) {
    const bonuses = db.prepare(`
      SELECT id, code, name, short_label, requires_bonus_id FROM bonus
       WHERE rule_set_id = ? AND deleted_at IS NULL ORDER BY sort_order, code`).all(ruleSetId);
    const moves = db.prepare(`
      SELECT id, code, name, short_label, base_points, is_sided FROM move
       WHERE rule_set_id = ? AND deleted_at IS NULL AND is_active = 1 ORDER BY sort_order, code`).all(ruleSetId);
    const points = db.prepare(`
      SELECT mb.move_id, mb.bonus_id, mb.points FROM move_bonus mb JOIN move m ON m.id = mb.move_id
       WHERE m.rule_set_id = ? AND mb.deleted_at IS NULL`).all(ruleSetId);
    const byMove = new Map(moves.map((m) => [m.id, { ...m, bonuses: {} }]));
    for (const p of points) if (byMove.has(p.move_id)) byMove.get(p.move_id).bonuses[p.bonus_id] = p.points;
    let groups = db.prepare(`
      SELECT g.id, g.name, gm.move_id FROM move_group g
        JOIN move_group_member gm ON gm.move_group_id = g.id AND gm.deleted_at IS NULL
       WHERE g.rule_set_id = ? AND g.deleted_at IS NULL ORDER BY g.sort_order, g.code, gm.sort_order`).all(ruleSetId)
      .reduce((list, row) => {
        if (!byMove.has(row.move_id)) return list;   // inactive move
        let g = list.find((x) => x.id === row.id);
        if (!g) list.push(g = { id: row.id, name: row.name, moves: [] });
        g.moves.push(row.move_id);
        return list;
      }, []);
    if (!groups.length) groups = [{ id: null, name: '', moves: moves.map((m) => m.id) }];
    return { bonuses, moves: [...byMove.values()], groups };
  }

  function sheetDetail(sheet) {
    if (!sheet) return null;
    const moves = db.prepare(`
      SELECT id, move_id, side, sequence, base_points, bonus_points, is_counted, is_void FROM scored_move
       WHERE judge_score_id = ? AND deleted_at IS NULL ORDER BY sequence`).all(sheet.id);
    const bonuses = db.prepare(
      'SELECT bonus_id FROM scored_move_bonus WHERE scored_move_id = ? AND deleted_at IS NULL');
    return {
      id: sheet.id,
      status: sheet.status,
      total: sheet.total_points,
      moves: moves.map((m) => ({ ...m, points: m.base_points + m.bonus_points, bonuses: bonuses.all(m.id).map((b) => b.bonus_id) }))
    };
  }

  function state(slot) {
    const runId = taskRunId(slot);
    const ctx = runId && runContext(runId);
    const cur = currentRunId();
    const curCtx = cur && runContext(cur);
    // While waiting, the buttons of the current event (or the competition's first event) are shown dimmed.
    const fallback = activeId() && db.prepare(`
      SELECT COALESCE(c.default_rule_set_id, (SELECT e.rule_set_id FROM event e WHERE e.competition_id = c.id
                AND e.deleted_at IS NULL ORDER BY e.sort_order LIMIT 1)) AS id
        FROM competition c WHERE c.id = ?`).get(activeId());
    const ruleSetId = ctx ? ctx.rule_set_id : curCtx ? curCtx.rule_set_id : fallback ? fallback.id : null;
    const sheet = ctx ? sheetOf(runId, slot) : null;
    return {
      slot,
      competition: Boolean(activeId()),
      // On the water but this phase has fewer judges than this slot.
      not_judging: Boolean(!ctx && curCtx && curCtx.judge_count < slot),
      rules: ruleSetId ? rulesOf(ruleSetId) : { bonuses: [], moves: [], groups: [] },
      task: ctx ? {
        run_id: ctx.id,
        run_number: ctx.run_number,
        athlete: { bib: ctx.bib, first_name: ctx.first_name, last_name: ctx.last_name },
        screen: sheet ? SCREEN[sheet.status] || 'scoring' : 'scoring',
        sheet: sheetDetail(sheet)
      } : null
    };
  }

  // ---- Changing a sheet ---------------------------------------------------

  function slotOf(req) {
    const slot = Number(req.params.slot);
    return Number.isInteger(slot) && slot >= 1 && slot <= 3 ? slot : null;
  }

  // The sheet of `slot` on `runId` (created when missing, e.g. for a run made before
  // sheets were created up front); refuses a confirmed sheet. The judge working on
  // the sheet moves the run from on the water to judging.
  function editableSheet(runId, slot) {
    const ctx = runContext(runId);
    if (!ctx || ctx.judge_count < slot) return { error: [404, 'error.notFound'] };
    if (ctx.is_dns) return { error: [409, 'judge.runDns'] };
    const existing = sheetOf(runId, slot);
    if (existing && existing.status === 'confirmed') return { error: [409, 'judge.alreadyConfirmed'] };
    const sheet = existing || ensureSheet(db, runId, slot);
    if (['pending', 'on_water'].includes(ctx.status)) updateRow(db, 'run', runId, { status: 'judging' });
    return { sheet, ctx };
  }

  // Validates a side and a set of bonus ids for a move; returns [bonusRows] or an error key.
  // "Requires": a bonus brings the bonuses it requires with it (directly or through another
  // one), so a required bonus can't be left off while a bonus that requires it is on.
  function checkMove(move, side, bonusIds) {
    if (move.is_sided && !['L', 'R'].includes(side)) return { error: 'judge.chooseSide' };
    const allowed = new Map(db.prepare(`
      SELECT mb.bonus_id, mb.points, b.requires_bonus_id FROM move_bonus mb JOIN bonus b ON b.id = mb.bonus_id
       WHERE mb.move_id = ? AND mb.deleted_at IS NULL AND b.deleted_at IS NULL`).all(move.id).map((r) => [r.bonus_id, r]));
    const ids = [];
    for (const start of new Set((bonusIds || []).map(String))) {
      if (!allowed.has(start)) return { error: 'judge.bonusNotAllowed' };
      for (let id = start; id && !ids.includes(id); id = allowed.get(id).requires_bonus_id) {
        if (!allowed.has(id)) return { error: 'judge.bonusRequires' };   // the move doesn't allow the required bonus
        ids.push(id);
      }
    }
    return { bonuses: ids.map((id) => ({ bonus_id: id, points: allowed.get(id).points })) };
  }

  function setBonuses(scoredMoveId, bonuses) {
    const keep = new Set(bonuses.map((b) => b.bonus_id));
    for (const b of bonuses) upsertChild(db, 'scored_move_bonus', { scored_move_id: scoredMoveId, bonus_id: b.bonus_id }, { points: b.points });
    for (const row of db.prepare('SELECT id, bonus_id FROM scored_move_bonus WHERE scored_move_id = ? AND deleted_at IS NULL').all(scoredMoveId)) {
      if (!keep.has(row.bonus_id)) softDelete(db, 'scored_move_bonus', 'id = ?', [row.id]);
    }
    return bonuses.reduce((s, b) => s + b.points, 0);
  }

  // The scored move with its sheet, if it belongs to `slot` and the sheet can still change.
  function editableMove(moveId, slot) {
    const sm = db.prepare('SELECT * FROM scored_move WHERE id = ? AND deleted_at IS NULL').get(moveId);
    const sheet = sm && db.prepare('SELECT * FROM judge_score WHERE id = ? AND deleted_at IS NULL').get(sm.judge_score_id);
    if (!sheet || sheet.judge_slot !== slot || !runContext(sheet.run_id)) return { error: [404, 'error.notFound'] };
    if (sheet.status === 'confirmed') return { error: [409, 'judge.alreadyConfirmed'] };
    return { sm, sheet };
  }

  function changed(sheet) {
    const ctx = runContext(sheet.run_id);
    emit('judging:changed', { competitionId: activeId(), phaseId: ctx ? ctx.phase_id : null, runId: sheet.run_id });
  }

  // ---- Routes ---------------------------------------------------------------

  router.get('/judge/:slot/state', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    res.json(state(slot));
  });

  // Adds a move: { id (made on the tablet, so a resent request is harmless), move_id, side, bonuses: [bonus_id] }
  router.post('/judge/:slot/runs/:runId/moves', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    const body = req.body || {};
    const id = String(body.id || '');
    if (!UUID_RE.test(id)) return fail(res, 422, 'validation.invalid');
    const existing = db.prepare('SELECT id FROM scored_move WHERE id = ?').get(id);
    if (existing) return res.json(state(slot));

    const result = db.transaction(() => {
      const { sheet, ctx, error } = editableSheet(req.params.runId, slot);
      if (error) return { error };
      const move = db.prepare('SELECT * FROM move WHERE id = ? AND deleted_at IS NULL AND is_active = 1').get(String(body.move_id || ''));
      if (!move || move.rule_set_id !== ctx.rule_set_id) return { error: [422, 'validation.invalid'] };
      const side = move.is_sided ? body.side : null;
      const check = checkMove(move, side, body.bonuses);
      if (check.error) return { error: [422, check.error] };
      const seq = db.prepare('SELECT COALESCE(MAX(sequence), 0) m FROM scored_move WHERE judge_score_id = ?').get(sheet.id).m + 1;
      insertRow(db, 'scored_move', {
        id, judge_score_id: sheet.id, move_id: move.id, side, sequence: seq,
        base_points: move.base_points, bonus_points: check.bonuses.reduce((s, b) => s + b.points, 0),
        is_counted: 1, is_void: 0, client_time: typeof body.client_time === 'string' ? body.client_time.slice(0, 40) : null
      });
      setBonuses(id, check.bonuses);
      recountSheet(db, sheet.id);
      return { sheet };
    })();
    if (result.error) return fail(res, ...result.error);
    changed(result.sheet);
    res.json(state(slot));
  });

  // Changes a move on the review page: { side?, bonuses?: [bonus_id], is_void? }
  router.put('/judge/:slot/moves/:id', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    const body = req.body || {};
    const result = db.transaction(() => {
      const { sm, sheet, error } = editableMove(req.params.id, slot);
      if (error) return { error };
      const move = db.prepare('SELECT * FROM move WHERE id = ?').get(sm.move_id);
      const side = move.is_sided ? (body.side !== undefined ? body.side : sm.side) : null;
      const current = db.prepare('SELECT bonus_id FROM scored_move_bonus WHERE scored_move_id = ? AND deleted_at IS NULL')
        .all(sm.id).map((b) => b.bonus_id);
      const check = checkMove(move, side, Array.isArray(body.bonuses) ? body.bonuses : current);
      if (check.error) return { error: [422, check.error] };
      const bonusPoints = setBonuses(sm.id, check.bonuses);
      const changes = { side, bonus_points: bonusPoints };
      if (body.is_void !== undefined) changes.is_void = body.is_void ? 1 : 0;
      const diff = Object.fromEntries(Object.entries(changes).filter(([k, v]) => sm[k] !== v));
      if (Object.keys(diff).length) updateRow(db, 'scored_move', sm.id, diff);
      recountSheet(db, sheet.id);
      return { sheet };
    })();
    if (result.error) return fail(res, ...result.error);
    changed(result.sheet);
    res.json(state(slot));
  });

  // Undo: removes a move entered by mistake (the scoring page's "Undo last").
  router.delete('/judge/:slot/moves/:id', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    const result = db.transaction(() => {
      const { sm, sheet, error } = editableMove(req.params.id, slot);
      if (error) return { error };
      softDelete(db, 'scored_move_bonus', 'scored_move_id = ?', [sm.id]);
      softDelete(db, 'scored_move', 'id = ?', [sm.id]);
      recountSheet(db, sheet.id);
      return { sheet };
    })();
    if (result.error) return fail(res, ...result.error);
    changed(result.sheet);
    res.json(state(slot));
  });

  // Scoring done: the sheet goes to review (also with no moves, e.g. a flipped athlete).
  router.post('/judge/:slot/runs/:runId/review', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    const result = db.transaction(() => {
      const { sheet, error } = editableSheet(req.params.runId, slot);
      if (error) return { error };
      if (sheet.status === 'open') updateRow(db, 'judge_score', sheet.id, { status: 'submitted', submitted_at: nowIso() });
      return { sheet };
    })();
    if (result.error) return fail(res, ...result.error);
    changed(result.sheet);
    res.json(state(slot));
  });

  // The judge confirms the final score of the sheet.
  router.post('/judge/:slot/runs/:runId/confirm', (req, res) => {
    const slot = slotOf(req);
    if (!slot) return fail(res, 404, 'error.notFound');
    const result = db.transaction(() => {
      const { sheet, error } = editableSheet(req.params.runId, slot);
      if (error) return { error };
      const saved = recountSheet(db, sheet.id);
      updateRow(db, 'judge_score', sheet.id, { status: 'confirmed', submitted_at: saved.submitted_at || nowIso() });
      return { sheet };
    })();
    if (result.error) return fail(res, ...result.error);
    changed(result.sheet);
    res.json(state(slot));
  });

  return router;
}

module.exports = { judgeRouter };



