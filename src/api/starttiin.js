// REST API for the starttiin.fi integration (Import athletes › starttiin.fi).
//
//   GET  /api/competitions/:cid/import/starttiin          remembered settings of the competition
//   POST /api/competitions/:cid/import/starttiin/check    { race_id, api_key?, group_size, mode }
//        fetches the start lists from starttiin.fi and checks them (nothing is saved);
//        answers with the check (same as the CSV check) plus `starttiin` (race, start lists)
//        and `data` (the start lists as fetched), which the import sends back
//   POST /api/competitions/:cid/import/starttiin          { race_id, data, group_size, mode, skipErrors }
//        checks the start lists again against the database as it is now, and imports
//
// Every start list name must be an event code of the competition. When an event is
// missing, the check shows it and the import is refused (`starttiin.missingEvents`),
// even with "skip the rows with errors".
//
// The raceId and the API key are remembered per competition after a successful fetch
// (sync_setting `starttiin:<competition id>`, local only; the key is encrypted when the
// operating system offers it), so the next fetch needs no typing. An empty API key in
// the check uses the remembered one.
const express = require('express');
const { planImport, applyImport, planForClient } = require('../import/athletes');
const { fetchStarts, rowsFromStartLists, StarttiinError, DEFAULT_GROUP_SIZE, BASE_URL } = require('../import/starttiin');
const { nowIso } = require('../repo');

// sync: the website client (src/sync.js) – its seal/unseal encrypt the remembered key.
// fetchImpl, baseUrl: for tests.
function starttiinRouter({ db, emit, sync = null, fetchImpl = globalThis.fetch, baseUrl = BASE_URL }) {
  const router = express.Router();
  const live = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);
  const fail = (res, status, key) => res.status(status).json({ error: key });

  // ---- Remembered settings ------------------------------------------------
  const settingKey = (cid) => `starttiin:${cid}`;
  const seal = (text) => (sync ? sync.seal(text) : `plain:${text}`);
  const unseal = (value) => {
    if (!value) return null;
    if (sync) return sync.unseal(value);
    return value.startsWith('plain:') ? value.slice(6) : null;
  };
  function remembered(cid) {
    const row = db.prepare('SELECT value FROM sync_setting WHERE key = ?').get(settingKey(cid));
    try { return row ? JSON.parse(row.value) : {}; } catch { return {}; }
  }
  function remember(cid, data) {
    db.prepare(`INSERT INTO sync_setting (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(settingKey(cid), JSON.stringify(data), nowIso());
  }
  const hint = (key) => (key && key.length > 8 ? `…${key.slice(-4)}` : key ? '…' : '');

  const groupSizeOf = (v) => {
    const n = v === '' || v == null ? DEFAULT_GROUP_SIZE : Number(v);
    return Number.isInteger(n) && n >= 2 && n <= 20 ? n : null;
  };

  function plan(cid, startLists, body) {
    const groupSize = groupSizeOf(body.group_size);
    const { rows, lists } = rowsFromStartLists(startLists, { groupSize });
    if (!rows.length) throw new StarttiinError('starttiin.err.noStartLists', 409);
    const p = planImport(db, cid, rows, { mode: body.mode === 'replace' ? 'replace' : 'keep' });
    const missing = p.events.filter((e) => e.unknown).map((e) => e.code);
    return { plan: p, lists, missing, groupSize };
  }

  router.get('/competitions/:cid/import/starttiin', (req, res) => {
    if (!live('competition', req.params.cid)) return fail(res, 404, 'error.notFound');
    const r = remembered(req.params.cid);
    const key = unseal(r.api_key);
    res.json({ race_id: r.race_id || '', has_api_key: Boolean(key), api_key_hint: hint(key), group_size: r.group_size || DEFAULT_GROUP_SIZE });
  });

  router.post('/competitions/:cid/import/starttiin/check', async (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return fail(res, 404, 'error.notFound');
    const body = req.body || {};
    const raceId = String(body.race_id || '').trim();
    const saved = remembered(cid);
    const typedKey = String(body.api_key || '').trim();
    const apiKey = typedKey || (raceId && raceId === saved.race_id ? unseal(saved.api_key) : '');
    const groupSize = groupSizeOf(body.group_size);
    const errors = {};
    if (!raceId) errors.race_id = 'starttiin.err.raceIdRequired';
    if (!apiKey) errors.api_key = 'starttiin.err.apiKeyRequired';
    if (!groupSize) errors.group_size = 'starttiin.err.groupSize';
    if (Object.keys(errors).length) return res.status(422).json({ errors });
    try {
      const data = await fetchStarts({ raceId, apiKey, fetchImpl, baseUrl });
      remember(cid, { race_id: raceId, api_key: seal(apiKey), group_size: groupSize });
      const { plan: p, lists, missing } = plan(cid, data.startLists, { ...body, group_size: groupSize });
      res.json({
        ...planForClient(p),
        starttiin: { race_id: raceId, fetched_at: nowIso(), lists, missing_events: missing, group_size: groupSize, api_key_hint: hint(apiKey) },
        data: data.startLists
      });
    } catch (err) {
      if (!(err instanceof StarttiinError)) throw err;
      if (err.status === 422) return res.status(422).json({ errors: { race_id: err.key } });
      res.status(err.status).json({ error: err.key, detail: err.message });
    }
  });

  // The start lists are checked again here, so the import matches the database as it is now.
  router.post('/competitions/:cid/import/starttiin', (req, res) => {
    const cid = req.params.cid;
    if (!live('competition', cid)) return fail(res, 404, 'error.notFound');
    const body = req.body || {};
    if (!Array.isArray(body.data)) return fail(res, 422, 'starttiin.err.noData');
    const raceId = String(body.race_id || '').trim().slice(0, 64);
    let summary;
    try {
      summary = db.transaction(() => {
        const { plan: p, missing } = plan(cid, body.data, body);
        if (missing.length) {
          throw Object.assign(new Error('missing'), { http: { status: 409, body: { error: 'starttiin.missingEvents', codes: missing } } });
        }
        if (p.counts.errors && !body.skipErrors) {
          throw Object.assign(new Error('errors'), { http: { status: 409, body: { error: 'import.hasErrors' } } });
        }
        if (!p.counts.importable) {
          throw Object.assign(new Error('empty'), { http: { status: 409, body: { error: 'import.nothingToImport' } } });
        }
        return applyImport(db, cid, p, { method: 'starttiin', source: raceId ? `starttiin.fi · ${raceId}` : 'starttiin.fi' });
      })();
    } catch (e) {
      if (e.http) return res.status(e.http.status).json(e.http.body);
      if (e instanceof StarttiinError) return fail(res, e.status, e.key);
      throw e;
    }
    emit('athletes:changed', { competitionId: cid });
    emit('events:changed', { competitionId: cid });
    res.json(summary);
  });

  return router;
}

module.exports = { starttiinRouter };
