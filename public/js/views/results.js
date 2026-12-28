// Results: a phase's ranking with "Q" (who advances), group sizes and advancing
// the qualified athletes to the next phase.
//   #/results            the first event, its current phase
//   #/results/<phaseId>  a phase
// Each row has a Moves button that opens the athlete's score details under the row:
// the highest scoring move of the phase and every run's moves as mean values
// (GET /api/results/phases/:id/score-details, src/score-details.js).
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast } from '../util.js';
import { needCompetition } from './athletes.js';
import { openPrintDialog } from '../print-dialog.js';

const SIZES = [2, 3, 4, 5, 6, 7, 8, 9, 10];
const errorBox = (err) => `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
const dash = '<span class="muted">–</span>';
const icon = {
  print: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/></svg>',
  arrow: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  down: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  up: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  check: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
};

let lastEventId = null;   // keeps the picked event and phase while moving around the app
let lastPhaseId = null;
// Table order: 'rank' (ranking) or 'start' (running order, by group). Remembered on this computer.
let order = 'rank';
try { if (localStorage.getItem('fr.resultsOrder') === 'start') order = 'start'; } catch { /* default */ }
// Athletes (phase entry ids) whose score details are open, in the phase `openPhaseId`.
// Kept while the page refreshes with new scores.
let openPhaseId = null;
const openRows = new Set();

// The phase to open for an event: the one in progress, else the first not yet complete, else the last held.
function defaultPhase(event) {
  const held = event.phases.filter((p) => p.status !== 'skipped');
  return held.find((p) => p.has_runs && !p.complete) ||
    held.find((p) => p.has_start_list && !p.complete) ||
    held.filter((p) => p.has_start_list).pop() || held[0] || null;
}

// Groups of the next phase as the advance will make them: worst first, best last.
function previewGroups(rows, size) {
  const list = rows.filter((r) => r.q).slice().reverse();
  if (!list.length) return [];
  const count = Math.ceil(list.length / size);
  const base = Math.floor(list.length / count);
  const extra = list.length % count;
  const out = [];
  let at = 0;
  for (let g = 0; g < count; g++) {
    const n = base + (g >= count - extra ? 1 : 0);
    out.push(list.slice(at, at + n));
    at += n;
  }
  return out;
}

function groupsText(sizes) {
  if (!sizes.length) return t('results.noGroups');
  return sizes.every((n) => n === sizes[0])
    ? t(sizes.length === 1 ? 'results.oneGroupOf' : 'results.groupsOf', { g: sizes.length, n: sizes[0] })
    : t('results.groupsMixed', { g: sizes.length, list: sizes.join(', ') });
}

function sizeSelect(id, value, { allowImport = false, disabled = false, label }) {
  const opts = [
    ...(allowImport ? [`<option value=""${value == null ? ' selected' : ''}>${esc(t('results.fromImport'))}</option>`] : []),
    ...SIZES.map((n) => `<option value="${n}"${Number(value) === n ? ' selected' : ''}>${n}</option>`)
  ].join('');
  return `<select id="${id}" class="results-size" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}>${opts}</select>`;
}

export async function render(ctx, phaseId) {
  const { el } = ctx;
  if (needCompetition(ctx, 'menu.results')) return;

  let events;
  try {
    ({ items: events } = await api.get('/results/events'));
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  if (!events.length) {
    el.innerHTML = `<div class="page-head"><h1>${esc(t('menu.results'))}</h1></div><p class="muted">${esc(t('results.noEvents'))}</p>`;
    return;
  }

  let event = phaseId ? events.find((e) => e.phases.some((p) => p.id === phaseId)) : null;
  if (!event) event = events.find((e) => e.id === lastEventId) || events[0];
  lastEventId = event.id;
  const wanted = phaseId || lastPhaseId;
  const phase = (wanted && event.phases.find((p) => p.id === wanted && p.status !== 'skipped')) || defaultPhase(event);
  lastPhaseId = phase ? phase.id : null;

  let d = null;
  let details = null;
  if (phase && phase.status !== 'skipped') {
    try {
      d = await api.get(`/results/phases/${encodeURIComponent(phase.id)}`);
      if (openPhaseId !== phase.id) { openPhaseId = phase.id; openRows.clear(); }
      const ids = d.rows.map((r) => r.phase_entry_id).filter((id) => openRows.has(id));
      if (ids.length) {
        details = await api.get(`/results/phases/${encodeURIComponent(phase.id)}/score-details?entry=${ids.map(encodeURIComponent).join(',')}`);
      }
    } catch (err) {
      el.innerHTML = errorBox(err);
      return;
    }
  }
  // Keeps the keyboard focus on the button that was pressed when the page is drawn again.
  const focused = document.activeElement && el.contains(document.activeElement) && document.activeElement.dataset
    ? (document.activeElement.dataset.details ? `[data-details="${CSS.escape(document.activeElement.dataset.details)}"]`
      : document.activeElement.id ? `#${CSS.escape(document.activeElement.id)}` : null)
    : null;

  const tabs = event.phases.map((p) => {
    const status = p.status === 'skipped' ? 'skipped'
      : p.complete ? 'finished' : p.has_runs ? 'running' : p.has_start_list ? 'ready' : 'pending';
    return `<button type="button" class="${phase && p.id === phase.id ? 'active' : ''}" data-phase="${esc(p.id)}"
        ${p.status === 'skipped' ? 'disabled' : ''} aria-current="${phase && p.id === phase.id ? 'page' : 'false'}">
      ${esc(p.name)} <span class="badge badge-ph-${status === 'ready' ? 'pending' : status}">${esc(t(`results.phaseStatus.${status}`))}</span></button>`;
  }).join('');

  el.innerHTML = `
    <div class="results">
      <div class="page-head">
        <h1>${esc(t('menu.results'))}</h1>
        <label class="results-event">${esc(t('results.event'))}
          <select id="r-event">${events.map((e) => `<option value="${esc(e.id)}"${e.id === event.id ? ' selected' : ''}>${esc(e.code)} · ${esc(e.name)}</option>`).join('')}</select>
        </label>
        <button type="button" class="btn btn-primary results-print" id="r-print">${icon.print}${esc(t('print.button'))}</button>
      </div>
      <nav class="tabs" aria-label="${esc(t('results.phases'))}">${tabs}</nav>
      ${d ? phaseHtml(d, details) : `<p class="muted">${esc(t('results.noPhase'))}</p>`}
    </div>`;

  wire(ctx, event, d);
  if (focused) {
    // Expand all / Collapse all turn disabled after use: the focus moves to the other one.
    const other = { '#r-open-all': '#r-close-all', '#r-close-all': '#r-open-all' }[focused];
    const target = el.querySelector(focused);
    (target && !target.disabled ? target : other && el.querySelector(other))?.focus();
  }
}

