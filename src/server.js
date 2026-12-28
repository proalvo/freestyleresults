// HTTP + Socket.io server for the web UI (admin, judges, head judge, overlays).
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { competitionsRouter } = require('./api/competitions');
const { eventsRouter } = require('./api/events');
const { rulesetsRouter } = require('./api/rulesets');
const { athletesRouter } = require('./api/athletes');
const { starttiinRouter } = require('./api/starttiin');
const { judgingRouter } = require('./api/judging');
const { judgeRouter } = require('./api/judge');
const { resultsRouter } = require('./api/results');
const { overlayRouter } = require('./api/overlay');
const { streamingRouter } = require('./api/streaming');
const { bannersRouter } = require('./api/banners');
const { printRouter } = require('./api/print');
const { websiteRouter } = require('./api/website');
const { SyncClient } = require('./sync');
const { RunClock } = require('./clock');
const { getLanAddress } = require('./network');
const { Presence } = require('./presence');
const path = require('path');

class WebServer {
  // renderPdf(document) → Buffer: makes the printed results (main.js, Electron's printToPDF).
  // secrets: { available(), encrypt(text), decrypt(text) } for the website token (main.js: safeStorage).
  constructor({ publicDir, db, settings, catalogue, renderPdf = null, secrets = null, fetchImpl }) {
    this.publicDir = publicDir;
    this.renderPdf = renderPdf;
    this.db = db;
    this.catalogue = catalogue;      // streaming overlay packages (src/overlays.js)
    this.clock = new RunClock();     // run time from the external timing system (src/clock.js)
    // Publishing to the FreestyleResults website (src/sync.js).
    this.sync = new SyncClient({ db, secrets, emit: (event, data) => this.emit(event, data), ...(fetchImpl ? { fetchImpl } : {}) });
    this.httpServer = null;
    this.io = null;
    this.port = null;
    // The Express app outlives port changes; only the HTTP server is recreated.
    this.app = this.buildApp(settings);
    this.presence = new Presence();   // which judge tablets are connected
  }

  // Broadcast to all connected browsers (admin UIs, tablets, overlays).
  emit(event, data) {
    if (this.io) this.io.emit(event, data);
  }

  buildApp(settings) {
    const app = express();
    const emit = (event, data) => this.emit(event, data);
    app.use(express.json({ limit: '10mb' }));
    app.get('/api/health', (_req, res) => res.json({ ok: true }));
    app.use('/api', competitionsRouter({ db: this.db, settings, emit, sync: this.sync }));
    app.use('/api', eventsRouter({ db: this.db, emit }));
    app.use('/api', rulesetsRouter({ db: this.db, emit }));
    app.use('/api', athletesRouter({ db: this.db, emit }));
    app.use('/api', starttiinRouter({ db: this.db, emit, sync: this.sync }));
    app.use('/api', judgingRouter({ db: this.db, settings, emit }));
    app.use('/api', judgeRouter({ db: this.db, settings, emit }));
    app.use('/api', resultsRouter({ db: this.db, settings, emit }));
    app.use('/api', overlayRouter({ db: this.db, settings }));
    app.use('/api', streamingRouter({ catalogue: this.catalogue, clock: this.clock, emit }));
    app.use('/api', bannersRouter({ db: this.db, settings, emit }));
    app.use('/api', printRouter({
      db: this.db, settings, i18nDir: path.join(this.publicDir, 'i18n'),
      renderPdf: this.renderPdf ? (doc) => this.renderPdf(doc) : null
    }));
    app.use('/api', websiteRouter({ sync: this.sync }));
    app.use('/api', (_req, res) => res.status(404).json({ error: 'error.notFound' }));
    app.use('/overlays/:pkg', (req, res, next) => this.serveOverlay(req, res, next));
    app.use(express.static(this.publicDir));
    // eslint-disable-next-line no-unused-vars
    app.use((err, _req, res, _next) => {
      console.error(err);
      res.status(err.status || 500).json({ error: 'error.server' });
    });
    return app;
  }

  // Files of a valid overlay package: /overlays/<id>/<file>. Packages are looked up on
  // every request, so a rescan from the Streaming page takes effect at once.
  serveOverlay(req, res, next) {
    const pkg = this.catalogue && this.catalogue.get(req.params.pkg);
    if (!pkg || !pkg.valid) return res.status(404).type('text/plain').send('Overlay package not found');
    if (!this.overlayStatic) this.overlayStatic = new Map();
    let handler = this.overlayStatic.get(pkg.dir);
    if (!handler) {
      handler = express.static(pkg.dir, { dotfiles: 'deny', index: false, fallthrough: false, maxAge: 0 });
      this.overlayStatic.set(pkg.dir, handler);
    }
    res.set('Cache-Control', 'no-cache');
    return handler(req, res, (err) => {
      if (err && err.status) return res.status(err.status).type('text/plain').send(err.status === 404 ? 'Not found' : 'Not allowed');
      return next(err);
    });
  }

  start(port) {
    return new Promise((resolve, reject) => {
      const httpServer = http.createServer(this.app);
      const io = new Server(httpServer, {
        // Short ping interval: a dropped tablet is noticed within seconds.
        pingInterval: 5000,
        pingTimeout: 4000,
        // Lets a briefly disconnected tablet resume and receive missed packets.
        connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 }
      });

      io.on('connection', (socket) => {
        socket.emit('server:hello', { time: new Date().toISOString() });
        this.presence.attach(io, socket);   // judge tablets' connections
        if (this.clock.last) socket.emit('overlay:clock', this.clock.last);
        // Run clock from the timing system (format in src/clock.js), passed on to the overlays.
        socket.on('clock:time', (payload, ack) => {
          const { clock, error } = this.clock.receive(payload);
          if (clock) io.emit('overlay:clock', clock);
          if (typeof ack === 'function') ack(error ? { ok: false, error } : { ok: true });
        });
      });

      const onError = (err) => {
        httpServer.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.removeListener('error', onError);
        this.httpServer = httpServer;
        this.io = io;
        this.port = port;
        this.sync.start();
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, '0.0.0.0');
    });
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.httpServer) return resolve();
      const { httpServer, io } = this;
      this.httpServer = null;
      this.io = null;
      this.port = null;
      this.sync.stop();
      // io.close() disconnects sockets and closes the HTTP server; drop
      // keep-alive browser connections so the port is released right away.
      io.close(() => resolve());
      httpServer.closeAllConnections();
    });
  }

  async restart(port) {
    const oldPort = this.port;
    await this.stop();
    try {
      await this.start(port);
    } catch (err) {
      if (oldPort) await this.start(oldPort);   // fall back to the port that worked
      throw err;
    }
  }
}

module.exports = { WebServer, getLanAddress };


