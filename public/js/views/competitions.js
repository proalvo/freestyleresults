// Competitions: list, add, edit active competition, delete.
import { api } from '../api.js';
import { t, formatDate, formatDateTime } from '../i18n.js';
import { esc, todayIso, toast, icons } from '../util.js';
import { COUNTRIES } from '../countries.js';
import { slugFromName, slugify } from '../slug.js';

const STATUSES = ['draft', 'active', 'finished', 'archived'];
const TYPES = ['national', 'international', 'mixed'];

// "freestyleresults.com/results/" in front of the address field (or "…/" when not connected).
function sitePrefix(website) {
  return website && website.url ? `${website.url.replace(/^https?:\/\//, '')}/` : '…/';
}

// The line under the address field: the address the website gave, or why there is none yet.
function addressStatus(c, website) {
  if (!website || !website.connected) return `<span class="muted">${esc(t('form.slugNotConnected'))}</span>`;
  if (!c || !c.is_public) return `<span class="muted">${esc(t('form.slugNotPublic'))}</span>`;
  if (!c.public_url) return `<span class="muted">${esc(t('form.slugWaiting'))}</span>`;
  const link = `<a href="${esc(c.public_url)}" target="_blank" rel="noopener">${esc(c.public_url.replace(/^https?:\/\//, ''))}</a>`;
  const other = c.slug && c.public_slug && c.public_slug !== c.slug;
  return `${esc(t('form.slugPublic'))} ${link}${other
    ? `<span class="slug-warn" role="note">${esc(t('form.slugDiffers', { asked: c.slug, used: c.public_slug }))}</span>` : ''}`;
}

let lastWebsite = null;
let formCompetitionId = null;   // the competition the open form shows

// Live update of the address line when the website answers (competitions:changed).
export async function refreshAddress({ el }) {
  const box = el.querySelector('#slug-status');
  const id = formCompetitionId;
  if (!box || !id) return;
  try {
    const c = await api.get(`/competitions/${encodeURIComponent(id)}`);
    if (id === formCompetitionId && el.contains(box)) box.innerHTML = addressStatus(c, lastWebsite);
  } catch { /* keep the old line */ }
}

// Kept between renders so live refreshes don't reset what the user typed.
const filters = { q: '', status: 'notArchived' };

function statusBadge(status) {
  return `<span class="badge badge-${esc(status)}">${esc(t(`status.${status}`))}</span>`;
}

function dateRange(start, end) {
  if (!start && !end) return '';
  if (!end || start === end) return esc(formatDate(start || end));
  return `${esc(formatDate(start))} – ${esc(formatDate(end))}`;
}