// ---- Score details ----------------------------------------------------------
const fmt2 = (n) => (n == null ? '–' : Number(n).toFixed(2));
const sideText = (side) => (side ? ` ${t(`details.side${side}`)}` : '');

// Filled dot per judge who gave it, hollow for the others; read out as "2 of 3 judges".
function dots(n, of) {
  const list = Array.from({ length: of }, (_, i) => `<span class="sd-dot${i < n ? '' : ' off'}"></span>`).join('');
  return `<span class="sd-dots" role="img" aria-label="${esc(t('details.judgesOf', { n, of }))}">${list}</span>`;
}

function bestMoveHtml(b, of) {
  if (!b) {
    return `<section class="sd-best" aria-label="${esc(t('details.bestTitle'))}">
      <div class="sd-field"><span class="sd-label">${esc(t('details.bestTitle'))}</span><span class="sd-value">–</span></div>
      <p class="note">${esc(t('details.noBest'))}</p></section>`;
  }
  const chips = b.bonuses.map((x) => `<span class="sd-chip">+ ${esc(x.name)}</span>`).join('');
  const sum = [String(b.base_points), ...b.bonuses.map((x) => `${x.name} ${x.points}`)].join(' + ');
  return `<section class="sd-best" aria-label="${esc(t('details.bestTitle'))}">
    <div class="sd-field"><span class="sd-label">${esc(t('details.bestTitle'))}</span>
      <span class="sd-move" title="${esc(b.full_name)}">${esc(b.name)}${esc(sideText(b.side))} ${chips}</span></div>
    <div class="sd-field"><span class="sd-label">${esc(t('details.points'))}</span><span class="sd-points">${b.points}</span></div>
    <div class="sd-field"><span class="sd-label">${esc(t('details.run'))}</span><b>${esc(t('results.runN', { n: b.run_number }))}</b></div>
    <div class="sd-field"><span class="sd-label">${esc(t('details.givenBy'))}</span>
      <span>${dots(b.judges, of)} <b>${esc(t('details.judgesOf', { n: b.judges, of }))}</b></span></div>
    <p class="sd-explain">${esc(t(b.judges > 1 ? 'details.bestExplainMany' : 'details.bestExplain', { sum }))}${b.mean_in_run != null
      ? ` ${esc(t('details.bestInRun', { run: b.run_number, mean: fmt2(b.mean_in_run), points: b.points, of }))}` : ''}</p>
  </section>`;
}

