// Judge tablet: move buttons → bonus window → review table → confirm.
// The tablet is one judge slot: judge.html?judge=2 (remembered on this tablet).
// Everything shown comes from GET /api/judge/<slot>/state; every change returns a fresh state.
import { loadLanguage, applyI18n, t } from '../i18n.js';
import { api } from '../api.js';
import { esc } from '../util.js';

const root = document.getElementById('jt');
const TINTS = ['#f6e7a1', '#ffffff', '#f6cfdc', '#cfe8c9', '#cddff6', '#ddd0f1'];   // groups in order
const DONE_MS = 3000;   // how long "Score confirmed" is shown

const S = {
  slot: null,
  state: null,      // GET /judge/<slot>/state
  modal: null,      // { move, side, bonuses: Set<bonus id>, id }
  adding: false,    // "Add move" from the review page
  doneUntil: 0,     // "Score confirmed" is shown until this time
  dnsUntil: 0,      // "Did not start" (set by the head judge) is shown until this time
  rerunUntil: 0,    // "Rerun" (set by the head judge) is shown until this time
  rerunRunId: null, // the run being made again
  busy: false
};

const icon = {
  check: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  small: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  arrow: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  back: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M15 6l-6 6 6 6"/></svg>',
  plus: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8"><path d="M12 5v14M5 12h14"/></svg>',
  undo: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
  full: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  exitFull: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>'
};

