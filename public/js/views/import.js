// Import athletes: choose a method (CSV file, integrations), then CSV upload → check → import.
// Integrations add their own card and first step, and then reuse the check and import steps.
import { api } from '../api.js';
import { t, formatDateTime } from '../i18n.js';
import { esc, toast } from '../util.js';
import { needCompetition, setFlash } from './athletes.js';

// Import methods. An integration adds an entry here (with its own route) when installed.
const INTEGRATIONS = [
  { code: 'starttiin', title: 'starttiin.title', text: 'starttiin.cardText', action: 'starttiin.cardAction' }
];

const icon = {
  file: '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4M9 12h6M9 16h6"/></svg>',
  link: '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/></svg>',
  download: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M6 10l6 6 6-6M4 20h16"/></svg>'
};
const errorBox = (err) => `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
const dash = '<span class="muted">–</span>';

const FIELDS = ['classCode', 'firstName', 'lastName', 'bib', 'group', 'country', 'club', 'icfId', 'nfId'];
const REQUIRED = new Set(['classCode', 'firstName', 'lastName', 'bib', 'group']);
const EXAMPLE = { classCode: 'K1M', firstName: 'Aino', lastName: 'Virtanen', bib: '101', group: '1', country: 'FIN', club: 'Helsinki Paddlers', icfId: '12345', nfId: 'FI-0042' };
const NOTES = { classCode: 'import.note.classCode', bib: 'import.note.bib', group: 'import.note.group', country: 'import.note.country', club: 'import.note.club', icfId: 'import.note.id', nfId: 'import.note.id' };
const HEADER = 'class code;first name;last name;bib;group;country;club;icf id;national federation id';

// ---------------------------------------------------------------------
// Choose a method
// ---------------------------------------------------------------------
export async function renderMethods(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx, 'menu.import')) return;
  let history = [];
  try {
    ({ items: history } = await api.get(`/competitions/${encodeURIComponent(app.activeCompetition.id)}/imports`));
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const card = ({ iconHtml, title, text, action, status }) => `
    <article class="card method-card">
      <div class="method-head">${iconHtml}<h3>${esc(title)}</h3></div>
      ${status || ''}
      <p>${esc(text)}</p>
      <div>${action}</div>
    </article>`;

  el.innerHTML = `
    <div class="page-head"><h1>${esc(t('import.title'))}</h1></div>
    <p class="intro">${esc(t('import.intro', { name: '\u0000' })).replace('\u0000', `<strong>${esc(app.activeCompetition.name)}</strong>`)}</p>

    <section class="method-section" aria-labelledby="m-file">
      <h2 id="m-file">${esc(t('import.fromFile'))}</h2>
      <div class="method-grid">
        ${card({ iconHtml: icon.file, title: t('import.csvTitle'), text: t('import.csvText'),
          action: `<a class="btn btn-primary" href="#/import/csv">${esc(t('import.csvStart'))}</a>` })}
      </div>
    </section>

    <section class="method-section" aria-labelledby="m-int">
      <h2 id="m-int">${esc(t('import.integrations'))}</h2>
      <div class="method-grid">
        ${INTEGRATIONS.map((m) => card({ iconHtml: icon.link, title: t(m.title), text: t(m.text),
          action: `<a class="btn btn-primary" href="#/import/${encodeURIComponent(m.code)}">${esc(t(m.action))}</a>` })).join('')}
        <div class="method-placeholder">${esc(t('import.noIntegrations'))}</div>
      </div>
    </section>

    <section class="method-section" aria-labelledby="m-hist">
      <h2 id="m-hist">${esc(t('import.history'))}</h2>
      <div class="card table-wrap">
        ${history.length ? `
        <table class="data-table">
          <thead><tr>
            <th scope="col">${esc(t('import.col.when'))}</th><th scope="col">${esc(t('import.col.method'))}</th>
            <th scope="col">${esc(t('import.col.source'))}</th><th scope="col">${esc(t('import.col.events'))}</th>
            <th scope="col" class="num">${esc(t('import.col.added'))}</th><th scope="col" class="num">${esc(t('import.col.updated'))}</th>
            <th scope="col" class="num">${esc(t('import.col.removed'))}</th><th scope="col" class="num">${esc(t('import.col.skipped'))}</th>
          </tr></thead>
          <tbody>${history.map((h) => `
            <tr><td class="nowrap">${esc(formatDateTime(h.created_at))}</td><td>${esc(t(`import.method.${h.method}`))}</td>
              <td>${esc(h.source) || dash}</td><td>${esc(h.event_codes) || dash}</td>
              <td class="num">${h.added}</td><td class="num">${h.updated}</td><td class="num">${h.removed}</td><td class="num">${h.skipped}</td></tr>`).join('')}
          </tbody>
        </table>` : `<p class="empty">${esc(t('import.noHistory'))}</p>`}
      </div>
    </section>`;
}

// ---------------------------------------------------------------------
// CSV: choose file → check → import. State survives Back.
// ---------------------------------------------------------------------
const csv = { competitionId: null, file: null, text: '', encodingFound: '', separator: 'auto', encoding: 'auto', header: true, mode: 'keep', step: 1, plan: null, filter: 'all', showAll: false, skipErrors: true };

function stepper(step, names = ['import.step.file', 'import.step.check', 'import.step.import']) {
  return `<ol class="stepper" aria-label="${esc(t('import.steps'))}">${names.map((n, i) => {
    const k = i + 1;
    const cls = k === step ? 'current' : k < step ? 'done' : '';
    return `<li class="${cls}"${k === step ? ' aria-current="step"' : ''}><span class="step-dot" aria-hidden="true">${k < step ? '✓' : k}</span>${esc(t(n))}</li>`;
  }).join('<li class="step-line" aria-hidden="true"></li>')}</ol>`;
}

function guessSeparator(text) {
  const line = text.split(/\r?\n/).find((l) => l.trim()) || '';
  const counts = [['semicolon', ';'], ['comma', ','], ['tab', '\t']].map(([k, c]) => [k, line.split(c).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : 'semicolon';
}

// Browser-side decoding: UTF-8 if valid, else Windows (ANSI).
function decode(buffer, encoding) {
  if (encoding === 'utf8') return { text: new TextDecoder('utf-8').decode(buffer), found: 'utf8' };
  if (encoding === 'windows') return { text: new TextDecoder('windows-1252').decode(buffer), found: 'windows' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), found: 'utf8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buffer), found: 'windows' };
  }
}

export async function renderCsv(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx, 'menu.import')) return;
  if (csv.competitionId !== app.activeCompetition.id) {
    Object.assign(csv, { competitionId: app.activeCompetition.id, file: null, text: '', step: 1, plan: null });
  }
  if (csv.step === 2 && csv.plan) drawCheck(ctx, csvSource(ctx));
  else drawUpload(ctx);
}

function drawUpload(ctx) {
  const { el } = ctx;
  csv.step = 1;
  const opt = (v, label, sel) => `<option value="${v}"${v === sel ? ' selected' : ''}>${esc(label)}</option>`;
  const lines = csv.text ? csv.text.split(/\r?\n/).filter((l) => l.trim()).length : 0;
  const template = `${HEADER}\r\n${FIELDS.map((f) => EXAMPLE[f]).join(';')}\r\n`;

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/import">${esc(t('import.title'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(t('import.csvTitle'))}</span>
    </nav>
    <div class="page-head"><h1>${esc(t('import.csvPageTitle'))}</h1></div>
    ${stepper(1)}
    <div class="form-layout">
      <form class="card form import-form" id="csv-form" novalidate>
        <div id="form-alert"></div>
        <div class="drop-zone" id="drop">
          <span class="drop-icon">${icon.file}</span>
          <p>${esc(t('import.drop'))}</p>
          <label class="btn btn-primary file-label">${esc(t('import.chooseFile'))}
            <input type="file" id="csv-file" accept=".csv,.txt,text/csv,text/plain" class="sr-only"></label>
          <p id="file-info" aria-live="polite">${csv.file ? `<strong>${esc(csv.file.name)}</strong> · ${esc(t('import.lines', { n: lines }))}` : ''}</p>
        </div>

        <fieldset class="grid-3">
          <legend>${esc(t('import.fileSettings'))}</legend>
          <div class="field"><label for="f-sep">${esc(t('import.separator'))}</label>
            <span class="help" id="h-sep">${csv.text ? esc(t('import.found', { value: t(`import.sep.${guessSeparator(csv.text)}`) })) : '&nbsp;'}</span>
            <select id="f-sep" aria-describedby="h-sep">${['auto', 'semicolon', 'comma', 'tab'].map((k) => opt(k, t(`import.sep.${k}`), csv.separator)).join('')}</select></div>
          <div class="field"><label for="f-enc">${esc(t('import.encoding'))}</label>
            <span class="help" id="h-enc">${csv.encodingFound ? esc(t('import.found', { value: t(`import.enc.${csv.encodingFound}`) })) : '&nbsp;'}</span>
            <select id="f-enc" aria-describedby="h-enc">${['auto', 'utf8', 'windows'].map((k) => opt(k, t(`import.enc.${k}`), csv.encoding)).join('')}</select></div>
          <div class="field checkbox-field"><label class="checkbox"><input type="checkbox" id="f-header"${csv.header ? ' checked' : ''}> ${esc(t('import.header'))}</label></div>
        </fieldset>

        <fieldset class="radio-group">
          <legend>${esc(t('import.missingTitle'))}</legend>
          <label class="radio"><input type="radio" name="mode" value="keep"${csv.mode === 'keep' ? ' checked' : ''}>
            <span><strong>${esc(t('import.keep'))}</strong> – ${esc(t('import.keepText'))}</span></label>
          <label class="radio"><input type="radio" name="mode" value="replace"${csv.mode === 'replace' ? ' checked' : ''}>
            <span><strong>${esc(t('import.replace'))}</strong> – ${esc(t('import.replaceText'))}</span></label>
        </fieldset>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary" id="next-btn">${esc(t('import.next'))}</button>
          <a class="btn btn-cancel" href="#/import">${esc(t('common.cancel'))}</a>
        </div>
      </form>

      <aside class="card side-card format-card">
        <h2>${esc(t('import.format'))}</h2>
        <p>${esc(t('import.formatText'))}</p>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th scope="col" class="num">#</th><th scope="col">${esc(t('import.col.column'))}</th>
              <th scope="col"><span class="sr-only">${esc(t('import.required'))}</span></th>
              <th scope="col">${esc(t('import.col.example'))}</th></tr></thead>
            <tbody>${FIELDS.map((f, i) => `
              <tr><td class="num muted">${i + 1}</td><td class="strong">${esc(t(`import.field.${f}`))}${NOTES[f] ? `<span class="col-note">${esc(t(NOTES[f]))}</span>` : ''}</td>
                <td>${esc(t(REQUIRED.has(f) ? 'import.required' : 'import.optional'))}</td>
                <td class="mono">${esc(EXAMPLE[f])}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
        <pre class="csv-sample">${esc(HEADER)}