function runCardHtml(run, of) {
  const tags = [
    run.state === 'dns' ? `<span class="sd-tag sd-tag-dns">${esc(t('results.dns'))}</span>` : '',
    run.state === 'provisional' ? `<span class="sd-tag sd-tag-live">${esc(t('details.provisional'))}</span>` : '',
    run.rerun ? `<span class="sd-tag sd-tag-rerun">${esc(t('details.rerun'))}</span>` : '',
    run.counted ? `<span class="sd-tag sd-tag-counted">${esc(t('details.counted'))}</span>` : '',
    !run.counted && run.state !== 'provisional' ? `<span class="small muted">${esc(t('details.notCounted'))}</span>` : ''
  ].join('');
  let body;
  if (run.state === 'dns') {
    body = `<p class="sd-empty">${esc(t('details.dnsText'))}</p>`;
  } else if (!run.moves.length) {
    body = `<p class="sd-empty">${esc(t(run.state === 'provisional' ? 'details.noMovesYet' : 'details.noMoves'))}</p>`;
  } else {
    const rows = run.moves.map((m) => `<tr>
        <td><span class="sd-name" title="${esc(m.full_name)}">${esc(m.name)}${esc(sideText(m.side))}${m.attempts > 1
          ? ` <span class="sd-chip" title="${esc(t('details.attemptsTitle', { n: m.attempts }))}">×${m.attempts}</span>` : ''}</span>
          ${m.bonuses.length ? `<span class="sd-bonuses">${m.bonuses.map((b) => `<span class="sd-chip">${esc(b.name)} ${b.judges}/${of}</span>`).join('')}</span>` : ''}</td>
        <td>${dots(m.judges, of)}</td>
        <td class="num">${fmt2(m.mean)}</td>
      </tr>`).join('');
    body = `<table class="sd-table">
      <thead><tr><th scope="col">${esc(t('details.move'))}</th><th scope="col">${esc(t('details.judges'))}</th><th scope="col" class="num">${esc(t('details.mean'))}</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="2">${esc(t(run.state === 'provisional' ? 'details.soFar' : 'details.runScore'))}</td><td class="num">${fmt2(run.score)}</td></tr></tfoot>
    </table>`;
  }
  return `<section class="sd-run${run.counted ? ' is-counted' : ''}${run.state === 'provisional' ? ' is-live' : ''}" aria-label="${esc(t('results.runN', { n: run.number }))}">
    <div class="sd-run-head"><h3>${esc(t('results.runN', { n: run.number }))}</h3><span class="sd-tags">${tags}</span></div>
    ${body}
  </section>`;
}

function detailsHtml(info, of) {
  if (!info) return `<p class="muted">${esc(t('common.loading'))}</p>`;
  return `${bestMoveHtml(info.best_move, of)}
    ${info.runs.length
      ? `<div class="sd-runs">${info.runs.map((r) => runCardHtml(r, of)).join('')}</div>`
      : `<p class="sd-empty">${esc(t('details.noRuns'))}</p>`}
    <p class="note">${esc(t('details.legend', { of }))}</p>`;
}

