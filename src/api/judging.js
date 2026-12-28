// REST API for the head judge tablet: phases and groups, the athlete on the
// water, judges' sheets, accepting a run score and reopening a judge's sheet.
//
// Groups are `heat` rows; each phase_entry belongs to one group and has one
// `run` row per run it makes. A group makes all its runs before the next group.
// Putting an athlete on the water gives every judge of the phase an open sheet
// (src/sheets.js), so a run is never left without sheets – also a 0 run whose
// judges had nothing to enter before the head judge sent the next athlete.
//
// Socket.io messages sent from here:
//   judging:current        { competitionId, runId, phaseId, heatId, phaseEntryId, runNumber, judgeCount }
//                          – the athlete on the water; judge tablets follow it.
//   judging:sheet-reopened { competitionId, runId, slot } – the judge in `slot` edits the sheet again.
//   judging:dns            { competitionId, runId } – the run was set as did not start.
//   judging:rerun          { competitionId, runId, runNumber, judgeCount } – the run is made again; sheets start empty.
//   judging:changed        { competitionId, phaseId, runId? } – runs, start lists or results changed.
// The judge tablets are expected to send `judging:changed` with the runId
// whenever a judge's sheet changes, so the head judge sees it at once.
const express = require('express');
const QRCode = require('qrcode');
const { insertRow, updateRow, upsertChild, nowIso } = require('../repo');
const { rankPhase, round2 } = require('../ranking');
const { syncFirstPhase, isFirstHeld } = require('../startlists');
const { ensureSheet, ensureSheets, replaceSheets, replacedTotals } = require('../sheets');
const { getLanAddress } = require('../network');

// judge_score.status → what the head judge sees
const SHEET_STATE = { open: 'scoring', reopened: 'scoring', submitted: 'review', confirmed: 'final' };