K1M;Aino;Virtanen;101;1;FIN;Helsinki Paddlers;12345;FI-0042
K1M;Mikko;Laine;102;1;FIN;Tampere Kayak Club;;</pre>
        <p>${esc(t('import.seedingNote'))}</p>
        <div><a class="btn btn-primary btn-sm" download="athletes-template.csv"
          href="data:text/csv;charset=utf-8,${encodeURIComponent('﻿' + template)}">${icon.download}${esc(t('import.template'))}</a></div>
      </aside>
    </div>`;

  const form = el.querySelector('#csv-form');
  const drop = el.querySelector('#drop');
  const loadFile = async (file) => {
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      const { text, found } = decode(buffer, csv.encoding);
      csv.file = { name: file.name, buffer };
      csv.text = text;
      csv.encodingFound = found;
      // A first row that names the columns is skipped.
      const first = (text.split(/\r?\n/).find((l) => l.trim()) || '').toLowerCase();
      csv.header = /class|first|name|bib|nimi|luokka/.test(first);
      csv.plan = null;
      drawUpload(ctx);
      el.querySelector('#next-btn').focus();
    } catch {
      toast(t('import.readError'), 'error');
    }
  };
  el.querySelector('#csv-file').addEventListener('change', (e) => loadFile(e.target.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); loadFile(e.dataTransfer.files[0]); });
  el.querySelector('#f-sep').addEventListener('change', (e) => { csv.separator = e.target.value; });
  el.querySelector('#f-enc').addEventListener('change', (e) => {
    csv.encoding = e.target.value;
    if (csv.file) {
      const { text, found } = decode(csv.file.buffer, csv.encoding);
      csv.text = text;
      csv.encodingFound = found;
    }
  });
  el.querySelector('#f-header').addEventListener('change', (e) => { csv.header = e.target.checked; });
  form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => { csv.mode = r.value; }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertEl = form.querySelector('#form-alert');
    alertEl.innerHTML = '';
    if (!csv.text) {
      alertEl.innerHTML = `<p class="alert alert-error" role="alert">${esc(t('import.noFile'))}</p>`;
      el.querySelector('#csv-file').focus();
      return;
    }
    const btn = form.querySelector('#next-btn');
    btn.disabled = true;
    try {
      csv.plan = await api.post(`/competitions/${encodeURIComponent(csv.competitionId)}/import/csv/check`, payload());
      Object.assign(csv, { filter: 'all', showAll: false, skipErrors: true });
      drawCheck(ctx, csvSource(ctx));
    } catch (err) {
      btn.disabled = false;
      const key = err.fieldErrors && err.fieldErrors.content ? err.fieldErrors.content : err.key;
      alertEl.innerHTML = `<p class="alert alert-error" role="alert">${esc(t(key || 'error.server'))}</p>`;
    }
  });
}

const payload = () => ({ content: csv.text, separator: csv.separator, header: csv.header, mode: csv.mode, source: csv.file ? csv.file.name : '' });

// What the shared check step needs from the CSV import.
function csvSource(ctx) {
  return {
    state: csv,
    crumb: t('import.csvTitle'),
    introName: csv.file ? csv.file.name : '',
    importPath: `/competitions/${encodeURIComponent(csv.competitionId)}/import/csv`,
    importBody: () => ({ ...payload(), skipErrors: csv.skipErrors }),
    doneSource: csv.file ? csv.file.name : '',
    reset: () => Object.assign(csv, { file: null, text: '', plan: null, step: 1 }),
    back: () => { drawUpload(ctx); ctx.el.querySelector('#next-btn').focus(); }
  };
}

function resultCell(r) {
  const msg = (m) => t(m.key, { ...(m.params || {}), field: m.params && m.params.field ? t(`import.field.${m.params.field}`) : undefined });
  if (r.status === 'error') return `<span class="badge badge-imp-error">${esc(r.errors.map(msg).join(' · '))}</span>`;
  const main = r.status === 'new' ? t('import.res.new') : t(`import.res.foundBy.${r.foundBy}`);
  const changes = r.changes && r.changes.length
    ? ` · ${t('import.res.changes', { fields: r.changes.map((f) => t(`import.field.${f}`).toLowerCase()).join(', ') })}` : '';
  const warn = r.warnings.length ? ` <span class="badge badge-imp-warn">${esc(r.warnings.map(msg).join(' · '))}</span>` : '';
  return `<span class="badge badge-imp-${r.status}">${esc(main + changes)}</span>${warn}`;
}

// Check step shared by every import method. `src`: { state (plan, filter, showAll,
// skipErrors, step), crumb, introName, importPath, importBody(), doneSource, reset(), back(),
// stepNames?, blockedHtml? (shown above the import button; import is then not possible),
// showStartOrder? }
function drawCheck(ctx, src) {
  const { el, app } = ctx;
  const st = src.state;
  const plan = st.plan;
  st.step = 2;
  const blocked = Boolean(src.blockedHtml);
  const c = plan.counts;
  const FILTERS = {
    all: () => true, new: (r) => r.status === 'new', found: (r) => r.status === 'found',
    warnings: (r) => r.warnings.length > 0, errors: (r) => r.status === 'error'
  };
  const filterCount = { all: c.rows, new: plan.rows.filter(FILTERS.new).length, found: plan.rows.filter(FILTERS.found).length, warnings: c.warnings, errors: c.errors };
  const LIMIT = 50;

  const eventRow = (e) => {
    if (e.unknown) return `<tr class="row-error"><td class="strong">${esc(e.code)}</td><td class="num">${e.athletes}</td><td colspan="4" class="strong">${esc(t('import.unknownEvent', { code: e.code }))}</td></tr>`;
    if (e.hasRuns) return `<tr class="row-error"><td class="strong">${esc(e.code)}</td><td class="num">${e.athletes}</td><td colspan="4" class="strong">${esc(t('import.eventLocked', { code: e.code }))}</td></tr>`;
    const after = plan.mode === 'replace'
      ? (e.removed ? t('import.afterReplace', { total: e.total, removed: e.removed }) : String(e.total))
      : (e.kept ? t('import.afterKeep', { total: e.total, kept: e.kept }) : String(e.total));
    const prog = !e.progression ? `<span class="muted">${esc(t('import.noProgression'))}</span>`
      : e.progressionFits === false ? `<span class="text-warn">${esc(t('import.notFits', { name: e.progression, n: e.total }))}</span>`
      : `<span class="text-ok">${esc(e.progressionFits ? t('import.fits', { name: e.progression }) : e.progression)}</span>`;
    return `<tr><td class="strong">${esc(e.code)} · ${esc(e.name)}</td><td class="num">${e.athletes}</td>
      <td>${esc(e.groups.join(', '))}</td><td>${e.seeds[0]}–${e.seeds[1]}</td><td>${esc(after)}</td><td>${prog}</td></tr>`;
  };

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/import">${esc(t('import.title'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(src.crumb)}</span>
    </nav>
    <div class="page-head"><h1>${esc(t('import.checkTitle'))}</h1></div>
    ${stepper(2, src.stepNames)}
    <p class="intro">${esc(t('import.checkIntro', { name: '\u0000' })).replace('\u0000', `<strong>${esc(src.introName)}</strong>`)}</p>
    ${src.blockedHtml || ''}
    <div class="stat-row">
      <div class="card stat"><span class="stat-n">${c.rows}</span><span>${esc(t('import.stat.rows'))}</span></div>
      <div class="card stat"><span class="stat-n text-ok">${c.newAthletes}</span><span>${esc(t('import.stat.new'))}</span></div>
      <div class="card stat"><span class="stat-n text-found">${c.found}</span><span>${esc(t('import.stat.found'))}</span></div>
      <div class="card stat"><span class="stat-n text-warn">${c.warnings}</span><span>${esc(t('import.stat.warnings'))}</span></div>
      <div class="card stat"><span class="stat-n text-error">${c.errors}</span><span>${esc(t('import.stat.errors'))}</span></div>
    </div>

    <section class="card table-wrap" aria-labelledby="by-event">
      <h2 id="by-event" class="card-title">${esc(t('import.byEvent'))}</h2>
      <table class="data-table">
        <thead><tr><th scope="col">${esc(t('import.col.classCode'))}</th><th scope="col" class="num">${esc(t('import.col.athletes'))}</th>
          <th scope="col">${esc(t('import.col.groups'))}</th><th scope="col">${esc(t('import.col.seeds'))}</th>
          <th scope="col">${esc(t('import.col.after'))}</th><th scope="col">${esc(t('import.col.progression'))}</th></tr></thead>
        <tbody>${plan.events.map(eventRow).join('')}</tbody>
      </table>
    </section>

    <section class="card" aria-labelledby="rows-title">
      <div class="pill-row">
        <h2 id="rows-title" class="card-title inline">${esc(t('import.rows'))}</h2>
        ${Object.keys(FILTERS).map((f) => `<button type="button" class="pill" data-filter="${f}" aria-pressed="${st.filter === f}">${esc(t(`import.filter.${f}`, { n: filterCount[f] }))}</button>`).join('')}
      </div>
      <div class="table-wrap" id="rows-wrap"></div>
    </section>

    <div class="card confirm-card">
      <div id="form-alert"></div>
      ${c.errors && !blocked ? `<label class="checkbox"><input type="checkbox" id="skip"${st.skipErrors ? ' checked' : ''}> ${esc(t('import.skipErrors', { n: c.errors }))}</label>` : ''}
      ${blocked ? `<p class="alert alert-error" role="alert">${esc(t('starttiin.cantSave'))}</p>` : ''}
      ${c.warnings || plan.newClubs.length ? `<p class="hint">${c.warnings ? esc(t('import.warningsNote')) : ''} ${plan.newClubs.length ? esc(t('import.newClubs', { names: plan.newClubs.join(', ') })) : ''}</p>` : ''}
      <div class="form-actions plain">
        <button type="button" class="btn btn-save" id="import-btn">${esc(t('import.doImport', { n: c.importable }))}</button>
        <button type="button" class="btn btn-cancel" id="back-btn">${esc(t('import.back'))}</button>
      </div>
    </div>`;

  const drawRows = () => {
    const list = plan.rows.filter(FILTERS[st.filter]);
    const shown = st.showAll ? list : list.slice(0, LIMIT);
    el.querySelector('#rows-wrap').innerHTML = `
      <table class="data-table">
        <thead><tr>
          <th scope="col" class="num">${esc(t(src.showStartOrder ? 'starttiin.col.startOrder' : 'import.col.row'))}</th><th scope="col">${esc(t('import.col.class'))}</th>
          <th scope="col" class="num">${esc(t('athletes.col.seed'))}</th><th scope="col" class="num">${esc(t('athletes.col.bib'))}</th>
          <th scope="col">${esc(t('athletes.col.name'))}</th><th scope="col">${esc(t('athletes.col.country'))}</th>
          <th scope="col">${esc(t('athletes.col.club'))}</th><th scope="col" class="num">${esc(t('athletes.col.group'))}</th>
          <th scope="col">${esc(t('import.col.result'))}</th>
        </tr></thead>
        <tbody>${shown.map((r) => `
          <tr${r.status === 'error' ? ' class="row-error"' : ''}>
            <td class="num">${src.showStartOrder ? (esc(r.startOrder ?? '') || dash) : r.line}</td><td>${esc(r.classCode) || dash}</td><td class="num">${r.seed ?? dash}</td>
            <td class="num">${esc(r.bib) || dash}</td><td class="strong">${esc(`${r.firstName} ${r.lastName}`.trim()) || dash}</td>
            <td>${esc(r.country) || dash}</td><td>${esc(r.club) || dash}</td><td class="num">${esc(r.group) || dash}</td>
            <td>${resultCell(r)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      ${list.length > shown.length ? `<p class="table-foot">${esc(t('import.showing', { shown: shown.length, n: list.length }))} · <button type="button" class="link-btn" id="show-all">${esc(t('import.showAll'))}</button></p>` : ''}`;
    const all = el.querySelector('#show-all');
    if (all) all.addEventListener('click', () => { st.showAll = true; drawRows(); });
  };
  drawRows();

  el.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    st.filter = b.dataset.filter;
    st.showAll = false;
    el.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    drawRows();
  }));

  const importBtn = el.querySelector('#import-btn');
  const skip = el.querySelector('#skip');
  const updateButton = () => { importBtn.disabled = blocked || !c.importable || (c.errors > 0 && !st.skipErrors); };
  if (skip) skip.addEventListener('change', () => { st.skipErrors = skip.checked; updateButton(); });
  updateButton();

  el.querySelector('#back-btn').addEventListener('click', () => src.back());
  importBtn.addEventListener('click', async () => {
    importBtn.disabled = true;
    const alertEl = el.querySelector('#form-alert');
    alertEl.innerHTML = '';
    try {
      const s = await api.post(src.importPath, src.importBody());
      setFlash(`<strong>${esc(t('import.done', { n: s.added + s.updated }))}</strong>
        <span>${esc(t('import.doneDetail', { ...s, source: src.doneSource }))}</span>`);
      src.reset();
      app.navigate('/athletes');
    } catch (err) {
      updateButton();
      alertEl.innerHTML = `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    }
  });
}


