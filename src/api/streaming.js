// REST API for the Streaming page: the overlay catalogue and the run clock's status.
//
//   GET  /api/streaming/overlays          every package found under the overlays directories,
//                                         with each overlay's address for the streaming software
//   POST /api/streaming/overlays/rescan   reads the overlays directories again
//   GET  /api/streaming/clock             the last clock message from the timing system
const express = require('express');
const { getLanAddress } = require('../network');
const { OVERLAY_TYPES } = require('../overlays');

function streamingRouter({ catalogue, clock, emit }) {
  const router = express.Router();

  const describe = (req) => {
    const base = `http://${getLanAddress()}:${req.socket.localPort}`;
    return {
      base_url: base,
      directories: catalogue.dirs,
      types: OVERLAY_TYPES,
      packages: catalogue.packages.map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version,
        description: p.description,
        author: p.author,
        resolution: p.resolution,
        valid: p.valid,
        errors: p.errors,
        warnings: p.warnings,
        directory: p.dir,
        preview_url: p.valid && p.has_preview ? `/overlays/${encodeURIComponent(p.id)}/preview.png` : null,
        overlays: p.overlays.map((o) => ({
          ...o,
          path: `/overlays/${encodeURIComponent(p.id)}/${o.file}`,
          url: `${base}/overlays/${encodeURIComponent(p.id)}/${o.file}`
        }))
      }))
    };
  };

  router.get('/streaming/overlays', (req, res) => res.json(describe(req)));

  router.post('/streaming/overlays/rescan', (req, res) => {
    catalogue.scan();
    emit('overlays:changed', {});
    res.json(describe(req));
  });

  router.get('/streaming/clock', (_req, res) => res.json({ clock: clock.last }));

  return router;
}

module.exports = { streamingRouter };
