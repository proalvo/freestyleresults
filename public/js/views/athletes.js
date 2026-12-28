// Athletes of the active competition: list with seeding, add / edit, remove.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast, icons } from '../util.js';
import { confirmDelete } from '../dialogs.js';
import { COUNTRIES } from '../countries.js';
import { rangeLabel, hasRange, inRange } from '../ranges.js';

const ENTRY_STATUSES = ['entered', 'withdrawn', 'dsq'];
// Kept while moving between pages, so returning to the list keeps the filters.
const filters = { q: '', eventId: '', status: '' };
// Set by the import page; shown once at the top of the list.
// Kept for a short while, so a live refresh right after the import doesn't hide it.
let flash = null;
export function setFlash(html) { flash = { html, until: Date.now() + 15000 }; }

const icon = {
  up: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  upload: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M6 10l6-6 6 6M4 20h16"/></svg>'
};
const errorBox = (err) => `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
const loading = (el) => { el.innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`; };
const statusBadge = (s) => `<span class="badge badge-en-${esc(s)}">${esc(t(`entryStatus.${s}`))}</span>`;
const fullName = (a) => `${a.first_name} ${a.last_name}`;
const dash = '<span class="muted">–</span>';

function needCompetition({ el, app }, titleKey) {
  if (app.activeCompetition) return false;
  el.innerHTML = `
    <h1>${esc(t(titleKey))}</h1>
    <p>${esc(t('common.selectCompetitionFirst'))}</p>
    <div><a class="btn btn-primary" href="#/competitions">${esc(t('common.toCompetitions'))}</a></div>`;
  return true;
}
export { needCompetition };

