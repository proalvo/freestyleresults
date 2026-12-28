// Printed results (PDF): the results of one phase, the results of every phase of an
// event (the last phase first), the overall results of an event, and the start list
// of a phase.
//
// Each document is built as
//   { html, headerTemplate, footerTemplate, marginTopMm, marginBottomMm, fileName }
// and turned into a PDF by the renderer given to the web server (main.js: Electron's
// printToPDF). The header and footer banners of the competition (Banners page) go into
// the page header and footer templates, so they are printed on every page; a page
// without a header banner starts with the text heading only.
const { getBanner } = require('./api/banners');
const { heldPhases, hasStartList } = require('./startlists');
const { phaseDetail, overallResults } = require('./results-data');
const { translator } = require('./i18n');
const { teamOf, headingKey } = require('./team-label');

// Paper sizes (portrait, millimetres). `pageSize` is the name Electron's printToPDF takes.
const PAPERS = {
  a4: { width: 210, height: 297, pageSize: 'A4', css: 'A4' },
  letter: { width: 215.9, height: 279.4, pageSize: 'Letter', css: 'letter' }
};
const paperOf = (key) => PAPERS[key] || PAPERS.a4;
const SIDE = 15;
const BANNER = {
  header: { fallback: 30, max: 40 },
  footer: { fallback: 20, max: 30 }
};
const FOOT_LINE = 10;   // "Printed … · Page 1 / 2" above the footer banner

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const score = (n) => (n == null ? '–' : Number(n).toFixed(2).replace(/\.00$/, ''));
const mm = (n) => Math.round(n * 10) / 10;

// The banner as an <img> for a header/footer template, and its height in mm.
function bannerBox(db, competitionId, position, pageW) {
  const row = getBanner(db, competitionId, position);
  if (!row) return null;
  const { fallback, max } = BANNER[position];
  const h = mm(Math.min(row.width && row.height ? (pageW * row.height) / row.width : fallback, max));
  const src = `data:${row.mime_type};base64,${Buffer.from(row.data).toString('base64')}`;
  return {
    height: h,
    img: `<img src="${src}" alt="" style="display:block;width:${pageW}mm;height:${h}mm;object-fit:contain;object-position:center;margin:0;">`
  };
}

// Header/footer templates are separate small documents: every style must be inline,
// and Chromium's default padding of #header/#footer is removed so banners reach the edges.
const TEMPLATE_RESET = '<style>#header,#footer{padding:0!important;margin:0!important;}'
  + 'html{-webkit-print-color-adjust:exact;print-color-adjust:exact;}</style>';

function templates({ header, footer, printedText, t }) {
  const headerTemplate = header
    ? `${TEMPLATE_RESET}<div style="width:100%;margin:0;">${header.img}</div>`
    : `${TEMPLATE_RESET}<div></div>`;
  const footerTemplate = `${TEMPLATE_RESET}
    <div style="width:100%;margin:0;font-family:Arial,'Liberation Sans',Helvetica,sans-serif;font-size:8pt;color:#555555;">
      <div style="display:flex;justify-content:space-between;padding:0 ${SIDE}mm 2mm;">
        <span>${esc(printedText)}</span>
        <span>${esc(t('print.page'))} <span class="pageNumber"></span> / <span class="totalPages"></span></span>
      </div>
      ${footer ? footer.img : ''}
    </div>`;
  return {
    headerTemplate,
    footerTemplate,
    marginTopMm: header ? mm(header.height + 8) : 15,
    marginBottomMm: mm(FOOT_LINE + (footer ? footer.height : 2))
  };
}

