// REST API for the Results page: a phase's ranking with "Q" (who advances),
// the group size of each phase, and advancing the qualified athletes.
//
// GET /api/results/phases/:id/score-details gives the moves behind the scores (src/score-details.js).
//
// Sends `results:changed` and `judging:changed` { competitionId, phaseId } after
// every change, so other admin screens and the head judge's tablet refresh.
const express = require('express');
const { updateRow } = require('../repo');
const { computeRanking, rankPhase } = require('../ranking');
const { phaseDetail } = require('../results-data');
const { scoreDetails } = require('../score-details');
const {
  nextHeld, phaseHasRuns, hasStartList, isComplete, syncFirstPhase, setGroupSize, advance, undoAdvance
} = require('../startlists');

function resultsRouter({ db, settings, emit }) {
  const router = express.Router();

  const fail = (res, status, key) => res.status(status).json({ error: key });
  const activeId = () => settings.get('activeCompetitionId') || null;

  function phaseInActive(phaseId) {
    const p = db.prepare(`
      SELECT p.*, e.competition_id FROM phase p JOIN event e ON e.id = p.event_id
       WHERE p.id = ? AND p.deleted_at IS NULL AND e.deleted_at IS NULL`).get(phaseId);
    return p && p.competition_id === activeId() ? p : null;
  }

  function detail(phaseId) {
    const phase = phaseInActive(phaseId);
    if (!phase) return null;
    const cur = settings.get('judgingCurrent');
    const water = cur && cur.competitionId === activeId()
      ? db.prepare('SELECT phase_entry_id, run_number FROM run WHERE id = ? AND deleted_at IS NULL').get(cur.runId) : null;
    return phaseDetail(db, phase, { water });
  }

  function changed(phaseId) {
    const data = { competitionId: activeId(), phaseId };
    emit('results:changed', data);
    emit('judging:changed', data);
  }

  // ---- Routes ---------------------------------------------------------------

  // Events of the active competition with their phases (for the event picker and phase tabs).
  router.get('/results/events', (_req, res) => {
    const cid = activeId();
    if (!cid) return res.json({ items: [] });
    const events = db.prepare(`
      SELECT id, code, name, status FROM event WHERE competition_id = ? AND deleted_at IS NULL ORDER BY sort_order, code`).all(cid);
    res.json({
      items: events.map((e) => {
        db.transaction(() => syncFirstPhase(db, e.id))();
        const phases = db.prepare(`
          SELECT id, name, status, sequence FROM phase WHERE event_id = ? AND deleted_at IS NULL ORDER BY sequence`).all(e.id);
        return {
          ...e,
          phases: phases.map((p) => ({
            ...p,
            has_start_list: hasStartList(db, p.id),
            has_runs: phaseHasRuns(db, p.id),
            complete: p.status !== 'skipped' && hasStartList(db, p.id) && isComplete(db, { ...p, event_id: e.id })
          }))
        };
      })
    });
  });

  router.get('/results/phases/:id', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    db.transaction(() => syncFirstPhase(db, phase.event_id))();
    res.json(detail(phase.id));
  });

  // Score details (Results page › Moves): the highest scoring move and every run's moves
  // as mean values. ?entry=<phase entry id>[,<id>…] limits it to those athletes.
  router.get('/results/phases/:id/score-details', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const entryIds = req.query.entry ? String(req.query.entry).split(',').filter(Boolean) : null;
    res.json(scoreDetails(db, phase, { entryIds }));
  });

  // Q by hand: { q: true | false }. Setting it back to what the rules say clears the hand-set value.
  router.put('/results/phase-entries/:id/q', (req, res) => {
    const pe = db.prepare('SELECT * FROM phase_entry WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    const phase = pe && phaseInActive(pe.phase_id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const next = nextHeld(db, phase);
    if (next && hasStartList(db, next.id)) return fail(res, 409, 'results.qLocked');
    const want = Boolean(req.body && req.body.q);
    const row = computeRanking(db, phase.id).rows.find((r) => r.pe.id === pe.id);
    if (want && !row.canQualify) return fail(res, 409, 'results.cantQualify');
    db.transaction(() => {
      updateRow(db, 'phase_entry', pe.id, { q_override: want === row.auto ? null : (want ? 1 : 0) });
      rankPhase(db, phase.id);
    })();
    changed(phase.id);
    res.json(detail(phase.id));
  });

  router.post('/results/phases/:id/reset-q', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const next = nextHeld(db, phase);
    if (next && hasStartList(db, next.id)) return fail(res, 409, 'results.qLocked');
    db.transaction(() => {
      for (const pe of db.prepare('SELECT id FROM phase_entry WHERE phase_id = ? AND deleted_at IS NULL AND q_override IS NOT NULL').all(phase.id)) {
        updateRow(db, 'phase_entry', pe.id, { q_override: null });
      }
      rankPhase(db, phase.id);
    })();
    changed(phase.id);
    res.json(detail(phase.id));
  });

  // { group_size: 2–20, or null = the imported groups (first phase) / 5 (later phases) }
  router.put('/results/phases/:id/group-size', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const raw = req.body ? req.body.group_size : undefined;
    const size = raw === null || raw === '' ? null : Number(raw);
    if (size !== null && !(Number.isInteger(size) && size >= 2 && size <= 20)) return fail(res, 422, 'validation.invalid');
    const error = db.transaction(() => setGroupSize(db, phase, size))();
    if (error) return fail(res, 409, error);
    changed(phase.id);
    res.json({ ok: true });
  });

  router.post('/results/phases/:id/advance', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const error = db.transaction(() => advance(db, phase))();
    if (error) return fail(res, 409, error);
    emit('events:changed', { competitionId: activeId(), eventId: phase.event_id });
    changed(phase.id);
    res.json(detail(phase.id));
  });

  router.post('/results/phases/:id/undo-advance', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const error = db.transaction(() => undoAdvance(db, phase))();
    if (error) return fail(res, 409, error);
    changed(phase.id);
    res.json(detail(phase.id));
  });

  return router;
}

module.exports = { resultsRouter };
