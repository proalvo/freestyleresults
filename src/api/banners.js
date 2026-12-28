// REST API for the Banners page: the header and footer images of the printed
// results of the active competition (one of each).
//
//   GET    /api/banners                       { header: info | null, footer: info | null }
//   GET    /api/banners/:position/image       the image itself
//   PUT    /api/banners/:position             { file_name, data (base64) } → info
//   DELETE /api/banners/:position
//
// Sends `banners:changed` { competitionId } after a change.
const express = require('express');
const { uuidv7, nowIso } = require('../repo');
const { inspectImage } = require('../images');

const POSITIONS = ['header', 'footer'];

function bannerInfo(row) {
  if (!row) return null;
  return {
    position: row.position,
    file_name: row.file_name,
    mime_type: row.mime_type,
    width: row.width,
    height: row.height,
    byte_size: row.byte_size,
    updated_at: row.updated_at,
    // The version in the URL lets the browser cache an image until it is replaced.
    url: `/api/banners/${row.position}/image?v=${encodeURIComponent(row.updated_at)}`
  };
}

// Used by the printing too (src/print.js).
function getBanner(db, competitionId, position) {
  if (!competitionId) return null;
  return db.prepare('SELECT * FROM print_banner WHERE competition_id = ? AND position = ?').get(competitionId, position) || null;
}

function bannersRouter({ db, settings, emit }) {
  const router = express.Router();
  const fail = (res, status, key) => res.status(status).json({ error: key });
  const activeId = () => settings.get('activeCompetitionId') || null;
  const changed = () => emit('banners:changed', { competitionId: activeId() });

  router.get('/banners', (_req, res) => {
    const cid = activeId();
    res.json({
      header: bannerInfo(getBanner(db, cid, 'header')),
      footer: bannerInfo(getBanner(db, cid, 'footer'))
    });
  });

  router.get('/banners/:position/image', (req, res) => {
    if (!POSITIONS.includes(req.params.position)) return fail(res, 404, 'error.notFound');
    const row = getBanner(db, activeId(), req.params.position);
    if (!row) return fail(res, 404, 'error.notFound');
    res.set({
      'Content-Type': row.mime_type,
      'Cache-Control': 'private, max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
      // An SVG opened on its own must not run scripts.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
    });
    res.send(row.data);
  });

  router.put('/banners/:position', (req, res) => {
    const { position } = req.params;
    if (!POSITIONS.includes(position)) return fail(res, 404, 'error.notFound');
    const cid = activeId();
    if (!cid) return fail(res, 409, 'common.selectCompetitionFirst');
    const body = req.body || {};
    const fileName = String(body.file_name || '').trim().slice(0, 255) || `${position}`;
    if (typeof body.data !== 'string' || !body.data) return fail(res, 422, 'banners.errorEmpty');
    const buf = Buffer.from(body.data.replace(/^data:[^,]*,/, ''), 'base64');
    const img = inspectImage(buf);
    if (img.error) return fail(res, 422, img.error);

    const ts = nowIso();
    const existing = getBanner(db, cid, position);
    if (existing) {
      db.prepare(`UPDATE print_banner SET file_name = ?, mime_type = ?, width = ?, height = ?, byte_size = ?, data = ?, updated_at = ?
                   WHERE id = ?`).run(fileName, img.mime, img.width, img.height, buf.length, buf, ts, existing.id);
    } else {
      db.prepare(`INSERT INTO print_banner (id, competition_id, position, file_name, mime_type, width, height, byte_size, data, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(uuidv7(), cid, position, fileName, img.mime, img.width, img.height, buf.length, buf, ts, ts);
    }
    changed();
    res.json(bannerInfo(getBanner(db, cid, position)));
  });

  router.delete('/banners/:position', (req, res) => {
    if (!POSITIONS.includes(req.params.position)) return fail(res, 404, 'error.notFound');
    db.prepare('DELETE FROM print_banner WHERE competition_id = ? AND position = ?').run(activeId(), req.params.position);
    changed();
    res.status(204).end();
  });

  return router;
}

module.exports = { bannersRouter, getBanner, bannerInfo };
