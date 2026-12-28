// REST API for rule sets, progression systems and the JSON library.
const express = require('express');
const { insertRow, updateRow, softDelete } = require('../repo');
const lib = require('../library');

const DISCIPLINES = ['surface', 'squirt'];
const START_ORDERS = ['seed', 'reverse_rank', 'random'];
const PHASE_TYPES = ['prelim', 'quarter', 'semi', 'final', 'custom'];

function rulesetsRouter({ db, emit }) {
  const router = express.Router();
  const live = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);
  const changed = () => emit('rulesets:changed', {});

  const slug = (name) => String(name || '').normalize('NFKD').replace(/[^\w\s-]/g, '')
    .trim().toUpperCase().replace(/[\s-]+/g, '_').replace(/[^A-Z0-9_]/g, '').slice(0, 40) || 'ITEM';
  const uniqueCode = (base, taken) => {
    let c = base;
    for (let n = 2; taken.has(c); n++) c = `${base.slice(0, 40)}_${n}`;
    taken.add(c);
    return c;
  };

  // ======================= Rule sets ====================================
  router.get('/rule-sets', (_req, res) => {
    const items = db.prepare(`
      SELECT rs.id, rs.code, rs.name, rs.discipline, rs.version, rs.is_official, rs.is_locked,
             src.name AS copied_from_name,
             (SELECT COUNT(*) FROM move m WHERE m.rule_set_id = rs.id AND m.deleted_at IS NULL) AS move_count,
             (SELECT COUNT(*) FROM bonus b WHERE b.rule_set_id = rs.id AND b.deleted_at IS NULL) AS bonus_count,
             (SELECT COUNT(*) FROM event e WHERE e.rule_set_id = rs.id AND e.deleted_at IS NULL) AS event_count
        FROM rule_set rs
        LEFT JOIN rule_set src ON src.id = rs.copied_from_id
       WHERE rs.deleted_at IS NULL
       ORDER BY rs.is_official DESC, rs.name`).all();
    res.json({ items });
  });

  function ruleSetDetail(id) {
    const rs = live('rule_set', id);
    if (!rs) return null;
    const data = lib.exportRuleSet(db, id);
    const usedBonus = db.prepare(`SELECT COUNT(*) n FROM move_bonus mb JOIN move m ON m.id = mb.move_id
                                   WHERE mb.bonus_id = ? AND mb.deleted_at IS NULL AND m.deleted_at IS NULL`);
    const bonusIdByCode = new Map(db.prepare('SELECT id, code FROM bonus WHERE rule_set_id = ? AND deleted_at IS NULL')
      .all(id).map((b) => [b.code, b.id]));
    return {
      ...rs,
      has_scored: lib.hasScoredRuns(db, id),
      event_count: db.prepare('SELECT COUNT(*) n FROM event WHERE rule_set_id = ? AND deleted_at IS NULL').get(id).n,
      copied_from_name: rs.copied_from_id ? (db.prepare('SELECT name FROM rule_set WHERE id = ?').get(rs.copied_from_id) || {}).name : null,
      bonuses: data.bonuses.map((b) => ({
        code: b.code, name: b.name, short_label: b.label, exclusive_group: b.exclusiveGroup || '',
        requires: b.requires || '', used_count: usedBonus.get(bonusIdByCode.get(b.code)).n
      })),
      moves: data.moves.map((m) => ({
        code: m.code, name: m.name, short_label: m.label, base_points: m.base, is_sided: m.sided,
        max_per_run: m.maxPerRun, is_active: m.active !== false, points: m.bonuses
      })),
      groups: data.groups.map((g) => ({ code: g.code, name: g.name, moves: g.moves }))
    };
  }

  router.get('/rule-sets/:id', (req, res) => {
    const d = ruleSetDetail(req.params.id);
    if (!d) return res.status(404).json({ error: 'error.notFound' });
    res.json(d);
  });

  function validateHeader(body, selfId, table) {
    const errors = {};
    const data = {
      name: String(body.name ?? '').trim(),
      code: String(body.code ?? '').trim().toUpperCase()
    };
    if (!data.name) errors.name = 'validation.required';
    else if (data.name.length > 200) errors.name = 'validation.tooLong';
    if (!data.code) errors.code = 'validation.required';
    else if (!lib.CODE_RE.test(data.code)) errors.code = 'validation.ruleCode';
    else if (db.prepare(`SELECT 1 FROM ${table} WHERE code = ? AND id <> ? AND deleted_at IS NULL`).get(data.code, selfId || '')) {
      errors.code = 'validation.codeInUseGlobal';
    }
    return { data, errors };
  }

  router.post('/rule-sets', (req, res) => {
    const body = req.body || {};
    const { data, errors } = validateHeader(body, null, 'rule_set');
    const discipline = DISCIPLINES.includes(body.discipline) ? body.discipline : 'surface';
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const row = db.transaction(() => insertRow(db, 'rule_set', {
      ...data, discipline, version: '1', is_official: 0, is_locked: 0
    }))();
    changed();
    res.status(201).json(ruleSetDetail(row.id));
  });

  router.put('/rule-sets/:id', (req, res) => {
    const rs = live('rule_set', req.params.id);
    if (!rs) return res.status(404).json({ error: 'error.notFound' });
    if (rs.is_locked) return res.status(403).json({ error: 'ruleSets.lockedError' });
    const body = req.body || {};
    const { data, errors } = validateHeader(body, rs.id, 'rule_set');
    data.discipline = DISCIPLINES.includes(body.discipline) ? body.discipline : rs.discipline;
    data.version = String(body.version ?? '').trim().slice(0, 20) || null;

    const current = ruleSetDetail(rs.id);
    const scored = current.has_scored;
    const err = (k, v) => { if (!errors[k]) errors[k] = v; };
    const int = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

    // ---- Bonuses: keys -> codes
    const bonusIn = Array.isArray(body.bonuses) ? body.bonuses : [];
    const bonusCodes = new Set(current.bonuses.map((b) => b.code));
    const bonusTaken = new Set(bonusIn.filter((b) => bonusCodes.has(b.key)).map((b) => b.key));
    const bonusKeyToCode = new Map();
    bonusIn.forEach((b) => {
      bonusKeyToCode.set(b.key, bonusCodes.has(b.key) ? b.key : uniqueCode(slug(b.name), bonusTaken));
    });
    const bonuses = bonusIn.map((b, i) => {
      const name = String(b.name ?? '').trim();
      const label = String(b.short_label ?? '').trim();
      if (!name) err(`bonuses.${i}.name`, 'validation.required');
      if (label.length > 20) err(`bonuses.${i}.short_label`, 'validation.tooLong');
      const requires = b.requires ? bonusKeyToCode.get(b.requires) : null;
      if (b.requires && (!requires || b.requires === b.key)) err(`bonuses.${i}.requires`, 'validation.invalid');
      return { code: bonusKeyToCode.get(b.key), name, short_label: label || name.slice(0, 20),
        exclusive_group: String(b.exclusive_group ?? '').trim().toLowerCase().slice(0, 50) || null, requires };
    });

    // ---- Moves
    const moveIn = Array.isArray(body.moves) ? body.moves : [];
    const moveCodes = new Set(current.moves.map((m) => m.code));
    const moveTaken = new Set(moveIn.filter((m) => moveCodes.has(m.key)).map((m) => m.key));
    const moveKeyToCode = new Map();
    moveIn.forEach((m) => moveKeyToCode.set(m.key, moveCodes.has(m.key) ? m.key : uniqueCode(slug(m.name), moveTaken)));
    const moves = moveIn.map((m, i) => {
      const name = String(m.name ?? '').trim();
      const label = String(m.short_label ?? '').trim();
      const base = int(m.base_points);
      const max = int(m.max_per_run) ?? 1;
      if (!name) err(`moves.${i}.name`, 'validation.required');
      if (label.length > 20) err(`moves.${i}.short_label`, 'validation.tooLong');
      if (!Number.isInteger(base) || base < 0) err(`moves.${i}.base_points`, 'validation.zeroOrMore');
      if (!Number.isInteger(max) || max < 1) err(`moves.${i}.max_per_run`, 'validation.positive');
      const points = {};
      for (const [key, v] of Object.entries(m.points || {})) {
        const p = int(v);
        if (p === null) continue;
        if (!Number.isInteger(p) || p < 0) { err(`moves.${i}.points`, 'validation.zeroOrMore'); continue; }
        const code = bonusKeyToCode.get(key);
        if (code) points[code] = p;
      }
      return { code: moveKeyToCode.get(m.key), name, short_label: label || name.slice(0, 20),
        base_points: base, is_sided: Boolean(m.is_sided), max_per_run: max, is_active: m.is_active !== false, points };
    });

    // ---- Groups
    const groupIn = Array.isArray(body.groups) ? body.groups : [];
    const groupCodes = new Set(current.groups.map((g) => g.code));
    const groupTaken = new Set(groupIn.filter((g) => groupCodes.has(g.key)).map((g) => g.key));
    const groups = groupIn.map((g, i) => {
      const name = String(g.name ?? '').trim();
      if (!name) err(`groups.${i}.name`, 'validation.required');
      return { code: groupCodes.has(g.key) ? g.key : uniqueCode(slug(name), groupTaken), name,
        moves: (g.moves || []).map((k) => moveKeyToCode.get(k)).filter(Boolean) };
    });

    // ---- Once runs are scored, points and bonus rules are frozen
    if (scored) {
      const oldMoves = new Map(current.moves.map((m) => [m.code, m]));
      const oldBonuses = new Map(current.bonuses.map((b) => [b.code, b]));
      const same = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
      moves.forEach((m, i) => {
        const o = oldMoves.get(m.code);
        if (!o) return;   // new moves are fine
        if (o.base_points !== m.base_points || o.is_sided !== m.is_sided || o.max_per_run !== m.max_per_run || !same(o.points, m.points)) {
          err(`moves.${i}.base_points`, 'ruleSets.frozen');
        }
      });
      bonuses.forEach((b, i) => {
        const o = oldBonuses.get(b.code);
        if (o && ((o.exclusive_group || null) !== b.exclusive_group || (o.requires || null) !== b.requires)) {
          err(`bonuses.${i}.exclusive_group`, 'ruleSets.frozen');
        }
      });
      const keptMoves = new Set(moves.map((m) => m.code));
      const keptBonuses = new Set(bonuses.map((b) => b.code));
      if (current.moves.some((m) => !keptMoves.has(m.code)) || current.bonuses.some((b) => !keptBonuses.has(b.code))) {
        err('moves', 'ruleSets.cantRemoveUsed');
      }
    }
    if (Object.keys(errors).length) return res.status(422).json({ errors });

    try {
      db.transaction(() => {
        updateRow(db, 'rule_set', rs.id, data, body.row_version);
        lib.setRuleSetContents(db, rs.id, { bonuses, moves, groups });
      })();
    } catch (e) {
      if (e.code === 'CONFLICT') return res.status(409).json({ error: 'error.conflictRuleSet' });
      throw e;
    }
    changed();
    res.json(ruleSetDetail(rs.id));
  });

  router.post('/rule-sets/:id/copy', (req, res) => {
    const src = live('rule_set', req.params.id);
    if (!src) return res.status(404).json({ error: 'error.notFound' });
    const body = req.body || {};
    const { data, errors } = validateHeader(body, null, 'rule_set');
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const file = lib.exportRuleSet(db, src.id);
    const result = db.transaction(() => {
      const r = lib.importRuleSet(db, {
        ...file, code: data.code, name: data.name, version: '1', official: false, locked: false
      }, { fresh: true });
      if (r.action !== 'imported') throw new Error((r.errors || []).join('; ') || 'copy failed');
      updateRow(db, 'rule_set', r.id, { copied_from_id: src.id });
      return r;
    })();
    changed();
    res.status(201).json(ruleSetDetail(result.id));
  });

  router.delete('/rule-sets/:id', (req, res) => {
    const rs = live('rule_set', req.params.id);
    if (!rs) return res.status(404).json({ error: 'error.notFound' });
    if (db.prepare('SELECT 1 FROM event WHERE rule_set_id = ? AND deleted_at IS NULL').get(rs.id)) {
      return res.status(409).json({ error: 'ruleSets.inUse' });
    }
    db.transaction(() => {
      const MOVES = 'SELECT id FROM move WHERE rule_set_id = ?';
      const GROUPS = 'SELECT id FROM move_group WHERE rule_set_id = ?';
      softDelete(db, 'move_bonus', `move_id IN (${MOVES})`, [rs.id]);
      softDelete(db, 'move_group_member', `move_group_id IN (${GROUPS})`, [rs.id]);
      softDelete(db, 'translation', `entity_type = 'move' AND entity_id IN (${MOVES})`, [rs.id]);
      softDelete(db, 'move_group', 'rule_set_id = ?', [rs.id]);
      softDelete(db, 'move', 'rule_set_id = ?', [rs.id]);
      softDelete(db, 'bonus', 'rule_set_id = ?', [rs.id]);
      for (const c of db.prepare('SELECT id FROM competition WHERE default_rule_set_id = ? AND deleted_at IS NULL').all(rs.id)) {
        updateRow(db, 'competition', c.id, { default_rule_set_id: null });
      }
      lib.softDeleteFreeingCode(db, 'rule_set', rs.id);
    })();
    changed();
    res.status(204).end();
  });

  const sendJson = (res, data) => {
    res.setHeader('Content-Disposition', `attachment; filename="${data.code.toLowerCase()}.json"`);
    res.type('application/json').send(`${JSON.stringify(data, null, 2)}\n`);
  };

  router.get('/rule-sets/:id/export', (req, res) => {
    const data = lib.exportRuleSet(db, req.params.id);
    if (!data) return res.status(404).json({ error: 'error.notFound' });
    sendJson(res, data);
  });

  // ======================= Progression systems ==========================
  router.get('/progressions', (_req, res) => {
    const items = db.prepare(`
      SELECT ps.id, ps.code, ps.name, ps.version, ps.is_official, ps.is_locked, ps.tie_at_cut,
             ps.group_name, ps.description, ps.min_athletes, ps.max_athletes,
             (SELECT COUNT(*) FROM progression_phase p WHERE p.progression_system_id = ps.id AND p.deleted_at IS NULL) AS phase_count,
             (SELECT COUNT(*) FROM event e WHERE e.progression_system_id = ps.id AND e.deleted_at IS NULL) AS event_count
        FROM progression_system ps WHERE ps.deleted_at IS NULL
       ORDER BY ps.group_name IS NULL, ps.group_name, COALESCE(ps.min_athletes, 0), ps.name`).all();
    const phaseStmt = db.prepare(`SELECT name, advance_count FROM progression_phase
                                   WHERE progression_system_id = ? AND deleted_at IS NULL ORDER BY sequence`);
    for (const p of items) p.phases = phaseStmt.all(p.id);
    res.json({ items });
  });

  function progressionDetail(id) {
    const p = live('progression_system', id);
    if (!p) return null;
    const phases = db.prepare(`SELECT * FROM progression_phase WHERE progression_system_id = ? AND deleted_at IS NULL
                                ORDER BY sequence`).all(id).map((ph) => ({ ...ph, ranking: lib.rankingKey(ph) }));
    return { ...p, phases };
  }

  router.get('/progressions/:id', (req, res) => {
    const d = progressionDetail(req.params.id);
    if (!d) return res.status(404).json({ error: 'error.notFound' });
    res.json(d);
  });

  function validatePhases(list, errors) {
    return (Array.isArray(list) ? list : []).map((p, i) => {
      const name = String(p.name ?? '').trim();
      if (!name) errors[`phases.${i}.name`] = 'validation.required';
      const advance = p.advance_count === '' || p.advance_count == null ? null : Number(p.advance_count);
      if (advance !== null && !(Number.isInteger(advance) && advance > 0)) errors[`phases.${i}.advance_count`] = 'validation.positive';
      return {
        id: p.id || null, name,
        phase_type: PHASE_TYPES.includes(p.phase_type) ? p.phase_type : 'custom',
        ranking: lib.RANKINGS[p.ranking] ? p.ranking : 'best',
        advance_count: advance,
        zero_score_advance: !(p.zero_score_advance === false || p.zero_score_advance === 0 || p.zero_score_advance === '0'),
        start_order_method: START_ORDERS.includes(p.start_order_method) ? p.start_order_method : 'seed'
      };
    });
  }

  router.post('/progressions', (req, res) => {
    const body = req.body || {};
    const { data, errors } = validateHeader(body, null, 'progression_system');
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const row = db.transaction(() => {
      const r = insertRow(db, 'progression_system', { ...data, version: '1', is_official: 0, is_locked: 0, tie_at_cut: 'tie_break' });
      lib.setProgressionPhases(db, r.id, [{ name: 'Final', phase_type: 'final', ranking: 'best' }]);
      return r;
    })();
    changed();
    res.status(201).json(progressionDetail(row.id));
  });

  router.put('/progressions/:id', (req, res) => {
    const p = live('progression_system', req.params.id);
    if (!p) return res.status(404).json({ error: 'error.notFound' });
    if (p.is_locked) return res.status(403).json({ error: 'ruleSets.lockedError' });
    const body = req.body || {};
    const { data, errors } = validateHeader(body, p.id, 'progression_system');
    data.tie_at_cut = body.tie_at_cut === 'advance_all' ? 'advance_all' : 'tie_break';
    data.group_name = String(body.group_name ?? '').trim().slice(0, 100) || null;
    data.description = String(body.description ?? '').trim().slice(0, 500) || null;
    const athletes = (k) => {
      const v = body[k] === '' || body[k] == null ? null : Number(body[k]);
      if (v !== null && !(Number.isInteger(v) && v >= 1)) errors[k] = 'validation.positive';
      return v;
    };
    data.min_athletes = athletes('min_athletes');
    data.max_athletes = athletes('max_athletes');
    if (data.min_athletes && data.max_athletes && data.max_athletes < data.min_athletes) errors.max_athletes = 'progressions.maxBelowMin';
    const phases = validatePhases(body.phases, errors);
    if (!phases.length) errors.phases = 'progressions.needPhase';
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    try {
      db.transaction(() => {
        updateRow(db, 'progression_system', p.id, data, body.row_version);
        lib.setProgressionPhases(db, p.id, phases);
      })();
    } catch (e) {
      if (e.code === 'CONFLICT') return res.status(409).json({ error: 'error.conflictRuleSet' });
      throw e;
    }
    changed();
    res.json(progressionDetail(p.id));
  });

  router.post('/progressions/:id/copy', (req, res) => {
    const src = live('progression_system', req.params.id);
    if (!src) return res.status(404).json({ error: 'error.notFound' });
    const { data, errors } = validateHeader(req.body || {}, null, 'progression_system');
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const file = lib.exportProgression(db, src.id);
    const r = db.transaction(() => {
      const out = lib.importProgression(db, { ...file, code: data.code, name: data.name, version: '1', official: false, locked: false }, { fresh: true });
      if (out.action !== 'imported') throw new Error((out.errors || []).join('; ') || 'copy failed');
      updateRow(db, 'progression_system', out.id, { copied_from_id: src.id });
      return out;
    })();
    changed();
    res.status(201).json(progressionDetail(r.id));
  });

  router.delete('/progressions/:id', (req, res) => {
    const p = live('progression_system', req.params.id);
    if (!p) return res.status(404).json({ error: 'error.notFound' });
    const used = db.prepare('SELECT 1 FROM event WHERE progression_system_id = ? AND deleted_at IS NULL').get(p.id);
    if (used) return res.status(409).json({ error: 'progressions.inUse' });
    db.transaction(() => {
      softDelete(db, 'progression_phase', 'progression_system_id = ?', [p.id]);
      lib.softDeleteFreeingCode(db, 'progression_system', p.id);
    })();
    changed();
    res.status(204).end();
  });

  router.get('/progressions/:id/export', (req, res) => {
    const data = lib.exportProgression(db, req.params.id);
    if (!data) return res.status(404).json({ error: 'error.notFound' });
    sendJson(res, data);
  });

  // ======================= Import =======================================
  router.post('/library/import', (req, res) => {
    const content = req.body && req.body.content;
    if (typeof content !== 'string' || !content.trim()) return res.status(422).json({ errors: { content: 'validation.required' } });
    const report = lib.importJson(db, content);
    if (report.action === 'imported' || report.action === 'updated') changed();
    res.json(report);
  });

  return router;
}

module.exports = { rulesetsRouter };