// UUID v4 for new moves. crypto.randomUUID needs https; getRandomValues works on the LAN too.
function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let alertTimer = null;
function showError(err) {
  const el = document.getElementById('alert');
  el.textContent = t(err?.key || err || 'error.server');
  el.hidden = false;
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// ---- Data helpers --------------------------------------------------------

const rules = () => S.state?.rules || { bonuses: [], moves: [], groups: [] };
const task = () => S.state?.task || null;
const moveById = (id) => rules().moves.find((m) => m.id === id);
const bonusById = (id) => rules().bonuses.find((b) => b.id === id);
const sheetMoves = () => task()?.sheet?.moves || [];
const total = () => task()?.sheet?.total ?? 0;

// Which sides of each move already count, for the L / R marks on the buttons.
function countedSides() {
  const done = {};
  for (const m of sheetMoves()) {
    if (m.is_counted) done[`${m.move_id}|${m.side || ''}`] = true;
  }
  return done;
}

// "Requires": pressing a bonus also selects the bonus it requires (Super Clean
// selects Clean), and the required bonus can't be taken off while a bonus that
// requires it is on – that one has to be taken off first.

// The bonus and every bonus it requires, directly or through another one.
function withRequired(bonusId) {
  const out = [];
  for (let id = bonusId; id && !out.includes(id); id = bonusById(id)?.requires_bonus_id) out.push(id);
  return out;
}

// A selected bonus that some other selected bonus requires: it stays on.
const isHeld = (chosen, bonusId) =>
  rules().bonuses.some((b) => b.id !== bonusId && chosen.has(b.id) && b.requires_bonus_id === bonusId);

// Bonus buttons of a move: all bonuses of the rule set in their order. A bonus the
// move doesn't allow is inactive, and so is one whose required bonus the move doesn't
// allow. Every other bonus can be pressed; `held` = on and required by another one.
function bonusButtons(move, chosen) {
  return rules().bonuses.map((b) => {
    const points = move.bonuses[b.id];
    const available = withRequired(b.id).every((id) => move.bonuses[id] !== undefined);
    const on = chosen.has(b.id);
    return { b, points, on, disabled: !available, held: on && isHeld(chosen, b.id) };
  });
}

// Pressing a bonus: on → off (unless another selected bonus requires it),
// off → on together with the bonuses it requires.
function toggled(chosen, bonusId) {
  const next = new Set(chosen);
  if (next.has(bonusId)) {
    if (!isHeld(next, bonusId)) next.delete(bonusId);
  } else {
    for (const id of withRequired(bonusId)) next.add(id);
  }
  return next;
}

// ---- Rendering -------------------------------------------------------------

function screen() {
  if (Date.now() < S.doneUntil) return 'done';
  if (Date.now() < S.dnsUntil) return 'dns';
  if (Date.now() < S.rerunUntil) return 'rerun';
  const tk = task();
  if (!tk) return 'waiting';
  if (S.adding || tk.screen === 'scoring') return 'scoring';
  return 'review';
}

function header(scr) {
  const tk = task();
  const waiting = scr === 'waiting';
  let left;
  if (((scr === 'done' || scr === 'dns') && !tk) || scr === 'rerun') {
    left = '<div></div>';
  } else if (waiting) {
    const key = !S.state?.competition ? 'judge.noCompetition'
      : S.state.not_judging ? 'judge.notJudging' : 'judge.waiting';
    left = `<div class="jt-wait">${esc(t(key, { n: S.slot }))}</div>`;
  } else {
    left = `<div class="jt-who">
      <div class="bib bib-sm"><small>${esc(t('hj.bib'))}</small><b>${esc(tk.athlete.bib)}</b></div>
      <div class="jt-name"><b>${esc(tk.athlete.last_name)}</b><span>${esc(tk.athlete.first_name)}</span></div>
    </div>`;
  }
  const showTotal = scr === 'scoring' || scr === 'review';
  let right = '';
  if (scr === 'scoring' || scr === 'waiting') {
    if (document.fullscreenEnabled) {
      const on = Boolean(document.fullscreenElement);
      right += `<button type="button" class="btn jt-full" data-act="full" aria-label="${esc(t(on ? 'judge.exitFullScreen' : 'judge.fullScreen'))}"
        title="${esc(t(on ? 'judge.exitFullScreen' : 'judge.fullScreen'))}">${on ? icon.exitFull : icon.full}</button>`;
    }
    if (scr === 'scoring') {
      right += S.adding
        ? `<button type="button" class="btn jt-head-btn" data-act="back-review">${icon.back}${esc(t('judge.backToReview'))}</button>`
        : `<button type="button" class="btn btn-primary jt-head-btn" data-act="review">${esc(t('judge.reviewScore'))}${icon.arrow}</button>`;
    }
  } else if (scr === 'review') {
    right = `<button type="button" class="btn btn-primary jt-head-btn" data-act="add">${icon.plus}${esc(t('judge.addMove'))}</button>`;
  }
  return `<header class="jt-header">
    ${left}
    <div class="jt-total"${showTotal ? '' : ' style="visibility: hidden"'}><span>${esc(t('judge.total'))}</span><b>${total()}</b></div>
    <div class="jt-right">${right}</div>
  </header>`;
}

const judgeLabel = () => `<span class="jt-judge">${esc(t('hj.judgeN', { n: S.slot }))}</span>`;

function scoringBody(scr) {
  const waiting = scr === 'waiting';
  const done = countedSides();
  const groups = rules().groups.map((g, gi) => `<section class="jt-group">${g.moves.map((id) => {
    const m = moveById(id);
    if (!m) return '';
    const marks = m.is_sided
      ? `${done[`${id}|L`] ? '<span class="mark">L</span>' : ''}${done[`${id}|R`] ? '<span class="mark">R</span>' : ''}`
      : (done[`${id}|`] ? `<span class="mark">${icon.small}</span>` : '');
    return `<button type="button" class="jt-move" data-act="move" data-id="${esc(id)}" style="background: ${TINTS[gi % TINTS.length]}"
      ${waiting ? 'disabled' : ''}><span class="lbl">${esc(m.short_label || m.name)}</span><span class="marks">${marks}</span></button>`;
  }).join('')}</section>`).join('');

  const recent = sheetMoves().slice().reverse().slice(0, 8).map((sm) => {
    const m = moveById(sm.move_id);
    const cls = sm.is_void ? ' void' : !sm.is_counted ? ' off' : '';
    return `<span class="jt-recent${cls}">${esc(m ? m.short_label || m.name : '?')}${sm.side ? ` ${esc(sm.side)}` : ''}<b>${sm.is_counted ? sm.points : '–'}</b></span>`;
  }).join('');
  const canUndo = !waiting && sheetMoves().length > 0;

  return `<main class="jt-moves${waiting ? ' is-waiting' : ''}">${groups}</main>
    <footer class="jt-footer">
      ${judgeLabel()}
      <div class="jt-recents">${recent}</div>
      <button type="button" class="btn" data-act="undo" ${canUndo ? '' : 'disabled'}>${icon.undo}${esc(t('judge.undoLast'))}</button>
    </footer>`;
}

function reviewBody() {
  const rows = sheetMoves().map((sm) => {
    const m = moveById(sm.move_id) || { name: '?', base_points: sm.base_points, is_sided: 0, bonuses: {} };
    const chosen = new Set(sm.bonuses);
    const off = !sm.is_counted;
    const tag = sm.is_void ? t('judge.removed') : off ? t('judge.lowerRepeat') : '';
    const side = (v) => `<button type="button" class="jt-side${sm.side === v ? ' on' : ''}" data-act="row-side" data-id="${esc(sm.id)}" data-side="${v}"
      aria-pressed="${sm.side === v}" aria-label="${esc(t(v === 'L' ? 'judge.left' : 'judge.right'))}">${v}</button>`;
    const bonuses = bonusButtons(m, chosen).map(({ b, points, on, disabled, held }) => `
      <button type="button" class="jt-rbonus${on ? ' on' : ''}${held ? ' held' : ''}" data-act="row-bonus" data-id="${esc(sm.id)}" data-bonus="${esc(b.id)}"
        ${disabled && !on ? 'disabled' : ''} ${held ? 'aria-disabled="true"' : ''} aria-pressed="${on}">
        <span>${esc(b.short_label || b.name)}</span>${on ? `<b>${points}</b>` : ''}</button>`).join('');
    return `<div class="jt-row${sm.is_void ? ' is-void' : ''}${off ? ' is-off' : ''}">
      <div class="jt-row-name"><b>${esc(m.name)}</b><span><span class="mono">${sm.base_points}</span>${tag ? `<span class="tag">${esc(tag)}</span>` : ''}</span></div>
      <div class="jt-row-sides">${m.is_sided ? side('L') + side('R') : ''}</div>
      <div class="jt-row-bonuses" style="grid-template-columns: repeat(${Math.max(1, rules().bonuses.length)}, minmax(0, 1fr))">${bonuses}</div>
      <span class="jt-row-pts">${sm.is_counted ? sm.points : '–'}</span>
      ${sm.is_void
        ? `<button type="button" class="btn jt-restore" data-act="row-void" data-id="${esc(sm.id)}" data-void="0">${esc(t('judge.restore'))}</button>`
        : `<button type="button" class="btn btn-delete" data-act="row-void" data-id="${esc(sm.id)}" data-void="1">${esc(t('judge.remove'))}</button>`}
    </div>`;
  }).join('');
  return `<main class="jt-review">
      ${rows ? `<div class="jt-table">${rows}</div>` : `<p class="jt-empty">${esc(t('judge.noMoves'))}</p>`}
    </main>
    <footer class="jt-footer">
      ${judgeLabel()}
      <div class="jt-recents"></div>
      <button type="button" class="btn btn-save btn-big" data-act="confirm">${icon.check}${esc(t('judge.confirmScore'))}</button>
    </footer>`;
}

function doneBody() {
  return `<main class="jt-done">
    <div class="jt-done-icon"><svg aria-hidden="true" width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
    <div class="jt-done-text">${esc(t('judge.scoreConfirmed'))}</div>
  </main>`;
}

function dnsBody() {
  return `<main class="jt-done">
    <div class="jt-done-icon dns"><svg aria-hidden="true" width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg></div>
    <div class="jt-done-text">${esc(t('judge.dnsTitle'))}</div>
    <div class="jt-done-sub">${esc(t('judge.dnsText'))}</div>
  </main>`;
}

// The head judge set the run to be made again: the athlete, and that the earlier moves are gone.
function rerunBody() {
  const tk = task();
  const who = tk && tk.run_id === S.rerunRunId
    ? `<div class="jt-rerun-who"><span class="jt-rerun-bib">${esc(tk.athlete.bib)}</span>${esc(t('judge.rerunWho', {
      last: tk.athlete.last_name, first: tk.athlete.first_name, run: tk.run_number ?? '' }))}</div>`
    : '';
  return `<main class="jt-done">
    <div class="jt-done-icon rerun"><svg aria-hidden="true" width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5"/></svg></div>
    <div class="jt-done-text">${esc(t('judge.rerunTitle'))}</div>
    ${who}
    <div class="jt-done-sub">${esc(t('judge.rerunText'))}</div>
  </main>`;
}

function modalHtml() {
  const md = S.modal;
  if (!md) return '';
  const m = md.move;
  const points = m.base_points + [...md.bonuses].reduce((s, id) => s + (m.bonuses[id] || 0), 0);
  const needSide = m.is_sided && !md.side;
  const side = (v, key) => `<button type="button" class="jt-mside${md.side === v ? ' on' : ''}" data-act="modal-side" data-side="${v}" aria-pressed="${md.side === v}">${esc(t(key))}</button>`;
  const bonuses = bonusButtons(m, md.bonuses).map(({ b, points: p, on, disabled, held }) => `
    <button type="button" class="jt-mbonus${on ? ' on' : ''}${held ? ' held' : ''}" data-act="modal-bonus" data-bonus="${esc(b.id)}"
      ${disabled ? 'disabled' : ''} ${held ? 'aria-disabled="true"' : ''} aria-pressed="${on}">
      <span>${on ? icon.check : ''}${esc(b.short_label || b.name)}</span><b>${p === undefined ? '–' : `+${p}`}</b></button>`).join('');
  return `<div class="jt-backdrop">
    <div class="jt-modal" role="dialog" aria-modal="true" aria-label="${esc(m.name)}">
      <div class="jt-modal-head"><b>${esc(m.name)}</b><span class="mono">${points}</span></div>
      ${m.is_sided ? `<div class="jt-msides">${side('L', 'judge.left')}${side('R', 'judge.right')}</div>` : ''}
      <div class="jt-mbonuses">${bonuses}</div>
      <div class="jt-modal-foot">
        <button type="button" class="btn jt-cancel" data-act="modal-cancel">${esc(t('common.cancel'))}</button>
        ${needSide
          ? `<button type="button" class="btn btn-ghost jt-add" disabled>${esc(t('judge.chooseSide'))}</button>`
          : `<button type="button" class="btn btn-save jt-add" data-act="modal-add">${esc(t('judge.addMove'))}</button>`}
      </div>
    </div>
  </div>`;
}

function renderPicker() {
  root.innerHTML = `<main class="jt-picker">
    <h1>${esc(t('judge.whichJudge'))}</h1>
    <div>${[1, 2, 3].map((n) => `<button type="button" class="btn btn-big" data-act="pick-slot" data-slot="${n}">${esc(t('hj.judgeN', { n }))}</button>`).join('')}</div>
  </main>`;
}

function render() {
  if (!S.slot) { renderPicker(); return; }
  if (!S.state) { root.innerHTML = ''; return; }
  const scr = screen();
  if (scr !== 'scoring') S.modal = null;
  let body;
  if (scr === 'done') body = doneBody();
  else if (scr === 'dns') body = dnsBody();
  else if (scr === 'rerun') body = rerunBody();
  else if (scr === 'review') body = reviewBody();
  else body = scoringBody(scr);
  root.innerHTML = header(scr) + body + modalHtml();
}

// ---- Actions ---------------------------------------------------------------

const base = () => `/judge/${S.slot}`;

async function refresh() {
  S.state = await api.get(`${base()}/state`);
  if (!task()) { S.adding = false; S.modal = null; }
}

const actions = {
  'pick-slot': async (el) => {
    S.slot = Number(el.dataset.slot);
    try { localStorage.setItem('fr.judgeSlot', String(S.slot)); } catch { /* not remembered */ }
    sayHello();
    await refresh();
  },
  move: (el) => {
    const move = moveById(el.dataset.id);
    if (move) S.modal = { move, side: null, bonuses: new Set(), id: newId() };
  },
  'modal-side': (el) => { S.modal.side = el.dataset.side; },
  'modal-bonus': (el) => { S.modal.bonuses = toggled(S.modal.bonuses, el.dataset.bonus); },
  'modal-cancel': () => { S.modal = null; },
  'modal-add': async () => {
    const md = S.modal;
    // The id stays the same if this has to be tried again, so a move is never added twice.
    S.state = await api.post(`${base()}/runs/${encodeURIComponent(task().run_id)}/moves`, {
      id: md.id, move_id: md.move.id, side: md.move.is_sided ? md.side : null,
      bonuses: [...md.bonuses], client_time: new Date().toISOString()
    });
    S.modal = null;
    S.adding = false;
  },
  undo: async () => {
    const last = sheetMoves()[sheetMoves().length - 1];
    if (last) S.state = await api.del(`${base()}/moves/${encodeURIComponent(last.id)}`);
  },
  review: async () => {
    S.state = await api.post(`${base()}/runs/${encodeURIComponent(task().run_id)}/review`);
  },
  add: () => { S.adding = true; },
  'back-review': () => { S.adding = false; },
  'row-side': async (el) => {
    S.state = await api.put(`${base()}/moves/${encodeURIComponent(el.dataset.id)}`, { side: el.dataset.side });
  },
  'row-bonus': async (el) => {
    const sm = sheetMoves().find((x) => x.id === el.dataset.id);
    const before = new Set(sm.bonuses);
    const next = toggled(before, el.dataset.bonus);
    if (next.size === before.size && [...next].every((id) => before.has(id))) return;   // held: nothing changes
    S.state = await api.put(`${base()}/moves/${encodeURIComponent(sm.id)}`, { bonuses: [...next] });
  },
  'row-void': async (el) => {
    S.state = await api.put(`${base()}/moves/${encodeURIComponent(el.dataset.id)}`, { is_void: el.dataset.void === '1' });
  },
  confirm: async () => {
    S.state = await api.post(`${base()}/runs/${encodeURIComponent(task().run_id)}/confirm`);
    S.adding = false;
    S.doneUntil = Date.now() + DONE_MS;
    setTimeout(render, DONE_MS + 20);
  },
  full: async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { /* the browser refused */ }
  }
};