const STYLE = `
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: Arial, 'Liberation Sans', Helvetica, sans-serif; color: #111111; font-size: 10pt; }
  .doc-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; }
  .comp { font-size: 12pt; font-weight: 700; }
  .where { font-size: 9pt; color: #444444; margin-top: 1mm; }
  h1 { margin: 3mm 0 0; font-size: 18pt; }
  .state { flex: none; padding: 1.5mm 3mm; border: 0.5mm solid #111111; font-size: 11pt; font-weight: 700; }
  .state.prov { border-style: dashed; }
  .meta { display: flex; flex-wrap: wrap; gap: 2mm 6mm; margin: 4mm 0 3mm; padding: 2mm 0; font-size: 9pt; color: #333333;
          border-top: 0.25mm solid #c4c7cc; border-bottom: 0.25mm solid #c4c7cc; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  thead { display: table-header-group; }
  tr, tbody.keep { break-inside: avoid; }
  th { text-align: left; font-size: 8.5pt; color: #333333; padding: 1.5mm 1.5mm; border-bottom: 0.4mm solid #111111; }
  td { padding: 1.6mm 1.5mm; border-bottom: 0.2mm solid #d5d7dc; vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .center { text-align: center; }
  .strong, .counted { font-weight: 700; }
  .not-counted { color: #555555; }
  .muted { color: #8a8f96; }
  tr.cut td { border-bottom: 0.5mm solid #111111; }
  tr.group th { padding-top: 3.5mm; font-size: 9pt; color: #444444; border-bottom: 0.3mm solid #111111; }
  .status { font-size: 8.5pt; font-weight: 700; }
  .legend { margin: 3mm 0 0; font-size: 8.5pt; color: #444444; line-height: 1.5; }
  .sign { margin-top: 12mm; display: flex; align-items: flex-end; gap: 3mm; font-size: 10pt; break-inside: avoid; }
  .sign span.line { display: inline-block; border-bottom: 0.3mm solid #111111; height: 6mm; }
  .empty { padding: 6mm 0; color: #555555; }
  .start-list { font-size: 11pt; }
  .start-list td { padding: 2.2mm 1.5mm; }
  .start-list th:first-child, .start-list td:first-child { width: 14mm; }
  .start-list th:nth-child(2), .start-list td:nth-child(2) { width: 14mm; }
  .sections { margin-top: 6mm; }
  .phase-sec { margin-top: 7mm; }
  .phase-sec:first-of-type { margin-top: 0; }
  .phase-head { break-after: avoid; break-inside: avoid; }
  h2 { margin: 0; font-size: 14pt; }
  .phase-head .meta { margin: 2mm 0 2.5mm; }
`;

function competitionOf(db, competitionId) {
  return db.prepare('SELECT * FROM competition WHERE id = ?').get(competitionId) || {};
}

function dateRange(c, locale) {
  const f = (iso) => {
    if (!iso) return '';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(y, m - 1, d));
  };
  const a = f(c.start_date);
  const b = f(c.end_date);
  return a && b && a !== b ? `${a} – ${b}` : a || b;
}

function printedAt(c, locale) {
  const opts = { dateStyle: 'short', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(locale, c.time_zone ? { ...opts, timeZone: c.time_zone } : opts).format(new Date());
  } catch {
    return new Intl.DateTimeFormat(locale, opts).format(new Date());
  }
}

function headHtml({ c, locale, title, provisional, t, stamp }) {
  const where = [c.venue, c.city].filter(Boolean).join(', ');
  const when = dateRange(c, locale);
  const line = [where, when].filter(Boolean).join(' · ');
  return `<header class="doc-head">
    <div>
      <div class="comp">${esc(c.name)}</div>
      ${line ? `<div class="where">${esc(line)}</div>` : ''}
      <h1>${esc(title)}</h1>
    </div>
    <div class="state${provisional ? ' prov' : ''}">${esc(stamp || t(provisional ? 'print.provisional' : 'print.results'))}</div>
  </header>`;
}

function isProvisional(heading, complete) {
  if (heading === 'results') return false;
  if (heading === 'provisional') return true;
  return !complete;
}

function fileName(...parts) {
  const clean = parts.filter(Boolean).join('_')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '');
  return `${clean || 'results'}.pdf`;
}

function document({ db, competitionId, lang, title, body, t, locale, c, paper }) {
  const size = paperOf(paper);
  const header = bannerBox(db, competitionId, 'header', size.width);
  const footer = bannerBox(db, competitionId, 'footer', size.width);
  const printedText = `${t('print.printed', { time: printedAt(c, locale) })} · FreestyleResults`;
  const html = `<!DOCTYPE html><html lang="${esc(lang)}"><head><meta charset="UTF-8"><title>${esc(title)}</title>
    <style>@page { size: ${size.css} portrait; }${STYLE}</style></head><body>${body}</body></html>`;
  return { html, pageSize: size.pageSize, ...templates({ header, footer, printedText, t }) };
}

// People column: club or country code, by the competition type (src/team-label.js).
// Printed only when someone has one.
function personCols(rows, t, c) {
  const cells = rows.map((r) => teamOf(c, r).text);
  const show = cells.some(Boolean);
  return {
    head: show ? `<th>${esc(t(headingKey(c)))}</th>` : '',
    cells: (r) => (show ? `<td>${esc(teamOf(c, r).text)}</td>` : ''),
    count: show ? 1 : 0
  };
}

