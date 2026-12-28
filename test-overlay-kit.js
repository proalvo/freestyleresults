// Test of the common overlay script (public/overlay-kit/overlay.js): lists (data-fr-each)
// and the bound elements after them, in a headless browser.
//
// A list is rebuilt when its items change. Elements after it in the same parent must still
// be updated on that render: e.g. the "Score" and "Q" headers after the run columns when a
// phase has another number of runs, and the page counter under the rows when the page changes
// (overlays/orange/leaderboard.html). Fixture page: test-fixtures/overlay-kit/lists.html.
//
//   PUPPETEER=<path to puppeteer or puppeteer-core> node --test test-overlay-kit.js
//                                         (uses /usr/bin/google-chrome; skipped without PUPPETEER)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PUPPETEER = process.env.PUPPETEER;
const puppeteer = PUPPETEER ? require(PUPPETEER) : null;
const browserTest = { skip: puppeteer ? false : 'set PUPPETEER to run the page tests' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Data with `runs` run columns, `athletes` rows and a qualifying cut or not.
function data({ runs, athletes, advance, label, phase }) {
  return {
    type: 'leaderboard',
    visible: true,
    label,
    phase: { name: phase, has_advance: advance },
    run_columns: Array.from({ length: runs }, (_, k) => ({ number: k + 1 })),
    rows: Array.from({ length: athletes }, (_, i) => ({
      name: `Athlete ${i + 1}`,
      total_text: String(1000 - i),
      runs: Array.from({ length: runs }, (_, k) => ({ score_text: `${i + 1}.${k + 1}` }))
    }))
  };
}

async function startServer() {
  const feed = { data: { visible: false } };
  const app = express();
  app.get('/api/overlay/leaderboard', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json(feed.data); });
  app.use('/fixtures', express.static(path.join(__dirname, 'test-fixtures', 'overlay-kit')));
  app.use(express.static(path.join(__dirname, 'public')));
  const server = http.createServer(app);
  const io = new Server(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    set(d) { feed.data = d; io.emit('results:changed', {}); },
    close: () => new Promise((r) => { io.close(); server.closeAllConnections(); r(); })
  };
}

test('lists: elements after a list are updated when the list changes', browserTest, async () => {
  const srv = await startServer();
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    srv.set(data({ runs: 3, athletes: 3, advance: true, label: 'Score', phase: 'Semi-final' }));
    await page.goto(`${srv.origin}/fixtures/lists.html?cycle=0`, { waitUntil: 'networkidle0' });
    await sleep(300);

    const read = () => page.evaluate(() => {
      const shown = (el) => Boolean(el) && !el.hidden;
      const cols = document.getElementById('cols');
      return {
        // the header cells in DOM order: list items between "Athlete" and "Score"
        cols: [...cols.children].filter((e) => e.tagName !== 'TEMPLATE' && shown(e)).map((e) => e.textContent.trim()),
        score: document.getElementById('score').textContent,
        q: shown(document.getElementById('q')),
        rows: [...document.querySelectorAll('.row')].map((r) => [
          r.querySelector('.name').textContent,
          [...r.querySelectorAll('.run')].map((x) => x.textContent).join(' '),
          r.querySelector('.total').textContent
        ].join(' | ')),
        page: document.getElementById('page').textContent,
        phase: document.getElementById('phase').textContent
      };
    });
    const change = async (d) => { srv.set(d); await sleep(450); return read(); };

    let v = await read();
    assert.deepEqual(v.cols, ['Athlete', 'Run 1', 'Run 2', 'Run 3', 'Score', 'Q']);
    assert.deepEqual(v.rows, ['Athlete 1 | 1.1 1.2 1.3 | 1000', 'Athlete 2 | 2.1 2.2 2.3 | 999']);
    assert.equal(v.page, '1–2 / 3');
    assert.equal(v.phase, 'Semi-final');

    // Fewer runs, no cut: "Score" and "Q" after the run columns, and the footer after the rows
    v = await change(data({ runs: 2, athletes: 4, advance: false, label: 'Points', phase: 'Final' }));
    assert.deepEqual(v.cols, ['Athlete', 'Run 1', 'Run 2', 'Points'], 'headers after the run columns updated');
    assert.equal(v.q, false, 'Q header hidden');
    assert.deepEqual(v.rows, ['Athlete 1 | 1.1 1.2 | 1000', 'Athlete 2 | 2.1 2.2 | 999']);
    assert.equal(v.page, '1–2 / 4', 'page counter after the rows updated');
    assert.equal(v.phase, 'Final', 'element after the footer updated');

    // No runs at all, then more runs than before
    v = await change(data({ runs: 0, athletes: 1, advance: true, label: 'Score', phase: 'Heat' }));
    assert.deepEqual(v.cols, ['Athlete', 'Score', 'Q']);
    assert.deepEqual(v.rows, ['Athlete 1 |  | 1000']);
    assert.equal(v.page, '1–1 / 1');
    assert.equal(v.phase, 'Heat');
    v = await change(data({ runs: 4, athletes: 5, advance: false, label: 'Total', phase: 'Semi-final 2' }));
    assert.deepEqual(v.cols, ['Athlete', 'Run 1', 'Run 2', 'Run 3', 'Run 4', 'Total']);
    assert.equal(v.q, false);
    assert.equal(v.page, '1–2 / 5');
    assert.equal(v.phase, 'Semi-final 2');

    // The same items again keep their elements (no rebuild), and the rest still updates
    const marked = await page.evaluate(() => { document.querySelector('.row').dataset.mark = '1'; return true; });
    assert.ok(marked);
    v = await change({ ...data({ runs: 4, athletes: 5, advance: true, label: 'Total', phase: 'Semi-final 3' }) });
    assert.equal(await page.evaluate(() => document.querySelector('.row').dataset.mark), '1', 'unchanged rows are kept');
    assert.equal(v.q, true);
    assert.equal(v.phase, 'Semi-final 3');

    // The list empties and refills: nothing is left behind or doubled
    v = await change({ ...data({ runs: 2, athletes: 0, advance: true, label: 'Score', phase: 'Empty' }), visible: false });
    assert.deepEqual(v.rows, []);
    assert.equal(v.phase, 'Empty');
    v = await change(data({ runs: 2, athletes: 3, advance: true, label: 'Score', phase: 'Back' }));
    assert.equal(v.rows.length, 2);
    assert.equal(await page.$$eval('#cols .col', (els) => els.length), 2, 'no doubled run columns');
    assert.equal(v.phase, 'Back');
    assert.deepEqual(errors, [], 'no errors on the page');
  } finally {
    await browser.close();
    await srv.close();
  }
});
