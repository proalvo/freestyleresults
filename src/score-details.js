// Score details of a phase (Results page › Moves): for each athlete
//   - the highest scoring move including bonuses performed on one of the runs of
//     the phase, as given by at least one judge (the 4th tie-breaker, ICF Appendix 8
//     A.6 / B.3 / C.3) – its full points as that judge scored it;
//   - every run's moves as mean values: the judges' counted points for the move
//     (base + bonuses) added up and divided by the phase's judge count. A judge who
//     didn't give the move counts 0, so a Loop (60) given by 2 of 3 judges is 40.
//
// Moves are matched across the judges' sheets by move and side. The judges' own
// sheets stay private: only how many judges gave a move or a bonus is told, never which.
//
// Only live sheets of the phase's judges count: sheets a rerun replaced and sheets of
// a judge slot above the phase's judge count are left out (the same as the run score).
// A DNS run has no moves. A run that isn't accepted yet is "provisional": its means
// follow the judges' current sheets, and it isn't used for the highest scoring move.
const { round2 } = require('./ranking');

function scoreDetails(db, phase, { entryIds = null } = {}) {
  const judges = Math.max(1, phase.judge_count || 1);
  const counted = phase.ranking_method === 'sum_best_n' ? Math.max(1, phase.counted_runs) : 1;

  let entries = db.prepare('SELECT id FROM phase_entry WHERE phase_id = ? AND deleted_at IS NULL').all(phase.id).map((r) => r.id);
  if (entryIds) entries = entries.filter((id) => entryIds.includes(id));

  const runsOf = db.prepare(`
    SELECT id, run_number, status, final_score, is_dns, rerun_count FROM run
     WHERE phase_entry_id = ? AND deleted_at IS NULL ORDER BY run_number`);
  const sheetsOf = db.prepare(`
    SELECT id, judge_slot, total_points FROM judge_score
     WHERE run_id = ? AND deleted_at IS NULL AND judge_slot <= ?`);
  // Every scored move of a sheet that wasn't removed (voided ones are left out).
  const movesOf = db.prepare(`
    SELECT sm.id, sm.move_id, sm.side, sm.sequence, sm.base_points, sm.bonus_points, sm.is_counted,
           m.name AS move_name, m.short_label AS move_label, m.sort_order AS move_sort
      FROM scored_move sm JOIN move m ON m.id = sm.move_id
     WHERE sm.judge_score_id = ? AND sm.deleted_at IS NULL AND sm.is_void = 0
     ORDER BY sm.sequence`);
  const bonusesOf = db.prepare(`
    SELECT smb.bonus_id, smb.points, b.name, b.short_label, b.sort_order
      FROM scored_move_bonus smb JOIN bonus b ON b.id = smb.bonus_id
     WHERE smb.scored_move_id = ? AND smb.deleted_at IS NULL
     ORDER BY b.sort_order, b.name`);

  const out = {};
  for (const peId of entries) {
    const runs = runsOf.all(peId);
    // Runs that count for the phase score: the best `counted` accepted runs (as in results-data.js).
    const countedRuns = runs.filter((r) => r.status === 'confirmed')
      .sort((a, b) => Number(b.final_score) - Number(a.final_score) || a.run_number - b.run_number)
      .slice(0, counted).map((r) => r.id);
    let best = null;

    const runList = runs.map((run) => {
      const state = run.status === 'confirmed' ? (run.is_dns ? 'dns' : 'scored') : 'provisional';
      const base = {
        number: run.run_number,
        state,
        counted: countedRuns.includes(run.id),
        rerun: (run.rerun_count || 0) > 0,
        score: null,
        moves: []
      };
      if (run.is_dns) return { ...base, score: 0 };

      const sheets = sheetsOf.all(run.id, judges);
      const groups = new Map();   // move|side → group
      for (const sheet of sheets) {
        const all = movesOf.all(sheet.id);
        all.forEach((sm, index) => {
          const points = sm.base_points + sm.bonus_points;
          const key = `${sm.move_id}|${sm.side || ''}`;
          let g = groups.get(key);
          if (!g) {
            g = {
              move_id: sm.move_id, name: sm.move_label || sm.move_name, full_name: sm.move_name, side: sm.side || null,
              sort: sm.move_sort, judges: new Set(), attempts: new Map(), positions: new Map(),
              points: 0, base: 0, bonuses: new Map()
            };
            groups.set(key, g);
          }
          g.attempts.set(sheet.judge_slot, (g.attempts.get(sheet.judge_slot) || 0) + 1);
          if (!g.positions.has(sheet.judge_slot)) g.positions.set(sheet.judge_slot, all.length > 1 ? index / (all.length - 1) : 0);
          const bonuses = bonusesOf.all(sm.id);

          // Highest scoring move: accepted runs only; every attempt a judge gave counts here.
          if (state === 'scored' && (!best || points > best.points)) {
            best = { run_id: run.id, run_number: run.run_number, move_id: sm.move_id, side: sm.side || null,
              name: sm.move_label || sm.move_name, full_name: sm.move_name, points, base_points: sm.base_points,
              bonuses: bonuses.map((b) => ({ name: b.short_label || b.name, points: b.points })) };
          }
          if (!sm.is_counted) return;
          g.judges.add(sheet.judge_slot);
          g.points += points;
          g.base += sm.base_points;
          for (const b of bonuses) {
            let x = g.bonuses.get(b.bonus_id);
            if (!x) g.bonuses.set(b.bonus_id, x = { name: b.short_label || b.name, sort: b.sort_order, judges: new Set(), points: 0 });
            x.judges.add(sheet.judge_slot);
            x.points += b.points;
          }
        });
      }

      // In the order performed: the mean of each judge's place for the move in their sheet.
      const avg = (m) => [...m.values()].reduce((s, v) => s + v, 0) / (m.size || 1);
      const moves = [...groups.values()]
        .filter((g) => g.judges.size)
        .sort((a, b) => avg(a.positions) - avg(b.positions) || a.sort - b.sort || a.name.localeCompare(b.name))
        .map((g) => ({
          move_id: g.move_id,
          name: g.name,
          full_name: g.full_name,
          side: g.side,
          judges: g.judges.size,
          attempts: Math.max(...g.attempts.values()),
          mean: round2(g.points / judges),
          base_mean: round2(g.base / judges),
          bonuses: [...g.bonuses.values()].sort((a, b) => a.sort - b.sort)
            .map((b) => ({ name: b.name, judges: b.judges.size, mean: round2(b.points / judges) }))
        }));
      const live = round2(sheets.reduce((s, x) => s + Number(x.total_points || 0), 0) / judges);
      return { ...base, score: state === 'scored' ? Number(run.final_score) : live, moves };
    });

    if (best) {
      // How many judges gave that move with at least those points in the same run.
      const givenBy = new Set();
      for (const sheet of sheetsOf.all(best.run_id, judges)) {
        if (movesOf.all(sheet.id).some((sm) => sm.move_id === best.move_id && (sm.side || null) === best.side
          && sm.base_points + sm.bonus_points >= best.points)) givenBy.add(sheet.judge_slot);
      }
      const run = runList.find((r) => r.number === best.run_number);
      const inRun = run && run.moves.find((m) => m.move_id === best.move_id && m.side === best.side);
      best = {
        name: best.name, full_name: best.full_name, side: best.side, points: best.points, base_points: best.base_points,
        bonuses: best.bonuses, run_number: best.run_number, judges: givenBy.size, mean_in_run: inRun ? inRun.mean : null
      };
    }
    out[peId] = { best_move: best, runs: runList };
  }
  return { judge_count: judges, entries: out };
}

module.exports = { scoreDetails };
