// Test of the Venue Display overlay package (overlays/venue): display.html (athlete on the
// water) and leaderboard.html (results of the phase), in a headless browser.
//
// The package is checked with the overlay catalogue's package reader (src/overlays.js) and
// served the way src/server.js serves packages (/overlays/<id>/…, /overlay-kit/…, Socket.io).
// GET /api/overlay/athlete and /api/overlay/leaderboard answer with data in the shape of
// src/api/overlay.js, and the test drives the pages through the same Socket.io messages the
// app sends (judging:changed, results:changed, overlay:clock).
//
//   node --test test-venue-display.js                       package check only
//   PUPPETEER=<path to puppeteer or puppeteer-core> node --test test-venue-display.js
//                                                            also the pages (/usr/bin/google-chrome)
//   SHOTS=<dir> …                                            also saves a screenshot of every state
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const PUPPETEER = process.env.PUPPETEER;
const puppeteer = PUPPETEER ? require(PUPPETEER) : null;
const browserTest = { skip: puppeteer ? false : 'set PUPPETEER to run the page tests' };
const { scanOverlays } = require('./src/overlays');

const ROOT = __dirname;
const SHOTS = process.env.SHOTS || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Data in the shape of src/api/overlay.js -------------------------------
const fmt = (n) => (n == null ? '' : Number(n).toFixed(2));
function base({ visible = false, ranking = 'sum2', advance = 5 } = {}) {
  return {
    type: 'athlete', visible,
    competition: { name: 'Helsinki Freestyle Open 2026', short_name: '', display_name: 'Helsinki Freestyle Open 2026' },
    event: { code: 'K1M', name: 'K1 Men' },
    phase: {
      id: 'p1', name: 'Semi-final', status: 'running', ranking, ranking_best: ranking === 'best', ranking_sum2: ranking === 'sum2',
      advance_count: advance, has_advance: Boolean(advance), complete: false
    },
    group: { number: 3, of: 3, run_number: 2, has_runs: true, run_in_progress: true }
  };
}
function onWater({ name = 'Tuomas Koskinen', bib = '14', club = 'Lahden Melojat', live = 1236.67, done = 1,
  standing = { rank: 15, score: 1104 }, ranking = 'sum2', run = 2 } = {}) {
  const [first, ...rest] = name.split(' ');
  return {
    ...base({ visible: true, ranking }),
    athlete: { bib, first_name: first, last_name: rest.join(' '), name, club, club_short: club, has_club: Boolean(club), position: 4, of: 5 },
    run: { number: run, status: 'judging', on_water: true, scored: false, score: null, score_text: '', live_score: live, live_score_text: fmt(live), judges: 3, judges_started: 3, judges_done: done, held: false },
    best: { has: Boolean(standing), score: standing ? standing.score : null, score_text: standing ? fmt(standing.score) : '', is_new: false },
    standing: standing
      ? { has: true, rank: standing.rank, rank_text: String(standing.rank), score: standing.score, score_text: fmt(standing.score) }
      : { has: false, rank: null, rank_text: '', score: null, score_text: '' }
  };
}
function scored(score, { rank = 3, total = 2340.67, isNew = true, ...rest } = {}) {
  const d = onWater(rest);
  d.run = { ...d.run, status: 'confirmed', on_water: false, scored: true, score, score_text: fmt(score), live_score: score, live_score_text: fmt(score), judges_done: 3 };
  d.best = { has: true, score, score_text: fmt(score), is_new: isNew };
  d.standing = { has: true, rank, rank_text: String(rank), score: total, score_text: fmt(total) };
  return d;
}

