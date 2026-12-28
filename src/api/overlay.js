// Data for the streaming overlays: GET /api/overlay/<type>
//
//   startlist     athletes of the current group in start order
//   athlete       the athlete on the water: name, club, run, score
//   groupresults  ranking of the current group's athletes
//   leaderboard   ranking of the whole phase with every run's score and Q
//
// "Current" follows the head judge: the athlete put on the water last (judging:current).
// After the phase is finished the overlays keep showing that phase, except `athlete`,
// which only shows an athlete who is on the water now.
//
// Query parameters (optional) to show something else than the current group:
//   ?phase=<phase id>   a phase of the active competition
//   ?group=<number>     a group of that phase (default: the current group, or group 1)
//
// Every answer has { type, visible, competition, event, phase, group }; `visible` is
// false when there is nothing to show (the overlay hides itself). Scores come as
// numbers and as text formatted in the competition's language (score_text).
// The overlays reload the data on the Socket.io messages judging:current,
// judging:changed, results:changed, events:changed, athletes:changed and competition:active.
const express = require('express');
const { computeRanking, round2 } = require('../ranking');
const { isComplete, nextHeld } = require('../startlists');

function overlayRouter({ db, settings }) {
  const router = express.Router();

  const activeId = () => settings.get('activeCompetitionId') || null;
  const live = (table, id) => (id ? db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id) : null);

  function phaseInActive(phaseId) {
    const p = db.prepare(`
      SELECT p.*, e.competition_id, e.code AS event_code, e.name AS event_name
        FROM phase p JOIN event e ON e.id = p.event_id
       WHERE p.id = ? AND p.deleted_at IS NULL AND e.deleted_at IS NULL`).get(phaseId);
    return p && p.competition_id === activeId() ? p : null;
  }

  // A run with its phase entry, when it belongs to the active competition.
  function runInActive(runId) {
    const run = live('run', runId);
    const pe = run && live('phase_entry', run.phase_entry_id);
    const phase = pe && phaseInActive(pe.phase_id);
    return phase ? { run, pe, phase } : null;
  }

  function currentRun() {
    const cur = settings.get('judgingCurrent');
    return cur && cur.competitionId === activeId() ? runInActive(cur.runId) : null;
  }

  // The run the head judge put on the water last, even after the phase was finished.
  function lastRun() {
    return currentRun() || runInActive(settings.get('overlayRunId'));
  }

  function numberFormat(language) {
    try {
      return new Intl.NumberFormat(language || 'en', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
    } catch {
      return new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
    }
  }

  const heatsOf = (phaseId) => db.prepare(
    'SELECT * FROM heat WHERE phase_id = ? AND deleted_at IS NULL ORDER BY heat_number').all(phaseId);

  // Athletes of a phase by phase entry id: bib, names, club, group.
  function athletesOf(phaseId) {
    return new Map(db.prepare(`
      SELECT pe.id, pe.heat_id, pe.start_order, pe.status, en.bib, a.first_name, a.last_name,
             COALESCE(NULLIF(c.short_name, ''), c.name) AS club_short, c.name AS club
        FROM phase_entry pe
        JOIN entry en ON en.id = pe.entry_id
        JOIN athlete a ON a.id = en.athlete_id
        LEFT JOIN club c ON c.id = a.club_id AND c.deleted_at IS NULL
       WHERE pe.phase_id = ? AND pe.deleted_at IS NULL`).all(phaseId).map((r) => [r.id, r]));
  }

  const person = (a) => ({
    bib: a.bib ?? '',
    first_name: a.first_name || '',
    last_name: a.last_name || '',
    name: [a.first_name, a.last_name].filter(Boolean).join(' '),
    club: a.club || '',
    club_short: a.club_short || a.club || '',
    has_club: Boolean(a.club)
  });

  // Where the overlay looks: competition, phase, group and the run on the water.
  // `force` (a run from runInActive) is shown as the athlete on the water instead of the current one.
  function resolve(query, force) {
    const cid = activeId();
    if (!cid) return null;
    const competition = db.prepare(
      'SELECT id, name, short_name, default_language FROM competition WHERE id = ? AND deleted_at IS NULL').get(cid);
    if (!competition) return null;

    const ref = force || lastRun();
    const now = force || currentRun();
    let phase = null;
    if (query.phase) phase = phaseInActive(String(query.phase));
    else if (ref) phase = ref.phase;
    if (!phase) return { competition };

    const heats = heatsOf(phase.id);
    let heat = null;
    if (query.group) heat = heats.find((h) => h.heat_number === Number(query.group)) || null;
    else if (ref && ref.pe.phase_id === phase.id) heat = heats.find((h) => h.id === ref.pe.heat_id) || null;
    if (!heat && !query.group) heat = heats[0] || null;

    return {
      competition, phase, heats, heat,
      onWater: now && now.pe.phase_id === phase.id ? now : null,
      fmt: numberFormat(competition.default_language)
    };
  }

  function base(type, ctx) {
    const c = ctx && ctx.competition;
    const p = ctx && ctx.phase;
    const out = {
      type,
      visible: false,
      competition: c ? { name: c.name, short_name: c.short_name || '', display_name: c.short_name || c.name } : null,
      event: null,
      phase: null,
      group: null
    };
    if (!p) return out;
    const next = nextHeld(db, p);
    out.event = { code: p.event_code, name: p.event_name };
    out.phase = {
      id: p.id,
      name: p.name,
      status: p.status,
      ranking: p.ranking_method === 'sum_best_n' && p.counted_runs === 2 ? 'sum2' : 'best',
      ranking_best: !(p.ranking_method === 'sum_best_n' && p.counted_runs === 2),
      ranking_sum2: p.ranking_method === 'sum_best_n' && p.counted_runs === 2,
      advance_count: p.advance_count,
      has_advance: Boolean(p.advance_count && next),
      complete: isComplete(db, p)
    };
    if (ctx.heat) {
      const maxRun = db.prepare(`
        SELECT MAX(r.run_number) m, SUM(CASE WHEN r.status <> 'confirmed' THEN 1 ELSE 0 END) AS open
          FROM run r JOIN phase_entry pe ON pe.id = r.phase_entry_id
         WHERE pe.heat_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL`).get(ctx.heat.id);
      out.group = {
        number: ctx.heat.heat_number,
        of: ctx.heats.length,
        run_number: maxRun.m || 0,
        has_runs: Boolean(maxRun.m),
        run_in_progress: Boolean(maxRun.open)
      };
    }
    return out;
  }

  // ---- The four data feeds ---------------------------------------------

  function startlist(ctx) {
    const out = base('startlist', ctx);
    if (!ctx || !ctx.heat) return out;
    const athletes = [...athletesOf(ctx.phase.id).values()]
      .filter((a) => a.heat_id === ctx.heat.id && a.status === 'ok')
      .sort((a, b) => a.start_order - b.start_order);
    out.athletes = athletes.map((a, i) => ({
      ...person(a),
      order: i + 1,
      on_water: Boolean(ctx.onWater && ctx.onWater.pe.id === a.id)
    }));
    out.visible = out.athletes.length > 0;
    return out;
  }

  function athlete(ctx) {
    const out = base('athlete', ctx);
    const w = ctx && ctx.onWater;
    if (!w || !ctx.heat || ctx.heat.id !== w.pe.heat_id) return out;
    const a = athletesOf(ctx.phase.id).get(w.pe.id);
    if (!a) return out;
    const group = [...athletesOf(ctx.phase.id).values()].filter((x) => x.heat_id === w.pe.heat_id)
      .sort((x, y) => x.start_order - y.start_order);
    const scores = db.prepare(`
      SELECT id, final_score FROM run WHERE phase_entry_id = ? AND deleted_at IS NULL AND status = 'confirmed'
         AND final_score IS NOT NULL`).all(w.pe.id);
    const before = scores.filter((s) => s.id !== w.run.id).map((s) => Number(s.final_score));
    const scored = w.run.status === 'confirmed' && w.run.final_score != null;
    const score = scored ? Number(w.run.final_score) : null;
    const bestBefore = before.length ? Math.max(...before) : null;
    const best = scored ? Math.max(score, bestBefore ?? score) : bestBefore;

    // Live score during the run: mean of the judges' current totals (a judge who hasn't
    // started counts as 0), the same way the run score is calculated when it is accepted.
    // Every judge has a sheet from the moment the athlete is on the water; a judge has
    // started once the sheet has a move or the judge has moved it on (review, confirmed).
    const sheets = db.prepare(`
      SELECT js.judge_slot, js.status, js.total_points,
             EXISTS (SELECT 1 FROM scored_move sm WHERE sm.judge_score_id = js.id AND sm.deleted_at IS NULL) AS has_moves
        FROM judge_score js WHERE js.run_id = ? AND js.deleted_at IS NULL`).all(w.run.id)
      .filter((x) => x.judge_slot <= ctx.phase.judge_count);
    const judges = Math.max(1, ctx.phase.judge_count);
    const live = round2(sheets.reduce((sum, x) => sum + Number(x.total_points || 0), 0) / judges);

    out.athlete = { ...person(a), position: group.findIndex((x) => x.id === a.id) + 1, of: group.length };
    out.run = {
      number: w.run.run_number,
      status: w.run.status,
      on_water: !scored,
      scored,
      score,
      score_text: scored ? ctx.fmt.format(score) : '',
      live_score: scored ? score : live,
      live_score_text: ctx.fmt.format(scored ? score : live),
      judges,
      judges_started: sheets.filter((x) => x.status !== 'open' || x.has_moves).length,
      judges_done: sheets.filter((x) => ['submitted', 'confirmed'].includes(x.status)).length,
      held: Boolean(ctx.held)
    };
    out.best = {
      has: best !== null,
      score: best,
      score_text: best === null ? '' : ctx.fmt.format(best),
      is_new: scored && (bestBefore === null || score > bestBefore)
    };
    // Place in the phase now: the phase score (best run, or best 2 added) and rank.
    const row = computeRanking(db, ctx.phase.id).rows.find((r) => r.pe.id === w.pe.id);
    out.standing = {
      has: Boolean(row && row.ranked),
      rank: row && row.ranked ? row.rank : null,
      rank_text: row && row.ranked ? String(row.rank) : '',
      score: row && row.ranked ? row.total : null,
      score_text: row && row.ranked ? ctx.fmt.format(row.total) : ''
    };
    out.visible = true;
    return out;
  }

  function ranked(ctx) {
    const { rows, cutRank } = computeRanking(db, ctx.phase.id);
    const athletes = athletesOf(ctx.phase.id);
    return { rows: rows.filter((r) => r.pe.status === 'ok').map((r) => ({ r, a: athletes.get(r.pe.id) || {} })), cutRank };
  }

  function groupresults(ctx) {
    const out = base('groupresults', ctx);
    if (!ctx || !ctx.heat) return out;
    const { rows } = ranked(ctx);
    const mine = rows.filter((x) => x.r.pe.heat_id === ctx.heat.id);
    out.rows = mine.map(({ r, a }) => {
      const better = mine.filter((x) => x.r.ranked && r.ranked && x.r.rank < r.rank).length;
      return {
        ...person(a),
        ranked: r.ranked,
        rank: r.ranked ? better + 1 : null,
        rank_text: r.ranked ? String(better + 1) : '',
        score: r.ranked ? r.total : null,
        score_text: r.ranked ? ctx.fmt.format(r.total) : '–',
        runs_done: r.scores.length,
        on_water: Boolean(ctx.onWater && ctx.onWater.pe.id === r.pe.id),
        q: r.q
      };
    });
    out.visible = out.rows.length > 0;
    return out;
  }

  function leaderboard(ctx) {
    const out = base('leaderboard', ctx);
    if (!ctx || !ctx.phase) return out;
    const { rows, cutRank } = ranked(ctx);
    const runs = db.prepare(`
      SELECT r.id, r.phase_entry_id, r.run_number, r.status, r.final_score FROM run r
        JOIN phase_entry pe ON pe.id = r.phase_entry_id
       WHERE pe.phase_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL`).all(ctx.phase.id);
    const counted = ctx.phase.ranking_method === 'sum_best_n' ? Math.max(1, ctx.phase.counted_runs) : 1;
    const maxRuns = Math.max(counted, 1, ...runs.map((r) => r.run_number));
    const showQ = out.phase.has_advance;

    out.run_columns = Array.from({ length: maxRuns }, (_, i) => ({ number: i + 1 }));
    out.run_count = maxRuns;
    out.rows = rows.map(({ r, a }, i) => {
      const mine = runs.filter((x) => x.phase_entry_id === r.pe.id);
      const countedRuns = mine.filter((x) => x.status === 'confirmed')
        .sort((x, y) => Number(y.final_score) - Number(x.final_score) || x.run_number - y.run_number)
        .slice(0, counted).map((x) => x.run_number);
      const next = rows[i + 1];
      return {
        ...person(a),
        ranked: r.ranked,
        rank: r.ranked ? r.rank : null,
        rank_text: r.ranked ? String(r.rank) : '',
        total: r.ranked ? r.total : null,
        total_text: r.ranked ? ctx.fmt.format(r.total) : '–',
        on_water: Boolean(ctx.onWater && ctx.onWater.pe.id === r.pe.id),
        q: showQ && r.q,
        // Last athlete above the qualifying cut: the line is drawn under this row.
        cut: Boolean(showQ && cutRank && r.ranked && r.rank <= cutRank && (!next || !next.r.ranked || next.r.rank > cutRank)),
        runs: Array.from({ length: maxRuns }, (_, k) => {
          const run = mine.find((x) => x.run_number === k + 1);
          const done = run && run.status === 'confirmed' && run.final_score != null;
          return {
            number: k + 1,
            scored: Boolean(done),
            counted: Boolean(done && countedRuns.includes(k + 1)),
            on_water: Boolean(run && !done && ctx.onWater && ctx.onWater.run.id === run.id),
            score: done ? Number(run.final_score) : null,
            score_text: done ? ctx.fmt.format(Number(run.final_score)) : '–'
          };
        })
      };
    });
    out.athlete_count = out.rows.length;
    out.q_count = out.rows.filter((r) => r.q).length;
    out.visible = out.rows.length > 0;
    return out;
  }

  const FEEDS = { startlist, athlete, groupresults, leaderboard };

  // The run whose score the head judge accepted last, when that was less than `holdMs` ago.
  function recentlyAccepted(holdMs) {
    const cid = activeId();
    if (!cid || !holdMs) return null;
    const last = db.prepare(`
      SELECT r.id, r.confirmed_at FROM run r
        JOIN phase_entry pe ON pe.id = r.phase_entry_id AND pe.deleted_at IS NULL
        JOIN phase p ON p.id = pe.phase_id AND p.deleted_at IS NULL
        JOIN event e ON e.id = p.event_id AND e.deleted_at IS NULL
       WHERE e.competition_id = ? AND r.deleted_at IS NULL AND r.status = 'confirmed' AND r.confirmed_at IS NOT NULL
       ORDER BY r.confirmed_at DESC LIMIT 1`).get(cid);
    if (!last) return null;
    const left = holdMs - (Date.now() - Date.parse(last.confirmed_at));
    if (left <= 0) return null;
    const run = runInActive(last.id);
    return run ? { run, left } : null;
  }

  router.get('/overlay/:type', (req, res) => {
    const feed = FEEDS[req.params.type];
    if (!feed) return res.status(404).json({ error: 'error.notFound' });
    res.set('Cache-Control', 'no-store');

    // ?hold=<seconds> (athlete): an accepted score stays on screen at least that long, even
    // when the head judge has already put the next athlete on the water. `refresh_ms` tells
    // the overlay when to ask again.
    const hold = Math.min(30, Math.max(0, Number(req.query.hold) || 0));
    if (req.params.type === 'athlete' && hold && !req.query.phase && !req.query.group) {
      const held = recentlyAccepted(hold * 1000);
      const now = currentRun();
      if (held && (!now || now.run.id !== held.run.id)) {
        const ctx = resolve(req.query, held.run);
        if (ctx) ctx.held = true;
        return res.json({ ...feed(ctx), refresh_ms: Math.ceil(held.left) + 50 });
      }
      if (held) return res.json({ ...feed(resolve(req.query)), refresh_ms: Math.ceil(held.left) + 50 });
    }
    res.json(feed(resolve(req.query)));
  });

  return router;
}

module.exports = { overlayRouter };
