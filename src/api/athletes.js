// REST API: athletes of a competition (entries), seeding, and athlete import.
const express = require('express');
const { insertRow, updateRow, softDelete } = require('../repo');
const { parseAthleteCsv } = require('../import/csv');
const { planImport, applyImport, planForClient, eventHasRuns } = require('../import/athletes');

const ENTRY_STATUSES = ['entered', 'withdrawn', 'dsq'];
const SEPARATORS = { auto: 'auto', semicolon: ';', comma: ',', tab: '\t' };
const MAX_ROWS = 5000;

function athletesRouter({ db, emit }) {
  const router = express.Router();
  const live = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);
  const changed = (competitionId) => emit('athletes:changed', { competitionId });
  const lower = (s) => String(s || '').trim().toLocaleLowerCase();

  // Seeding is fixed once the event's first start list exists.
  const seedLocked = (eventId) => Boolean(db.prepare(`
    SELECT 1 FROM phase_entry pe JOIN phase p ON p.id = pe.phase_id
     WHERE p.event_id = ? AND pe.deleted_at IS NULL LIMIT 1`).get(eventId));

  const eventsOf = (cid) => db.prepare(`
    SELECT e.id, e.code, e.name, ps.name AS progression_name, ps.min_athletes, ps.max_athletes,
           (SELECT COUNT(*) FROM entry en WHERE en.event_id = e.id AND en.deleted_at IS NULL AND en.status <> 'withdrawn') AS athlete_count
      FROM event e LEFT JOIN progression_system ps ON ps.id = e.progression_system_id
     WHERE e.competition_id = ? AND e.deleted_at IS NULL ORDER BY e.sort_order, e.code`).all(cid);

  // Renumbers an event's seeds 1..n; `place` puts one entry at a given seed first.
  function renumber(eventId, place) {
    const list = db.prepare(`SELECT id, seed FROM entry WHERE event_id = ? AND deleted_at IS NULL
                              ORDER BY seed IS NULL, seed, created_at`).all(eventId);
    let order = list;
    if (place) {
      order = list.filter((e) => e.id !== place.id);
      const at = Math.max(0, Math.min(order.length, (place.seed || order.length + 1) - 1));
      order.splice(at, 0, list.find((e) => e.id === place.id));
    }
    order.forEach((e, i) => { if (e.seed !== i + 1) updateRow(db, 'entry', e.id, { seed: i + 1 }); });
  }

  function clubId(name, country) {
    const n = String(name || '').trim();
    if (!n) return null;
    const c = db.prepare('SELECT id FROM club WHERE deleted_at IS NULL AND lower(name) = ?').get(lower(n));
    return c ? c.id : insertRow(db, 'club', { name: n, country_code: country || null }).id;
  }

  // ---- List ---------------------------------------------------------
  router.get('/competitions/:cid/athletes', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return res.status(404).json({ error: 'error.notFound' });
    const items = db.prepare(`
      SELECT en.id AS entry_id, en.event_id, en.bib, en.seed, en.start_group, en.status, en.row_version AS entry_version,
             a.id AS athlete_id, a.first_name, a.last_name, a.country_code, a.international_id, a.national_id,
             cl.name AS club_name, e.code AS event_code, e.name AS event_name
        FROM entry en
        JOIN event e ON e.id = en.event_id AND e.deleted_at IS NULL
        JOIN athlete a ON a.id = en.athlete_id
        LEFT JOIN club cl ON cl.id = a.club_id
       WHERE e.competition_id = ? AND en.deleted_at IS NULL
       ORDER BY e.sort_order, e.code, en.seed IS NULL, en.seed, a.last_name`).all(cid);
    const events = eventsOf(cid).map((e) => ({ ...e, seed_locked: seedLocked(e.id) }));
    res.json({ items, events });
  });

  // ---- One athlete in a competition -----------------------------------
  function athleteDetail(cid, aid) {
    const a = db.prepare(`SELECT a.*, cl.name AS club_name FROM athlete a LEFT JOIN club cl ON cl.id = a.club_id
                           WHERE a.id = ? AND a.deleted_at IS NULL`).get(aid);
    if (!a) return null;
    a.entries = db.prepare(`
      SELECT en.*, e.code AS event_code, e.name AS event_name FROM entry en JOIN event e ON e.id = en.event_id
       WHERE en.athlete_id = ? AND e.competition_id = ? AND en.deleted_at IS NULL AND e.deleted_at IS NULL
       ORDER BY e.sort_order, e.code`).all(aid, cid)
      .map((en) => ({ ...en, has_runs: eventHasRuns(db, en.event_id), seed_locked: seedLocked(en.event_id) }));
    return a;
  }

  router.get('/competitions/:cid/athlete-lookups', (req, res) => {
    res.json({
      events: eventsOf(req.params.cid),
      clubs: db.prepare('SELECT name FROM club WHERE deleted_at IS NULL ORDER BY name').all().map((c) => c.name)
    });
  });

  router.get('/competitions/:cid/athletes/:aid', (req, res) => {
    const a = athleteDetail(req.params.cid, req.params.aid);
    if (!a) return res.status(404).json({ error: 'error.notFound' });
    res.json(a);
  });

  function validateAthlete(body, selfId) {
    const errors = {};
    const s = (k, max) => {
      const v = String(body[k] ?? '').trim();
      if (v.length > max) errors[k] = 'validation.tooLong';
      return v;
    };
    const data = {
      first_name: s('first_name', 50), last_name: s('last_name', 50),
      country_code: s('country_code', 3).toUpperCase() || null,
      international_id: s('international_id', 50) || null,
      national_id: s('national_id', 50) || null
    };
    const club = s('club_name', 200);
    if (!data.first_name) errors.first_name = 'validation.required';
    if (!data.last_name) errors.last_name = 'validation.required';
    if (data.country_code && !/^[A-Z]{3}$/.test(data.country_code)) errors.country_code = 'validation.countryCode';
    for (const k of ['international_id', 'national_id']) {
      if (data[k] && db.prepare(`SELECT 1 FROM athlete WHERE ${k} = ? AND id <> ? AND deleted_at IS NULL`).get(data[k], selfId || '')) {
        errors[k] = 'athletes.idInUse';
      }
    }
    return { data, club, errors };
  }

  // entries: [{ id?, event_id, bib, seed, start_group, status }]
  function validateEntries(cid, aid, list, current, errors) {
    const events = new Map(eventsOf(cid).map((e) => [e.id, e]));
    const seenEvents = new Set();
    const out = (Array.isArray(list) ? list : []).map((en, i) => {
      const err = (f, k) => { errors[`entries.${i}.${f}`] = k; };
      const old = en.id ? current.find((c) => c.id === en.id) : null;
      if (en.id && !old) err('event_id', 'error.notFound');
      const eventId = String(en.event_id || '');
      if (!events.has(eventId)) err('event_id', 'validation.required');
      else if (seenEvents.has(eventId)) err('event_id', 'athletes.twiceInEvent');
      seenEvents.add(eventId);
      const bib = String(en.bib ?? '').trim();
      if (!bib) err('bib', 'validation.required');
      else if (bib.length > 10) err('bib', 'validation.tooLong');
      else {
        const holder = db.prepare(`
          SELECT a.first_name, a.last_name FROM entry x JOIN event e ON e.id = x.event_id JOIN athlete a ON a.id = x.athlete_id
           WHERE e.competition_id = ? AND e.deleted_at IS NULL AND x.deleted_at IS NULL AND x.bib = ? AND x.athlete_id <> ?`)
          .get(cid, bib, aid || '');
        if (holder) err('bib', 'athletes.bibInUse');
      }
      const num = (v) => (v === '' || v == null ? null : Number(v));
      const seed = num(en.seed);
      if (seed !== null && !(Number.isInteger(seed) && seed >= 1)) err('seed', 'validation.positive');
      const group = num(en.start_group);
      if (group !== null && !(Number.isInteger(group) && group >= 1 && group <= 99)) err('start_group', 'validation.positive');
      const status = ENTRY_STATUSES.includes(en.status) ? en.status : 'entered';
      if (old && old.event_id !== eventId && old.has_runs) err('event_id', 'athletes.hasRuns');
      if (old && seed !== old.seed && old.seed_locked && old.event_id === eventId) err('seed', 'athletes.seedLocked');
      return { old, fields: { event_id: eventId, bib, seed, start_group: group, status } };
    });
    // Entries left out are removed – not possible once the event has scored runs.
    const keptIds = new Set(out.filter((o) => o.old && o.old.event_id === o.fields.event_id).map((o) => o.old.id));
    const removed = current.filter((c) => !keptIds.has(c.id));
    if (removed.some((c) => c.has_runs)) errors.entries = 'athletes.hasRuns';
    return { entries: out, removed };
  }

  function saveEntries(aid, { entries, removed }) {
    const touched = new Set();
    for (const c of removed) { softDelete(db, 'entry', 'id = ?', [c.id]); touched.add(c.event_id); }
    for (const { old, fields } of entries) {
      const keep = old && old.event_id === fields.event_id;
      let row;
      if (keep) {
        const diff = Object.fromEntries(Object.entries(fields).filter(([k, v]) => old[k] !== v));
        row = Object.keys(diff).length ? updateRow(db, 'entry', old.id, diff) : old;
      } else {
        const prev = db.prepare('SELECT * FROM entry WHERE event_id = ? AND athlete_id = ?').get(fields.event_id, aid);
        if (prev) {
          db.prepare('UPDATE entry SET deleted_at = NULL WHERE id = ?').run(prev.id);
          row = updateRow(db, 'entry', prev.id, fields);
        } else row = insertRow(db, 'entry', { ...fields, athlete_id: aid });
      }
      touched.add(fields.event_id);
      if (!seedLocked(fields.event_id)) renumber(fields.event_id, { id: row.id, seed: fields.seed });
    }
    for (const ev of touched) if (!seedLocked(ev)) renumber(ev);
  }

  router.post('/competitions/:cid/athletes', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return res.status(404).json({ error: 'error.notFound' });
    const body = req.body || {};
    const { data, club, errors } = validateAthlete(body, null);
    const ent = validateEntries(cid, null, body.entries, [], errors);
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const a = db.transaction(() => {
      const row = insertRow(db, 'athlete', { ...data, club_id: clubId(club, data.country_code) });
      saveEntries(row.id, ent);
      return row;
    })();
    changed(cid);
    res.status(201).json(athleteDetail(cid, a.id));
  });

  router.put('/competitions/:cid/athletes/:aid', (req, res) => {
    const { cid, aid } = req.params;
    const current = athleteDetail(cid, aid);
    if (!current) return res.status(404).json({ error: 'error.notFound' });
    const body = req.body || {};
    const { data, club, errors } = validateAthlete(body, aid);
    const ent = validateEntries(cid, aid, body.entries, current.entries, errors);
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    if (body.row_version != null && Number(body.row_version) !== current.row_version) {
      return res.status(409).json({ error: 'error.conflictAthlete' });
    }
    try {
      db.transaction(() => {
        const fields = { ...data, club_id: clubId(club, data.country_code) };
        const diff = Object.fromEntries(Object.entries(fields).filter(([k, v]) => current[k] !== v));
        if (Object.keys(diff).length) updateRow(db, 'athlete', aid, diff, body.row_version);
        saveEntries(aid, ent);
      })();
    } catch (e) {
      if (e.code === 'CONFLICT') return res.status(409).json({ error: 'error.conflictAthlete' });
      throw e;
    }
    changed(cid);
    res.json(athleteDetail(cid, aid));
  });

  // Removes the athlete from this competition (the athlete record stays for others).
  router.delete('/competitions/:cid/athletes/:aid', (req, res) => {
    const { cid, aid } = req.params;
    const current = athleteDetail(cid, aid);
    if (!current) return res.status(404).json({ error: 'error.notFound' });
    if (current.entries.some((e) => e.has_runs)) return res.status(409).json({ error: 'athletes.hasRuns' });
    db.transaction(() => {
      for (const e of current.entries) {
        softDelete(db, 'entry', 'id = ?', [e.id]);
        if (!seedLocked(e.event_id)) renumber(e.event_id);
      }
    })();
    changed(cid);
    res.status(204).end();
  });

  // ---- Seeding: move one place up or down ------------------------------
  router.post('/entries/:id/move', (req, res) => {
    const en = live('entry', req.params.id);
    if (!en) return res.status(404).json({ error: 'error.notFound' });
    if (seedLocked(en.event_id)) return res.status(409).json({ error: 'athletes.seedLocked' });
    const ev = live('event', en.event_id);
    db.transaction(() => {
      renumber(en.event_id);
      const list = db.prepare('SELECT id, seed FROM entry WHERE event_id = ? AND deleted_at IS NULL ORDER BY seed').all(en.event_id);
      const i = list.findIndex((x) => x.id === en.id);
      const j = req.body && req.body.direction === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return;
      updateRow(db, 'entry', list[i].id, { seed: j + 1 });
      updateRow(db, 'entry', list[j].id, { seed: i + 1 });
    })();
    changed(ev.competition_id);
    res.json({ ok: true });
  });

  // ---- Import ------------------------------------------------------------
  router.get('/competitions/:cid/imports', (req, res) => {
    res.json({
      items: db.prepare(`SELECT * FROM athlete_import WHERE competition_id = ? ORDER BY created_at DESC LIMIT 20`).all(req.params.cid)
    });
  });

  function csvPlan(cid, body) {
    const content = typeof body.content === 'string' ? body.content : '';
    if (!content.trim()) return { error: { status: 422, body: { errors: { content: 'import.noFile' } } } };
    const { separator, rows } = parseAthleteCsv(content, {
      separator: SEPARATORS[body.separator] || 'auto', header: body.header !== false
    });
    if (!rows.length) return { error: { status: 422, body: { errors: { content: 'import.noRows' } } } };
    if (rows.length > MAX_ROWS) return { error: { status: 422, body: { errors: { content: 'import.tooManyRows' } } } };
    const plan = planImport(db, cid, rows, { mode: body.mode === 'replace' ? 'replace' : 'keep' });
    plan.separator = Object.keys(SEPARATORS).find((k) => SEPARATORS[k] === separator);
    return { plan };
  }

  router.post('/competitions/:cid/import/csv/check', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return res.status(404).json({ error: 'error.notFound' });
    const { plan, error } = csvPlan(cid, req.body || {});
    if (error) return res.status(error.status).json(error.body);
    res.json(planForClient(plan));
  });

  // The file is checked again here, so the import matches the database as it is now.
  router.post('/competitions/:cid/import/csv', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return res.status(404).json({ error: 'error.notFound' });
    const body = req.body || {};
    let summary;
    try {
      summary = db.transaction(() => {
        const { plan, error } = csvPlan(cid, body);
        if (error) throw Object.assign(new Error('invalid'), { http: error });
        if (plan.counts.errors && !body.skipErrors) {
          throw Object.assign(new Error('errors'), { http: { status: 409, body: { error: 'import.hasErrors' } } });
        }
        if (!plan.counts.importable) {
          throw Object.assign(new Error('empty'), { http: { status: 409, body: { error: 'import.nothingToImport' } } });
        }
        return applyImport(db, cid, plan, { method: 'csv', source: String(body.source || '').slice(0, 500) });
      })();
    } catch (e) {
      if (e.http) return res.status(e.http.status).json(e.http.body);
      throw e;
    }
    changed(cid);
    emit('events:changed', { competitionId: cid });
    res.json(summary);
  });

  return router;
}

module.exports = { athletesRouter };