function errorBox(err) {
  return `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
}

// ---------------------------------------------------------------------
// List
// ---------------------------------------------------------------------
export async function renderList({ el, app }) {
  const hadFocus = document.activeElement && document.activeElement.id === 'search';
  if (!el.querySelector('.competitions-list')) {
    el.innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`;
  }

  let data;
  try {
    data = await api.get('/competitions');
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }

  el.innerHTML = `
    <div class="competitions-list">
      <div class="page-head">
        <h1>${esc(t('competitions.title'))}</h1>
        <a class="btn btn-primary" href="#/competitions/new">${icons.plus}${esc(t('competitions.add'))}</a>
      </div>

      <div class="filters">
        <label for="search">${esc(t('competitions.search'))}</label>
        <input id="search" type="search" value="${esc(filters.q)}" placeholder="${esc(t('competitions.searchPlaceholder'))}">
        <label for="status-filter">${esc(t('competitions.statusFilter'))}</label>
        <select id="status-filter">
          <option value="notArchived">${esc(t('competitions.filter.notArchived'))}</option>
          <option value="all">${esc(t('competitions.filter.all'))}</option>
          ${STATUSES.map((s) => `<option value="${s}">${esc(t(`status.${s}`))}</option>`).join('')}
        </select>
      </div>

      <div class="card table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">${esc(t('competitions.col.name'))}</th>
              <th scope="col">${esc(t('competitions.col.venue'))}</th>
              <th scope="col">${esc(t('competitions.col.country'))}</th>
              <th scope="col">${esc(t('competitions.col.dates'))}</th>
              <th scope="col" class="num">${esc(t('competitions.col.events'))}</th>
              <th scope="col">${esc(t('competitions.col.status'))}</th>
              <th scope="col">${esc(t('competitions.col.public'))}</th>
              <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
            </tr>
          </thead>
          <tbody id="rows"></tbody>
        </table>
        <p class="empty" id="empty" hidden></p>
      </div>
      <p class="hint">${esc(t('competitions.hint'))}</p>
    </div>`;

  const search = el.querySelector('#search');
  const statusFilter = el.querySelector('#status-filter');
  statusFilter.value = filters.status;

  const drawRows = () => {
    const q = filters.q.trim().toLowerCase();
    const rows = data.items.filter((c) => {
      if (filters.status === 'notArchived' && c.status === 'archived') return false;
      if (!['all', 'notArchived'].includes(filters.status) && c.status !== filters.status) return false;
      if (!q) return true;
      return [c.name, c.short_name, c.venue, c.city].some((v) => v && v.toLowerCase().includes(q));
    });

    el.querySelector('#rows').innerHTML = rows.map((c) => {
      const isActive = c.id === data.activeId;
      const place = [c.venue, c.city].filter(Boolean).join(', ');
      return `
        <tr class="${isActive ? 'is-active' : ''}">
          <td>
            <div class="strong">${esc(c.name)}</div>
            ${isActive ? `<div class="active-tag">${esc(t('competitions.activeTag'))}</div>` : ''}
          </td>
          <td>${esc(place)}</td>
          <td>${esc(c.country_code)}</td>
          <td class="nowrap">${dateRange(c.start_date, c.end_date)}</td>
          <td class="num">${c.event_count}</td>
          <td>${statusBadge(c.status)}</td>
          <td>${esc(t(c.is_public ? 'common.yes' : 'common.no'))}</td>
          <td class="actions">
            ${isActive
              ? `<a class="btn btn-primary btn-sm" href="#/competitions/edit">${esc(t('competitions.edit'))}</a>`
              : `<button type="button" class="btn btn-primary btn-sm" data-open="${esc(c.id)}">${esc(t('competitions.open'))}</button>`}
          </td>
        </tr>`;
    }).join('');

    const empty = el.querySelector('#empty');
    empty.hidden = rows.length > 0;
    empty.textContent = t(data.items.length ? 'competitions.noMatches' : 'competitions.empty');
  };

  search.addEventListener('input', () => { filters.q = search.value; drawRows(); });
  statusFilter.addEventListener('change', () => { filters.status = statusFilter.value; drawRows(); });

  el.querySelector('#rows').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-open]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await app.setActiveCompetition(btn.dataset.open);
      app.navigate('/competitions/edit');
    } catch (err) {
      btn.disabled = false;
      toast(t(err.key), 'error');
    }
  });

  drawRows();
  if (hadFocus) {
    search.focus();
    search.setSelectionRange(search.value.length, search.value.length);
  }
}

// ---------------------------------------------------------------------
// Add / edit form
// ---------------------------------------------------------------------
function field(name, label, control, { help, span, required } = {}) {
  return `
    <div class="field${span ? ` span-${span}` : ''}" data-field="${name}">
      <label for="f-${name}">${esc(label)}${required ? ` <span class="req" aria-hidden="true">*</span>` : ''}</label>
      ${help ? `<span class="help" id="h-${name}">${esc(help)}</span>` : ''}
      ${control}
      <span class="field-error" id="e-${name}" hidden></span>
    </div>`;
}

function input(name, value, attrs = '') {
  return `<input id="f-${name}" name="${name}" value="${esc(value)}" aria-describedby="h-${name} e-${name}" ${attrs}>`;
}

function select(name, value, options) {
  return `<select id="f-${name}" name="${name}" aria-describedby="h-${name} e-${name}">
    ${options.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('')}
  </select>`;
}

function timeZones(current) {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* old browser */ }
  if (current && !zones.includes(current)) zones = [current, ...zones];
  return zones.map((z) => [z, z]);
}

