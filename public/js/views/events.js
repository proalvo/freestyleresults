// Events of the active competition: list, add, edit with phases, delete.
import { api } from '../api.js';
import { t, formatDateTime } from '../i18n.js';
import { esc, toast, icons } from '../util.js';
import { confirmDelete } from '../dialogs.js';
import { rangeLabel, hasRange, inRange, phaseSummary } from '../ranges.js';

const EVENT_STATUSES = ['draft', 'running', 'finished'];
const RANKINGS = ['best', 'sum2'];

const icon = {
  up: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>'
};

const eventBadge = (s) => `<span class="badge badge-ev-${esc(s)}">${esc(t(`status.${s}`))}</span>`;
const phaseBadge = (s) => `<span class="badge badge-ph-${esc(s)}">${esc(t(`phaseStatus.${s}`))}</span>`;
const errorBox = (err) => `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
const loading = (el) => { el.innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`; };

function needCompetition({ el, app }) {
  if (app.activeCompetition) return false;
  el.innerHTML = `
    <h1>${esc(t('menu.events'))}</h1>
    <p>${esc(t('common.selectCompetitionFirst'))}</p>
    <div><a class="btn btn-primary" href="#/competitions">${esc(t('common.toCompetitions'))}</a></div>`;
  return true;
}

