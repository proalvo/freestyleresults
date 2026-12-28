// REST API for the Website page: connecting to the FreestyleResults website,
// sending on/off, and the people who have access to this server's competitions.
//
//   GET    /api/website                    state (connection, pairing, sync status)
//   POST   /api/website/connect            { url, email, server_name }
//   POST   /api/website/resend             send the approval link again
//   POST   /api/website/cancel             stop waiting for the approval
//   POST   /api/website/enabled            { enabled }
//   POST   /api/website/send-all           put every row in the outbox again
//   POST   /api/website/disconnect
//   GET    /api/website/people
//   POST   /api/website/people             { email, role, competition_id ('*' = all) }
//   DELETE /api/website/people/:userId?competition_id=
//
// The page follows `website:changed` (sent by src/sync.js).
const express = require('express');

function websiteRouter({ sync }) {
  const router = express.Router();

  const run = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      if (!err.key) throw err;
      res.status(err.status >= 400 && err.status < 600 ? (err.status === 401 ? 409 : err.status) : 502)
        .json({ error: err.key, detail: err.message });
    }
  };

  router.get('/website', (_req, res) => res.json(sync.state()));
  router.post('/website/connect', run((req) => sync.connect({
    url: req.body && req.body.url, email: req.body && req.body.email, serverName: req.body && req.body.server_name
  })));
  router.post('/website/resend', run(() => sync.resendLink()));
  router.post('/website/cancel', run(() => sync.cancelPairing()));
  router.post('/website/enabled', run((req) => sync.setEnabled(Boolean(req.body && req.body.enabled))));
  router.post('/website/send-all', run(() => ({ queued: sync.queueAll(), ...sync.state() })));
  router.post('/website/disconnect', run(() => sync.disconnect()));
  router.get('/website/people', run(() => sync.people()));
  router.post('/website/people', run((req) => sync.invite({
    email: String((req.body && req.body.email) || '').trim(),
    role: req.body && req.body.role === 'owner' ? 'owner' : 'admin',
    competitionId: (req.body && req.body.competition_id) || '*'
  })));
  router.delete('/website/people/:userId', run((req) => sync.removePerson({
    userId: Number(req.params.userId), competitionId: req.query.competition_id || null
  })));

  return router;
}

module.exports = { websiteRouter };