// One phase as a table, from phaseDetail(). opts: { order: 'rank'|'start', q: bool }
// → { meta, table, legend } (HTML, legend as text)
function phaseTable(d, opts, t, c) {
  const p = d.phase;
  const hasQ = Boolean(d.next) && p.advance_count != null;
  const showQ = hasQ && opts.q;
  const byStart = opts.order === 'start';

  const list = byStart ? d.rows.slice().sort((a, b) => (a.start_order ?? 9999) - (b.start_order ?? 9999)) : d.rows;
  const cutIndex = !byStart && hasQ && d.cut_rank ? list.reduce((last, r, i) => (r.ranked && r.rank <= d.cut_rank ? i : last), -1) : -1;
  const people = personCols(list, t, c);
  const cols = (byStart ? 1 : 0) + 3 + people.count + d.max_runs + 1 + (showQ ? 1 : 0);

  const rows = list.map((r, i) => {
    const runs = r.runs.map((x) => (x.state === 'scored'
      ? `<td class="num ${x.counted ? 'counted' : 'not-counted'}">${x.dns ? esc(t('results.dns')) : score(x.score)}</td>`
      : '<td class="num muted">–</td>')).join('');
    const total = r.status !== 'ok'
      ? `<span class="status">${esc(t(`results.entryStatus.${r.status}`))}</span>`
      : score(r.total);
    const head = byStart && (i === 0 || list[i - 1].group !== r.group)
      ? `${i ? '</tbody>' : ''}<tbody class="keep"><tr class="group"><th colspan="${cols}">${esc(t('results.groupN', { n: r.group ?? '–' }))}</th></tr>` : '';
    return `${head}<tr class="${i === cutIndex ? 'cut' : ''}">
      ${byStart ? `<td class="num">${r.start_order ?? '–'}</td>` : ''}
      <td class="num strong">${r.rank ?? '–'}</td>
      <td class="num">${esc(r.bib)}</td>
      <td><b>${esc(r.last_name)}</b> ${esc(r.first_name)}</td>
      ${people.cells(r)}
      ${runs}
      <td class="num strong">${total}</td>
      ${showQ ? `<td class="center strong">${r.q ? 'Q' : ''}</td>` : ''}
    </tr>`;
  }).join('') + (byStart && list.length ? '</tbody>' : '');

  const meta = [
    `${esc(t('results.ranking'))}: <b>${esc(t(`ranking.${p.ranking}`))}</b>`,
    `${esc(t('print.athletes'))}: <b>${d.rows.length}</b>`,
    `${esc(t('print.runs'))}: <b>${d.max_runs}</b>`,
    hasQ ? `${esc(t('results.advanceTo', { phase: d.next.name }))}: <b>${p.advance_count}</b>` : ''
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');

  const table = `<table>
      <thead><tr>
        ${byStart ? `<th class="num">${esc(t('results.startNo'))}</th>` : ''}
        <th class="num">${esc(t('results.rank'))}</th>
        <th class="num">${esc(t('results.bib'))}</th>
        <th>${esc(t('results.name'))}</th>
        ${people.head}
        ${Array.from({ length: d.max_runs }, (_, i) => `<th class="num">${esc(t('results.runN', { n: i + 1 }))}</th>`).join('')}
        <th class="num">${esc(t('results.total'))}</th>
        ${showQ ? `<th class="center">${esc(t('results.q'))}</th>` : ''}
      </tr></thead>
      ${byStart && rows ? rows : `<tbody>${rows || `<tr><td colspan="${cols}" class="empty">${esc(t('results.noAthletes'))}</td></tr>`}</tbody>`}
    </table>`;

  return { meta, table, showQ, next: d.next };
}

// opts: { order: 'rank'|'start', heading: 'auto'|'results'|'provisional', q: bool, signature: bool, paper: 'a4'|'letter' }
function phaseDocument(db, phase, opts, { i18nDir }) {
  const event = db.prepare('SELECT * FROM event WHERE id = ?').get(phase.event_id);
  const c = competitionOf(db, event.competition_id);
  const lang = c.default_language || 'en';
  const { t, locale } = translator(i18nDir, lang);
  const d = phaseDetail(db, phase);
  const p = d.phase;
  const provisional = isProvisional(opts.heading, p.complete);
  const title = `${event.code} ${event.name} · ${p.name}`;
  const { meta, table, showQ } = phaseTable(d, opts, t, c);

  const legend = [
    t('results.legend'),
    showQ ? t('print.legendQ', { phase: d.next.name }) : '',
    t('print.legendScore')
  ].filter(Boolean).join(' ');

  const body = `
    ${headHtml({ c, locale, title, provisional, t })}
    <div class="meta">${meta}</div>
    ${table}
    <p class="legend">${esc(legend)}</p>
    ${opts.signature ? signature(t) : ''}`;

  return {
    ...document({ db, competitionId: event.competition_id, lang, title, body, t, locale, c, paper: opts.paper }),
    fileName: fileName(event.code, p.name, t('print.fileResults'))
  };
}

// Every phase of the event that has a start list, the last phase first, each by rank
// with every run score. opts: { heading, q, signature, paper }
function allPhasesDocument(db, event, opts, { i18nDir }) {
  const c = competitionOf(db, event.competition_id);
  const lang = c.default_language || 'en';
  const { t, locale } = translator(i18nDir, lang);
  const phases = heldPhases(db, event.id).filter((p) => hasStartList(db, p.id)).reverse();
  const details = phases.map((p) => phaseDetail(db, p));
  const complete = details.length > 0 && details.every((d) => d.phase.complete);
  const provisional = isProvisional(opts.heading, complete);
  const title = `${event.code} ${event.name} · ${t('print.allPhasesTitle')}`;

  const sections = details.map((d) => {
    const { meta, table } = phaseTable(d, { order: 'rank', q: opts.q }, t, c);
    const state = d.phase.complete ? '' : ` <span class="status">· ${esc(t('print.inProgress'))}</span>`;
    return `<section class="phase-sec">
      <div class="phase-head"><h2>${esc(d.phase.name)}${state}</h2><div class="meta">${meta}</div></div>
      ${table}
    </section>`;
  }).join('');

  const legend = [
    t('results.legend'),
    opts.q && details.some((d) => d.next && d.phase.advance_count != null) ? t('print.legendQAll') : '',
    t('print.legendScore')
  ].filter(Boolean).join(' ');

  const body = `
    ${headHtml({ c, locale, title, provisional, t })}
    ${sections ? `<div class="sections">${sections}</div>` : `<p class="empty">${esc(t('print.noPhases'))}</p>`}
    <p class="legend">${esc(legend)}</p>
    ${opts.signature ? signature(t) : ''}`;

  return {
    ...document({ db, competitionId: event.competition_id, lang, title, body, t, locale, c, paper: opts.paper }),
    fileName: fileName(event.code, t('print.fileAllPhases'))
  };
}

// opts: { heading, signature, paper }
function overallDocument(db, event, opts, { i18nDir }) {
  const c = competitionOf(db, event.competition_id);
  const lang = c.default_language || 'en';
  const { t, locale } = translator(i18nDir, lang);
  const o = overallResults(db, event);
  const provisional = isProvisional(opts.heading, o.complete);
  const title = `${event.code} ${event.name} · ${t('print.overallTitle')}`;
  const all = o.groups.flatMap((g) => g.rows);
  const people = personCols(all, t, c);
  const cols = 3 + people.count + o.phases.length;

  const rows = o.groups.filter((g) => g.rows.length).map((g) => {
    const head = `<tr class="group"><th colspan="${cols}">${esc(g.phase.name)}</th></tr>`;
    return head + g.rows.map((r) => `<tr>
      <td class="num strong">${r.rank ?? '–'}</td>
      <td class="num">${esc(r.bib)}</td>
      <td><b>${esc(r.last_name)}</b> ${esc(r.first_name)}</td>
      ${people.cells(r)}
      ${r.phases.map((x) => {
        const decides = x.phase_id === r.phase_id;
        if (x.status && x.status !== 'ok') return `<td class="num"><span class="status">${esc(t(`results.entryStatus.${x.status}`))}</span></td>`;
        if (x.total == null) return '<td class="num muted">–</td>';
        return `<td class="num ${decides ? 'counted' : 'not-counted'}">${score(x.total)}</td>`;
      }).join('')}
    </tr>`).join('');
  }).join('');

  const meta = [
    `${esc(t('print.athletes'))}: <b>${o.athletes}</b>`,
    `${esc(t('print.phases'))}: <b>${esc(o.phases.map((p) => p.name).join(' · '))}</b>`
  ].map((x) => `<span>${x}</span>`).join('');

  const body = `
    ${headHtml({ c, locale, title, provisional, t })}
    <div class="meta">${meta}</div>
    <table>
      <thead><tr>
        <th class="num">${esc(t('results.rank'))}</th>
        <th class="num">${esc(t('results.bib'))}</th>
        <th>${esc(t('results.name'))}</th>
        ${people.head}
        ${o.phases.map((p) => `<th class="num">${esc(p.name)}</th>`).join('')}
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="${cols}" class="empty">${esc(t('print.noPhases'))}</td></tr>`}</tbody>
    </table>
    <p class="legend">${esc(t('print.legendOverall'))}</p>
    ${opts.signature ? signature(t) : ''}`;

  return {
    ...document({ db, competitionId: event.competition_id, lang, title, body, t, locale, c, paper: opts.paper }),
    fileName: fileName(event.code, t('print.fileOverall'))
  };
}

// "2026-06-13T10:30" (local time of the competition) → localized date and time, no time-zone shift.
function localDateTime(value, locale) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return '';
  const [, y, mo, d, h, mi] = m.map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(y, mo - 1, d, h, mi));
}

// Start list of a phase: the running order, group by group. opts: { paper }
function startListDocument(db, phase, opts, { i18nDir }) {
  const event = db.prepare('SELECT * FROM event WHERE id = ?').get(phase.event_id);
  const c = competitionOf(db, event.competition_id);
  const lang = c.default_language || 'en';
  const { t, locale } = translator(i18nDir, lang);
  const d = phaseDetail(db, phase);
  const title = `${event.code} ${event.name} · ${d.phase.name}`;
  const list = d.rows.slice().sort((a, b) => (a.start_order ?? 9999) - (b.start_order ?? 9999));
  const people = personCols(list, t, c);
  const cols = 3 + people.count;
  const groups = new Set(list.map((r) => r.group ?? null)).size;

  // One <tbody> per group, so a page break never separates a group from its heading.
  const rows = list.map((r, i) => {
    const first = i === 0 || list[i - 1].group !== r.group;
    const head = first
      ? `${i ? '</tbody>' : ''}<tbody class="keep"><tr class="group"><th colspan="${cols}">${esc(t('results.groupN', { n: r.group ?? '–' }))}${groups > 1 ? ` <span class="muted">/ ${groups}</span>` : ''}</th></tr>` : '';
    const status = r.status !== 'ok' ? ` <span class="status">${esc(t(`results.entryStatus.${r.status}`))}</span>` : '';
    return `${head}<tr>
      <td class="num">${r.start_order ?? '–'}</td>
      <td class="num strong">${esc(r.bib)}</td>
      <td><b>${esc(r.last_name)}</b> ${esc(r.first_name)}${status}</td>
      ${people.cells(r)}
    </tr>`;
  }).join('') + (list.length ? '</tbody>' : '');

  const start = localDateTime(phase.scheduled_start, locale);
  const meta = [
    start ? `${esc(t('print.startTime'))}: <b>${esc(start)}</b>` : '',
    `${esc(t('print.athletes'))}: <b>${list.length}</b>`,
    `${esc(t('results.groups'))}: <b>${groups}</b>`,
    `${esc(t('results.ranking'))}: <b>${esc(t(`ranking.${d.phase.ranking}`))}</b>`
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');

  const body = `
    ${headHtml({ c, locale, title, provisional: false, t, stamp: t('print.startList') })}
    <div class="meta">${meta}</div>
    <table class="start-list">
      <thead><tr>
        <th class="num">${esc(t('results.startNo'))}</th>
        <th class="num">${esc(t('results.bib'))}</th>
        <th>${esc(t('results.name'))}</th>
        ${people.head}
      </tr></thead>
      ${rows || `<tbody><tr><td colspan="${cols}" class="empty">${esc(t('results.noAthletes'))}</td></tr></tbody>`}
    </table>
    <p class="legend">${esc(t(d.phase.first ? 'print.legendStartFirst' : 'print.legendStartLater'))}</p>`;

  return {
    ...document({ db, competitionId: event.competition_id, lang, title, body, t, locale, c, paper: opts.paper }),
    fileName: fileName(event.code, d.phase.name, t('print.fileStartList'))
  };
}

function signature(t) {
  return `<div class="sign"><span>${esc(t('print.headJudge'))}</span><span class="line" style="width:70mm"></span>
    <span style="margin-left:8mm">${esc(t('print.time'))}</span><span class="line" style="width:30mm"></span></div>`;
}

module.exports = { phaseDocument, allPhasesDocument, overallDocument, startListDocument, SIDE, PAPERS };

