// Synchronisation with the FreestyleResults website.
//
// Connecting (pairing), without copying keys:
//   1. connect(): the website (api.php?a=pair_start) emails a one-time link to the
//      owner and answers with a pairing id, a secret and a 6-character code that the
//      Website page shows.
//   2. The owner opens the link, checks the code and approves.
//   3. pollPairing() asks api.php?a=pair_status every 3 s; after the approval the
//      website hands over the server token once. It is stored encrypted when the
//      operating system offers it (Electron safeStorage).
//
// Sending: every change is already written to sync_outbox in the same transaction
// (src/repo.js). While sending is on, the rows are sent in batches of up to 500 every
// 2 s to api.php?a=sync with "Authorization: Bearer <token>". The website answers with
// the accepted outbox ids; those are marked sent. A row the website rejects is marked
// sent with its error, so one bad row can't stop the rest.
//
// Competition addresses: the website gives every published competition a unique address
// (it can differ from competition.slug when that was already used). The answer of each
// sync, and of the status call after connecting, is stored in website_competition.
// checkSlug() asks the website whether an address is free before a competition is saved.
//
// Settings live in the sync_setting table (local only):
//   sync_enabled, site_url, server_token, server_id, server_name, account_email,
//   site_title, last_success_at, last_error, pairing (JSON)
const { uuidv7, nowIso } = require('./repo');

// The tables the website keeps (web/lib/schema.php FR_SYNC_TABLES).
const SYNC_TABLES = [
  'progression_system', 'progression_phase', 'rule_set', 'move_group', 'move', 'move_group_member', 'bonus', 'move_bonus',
  'translation', 'competition', 'boat_class', 'event', 'phase', 'heat', 'club', 'athlete', 'entry', 'phase_entry', 'run',
  'team_ranking', 'team_ranking_event', 'ranking_points', 'team_result', 'team_result_line',
  'phase_judge', 'judge_score', 'scored_move', 'scored_move_bonus'
];
const BATCH = 500;
const INTERVAL_MS = 2000;
const PAIR_POLL_MS = 3000;
const TIMEOUT_MS = 20000;

class SyncError extends Error {
  constructor(key, status, detail) {
    super(detail || key);
    this.key = key;          // i18n key for the UI
    this.status = status || 0;
  }
}