// Results of a phase in the shape of src/api/overlay.js leaderboard().
const ROSTER = [
  ['Tuomas Koskinen', 'Lahden Melojat'], ['Aino Virtanen', 'Helsingin Kanootti'], ['Eero Mäkelä', 'Tampereen Kanoottiklubi'],
  ['Maria-Magdaleena Hämäläinen-Kärkkäinen', 'Kanoottiklubi Vuoksenniskan Melojat ry'], ['Juho Laine', 'Vantaan Melojat'],
  ['Ville Heikkinen', 'Oulun Melojat'], ['Sanni Lehtonen', ''], ['Onni Järvinen', 'Turun Melojat'], ['Lauri Niemi', 'Lahden Melojat'],
  ['Elias Salo', 'Helsingin Kanootti'], ['Veeti Rantanen', 'Jyväskylän Kanoottiklubi'], ['Aleksi Peltonen', 'Porin Melojat'],
  ['Niko Kallio', 'Kuopion Kanoottiklubi'], ['Matias Lindholm', 'Espoon Melojat'], ['Leo Saarinen', 'Lahden Melojat'],
  ['Joonas Mattila', 'Tampereen Kanoottiklubi'], ['Arttu Hiltunen', 'Vantaan Melojat'], ['Oskari Kinnunen', 'Oulun Melojat']
];
function board({ athletes = 18, runs = 3, ranking = 'sum2', advance = 5, unranked = 2, onWaterAt = 9 } = {}) {
  const counted = ranking === 'sum2' ? 2 : 1;
  const rows = ROSTER.slice(0, athletes).map(([name, club], i) => {
    const ranked = i < athletes - unranked;
    const runList = Array.from({ length: runs }, (_, k) => {
      const on = i === onWaterAt && k === runs - 1;
      const done = ranked && !on;
      const score = done ? Math.round((1400 - i * 61.37 - ((k * 37 + i * 11) % 90)) * 100) / 100 : null;
      return { number: k + 1, scored: done, counted: false, on_water: on, score, score_text: done ? fmt(score) : '–' };
    });
    [...runList].filter((r) => r.scored).sort((a, b) => b.score - a.score).slice(0, counted).forEach((r) => { r.counted = true; });
    const total = ranked ? runList.filter((r) => r.counted).reduce((t, r) => t + r.score, 0) : null;
    const [first, ...rest] = name.split(' ');
    return {
      bib: String(100 + i * 7), first_name: first, last_name: rest.join(' '), name, club, club_short: club, has_club: Boolean(club),
      ranked, rank: ranked ? i + 1 : null, rank_text: ranked ? String(i + 1) : '', total, total_text: ranked ? fmt(total) : '–',
      on_water: i === onWaterAt, q: Boolean(advance) && ranked && i < advance, cut: Boolean(advance) && i === advance - 1, runs: runList
    };
  });
  const b = base({ visible: rows.length > 0, ranking, advance });
  return {
    ...b, type: 'leaderboard', run_columns: Array.from({ length: runs }, (_, k) => ({ number: k + 1 })), run_count: runs,
    rows, athlete_count: rows.length, q_count: rows.filter((r) => r.q).length
  };
}

// ---- Server ------------------------------------------------------------------
async function startServer() {
  const packages = scanOverlays([path.join(ROOT, 'overlays')]);
  const app = express();
  const feed = { athlete: base(), leaderboard: { ...base(), type: 'leaderboard' } };
  app.get('/api/overlay/:type', (req, res) => {
    if (!feed[req.params.type]) return res.status(404).json({ error: 'error.notFound' });
    res.set('Cache-Control', 'no-store');
    res.json(feed[req.params.type]);
  });
  app.use('/overlays/:pkg', (req, res, next) => {
    const pkg = packages.find((p) => p.id === req.params.pkg);
    if (!pkg || !pkg.valid) return res.status(404).type('text/plain').send('Overlay package not found');
    return express.static(pkg.dir, { dotfiles: 'deny', index: false, fallthrough: false })(req, res, (err) => {
      if (err && err.status) return res.status(err.status).send('Not found');
      return next(err);
    });
  });
  app.use(express.static(path.join(ROOT, 'public')));
  const server = http.createServer(app);
  const io = new Server(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    packages,
    set(data) { feed[data.type] = data; io.emit(data.type === 'leaderboard' ? 'results:changed' : 'judging:changed', { competitionId: 'c1' }); },
    clock(seconds, total = 45) { io.emit('overlay:clock', { seconds, total, running: true, source: 'test', received_at: new Date().toISOString() }); },
    close: () => new Promise((r) => { io.close(); server.closeAllConnections(); r(); })
  };
}