export async function renderForm({ el, app }, { mode }) {
  const isEdit = mode === 'edit';
  if (isEdit && !app.activeCompetition) {
    app.navigate('/competitions');
    return;
  }
  el.innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`;

  let lookups;
  let comp = null;
  try {
    [lookups, comp] = await Promise.all([
      api.get('/lookups'),
      isEdit ? api.get(`/competitions/${encodeURIComponent(app.activeCompetition.id)}`) : null
    ]);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }

  const today = todayIso();
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const defaultLanguage = (lookups.languages.find((l) => l.is_default) || {}).code || 'en';
  const v = comp || {
    name: '', short_name: '', status: 'draft', venue: '', city: '', country_code: '',
    start_date: today, end_date: today,
    time_zone: localZone,
    default_rule_set_id: '', default_language: defaultLanguage, is_public: 0, competition_type: 'national'
  };

  const title = isEdit ? v.name : t('competitions.add');
  const crumb = isEdit ? v.name : t('competitions.new');

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/competitions">${esc(t('competitions.title'))}</a>
      <span aria-hidden="true">›</span>
      <span aria-current="page">${esc(crumb)}</span>
    </nav>
    <div class="page-head">
      <h1 id="form-title">${esc(title)}</h1>
      ${isEdit ? statusBadge(v.status) : ''}
    </div>

    <div class="form-layout">
      <form class="card form" id="competition-form" novalidate aria-labelledby="form-title">
        <div id="form-alert"></div>

        <fieldset class="grid-2">
          <legend>${esc(t('form.general'))}</legend>
          ${field('name', t('form.name'), input('name', v.name, `type="text" maxlength="200" required placeholder="${esc(t('form.namePlaceholder'))}"`), { span: 2, required: true })}
          ${field('short_name', t('form.shortName'), input('short_name', v.short_name, 'type="text" maxlength="50"'), { help: t('form.shortNameHelp') })}
          ${field('status', t('form.status'), select('status', v.status, STATUSES.map((s) => [s, t(`status.${s}`)])))}
        </fieldset>

        <fieldset class="grid-3">
          <legend>${esc(t('form.placeTime'))}</legend>
          ${field('venue', t('form.venue'), input('venue', v.venue, 'type="text" maxlength="200"'))}
          ${field('city', t('form.city'), input('city', v.city, 'type="text" maxlength="200"'))}
          ${field('country_code', t('form.country'), input('country_code', v.country_code, 'type="text" maxlength="3" list="country-list" autocomplete="off" class="upper"'), { help: t('form.countryHelp') })}
          ${field('start_date', t('form.startDate'), input('start_date', v.start_date, 'type="date"'))}
          ${field('end_date', t('form.endDate'), input('end_date', v.end_date, `type="date" min="${esc(v.start_date || '')}"`))}
          ${field('time_zone', t('form.timeZone'), select('time_zone', v.time_zone || localZone, timeZones(v.time_zone || localZone)))}
        </fieldset>
        <datalist id="country-list">
          ${COUNTRIES.map(([code, name]) => `<option value="${code}">${esc(name)}</option>`).join('')}
        </datalist>

        <fieldset class="grid-2">
          <legend>${esc(t('form.settings'))}</legend>
          ${field('default_rule_set_id', t('form.ruleSet'),
            select('default_rule_set_id', v.default_rule_set_id, [['', t('common.none')], ...lookups.ruleSets.map((r) => [r.id, r.name])]),
            { help: t('form.ruleSetHelp') })}
          ${field('default_language', t('form.language'),
            select('default_language', v.default_language, lookups.languages.map((l) => [l.code, l.name])),
            { help: t('form.languageHelp') })}
          <div class="field span-2" data-field="competition_type" role="radiogroup" aria-labelledby="l-competition_type" aria-describedby="h-competition_type">
            <span class="label" id="l-competition_type">${esc(t('form.competitionType'))}</span>
            <span class="help" id="h-competition_type">${esc(t('form.competitionTypeHelp'))}</span>
            <div class="radio-row">
              ${TYPES.map((ct) => `<label class="radio-option"><input type="radio" name="competition_type" value="${ct}"${(v.competition_type || 'national') === ct ? ' checked' : ''}>${esc(t(`competitionType.${ct}`))}</label>`).join('')}
            </div>
            <span class="field-error" id="e-competition_type" hidden></span>
          </div>
          <label class="checkbox span-2">
            <input type="checkbox" name="is_public" id="f-is_public"${v.is_public ? ' checked' : ''}>
            ${esc(t('form.isPublic'))}
          </label>
          <div class="field span-2" data-field="slug">
            <label for="f-slug">${esc(t('form.slug'))}</label>
            <span class="help" id="h-slug">${esc(t(isEdit ? 'form.slugHelpEdit' : 'form.slugHelp'))}</span>
            <div class="slug-input">
              <span class="slug-prefix" aria-hidden="true">${esc(sitePrefix(lookups.website))}</span>
              <input id="f-slug" name="slug" value="${esc(v.slug || '')}" maxlength="80" autocomplete="off" spellcheck="false"
                     aria-describedby="h-slug e-slug slug-status" inputmode="url">
            </div>
            <span class="field-error" id="e-slug" hidden></span>
            <div class="slug-status" id="slug-status" aria-live="polite">${addressStatus(comp, lookups.website)}</div>
          </div>
        </fieldset>

        <div class="form-actions">
          <button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>
          <a class="btn btn-cancel" href="#/competitions">${esc(t('common.cancel'))}</a>
          ${isEdit ? `<button type="button" class="btn btn-delete push-right" id="delete-btn">${icons.trash}${esc(t('edit.deleteCompetition'))}</button>` : ''}
        </div>
      </form>

      ${isEdit ? `
      <aside class="side">
        <section class="card side-card record">
          <h2>${esc(t('edit.record'))}</h2>
          <span>${esc(t('edit.created', { date: formatDateTime(comp.created_at) }))}</span>
          <span>${esc(t('edit.updated', { date: formatDateTime(comp.updated_at) }))}</span>
        </section>
      </aside>` : ''}
    </div>`;

  const form = el.querySelector('#competition-form');
  const startEl = form.querySelector('#f-start_date');
  const endEl = form.querySelector('#f-end_date');
  const countryEl = form.querySelector('#f-country_code');
  const nameEl = form.querySelector('#f-name');
  const slugEl = form.querySelector('#f-slug');
  let rowVersion = comp ? comp.row_version : null;
  lastWebsite = lookups.website;
  formCompetitionId = isEdit ? comp.id : null;

  // Address: made from the name while a new competition is being added. A saved
  // competition keeps its address (links to it stay valid) unless it is changed here.
  let slugTouched = isEdit;
  if (!isEdit) slugEl.value = slugFromName(nameEl.value);
  nameEl.addEventListener('input', () => { if (!slugTouched) slugEl.value = nameEl.value.trim() ? slugFromName(nameEl.value) : ''; });
  slugEl.addEventListener('input', () => { slugTouched = slugEl.value !== ''; });
  slugEl.addEventListener('change', () => {
    // Tidy what was typed: "Helsinki Open 2026" → "helsinki-open-2026".
    const tidy = slugify(slugEl.value.replace(/-+$/, ''));
    slugEl.value = tidy;
    if (!tidy) { slugTouched = isEdit ? true : false; if (!isEdit) slugEl.value = slugFromName(nameEl.value); }
  });

  // Keep the end date on or after the start date.
  startEl.addEventListener('change', () => {
    endEl.min = startEl.value;
    if (startEl.value && (!endEl.value || endEl.value < startEl.value)) endEl.value = startEl.value;
  });
  countryEl.addEventListener('input', () => { countryEl.value = countryEl.value.toUpperCase(); });

  const clearErrors = () => {
    form.querySelector('#form-alert').innerHTML = '';
    form.querySelectorAll('.field.has-error').forEach((f) => f.classList.remove('has-error'));
    form.querySelectorAll('.field-error').forEach((e) => { e.hidden = true; e.textContent = ''; });
    form.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid'));
  };

  const showErrors = (fieldErrors) => {
    let first = null;
    for (const [name, key] of Object.entries(fieldErrors)) {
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
    if (first) first.focus();
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors();

    const fd = new FormData(form);
    const body = Object.fromEntries(
      ['name', 'short_name', 'status', 'venue', 'city', 'country_code', 'start_date', 'end_date',
        'time_zone', 'default_rule_set_id', 'default_language'].map((k) => [k, (fd.get(k) || '').toString()])
    );
    body.is_public = form.querySelector('#f-is_public').checked;
    body.competition_type = (fd.get('competition_type') || 'national').toString();
    // An address made from the name is sent empty: the server makes it unique (…-2).
    body.slug = slugTouched ? slugEl.value.trim() : '';

    // Quick client-side checks; the server validates again.
    const local = {};
    if (!body.name.trim()) local.name = 'validation.required';
    if (body.start_date && body.end_date && body.end_date < body.start_date) local.end_date = 'validation.endBeforeStart';
    if (Object.keys(local).length) { showErrors(local); return; }

    const saveBtn = form.querySelector('#save-btn');
    saveBtn.disabled = true;
    try {
      if (isEdit) {
        const saved = await api.put(`/competitions/${encodeURIComponent(comp.id)}`, { ...body, row_version: rowVersion });
        rowVersion = saved.row_version;
        app.updateActive({ id: saved.id, name: saved.name, short_name: saved.short_name });
        toast(t('common.saved'));
        app.navigate('/competitions');
      } else {
        const saved = await api.post('/competitions', body);
        app.updateActive({ id: saved.id, name: saved.name, short_name: saved.short_name });
        toast(t('common.saved'));
        app.navigate('/competitions/edit');
      }
    } catch (err) {
      saveBtn.disabled = false;
      if (err.fieldErrors) showErrors(err.fieldErrors);
      form.querySelector('#form-alert').innerHTML = errorBox(err);
      // The website already has the address: offer the free one it suggests.
      const suggestion = err.data && err.data.slug_suggestion;
      if (suggestion && err.fieldErrors && err.fieldErrors.slug) {
        const msg = form.querySelector('#e-slug');
        msg.innerHTML = `${esc(t(err.fieldErrors.slug, { suggestion }))}
          <button type="button" class="btn btn-xs btn-primary slug-use" id="slug-use">${esc(t('form.slugUse', { suggestion }))}</button>`;
        msg.querySelector('#slug-use').addEventListener('click', () => {
          slugEl.value = suggestion;
          slugTouched = true;
          msg.hidden = true;
          form.querySelector('.field[data-field="slug"]').classList.remove('has-error');
          slugEl.removeAttribute('aria-invalid');
          slugEl.focus();
        });
      }
    }
  });

  if (isEdit) {
    form.querySelector('#delete-btn').addEventListener('click', () => openDeleteDialog(app, comp));
  } else {
    form.querySelector('#f-name').focus();
  }
}

