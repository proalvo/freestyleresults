// Results data shared by the Results page (src/api/results.js) and the printed
// results (src/print.js).
//
//   phaseDetail(db, phase, { water })  one phase: ranking, run scores, Q
//   overallResults(db, event)          the event's final ranking over all phases
const { computeRanking } = require('./ranking');
const {
  DEFAULT_GROUP_SIZE, heldPhases, nextHeld, isFirstHeld, phaseHasRuns, hasStartList, isComplete
} = require('./startlists');

const groupSizes = (db, phaseId) => db.prepare(`
  SELECT h.heat_number, COUNT(pe.id) AS n FROM heat h
    LEFT JOIN phase_entry pe ON pe.heat_id = h.id AND pe.deleted_at IS NULL
   WHERE h.phase_id = ? AND h.deleted_at IS NULL GROUP BY h.id ORDER BY h.heat_number`).all(phaseId).map((r) => r.n);

// Athletes of a phase by phase_entry id.
const phaseAthletes = (db, phaseId) => new Map(db.prepare(`
  SELECT pe.id, pe.entry_id, en.bib, a.first_name, a.last_name, a.country_code, h.heat_number,
         c.name AS club_name, c.short_name AS club_short
    FROM phase_entry pe JOIN entry en ON en.id = pe.entry_id JOIN athlete a ON a.id = en.athlete_id
    LEFT JOIN club c ON c.id = a.club_id AND c.deleted_at IS NULL
    LEFT JOIN heat h ON h.id = pe.heat_id
   WHERE pe.phase_id = ? AND pe.deleted_at IS NULL`).all(phaseId).map((r) => [r.id, r]));

const rankingKey = (phase) => (phase.ranking_method === 'sum_best_n' && phase.counted_runs === 2 ? 'sum2' : 'best');

// `water`: { phase_entry_id, run_number } of the run on the water, if any.
function phaseDetail(db, phase, { water = null } = {}) {
  const event = db.prepare('SELECT id, code, name, competition_id FROM event WHERE id = ?').get(phase.event_id);
  const next = nextHeld(db, phase);
  const advanced = Boolean(next && hasStartList(db, next.id));
  const { rows, cutRank } = computeRanking(db, phase.id);

  const athletes = phaseAthletes(db, phase.id);
  const runs = db.prepare(`
    SELECT r.phase_entry_id, r.run_number, r.status, r.final_score, r.is_dns FROM run r
      JOIN phase_entry pe ON pe.id = r.phase_entry_id
     WHERE pe.phase_id = ? AND r.deleted_at IS NULL AND pe.deleted_at IS NULL ORDER BY r.run_number`).all(phase.id);
  const maxRuns = Math.max(phase.ranking_method === 'sum_best_n' ? phase.counted_runs : 1, ...runs.map((r) => r.run_number), 1);
  const counted = phase.ranking_method === 'sum_best_n' ? Math.max(1, phase.counted_runs) : 1;

  return {
    event: { id: event.id, code: event.code, name: event.name },
    phase: {
      id: phase.id, name: phase.name, status: phase.status,
      ranking: rankingKey(phase),
      advance_count: phase.advance_count, zero_score_advance: phase.zero_score_advance === 1,
      group_size: phase.group_size, first: isFirstHeld(db, phase), group_sizes: groupSizes(db, phase.id),
      has_runs: phaseHasRuns(db, phase.id), complete: isComplete(db, phase),
      runs_confirmed: runs.filter((r) => r.status === 'confirmed').length,
      runs_open: runs.filter((r) => r.status !== 'confirmed').length
    },
    next: next ? {
      id: next.id, name: next.name, group_size: next.group_size || DEFAULT_GROUP_SIZE,
      has_runs: phaseHasRuns(db, next.id), group_sizes: groupSizes(db, next.id)
    } : null,
    advanced,
    max_runs: maxRuns,
    cut_rank: cutRank || null,
    rows: rows.map((r) => {
      const a = athletes.get(r.pe.id) || {};
      const mine = runs.filter((x) => x.phase_entry_id === r.pe.id);
      const countedRuns = mine.filter((x) => x.status === 'confirmed')
        .sort((x, y) => Number(y.final_score) - Number(x.final_score) || x.run_number - y.run_number)
        .slice(0, counted).map((x) => x.run_number);
      return {
        phase_entry_id: r.pe.id, rank: r.rank, start_order: r.pe.start_order, bib: a.bib, first_name: a.first_name, last_name: a.last_name,
        country_code: a.country_code, club: a.club_short || a.club_name || null, group: a.heat_number, status: r.pe.status,
        runs: Array.from({ length: maxRuns }, (_, i) => {
          const run = mine.find((x) => x.run_number === i + 1);
          if (!run) return { number: i + 1, state: 'none', score: null, counted: false };
          const on = water && water.phase_entry_id === run.phase_entry_id && water.run_number === run.run_number;
          return {
            number: i + 1,
            state: run.status === 'confirmed' ? 'scored' : on ? 'on_water' : 'judging',
            score: run.status === 'confirmed' ? Number(run.final_score) : null,
            dns: run.is_dns === 1,   // did not start: shown as DNS, counts as 0
            counted: countedRuns.includes(i + 1)
          };
        }),
        total: r.scores.length ? r.total : null,
        best_move: r.scores.length ? r.bestMove : null,
        ranked: r.ranked, q: r.q, q_auto: r.auto,
        q_override: r.pe.q_override === null || r.pe.q_override === undefined ? null : r.pe.q_override === 1,
        can_qualify: r.canQualify, tied_at_cut: r.tiedAtCut
      };
    }),
    q_count: rows.filter((r) => r.q).length,
    rule_count: rows.filter((r) => r.auto).length
  };
}