function options(list, value) {
  return list.map(([v, label]) =>
    `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

// ---------------------------------------------------------------------
// List
// ---------------------------------------------------------------------
export async function renderList(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx)) return;
  if (!el.querySelector('.events-list')) loading(el);

  let data;
  try {
    data = await api.get(`/competitions/${encodeURIComponent(app.activeCompetition.id)}/events`);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const items = data.items;

  const phaseChips = (phases) => phases.map((p) => {
    const mark = p.status === 'official' ? ' ✓' : p.status === 'running' ? ' ●' : '';
    return `<span class="phase-chip phase-chip-${esc(p.status)}">${esc(p.name)}${mark}</span>`;
  }).join('<span class="phase-sep" aria-hidden="true">·</span>');

  el.innerHTML = `
    <div class="events-list">
      <div class="page-head">
        <h1>${esc(t('menu.events'))}</h1>
        <a class="btn btn-primary" href="#/events/new">${icons.plus}${esc(t('events.add'))}</a>
      </div>
      <div class="card table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col" class="col-order">${esc(t('events.col.order'))}</th>
              <th scope="col">${esc(t('events.col.code'))}</th>
              <th scope="col">${esc(t('events.col.name'))}</th>
              <th scope="col">${esc(t('events.col.ruleSet'))}</th>
              <th scope="col">${esc(t('events.col.phases'))}</th>
              <th scope="col" class="num">${esc(t('events.col.entries'))}</th>
              <th scope="col">${esc(t('events.col.status'))}</th>
              <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
            </tr>
          </thead>
          <tbody>
            ${items.map((e, i) => `
              <tr>
                <td class="nowrap order-cell">
                  <button type="button" class="icon-btn" data-move="up" data-id="${esc(e.id)}" ${i === 0 ? 'disabled' : ''}
                    aria-label="${esc(t('events.moveUp', { code: e.code }))}">${icon.up}</button>
                  <button type="button" class="icon-btn" data-move="down" data-id="${esc(e.id)}" ${i === items.length - 1 ? 'disabled' : ''}
                    aria-label="${esc(t('events.moveDown', { code: e.code }))}">${icon.down}</button>
                </td>
                <td class="strong">${esc(e.code)}</td>
                <td>${esc(e.name)}</td>
                <td>${esc(e.rule_set_name)}</td>
                <td class="phase-chips">${phaseChips(e.phases)}</td>
                <td class="num">${e.entry_count}</td>
                <td>${eventBadge(e.status)}</td>
                <td class="actions"><a class="btn btn-primary btn-sm" href="#/events/${encodeURIComponent(e.id)}">${esc(t('competitions.edit'))}</a></td>
              </tr>`).join('')}
          </tbody>
        </table>
        ${items.length ? '' : `<p class="empty">${esc(t('events.empty'))}</p>`}
      </div>
      <p class="hint">${esc(t('events.hint'))}</p>
    </div>`;

  el.querySelector('tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-move]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api.post(`/events/${encodeURIComponent(btn.dataset.id)}/move`, { direction: btn.dataset.move });
      await renderList(ctx);
      // Keep keyboard focus on the moved row's same button where possible.
      const again = el.querySelector(`[data-id="${CSS.escape(btn.dataset.id)}"][data-move="${btn.dataset.move}"]`);
      if (again && !again.disabled) again.focus();
    } catch (err) {
      btn.disabled = false;
      toast(t(err.key), 'error');
    }
  });
}

// ---------------------------------------------------------------------
// Shared form pieces
// ---------------------------------------------------------------------
function field(name, label, control, { help, span, required } = {}) {
  return `
    <div class="field${span ? ` span-${span}` : ''}" data-field="${name}">
      <label for="f-${name}">${esc(label)}${required ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>
      <span class="help" id="h-${name}">${help ? esc(help) : '&nbsp;'}</span>
      ${control}
      <span class="field-error" id="e-${name}" hidden></span>
    </div>`;
}

// Progression menu, grouped (ICF 2026, …, Other). With a known number of
// athletes, the systems meant for it are marked ✓. The progression is chosen on its
// own: it doesn't depend on the rule set. None = a single final.
function progressionOptions(lookups, value, athletes) {
  const opt = (v, label) => `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
  const groups = new Map();
  for (const p of lookups.progressions) {
    const g = p.group_name || t('events.otherGroup');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(p);
  }
  const label = (p) => {
    const base = p.group_name && hasRange(p) ? rangeLabel(p) : p.name;
    const mark = athletes > 0 && hasRange(p) && inRange(p, athletes) ? `  ${t('events.matchesMark', { n: athletes })}` : '';
    return `${base} · ${phaseSummary(p.phases)}${mark}`;
  };
  return opt('', t('events.noProgression'))
    + [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((p) => opt(p.id, label(p))).join('')}</optgroup>`).join('');
}

function rulesFields(lookups, ruleSetId, progressionId, { disabled, progSpan = 1, athletes = 0 }) {
  const rsOptions = lookups.ruleSets.map((r) => [r.id, r.name]);
  const dis = disabled ? ' disabled' : '';
  return `
    ${field('rule_set_id', t('events.ruleSet'),
      `<select id="f-rule_set_id" name="rule_set_id"${dis} aria-describedby="h-rule_set_id e-rule_set_id">${options(rsOptions, ruleSetId)}</select>`,
      { required: true })}
    ${field('progression_system_id', t('events.progression'),
      `<select id="f-progression_system_id" name="progression_system_id"${dis} aria-describedby="h-progression_system_id e-progression_system_id prog-check">${progressionOptions(lookups, progressionId, athletes)}</select>`,
      { help: t('events.progressionHelp'), span: progSpan > 1 ? progSpan : 0 })}`;
}

function progressionById(lookups, id) {
  return (id && lookups.progressions.find((p) => p.id === id)) || null;
}

function makeErrorHandling(form) {
  const clear = () => {
    form.querySelector('#form-alert').innerHTML = '';
    form.querySelectorAll('.has-error').forEach((f) => f.classList.remove('has-error'));
    form.querySelectorAll('.field-error').forEach((e) => { e.hidden = true; e.textContent = ''; });
    form.querySelectorAll('[aria-invalid]').forEach((e) => { e.removeAttribute('aria-invalid'); e.removeAttribute('title'); });
  };
  const show = (fieldErrors, err) => {
    let first = null;
    const phaseLines = [];
    for (const [name, key] of Object.entries(fieldErrors || {})) {
      const m = name.match(/^phases\.(\d+)\.(\w+)$/);
      if (m) {
        const row = form.querySelector(`tr[data-index="${m[1]}"]`);
        const ctrl = row && (row.querySelector(`[data-f="${m[2]}"]`) || row.querySelector('input, select'));
        if (ctrl) {
          ctrl.setAttribute('aria-invalid', 'true');
          ctrl.setAttribute('title', t(key));
          first = first || ctrl;
        }
        const phaseName = row ? row.dataset.name : `#${Number(m[1]) + 1}`;
        phaseLines.push(`${phaseName} – ${t(`phase.field.${m[2]}`)}: ${t(key)}`);
        continue;
      }
      const wrap = form.querySelector(`.field[data-field="${name}"]`);
      if (!wrap) continue;
      wrap.classList.add('has-error');
      const msg = wrap.querySelector('.field-error');
      msg.textContent = t(key);
      msg.hidden = false;
      const ctrl = wrap.querySelector('input, select');
      ctrl.setAttribute('aria-invalid', 'true');
      first = first || ctrl;
    }
    form.querySelector('#form-alert').innerHTML = `
      <div class="alert alert-error" role="alert">
        ${esc(t(err.key || 'error.server'))}
        ${phaseLines.length ? `<ul>${phaseLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
      </div>`;
    if (first) first.focus();
  };
  return { clear, show };
}

// ---------------------------------------------------------------------
// Add event
// ---------------------------------------------------------------------
export async function renderAdd(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx)) return;
  loading(el);

  let lookups, comp;
  try {
    [lookups, comp] = await Promise.all([
      api.get('/event-lookups'),
      api.get(`/competitions/${encodeURIComponent(app.activeCompetition.id)}`)
    ]);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const defaultRs = lookups.ruleSets.find((r) => r.id === comp.default_rule_set_id) || lookups.ruleSets[0];
  const defaultRsName = defaultRs ? defaultRs.name : '';

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/events">${esc(t('menu.events'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(t('events.new'))}</span>
    </nav>
    <div class="page-head"><h1 id="form-title">${esc(t('events.add'))}</h1></div>

    <div class="form-layout">
      <form class="card form" id="event-form" novalidate aria-labelledby="form-title">
        <div id="form-alert"></div>
        <fieldset class="grid-3">
          <legend>${esc(t('events.event'))}</legend>
          ${field('code', t('events.code'), '<input id="f-code" name="code" type="text" maxlength="20" class="upper" autocomplete="off" aria-describedby="h-code e-code">', { help: t('events.codeHelp'), required: true })}
          ${field('name', t('events.name'), '<input id="f-name" name="name" type="text" maxlength="200" aria-describedby="h-name e-name">', { span: 2, required: true })}
        </fieldset>
        <fieldset class="grid-2" id="rules">
          <legend>${esc(t('events.rules'))}</legend>
          ${rulesFields(lookups, defaultRs && defaultRs.id, '', { disabled: false })}
        </fieldset>
        ${lookups.ruleSets.length ? '' : `<p class="alert alert-error">${esc(t('events.noRuleSets'))}</p>`}
        <div class="form-actions">
          <button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>
          <a class="btn btn-cancel" href="#/events">${esc(t('common.cancel'))}</a>
        </div>
      </form>

      <aside class="card side-card phase-preview" aria-live="polite">
        <h2>${esc(t('events.phasesCreated'))}</h2>
        <p class="muted" id="preview-from"></p>
        <ol id="preview-list"></ol>
      </aside>
    </div>`;

  const form = el.querySelector('#event-form');
  const rsSel = form.querySelector('#f-rule_set_id');
  const progSel = form.querySelector('#f-progression_system_id');
  const codeEl = form.querySelector('#f-code');
  if (defaultRsName) form.querySelector('#h-rule_set_id').textContent = t('events.competitionDefault', { name: defaultRsName });

  const drawPreview = () => {
    const prog = progressionById(lookups, progSel.value);
    const phases = prog && prog.phases.length ? prog.phases : [{ name: 'Final', ranking: 'best', advance_count: null }];
    el.querySelector('#preview-from').textContent = prog ? t('events.previewFrom', { name: prog.name }) : t('events.finalOnly');
    el.querySelector('#preview-list').innerHTML = phases.map((p, i) => {
      const last = i === phases.length - 1;
      const advance = last ? '' : ` · ${p.advance_count ? t('events.topAdvance', { n: p.advance_count }) : t('events.advanceLater')}`;
      return `<li><div class="strong">${i + 1} · ${esc(p.name)}</div>
        <div class="muted small">${esc(t(`ranking.${p.ranking}`))}${esc(advance)}</div></li>`;
    }).join('');
  };
  progSel.addEventListener('change', drawPreview);
  codeEl.addEventListener('input', () => { codeEl.value = codeEl.value.toUpperCase(); });
  drawPreview();
  codeEl.focus();

  const errs = makeErrorHandling(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errs.clear();
    const body = {
      code: codeEl.value, name: form.querySelector('#f-name').value,
      rule_set_id: rsSel.value, progression_system_id: progSel.value
    };
    const saveBtn = form.querySelector('#save-btn');
    saveBtn.disabled = true;
    try {
      const saved = await api.post(`/competitions/${encodeURIComponent(app.activeCompetition.id)}/events`, body);
      toast(t('common.saved'));
      app.navigate(`/events/${saved.id}`);
    } catch (err) {
      saveBtn.disabled = false;
      errs.show(err.fieldErrors, err);
    }
  });
}