// ---------------------------------------------------------------------
// Delete confirmation
// ---------------------------------------------------------------------
function openDeleteDialog(app, comp) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'dlg-title');

  // Translation text is escaped; only the bold name is inserted as markup.
  const marker = '\u0000';
  const text = esc(t('delete.text', { name: marker, events: comp.event_count }))
    .replace(marker, `<strong>${esc(comp.name)}</strong>`);

  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="dlg-title">${esc(t('delete.title'))}</h2>
      <p>${text}</p>
      <div class="field">
        <label for="dlg-confirm">${esc(t('delete.confirmLabel'))}</label>
        <input id="dlg-confirm" type="text" autocomplete="off" placeholder="${esc(comp.name)}">
      </div>
      <div id="dlg-alert"></div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" class="btn btn-cancel">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn-delete" id="dlg-delete" disabled>${esc(t('common.delete'))}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);

  const confirmInput = dlg.querySelector('#dlg-confirm');
  const deleteBtn = dlg.querySelector('#dlg-delete');
  confirmInput.addEventListener('input', () => {
    deleteBtn.disabled = confirmInput.value.trim() !== comp.name.trim();
  });
  confirmInput.addEventListener('keydown', (e) => {
    // Enter would submit the dialog form (= cancel); delete instead when allowed.
    if (e.key === 'Enter') { e.preventDefault(); if (!deleteBtn.disabled) deleteBtn.click(); }
  });

  deleteBtn.addEventListener('click', async () => {
    deleteBtn.disabled = true;
    try {
      await api.del(`/competitions/${encodeURIComponent(comp.id)}`);
      dlg.close();
      if (app.activeCompetition && app.activeCompetition.id === comp.id) app.updateActive(null);
      toast(t('delete.done'));
      app.navigate('/competitions');
    } catch (err) {
      deleteBtn.disabled = false;
      dlg.querySelector('#dlg-alert').innerHTML = errorBox(err);
    }
  });

  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  confirmInput.focus();
}
