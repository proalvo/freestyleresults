// REST API for events and their phases.
const express = require('express');
const { insertRow, updateRow, softDelete } = require('../repo');

const EVENT_STATUSES = ['draft', 'running', 'finished'];
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;   // local time of the competition

// UI ranking choice <-> database columns
const RANKINGS = {
  best: { ranking_method: 'best_run', counted_runs: 1 },     // "Best score"
  sum2: { ranking_method: 'sum_best_n', counted_runs: 2 }    // "Best 2 scores added"
};
function rankingKey(phase) {
  return phase.ranking_method === 'sum_best_n' && phase.counted_runs === 2 ? 'sum2' : 'best';
}

function eventsRouter({ db, emit }) {
  const router = express.Router();

  const live = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);

  const hasRuns = (eventId) => Boolean(db.prepare(`
    SELECT 1 FROM run r
      JOIN phase_entry pe ON pe.id = r.phase_entry_id
      JOIN phase p ON p.id = pe.phase_id
     WHERE p.event_id = ? AND r.deleted_at IS NULL LIMIT 1`).get(eventId));

  const phasesOf = (eventId) => db.prepare(
    'SELECT * FROM phase WHERE event_id = ? AND deleted_at IS NULL ORDER BY sequence'
  ).all(eventId);

  // Creates the event's phases from a progression template (or a single final).
  function createPhases(eventId, progressionId) {
    const template = progressionId
      ? db.prepare(`SELECT * FROM progression_phase
                     WHERE progression_system_id = ? AND deleted_at IS NULL ORDER BY sequence`).all(progressionId)
      : [];
    const rows = template.length
      ? template
      : [{ id: null, phase_type: 'final', name: 'Final', counted_runs: 1, ranking_method: 'best_run', advance_count: null }];
    rows.forEach((tp, i) => insertRow(db, 'phase', {
      event_id: eventId,
      progression_phase_id: tp.id,
      phase_type: tp.phase_type,
      name: tp.name,
      sequence: i + 1,
      counted_runs: tp.counted_runs,
      judge_count: 3,
      score_aggregation: 'mean',
      ranking_method: tp.ranking_method,
      advance_count: i === rows.length - 1 ? null : tp.advance_count,
      zero_score_advance: tp.zero_score_advance ?? 1,
      status: 'pending'
    }));
  }

  // Soft-deleted rows keep their unique keys, so move them out of the way.
  // Only used while no runs exist, so nothing scored is lost.
  function retirePhases(eventId) {
    for (const p of phasesOf(eventId)) {
      softDelete(db, 'phase_entry', 'phase_id = ?', [p.id]);
      softDelete(db, 'phase_judge', 'phase_id = ?', [p.id]);
      softDelete(db, 'heat', 'phase_id = ?', [p.id]);
      // Move the sequence out of the way first, so the synced delete carries it too.
      const min = db.prepare('SELECT MIN(sequence) m FROM phase WHERE event_id = ?').get(eventId).m;
      db.prepare('UPDATE phase SET sequence = ? WHERE id = ?').run(Math.min(min, 0) - 1, p.id);
      softDelete(db, 'phase', 'id = ?', [p.id]);
    }
  }

  // next_phase_id = the next phase that is not skipped. Only changed rows are written.
  function relinkPhases(eventId) {
    const phases = phasesOf(eventId);
    phases.forEach((p, i) => {
      const next = phases.slice(i + 1).find((n) => n.status !== 'skipped');
      const nextId = next ? next.id : null;
      if (p.next_phase_id !== nextId) updateRow(db, 'phase', p.id, { next_phase_id: nextId });
    });
  }

  function eventDetail(id) {
    const e = db.prepare(`
      SELECT e.*, rs.name AS rule_set_name, ps.name AS progression_name,
             ps.min_athletes AS progression_min, ps.max_athletes AS progression_max,
             (SELECT COUNT(*) FROM entry en WHERE en.event_id = e.id AND en.deleted_at IS NULL) AS entry_count,
             (SELECT COUNT(*) FROM entry en WHERE en.event_id = e.id AND en.deleted_at IS NULL AND en.status = 'withdrawn') AS withdrawn_count
        FROM event e
        JOIN rule_set rs ON rs.id = e.rule_set_id
        LEFT JOIN progression_system ps ON ps.id = e.progression_system_id
       WHERE e.id = ? AND e.deleted_at IS NULL`).get(id);
    if (!e) return null;
    e.has_runs = hasRuns(id);
    e.phases = phasesOf(id).map((p) => ({ ...p, ranking: rankingKey(p) }));
    return e;
  }

  function validateEvent(body, competitionId, eventId) {
    const errors = {};
    const data = {
      code: String(body.code ?? '').trim().toUpperCase(),
      name: String(body.name ?? '').trim(),
      rule_set_id: String(body.rule_set_id ?? '').trim(),
      progression_system_id: String(body.progression_system_id ?? '').trim() || null
    };
    if (body.status !== undefined) data.status = String(body.status);

    if (!data.code) errors.code = 'validation.required';
    else if (!CODE_RE.test(data.code)) errors.code = 'validation.eventCode';
    else if (db.prepare(`SELECT 1 FROM event WHERE competition_id = ? AND code = ? AND id <> ? AND deleted_at IS NULL`)
      .get(competitionId, data.code, eventId || '')) errors.code = 'validation.codeInUse';
    if (!data.name) errors.name = 'validation.required';
    else if (data.name.length > 200) errors.name = 'validation.tooLong';
    if (!data.rule_set_id || !live('rule_set', data.rule_set_id)) errors.rule_set_id = 'validation.required';
    if (data.progression_system_id && !live('progression_system', data.progression_system_id)) {
      errors.progression_system_id = 'validation.invalid';
    }
    if (data.status !== undefined && !EVENT_STATUSES.includes(data.status)) errors.status = 'validation.invalid';
    return { data, errors };
  }

  const changed = (competitionId, eventId) => emit('events:changed', { competitionId, eventId });

  // ---- Lookups for the forms -----------------------------------------
  router.get('/event-lookups', (_req, res) => {
    const ruleSets = db.prepare(`SELECT id, code, name FROM rule_set
                                  WHERE deleted_at IS NULL ORDER BY name`).all();
    const progressions = db.prepare(`SELECT id, code, name, group_name, description, min_athletes, max_athletes
                                       FROM progression_system WHERE deleted_at IS NULL
                                      ORDER BY group_name IS NULL, group_name, COALESCE(min_athletes, 0), name`).all();
    const phaseStmt = db.prepare(`SELECT name, phase_type, sequence, advance_count, counted_runs, ranking_method, zero_score_advance
                                    FROM progression_phase WHERE progression_system_id = ? AND deleted_at IS NULL
                                   ORDER BY sequence`);
    for (const p of progressions) p.phases = phaseStmt.all(p.id).map((ph) => ({ ...ph, ranking: rankingKey(ph) }));
    res.json({ ruleSets, progressions });
  });

  // ---- List ------------------------------------------------------------
  router.get('/competitions/:cid/events', (req, res) => {
    const items = db.prepare(`
      SELECT e.id, e.code, e.name, e.status, e.sort_order, e.row_version, rs.name AS rule_set_name,
             (SELECT COUNT(*) FROM entry en WHERE en.event_id = e.id AND en.deleted_at IS NULL) AS entry_count
        FROM event e JOIN rule_set rs ON rs.id = e.rule_set_id
       WHERE e.competition_id = ? AND e.deleted_at IS NULL
       ORDER BY e.sort_order, e.code`).all(req.params.cid);
    const phaseStmt = db.prepare(
      'SELECT name, phase_type, status FROM phase WHERE event_id = ? AND deleted_at IS NULL ORDER BY sequence');
    for (const e of items) e.phases = phaseStmt.all(e.id);
    res.json({ items });
  });

  // ---- Create ----------------------------------------------------------
  router.post('/competitions/:cid/events', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return res.status(404).json({ error: 'error.notFound' });
    const { data, errors } = validateEvent(req.body || {}, cid, null);
    if (Object.keys(errors).length) return res.status(422).json({ errors });

    const event = db.transaction(() => {
      const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) m FROM event WHERE competition_id = ? AND deleted_at IS NULL').get(cid).m;
      const row = insertRow(db, 'event', { ...data, competition_id: cid, status: 'draft', sort_order: max + 1 });
      createPhases(row.id, data.progression_system_id);
      relinkPhases(row.id);
      return row;
    })();
    changed(cid, event.id);
    res.status(201).json(eventDetail(event.id));
  });

  // ---- Read ------------------------------------------------------------
  router.get('/events/:id', (req, res) => {
    const e = eventDetail(req.params.id);
    if (!e) return res.status(404).json({ error: 'error.notFound' });
    res.json(e);
  });

  // ---- Update event + phases (one save) -------------------------------
  router.put('/events/:id', (req, res) => {
    const current = live('event', req.params.id);
    if (!current) return res.status(404).json({ error: 'error.notFound' });
    const body = req.body || {};
    const { data, errors } = validateEvent(body, current.competition_id, current.id);

    const locked = hasRuns(current.id);
    if (locked) {   // rule set and progression can't change once runs exist
      data.rule_set_id = current.rule_set_id;
      data.progression_system_id = current.progression_system_id;
      delete errors.rule_set_id;
      delete errors.progression_system_id;
    }
    // The phases come from the event's own progression system (none = a single final);
    // the rule set has nothing to do with them.
    const progressionChanged = !locked && data.progression_system_id !== current.progression_system_id;

    // Phases are validated only when they are kept (a progression change recreates them).
    const existing = new Map(phasesOf(current.id).map((p) => [p.id, p]));
    const phaseInput = progressionChanged ? [] : (Array.isArray(body.phases) ? body.phases : []);
    const phaseOps = [];
    phaseInput.forEach((p, i) => {
      const err = (field, key) => { errors[`phases.${i}.${field}`] = key; };
      const old = p.id ? existing.get(p.id) : null;
      if (p.id && !old) return err('name', 'error.notFound');
      if (old && old.status === 'official') return;   // read-only
      const ranking = RANKINGS[p.ranking] ? p.ranking : null;
      if (!ranking) err('ranking', 'validation.invalid');
      const judges = Number(p.judge_count);
      if (!Number.isInteger(judges) || judges < 1 || judges > 3) err('judge_count', 'validation.invalid');
      let advance = p.advance_count === '' || p.advance_count == null ? null : Number(p.advance_count);
      if (advance !== null && (!Number.isInteger(advance) || advance < 1)) err('advance_count', 'validation.positive');
      const start = p.scheduled_start ? String(p.scheduled_start).slice(0, 16) : null;
      if (start && !DATETIME_RE.test(start)) err('scheduled_start', 'validation.date');
      let status = old ? old.status : 'pending';
      if (p.status && p.status !== status) {
        if (['pending', 'skipped'].includes(status) && ['pending', 'skipped'].includes(p.status)) status = p.status;
        else err('status', 'validation.invalid');
      }
      const name = String(p.name ?? (old && old.name) ?? '').trim();
      if (!old && !name) err('name', 'validation.required');
      phaseOps.push({ old, version: p.row_version, fields: {
        ...(old ? {} : { name, phase_type: 'custom' }),
        judge_count: judges, ...RANKINGS[ranking || 'best'], advance_count: advance,
        scheduled_start: start, status
      } });
    });
    if (Object.keys(errors).length) return res.status(422).json({ errors });

    try {
      db.transaction(() => {
        updateRow(db, 'event', current.id, data, body.row_version);
        if (progressionChanged) {
          retirePhases(current.id);
          createPhases(current.id, data.progression_system_id);
        } else {
          let seq = Math.max(0, ...[...existing.values()].map((p) => p.sequence));
          for (const op of phaseOps) {
            if (op.old) {
              const diff = Object.fromEntries(Object.entries(op.fields).filter(([k, v]) => op.old[k] !== v));
              if (Object.keys(diff).length) updateRow(db, 'phase', op.old.id, diff, op.version);
            } else {
              insertRow(db, 'phase', { ...op.fields, event_id: current.id, sequence: ++seq, score_aggregation: 'mean' });
            }
          }
        }
        // The last phase never advances anyone.
        const phases = phasesOf(current.id);
        const last = phases[phases.length - 1];
        if (last && last.advance_count !== null && last.status !== 'official') {
          updateRow(db, 'phase', last.id, { advance_count: null });
        }
        relinkPhases(current.id);
      })();
    } catch (err) {
      if (err.code === 'CONFLICT') return res.status(409).json({ error: 'error.conflictEvent' });
      throw err;
    }
    changed(current.competition_id, current.id);
    res.json(eventDetail(current.id));
  });

  // ---- Reorder -----------------------------------------------------------
  router.post('/events/:id/move', (req, res) => {
    const e = live('event', req.params.id);
    if (!e) return res.status(404).json({ error: 'error.notFound' });
    const dir = req.body && req.body.direction === 'up' ? 'up' : 'down';
    db.transaction(() => {
      const list = db.prepare(`SELECT id, sort_order FROM event WHERE competition_id = ? AND deleted_at IS NULL
                                ORDER BY sort_order, code`).all(e.competition_id);
      const i = list.findIndex((x) => x.id === e.id);
      const j = dir === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      // Renumber 1..n so duplicates from old data can't stall the swap.
      list.forEach((x, k) => { if (x.sort_order !== k + 1) updateRow(db, 'event', x.id, { sort_order: k + 1 }); });
    })();
    changed(e.competition_id, e.id);
    res.json({ ok: true });
  });

  // ---- Delete (soft, with everything below the event) ----------------
  router.delete('/events/:id', (req, res) => {
    const e = live('event', req.params.id);
    if (!e) return res.status(404).json({ error: 'error.notFound' });
    const PHASES = 'SELECT id FROM phase WHERE event_id = ?';
    const PE = `SELECT id FROM phase_entry WHERE phase_id IN (${PHASES})`;
    const RUNS = `SELECT id FROM run WHERE phase_entry_id IN (${PE})`;
    const JS = `SELECT id FROM judge_score WHERE run_id IN (${RUNS})`;
    const SM = `SELECT id FROM scored_move WHERE judge_score_id IN (${JS})`;
    const cascade = [
      ['scored_move_bonus', `scored_move_id IN (${SM})`],
      ['scored_move', `id IN (${SM})`],
      ['judge_score', `id IN (${JS})`],
      ['run', `id IN (${RUNS})`],
      ['phase_entry', `id IN (${PE})`],
      ['phase_judge', `phase_id IN (${PHASES})`],
      ['heat', `phase_id IN (${PHASES})`],
      ['phase', 'event_id = ?'],
      ['entry', 'event_id = ?'],
      ['team_ranking_event', 'event_id = ?'],
      ['event', 'id = ?']
    ];
    db.transaction(() => {
      // Free the code for a new event (UNIQUE includes deleted rows); done first
      // so the synced delete carries the new code to the website as well.
      db.prepare('UPDATE event SET code = ? WHERE id = ?').run(`~${e.id.slice(-12)}`, e.id);
      for (const [table, where] of cascade) {
        softDelete(db, table, where, Array((where.match(/\?/g) || []).length).fill(e.id));
      }
    })();
    changed(e.competition_id, e.id);
    res.status(204).end();
  });

  return router;
}

module.exports = { eventsRouter };