// ---------------------------------------------------------------------
// starttiin.fi: race ID + API key → get start lists → check (preview) → import.
// The fetched start lists stay in the browser until Import, which sends them back,
// so what is imported is exactly what the preview showed.
// ---------------------------------------------------------------------
const STARTTIIN_STEPS = ['starttiin.step.fetch', 'import.step.check', 'import.step.import'];
const STARTTIIN_MAP = [
  ['startLists.name', 'starttiin.map.event'],
  ['competitors.startOrder', 'starttiin.map.startOrder'],
  ['competitors.competitionNumber', 'starttiin.map.bib'],
  ['competitors.participants', 'starttiin.map.name'],
  ['competitors.teamName', 'starttiin.map.club'],
  ['–', 'starttiin.map.country']
];
const st8 = {
  competitionId: null, raceId: '', apiKey: '', hasKey: false, keyHint: '', groupSize: 5, mode: 'keep',
  step: 1, plan: null, info: null, data: null, filter: 'all', showAll: false, skipErrors: true, loaded: false
};

export async function renderStarttiin(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx, 'menu.import')) return;
  if (st8.competitionId !== app.activeCompetition.id) {
    Object.assign(st8, { competitionId: app.activeCompetition.id, raceId: '', apiKey: '', hasKey: false, keyHint: '',
      groupSize: 5, step: 1, plan: null, info: null, data: null, loaded: false });
  }
  if (!st8.loaded) {
    try {
      const r = await api.get(`/competitions/${encodeURIComponent(st8.competitionId)}/import/starttiin`);
      Object.assign(st8, { raceId: r.race_id, hasKey: r.has_api_key, keyHint: r.api_key_hint, groupSize: r.group_size, loaded: true });
    } catch (err) {
      el.innerHTML = errorBox(err);
      return;
    }
  }
  if (st8.step === 2 && st8.plan) drawCheck(ctx, starttiinSource(ctx));
  else drawStarttiinFetch(ctx);
}

