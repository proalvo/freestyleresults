// Printed results as PDF files (Results page › Print PDF).
//
//   GET /api/print/phases/:id?order=rank|start&heading=auto|results|provisional&q=1&signature=0&paper=a4|letter
//   GET /api/print/events/:id/phases?heading=auto|results|provisional&q=1&signature=0&paper=a4|letter   (every phase, the last first)
//   GET /api/print/phases/:id/start-list?paper=a4|letter
//   GET /api/print/events/:id/overall?heading=auto|results|provisional&signature=0&paper=a4|letter
//
// `renderPdf(document)` makes the PDF (main.js: Electron's printToPDF). Without it
// (the server run outside Electron) the routes answer 501.
const express = require('express');
const { hasStartList } = require('../startlists');
const { phaseDocument, allPhasesDocument, overallDocument, startListDocument } = require('../print');

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const paper = (value) => pick(value, ['a4', 'letter'], 'a4');
const flag = (value, fallback) => (value === undefined ? fallback : value === '1' || value === 'true');

function printRouter({ db, settings, renderPdf, i18nDir }) {
  const router = express.Router();
  const fail = (res, status, key) => res.status(status).json({ error: key });
  const activeId = () => settings.get('activeCompetitionId') || null;

  async function send(res, doc) {
    if (!renderPdf) return fail(res, 501, 'print.noRenderer');
    let pdf;
    try {
      pdf = await renderPdf(doc);
    } catch (err) {
      console.error('[print]', err);
      return fail(res, 500, 'print.failed');
    }
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${doc.fileName}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
      'X-File-Name': encodeURIComponent(doc.fileName),
      'Access-Control-Expose-Headers': 'X-File-Name',
      'Cache-Control': 'no-store'
    });
    return res.send(Buffer.from(pdf));
  }

  // A held phase of the active competition, or null.
  const phaseOf = (id) => {
    const phase = db.prepare(`
      SELECT p.*, e.competition_id FROM phase p JOIN event e ON e.id = p.event_id
       WHERE p.id = ? AND p.deleted_at IS NULL AND e.deleted_at IS NULL`).get(id);
    return phase && phase.competition_id === activeId() && phase.status !== 'skipped' ? phase : null;
  };

  router.get('/print/phases/:id/start-list', async (req, res) => {
    const phase = phaseOf(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    if (!hasStartList(db, phase.id)) return fail(res, 409, 'print.noStartList');
    return send(res, startListDocument(db, phase, { paper: paper(req.query.paper) }, { i18nDir }));
  });

  router.get('/print/phases/:id', async (req, res) => {
    const phase = phaseOf(req.params.id);
    if (!phase) return fail(res, 404, 'error.notFound');
    const doc = phaseDocument(db, phase, {
      order: pick(req.query.order, ['rank', 'start'], 'rank'),
      heading: pick(req.query.heading, ['auto', 'results', 'provisional'], 'auto'),
      q: flag(req.query.q, true),
      signature: flag(req.query.signature, false),
      paper: paper(req.query.paper)
    }, { i18nDir });
    return send(res, doc);
  });

  router.get('/print/events/:id/phases', async (req, res) => {
    const event = db.prepare('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!event || event.competition_id !== activeId()) return fail(res, 404, 'error.notFound');
    const doc = allPhasesDocument(db, event, {
      heading: pick(req.query.heading, ['auto', 'results', 'provisional'], 'auto'),
      q: flag(req.query.q, true),
      signature: flag(req.query.signature, false),
      paper: paper(req.query.paper)
    }, { i18nDir });
    return send(res, doc);
  });

  router.get('/print/events/:id/overall', async (req, res) => {
    const event = db.prepare('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!event || event.competition_id !== activeId()) return fail(res, 404, 'error.notFound');
    const doc = overallDocument(db, event, {
      heading: pick(req.query.heading, ['auto', 'results', 'provisional'], 'auto'),
      signature: flag(req.query.signature, false),
      paper: paper(req.query.paper)
    }, { i18nDir });
    return send(res, doc);
  });

  return router;
}

module.exports = { printRouter };