// ---- Package -----------------------------------------------------------------
test('package: the catalogue reads Venue Display as a valid package', () => {
  const pkg = scanOverlays([path.join(ROOT, 'overlays')]).find((p) => p.id === 'venue');
  assert.ok(pkg, 'found under overlays/');
  assert.deepEqual(pkg.errors, []);
  assert.equal(pkg.valid, true);
  assert.equal(pkg.name, 'Venue Display');
  assert.deepEqual(pkg.overlays.map((o) => [o.type, o.file]), [['athlete', 'display.html'], ['leaderboard', 'leaderboard.html']]);
  assert.deepEqual(pkg.warnings, [], 'no warnings');
  assert.equal(pkg.has_preview, true, 'preview.png for the catalogue');
  for (const f of fs.readFileSync(path.join(ROOT, 'overlays/venue/theme.css'), 'utf8').match(/fonts\/[\w.-]+\.woff2/g)) {
    assert.ok(fs.existsSync(path.join(ROOT, 'overlays/venue', f)), `${f} is bundled`);
  }
});

// ---- Page --------------------------------------------------------------------
test('page: idle, run, low time, stale clock, final score, hold, long names', browserTest, async () => {
  const srv = await startServer();
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|status of 404/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
    page.on('requestfailed', (r) => errors.push(`failed: ${r.url()}`));
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico$/.test(r.url())) errors.push(`${r.status()}: ${r.url()}`); });
    await page.setViewport({ width: 1920, height: 1080 });
    await page.goto(`${srv.origin}/overlays/venue/display.html`, { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);

    // Nothing visible is cut off: every text fits its box and the screen.
    const noOverflow = async (state) => {
      const over = await page.evaluate(() => [...document.querySelectorAll('.top .where, .name, .club, .big, .foot, .idle > *, .label')]
        .filter((el) => el.getClientRects().length)
        .map((el) => ({ el: el.className, text: el.textContent.trim().slice(0, 30), x: el.scrollWidth - el.clientWidth, right: el.getBoundingClientRect().right }))
        .filter((o) => o.x > 1 || o.right > window.innerWidth + 1));
      assert.deepEqual(over, [], `${state}: nothing cut off`);
    };
    const shot = async (name) => { await noOverflow(name); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
    const visible = (sel) => page.$eval(sel, (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden').catch(() => false);
    const text = (sel) => page.$eval(sel, (el) => el.innerText.replace(/\s+/g, ' ').trim());
    const color = (sel) => page.$eval(sel, (el) => getComputedStyle(el).color);
    const settle = () => sleep(450);

    // Between athletes
    await settle();
    assert.equal(await visible('.idle'), true, 'idle screen shown');
    assert.equal(await visible('.venue'), false);
    assert.match(await text('.idle'), /Helsinki Freestyle Open 2026 K1 Men · Semi-final Group 3 \/ 3/);
    assert.equal(await page.$eval('body', (b) => getComputedStyle(b).backgroundColor), 'rgb(0, 0, 0)', 'black background');
    assert.equal(await page.$eval('.idle .comp', (el) => getComputedStyle(el).fontFamily.includes('Venue Condensed')), true);
    assert.equal(await page.evaluate(() => document.fonts.check('800 100px "Venue Condensed"')), true, 'bundled font loaded');
    await shot('1-idle');

    // On the water, clock running
    srv.set(onWater());
    srv.clock(34);
    await settle();
    assert.equal(await visible('.venue'), true);
    assert.equal(await visible('.idle'), false);
    assert.equal(await text('.top .where'), 'K1 Men · Semi-final · Group 3 / 3');
    assert.equal(await text('.top .run'), 'Run 2');
    assert.equal(await text('.bib'), '14');
    assert.equal(await text('.name'), 'Tuomas Koskinen');
    assert.equal(await text('.club'), 'Lahden Melojat');
    assert.equal(await visible('.score .label'), false, 'no "Score" label');
    assert.equal(await visible('.time .label'), false, 'no "Time left" label');
    assert.equal(await page.$('.judges'), null, 'no "Judges ready"');
    const screenText = await text('.venue');
    for (const word of ['Score', 'Time left', 'Judges']) assert.ok(!screenText.includes(word), `"${word}" not on the screen during the run`);
    assert.equal(await text('.score .big span:first-child'), '1236.67');
    assert.equal(await text('.time .big:not([hidden])'), '34', 'seconds only');
    assert.equal(await visible('.rank'), false, 'no rank box during the run');
    assert.equal(await page.$eval('.bar', (el) => el.style.getPropertyValue('--vd-progress')), '75.6%');
    assert.equal(await text('.foot'), 'Rank 15 Total so far 1104.00 Top 5 qualify');
    const sizes = await page.evaluate(() => Object.fromEntries(['.name', '.score .big', '.time .big', '.foot', '.top'].map((s) => [s, parseFloat(getComputedStyle(document.querySelector(s)).fontSize)])));
    assert.ok(sizes['.score .big'] >= 340 && sizes['.time .big'] >= 380 && sizes['.name'] >= 180, `athlete, score and time big (${JSON.stringify(sizes)})`);
    assert.ok(sizes['.foot'] < sizes['.name'] / 2 && sizes['.top'] < sizes['.name'] / 2, 'ranking and earlier score smaller');
    await shot('2-run');

    // Live score goes up; the tabular digits keep the width
    const w1 = await page.$eval('.score .big span', (el) => el.getBoundingClientRect().width);
    srv.set(onWater({ live: 1111.11, done: 2 }));
    await settle();
    const w2 = await page.$eval('.score .big span', (el) => el.getBoundingClientRect().width);
    assert.ok(Math.abs(w1 - w2) < 2, `digits are tabular (${w1} vs ${w2})`);

    // The widest score: 4 digits and 2 decimals at full size, 5 digits made smaller
    srv.set(onWater({ live: 8888.88 }));
    await settle();
    assert.equal(await page.$eval('.score .big', (el) => parseFloat(el.style.fontSize)), 360, '4-digit score at full size');
    await noOverflow('8888.88');
    srv.set(onWater({ live: 18888.88 }));
    await settle();
    assert.ok(await page.$eval('.score .big', (el) => parseFloat(el.style.fontSize)) < 360, '5-digit score made smaller');
    await noOverflow('18888.88');
    srv.set(onWater({ live: 1111.11, done: 2 }));
    await settle();

    // A 60-second run starts at "60"; under 10 s a single digit
    srv.clock(60, 60);
    await settle();
    assert.equal(await text('.time .big:not([hidden])'), '60');
    assert.equal(await page.$eval('.bar', (el) => el.style.getPropertyValue('--vd-progress')), '100%');
    await noOverflow('60 s');

    // 10 s or less: red
    srv.clock(8, 60);
    await settle();
    assert.equal(await text('.time .big:not([hidden])'), '8');
    assert.equal(await page.$eval('.time', (el) => el.classList.contains('is-low')), true);
    assert.equal(await color('.time .big:not([hidden])'), 'rgb(255, 75, 62)');
    await shot('3-low-time');

    // No time for 5 s: "––"
    await sleep(5600);
    assert.equal(await text('.time .big:not([hidden])'), '––', 'stale clock shows ––');
    assert.equal(await page.$eval('.time', (el) => el.classList.contains('is-low')), false);

    // Accepted: final score in green, rank big, then held at least 5 s
    srv.set(scored(1287.33));
    await settle();
    assert.equal(await text('.score .big span:first-child'), '1287.33');
    assert.equal(await color('.score .big span'), 'rgb(61, 255, 125)', 'final score green');
    assert.equal(await visible('.tag'), true, 'New best tag');
    assert.equal(await text('.score .label'), 'Final score New best');
    assert.equal(await visible('.time'), false, 'no time after acceptance');
    assert.equal(await text('.rank .big'), '3');
    assert.equal(await text('.foot'), 'Total so far 2340.67 Top 5 qualify', 'rank is in the big box, not repeated');
    await shot('4-final');
    const shownAt = Date.now();
    srv.set(onWater({ name: 'Aino Virtanen', bib: '22', club: 'Helsingin Kanootti', live: 0, done: 0, standing: null, run: 1 }));
    await sleep(1500);
    assert.equal(await text('.name'), 'Tuomas Koskinen', 'accepted score still held after 1.5 s');
    await page.waitForFunction(() => document.querySelector('.name').textContent === 'Aino Virtanen', { timeout: 8000 });
    assert.ok(Date.now() - shownAt >= 4500, `next athlete after the hold (${Date.now() - shownAt} ms)`);
    await settle();
    assert.equal(await text('.foot'), 'No score yet in this phase Top 5 qualify');
    assert.equal(await text('.score .big span:first-child'), '0.00');
    assert.equal(await visible('.tag'), false);

    // Best score ranking, no club, no qualifying
    const d = onWater({ club: '', ranking: 'best', standing: { rank: 1, score: 1320.5 } });
    d.phase.has_advance = false; d.phase.advance_count = null;
    srv.set(d);
    await settle();
    assert.equal(await text('.foot'), 'Rank 1 Best so far 1320.50');
    assert.equal(await visible('.club'), false);

    // A longer name is made smaller to fit its line
    srv.set(onWater({ name: 'Maria-Magdaleena Hämäläinen', bib: '108', club: 'Kanoottiklubi Vuoksenniskan Melojat ry' }));
    await settle();
    const measure = () => page.evaluate(() => ['.name', '.club'].map((s) => {
      const el = document.querySelector(s);
      return { s, text: el.textContent, size: parseFloat(el.style.fontSize), over: el.scrollWidth - el.clientWidth };
    }));
    let fit = await measure();
    for (const f of fit) assert.ok(f.over <= 1, `${f.s} fits (${f.size}px, ${f.over}px over)`);
    assert.equal(fit[0].text, 'Maria-Magdaleena Hämäläinen', 'full name kept while it fits');
    assert.ok(fit[0].size < 190 && fit[0].size >= 104, `name made smaller (${fit[0].size}px)`);
    assert.ok(fit[1].size <= 80, `club fits (${fit[1].size}px)`);
    assert.equal(await text('.bib'), '108');

    // A name too long even at the smallest size: initials and the last name
    srv.set(onWater({ name: 'Maria-Magdaleena Hämäläinen-Kärkkäinen', bib: '108', club: 'Kanoottiklubi Vuoksenniskan Melojat ry' }));
    await settle();
    for (const s of [30, 29, 28]) { srv.clock(s); await sleep(400); }   // updates every second keep it the same
    fit = await measure();
    assert.equal(fit[0].text, 'M.-M. Hämäläinen-Kärkkäinen');
    assert.ok(fit[0].over <= 1 && fit[0].size >= 72, `short name fits (${fit[0].size}px)`);
    await shot('5-long-name');
    // A short name gets the full size back
    srv.set(onWater());
    await settle();
    assert.equal(await page.$eval('.name', (el) => parseFloat(el.style.fontSize)), 190);

    // Back to nobody on the water
    srv.set(base());
    await settle();
    assert.equal(await visible('.idle'), true);
    await noOverflow('idle again');

    // Other screen shapes: scaled, nothing cut off, black around
    for (const [w, h] of [[1280, 720], [1024, 768], [3840, 2160]]) {
      srv.set(onWater()); srv.clock(30);
      await page.setViewport({ width: w, height: h });
      await settle();
      const box = await page.$eval('.venue', (el) => el.getBoundingClientRect().toJSON());
      assert.ok(box.right <= w + 1 && box.bottom <= h + 1 && box.left >= -1 && box.top >= -1, `${w}×${h}: inside the screen`);
      assert.ok(Math.abs(box.left - (w - box.right)) <= 2 && Math.abs(box.top - (h - box.bottom)) <= 2, `${w}×${h}: centred`);
      await noOverflow(`${w}×${h}`);
      if (w === 1024) await shot('6-4x3');
    }
    assert.deepEqual(errors, [], 'no errors on the page');
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('leaderboard: whole screen, 8 per page, runs, cut and Q, paging, other phases', browserTest, async () => {
  const srv = await startServer();
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|status of 404/.test(m.text() + (m.location().url || ''))) errors.push(m.text()); });
    page.on('requestfailed', (r) => errors.push(`failed: ${r.url()}`));
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico$/.test(r.url())) errors.push(`${r.status()}: ${r.url()}`); });
    await page.setViewport({ width: 1920, height: 1080 });
    const open = async (query = '') => {
      await page.goto(`${srv.origin}/overlays/venue/leaderboard.html${query}`, { waitUntil: 'networkidle0' });
      await page.evaluate(() => document.fonts.ready);
      await sleep(450);
    };
    const settle = () => sleep(450);
    const visible = (sel) => page.$eval(sel, (el) => el.getClientRects().length > 0).catch(() => false);
    const text = (sel) => page.$eval(sel, (el) => el.innerText.replace(/\s+/g, ' ').trim());
    const rows = () => page.$$eval('.board .row', (els) => els.map((el) => ({
      rank: el.querySelector('.lb-rank').textContent, bib: el.querySelector('.lb-bib').textContent,
      name: el.querySelector('.lb-name').textContent, total: el.querySelector('.lb-total').textContent,
      runs: [...el.querySelectorAll('.lb-run')].map((r) => ({ text: r.textContent, counted: r.classList.contains('is-counted'), color: getComputedStyle(r).color })),
      q: Boolean(el.querySelector('.lb-q') && el.querySelector('.lb-q').getClientRects().length),
      cut: el.classList.contains('is-cut'), water: el.classList.contains('is-on-water'),
      top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom
    })));
    const noOverflow = async (state) => {
      const over = await page.evaluate(() => [...document.querySelectorAll('.top .where, .top .info, .cols > *, .row > *, .row .lb-name, .row .lb-club, .idle > *')]
        .filter((el) => el.getClientRects().length)
        .map((el) => ({ el: el.className, text: el.textContent.trim().slice(0, 30), x: el.scrollWidth - el.clientWidth, right: el.getBoundingClientRect().right }))
        .filter((o) => o.x > 1 || o.right > window.innerWidth + 1));
      assert.deepEqual(over, [], `${state}: nothing cut off`);
    };
    const shot = async (name) => { await noOverflow(name); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

    // No results yet
    await open('?cycle=0');
    assert.equal(await visible('.idle'), true);
    assert.equal(await visible('.board'), false);
    assert.match(await text('.idle'), /Helsinki Freestyle Open 2026 K1 Men · Semi-final Results will be shown here/);
    await shot('l0-idle');

    // Semi-final, best 2 scores added, 3 runs, top 5 qualify, 18 athletes
    srv.set(board());
    await settle();
    assert.equal(await visible('.board'), true);
    assert.equal(await text('.top .where'), 'K1 Men · Semi-final');
    assert.equal(await text('.top .info'), 'Best 2 scores added · Top 5 qualify 1–8 / 18 Live');
    assert.equal(await text('.cols'), 'Rank Bib Athlete Run 1 Run 2 Run 3 Score Q');
    let r = await rows();
    assert.equal(r.length, 8, '8 athletes per page');
    assert.deepEqual(r.map((x) => x.rank), ['1', '2', '3', '4', '5', '6', '7', '8']);
    assert.equal(r[0].name, 'Tuomas Koskinen');
    assert.equal(r[0].bib, '100');
    assert.deepEqual(r.map((x) => x.q), [true, true, true, true, true, false, false, false], 'Q for the top 5');
    assert.deepEqual(r.map((x) => x.cut), [false, false, false, false, true, false, false, false], 'cut line under 5th');
    assert.equal(await page.$eval('.row.is-cut', (el) => getComputedStyle(el).borderBottomColor), 'rgb(61, 255, 125)');
    for (const row of r) {
      assert.equal(row.runs.length, 3);
      assert.equal(row.runs.filter((x) => x.counted).length, 2, 'two runs count');
      for (const run of row.runs) assert.equal(run.color, run.counted ? 'rgb(255, 255, 255)' : 'rgb(143, 152, 165)', 'counted white, others grey');
    }
    // Whole screen: rows reach the bottom, text big
    assert.ok(r[0].top < 200 && r[7].bottom > 1020 && r[7].bottom <= 1060, `rows fill the screen (${r[0].top}–${r[7].bottom})`);
    const sizes = await page.evaluate(() => Object.fromEntries(['.row .lb-name', '.row .lb-total', '.row .lb-rank', '.row .lb-run', '.row .lb-club'].map((sel) => [sel, parseFloat(getComputedStyle(document.querySelector(sel)).fontSize)])));
    assert.ok(sizes['.row .lb-total'] >= 70 && sizes['.row .lb-rank'] >= 70 && sizes['.row .lb-run'] >= 54 && sizes['.row .lb-club'] >= 28, JSON.stringify(sizes));
    // A long name and club are made smaller to fit
    const long = await page.$$eval('.row', (els) => {
      const el = els[3];
      return ['.lb-name', '.lb-club'].map((q) => { const e = el.querySelector(q); return { size: parseFloat(e.style.fontSize || getComputedStyle(e).fontSize), over: e.scrollWidth - e.clientWidth }; });
    });
    assert.ok(long[0].over <= 1 && long[1].over <= 1, `long name fits ${JSON.stringify(long)}`);
    assert.ok(long[0].size < 66, `long name made smaller ${JSON.stringify(long)}`);
    assert.equal(await page.$$eval('.row', (els) => els[3].querySelector('.lb-name').textContent), 'M.-M. Hämäläinen-Kärkkäinen', 'too long: initials and last name');
    assert.equal(await page.$$eval('.row', (els) => els[2].querySelector('.lb-name').textContent), 'Eero Mäkelä', 'others in full');
    assert.equal(r[0].runs.length && (await page.$$eval('.row', (els) => parseFloat(els[0].querySelector('.lb-name').style.fontSize))), 66, 'short name full size');
    await shot('l1-page1');

    // Page 2: the athlete on the water is highlighted; the run on the water shows "–"
    await open('?page=2');
    r = await rows();
    assert.deepEqual(r.map((x) => x.rank), ['9', '10', '11', '12', '13', '14', '15', '16']);
    assert.equal(await text('.top .page'), '9–16 / 18');
    const w = r.find((x) => x.water);
    assert.equal(w && w.name, 'Elias Salo', 'on the water highlighted');
    assert.equal(w.runs[2].text, '–');
    assert.equal(await page.$eval('.row.is-on-water', (el) => getComputedStyle(el).boxShadow.includes('rgb(255, 214, 10)')), true);
    assert.deepEqual(r.map((x) => x.q), Array(8).fill(false));
    await shot('l2-page2');

    // Page 3: the athletes without a score have no rank and "–"
    await open('?page=3');
    r = await rows();
    assert.equal(r.length, 2);
    assert.deepEqual(r.map((x) => [x.rank, x.total]), [['', '–'], ['', '–']]);
    assert.deepEqual(r[0].runs.map((x) => x.text), ['–', '–', '–']);
    await noOverflow('page 3');

    // The pages change by themselves
    await open('?cycle=2');
    assert.equal(await text('.top .page'), '1–8 / 18');
    await page.waitForFunction(() => document.querySelector('.top .page').textContent === '9–16 / 18', { timeout: 4000 });
    await page.waitForFunction(() => document.querySelector('.top .page').textContent === '17–18 / 18', { timeout: 4000 });
    await page.waitForFunction(() => document.querySelector('.top .page').textContent === '1–8 / 18', { timeout: 4000 });

    // A new score comes in: the list is updated without reloading the page
    const changed = board();
    changed.rows[0].total_text = '2999.99';
    srv.set(changed);
    await page.waitForFunction(() => document.querySelector('.row .lb-total').textContent === '2999.99', { timeout: 3000 });

    // Final: best score, 2 runs, no one advances – no Q column, no cut line, no paging with 6 athletes
    await open('?cycle=0');
    const fin = board({ athletes: 6, runs: 2, ranking: 'best', advance: null, unranked: 0, onWaterAt: -1 });
    fin.phase.name = 'Final'; fin.phase.complete = true;
    srv.set(fin);
    await settle();
    assert.equal(await text('.top .where'), 'K1 Men · Final');
    assert.equal(await text('.top .info'), 'Best score', 'no Live, no qualify, no page');
    assert.equal(await text('.cols'), 'Rank Bib Athlete Run 1 Run 2 Score');
    r = await rows();
    assert.equal(r.length, 6);
    assert.ok(r.every((x) => !x.q && !x.cut));
    assert.equal(await page.$$eval('.row .lb-q-cell', (els) => els.filter((e) => e.getClientRects().length).length), 0);
    assert.ok(r.every((x) => x.runs.filter((y) => y.counted).length === 1), 'one run counts');
    assert.ok(r[5].bottom > 1000 && r[5].bottom <= 1080 && r[0].bottom - r[0].top > 130, `6 athletes fill the screen (${r[0].bottom - r[0].top} px rows, last ends ${r[5].bottom})`);
    await shot('l3-final');

    // 4 and 5 runs: the run columns get narrower, names keep their room, nothing cut off
    for (const [runs, minName] of [[4, 400], [5, 360]]) {
      await open('?cycle=0');
      srv.set(board({ runs }));
      await settle();
      assert.equal(await text('.cols'), `Rank Bib Athlete ${Array.from({ length: runs }, (_, k) => `Run ${k + 1}`).join(' ')} Score Q`);
      const nameCol = await page.$eval('.row .lb-who', (el) => el.getBoundingClientRect().width);
      assert.ok(nameCol >= minName, `${runs} runs: name column ${nameCol}px`);
      const full = await page.$$eval('.row .lb-name', (els) => els.filter((e) => e.style.fontSize === '66px').length);
      assert.ok(full >= 6, `${runs} runs: most names at full size (${full} of 8)`);
      await noOverflow(`${runs} runs`);
      if (runs === 4) await shot('l4-four-runs');
    }

    // Back to nothing
    srv.set({ ...base(), type: 'leaderboard', visible: false, rows: [] });
    await settle();
    assert.equal(await visible('.idle'), true);

    // Other screen shapes: scaled, centred, nothing cut off
    srv.set(board());
    for (const [wd, ht] of [[1280, 720], [1024, 768], [3840, 2160]]) {
      await page.setViewport({ width: wd, height: ht });
      await settle();
      const box = await page.$eval('.board', (el) => el.getBoundingClientRect().toJSON());
      assert.ok(box.right <= wd + 1 && box.bottom <= ht + 1 && box.left >= -1 && box.top >= -1, `${wd}×${ht}: inside the screen`);
      assert.ok(Math.abs(box.left - (wd - box.right)) <= 2 && Math.abs(box.top - (ht - box.bottom)) <= 2, `${wd}×${ht}: centred`);
      await noOverflow(`${wd}×${ht}`);
    }
    assert.deepEqual(errors, [], 'no errors on the page');
  } finally {
    await browser.close();
    await srv.close();
  }
});