function phaseHtml(d, details) {
  const p = d.phase;
  const hasQ = Boolean(d.next) && p.advance_count != null;
  const info = [
    `${esc(t('results.ranking'))}: <b>${esc(t(`ranking.${p.ranking}`))}</b>`,
    hasQ ? `${esc(t('results.advanceTo', { phase: d.next.name }))}: <b>${p.advance_count}</b>` : '',
    hasQ && !p.zero_score_advance ? esc(t('results.zeroCantAdvance')) : '',
    `${esc(t('results.groups'))}: <b>${esc(groupsText(p.group_sizes))}</b>
      <label class="results-size-label">${esc(t('results.groupSize'))}
        ${sizeSelect('r-size', p.group_size, { allowImport: p.first, disabled: p.has_runs, label: t('results.groupSizeOf', { phase: p.name }) })}
      </label>${p.has_runs ? ` <span class="note">${esc(t('results.groupsLockedNote'))}</span>` : ''}`
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');

  let status = '';
  if (d.advanced) {
    status = `<div class="results-msg ok" role="status">${icon.check}
      <span class="grow"><b>${esc(t('results.advancedTitle', { n: d.q_count, phase: d.next.name }))}</b> ·
        ${esc(t('results.advancedText', { groups: groupsText(d.next.group_sizes) }))}</span>
      ${d.next.has_runs ? '' : `<button type="button" class="btn btn-sm btn-cancel" id="r-undo">${esc(t('results.undoAdvance'))}</button>`}
    </div>`;
  } else if (p.complete) {
    status = `<div class="results-msg ok" role="status">${icon.check}<span><b>${esc(t('results.completeTitle'))}</b> · ${esc(t(hasQ ? 'results.completeText' : 'results.completeFinal'))}</span></div>`;
  } else if (p.has_runs) {
    status = `<p class="banner" role="status"><b>${esc(t('results.runningTitle'))}</b> · ${esc(t('results.runningText', { n: p.runs_confirmed }))}${hasQ ? ` ${esc(t('results.runningQ'))}` : ''}</p>`;
  } else {
    status = `<p class="banner" role="status">${esc(t('results.notStarted'))}</p>`;
  }

  let panel = '';
  if (hasQ && !d.advanced) {
    const overrides = d.rows.some((r) => r.q_override !== null);
    const groups = previewGroups(d.rows, d.next.group_size);
    panel = `<section class="card results-advance" aria-label="${esc(t('results.advancePanel'))}">
      <div class="results-count">
        <span class="small muted">${esc(t('results.selected'))}</span>
        <span class="results-big">${d.q_count} <span class="muted">${esc(t('results.byRules', { n: d.rule_count }))}</span></span>
        ${overrides ? `<button type="button" class="link-btn" id="r-reset">${esc(t('results.resetQ'))}</button>` : ''}
      </div>
      <label class="results-next-size"><span class="small muted">${esc(t('results.groupSizeIn', { phase: d.next.name }))}</span>
        ${sizeSelect('r-next-size', d.next.group_size, { disabled: d.next.has_runs, label: t('results.groupSizeIn', { phase: d.next.name }) })}
      </label>
      <div class="results-preview">
        <span class="small muted">${esc(t('results.previewTitle', { phase: d.next.name }))}</span>
        <b>${esc(groupsText(groups.map((g) => g.length)))}</b>
        ${groups.map((g, i) => `<span class="small"><b>${esc(t('results.groupN', { n: i + 1 }))}:</b> ${g.map((r) => esc(r.last_name)).join(', ')}</span>`).join('')}
      </div>
      <div class="results-go">
        <button type="button" class="btn btn-primary" id="r-advance" ${p.complete && d.q_count ? '' : 'disabled'}>
          ${esc(t('results.advanceBtn', { n: d.q_count, phase: d.next.name }))}${icon.arrow}</button>
        ${p.complete ? '' : `<span class="small muted">${esc(t('results.advanceWhenComplete'))}</span>`}
      </div>
    </section>`;
  }

  const runCols = Array.from({ length: d.max_runs }, (_, i) => `<th scope="col" class="num">${esc(t('results.runN', { n: i + 1 }))}</th>`).join('');
  const byStart = order === 'start';
  const list = byStart ? d.rows.slice().sort((a, b) => (a.start_order ?? 9999) - (b.start_order ?? 9999)) : d.rows;
  const cutIndex = !byStart && hasQ && d.cut_rank ? list.reduce((last, r, i) => (r.ranked && r.rank <= d.cut_rank ? i : last), -1) : -1;
  const cols = 7 + d.max_runs + (hasQ ? 1 : 0);
  const rows = list.map((r, i) => {
    const runs = r.runs.map((x) => {
      if (x.state === 'scored' && x.dns) return `<td class="num${x.counted ? ' counted' : ' not-counted'}" title="${esc(t('results.dnsTitle'))}">${esc(t('results.dns'))}</td>`;
      if (x.state === 'scored') return `<td class="num${x.counted ? ' counted' : ' not-counted'}">${x.score.toFixed(2).replace(/\.00$/, '')}</td>`;
      if (x.state === 'on_water') return `<td class="num"><span class="results-live">${esc(t('results.onWater'))}</span></td>`;
      if (x.state === 'judging') return `<td class="num"><span class="results-live">${esc(t('results.judging'))}</span></td>`;
      return `<td class="num">${dash}</td>`;
    }).join('');
    const notes = [
      r.tied_at_cut ? `<span class="tag tag-tie">${esc(t('results.tie'))}</span>` : '',
      r.ranked && !r.can_qualify && hasQ ? `<span class="tag tag-zero">${esc(t('results.zeroNote'))}</span>` : '',
      r.status !== 'ok' ? `<span class="tag tag-zero">${esc(t(`results.entryStatus.${r.status}`))}</span>` : ''
    ].join('');
    let q = '';
    if (hasQ) {
      if (d.advanced) {
        q = r.q ? `<span class="results-adv" aria-label="${esc(t('results.advanced'))}">${icon.check}</span>` : '';
      } else {
        q = `<label class="results-q"><input type="checkbox" data-q="${esc(r.phase_entry_id)}" ${r.q ? 'checked' : ''}
            ${r.can_qualify || r.q ? '' : 'disabled'} aria-label="${esc(t('results.qFor', { name: `${r.first_name} ${r.last_name}` }))}">
          ${r.q_override !== null ? `<span class="results-changed">${esc(t('results.changed'))}</span>` : ''}</label>`;
      }
    }
    // Running order: a heading row before each group.
    const head = byStart && (i === 0 || list[i - 1].group !== r.group)
      ? `<tr class="group-row"><th scope="colgroup" colspan="${cols}">${esc(t('results.groupN', { n: r.group ?? '–' }))}</th></tr>` : '';
    const isOpen = openRows.has(r.phase_entry_id);
    const name = `${r.first_name} ${r.last_name}`;
    const toggle = `<button type="button" class="sd-toggle" data-details="${esc(r.phase_entry_id)}" aria-expanded="${isOpen}"
        aria-controls="sd-${esc(r.phase_entry_id)}" aria-label="${esc(t(isOpen ? 'details.hideFor' : 'details.showFor', { name }))}">${esc(t('details.button'))}${isOpen ? icon.up : icon.down}</button>`;
    const detailRow = isOpen
      ? `<tr class="sd-row" id="sd-${esc(r.phase_entry_id)}"><td colspan="${cols}"><div class="sd-panel">${detailsHtml(details && details.entries[r.phase_entry_id], details ? details.judge_count : 3)}</div></td></tr>`
      : '';
    return `${head}<tr class="${r.q ? 'is-q' : ''}${i === cutIndex && !isOpen ? ' cut-line' : ''}${isOpen ? ' sd-open' : ''}">
      ${byStart ? `<td class="num">${r.start_order ?? dash}</td>` : ''}
      <td class="num strong">${r.rank ?? dash}</td>
      <td class="num">${esc(r.bib)}</td>
      <td><b>${esc(r.last_name)}</b> ${esc(r.first_name)} ${notes}</td>
      <td>${esc(r.country_code || '')}</td>
      ${byStart ? '' : `<td class="center">${r.group ?? dash}</td>`}
      ${runs}
      <td class="num strong">${r.total == null ? dash : r.total.toFixed(2).replace(/\.00$/, '')}</td>
      ${hasQ ? `<td class="center">${q}</td>` : ''}
      <td class="center">${toggle}</td>
    </tr>${detailRow}`;
  }).join('');
  const anyOpen = d.rows.some((r) => openRows.has(r.phase_entry_id));
  const allOpen = d.rows.length > 0 && d.rows.every((r) => openRows.has(r.phase_entry_id));

  return `
    <p class="results-info">${info}</p>
    ${status}
    ${panel}
    <div class="results-order" role="group" aria-label="${esc(t('results.orderLabel'))}">
      <span class="small muted">${esc(t('results.orderLabel'))}</span>
      <button type="button" class="pill" data-order="rank" aria-pressed="${!byStart}">${esc(t('results.byRank'))}</button>
      <button type="button" class="pill" data-order="start" aria-pressed="${byStart}">${esc(t('results.byStart'))}</button>
      <span class="results-order-gap"></span>
      <span class="small muted">${esc(t('details.label'))}</span>
      <button type="button" class="pill" id="r-open-all" ${allOpen || !d.rows.length ? 'disabled' : ''}>${esc(t('details.expandAll'))}</button>
      <button type="button" class="pill" id="r-close-all" ${anyOpen ? '' : 'disabled'}>${esc(t('details.collapseAll'))}</button>
    </div>
    <div class="card table-wrap">
      <table class="data-table results-table">
        <thead><tr>
          ${byStart ? `<th scope="col" class="num">${esc(t('results.startNo'))}</th>` : ''}
          <th scope="col" class="num">${esc(t('results.rank'))}</th>
          <th scope="col" class="num">${esc(t('results.bib'))}</th>
          <th scope="col">${esc(t('results.name'))}</th>
          <th scope="col">${esc(t('results.nation'))}</th>
          ${byStart ? '' : `<th scope="col" class="center">${esc(t('results.group'))}</th>`}
          ${runCols}
          <th scope="col" class="num">${esc(t('results.total'))}</th>
          ${hasQ ? `<th scope="col" class="center">${esc(t('results.q'))}</th>` : ''}
          <th scope="col" class="center">${esc(t('details.column'))}</th>
        </tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols}" class="empty">${esc(t('results.noAthletes'))}</td></tr>`}</tbody>
      </table>
    </div>
    <p class="note">${esc(t(hasQ ? 'results.legendQ' : 'results.legend'))}</p>`;
}

function wire(ctx, event, d) {
  const { el, app } = ctx;
  const go = (id) => app.navigate(`/results/${encodeURIComponent(id)}`);
  const rerender = () => render(ctx, d.phase.id);
  const run = async (fn, okKey) => {
    try {
      await fn();
      if (okKey) toast(t(okKey));
    } catch (err) {
      toast(t(err.key || 'error.server'), 'error');
    }
    rerender();
  };

  el.querySelector('#r-event').addEventListener('change', (e) => {
    lastEventId = e.target.value;
    lastPhaseId = null;
    app.navigate('/results');
  });
  el.querySelectorAll('[data-phase]').forEach((b) => b.addEventListener('click', () => go(b.dataset.phase)));
  el.querySelector('#r-print').addEventListener('click', () => openPrintDialog({ event, phaseId: d ? d.phase.id : null, order }));
  el.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => {
    order = b.dataset.order;
    try { localStorage.setItem('fr.resultsOrder', order); } catch { /* not remembered */ }
    rerender();
  }));
  if (!d) return;
  const pid = encodeURIComponent(d.phase.id);

  el.querySelector('#r-size')?.addEventListener('change', (e) => run(() =>
    api.put(`/results/phases/${pid}/group-size`, { group_size: e.target.value === '' ? null : Number(e.target.value) }), 'results.groupsSaved'));
  el.querySelector('#r-next-size')?.addEventListener('change', (e) => run(() =>
    api.put(`/results/phases/${encodeURIComponent(d.next.id)}/group-size`, { group_size: Number(e.target.value) })));
  el.querySelectorAll('[data-q]').forEach((cb) => cb.addEventListener('change', () => run(() =>
    api.put(`/results/phase-entries/${encodeURIComponent(cb.dataset.q)}/q`, { q: cb.checked }))));
  el.querySelector('#r-reset')?.addEventListener('click', () => run(() => api.post(`/results/phases/${pid}/reset-q`)));
  el.querySelector('#r-advance')?.addEventListener('click', () => run(() => api.post(`/results/phases/${pid}/advance`), 'results.advancedToast'));
  el.querySelectorAll('[data-details]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.details;
    if (openRows.has(id)) openRows.delete(id); else openRows.add(id);
    rerender();
  }));
  el.querySelector('#r-open-all')?.addEventListener('click', () => {
    d.rows.forEach((r) => openRows.add(r.phase_entry_id));
    rerender();
  });
  el.querySelector('#r-close-all')?.addEventListener('click', () => {
    openRows.clear();
    rerender();
  });
  el.querySelector('#r-undo')?.addEventListener('click', () => run(() => api.post(`/results/phases/${pid}/undo-advance`)));
}
