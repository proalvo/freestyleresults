// End-to-end test: two local FreestyleResults servers publishing to one website.
//
// Needs a freshly installed website (web/install.php with "Testing only: write email
// to data/mail.log") – tests/run-website-e2e.sh sets one up with MariaDB and PHP's
// built-in server, then runs:
//
//   WEB_URL=http://127.0.0.1:8088/results MAIL_LOG=/path/to/data/mail.log \
//   OWNER_EMAIL=owner@example.com node tests/website-e2e.js
//
// Covers: competition type, pairing with a one-time link and code, publish requests,
// sync (incl. newer/older row versions), public pages (club / country code by type),
// live feed, people (invite, login link, access per competition), isolation between
// servers, disconnect.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { openDatabase } = require('../src/db');
const { WebServer } = require('../src/server');
const { scanFolders } = require('../src/library');
const { OverlayCatalogue } = require('../src/overlays');
const { teamOf } = require('../src/team-label');

const WEB = process.env.WEB_URL.replace(/\/$/, '');
const WEB_PLAIN = (process.env.WEB_URL_PLAIN || '').replace(/\/$/, '');   // same site without URL rewriting
const HOST = WEB.replace(/^(https?:\/\/[^/]+).*$/, '$1');
const raw = (url) => fetch(url.startsWith('http') ? url : `${WEB}/${url}`, { redirect: 'manual' });
const MAIL_LOG = process.env.MAIL_LOG;
const OWNER = process.env.OWNER_EMAIL || 'owner@example.com';
const ROOT = path.join(__dirname, '..');
let passed = 0;

function step(name) { console.log(`\n▶ ${name}`); }
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log(`  ✓ ${msg}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// A local server (like the Electron app, without the windows)
// ---------------------------------------------------------------------------
class MemorySettings {
  constructor() { this.data = {}; }
  get(k) { return this.data[k]; }
  set(k, v) { this.data[k] = v; }
}

async function localServer(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-local-'));
  const { db } = openDatabase(path.join(dir, 'fr.db'), path.join(ROOT, 'db', 'schema.sql'));
  scanFolders(db, [path.join(ROOT, 'rulesets')]);
  const server = new WebServer({ publicDir: path.join(ROOT, 'public'), db, settings: new MemorySettings(), catalogue: new OverlayCatalogue([]) });
  await server.start(port);
  server.sync.stop();   // the test drives sending by hand
  const base = `http://127.0.0.1:${port}/api`;
  const api = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = res.status === 204 ? null : await res.json();
    return { status: res.status, data };
  };
  const call = async (method, url, body) => {
    const r = await api(method, url, body);
    if (r.status >= 400) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return { server, db, api, call, async flush() { for (let i = 0; i < 50 && await server.sync.pushOnce(); i++) { /* more */ } } };
}

// Competition with one event (Semi-final top 5 → Final) and athletes from a CSV.
async function setupCompetition(L, { name, country, type, csv }) {
  const comp = await L.call('POST', '/competitions', {
    name, short_name: name.slice(0, 10), venue: 'River', city: 'Helsinki', country_code: country, start_date: '2026-10-29', end_date: '2026-10-30',
    time_zone: 'Europe/Helsinki', default_language: 'en', status: 'active', is_public: true, competition_type: type
  });
  const lk = await L.call('GET', '/event-lookups');
  const rs = lk.ruleSets.find((r) => r.code === 'ICF-2026-SURFACE');
  const prog = lk.progressions.find((p) => p.code === 'ICF-2026-10-19');
  await L.call('POST', `/competitions/${comp.id}/events`, { code: 'K1M', name: "Men's kayak", rule_set_id: rs.id, progression_system_id: prog.id });
  await L.call('POST', `/competitions/${comp.id}/import/csv`, { content: csv, separator: 'semicolon', header: true, mode: 'keep', source: 'test.csv' });
  return comp;
}