// ---------------------------------------------------------------------
// List
// ---------------------------------------------------------------------
export async function renderList(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx, 'menu.athletes')) return;
  if (!el.querySelector('.athletes-list')) loading(el);
  let data;
  try {
    data = await api.get(`/competitions/${encodeURIComponent(app.activeCompetition.id)}/athletes`);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const { items, events } = data;
  if (filters.eventId && !events.some((e) => e.id === filters.eventId)) filters.eventId = '';
  const banner = flash && flash.until > Date.now() ? flash.html : null;

  el.innerHTML = `
    <div class="athletes-list">
      <div class="page-head">
        <h1>${esc(t('menu.athletes'))}</h1>
        <div class="head-actions">
          <a class="btn btn-primary" href="#/import">${icon.upload}${esc(t('athletes.import'))}</a>
          <a class="btn btn-primary" href="#/athletes/new">${icons.plus}${esc(t('athletes.add'))}</a>
        </div>
      </div>
      ${banner ? `<div class="done-box" role="status">${banner}</div>` : ''}
      <div class="filter-grid">
        <div class="field grow-2"><label for="a-search">${esc(t('athletes.search'))}</label>
          <input id="a-search" type="search" value="${esc(filters.q)}" placeholder="${esc(t('athletes.searchPlaceholder'))}"></div>
        <div class="field"><label for="a-event">${esc(t('athletes.event'))}</label>
          <select id="a-event">
            <option value="">${esc(t('athletes.allEvents', { n: items.length }))}</option>
            ${events.map((e) => `<option value="${esc(e.id)}"${e.id === filters.eventId ? ' selected' : ''}>${esc(t('athletes.eventOption', { code: e.code, name: e.name, n: items.filter((i) => i.event_id === e.id).length }))}</option>`).join('')}
          </select></div>
        <div class="field"><label for="a-status">${esc(t('athletes.status'))}</label>
          <select id="a-status">
            <option value="">${esc(t('athletes.allStatuses'))}</option>
            ${ENTRY_STATUSES.map((s) => `<option value="${s}"${s === filters.status ? ' selected' : ''}>${esc(t(`entryStatus.${s}`))}</option>`).join('')}
          </select></div>
      </div>
      <div class="card table-wrap" id="a-table"></div>
      <p class="hint" id="a-hint"></p>
    </div>`;

  const draw = () => {
    const q = filters.q.trim().toLocaleLowerCase();
    const ev = events.find((e) => e.id === filters.eventId) || null;
    const rows = items.filter((i) => (!ev || i.event_id === ev.id)
      && (!filters.status || i.status === filters.status)
      && (!q || [fullName(i), i.bib, i.club_name, i.international_id, i.national_id, i.country_code]
        .some((v) => String(v || '').toLocaleLowerCase().includes(q))));
    // Seeding buttons: one event selected, no search/status filter, start list not made yet.
    const canMove = ev && !q && !filters.status && !ev.seed_locked;
    const count = ev ? ev.athlete_count : 0;
    const progNote = ev && hasRange(ev) ? ` · ${ev.progression_name} ${inRange(ev, count) ? '✓' : `– ${rangeLabel(ev)}`}` : '';
    el.querySelector('#a-table').innerHTML = `
      <table class="data-table">
        ${ev ? `<caption class="table-caption">${esc(t('athletes.caption', { code: ev.code, name: ev.name, n: count }))}${esc(progNote)}</caption>` : ''}
        <thead><tr>
          ${canMove ? `<th scope="col" class="col-order">${esc(t('athletes.col.order'))}</th>` : ''}
          ${ev ? '' : `<th scope="col">${esc(t('athletes.col.event'))}</th>`}
          <th scope="col" class="num">${esc(t('athletes.col.seed'))}</th>
          <th scope="col" class="num">${esc(t('athletes.col.bib'))}</th>
          <th scope="col">${esc(t('athletes.col.name'))}</th>
          <th scope="col">${esc(t('athletes.col.country'))}</th>
          <th scope="col">${esc(t('athletes.col.club'))}</th>
          <th scope="col" class="num">${esc(t('athletes.col.group'))}</th>
          <th scope="col">${esc(t('athletes.col.icf'))}</th>
          <th scope="col">${esc(t('athletes.col.status'))}</th>
          <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
        </tr></thead>
        <tbody>
          ${rows.map((i, k) => `
            <tr>
              ${canMove ? `<td class="nowrap order-cell">
                <button type="button" class="icon-btn" data-move="up" data-id="${esc(i.entry_id)}"${k === 0 ? ' disabled' : ''} aria-label="${esc(t('athletes.moveUp', { name: fullName(i) }))}">${icon.up}</button>
                <button type="button" class="icon-btn" data-move="down" data-id="${esc(i.entry_id)}"${k === rows.length - 1 ? ' disabled' : ''} aria-label="${esc(t('athletes.moveDown', { name: fullName(i) }))}">${icon.down}</button></td>` : ''}
              ${ev ? '' : `<td class="strong">${esc(i.event_code)}</td>`}
              <td class="num strong">${i.seed ?? dash}</td>
              <td class="num">${esc(i.bib) || dash}</td>
              <td class="strong">${esc(fullName(i))}</td>
              <td>${esc(i.country_code) || dash}</td>
              <td>${esc(i.club_name) || dash}</td>
              <td class="num">${i.start_group ?? dash}</td>
              <td>${esc(i.international_id) || dash}</td>
              <td>${statusBadge(i.status)}</td>
              <td class="actions"><a class="btn btn-primary btn-sm" href="#/athletes/${encodeURIComponent(i.athlete_id)}">${esc(t('athletes.edit'))}</a></td>
            </tr>`).join('')}
        </tbody>
      </table>
      ${rows.length ? '' : `<p class="empty">${esc(t(items.length ? 'athletes.noMatches' : 'athletes.empty'))}</p>`}`;
    el.querySelector('#a-hint').textContent = ev && ev.seed_locked ? t('athletes.seedLockedNote') : t('athletes.hint');
  };
  draw();

  el.querySelector('#a-search').addEventListener('input', (e) => { filters.q = e.target.value; draw(); });
  el.querySelector('#a-event').addEventListener('change', (e) => { filters.eventId = e.target.value; draw(); });
  el.querySelector('#a-status').addEventListener('change', (e) => { filters.status = e.target.value; draw(); });
  el.querySelector('#a-table').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-move]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api.post(`/entries/${encodeURIComponent(btn.dataset.id)}/move`, { direction: btn.dataset.move });
      await renderList(ctx);
      const again = el.querySelector(`[data-id="${CSS.escape(btn.dataset.id)}"][data-move="${btn.dataset.move}"]`);
      if (again && !again.disabled) again.focus();
    } catch (err) {
      btn.disabled = false;
      toast(t(err.key), 'error');
    }
  });
}