function judgingRouter({ db, settings, emit }) {
  const router = express.Router();

  const fail = (res, status, key) => res.status(status).json({ error: key });
  const live = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);
  const activeId = () => settings.get('activeCompetitionId') || null;
  const changed = (data) => emit('judging:changed', { competitionId: activeId(), ...data });

  // ---- Reading -------------------------------------------------------

  const phasesOf = (eventId) => db.prepare(
    'SELECT * FROM phase WHERE event_id = ? AND deleted_at IS NULL ORDER BY sequence').all(eventId);
  const heatsOf = (phaseId) => db.prepare(
    'SELECT * FROM heat WHERE phase_id = ? AND deleted_at IS NULL ORDER BY heat_number').all(phaseId);

  // Phase → event → competition, or null when it isn't in the active competition.
  function phaseInActive(phaseId) {
    const p = db.prepare(`
      SELECT p.*, e.competition_id, e.code AS event_code, e.name AS event_name, e.status AS event_status
        FROM phase p JOIN event e ON e.id = p.event_id
       WHERE p.id = ? AND p.deleted_at IS NULL AND e.deleted_at IS NULL`).get(phaseId);
    return p && p.competition_id === activeId() ? p : null;
  }

  // Athletes of a group in start order, with their run `runNumber` when given.
  function groupAthletes(heatId, runNumber) {
    return db.prepare(`
      SELECT pe.id AS phase_entry_id, pe.start_order, pe.status AS entry_status,
             en.bib, a.first_name, a.last_name, a.country_code,
             r.id AS run_id, r.status AS run_status, r.final_score
        FROM phase_entry pe
        JOIN entry en ON en.id = pe.entry_id
        JOIN athlete a ON a.id = en.athlete_id
        LEFT JOIN run r ON r.phase_entry_id = pe.id AND r.run_number = ? AND r.deleted_at IS NULL
       WHERE pe.heat_id = ? AND pe.deleted_at IS NULL
       ORDER BY pe.start_order`).all(runNumber ?? -1, heatId);
  }

  // Why a phase has no start list yet (the first held phase gets it from the entries).
  function startListBlocker(phase) {
    if (phase.status === 'skipped') return 'judging.phaseSkipped';
    if (isFirstHeld(db, phase)) return 'judging.noAthletes';
    return 'judging.waitingForAdvance';
  }

  function phaseSummary(phase) {
    const heats = heatsOf(phase.id);
    const sizes = Object.fromEntries(db.prepare(`
      SELECT heat_id, COUNT(*) n FROM phase_entry WHERE phase_id = ? AND deleted_at IS NULL GROUP BY heat_id`)
      .all(phase.id).map((r) => [r.heat_id, r.n]));
    const runs = db.prepare(`
      SELECT pe.heat_id, r.run_number, COUNT(*) AS started,
             SUM(CASE WHEN r.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed
        FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
       WHERE pe.phase_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL
       GROUP BY pe.heat_id, r.run_number ORDER BY r.run_number`).all(phase.id);
    const athletes = heats.length
      ? Object.values(sizes).reduce((s, n) => s + n, 0)
      : null;
    return {
      id: phase.id,
      name: phase.name,
      sequence: phase.sequence,
      status: phase.status,
      judge_count: phase.judge_count,
      ranking: phase.ranking_method === 'sum_best_n' && phase.counted_runs === 2 ? 'sum2' : 'best',
      advance_count: phase.advance_count,
      athletes,
      start_list_ready: heats.length > 0,
      start_list_blocker: heats.length ? null : startListBlocker(phase),
      groups: heats.map((h) => ({
        id: h.id,
        number: h.heat_number,
        size: sizes[h.id] || 0,
        runs: runs.filter((r) => r.heat_id === h.id)
          .map((r) => ({ number: r.run_number, started: r.started, confirmed: r.confirmed }))
      }))
    };
  }

  function currentRunId() {
    const cur = settings.get('judgingCurrent');
    if (!cur || cur.competitionId !== activeId()) return null;
    const run = live('run', cur.runId);
    return run ? run.id : null;
  }

  function sheetsOf(run, judgeCount) {
    const scores = db.prepare(
      'SELECT * FROM judge_score WHERE run_id = ? AND deleted_at IS NULL').all(run.id);
    const moves = db.prepare(`
      SELECT sm.id, sm.sequence, sm.side, sm.base_points, sm.bonus_points, sm.is_counted, sm.is_void,
             m.name AS move_name, m.code AS move_code
        FROM scored_move sm JOIN move m ON m.id = sm.move_id
       WHERE sm.judge_score_id = ? AND sm.deleted_at IS NULL
       ORDER BY sm.sequence`);
    const bonuses = db.prepare(`
      SELECT smb.points, b.name, b.short_label
        FROM scored_move_bonus smb JOIN bonus b ON b.id = smb.bonus_id
       WHERE smb.scored_move_id = ? AND smb.deleted_at IS NULL
       ORDER BY b.sort_order, b.name`);
    const sheets = [];
    for (let slot = 1; slot <= judgeCount; slot++) {
      const js = scores.find((s) => s.judge_slot === slot);
      const list = js ? moves.all(js.id).map((m) => ({
        ...m,
        points: m.base_points + m.bonus_points,
        bonuses: bonuses.all(m.id)
      })) : [];
      sheets.push({
        slot,
        judge_score_id: js ? js.id : null,
        raw_status: js ? js.status : null,
        state: js ? (SHEET_STATE[js.status] || 'scoring') : 'scoring',
        // Sheets exist from the start, so "started" = the judge has entered a move or moved the sheet on.
        started: Boolean(js && (js.status !== 'open' || list.length)),
        reopened: Boolean(js && js.status === 'reopened'),
        total: js ? js.total_points : 0,
        moves: list
      });
    }
    return sheets;
  }

  function runDetail(runId) {
    const run = live('run', runId);
    if (!run) return null;
    const pe = live('phase_entry', run.phase_entry_id);
    const phase = pe && phaseInActive(pe.phase_id);
    if (!phase) return null;
    const heats = heatsOf(phase.id);
    const heat = heats.find((h) => h.id === pe.heat_id);
    if (!heat) return null;
    const group = groupAthletes(heat.id, run.run_number);
    const index = group.findIndex((g) => g.phase_entry_id === pe.id);
    const me = group[index];
    const sheets = sheetsOf(run, phase.judge_count);
    const allFinal = sheets.every((s) => s.state === 'final');
    const mean = allFinal ? round2(sheets.reduce((s, x) => s + x.total, 0) / sheets.length) : null;
    // Rerun: the totals of the attempt the last rerun replaced.
    const replaced = run.rerun_count > 0 ? replacedTotals(db, run.id) : {};
    for (const s of sheets) s.replaced_total = replaced[s.slot] ?? null;
    const prevList = sheets.map((s) => s.replaced_total ?? 0);

    // Every existing run of the group, in the order they were made: Previous walks back along it.
    const order = db.prepare(`
      SELECT r.id FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
       WHERE pe.heat_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL
       ORDER BY r.run_number, pe.start_order`).all(heat.id).map((r) => r.id);
    const at = order.indexOf(run.id);
    const maxRun = db.prepare(`
      SELECT MAX(r.run_number) m FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
       WHERE pe.heat_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL`).get(heat.id).m;
    const nextHeat = heats.find((h) => h.heat_number > heat.heat_number);
    const nextGroupFirst = nextHeat ? groupAthletes(nextHeat.id, 1)[0] || null : null;
    const competition = db.prepare('SELECT id, name, short_name FROM competition WHERE id = ?').get(phase.competition_id);

    return {
      competition,
      event: { id: phase.event_id, code: phase.event_code, name: phase.event_name },
      phase: { id: phase.id, name: phase.name, status: phase.status, judge_count: phase.judge_count },
      group: { id: heat.id, number: heat.heat_number, of: heats.length, size: group.length, max_run: maxRun },
      // The last athlete of the group's latest run: the head judge decides what comes next.
      is_group_end: index === group.length - 1 && run.run_number === maxRun,
      run: {
        id: run.id, number: run.run_number, status: run.status, is_dns: run.is_dns === 1,
        rerun_count: run.rerun_count || 0,
        replaced_score: run.rerun_count > 0 ? round2(prevList.reduce((a, b) => a + b, 0) / (prevList.length || 1)) : null,
        final_score: run.final_score == null ? null : Number(run.final_score), confirmed_at: run.confirmed_at
      },
      athlete: {
        phase_entry_id: pe.id, position: index + 1,
        bib: me.bib, first_name: me.first_name, last_name: me.last_name, country_code: me.country_code
      },
      sheets,
      all_final: allFinal,
      mean,
      is_current: currentRunId() === run.id,
      prev_run_id: at > 0 ? order[at - 1] : null,
      next_athlete: group[index + 1] ? { phase_entry_id: group[index + 1].phase_entry_id, bib: group[index + 1].bib, last_name: group[index + 1].last_name } : null,
      next_run_first: group[0] ? { phase_entry_id: group[0].phase_entry_id, bib: group[0].bib, last_name: group[0].last_name, run_number: run.run_number + 1 } : null,
      next_group_first: nextGroupFirst
        ? { phase_entry_id: nextGroupFirst.phase_entry_id, bib: nextGroupFirst.bib, last_name: nextGroupFirst.last_name, group_number: nextHeat.heat_number }
        : null
    };
  }

  // ---- Routes --------------------------------------------------------

  // Address the tablets open (the admin UI is usually opened on localhost).
  const tabletUrls = (req) => {
    const base = `http://${getLanAddress()}:${req.socket.localPort}`;
    return {
      head: `${base}/head-judge.html`,
      judge1: `${base}/judge.html?judge=1`,
      judge2: `${base}/judge.html?judge=2`,
      judge3: `${base}/judge.html?judge=3`
    };
  };

  router.get('/judging/info', (req, res) => {
    const urls = tabletUrls(req);
    res.json({ headJudgeUrl: urls.head, judgeUrls: [urls.judge1, urls.judge2, urls.judge3] });
  });

  // QR code (SVG) of a tablet address: head, judge1, judge2 or judge3.
  router.get('/judging/qr/:target', async (req, res, next) => {
    const url = tabletUrls(req)[req.params.target];
    if (!url) return fail(res, 404, 'error.notFound');
    try {
      const svg = await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
    } catch (err) {
      next(err);
    }
  });

  router.get('/judging/overview', (_req, res) => {
    const cid = activeId();
    const competition = cid
      ? db.prepare('SELECT id, name, short_name FROM competition WHERE id = ? AND deleted_at IS NULL').get(cid)
      : null;
    if (!competition) return res.json({ competition: null, events: [], current: null });
    const events = db.prepare(`
      SELECT id, code, name, status,
             (SELECT COUNT(*) FROM entry en WHERE en.event_id = e.id AND en.deleted_at IS NULL AND en.status = 'entered') AS entry_count
        FROM event e WHERE competition_id = ? AND deleted_at IS NULL ORDER BY sort_order, code`).all(cid);
    const runId = currentRunId();
    res.json({
      competition,
      events: events.map((e) => {
        db.transaction(() => syncFirstPhase(db, e.id))();
        return { ...e, phases: phasesOf(e.id).map(phaseSummary) };
      }),
      current: runId ? runDetail(runId) : null
    });
  });

  // A group's athletes with their run `n` (run_id is null when they haven't made it).
  router.get('/judging/groups/:id/runs/:n', (req, res) => {
    const heat = live('heat', req.params.id);
    if (!heat || !phaseInActive(heat.phase_id)) return fail(res, 404, 'error.notFound');
    res.json({ athletes: groupAthletes(heat.id, Number(req.params.n)) });
  });

  router.get('/judging/runs/:id', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    res.json(detail);
  });

  // Puts an athlete on the water: { phase_entry_id, run_number }. Creates the run when
  // needed, and an open sheet for every judge of the phase who has none on it yet.
  router.post('/judging/current', (req, res) => {
    const peId = String(req.body?.phase_entry_id ?? '');
    const runNumber = Number(req.body?.run_number);
    const pe = live('phase_entry', peId);
    const phase = pe && phaseInActive(pe.phase_id);
    if (!phase) return fail(res, 404, 'error.notFound');
    if (phase.status === 'skipped') return fail(res, 409, 'judging.phaseSkipped');
    if (!Number.isInteger(runNumber) || runNumber < 1) return fail(res, 422, 'validation.invalid');
    // No gaps: run N+1 of a group starts only after run N exists.
    const maxRun = db.prepare(`
      SELECT MAX(r.run_number) m FROM run r JOIN phase_entry x ON x.id = r.phase_entry_id
       WHERE x.heat_id = ? AND r.deleted_at IS NULL`).get(pe.heat_id).m || 0;
    if (runNumber > maxRun + 1) return fail(res, 409, 'judging.runGap');

    const run = db.transaction(() => {
      let r = db.prepare('SELECT * FROM run WHERE phase_entry_id = ? AND run_number = ?').get(pe.id, runNumber);
      if (!r) r = insertRow(db, 'run', { phase_entry_id: pe.id, run_number: runNumber, status: 'on_water', started_at: nowIso() });
      else if (r.deleted_at) r = upsertChild(db, 'run', { phase_entry_id: pe.id, run_number: runNumber }, { status: 'on_water', started_at: nowIso() });
      ensureSheets(db, r.id, phase.judge_count);
      if (phase.status === 'pending') updateRow(db, 'phase', phase.id, { status: 'running' });
      if (phase.event_status === 'draft') updateRow(db, 'event', phase.event_id, { status: 'running' });
      return r;
    })();
    settings.set('judgingCurrent', { competitionId: activeId(), runId: run.id });
    settings.set('overlayRunId', run.id);   // overlays keep showing this group after the phase is finished
    emit('judging:current', {
      competitionId: activeId(), runId: run.id, phaseId: phase.id, heatId: pe.heat_id,
      phaseEntryId: pe.id, runNumber, judgeCount: phase.judge_count
    });
    changed({ phaseId: phase.id, runId: run.id });
    res.json(runDetail(run.id));
  });

  // Head judge accepts the run score: every judge's sheet must be final.
  router.post('/judging/runs/:id/accept', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    if (detail.run.is_dns) return fail(res, 409, 'judging.isDns');
    if (!detail.all_final) return fail(res, 409, 'judging.notAllFinal');
    db.transaction(() => {
      const run = live('run', detail.run.id);
      updateRow(db, 'run', run.id, {
        status: 'confirmed', final_score: detail.mean, confirmed_at: nowIso(), ended_at: run.ended_at || nowIso()
      });
      rankPhase(db, detail.phase.id);
    })();
    changed({ phaseId: detail.phase.id, runId: detail.run.id });
    res.json(runDetail(detail.run.id));
  });

  // Hands a judge's sheet back to the judge ({ slot }). The head judge never edits sheets.
  // A judge without a sheet on the run (a run made before sheets were created up front)
  // gets one, so the judge tablet brings the judge to it.
  router.post('/judging/runs/:id/reopen', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    const sheet = detail.sheets.find((s) => s.slot === Number(req.body?.slot));
    if (!sheet) return fail(res, 404, 'error.notFound');
    if (detail.run.is_dns) return fail(res, 409, 'judging.isDns');
    if (sheet.judge_score_id && sheet.state === 'scoring') return fail(res, 409, 'judging.alreadyOpen');
    db.transaction(() => {
      if (sheet.judge_score_id) updateRow(db, 'judge_score', sheet.judge_score_id, { status: 'reopened' });
      else ensureSheet(db, detail.run.id, sheet.slot, 'reopened');
      if (detail.run.status === 'confirmed') {
        updateRow(db, 'run', detail.run.id, { status: 'review', final_score: null, confirmed_at: null });
        rankPhase(db, detail.phase.id);
      }
    })();
    emit('judging:sheet-reopened', { competitionId: activeId(), runId: detail.run.id, slot: sheet.slot });
    changed({ phaseId: detail.phase.id, runId: detail.run.id });
    res.json(runDetail(detail.run.id));
  });

  // DNS (did not start): the run is accepted with 0 points without the judges' sheets.
  // Sheets already started are kept but no longer count; the judges' tablets move on.
  router.post('/judging/runs/:id/dns', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    if (detail.run.is_dns) return res.json(detail);
    if (detail.run.status === 'confirmed') return fail(res, 409, 'judging.alreadyAccepted');
    db.transaction(() => {
      const run = live('run', detail.run.id);
      updateRow(db, 'run', run.id, {
        status: 'confirmed', is_dns: 1, final_score: 0, confirmed_at: nowIso(), ended_at: run.ended_at || nowIso()
      });
      rankPhase(db, detail.phase.id);
    })();
    emit('judging:dns', { competitionId: activeId(), runId: detail.run.id });
    changed({ phaseId: detail.phase.id, runId: detail.run.id });
    res.json(runDetail(detail.run.id));
  });

  // Undo DNS: the run is open again and the judges get their sheets back.
  router.post('/judging/runs/:id/undo-dns', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    if (!detail.run.is_dns) return fail(res, 409, 'judging.notDns');
    db.transaction(() => {
      updateRow(db, 'run', detail.run.id, { status: 'judging', is_dns: 0, final_score: null, confirmed_at: null });
      ensureSheets(db, detail.run.id, detail.phase.judge_count);
      rankPhase(db, detail.phase.id);
    })();
    changed({ phaseId: detail.phase.id, runId: detail.run.id });
    res.json(runDetail(detail.run.id));
  });

  // Rerun: the athlete makes the same run again (e.g. the timer didn't start). The earlier
  // sheets are kept as replaced and no longer count; every judge gets an empty sheet, an
  // accepted score is taken back, and the athlete is on the water again.
  router.post('/judging/runs/:id/rerun', (req, res) => {
    const detail = runDetail(req.params.id);
    if (!detail) return fail(res, 404, 'error.notFound');
    if (detail.run.is_dns) return fail(res, 409, 'judging.isDns');
    const phase = phaseInActive(detail.phase.id);
    if (phase.status === 'finished' || phase.status === 'official') return fail(res, 409, 'judging.phaseClosed');
    db.transaction(() => {
      const run = live('run', detail.run.id);
      updateRow(db, 'run', run.id, {
        status: 'on_water', final_score: null, confirmed_at: null, confirmed_by: null, ended_at: null,
        started_at: nowIso(), rerun_count: (run.rerun_count || 0) + 1
      });
      replaceSheets(db, run.id, detail.phase.judge_count);
      rankPhase(db, detail.phase.id);
    })();
    settings.set('judgingCurrent', { competitionId: activeId(), runId: detail.run.id });
    settings.set('overlayRunId', detail.run.id);
    emit('judging:rerun', { competitionId: activeId(), runId: detail.run.id, runNumber: detail.run.number, judgeCount: detail.phase.judge_count });
    emit('judging:current', {
      competitionId: activeId(), runId: detail.run.id, phaseId: detail.phase.id, heatId: detail.group.id,
      phaseEntryId: detail.athlete.phase_entry_id, runNumber: detail.run.number, judgeCount: detail.phase.judge_count
    });
    changed({ phaseId: detail.phase.id, runId: detail.run.id });
    res.json(runDetail(detail.run.id));
  });

  // Closes the phase: final ranking, and the next phase's start list can be made.
  router.post('/judging/phases/:id/finish', (req, res) => {
    const phase = phaseInActive(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const open = db.prepare(`
      SELECT COUNT(*) n FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
       WHERE pe.phase_id = ? AND r.deleted_at IS NULL AND r.status <> 'confirmed'`).get(phase.id).n;
    if (open) return res.status(409).json({ error: 'judging.unconfirmedRuns', count: open });
    db.transaction(() => {
      rankPhase(db, phase.id);
      updateRow(db, 'phase', phase.id, { status: 'finished' });
    })();
    const cur = settings.get('judgingCurrent');
    if (cur && cur.competitionId === activeId()) settings.set('judgingCurrent', null);
    emit('events:changed', { competitionId: phase.competition_id, eventId: phase.event_id });
    changed({ phaseId: phase.id });
    res.json(phaseSummary(live('phase', phase.id)));
  });

  return router;
}

module.exports = { judgingRouter, SHEET_STATE };