// ---------------------------------------------------------------------
// Edit event + phases
// ---------------------------------------------------------------------
export async function renderEdit(ctx, eventId) {
  const { el, app } = ctx;
  if (needCompetition(ctx)) return;
  loading(el);

  let lookups, ev;
  try {
    [lookups, ev] = await Promise.all([api.get('/event-lookups'), api.get(`/events/${encodeURIComponent(eventId)}`)]);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  if (ev.competition_id !== app.activeCompetition.id) {
    app.navigate('/events');
    return;
  }

  // Phase rows kept in memory so "Add phase" can append without losing edits.
  const rows = ev.phases.map((p) => ({ ...p }));
  const athletes = (ev.entry_count || 0) - (ev.withdrawn_count || 0);

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/events">${esc(t('menu.events'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(ev.name)}</span>
    </nav>
    <div class="page-head">
      <h1 id="form-title">${esc(ev.code)} · ${esc(ev.name)}</h1>
      ${eventBadge(ev.status)}
    </div>

    <div class="form-layout">
      <form class="card form form-wide" id="event-form" novalidate aria-labelledby="form-title">
        <div id="form-alert"></div>
        <fieldset class="grid-4">
          <legend>${esc(t('events.event'))}</legend>
          ${field('code', t('events.code'), `<input id="f-code" name="code" type="text" maxlength="20" class="upper" autocomplete="off" value="${esc(ev.code)}" aria-describedby="h-code e-code">`, { help: t('events.codeHelp'), required: true })}
          ${field('name', t('events.name'), `<input id="f-name" name="name" type="text" maxlength="200" value="${esc(ev.name)}" aria-describedby="h-name e-name">`, { span: 2, required: true })}
          ${field('status', t('events.status'), `<select id="f-status" name="status" aria-describedby="h-status e-status">${options(EVENT_STATUSES.map((s) => [s, t(`status.${s}`)]), ev.status)}</select>`)}
          ${rulesFields(lookups, ev.rule_set_id, ev.progression_system_id || '', { disabled: ev.has_runs, progSpan: 3, athletes })}
          <div class="span-4" id="prog-check" aria-live="polite"></div>
          <p class="note span-4" id="rules-note">${esc(t(ev.has_runs ? 'events.lockedNote' : 'events.recreateNote'))}</p>
        </fieldset>

        <section class="phases" aria-labelledby="phases-title">
          <div class="section-head">
            <h2 id="phases-title">${esc(t('events.phases'))}</h2>
            <button type="button" class="btn btn-primary btn-sm push-right" id="add-phase">${icons.plus}${esc(t('events.addPhase'))}</button>
          </div>
          <div class="table-wrap phase-table-wrap">
            <table class="data-table phase-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">${esc(t('phase.field.name'))}</th>
                  <th scope="col">${esc(t('phase.field.judge_count'))}</th>
                  <th scope="col">${esc(t('phase.field.ranking'))}</th>
                  <th scope="col">${esc(t('phase.field.advance_count'))}</th>
                  <th scope="col">${esc(t('phase.field.scheduled_start'))}</th>
                  <th scope="col">${esc(t('phase.field.status'))}</th>
                  <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
                </tr>
              </thead>
              <tbody id="phase-rows"></tbody>
            </table>
          </div>
          <p class="note">${esc(t('events.phasesNote'))}</p>
        </section>

        <div class="form-actions">
          <button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>
          <a class="btn btn-cancel" href="#/events">${esc(t('common.cancel'))}</a>
          <button type="button" class="btn btn-delete push-right" id="delete-btn">${icons.trash}${esc(t('events.delete'))}</button>
        </div>
      </form>
    </div>`;

  const form = el.querySelector('#event-form');
  const tbody = form.querySelector('#phase-rows');
  const codeEl = form.querySelector('#f-code');
  codeEl.addEventListener('input', () => { codeEl.value = codeEl.value.toUpperCase(); });

  const rowHtml = (p, i) => {
    const last = i === rows.length - 1;
    const label = (f) => esc(`${p.name || t('events.newPhase')} – ${t(`phase.field.${f}`)}`);
    const nameCell = p.id
      ? `<td class="strong">${esc(p.name)}</td>`
      : `<td><input type="text" data-f="name" value="${esc(p.name || '')}" placeholder="${esc(t('events.newPhase'))}" aria-label="${esc(t('events.newPhaseName'))}" class="in-name"></td>`;

    if (p.status === 'official') {   // read-only
      return `
        <tr data-index="${i}" data-name="${esc(p.name)}" class="is-readonly">
          <td>${i + 1}</td>${nameCell}
          <td>${p.judge_count}</td>
          <td>${esc(t(`ranking.${p.ranking}`))}</td>
          <td>${last ? '–' : esc(p.advance_count ?? '')}</td>
          <td class="nowrap">${p.scheduled_start ? esc(formatDateTime(p.scheduled_start)) : ''}</td>
          <td>${phaseBadge(p.status)}</td>
          <td class="actions">${startListLink(p)}</td>
        </tr>`;
    }
    const statusCell = ['pending', 'skipped'].includes(p.status)
      ? `<select data-f="status" aria-label="${label('status')}">${options([['pending', t('phaseStatus.pending')], ['skipped', t('phaseStatus.skipped')]], p.status)}</select>`
      : phaseBadge(p.status);
    return `
      <tr data-index="${i}" data-name="${esc(p.name || t('events.newPhase'))}" class="${p.status === 'skipped' ? 'is-skipped' : ''}">
        <td>${i + 1}</td>${nameCell}
        <td><select data-f="judge_count" aria-label="${label('judge_count')}">${options([[1, '1'], [2, '2'], [3, '3']], p.judge_count)}</select></td>
        <td><select data-f="ranking" aria-label="${label('ranking')}">${options(RANKINGS.map((r) => [r, t(`ranking.${r}`)]), p.ranking)}</select></td>
        <td>${last ? '<span class="muted">–</span>'
          : `<input type="number" min="1" step="1" data-f="advance_count" value="${esc(p.advance_count ?? '')}" class="in-num" aria-label="${label('advance_count')}">`}</td>
        <td><input type="datetime-local" data-f="scheduled_start" value="${esc(p.scheduled_start || '')}" aria-label="${label('scheduled_start')}"></td>
        <td>${statusCell}</td>
        <td class="actions">${startListLink(p)}</td>
      </tr>`;
  };
  const startListLink = (p) => (p.id && p.status !== 'skipped'
    ? `<a class="btn btn-primary btn-xs start-list" href="#/events/${encodeURIComponent(ev.id)}/phases/${encodeURIComponent(p.id)}">${esc(t('events.startList'))}</a>`
    : '');

  // Copy what's on screen back into `rows` (before redraws and on save).
  const readRows = () => {
    tbody.querySelectorAll('tr[data-index]').forEach((tr) => {
      const r = rows[Number(tr.dataset.index)];
      tr.querySelectorAll('[data-f]').forEach((c) => { r[c.dataset.f] = c.value; });
    });
  };
  const drawRows = () => {
    tbody.innerHTML = rows.map(rowHtml).join('');
  };
  tbody.addEventListener('change', (e) => {
    if (e.target.dataset.f === 'status') e.target.closest('tr').classList.toggle('is-skipped', e.target.value === 'skipped');
  });
  drawRows();

  form.querySelector('#add-phase').addEventListener('click', () => {
    readRows();
    const lastRow = rows[rows.length - 1];
    rows.push({ id: null, name: '', judge_count: lastRow ? lastRow.judge_count : 3, ranking: 'best',
      advance_count: null, scheduled_start: '', status: 'pending' });
    drawRows();
    tbody.querySelector('tr:last-child .in-name').focus();
  });

  // Changing the progression (only possible without runs) recreates the phases;
  // changing the rule set keeps them.
  const rsSel = form.querySelector('#f-rule_set_id');
  const progSel = form.querySelector('#f-progression_system_id');
  const origProg = progressionById(lookups, ev.progression_system_id);
  // Checks the chosen system against the number of entries. Only a guide: nothing
  // changes until the admin picks another system.
  const drawCheck = () => {
    const box = form.querySelector('#prog-check');
    const prog = progressionById(lookups, progSel.value);
    progSel.classList.remove('is-warn');
    if (!prog) { box.innerHTML = ''; return; }
    if (!athletes) {
      box.innerHTML = hasRange(prog) ? `<p class="note">${esc(t('events.progNoEntries', { name: prog.name }))}</p>` : '';
      return;
    }
    if (!hasRange(prog) || inRange(prog, athletes)) {
      box.innerHTML = hasRange(prog) ? `<p class="note note-ok">${esc(t('events.progMatch', { name: prog.name, n: athletes }))}</p>` : '';
      return;
    }
    progSel.classList.add('is-warn');
    const matching = lookups.progressions.filter((p) => hasRange(p) && inRange(p, athletes));
    const suggestion = matching.find((p) => p.group_name && p.group_name === prog.group_name) || matching[0];
    const name = (p) => (p.group_name && p.group_name === prog.group_name ? rangeLabel(p) : p.name);
    box.innerHTML = `
      <div class="warn-box" role="alert">
        <span class="warn-icon" aria-hidden="true">!</span>
        <div class="warn-text">
          <strong>${esc(t('events.progMismatch', { range: rangeLabel(prog), n: athletes }))}</strong>
          <span>${esc(ev.has_runs ? t('events.progLocked')
            : suggestion ? t('events.progSuggest', { name: suggestion.name }) : t('events.progNoSuggest', { n: athletes }))}</span>
        </div>
        ${suggestion && !ev.has_runs ? `<button type="button" class="btn btn-primary" id="use-prog" data-id="${esc(suggestion.id)}">${esc(t('events.useProg', { name: name(suggestion) }))}</button>` : ''}
      </div>`;
    const use = box.querySelector('#use-prog');
    if (use) use.addEventListener('click', () => {
      progSel.value = use.dataset.id;
      progSel.dispatchEvent(new Event('change'));
      progSel.focus();
    });
  };

  const onProgressionChange = () => {
    drawCheck();
    const now = progressionById(lookups, progSel.value);
    const willRecreate = (now && now.id) !== (origProg && origProg.id);
    const note = form.querySelector('#rules-note');
    note.textContent = t(willRecreate ? 'events.willRecreate' : 'events.recreateNote');
    note.classList.toggle('note-warn', willRecreate);
    form.querySelector('.phases').classList.toggle('is-disabled', willRecreate);
  };
  if (!ev.has_runs) progSel.addEventListener('change', onProgressionChange);
  drawCheck();

  const errs = makeErrorHandling(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errs.clear();
    readRows();
    const body = {
      row_version: ev.row_version,
      code: codeEl.value,
      name: form.querySelector('#f-name').value,
      status: form.querySelector('#f-status').value,
      rule_set_id: rsSel.value,
      progression_system_id: progSel.value,
      phases: rows.map((r) => ({
        id: r.id || undefined, row_version: r.row_version, name: r.name,
        judge_count: Number(r.judge_count), ranking: r.ranking,
        advance_count: r.advance_count === '' ? null : r.advance_count,
        scheduled_start: r.scheduled_start || null, status: r.status
      }))
    };
    const saveBtn = form.querySelector('#save-btn');
    saveBtn.disabled = true;
    try {
      await api.put(`/events/${encodeURIComponent(ev.id)}`, body);
      toast(t('common.saved'));
      app.navigate('/events');
    } catch (err) {
      saveBtn.disabled = false;
      errs.show(err.fieldErrors, err);
    }
  });

  form.querySelector('#delete-btn').addEventListener('click', () => {
    const marker = '\u0000';
    const html = esc(t('events.deleteText', { name: marker, phases: rows.filter((r) => r.id).length, entries: ev.entry_count }))
      .replace(marker, `<strong>${esc(ev.code)} · ${esc(ev.name)}</strong>`);
    const scored = ev.has_runs || rows.some((r) => r.status === 'official');
    confirmDelete({
      title: t('events.deleteTitle'),
      html,
      warning: scored ? t('events.deleteWarning') : '',
      label: t('events.deleteConfirm'),
      match: ev.code,
      onConfirm: async () => {
        await api.del(`/events/${encodeURIComponent(ev.id)}`);
        toast(t('events.deleted'));
        app.navigate('/events');
      }
    });
  });
}

