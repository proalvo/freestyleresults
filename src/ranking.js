// Phase ranking and "Q" (who advances) from the accepted run scores.
//
// Total: "Best score" = the best run; "Best 2 scores added" = the sum of the best N runs.
// Ties are broken (ICF Appendix 8, A.6 / B.3 / C.3) by:
//   1. the highest scoring run, 2. the 2nd highest, 3. the 3rd highest,
//   4. the highest scoring move including bonuses performed on one of the runs
//      of the phase (scored by at least one judge).
// Athletes still tied share the rank.
//
// Q by the rules: the best `advance_count` athletes; athletes tied with the last
// qualifying place all advance (A.6.5). When zero_score_advance = 0, athletes with
// 0 points can't advance (A.7 / B.5). The admin can set Q by hand (q_override);
// is_qualified is the hand-set value when there is one, otherwise the rules.
const { updateRow } = require('./repo');

const round2 = (n) => Math.round(n * 100) / 100;

// Compares two athletes; negative = a ranks higher, 0 = still tied.
function compare(a, b) {
  if (b.total !== a.total) return b.total - a.total;
  for (let i = 0; i < 3; i++) {
    const x = a.scores[i] ?? -1;
    const y = b.scores[i] ?? -1;
    if (x !== y) return y - x;
  }
  return b.bestMove - a.bestMove;
}

// The phase's ranking without writing anything. Rows are in ranking order;
// athletes without an accepted run come last, in start order.
function computeRanking(db, phaseId) {
  const phase = db.prepare('SELECT * FROM phase WHERE id = ? AND deleted_at IS NULL').get(phaseId);
  if (!phase) return null;
  const entries = db.prepare(`
    SELECT pe.* FROM phase_entry pe WHERE pe.phase_id = ? AND pe.deleted_at IS NULL ORDER BY pe.start_order`).all(phaseId);
  const runScores = db.prepare(`
    SELECT final_score FROM run
     WHERE phase_entry_id = ? AND deleted_at IS NULL AND status = 'confirmed' AND final_score IS NOT NULL
     ORDER BY final_score DESC`);
  const bestMove = db.prepare(`
    SELECT MAX(sm.base_points + sm.bonus_points) AS best
      FROM scored_move sm
      JOIN judge_score js ON js.id = sm.judge_score_id AND js.deleted_at IS NULL
      JOIN run r ON r.id = js.run_id AND r.deleted_at IS NULL AND r.status = 'confirmed' AND r.is_dns = 0
     WHERE r.phase_entry_id = ? AND sm.deleted_at IS NULL AND sm.is_void = 0`);

  const counted = phase.ranking_method === 'sum_best_n' ? Math.max(1, phase.counted_runs) : 1;
  const rows = entries.map((pe) => {
    const scores = runScores.all(pe.id).map((r) => Number(r.final_score));
    return {
      pe,
      scores,
      total: round2(scores.slice(0, counted).reduce((s, v) => s + v, 0)),
      bestMove: bestMove.get(pe.id).best || 0,
      ranked: pe.status === 'ok' && scores.length > 0,
      rank: null,
      auto: false
    };
  });

  const ranked = rows.filter((r) => r.ranked).sort(compare);
  ranked.forEach((r, i) => {
    r.rank = i > 0 && compare(ranked[i - 1], r) === 0 ? ranked[i - 1].rank : i + 1;
  });

  const advance = phase.advance_count;
  const cutRank = advance && ranked.length ? ranked[Math.min(advance, ranked.length) - 1].rank : 0;
  const zeroOk = phase.zero_score_advance === 1;
  for (const r of ranked) {
    r.canQualify = zeroOk || r.total > 0;
    r.auto = Boolean(advance) && r.rank <= cutRank && r.canQualify;
    r.tiedAtCut = Boolean(advance) && r.rank === cutRank && ranked.filter((x) => x.rank === cutRank).length > 1;
  }
  const unranked = rows.filter((r) => !r.ranked);
  for (const r of unranked) { r.canQualify = false; r.tiedAtCut = false; }
  for (const r of rows) {
    r.q = r.pe.q_override === null || r.pe.q_override === undefined ? r.auto : r.pe.q_override === 1 && r.canQualify;
  }
  return { phase, rows: [...ranked, ...unranked], cutRank };
}

// Writes rank, total, tie-break score and Q of every athlete in the phase.
function rankPhase(db, phaseId) {
  const result = computeRanking(db, phaseId);
  if (!result) return [];
  for (const r of result.rows) {
    const changes = {
      total_score: r.scores.length ? r.total : null,
      tie_break_score: r.scores.length ? r.bestMove : null,
      rank: r.ranked ? r.rank : null,
      is_qualified: r.q ? 1 : 0
    };
    const diff = Object.fromEntries(Object.entries(changes)
      .filter(([k, v]) => (r.pe[k] == null ? null : Number(r.pe[k])) !== v));
    if (Object.keys(diff).length) updateRow(db, 'phase_entry', r.pe.id, diff);
  }
  return result.rows;
}

module.exports = { computeRanking, rankPhase, round2 };