function drawStarttiinFetch(ctx) {
  const { el } = ctx;
  st8.step = 1;
  const keyHelp = st8.hasKey && st8.raceId ? t('starttiin.apiKeySaved', { hint: st8.keyHint }) : t('starttiin.apiKeyHelp');

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/import">${esc(t('import.title'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(t('starttiin.title'))}</span>
    </nav>
    <div class="page-head"><h1>${esc(t('starttiin.pageTitle'))}</h1></div>
    ${stepper(1, STARTTIIN_STEPS)}
    <div class="form-layout">
      <form class="card form import-form" id="st-form" novalidate>
        <div id="form-alert"></div>
        <p class="hint">${esc(t('starttiin.formIntro'))}</p>
        <fieldset class="grid-2">
          <legend>${esc(t('starttiin.connection'))}</legend>
          <div class="field"><label for="st-race">raceId <span class="req" aria-hidden="true">*</span></label>
            <span class="help" id="h-race">${esc(t('starttiin.raceIdHelp'))}</span>
            <input id="st-race" type="text" autocomplete="off" spellcheck="false" required aria-describedby="h-race e-race" value="${esc(st8.raceId)}">
            <span class="field-error" id="e-race"></span></div>
          <div class="field"><label for="st-key">API-avain${st8.hasKey && st8.raceId ? '' : ' <span class="req" aria-hidden="true">*</span>'}</label>
            <span class="help" id="h-key">${esc(keyHelp)}</span>
            <input id="st-key" type="password" autocomplete="off" spellcheck="false" aria-describedby="h-key e-key" value="${esc(st8.apiKey)}">
            <span class="field-error" id="e-key"></span></div>
        </fieldset>
        <fieldset class="grid-3">
          <legend>${esc(t('starttiin.groups'))}</legend>
          <div class="field"><label for="st-size">${esc(t('starttiin.groupSize'))}</label>
            <span class="help" id="h-size">${esc(t('starttiin.groupSizeHelp'))}</span>
            <input id="st-size" type="number" min="2" max="20" inputmode="numeric" aria-describedby="h-size e-size" value="${esc(st8.groupSize)}">
            <span class="field-error" id="e-size"></span></div>
        </fieldset>

        <fieldset class="radio-group">
          <legend>${esc(t('starttiin.notInListsTitle'))}</legend>
          <label class="radio"><input type="radio" name="mode" value="keep"${st8.mode === 'keep' ? ' checked' : ''}>
            <span><strong>${esc(t('import.keep'))}</strong> – ${esc(t('starttiin.keepText'))}</span></label>
          <label class="radio"><input type="radio" name="mode" value="replace"${st8.mode === 'replace' ? ' checked' : ''}>
            <span><strong>${esc(t('import.replace'))}</strong> – ${esc(t('starttiin.replaceText'))}</span></label>
        </fieldset>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary" id="fetch-btn">${icon.download}${esc(t('starttiin.fetch'))}</button>
          <a class="btn btn-cancel" href="#/import">${esc(t('common.cancel'))}</a>
        </div>
      </form>

      <aside class="card side-card format-card">
        <h2>${esc(t('starttiin.mapTitle'))}</h2>
        <p>${esc(t('starttiin.mapText'))}</p>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead><tr><th scope="col">${esc(t('starttiin.col.field'))}</th><th scope="col">${esc(t('starttiin.col.becomes'))}</th></tr></thead>
            <tbody>${STARTTIIN_MAP.map(([f, k]) => `<tr><td class="mono">${esc(f)}</td><td>${esc(t(k))}</td></tr>`).join('')}</tbody>
          </table>
        </div>
        <p>${esc(t('starttiin.nameNote'))}</p>
        <p>${esc(t('starttiin.eventNote'))}</p>
      </aside>
    </div>`;

  const form = el.querySelector('#st-form');
  const field = (id) => el.querySelector(id);
  field('#st-race').addEventListener('input', (e) => { st8.raceId = e.target.value; });
  field('#st-key').addEventListener('input', (e) => { st8.apiKey = e.target.value; });
  field('#st-size').addEventListener('input', (e) => { st8.groupSize = e.target.value; });
  form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => { st8.mode = r.value; }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alertEl = form.querySelector('#form-alert');
    alertEl.innerHTML = '';
    ['#e-race', '#e-key', '#e-size'].forEach((id) => { field(id).textContent = ''; });
    const btn = form.querySelector('#fetch-btn');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
      const r = await api.post(`/competitions/${encodeURIComponent(st8.competitionId)}/import/starttiin/check`, {
        race_id: st8.raceId.trim(), api_key: st8.apiKey.trim(), group_size: st8.groupSize === '' ? null : Number(st8.groupSize), mode: st8.mode
      });
      const { starttiin, data, ...plan } = r;
      Object.assign(st8, { plan, info: starttiin, data, apiKey: '', hasKey: true, keyHint: starttiin.api_key_hint, raceId: starttiin.race_id,
        groupSize: starttiin.group_size, filter: 'all', showAll: false, skipErrors: true });
      drawCheck(ctx, starttiinSource(ctx));
    } catch (err) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (err.fieldErrors) {
        const map = { race_id: ['#e-race', '#st-race'], api_key: ['#e-key', '#st-key'], group_size: ['#e-size', '#st-size'] };
        let first = null;
        for (const [k, key] of Object.entries(err.fieldErrors)) {
          if (!map[k]) continue;
          field(map[k][0]).textContent = t(key);
          first = first || field(map[k][1]);
        }
        if (first) first.focus();
      } else {
        alertEl.innerHTML = errorBox(err);
      }
    }
  });
}

function starttiinSource(ctx) {
  const info = st8.info || {};
  const missing = info.missing_events || [];
  const fetched = info.fetched_at ? formatDateTime(info.fetched_at) : '';
  return {
    state: st8,
    crumb: t('starttiin.title'),
    introName: `starttiin.fi · ${info.race_id || ''}${fetched ? ` · ${t('starttiin.fetchedAt', { time: fetched })}` : ''}`,
    stepNames: STARTTIIN_STEPS,
    showStartOrder: true,
    blockedHtml: missing.length ? `
      <div class="alert alert-error" role="alert">
        <strong>${esc(t('starttiin.missingTitle', { n: missing.length }))}</strong>
        <ul>${missing.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
        <p>${esc(t('starttiin.missingText'))}</p>
      </div>` : '',
    importPath: `/competitions/${encodeURIComponent(st8.competitionId)}/import/starttiin`,
    importBody: () => ({ race_id: info.race_id, data: st8.data, group_size: info.group_size, mode: st8.mode, skipErrors: st8.skipErrors }),
    doneSource: `starttiin.fi · ${info.race_id || ''}`,
    reset: () => Object.assign(st8, { plan: null, info: null, data: null, step: 1 }),
    back: () => { drawStarttiinFetch(ctx); ctx.el.querySelector('#fetch-btn').focus(); }
  };
}