// ---------------------------------------------------------------------
// Add / edit
// ---------------------------------------------------------------------
export async function renderEdit(ctx, athleteId) {
  const { el, app } = ctx;
  flash = null;
  if (needCompetition(ctx, 'menu.athletes')) return;
  loading(el);
  const cid = encodeURIComponent(app.activeCompetition.id);
  const isNew = !athleteId;
  let lookups;
  let a;
  try {
    [lookups, a] = await Promise.all([
      api.get(`/competitions/${cid}/athlete-lookups`),
      isNew ? Promise.resolve({ first_name: '', last_name: '', entries: [] })
        : api.get(`/competitions/${cid}/athletes/${encodeURIComponent(athleteId)}`)
    ]);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const rows = a.entries.map((e) => ({ ...e }));
  const title = isNew ? t('athletes.new') : fullName(a);
  const countryKnown = !a.country_code || COUNTRIES.some(([c]) => c === a.country_code);

  const field = (name, label, control, { help, required } = {}) => `
    <div class="field" data-field="${name}">
      <label for="f-${name}">${esc(label)}${required ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>
      <span class="help" id="h-${name}">${help ? esc(help) : '&nbsp;'}</span>
      ${control}
      <span class="field-error" id="e-${name}" hidden></span>
    </div>`;
  const input = (name, value, max, extra = '') =>
    `<input id="f-${name}" type="text" maxlength="${max}" value="${esc(value ?? '')}" aria-describedby="h-${name} e-${name}"${extra}>`;

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/athletes">${esc(t('menu.athletes'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(title)}</span>
    </nav>
    <div class="page-head"><h1 id="form-title">${esc(title)}</h1></div>
    <div class="form-layout">
    <form class="card form form-wide athlete-form" id="athlete-form" novalidate aria-labelledby="form-title">
      <div id="form-alert"></div>
      <fieldset class="grid-3">
        <legend>${esc(t('athletes.athlete'))}</legend>
        ${field('first_name', t('athletes.firstName'), input('first_name', a.first_name, 50), { required: true })}
        ${field('last_name', t('athletes.lastName'), input('last_name', a.last_name, 50), { required: true })}
        ${field('country_code', t('athletes.country'), `<select id="f-country_code" aria-describedby="h-country_code e-country_code">
            <option value="">${esc(t('common.none'))}</option>
            ${countryKnown ? '' : `<option value="${esc(a.country_code)}" selected>${esc(a.country_code)}</option>`}
            ${COUNTRIES.map(([c, n]) => `<option value="${c}"${c === a.country_code ? ' selected' : ''}>${c} · ${esc(n)}</option>`).join('')}
          </select>`, { help: t('athletes.countryHelp') })}
        ${field('club_name', t('athletes.club'), input('club_name', a.club_name, 200, ' list="club-list" autocomplete="off"'), { help: t('athletes.clubHelp') })}
        ${field('international_id', t('athletes.icfId'), input('international_id', a.international_id, 50), { help: t('athletes.icfIdHelp') })}
        ${field('national_id', t('athletes.nfId'), input('national_id', a.national_id, 50))}
        <p class="note span-3">${esc(t('athletes.sharedNote'))}</p>
      </fieldset>
      <datalist id="club-list">${lookups.clubs.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>

      <section class="phases" aria-labelledby="entries-title">
        <div class="section-head">
          <h2 id="entries-title">${esc(t('athletes.entries', { name: app.activeCompetition.name }))}</h2>
          <button type="button" class="btn btn-primary btn-sm push-right" id="add-entry">${icons.plus}${esc(t('athletes.addToEvent'))}</button>
        </div>
        <div class="table-wrap phase-table-wrap" id="entries-wrap"></div>
        <p class="note">${esc(t('athletes.entriesNote'))}</p>
      </section>

      <div class="form-actions">
        <button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>
        <a class="btn btn-cancel" href="#/athletes">${esc(t('common.cancel'))}</a>
        ${isNew ? '' : `<button type="button" class="btn btn-delete push-right" id="remove-btn">${icons.trash}${esc(t('athletes.removeFromCompetition'))}</button>`}
      </div>
    </form>
    </div>`;

  const form = el.querySelector('#athlete-form');
  const wrap = form.querySelector('#entries-wrap');
  const opt = (v, label, sel) => `<option value="${esc(v)}"${String(v) === String(sel ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
  const read = () => wrap.querySelectorAll('tr[data-index]').forEach((tr) => {
    const r = rows[+tr.dataset.index];
    tr.querySelectorAll('[data-f]').forEach((c) => { r[c.dataset.f] = c.value; });
  });
  const draw = () => {
    if (!rows.length) { wrap.innerHTML = `<p class="empty">${esc(t('athletes.noEntries'))}</p>`; return; }
    wrap.innerHTML = `
      <table class="data-table phase-table">
        <thead><tr>
          <th scope="col">${esc(t('entry.field.event_id'))}</th>
          <th scope="col">${esc(t('entry.field.bib'))}</th>
          <th scope="col">${esc(t('entry.field.seed'))}</th>
          <th scope="col">${esc(t('entry.field.start_group'))}</th>
          <th scope="col">${esc(t('entry.field.status'))}</th>
          <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
        </tr></thead>
        <tbody>
          ${rows.map((r, i) => {
            const ev = lookups.events.find((e) => e.id === r.event_id);
            const nm = ev ? `${ev.code}` : t('athletes.chooseEvent');
            const lockEvent = r.id && r.has_runs;
            return `
            <tr data-index="${i}" data-name="${esc(nm)}">
              <td><select data-f="event_id" aria-label="${esc(t('entry.field.event_id'))}"${lockEvent ? ' disabled' : ''}>
                ${r.event_id ? '' : opt('', t('athletes.chooseEvent'), '')}
                ${lookups.events.map((e) => opt(e.id, `${e.code} · ${e.name}`, r.event_id)).join('')}</select></td>
              <td><input type="text" data-f="bib" maxlength="10" value="${esc(r.bib ?? '')}" class="in-num" aria-label="${esc(nm)} – ${esc(t('entry.field.bib'))}"></td>
              <td><input type="number" min="1" step="1" data-f="seed" value="${esc(r.seed ?? '')}" class="in-num" aria-label="${esc(nm)} – ${esc(t('entry.field.seed'))}"${r.seed_locked ? ' disabled' : ''}></td>
              <td><input type="number" min="1" max="99" step="1" data-f="start_group" value="${esc(r.start_group ?? '')}" class="in-num" aria-label="${esc(nm)} – ${esc(t('entry.field.start_group'))}"></td>
              <td><select data-f="status" aria-label="${esc(nm)} – ${esc(t('entry.field.status'))}">${ENTRY_STATUSES.map((s) => opt(s, t(`entryStatus.${s}`), r.status || 'entered')).join('')}</select></td>
              <td class="actions">${r.has_runs ? '' : `<button type="button" class="icon-btn icon-btn-del" data-del="${i}" aria-label="${esc(t('athletes.removeFromEvent', { event: nm }))}">${icons.trash}</button>`}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
  };
  draw();

  wrap.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    read();
    rows.splice(+b.dataset.del, 1);
    draw();
    form.querySelector('#add-entry').focus();
  });
  form.querySelector('#add-entry').addEventListener('click', () => {
    read();
    const used = new Set(rows.map((r) => r.event_id));
    const free = lookups.events.find((e) => !used.has(e.id));
    const bib = rows.find((r) => r.bib)?.bib || '';
    rows.push({ id: null, event_id: free ? free.id : '', bib, seed: '', start_group: 1, status: 'entered' });
    draw();
    wrap.querySelector('tr:last-child select').focus();
  });

  const clearErrors = () => {
    form.querySelector('#form-alert').innerHTML = '';
    form.querySelectorAll('.has-error').forEach((f) => f.classList.remove('has-error'));
    form.querySelectorAll('.field-error').forEach((x) => { x.hidden = true; x.textContent = ''; });
    form.querySelectorAll('[aria-invalid]').forEach((x) => { x.removeAttribute('aria-invalid'); x.removeAttribute('title'); });
  };
  const showErrors = (err) => {
    let first = null;
    const lines = [];
    for (const [name, key] of Object.entries(err.fieldErrors || {})) {
      const m = name.match(/^entries\.(\d+)\.(\w+)$/);
      if (m) {
        const tr = wrap.querySelector(`tr[data-index="${m[1]}"]`);
        const c = tr && tr.querySelector(`[data-f="${m[2]}"]`);
        if (c) { c.setAttribute('aria-invalid', 'true'); c.setAttribute('title', t(key)); first = first || c; }
        lines.push(`${tr ? tr.dataset.name : ''} – ${t(`entry.field.${m[2]}`)}: ${t(key)}`);
        continue;
      }
      const w = form.querySelector(`.field[data-field="${name}"]`);
      if (!w) { lines.push(t(key)); continue; }
      w.classList.add('has-error');
      const msg = w.querySelector('.field-error');
      msg.textContent = t(key);
      msg.hidden = false;
      const c = w.querySelector('input, select');
      c.setAttribute('aria-invalid', 'true');
      first = first || c;
    }
    form.querySelector('#form-alert').innerHTML = `<div class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}
      ${lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>`;
    (first || form.querySelector('#form-alert')).focus?.();
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors();
    read();
    const v = (id) => form.querySelector(`#f-${id}`).value;
    const body = {
      row_version: a.row_version,
      first_name: v('first_name'), last_name: v('last_name'), country_code: v('country_code'),
      club_name: v('club_name'), international_id: v('international_id'), national_id: v('national_id'),
      entries: rows.map((r) => ({ id: r.id || undefined, event_id: r.event_id, bib: r.bib, seed: r.seed, start_group: r.start_group, status: r.status }))
    };
    const btn = form.querySelector('#save-btn');
    btn.disabled = true;
    try {
      if (isNew) await api.post(`/competitions/${cid}/athletes`, body);
      else await api.put(`/competitions/${cid}/athletes/${encodeURIComponent(a.id)}`, body);
      toast(t('common.saved'));
      app.navigate('/athletes');
    } catch (err) {
      btn.disabled = false;
      showErrors(err);
    }
  });

  const remove = form.querySelector('#remove-btn');
  if (remove) remove.addEventListener('click', () => confirmDelete({
    title: t('athletes.removeTitle'),
    html: esc(t('athletes.removeText', { name: '\u0000' })).replace('\u0000', `<strong>${esc(fullName(a))}</strong>`),
    label: t('athletes.removeConfirm'),
    match: a.last_name,
    onConfirm: async () => {
      await api.del(`/competitions/${cid}/athletes/${encodeURIComponent(a.id)}`);
      toast(t('athletes.removed'));
      app.navigate('/athletes');
    }
  }));
}