// One run of an athlete: put on the water, every judge enters moves, accept.
async function scoreRun(L, phaseEntryId, runNumber, moveCount, judgeCount = 3) {
  const cur = await L.call('POST', '/judging/current', { phase_entry_id: phaseEntryId, run_number: runNumber });
  const runId = cur.run.id;
  const rules = (await L.call('GET', '/judge/1/state')).rules;
  const moves = rules.moves;
  for (let slot = 1; slot <= judgeCount; slot++) {
    for (let i = 0; i < moveCount + (slot === 2 ? 1 : 0); i++) {
      const m = moves[i % moves.length];
      await L.call('POST', `/judge/${slot}/runs/${runId}/moves`, { id: crypto.randomUUID(), move_id: m.id, side: m.is_sided ? (i % 2 ? 'R' : 'L') : null, bonuses: [] });
    }
    await L.call('POST', `/judge/${slot}/runs/${runId}/review`, {});
    await L.call('POST', `/judge/${slot}/runs/${runId}/confirm`, {});
  }
  const acc = await L.call('POST', `/judging/runs/${runId}/accept`, {});
  return acc.run;
}

// ---------------------------------------------------------------------------
// The website, with a cookie jar for the admin pages
// ---------------------------------------------------------------------------
class Browser {
  constructor() { this.cookie = ''; }
  async req(method, url, form) {
    const full = url.startsWith('http') ? url : `${WEB}/${url}`;
    const res = await fetch(full, {
      method, redirect: 'manual',
      headers: { ...(this.cookie ? { Cookie: this.cookie } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of set) {
      const m = c.match(/^fr_session=([^;]*)/);
      if (m) this.cookie = m[1] ? `fr_session=${m[1]}` : '';
    }
    return { status: res.status, html: await res.text(), location: res.headers.get('location') };
  }
  // Follows permanent redirects (old addresses → competition address), like a browser.
  async get(url) {
    let r = await this.req('GET', url);
    for (let i = 0; i < 3 && r.status === 301; i++) r = await this.req('GET', new URL(r.location, `${WEB}/`).href);
    return r;
  }
  post(url, form) { return this.req('POST', url, form); }
  csrf(html) { const m = html.match(/name="csrf" value="([^"]+)"/); return m ? m[1] : ''; }
}

function mails() {
  if (!fs.existsSync(MAIL_LOG)) return [];
  return fs.readFileSync(MAIL_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
function lastMail(to, kind) {
  const list = mails().filter((m) => m.to === to.toLowerCase() && (!kind || m.text.includes(`p=${kind}&`)));
  assert.ok(list.length, `an email to ${to}${kind ? ` with a ${kind} link` : ''}`);
  const m = list[list.length - 1];
  const link = m.text.match(/https?:\/\/\S+index\.php\?p=(?:auth|pair)&t=[\w-]+(?:&next=\w+)?/);
  return { ...m, link: link && link[0] };
}

async function loginWith(browser, link) {
  const page = await browser.get(link);
  assert.ok(page.html.includes('Log in'), 'login confirmation page');
  const t = new URL(link).searchParams.get('t');
  const next = new URL(link).searchParams.get('next');
  return browser.post(`index.php?p=auth${next ? `&next=${next}` : ''}`, { t });
}

async function pair(L, email, serverName) {
  const r = await L.call('POST', '/website/connect', { url: `${WEB}/`, email, server_name: serverName });
  return r.pairing;
}

async function approve(link, extra = {}) {
  const b = new Browser();
  const page = await b.get(link);
  const t = new URL(link).searchParams.get('t');
  const res = await b.post('index.php?p=pair', { t, action: 'approve', ...extra });
  return { page, res, browser: b };
}

// ---------------------------------------------------------------------------
(async () => {
  const CSV1 = [
    'class;first;last;bib;group;country;club;icf;nf',
    'K1M;Eero;Virtanen;21;1;FIN;Helsingin Melojat;;FIN-21',
    'K1M;Johan;Lindqvist;7;1;SWE;Uppsala Kanot;ICF-7;',
    'K1M;Ola;Haugen;3;1;NOR;;ICF-3;',
    'K1M;Mikko;Korhonen;14;1;FIN;Helsingin Melojat;;FIN-14',
    'K1M;Tomas;Novak;9;2;CZE;;ICF-9;',
    'K1M;Joonas;Mäkelä;12;2;FIN;Imatran Koskimelojat;;FIN-12',
    'K1M;Ville;Salo;18;2;FIN;Tampereen Melojat;;FIN-18'
  ].join('\n');

  step('Competition type in the local app');
  const L1 = await localServer(3391);
  const bad = await L1.api('POST', '/competitions', { name: 'Bad', competition_type: 'galactic' });
  ok(bad.status === 422 && bad.data.errors.competition_type === 'validation.invalid', 'an unknown competition type is refused');
  const comp1 = await setupCompetition(L1, { name: 'Helsinki Freestyle Open', country: 'FIN', type: 'mixed', csv: CSV1 });
  ok(comp1.competition_type === 'mixed', 'competition saved with type Mixed');
  const plain = await L1.call('POST', '/competitions', { name: 'Default type' });
  ok(plain.competition_type === 'national', 'new competitions are National by default');
  await L1.call('DELETE', `/competitions/${plain.id}`);
  await L1.call('PUT', '/app-state/active-competition', { id: comp1.id });
  ok(teamOf({ competition_type: 'mixed', country_code: 'FIN' }, { country_code: 'SWE', club: 'Uppsala' }).text === 'SWE', 'mixed: foreign athlete → country code');
  ok(teamOf({ competition_type: 'mixed', country_code: 'FIN' }, { country_code: 'FIN', club: 'HM' }).text === 'HM', 'mixed: local athlete → club');
  ok(teamOf({ competition_type: 'international' }, { country_code: 'FIN', club: 'HM' }).text === 'FIN', 'international → country code');
  ok(teamOf({ competition_type: 'national' }, { country_code: 'NOR', club: '' }).text === 'NOR', 'national without a club falls back to the country code');

  step('Competition address (slug) in the local app');
  ok(comp1.slug === 'helsinki-freestyle-open', `address made from the name: ${comp1.slug}`);
  const lk0 = await L1.call('GET', '/lookups');
  ok(lk0.website && lk0.website.connected === false, 'form knows the app is not connected yet');
  const twin = await L1.call('POST', '/competitions', { name: 'Helsinki Freestyle Open', start_date: '2027-10-28' });
  ok(twin.slug === 'helsinki-freestyle-open-2', `the same name again gets ${twin.slug} (unique on this computer)`);
  for (const [slug, key] of [['Bad Slug!', 'validation.slug'], ['live', 'validation.slugReserved'], ['helsinki-freestyle-open', 'validation.slugInUse'], ['a', 'validation.slug']]) {
    const r = await L1.api('PUT', `/competitions/${twin.id}`, { ...twin, slug, row_version: twin.row_version });
    ok(r.status === 422 && r.data.errors.slug === key, `“${slug}” → ${key}`);
  }
  const kept = await L1.call('PUT', `/competitions/${twin.id}`, { ...twin, name: 'Renamed', row_version: twin.row_version });
  ok(kept.slug === 'helsinki-freestyle-open-2', 'renaming keeps the saved address (links stay valid)');
  const cleared = await L1.call('PUT', `/competitions/${twin.id}`, { ...kept, slug: '', row_version: kept.row_version });
  ok(cleared.slug === 'renamed', 'an emptied address is made from the name again');
  await L1.call('DELETE', `/competitions/${twin.id}`);
  const reuse2 = await L1.call('POST', '/competitions', { name: 'Renamed' });
  ok(reuse2.slug === 'renamed', 'a deleted competition frees its address');
  await L1.call('DELETE', `/competitions/${reuse2.id}`);
  await L1.call('PUT', '/app-state/active-competition', { id: comp1.id });

  step('Scores in the local app (semi-final, group 1)');
  let ov = await L1.call('GET', '/judging/overview');
  const semi = ov.events[0].phases[0];
  ok(semi.name === 'Semi-final' && semi.groups.length === 2, 'semi-final has the 2 imported groups');
  const g1 = await L1.call('GET', `/judging/groups/${semi.groups[0].id}/runs/1`);
  const g2 = await L1.call('GET', `/judging/groups/${semi.groups[1].id}/runs/1`);
  for (const [i, a] of g1.athletes.entries()) await scoreRun(L1, a.phase_entry_id, 1, 2 + i);
  ok(true, `${g1.athletes.length} athletes of group 1 scored`);

  step('Connecting server 1: one-time link + code');
  const notSite = await L1.api('POST', '/website/connect', { url: 'http://127.0.0.1:9/nothing', email: OWNER, server_name: 'X' });
  ok(notSite.status >= 400 && notSite.data.error === 'website.err.network', 'a wrong address gives a clear error');
  const p1 = await pair(L1, OWNER, 'Timing tent laptop');
  ok(p1.status === 'pending' && /^[A-Z2-9]{6}$/.test(p1.code), `pairing waits with code ${p1.code}`);
  ok(await L1.server.sync.pollPairing() === 'pending', 'still pending before approval');
  const m1 = lastMail(OWNER, 'pair');
  ok(m1.text.includes(p1.code), 'the email shows the same code');
  const a1 = await approve(m1.link);
  ok(a1.page.html.includes(`${p1.code.slice(0, 3)} ${p1.code.slice(3)}`), 'approval page shows the code');
  ok(a1.res.html.includes('Connected'), 'owner approved on the website');
  const reuse = await new Browser().post('index.php?p=pair', { t: new URL(m1.link).searchParams.get('t'), action: 'approve' });
  ok(reuse.html.includes("doesn't work any more"), 'the approval link works only once');
  ok(await L1.server.sync.pollPairing() === 'approved', 'the laptop got its token');
  let st = await L1.call('GET', '/website');
  ok(st.connected && st.enabled && st.server_name === 'Timing tent laptop', 'Website page shows Connected and sending on');
  const tokenRow = L1.db.prepare("SELECT value FROM sync_setting WHERE key = 'server_token'").get();
  ok(tokenRow && tokenRow.value.startsWith('plain:'), 'token stored (encrypted when the OS key store is available)');

  step('Sending to the website');
  ok(st.pending > 0, `${st.pending} changes waiting`);
  await L1.flush();
  st = await L1.call('GET', '/website');
  ok(st.pending === 0 && !st.last_error, 'everything sent, no errors');
  ok(st.sent_today > 0, `${st.sent_today} sent today`);

  step('Public pages');
  const pub = new Browser();
  const home = await pub.get('index.php');
  ok(home.html.includes('Helsinki Freestyle Open') && home.html.includes('LIVE'), 'front page lists the competition as live');
  const cp = await pub.get(`index.php?p=competition&c=${comp1.id}`);
  ok(cp.status === 200 && cp.html.includes('K1M') && cp.html.includes('Mixed'), 'competition page with event and type');
  ok(cp.html.includes('Follow live') || cp.html.includes('btn-live'), 'Live button while the event runs');
  ok(cp.html.includes('Login'), 'Login button for admins');
  const evId = ov.events[0].id;
  const ep = await pub.get(`index.php?p=event&c=${comp1.id}&e=${evId}`);
  ok(ep.html.includes('Running · Semi-final'), 'event page shows its status');
  ok(/<span class="nat">SWE<\/span>/.test(ep.html) && ep.html.includes('Helsingin Melojat'), 'mixed: SWE as a country code, Finnish athletes with their club');
  ok(ep.html.includes('top 5 to the Final') && ep.html.includes('class="q"'), 'Q marks and the advance count');
  const sl = await pub.get(`index.php?p=event&c=${comp1.id}&e=${evId}&tab=start`);
  ok(sl.html.includes('Group 1 of 2') && sl.html.includes('Group 2 of 2'), 'start list by group');
  const athl = await pub.get('index.php?p=athletes&q=virtanen');
  ok(athl.html.includes('Virtanen Eero') && athl.html.includes('Helsinki Freestyle Open'), 'athlete search finds the results');

  step('Live feed and new-score highlight data');
  let live = JSON.parse((await pub.get(`api.php?a=live&c=${comp1.id}`)).html);
  ok(live.live && live.title === 'K1M · Semi-final', 'live feed: event and phase');
  ok(live.subtitle.includes('Group 1 of 2') && live.rows.length === 7, 'live feed: current group and all athletes of the phase');
  const before = live.rows.map((r) => r.runs.join('|')).join(';');
  await scoreRun(L1, g2.athletes[0].phase_entry_id, 1, 6);
  await L1.flush();
  live = JSON.parse((await pub.get(`api.php?a=live&c=${comp1.id}`)).html);
  ok(live.rows.map((r) => r.runs.join('|')).join(';') !== before && live.subtitle.includes('Group 2 of 2'), 'a new score reaches the live feed');
  const etagRes = await fetch(`${WEB}/api.php?a=live&c=${comp1.id}`);
  const again = await fetch(`${WEB}/api.php?a=live&c=${comp1.id}`, { headers: { 'If-None-Match': etagRes.headers.get('etag') } });
  ok(again.status === 304, 'unchanged live feed answers 304 (light polling)');

  step('Row versions: an older copy never replaces a newer one');
  const compRow = L1.db.prepare('SELECT * FROM competition WHERE id = ?').get(comp1.id);
  const token = L1.server.sync.token();
  const send = (rows) => fetch(`${WEB}/api.php?a=sync`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) }).then((r) => r.json());
  const older = compRow.row_version - 1;
  const r1 = await send([{ outbox_id: 'x1', table: 'competition', op: 'upsert', row_version: older, data: { ...compRow, name: 'OLD NAME', row_version: older } }]);
  ok(r1.accepted.includes('x1'), 'old row accepted (so it is not resent)');
  ok(!(await pub.get(`index.php?p=competition&c=${comp1.id}`)).html.includes('OLD NAME'), '…but it did not replace the newer name');
  const r2 = await send([{ outbox_id: 'x2', table: 'sync_setting', op: 'upsert', row_version: 1, data: { id: 'zz' } }, { outbox_id: 'x3', table: 'athlete', op: 'upsert', row_version: 1, data: { first_name: 'No id' } }]);
  ok(r2.accepted.includes('x2') && r2.rejected.some((x) => x.outbox_id === 'x3'), 'local-only tables ignored, rows without an id rejected');
  const noAuth = await fetch(`${WEB}/api.php?a=sync`, { method: 'POST', headers: { Authorization: 'Bearer wrongwrongwrongwrongwrong' }, body: '{"rows":[]}' });
  ok(noAuth.status === 401, 'a wrong token is refused');

  step('Server 2: a new publisher waits for the site owner');
  const L2 = await localServer(3392);
  const comp2 = await setupCompetition(L2, {
    name: 'Nordic Freestyle Championships', country: 'NOR', type: 'international',
    csv: ['class;first;last;bib;group;country;club', 'K1M;Lars;Berg;1;1;SWE;Klubb', 'K1M;Ola;Nordmann;2;1;NOR;Sjoa'].join('\n')
  });
  await L2.call('PUT', '/app-state/active-competition', { id: comp2.id });
  const ov2 = await L2.call('GET', '/judging/overview');
  const g21 = await L2.call('GET', `/judging/groups/${ov2.events[0].phases[0].groups[0].id}/runs/1`);
  await scoreRun(L2, g21.athletes[0].phase_entry_id, 1, 3);
  const P2 = 'lars@nordic.example';
  const p2 = await pair(L2, P2, 'Race laptop A');
  ok(p2.status === 'pending', 'the laptop sees the same answer as for a publisher');
  ok(!mails().some((m) => m.to === P2), 'no approval link yet for an unknown email');
  const ownerMail = lastMail(OWNER, 'auth');
  ok(ownerMail.subject.includes(P2), 'site owner is emailed about the request');
  const ownerB = new Browser();
  const logged = await loginWith(ownerB, ownerMail.link);
  ok(logged.status === 303 && logged.location.includes('site_publishers'), 'site owner logs in with the one-time link');
  const pubPage = await ownerB.get('index.php?p=site_publishers');
  ok(pubPage.html.includes(P2) && pubPage.html.includes('Allow to publish'), 'request is listed');
  const reqId = pubPage.html.match(/name="request" value="(\d+)"/)[1];
  await ownerB.post('index.php?p=site_publishers', { csrf: ownerB.csrf(pubPage.html), request: reqId, action: 'allow' });
  const m2 = lastMail(P2, 'pair');
  ok(m2.text.includes(p2.code), 'after the approval, the new publisher gets the link with the code');
  await approve(m2.link);
  ok(await L2.server.sync.pollPairing() === 'approved', 'server 2 connected');
  await L2.flush();
  ok((await L2.call('GET', '/website')).pending === 0, 'server 2 sent its data');

  step('Competition addresses on the website');
  const slugOf = async (L, id) => (await L.call('GET', `/competitions/${id}`));
  let c1 = await slugOf(L1, comp1.id);
  ok(c1.public_slug === 'helsinki-freestyle-open' && c1.public_url === `${WEB}/helsinki-freestyle-open`, `the website gave ${c1.public_url}`);
  let r = await raw('helsinki-freestyle-open');
  let html = await r.text();
  ok(r.status === 200 && html.includes('<h1>Helsinki Freestyle Open</h1>'), 'competition page at /results/helsinki-freestyle-open');
  ok(html.includes(`href="/results/helsinki-freestyle-open/k1m"`) && html.includes(`href="/results/helsinki-freestyle-open/live"`), 'event and live links are short addresses too');
  r = await raw('helsinki-freestyle-open/k1m');
  ok(r.status === 200 && (await r.text()).includes('Men&#039;s kayak'), 'event page at /helsinki-freestyle-open/k1m');
  r = await raw('helsinki-freestyle-open/K1M?tab=start');
  ok(r.status === 301 && r.headers.get('location') === '/results/helsinki-freestyle-open/k1m?tab=start', 'upper-case event code redirects to lower case');
  r = await raw('helsinki-freestyle-open/live');
  ok(r.status === 200 && (await r.text()).includes('/results/api.php?a=live'), 'live page at /helsinki-freestyle-open/live');
  r = await raw(`index.php?p=competition&c=${comp1.id}`);
  ok(r.status === 301 && r.headers.get('location') === '/results/helsinki-freestyle-open', 'old id links redirect to the address');
  r = await raw(`index.php?p=event&c=${comp1.id}&e=${evId}&tab=start`);
  ok(r.status === 301 && r.headers.get('location') === '/results/helsinki-freestyle-open/k1m?tab=start', 'old event links redirect too');
  ok((await raw('no-such-competition')).status === 404 && (await raw('helsinki-freestyle-open/x9z')).status === 404, 'unknown addresses give 404');
  const homeHtml = (await pub.get('')).html;
  ok(homeHtml.includes('href="/results/helsinki-freestyle-open"'), 'front page links to the address');
  ok(homeHtml.includes('href="/results/assets/site.css'), 'styles load from any page depth');
  if (WEB_PLAIN) {
    const plain = await fetch(`${WEB_PLAIN}/index.php/helsinki-freestyle-open`);
    const ph = await plain.text();
    ok(plain.status === 200 && ph.includes('href="/results/index.php/helsinki-freestyle-open/k1m"'), 'without URL rewriting: /results/index.php/helsinki-freestyle-open');
    ok((await fetch(`${WEB_PLAIN}/index.php/helsinki-freestyle-open/k1m`)).status === 200, '…and /results/index.php/helsinki-freestyle-open/k1m');
  }

  step('Unique addresses between servers');
  const s2body = { name: 'Helsinki Freestyle Open', country_code: 'NOR', start_date: '2026-11-20', end_date: '2026-11-21', is_public: true, competition_type: 'international' };
  const taken = await L2.api('POST', '/competitions', { ...s2body, slug: 'helsinki-freestyle-open' });
  ok(taken.status === 422 && taken.data.errors.slug === 'validation.slugTaken', 'publishing with an address another server uses is refused…');
  ok(taken.data.slug_suggestion === 'helsinki-freestyle-open-2026', `…and a free one is suggested: ${taken.data.slug_suggestion}`);
  const auto = await L2.call('POST', '/competitions', s2body);
  ok(auto.slug === 'helsinki-freestyle-open-2026', 'an address made from the name takes the free one by itself');
  await L2.flush();
  const c2 = await slugOf(L2, auto.id);
  ok(c2.public_slug === 'helsinki-freestyle-open-2026', 'the website confirms it');
  ok((await (await raw('helsinki-freestyle-open-2026')).text()).includes('International'), "/helsinki-freestyle-open-2026 shows server 2's competition");
  ok((await (await raw('helsinki-freestyle-open')).text()).includes('Mixed'), "/helsinki-freestyle-open still shows server 1's");

  // Offline: the app can't ask the website, so it saves; the website makes the address unique when it gets the data.
  const offline = await L2.call('POST', '/competitions', { ...s2body, name: 'Offline Cup', is_public: false, slug: 'helsinki-freestyle-open' });
  const realCheck = L2.server.sync.checkSlug;
  L2.server.sync.checkSlug = async () => { throw new Error('offline'); };
  const pubOff = await L2.call('PUT', `/competitions/${offline.id}`, { ...offline, is_public: true, row_version: offline.row_version });
  L2.server.sync.checkSlug = realCheck;
  ok(pubOff.slug === 'helsinki-freestyle-open' && pubOff.is_public === 1, 'published while the website could not be asked');
  await L2.flush();
  const off2 = await slugOf(L2, offline.id);
  ok(off2.public_slug === 'helsinki-freestyle-open-2' && off2.slug === 'helsinki-freestyle-open', `the website still kept it unique: ${off2.public_slug} (the form shows both)`);
  ok(off2.public_url === `${WEB}/helsinki-freestyle-open-2`, 'the app shows the real public address');

  step('Changing an address');
  c1 = await slugOf(L1, comp1.id);
  const moved = await L1.call('PUT', `/competitions/${comp1.id}`, { ...c1, slug: 'hfo-2026', row_version: c1.row_version });
  ok(moved.slug === 'hfo-2026', 'owner changes the address in the app');
  await L1.flush();
  ok((await slugOf(L1, comp1.id)).public_url === `${WEB}/hfo-2026`, 'the website uses the new address');
  r = await raw('helsinki-freestyle-open/k1m');
  ok(r.status === 301 && r.headers.get('location') === '/results/hfo-2026/k1m', 'the old address (and its event pages) redirect to the new one');
  const free = await L2.api('PUT', `/competitions/${offline.id}`, { ...off2, slug: 'helsinki-freestyle-open', row_version: off2.row_version });
  ok(free.status === 200, 'the old address is free for others again');
  await L2.flush();
  ok((await slugOf(L2, offline.id)).public_slug === 'helsinki-freestyle-open', 'server 2 got it');
  ok((await (await raw('helsinki-freestyle-open')).text()).includes('Offline Cup'), 'it now leads to the new owner, not to server 1');
  const dup = await L2.api('PUT', `/competitions/${auto.id}`, { ...c2, slug: 'hfo-2026', row_version: c2.row_version });
  ok(dup.status === 422 && dup.data.errors.slug === 'validation.slugTaken', 'addresses stay unique: hfo-2026 is refused for server 2');
  const n = await (await fetch(`${WEB}/api.php?a=hello`)).json();
  ok(n.app === 'freestyleresults', 'website still answers');
  await L1.call('PUT', '/app-state/active-competition', { id: comp1.id });

  step('Isolation between servers');
  const e2 = (await pub.get(`index.php?p=competition&c=${comp2.id}`)).html;
  ok(e2.includes('Nordic Freestyle Championships') && e2.includes('International'), 'both competitions are public');
  const t2 = L2.server.sync.token();
  const hijack = await fetch(`${WEB}/api.php?a=sync`, { method: 'POST', headers: { Authorization: `Bearer ${t2}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: [{ outbox_id: 'h1', table: 'competition', op: 'upsert', row_version: 999, data: { ...compRow, name: 'HIJACKED', row_version: 999 } }] }) }).then((r) => r.json());
  ok(hijack.accepted.includes('h1'), "server 2 sends a row with server 1's competition id…");
  ok(!(await pub.get(`index.php?p=competition&c=${comp1.id}`)).html.includes('HIJACKED'), "…it lands in server 2's own namespace: server 1's page is unchanged");
  const people2 = (await L2.call('GET', '/website/people'));
  ok(people2.competitions.every((c) => c.id !== comp1.id || c.name === 'HIJACKED') && people2.people.every((p) => p.email !== OWNER),
    "server 2 sees only its own competitions and people");

  step('People: invite an admin from the local app');
  const ADMIN = 'media@hfo.example';
  const inv = await L1.call('POST', '/website/people', { email: ADMIN, role: 'admin', competition_id: comp1.id });
  ok(inv.people.some((p) => p.email === ADMIN && p.role === 'admin'), 'admin listed with access to Helsinki Freestyle Open');
  const badInv = await L1.api('POST', '/website/people', { email: 'x@y.z', role: 'admin', competition_id: comp2.id });
  ok(badInv.status === 422, "an owner can't give access to another server's competition");
  const am = lastMail(ADMIN, 'auth');
  ok(am.subject.includes('invited'), 'invitation email with a one-time link');
  const adminB = new Browser();
  await loginWith(adminB, am.link);
  const dash = await adminB.get('index.php?p=admin');
  ok(dash.html.includes('Helsinki Freestyle Open') && !dash.html.includes('Nordic Freestyle'), 'admin sees only the competition given to them');
  const s1 = L1.server.sync.get('server_id');
  const ap = await adminB.get(`index.php?p=admin_comp&s=${s1}&c=${comp1.id}`);
  ok(ap.status === 200 && !ap.html.includes('People with access'), 'admin edits the page but does not manage people');
  await adminB.post(`index.php?p=admin_comp&s=${s1}&c=${comp1.id}`, {
    csrf: adminB.csrf(ap.html), action: 'save', description: 'Watch from the bridge.', 'link_kind[0]': 'instagram', 'link_url[0]': 'https://instagram.com/hfo', show_live: '1'
  });
  const cp2 = await pub.get(`index.php?p=competition&c=${comp1.id}`);
  ok(cp2.html.includes('Watch from the bridge.') && cp2.html.includes('instagram.com/hfo'), 'description and social link on the public page');
  const s2 = L2.server.sync.get('server_id');
  const other = await adminB.get(`index.php?p=admin_comp&s=${s2}&c=${comp2.id}`);
  ok(other.status === 403, "admin can't open another server's competition");
  const noCsrf = await adminB.post(`index.php?p=admin_comp&s=${s1}&c=${comp1.id}`, { action: 'save', description: 'x' });
  ok(noCsrf.status === 400, 'forms without the CSRF token are refused');
  const site = await adminB.get('index.php?p=site_publishers');
  ok(site.status === 403, 'only the site owner opens Publishers & servers');

  step('Login with a one-time link');
  const lb = new Browser();
  const lp = await lb.get('index.php?p=login');
  await lb.post('index.php?p=login', { email: ADMIN });
  const lm = lastMail(ADMIN, 'auth');
  ok(lm.subject.startsWith('Your login link'), 'login link emailed');
  const scanned = await new Browser().get(lm.link);
  ok(scanned.html.includes('Log in as') || scanned.html.includes('Log in'), 'opening the link only shows a button (email scanners do not use it up)');
  await loginWith(lb, lm.link);
  ok((await lb.get('index.php?p=admin')).status === 200, 'logged in');
  await lb.post('index.php?p=login', { email: 'nobody@nowhere.example' });
  ok(!mails().some((m) => m.to === 'nobody@nowhere.example'), 'unknown emails get no link (and the page says the same)');
  ok(lp.status === 200, 'login page');

  step('Removing access');
  const target = inv.people.find((p) => p.email === ADMIN);
  await L1.call('DELETE', `/website/people/${target.user_id}?competition_id=${comp1.id}`);
  ok((await adminB.get(`index.php?p=admin_comp&s=${s1}&c=${comp1.id}`)).status === 403, 'access is gone at once');

  step('Send all data again, sending off, disconnect');
  const all = await L1.call('POST', '/website/send-all');
  ok(all.queued > 50, `${all.queued} rows queued again`);
  await L1.call('POST', '/website/enabled', { enabled: false });
  ok(await L1.server.sync.pushOnce() === false && (await L1.call('GET', '/website')).pending > 0, 'with sending off nothing is sent');
  await L1.call('POST', '/website/enabled', { enabled: true });
  await L1.flush();
  ok((await L1.call('GET', '/website')).pending === 0, 'sent after turning it on again');
  await L2.call('POST', '/website/disconnect');
  ok(!(await L2.call('GET', '/website')).connected, 'server 2 disconnected');
  const after = await fetch(`${WEB}/api.php?a=status`, { headers: { Authorization: `Bearer ${t2}` } });
  ok(after.status === 401, 'its old token no longer works');
  ok((await pub.get(`index.php?p=competition&c=${comp2.id}`)).status === 200, 'its results stay on the website');

  step('Background sending loop');
  L1.server.sync.start();
  await scoreRun(L1, g2.athletes[1].phase_entry_id, 1, 1);
  let pending = 1;
  for (let i = 0; i < 20 && pending; i++) { await sleep(500); pending = (await L1.call('GET', '/website')).pending; }
  ok(pending === 0, 'new scores are sent automatically within seconds');

  await L1.server.stop();
  await L2.server.stop();
  console.log(`\nAll ${passed} checks passed.`);
  process.exit(0);
})().catch((err) => {
  console.error('\n✗ FAILED:', err && err.stack || err);
  process.exit(1);
});