root.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || S.busy) return;
  const act = actions[el.dataset.act];
  if (!act) return;
  S.busy = true;
  try {
    await act(el);
  } catch (err) {
    if (err.status === 404 || err.status === 409) {
      try { await refresh(); } catch { /* shown below */ }
      S.modal = null;
    }
    showError(err);
  } finally {
    S.busy = false;
    render();
  }
});

// ---- Live updates ----------------------------------------------------------

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    if (S.busy) { scheduleRefresh(); return; }
    try { await refresh(); } catch { /* the connection banner tells */ }
    render();
  }, 150);
}

let socket = null;
// Tells the server which judge this tablet is, so the head judge sees it as connected.
const sayHello = () => { if (socket && socket.connected && S.slot) socket.emit('judge:hello', { slot: S.slot }); };

function connectSocket() {
  const conn = document.getElementById('conn');
  // eslint-disable-next-line no-undef
  socket = io();
  socket.on('connect', () => { conn.hidden = true; sayHello(); if (S.slot) scheduleRefresh(); });
  socket.on('disconnect', () => { conn.textContent = t('status.disconnected'); conn.hidden = false; });
  // The head judge set DNS on the run this judge is scoring: show it for a moment, then move on.
  socket.on('judging:dns', ({ runId } = {}) => {
    if (!S.slot || !task() || task().run_id !== runId) { scheduleRefresh(); return; }
    S.modal = null;
    S.adding = false;
    S.dnsUntil = Date.now() + DONE_MS;
    render();
    setTimeout(render, DONE_MS + 20);
    scheduleRefresh();
  });
  // The head judge set a run to be made again: every judge of the phase scores it from the start.
  socket.on('judging:rerun', ({ runId, judgeCount } = {}) => {
    if (!S.slot || (judgeCount && S.slot > judgeCount)) { scheduleRefresh(); return; }
    S.modal = null;
    S.adding = false;
    S.doneUntil = 0;
    S.rerunRunId = runId;
    S.rerunUntil = Date.now() + DONE_MS;
    render();
    setTimeout(render, DONE_MS + 20);
    scheduleRefresh();
  });
  for (const ev of ['judging:current', 'judging:changed', 'judging:sheet-reopened', 'competition:active', 'events:changed']) {
    socket.on(ev, () => { if (S.slot) scheduleRefresh(); });
  }
}

function initialSlot() {
  const fromUrl = Number(new URLSearchParams(location.search).get('judge'));
  if ([1, 2, 3].includes(fromUrl)) {
    try { localStorage.setItem('fr.judgeSlot', String(fromUrl)); } catch { /* not remembered */ }
    return fromUrl;
  }
  try {
    const stored = Number(localStorage.getItem('fr.judgeSlot'));
    if ([1, 2, 3].includes(stored)) return stored;
  } catch { /* no storage */ }
  return null;
}

async function init() {
  let app = { language: 'en' };
  try { app = await api.get('/app-state'); } catch { /* the connection banner tells */ }
  await loadLanguage(app.language);
  applyI18n();
  S.slot = initialSlot();
  document.title = S.slot ? t('judge.pageTitleN', { n: S.slot }) : t('judge.pageTitle');
  document.addEventListener('fullscreenchange', render);
  if (S.slot) {
    try { await refresh(); } catch (err) { showError(err); }
  }
  connectSocket();
  render();
}

init();