// "freestyleresults.com/results/" → "https://freestyleresults.com/results"
function normaliseUrl(input) {
  let u = String(input || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  u = u.replace(/[?#].*$/, '').replace(/\/(index|api|install)\.php$/i, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(u);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return '';
  } catch {
    return '';
  }
  return u;
}

class SyncClient {
  // secrets: { encrypt(text) → string, decrypt(string) → text } (Electron safeStorage), optional
  constructor({ db, emit = () => {}, secrets = null, fetchImpl = globalThis.fetch, intervalMs = INTERVAL_MS, pairPollMs = PAIR_POLL_MS }) {
    this.db = db;
    this.emit = emit;
    this.secrets = secrets;
    this.fetch = fetchImpl;
    this.intervalMs = intervalMs;
    this.pairPollMs = pairPollMs;
    this.timer = null;
    this.pairTimer = null;
    this.busy = false;
    this.stopped = true;
    this.failures = 0;
  }

  // ---- Settings ----------------------------------------------------------
  get(key) {
    const row = this.db.prepare('SELECT value FROM sync_setting WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  set(key, value) {
    if (value === null || value === undefined) {
      this.db.prepare('DELETE FROM sync_setting WHERE key = ?').run(key);
    } else {
      this.db.prepare(`INSERT INTO sync_setting (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, String(value), nowIso());
    }
  }

  seal(text) {
    if (this.secrets && this.secrets.available()) return `enc:${this.secrets.encrypt(text)}`;
    return `plain:${text}`;
  }

  unseal(value) {
    if (!value) return null;
    if (value.startsWith('plain:')) return value.slice(6);
    if (value.startsWith('enc:') && this.secrets) {
      try { return this.secrets.decrypt(value.slice(4)); } catch { return null; }
    }
    return null;
  }

  token() {
    return this.unseal(this.get('server_token'));
  }

  pairing() {
    try { return JSON.parse(this.get('pairing') || 'null'); } catch { return null; }
  }

  changed() {
    this.emit('website:changed', {});
  }

  // ---- State for the Website page ------------------------------------------
  state() {
    const pending = this.db.prepare('SELECT COUNT(*) n FROM sync_outbox WHERE sent_at IS NULL').get().n;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const sentToday = this.db.prepare('SELECT COUNT(*) n FROM sync_outbox WHERE sent_at >= ?').get(midnight.toISOString()).n;
    const errors = this.db.prepare('SELECT COUNT(*) n FROM sync_outbox WHERE sent_at IS NOT NULL AND last_error IS NOT NULL AND sent_at >= ?')
      .get(midnight.toISOString()).n;
    const p = this.pairing();
    return {
      connected: Boolean(this.get('server_token')),
      token_readable: Boolean(this.token()),
      site_url: this.get('site_url'),
      site_title: this.get('site_title'),
      server_name: this.get('server_name'),
      account_email: this.get('account_email'),
      enabled: this.get('sync_enabled') === '1',
      last_success_at: this.get('last_success_at'),
      last_error: this.get('last_error'),
      pending,
      sent_today: sentToday,
      rejected_today: errors,
      pairing: p ? {
        status: p.status, code: p.code, email: p.email, site_url: p.site_url, server_name: p.server_name,
        expires_at: p.expires_at
      } : null
    };
  }

  // ---- HTTP ------------------------------------------------------------------
  async call(siteUrl, action, { method = 'GET', body, token, timeoutMs = TIMEOUT_MS } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await this.fetch(`${siteUrl}/api.php?a=${encodeURIComponent(action)}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal
      });
    } catch (err) {
      throw new SyncError('website.err.network', 0, err.message);
    } finally {
      clearTimeout(t);
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (!data) throw new SyncError('website.err.notWebsite', res.status);
    if (res.status === 401) throw new SyncError('website.err.unauthorized', 401);
    if (res.status === 429) throw new SyncError('website.err.tooMany', 429);
    if (!res.ok) throw new SyncError(res.status === 422 ? 'website.err.invalid' : 'website.err.server', res.status, data.error);
    return data;
  }

  // ---- Connecting ----------------------------------------------------------
  async connect({ url, email, serverName }) {
    const siteUrl = normaliseUrl(url);
    if (!siteUrl) throw new SyncError('website.err.url', 422);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || '').trim())) throw new SyncError('website.err.email', 422);
    const name = String(serverName || '').trim().slice(0, 100);
    if (!name) throw new SyncError('website.err.serverName', 422);
    const hello = await this.call(siteUrl, 'hello');
    if (hello.app !== 'freestyleresults') throw new SyncError('website.err.notWebsite');
    const r = await this.call(siteUrl, 'pair_start', { method: 'POST', body: { email: email.trim(), server_name: name } });
    this.set('pairing', JSON.stringify({
      id: r.pairing_id, secret: this.seal(r.secret), code: r.code, status: 'pending',
      email: email.trim().toLowerCase(), site_url: siteUrl, server_name: name, site_title: hello.site_title,
      expires_at: new Date(Date.now() + (r.expires_in || 900) * 1000).toISOString()
    }));
    this.changed();
    this.schedulePairing(this.pairPollMs);
    return this.state();
  }

  schedulePairing(ms) {
    clearTimeout(this.pairTimer);
    this.pairTimer = setTimeout(() => this.pollPairing().catch(() => {}), ms);
  }

  // One check of the pairing. Returns the pairing status.
  async pollPairing() {
    const p = this.pairing();
    if (!p || p.status !== 'pending') return p ? p.status : null;
    const secret = this.unseal(p.secret);
    let r;
    try {
      r = await this.call(p.site_url, 'pair_status', { method: 'POST', body: { pairing_id: p.id, secret } });
    } catch {
      this.schedulePairing(this.pairPollMs * 2);   // network trouble: keep waiting
      return 'pending';
    }
    if (r.status === 'approved' && r.token) {
      this.set('server_token', this.seal(r.token));
      this.set('site_url', p.site_url);
      this.set('site_title', r.site_title || p.site_title || '');
      this.set('server_id', r.server && r.server.id);
      this.set('server_name', (r.server && r.server.name) || p.server_name);
      this.set('account_email', r.email || p.email);
      this.set('sync_enabled', '1');
      this.set('last_error', null);
      this.set('pairing', null);
      this.db.prepare('DELETE FROM website_competition').run();   // addresses of another website, if any
      this.changed();
      this.loadAddresses().catch(() => {});
      this.kick();
      return 'approved';
    }
    if (r.status === 'pending') {
      this.schedulePairing(this.pairPollMs);
      return 'pending';
    }
    // rejected, expired, collected (someone else took the token) or unknown
    this.set('pairing', JSON.stringify({ ...p, secret: null, status: r.status === 'rejected' ? 'rejected' : 'expired' }));
    this.changed();
    return r.status;
  }

  async resendLink() {
    const p = this.pairing();
    if (!p || p.status !== 'pending') throw new SyncError('website.err.noPairing', 409);
    await this.call(p.site_url, 'pair_resend', { method: 'POST', body: { pairing_id: p.id, secret: this.unseal(p.secret) } });
    return this.state();
  }

  cancelPairing() {
    clearTimeout(this.pairTimer);
    this.set('pairing', null);
    this.changed();
    return this.state();
  }

  async disconnect() {
    const token = this.token();
    const site = this.get('site_url');
    if (token && site) {
      try { await this.call(site, 'disconnect', { method: 'POST', body: {}, token }); } catch { /* disconnect here anyway */ }
    }
    for (const k of ['server_token', 'server_id', 'server_name', 'account_email', 'site_title', 'last_error', 'last_success_at']) this.set(k, null);
    this.db.prepare('DELETE FROM website_competition').run();
    this.emit('competitions:changed', {});
    this.set('sync_enabled', '0');
    this.changed();
    return this.state();
  }

  setEnabled(on) {
    this.set('sync_enabled', on ? '1' : '0');
    this.changed();
    if (on) this.kick();
    return this.state();
  }

  // "Send all data again": every row of the synced tables (deleted ones too) is put in
  // the outbox once more, so the website gets a full copy.
  queueAll() {
    const insert = this.db.prepare(`INSERT INTO sync_outbox (id, table_name, row_id, operation, row_version, payload)
                                    VALUES (?, ?, ?, ?, ?, ?)`);
    let n = 0;
    this.db.transaction(() => {
      for (const table of SYNC_TABLES) {
        for (const row of this.db.prepare(`SELECT * FROM ${table}`).all()) {
          insert.run(uuidv7(), table, row.id, row.deleted_at ? 'delete' : 'upsert', row.row_version || 1, JSON.stringify(row));
          n++;
        }
      }
    })();
    this.changed();
    this.kick();
    return n;
  }

  // ---- Sending ---------------------------------------------------------------
  start() {
    this.stopped = false;
    if (this.pairing() && this.pairing().status === 'pending') this.schedulePairing(500);
    this.schedule(1000);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.pairTimer);
  }

  schedule(ms) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => this.tick(), ms);
  }

  kick() {
    if (!this.stopped && !this.busy) this.schedule(50);
  }

  async tick() {
    let more = false;
    try {
      more = await this.pushOnce();
      this.failures = 0;
    } catch {
      this.failures++;
    }
    // Back off up to a minute while the website can't be reached.
    const wait = more ? 50 : Math.min(60000, this.intervalMs * 2 ** Math.min(this.failures, 5));
    this.schedule(wait);
  }

  // Sends one batch. Returns true when more rows are waiting.
  async pushOnce() {
    if (this.busy || this.get('sync_enabled') !== '1') return false;
    const token = this.token();
    const site = this.get('site_url');
    if (!token || !site) return false;
    this.busy = true;
    try {
      const list = this.db.prepare(`SELECT id, table_name, row_id, operation, row_version, payload FROM sync_outbox
                                     WHERE sent_at IS NULL ORDER BY created_at, id LIMIT ?`).all(BATCH * 2);
      if (!list.length) return false;
      const markSent = this.db.prepare('UPDATE sync_outbox SET sent_at = ?, attempts = attempts + 1, last_error = ? WHERE id = ?');
      const now = nowIso();

      // Only the newest version of each row is worth sending; local-only tables are skipped.
      const latest = new Map();
      const skipped = [];
      for (const r of list) {
        if (!SYNC_TABLES.includes(r.table_name)) { skipped.push(r.id); continue; }
        const key = `${r.table_name}:${r.row_id}`;
        const prev = latest.get(key);
        if (prev && prev.row_version > r.row_version) { skipped.push(r.id); continue; }
        if (prev) skipped.push(prev.id);
        latest.set(key, r);
      }
      const batch = [...latest.values()].slice(0, BATCH);
      const leftOver = [...latest.values()].slice(BATCH).map((r) => r.id);
      const skip = new Set(skipped.filter((id) => !leftOver.includes(id)));

      let result = { accepted: [], rejected: [] };
      if (batch.length) {
        try {
          result = await this.call(site, 'sync', {
            method: 'POST', token,
            body: {
              rows: batch.map((r) => ({
                outbox_id: r.id, table: r.table_name, op: r.operation, row_version: r.row_version, data: JSON.parse(r.payload)
              }))
            }
          });
        } catch (err) {
          this.set('last_error', err.key);
          this.changed();
          throw err;
        }
      }
      this.db.transaction(() => {
        this.storeAddresses(result.slugs);
        for (const id of skip) markSent.run(now, null, id);
        for (const id of result.accepted || []) markSent.run(now, null, id);
        for (const r of result.rejected || []) markSent.run(now, String(r.error || 'rejected').slice(0, 500), r.outbox_id);
      })();
      this.set('last_success_at', now);
      this.set('last_error', null);
      this.changed();
      return list.length === BATCH * 2 || leftOver.length > 0;
    } finally {
      this.busy = false;
    }
  }

  // ---- Competition addresses ------------------------------------------------
  // slugs: { <competition id>: { slug, url } } from the website.
  storeAddresses(slugs) {
    if (!slugs || typeof slugs !== 'object') return;
    const known = this.db.prepare('SELECT 1 FROM competition WHERE id = ?');
    const old = this.db.prepare('SELECT slug, url FROM website_competition WHERE competition_id = ?');
    const put = this.db.prepare(`INSERT INTO website_competition (competition_id, slug, url, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(competition_id) DO UPDATE SET slug = excluded.slug, url = excluded.url, updated_at = excluded.updated_at`);
    for (const [id, a] of Object.entries(slugs)) {
      if (!a || !known.get(id)) continue;
      const before = old.get(id);
      if (before && before.slug === (a.slug || null) && before.url === (a.url || null)) continue;
      put.run(id, a.slug || null, a.url || null, nowIso());
      this.emit('competitions:changed', { id });
    }
  }

  // After connecting: the addresses the website already has for this server's competitions.
  async loadAddresses() {
    const { token, site } = this.authed();
    const r = await this.call(site, 'status', { token });
    this.storeAddresses(Object.fromEntries((r.competitions || []).map((c) => [c.id, { slug: c.slug, url: c.url }])));
  }

  // Is the address free on the website? null when this server isn't connected.
  // → { valid, available, slug, suggestion, url }; throws SyncError when the website can't be reached.
  async checkSlug({ slug, competitionId, name, startDate }) {
    const token = this.token();
    const site = this.get('site_url');
    if (!token || !site) return null;
    return this.call(site, 'slug_check', {
      method: 'POST', token, timeoutMs: 5000, body: { slug, competition_id: competitionId || null, name: name || '', start_date: startDate || null }
    });
  }

  // ---- People with access (owners and admins of this server's competitions) --------
  authed() {
    const token = this.token();
    const site = this.get('site_url');
    if (!token || !site) throw new SyncError('website.err.notConnected', 409);
    return { token, site };
  }

  async people() {
    const { token, site } = this.authed();
    return this.call(site, 'people', { token });
  }

  async invite({ email, role, competitionId }) {
    const { token, site } = this.authed();
    return this.call(site, 'people_invite', { method: 'POST', token, body: { email, role, competition_id: competitionId || '*' } });
  }

  async removePerson({ userId, competitionId }) {
    const { token, site } = this.authed();
    return this.call(site, 'people_remove', { method: 'POST', token, body: { user_id: userId, competition_id: competitionId ?? null } });
  }
}

module.exports = { SyncClient, SyncError, SYNC_TABLES, normaliseUrl };