// The event's final ranking. Athletes are placed by the last phase they took part in:
// first everyone in the last held phase (by its ranking), then those who stopped in
// the phase before it, and so on. Within a phase, athletes without a score (not yet
// raced, DNS, DNF, DSQ) come last without a rank.
function overallResults(db, event) {
  const phases = heldPhases(db, event.id).filter((p) => hasStartList(db, p.id));
  const placed = new Set();
  const groups = [];
  const scores = new Map();   // entry_id → { phaseId → { total, status } }
  let before = 0;

  for (const phase of phases) {
    for (const r of computeRanking(db, phase.id).rows) {
      if (!scores.has(r.pe.entry_id)) scores.set(r.pe.entry_id, {});
      scores.get(r.pe.entry_id)[phase.id] = { total: r.scores.length ? r.total : null, status: r.pe.status };
    }
  }

  for (const phase of phases.slice().reverse()) {
    const athletes = phaseAthletes(db, phase.id);
    const mine = computeRanking(db, phase.id).rows.filter((r) => !placed.has(r.pe.entry_id));
    const rows = mine.map((r) => {
      placed.add(r.pe.entry_id);
      const a = athletes.get(r.pe.id) || {};
      const better = r.ranked ? mine.filter((x) => x.ranked && x.rank < r.rank).length : null;
      return {
        rank: r.ranked ? before + better + 1 : null,
        bib: a.bib, first_name: a.first_name, last_name: a.last_name,
        country_code: a.country_code, club: a.club_short || a.club_name || null,
        status: r.pe.status,
        phase_id: phase.id,
        phases: phases.map((p) => ({ phase_id: p.id, ...(scores.get(r.pe.entry_id)[p.id] || { total: null, status: null }) }))
      };
    });
    before += mine.filter((r) => r.ranked).length;
    groups.push({ phase: { id: phase.id, name: phase.name }, rows });
  }

  const last = phases[phases.length - 1];
  return {
    event: { id: event.id, code: event.code, name: event.name },
    phases: phases.map((p) => ({ id: p.id, name: p.name, complete: isComplete(db, p) })),
    complete: Boolean(last) && isComplete(db, last),
    athletes: placed.size,
    groups
  };
}

module.exports = { phaseDetail, overallResults, rankingKey };

