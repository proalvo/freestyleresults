// REST API for competitions + the app-wide "active competition".
const express = require('express');
const { insertRow, updateRow, softDelete, getRow } = require('../repo');
const { slugFromName, slugProblem, cut } = require('../slug');

const STATUSES = ['draft', 'active', 'finished', 'archived'];
const TYPES = ['national', 'international', 'mixed'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// A slug from the name that no other competition of this server uses (…-2, …-3).
function uniqueSlug(db, name, selfId) {
  const base = slugFromName(name);
  const used = (s) => db.prepare('SELECT 1 FROM competition WHERE slug = ? AND id <> ? AND deleted_at IS NULL').get(s, selfId || '');
  if (!used(base)) return base;
  for (let i = 2; ; i++) {
    const s = `${cut(base, 80 - String(i).length - 1)}-${i}`;
    if (!used(s)) return s;
  }
}

// Validates and normalises a request body. Error values are i18n keys.
function validate(db, body, selfId = null) {
  const errors = {};
  const str = (v) => (v == null ? '' : String(v).trim());
  const opt = (v) => str(v) || null;

  const data = {
    name: str(body.name),
    short_name: opt(body.short_name),
    venue: opt(body.venue),
    city: opt(body.city),
    country_code: opt(body.country_code)?.toUpperCase() ?? null,
    start_date: opt(body.start_date),
    end_date: opt(body.end_date),
    time_zone: opt(body.time_zone),
    default_rule_set_id: opt(body.default_rule_set_id),
    default_language: str(body.default_language) || 'en',
    status: str(body.status) || 'draft',
    is_public: body.is_public === true || body.is_public === 1 || body.is_public === '1' ? 1 : 0,
    competition_type: str(body.competition_type) || 'national',
    slug: str(body.slug).toLowerCase() || null
  };

  if (!data.name) errors.name = 'validation.required';
  else if (data.name.length > 200) errors.name = 'validation.tooLong';
  if (data.short_name && data.short_name.length > 50) errors.short_name = 'validation.tooLong';
  if (data.venue && data.venue.length > 200) errors.venue = 'validation.tooLong';
  if (data.city && data.city.length > 200) errors.city = 'validation.tooLong';
  if (data.country_code && !/^[A-Z]{3}$/.test(data.country_code)) errors.country_code = 'validation.countryCode';
  if (data.start_date && !DATE_RE.test(data.start_date)) errors.start_date = 'validation.date';
  if (data.end_date && !DATE_RE.test(data.end_date)) errors.end_date = 'validation.date';
  if (!errors.start_date && !errors.end_date && data.start_date && data.end_date && data.end_date < data.start_date) {
    errors.end_date = 'validation.endBeforeStart';
  }
  if (data.time_zone && data.time_zone.length > 50) errors.time_zone = 'validation.tooLong';
  if (!STATUSES.includes(data.status)) errors.status = 'validation.invalid';
  if (!TYPES.includes(data.competition_type)) errors.competition_type = 'validation.invalid';
  // Address on the public website: made from the name when empty; unique on this server.
  if (!data.slug) {
    if (data.name) data.slug = uniqueSlug(db, data.name, selfId);
  } else if (slugProblem(data.slug)) {
    errors.slug = slugProblem(data.slug) === 'reserved' ? 'validation.slugReserved' : 'validation.slug';
  } else if (db.prepare('SELECT 1 FROM competition WHERE slug = ? AND id <> ? AND deleted_at IS NULL').get(data.slug, selfId || '')) {
    errors.slug = 'validation.slugInUse';
  }
  if (!db.prepare('SELECT 1 FROM language WHERE code = ? AND deleted_at IS NULL').get(data.default_language)) {
    errors.default_language = 'validation.invalid';
  }
  if (data.default_rule_set_id &&
      !db.prepare('SELECT 1 FROM rule_set WHERE id = ? AND deleted_at IS NULL').get(data.default_rule_set_id)) {
    errors.default_rule_set_id = 'validation.invalid';
  }
  return { data, errors };
}

// Children first, so every subquery still sees its parents.
// Each entry: [table, WHERE clause with one ? = competition id]
const EVENTS = 'SELECT id FROM event WHERE competition_id = ?';
const PHASES = `SELECT id FROM phase WHERE event_id IN (${EVENTS})`;
const PHASE_ENTRIES = `SELECT id FROM phase_entry WHERE phase_id IN (${PHASES})`;
const RUNS = `SELECT id FROM run WHERE phase_entry_id IN (${PHASE_ENTRIES})`;
const JUDGE_SCORES = `SELECT id FROM judge_score WHERE run_id IN (${RUNS})`;
const SCORED_MOVES = `SELECT id FROM scored_move WHERE judge_score_id IN (${JUDGE_SCORES})`;
const TEAM_RANKINGS = 'SELECT id FROM team_ranking WHERE competition_id = ?';
const TEAM_RESULTS = `SELECT id FROM team_result WHERE team_ranking_id IN (${TEAM_RANKINGS})`;
const CASCADE = [
  ['scored_move_bonus', `scored_move_id IN (${SCORED_MOVES})`],
  ['scored_move', `id IN (${SCORED_MOVES})`],
  ['judge_score', `id IN (${JUDGE_SCORES})`],
  ['run', `id IN (${RUNS})`],
  ['team_result_line', `team_result_id IN (${TEAM_RESULTS})`],
  ['team_result', `id IN (${TEAM_RESULTS})`],
  ['ranking_points', `team_ranking_id IN (${TEAM_RANKINGS})`],
  ['team_ranking_event', `team_ranking_id IN (${TEAM_RANKINGS})`],
  ['team_ranking', `id IN (${TEAM_RANKINGS})`],
  ['phase_entry', `id IN (${PHASE_ENTRIES})`],
  ['phase_judge', `phase_id IN (${PHASES})`],
  ['heat', `phase_id IN (${PHASES})`],
  ['phase', `id IN (${PHASES})`],
  ['entry', `event_id IN (${EVENTS})`],
  ['event', `id IN (${EVENTS})`],
  ['competition', 'id = ?']
];

// sync: the website client (src/sync.js) – checks the address on the website before saving.
function competitionsRouter({ db, settings, emit, sync = null }) {
  const router = express.Router();

  const LIST_SQL = `
    SELECT c.*,
           (SELECT COUNT(*) FROM event e WHERE e.competition_id = c.id AND e.deleted_at IS NULL) AS event_count,
           (SELECT COUNT(*) FROM entry en JOIN event e ON e.id = en.event_id
             WHERE e.competition_id = c.id AND e.deleted_at IS NULL AND en.deleted_at IS NULL) AS entry_count,
           wc.slug AS public_slug, wc.url AS public_url
      FROM competition c
      LEFT JOIN website_competition wc ON wc.competition_id = c.id
     WHERE c.deleted_at IS NULL`;

  const getLive = (id) => db.prepare(`${LIST_SQL} AND c.id = ?`).get(id);

  function activeCompetition() {
    const id = settings.get('activeCompetitionId');
    if (!id) return null;
    const c = db.prepare('SELECT id, name, short_name FROM competition WHERE id = ? AND deleted_at IS NULL').get(id);
    return c || null;
  }

  function setActive(id) {
    settings.set('activeCompetitionId', id || null);
    emit('competition:active', { competition: activeCompetition() });
  }

  // ---- App state ---------------------------------------------------
  router.get('/app-state', (_req, res) => {
    const lang = db.prepare('SELECT code FROM language WHERE is_default = 1 AND deleted_at IS NULL').get();
    res.json({ language: lang ? lang.code : 'en', activeCompetition: activeCompetition() });
  });

  router.put('/app-state/active-competition', (req, res) => {
    const id = req.body && req.body.id;
    if (id && !getLive(id)) return res.status(404).json({ error: 'error.notFound' });
    setActive(id);
    res.json({ activeCompetition: activeCompetition() });
  });

  // When the competition is published and this server is connected, the website must
  // accept the address (no other competition uses it). Returns errors to show, or null.
  // When the website can't be reached the address is checked when the data is sent.
  async function websiteSlugErrors(data, id, auto = false) {
    if (!data.is_public || !data.slug || !sync) return null;
    let r;
    try {
      r = await sync.checkSlug({ slug: data.slug, competitionId: id, name: data.name, startDate: data.start_date });
    } catch {
      return null;
    }
    if (!r) return null;
    if (!r.valid) return { errors: { slug: r.reserved ? 'validation.slugReserved' : 'validation.slug' }, slug_suggestion: r.suggestion };
    if (!r.available) {
      // An address made from the name: take the free one the website suggests.
      const localFree = r.suggestion && !db.prepare('SELECT 1 FROM competition WHERE slug = ? AND id <> ? AND deleted_at IS NULL').get(r.suggestion, id || '');
      if (auto && localFree) { data.slug = r.suggestion; return null; }
      return { errors: { slug: 'validation.slugTaken' }, slug_suggestion: r.suggestion };
    }
    return null;
  }

  router.get('/lookups', (_req, res) => {
    const site = db.prepare("SELECT value FROM sync_setting WHERE key = 'site_url'").get();
    const token = db.prepare("SELECT value FROM sync_setting WHERE key = 'server_token'").get();
    res.json({
      website: token && site ? { connected: true, url: site.value } : { connected: false, url: null },
      languages: db.prepare('SELECT code, name, is_default FROM language WHERE deleted_at IS NULL ORDER BY name').all(),
      ruleSets: db.prepare('SELECT id, code, name, discipline FROM rule_set WHERE deleted_at IS NULL ORDER BY name').all()
    });
  });

  // ---- Competitions ------------------------------------------------
  router.get('/competitions', (_req, res) => {
    const items = db.prepare(`${LIST_SQL} ORDER BY COALESCE(c.start_date, '') DESC, c.name`).all();
    res.json({ items, activeId: activeCompetition()?.id ?? null });
  });

  router.get('/competitions/:id', (req, res) => {
    const c = getLive(req.params.id);
    if (!c) return res.status(404).json({ error: 'error.notFound' });
    res.json(c);
  });

  router.post('/competitions', async (req, res) => {
    const { data, errors } = validate(db, req.body || {});
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const web = await websiteSlugErrors(data, null, !String((req.body && req.body.slug) || '').trim());
    if (web) return res.status(422).json(web);
    const row = db.transaction(() => insertRow(db, 'competition', data))();
    setActive(row.id);   // a new competition becomes the one you work on
    emit('competitions:changed', { id: row.id });
    res.status(201).json(getLive(row.id));
  });

  router.put('/competitions/:id', async (req, res) => {
    const { data, errors } = validate(db, req.body || {}, req.params.id);
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    const web = await websiteSlugErrors(data, req.params.id, !String((req.body && req.body.slug) || '').trim());
    if (web) return res.status(422).json(web);
    try {
      const row = db.transaction(() => updateRow(db, 'competition', req.params.id, data, req.body.row_version))();
      if (!row) return res.status(404).json({ error: 'error.notFound' });
      emit('competitions:changed', { id: row.id });
      if (settings.get('activeCompetitionId') === row.id) {
        emit('competition:active', { competition: activeCompetition() });
      }
      res.json(getLive(row.id));
    } catch (err) {
      if (err.code === 'CONFLICT') return res.status(409).json({ error: 'error.conflict' });
      throw err;
    }
  });

  router.delete('/competitions/:id', (req, res) => {
    const id = req.params.id;
    if (!getLive(id)) return res.status(404).json({ error: 'error.notFound' });
    db.transaction(() => {
      for (const [table, where] of CASCADE) {
        const count = (where.match(/\?/g) || []).length;
        softDelete(db, table, where, Array(count).fill(id));
      }
    })();
    if (settings.get('activeCompetitionId') === id) setActive(null);
    emit('competitions:changed', { id, deleted: true });
    res.status(204).end();
  });

  return router;
}

module.exports = { competitionsRouter, validate, uniqueSlug, TYPES };
