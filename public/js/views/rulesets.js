// Rule sets (moves, bonuses, tablet groups) and progression systems,
// with JSON import and export.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast, icons } from '../util.js';
import { confirmDelete, formDialog, infoDialog } from '../dialogs.js';
import { rangeLabel, hasRange, phaseSummary } from '../ranges.js';

const RANKINGS = ['best', 'sum2'];
const START_ORDERS = ['seed', 'reverse_rank', 'random'];
const PHASE_TYPES = ['prelim', 'quarter', 'semi', 'final', 'custom'];

const svg = {
  download: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  upload: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V9M7 14l5-5 5 5M5 4h14"/></svg>',
  lock: '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  up: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  x: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

const errorBox = (err) => `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
const loading = (el) => { el.innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`; };
const opts = (list, value) => list.map(([v, l]) =>
  `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
const flags = (o) => `
  ${o.is_official ? `<span class="tag tag-official">${esc(t('ruleSets.official'))}</span>` : ''}
  ${o.is_locked ? `<span class="tag tag-locked">${svg.lock}${esc(t('ruleSets.locked'))}</span>` : ''}`;

function tabs(active) {
  return `
    <div class="tabs" role="tablist" aria-label="${esc(t('menu.rules'))}">
      <a role="tab" href="#/rules" aria-selected="${active === 'rules'}" class="${active === 'rules' ? 'active' : ''}">${esc(t('ruleSets.tabRuleSets'))}</a>
      <a role="tab" href="#/rules/progressions" aria-selected="${active === 'prog'}" class="${active === 'prog' ? 'active' : ''}">${esc(t('ruleSets.tabProgressions'))}</a>
    </div>`;
}

// ---- Import (shared by both tabs) --------------------------------------
function importButton() {
  return `<label class="btn btn-primary file-btn">${svg.upload}${esc(t('ruleSets.import'))}
    <input type="file" accept=".json,application/json" id="import-file" class="sr-only"></label>`;
}

function wireImport(el, after) {
  const input = el.querySelector('#import-file');
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    let report;
    try {
      report = await api.post('/library/import', { content: await file.text() });
    } catch (err) {
      toast(t(err.key), 'error');
      return;
    }
    const what = report.name ? `<strong>${esc(report.name)}</strong> (${esc(report.code)}${report.version ? `, ${esc(t('ruleSets.versionShort', { v: report.version }))}` : ''})` : esc(file.name);
    let html = `<p>${what}: ${esc(t(`library.${report.action}`))}</p>`;
    if (report.reason) html += `<p>${esc(t(report.reason))}</p>`;
    if (report.errors) html += `<ul class="error-list">${report.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
    infoDialog({ title: t('ruleSets.importTitle'), html });
    if (report.action === 'imported' || report.action === 'updated') after();
  });
}

// =========================================================================
// Rule sets list
// =========================================================================
export async function renderList(ctx) {
  const { el, app } = ctx;
  loading(el);
  let items;
  try {
    ({ items } = await api.get('/rule-sets'));
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }

  el.innerHTML = `
    <div class="page-head">
      <h1>${esc(t('menu.rules'))}</h1>
      <div class="head-actions">
        ${importButton()}
        <button type="button" class="btn btn-primary" id="add-rs">${icons.plus}${esc(t('ruleSets.add'))}</button>
      </div>
    </div>
    ${tabs('rules')}
    <div class="card table-wrap">
      <table class="data-table">
        <thead><tr>
          <th scope="col">${esc(t('ruleSets.col.name'))}</th>
          <th scope="col">${esc(t('ruleSets.col.discipline'))}</th>
          <th scope="col" class="num">${esc(t('ruleSets.col.moves'))}</th>
          <th scope="col" class="num">${esc(t('ruleSets.col.bonuses'))}</th>
          <th scope="col" class="num">${esc(t('ruleSets.col.events'))}</th>
          <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
        </tr></thead>
        <tbody>
          ${items.map((r) => `
            <tr>
              <td>
                <div class="strong">${esc(r.name)}</div>
                <div class="tags">${flags(r)}${r.version ? `<span class="muted small">${esc(t('ruleSets.versionShort', { v: r.version }))}</span>` : ''}</div>
                ${r.copied_from_name ? `<div class="muted small">${esc(t('ruleSets.copiedFrom', { name: r.copied_from_name }))}</div>` : ''}
              </td>
              <td>${esc(t(`discipline.${r.discipline}`))}</td>
              <td class="num">${r.move_count}</td>
              <td class="num">${r.bonus_count}</td>
              <td class="num">${r.event_count}</td>
              <td class="actions">
                <a class="icon-link" href="/api/rule-sets/${encodeURIComponent(r.id)}/export" download
                  aria-label="${esc(t('ruleSets.exportOf', { name: r.name }))}" title="${esc(t('ruleSets.export'))}">${svg.download}</a>
                <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(r.id)}">${esc(t('ruleSets.copy'))}</button>
                <a class="btn btn-primary btn-sm" href="#/rules/${encodeURIComponent(r.id)}">${esc(t(r.is_locked ? 'ruleSets.view' : 'competitions.edit'))}</a>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
      ${items.length ? '' : `<p class="empty">${esc(t('ruleSets.empty'))}</p>`}
    </div>
    <p class="hint">${esc(t('ruleSets.hint'))}</p>`;

  el.querySelector('#add-rs').addEventListener('click', () => formDialog({
    title: t('ruleSets.add'),
    fields: [
      { name: 'name', label: t('ruleSets.name') },
      { name: 'code', label: t('ruleSets.code'), upper: true },
      { name: 'discipline', label: t('ruleSets.discipline'), type: 'select', value: 'surface',
        options: [['surface', t('discipline.surface')], ['squirt', t('discipline.squirt')]] }
    ],
    submitLabel: t('common.save'),
    onSubmit: async (v) => {
      const rs = await api.post('/rule-sets', v);
      toast(t('common.saved'));
      app.navigate(`/rules/${rs.id}`);
    }
  }));

  el.querySelector('tbody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (b) openCopy(app, items.find((r) => r.id === b.dataset.copy));
  });
  wireImport(el, () => renderList(ctx));
}

function openCopy(app, rs) {
  formDialog({
    title: t('ruleSets.copyTitle'),
    html: esc(t('ruleSets.copyText', { name: '\u0000' })).replace('\u0000', `<strong>${esc(rs.name)}</strong>`),
    fields: [
      { name: 'name', label: t('ruleSets.name'), value: t('ruleSets.copyName', { name: rs.name }) },
      { name: 'code', label: t('ruleSets.code'), value: `${rs.code}-COPY`.slice(0, 50), upper: true }
    ],
    submitLabel: t('ruleSets.createCopy'),
    onSubmit: async (v) => {
      const copy = await api.post(`/rule-sets/${encodeURIComponent(rs.id)}/copy`, v);
      toast(t('ruleSets.copied'));
      app.navigate(`/rules/${copy.id}`);
    }
  });
}

// =========================================================================
// Rule set editor
// =========================================================================
export async function renderEdit(ctx, id) {
  const { el, app } = ctx;
  loading(el);
  let rs;
  try {
    rs = await api.get(`/rule-sets/${encodeURIComponent(id)}`);
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }

  // Working copy; `key` is the code for existing items, "new-N" for added ones.
  let seq = 0;
  const newKey = () => `new-${++seq}`;
  const state = {
    tab: 'moves',
    selectedGroup: 0,
    bonuses: rs.bonuses.map((b) => ({ ...b, key: b.code, existing: true })),
    moves: rs.moves.map((m) => ({ ...m, key: m.code, existing: true, points: { ...m.points } })),
    groups: rs.groups.map((g) => ({ ...g, key: g.code, moves: [...g.moves] }))
  };
  const ro = rs.is_locked;             // whole rule set read-only
  const frozen = rs.has_scored;        // points and bonus rules frozen for existing items
  const dis = (cond) => (cond ? ' disabled' : '');

  el.innerHTML = `
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="#/rules">${esc(t('menu.rules'))}</a><span aria-hidden="true">›</span>
      <span aria-current="page">${esc(rs.name)}</span>
    </nav>
    <div class="page-head">
      <h1 id="form-title">${esc(rs.name)}</h1>
      <div class="tags">${flags(rs)}</div>
      <div class="head-actions">
        <a class="btn btn-primary" href="/api/rule-sets/${encodeURIComponent(rs.id)}/export" download>${svg.download}${esc(t('ruleSets.export'))}</a>
        <button type="button" class="btn btn-primary" id="copy-btn">${esc(t('ruleSets.copy'))}</button>
      </div>
    </div>
    ${ro ? `<p class="banner">${esc(t('ruleSets.lockedBanner'))}</p>` : ''}
    ${!ro && frozen ? `<p class="banner">${esc(t('ruleSets.frozenBanner'))}</p>` : ''}

    <form class="card form form-wide" id="rs-form" novalidate aria-labelledby="form-title">
      <div id="form-alert"></div>
      <fieldset class="grid-5">
        <legend>${esc(t('ruleSets.ruleSet'))}</legend>
        <div class="field span-3" data-field="name"><label for="f-name">${esc(t('ruleSets.name'))} <span class="req" aria-hidden="true">*</span></label>
          <input id="f-name" type="text" maxlength="200" value="${esc(rs.name)}"${dis(ro)}><span class="field-error" hidden></span></div>
        <div class="field" data-field="code"><label for="f-code">${esc(t('ruleSets.code'))} <span class="req" aria-hidden="true">*</span></label>
          <input id="f-code" type="text" maxlength="50" class="upper" value="${esc(rs.code)}"${dis(ro)}><span class="field-error" hidden></span></div>
        <div class="field" data-field="discipline"><label for="f-discipline">${esc(t('ruleSets.discipline'))}</label>
          <select id="f-discipline"${dis(ro)}>${opts([['surface', t('discipline.surface')], ['squirt', t('discipline.squirt')]], rs.discipline)}</select></div>
      </fieldset>

      <div class="tabs" role="tablist" aria-label="${esc(t('ruleSets.contents'))}">
        ${['moves', 'bonuses', 'groups'].map((tb) =>
          `<button type="button" role="tab" data-tab="${tb}" aria-selected="${tb === state.tab}" class="${tb === state.tab ? 'active' : ''}">${esc(t(`ruleSets.tab.${tb}`))}</button>`).join('')}
      </div>
      <div id="panel"></div>

      ${ro ? '' : `
      <div class="form-actions">
        <button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>
        <a class="btn btn-cancel" href="#/rules">${esc(t('common.cancel'))}</a>
        ${rs.event_count ? '' : `<button type="button" class="btn btn-delete push-right" id="delete-btn">${icons.trash}${esc(t('ruleSets.delete'))}</button>`}
      </div>`}
    </form>`;

  const form = el.querySelector('#rs-form');
  const panel = form.querySelector('#panel');
  form.querySelector('#f-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });

  // ---------------- panels ----------------
  const delBtn = (attr, label) => `<button type="button" class="icon-btn icon-btn-del" ${attr} aria-label="${esc(label)}">${svg.x}</button>`;

  function drawMoves() {
    const bonuses = state.bonuses;
    panel.innerHTML = `
      <div class="section-head">
        <p class="note">${esc(t('ruleSets.movesHelp'))}</p>
        ${ro ? '' : `<button type="button" class="btn btn-primary btn-sm push-right" id="add-move">${icons.plus}${esc(t('ruleSets.addMove'))}</button>`}
      </div>
      <div class="table-wrap matrix-wrap">
        <table class="data-table matrix">
          <thead><tr>
            <th scope="col">${esc(t('ruleSets.col.moveName'))}</th>
            <th scope="col">${esc(t('ruleSets.col.label'))}</th>
            <th scope="col">${esc(t('ruleSets.col.base'))}</th>
            <th scope="col">${esc(t('ruleSets.col.sided'))}</th>
            <th scope="col">${esc(t('ruleSets.col.max'))}</th>
            ${bonuses.map((b, i) => `<th scope="col" class="bonus-col${i === 0 ? ' first' : ''}">${esc(b.name || t('ruleSets.newBonus'))}</th>`).join('')}
            <th scope="col" class="first-after">${esc(t('ruleSets.col.active'))}</th>
            <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
          </tr></thead>
          <tbody>
            ${state.moves.map((m, i) => {
              const lock = ro || (frozen && m.existing);
              const nm = esc(m.name || t('ruleSets.newMove'));
              return `
              <tr data-index="${i}" data-name="${nm}" class="${m.is_active ? '' : 'is-inactive'}">
                <td><input type="text" data-f="name" value="${esc(m.name)}" class="in-name" aria-label="${esc(t('ruleSets.col.moveName'))}"${dis(ro)}></td>
                <td><input type="text" data-f="short_label" value="${esc(m.short_label)}" maxlength="20" class="in-label" aria-label="${nm} – ${esc(t('ruleSets.col.label'))}"${dis(ro)}></td>
                <td><input type="number" min="0" data-f="base_points" value="${esc(m.base_points)}" class="in-num" aria-label="${nm} – ${esc(t('ruleSets.col.base'))}"${dis(lock)}></td>
                <td class="center"><input type="checkbox" data-f="is_sided"${m.is_sided ? ' checked' : ''} aria-label="${nm} – ${esc(t('ruleSets.col.sided'))}"${dis(lock)}></td>
                <td><input type="number" min="1" data-f="max_per_run" value="${esc(m.max_per_run)}" class="in-num-s" aria-label="${nm} – ${esc(t('ruleSets.col.max'))}"${dis(lock)}></td>
                ${bonuses.map((b, k) => {
                  const v = m.points[b.key];
                  return `<td class="bonus-col${k === 0 ? ' first' : ''}"><input type="number" min="0" data-bonus="${esc(b.key)}" value="${esc(v ?? '')}"
                    class="in-num-s${v === undefined || v === '' || v === null ? ' empty' : ''}" aria-label="${nm} – ${esc(b.name)}"${dis(lock)}></td>`;
                }).join('')}
                <td class="center first-after"><input type="checkbox" data-f="is_active"${m.is_active ? ' checked' : ''} aria-label="${nm} – ${esc(t('ruleSets.col.active'))}"${dis(ro)}></td>
                <td class="actions">${ro || (frozen && m.existing) ? '' : delBtn(`data-del-move="${i}"`, t('ruleSets.deleteItem', { name: m.name || t('ruleSets.newMove') }))}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <p class="note">${esc(t('ruleSets.movesNote'))}</p>`;
    panel.querySelectorAll('input.upper').forEach((i) => i.addEventListener('input', () => { i.value = i.value.toUpperCase(); }));
    panel.querySelectorAll('[data-bonus]').forEach((i) => i.addEventListener('input', () => i.classList.toggle('empty', i.value === '')));
    const add = panel.querySelector('#add-move');
    if (add) add.addEventListener('click', () => {
      readPanel();
      state.moves.push({ key: newKey(), name: '', short_label: '', base_points: 0, is_sided: true, max_per_run: 1, is_active: true, points: {} });
      drawMoves();
      panel.querySelector('tbody tr:last-child .in-name').focus();
    });
    panel.querySelectorAll('[data-del-move]').forEach((b) => b.addEventListener('click', () => {
      readPanel();
      const [m] = state.moves.splice(Number(b.dataset.delMove), 1);
      state.groups.forEach((g) => { g.moves = g.moves.filter((k) => k !== m.key); });
      drawMoves();
    }));
  }

  function drawBonuses() {
    panel.innerHTML = `
      <div class="section-head">
        <p class="note">${esc(t('ruleSets.bonusesHelp'))}</p>
        ${ro ? '' : `<button type="button" class="btn btn-primary btn-sm push-right" id="add-bonus">${icons.plus}${esc(t('ruleSets.addBonus'))}</button>`}
      </div>
      <div class="table-wrap phase-table-wrap">
        <table class="data-table phase-table">
          <thead><tr>
            <th scope="col">${esc(t('ruleSets.col.bonusName'))}</th>
            <th scope="col">${esc(t('ruleSets.col.label'))}</th>
            <th scope="col">${esc(t('ruleSets.col.exclusive'))}</th>
            <th scope="col">${esc(t('ruleSets.col.requires'))}</th>
            <th scope="col" class="num">${esc(t('ruleSets.col.usedOn'))}</th>
            <th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>
          </tr></thead>
          <tbody>
            ${state.bonuses.map((b, i) => {
              const lock = ro || (frozen && b.existing);
              const nm = esc(b.name || t('ruleSets.newBonus'));
              const used = state.moves.filter((m) => m.points[b.key] !== undefined && m.points[b.key] !== '').length;
              return `
              <tr data-index="${i}" data-name="${nm}">
                <td><input type="text" data-f="name" value="${esc(b.name)}" class="in-name" aria-label="${esc(t('ruleSets.col.bonusName'))}"${dis(ro)}></td>
                <td><input type="text" data-f="short_label" value="${esc(b.short_label)}" maxlength="20" class="in-label" aria-label="${nm} – ${esc(t('ruleSets.col.label'))}"${dis(ro)}></td>
                <td><input type="text" data-f="exclusive_group" value="${esc(b.exclusive_group)}" placeholder="–" class="in-label" aria-label="${nm} – ${esc(t('ruleSets.col.exclusive'))}"${dis(lock)}></td>
                <td><select data-f="requires" aria-label="${nm} – ${esc(t('ruleSets.col.requires'))}"${dis(lock)}>
                  ${opts([['', t('common.none')], ...state.bonuses.filter((o) => o.key !== b.key).map((o) => [o.key, o.name || t('ruleSets.newBonus')])], b.requires)}
                </select></td>
                <td class="num">${used}</td>
                <td class="actions">${lock ? '' : delBtn(`data-del-bonus="${i}"`, t('ruleSets.deleteItem', { name: b.name || t('ruleSets.newBonus') }))}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
      <p class="note">${esc(t('ruleSets.bonusesNote'))}</p>`;
    panel.querySelectorAll('input.upper').forEach((i) => i.addEventListener('input', () => { i.value = i.value.toUpperCase(); }));
    const add = panel.querySelector('#add-bonus');
    if (add) add.addEventListener('click', () => {
      readPanel();
      state.bonuses.push({ key: newKey(), name: '', short_label: '', exclusive_group: '', requires: '', used_count: 0 });
      drawBonuses();
      panel.querySelector('tbody tr:last-child .in-name').focus();
    });
    panel.querySelectorAll('[data-del-bonus]').forEach((b) => b.addEventListener('click', () => {
      readPanel();
      const [x] = state.bonuses.splice(Number(b.dataset.delBonus), 1);
      state.moves.forEach((m) => { delete m.points[x.key]; });
      state.bonuses.forEach((o) => { if (o.requires === x.key) o.requires = ''; });
      drawBonuses();
    }));
  }

  function drawGroups() {
    if (state.selectedGroup >= state.groups.length) state.selectedGroup = Math.max(0, state.groups.length - 1);
    const g = state.groups[state.selectedGroup];
    const moveByKey = new Map(state.moves.map((m) => [m.key, m]));
    const notIn = g ? state.moves.filter((m) => !g.moves.includes(m.key)) : [];
    panel.innerHTML = `
      <p class="note">${esc(t('ruleSets.groupsHelp'))}</p>
      <div class="groups-layout">
        <section class="group-list" aria-label="${esc(t('ruleSets.groups'))}">
          ${state.groups.map((x, i) => `
            <button type="button" class="group-pill${i === state.selectedGroup ? ' active' : ''}" data-group="${i}" aria-pressed="${i === state.selectedGroup}">
              <span>${esc(x.name || t('ruleSets.newGroup'))}</span><span class="muted">${x.moves.length}</span></button>`).join('')}
          ${ro ? '' : `<button type="button" class="btn btn-primary btn-sm" id="add-group">${icons.plus}${esc(t('ruleSets.addGroup'))}</button>`}
        </section>
        ${g ? `
        <section class="group-edit">
          <div class="field"><label for="g-name">${esc(t('ruleSets.groupName'))}</label>
            <input id="g-name" type="text" maxlength="100" value="${esc(g.name)}"${dis(ro)}></div>
          <h3>${esc(t('ruleSets.movesInGroup'))}</h3>
          <ol class="member-list">
            ${g.moves.map((k, i) => {
              const m = moveByKey.get(k);
              const nm = esc(m ? (m.name || t('ruleSets.newMove')) : k);
              return `<li><span>${nm}</span>${ro ? '' : `
                <button type="button" class="icon-btn" data-mup="${i}" aria-label="${esc(t('ruleSets.moveUp', { name: m ? m.name : k }))}"${i === 0 ? ' disabled' : ''}>${svg.up}</button>
                <button type="button" class="icon-btn" data-mdown="${i}" aria-label="${esc(t('ruleSets.moveDown', { name: m ? m.name : k }))}"${i === g.moves.length - 1 ? ' disabled' : ''}>${svg.down}</button>
                <button type="button" class="icon-btn icon-btn-del" data-mremove="${i}" aria-label="${esc(t('ruleSets.removeFromGroup', { name: m ? m.name : k }))}">${svg.x}</button>`}</li>`;
            }).join('')}
          </ol>
          ${g.moves.length ? '' : `<p class="muted small">${esc(t('ruleSets.groupEmpty'))}</p>`}
          ${ro || !notIn.length ? '' : `
          <div class="add-member">
            <div class="field"><label for="g-add">${esc(t('ruleSets.addToGroup'))}</label>
              <select id="g-add">${opts(notIn.map((m) => [m.key, m.name || t('ruleSets.newMove')]), '')}</select></div>
            <button type="button" class="btn btn-primary" id="g-add-btn">${esc(t('ruleSets.add_'))}</button>
          </div>`}
          ${ro ? '' : `<div><button type="button" class="btn btn-delete btn-sm" id="g-delete">${esc(t('ruleSets.deleteGroup'))}</button></div>`}
        </section>
        <section class="tablet-preview" aria-label="${esc(t('ruleSets.preview'))}">
          <h3>${esc(t('ruleSets.preview'))}</h3>
          <div class="tablet">
            <div class="tablet-tabs">${state.groups.map((x, i) => `<span class="${i === state.selectedGroup ? 'on' : ''}">${esc(x.name || '')}</span>`).join('')}</div>
            <div class="tablet-grid">${g.moves.map((k) => {
              const m = moveByKey.get(k);
              return m ? `<span class="${m.is_active ? '' : 'off'}">${esc(m.short_label || m.name || '')}${m.is_sided ? '<small>L / R</small>' : ''}</span>` : '';
            }).join('')}</div>
          </div>
          <p class="note">${esc(t('ruleSets.previewNote'))}</p>
        </section>` : `<p class="muted">${esc(t('ruleSets.noGroups'))}</p>`}
      </div>`;

    panel.querySelectorAll('[data-group]').forEach((b) => b.addEventListener('click', () => {
      readPanel(); state.selectedGroup = Number(b.dataset.group); drawGroups();
    }));
    const on = (sel, fn) => { const n = panel.querySelector(sel); if (n) n.addEventListener('click', fn); };
    on('#add-group', () => {
      readPanel();
      state.groups.push({ key: newKey(), name: '', moves: [] });
      state.selectedGroup = state.groups.length - 1;
      drawGroups();
      panel.querySelector('#g-name').focus();
    });
    on('#g-add-btn', () => { readPanel(); g.moves.push(panel.querySelector('#g-add').value); drawGroups(); });
    on('#g-delete', () => { readPanel(); state.groups.splice(state.selectedGroup, 1); drawGroups(); });
    const swap = (i, j) => { [g.moves[i], g.moves[j]] = [g.moves[j], g.moves[i]]; };
    panel.querySelectorAll('[data-mup]').forEach((b) => b.addEventListener('click', () => { readPanel(); swap(+b.dataset.mup, +b.dataset.mup - 1); drawGroups(); }));
    panel.querySelectorAll('[data-mdown]').forEach((b) => b.addEventListener('click', () => { readPanel(); swap(+b.dataset.mdown, +b.dataset.mdown + 1); drawGroups(); }));
    panel.querySelectorAll('[data-mremove]').forEach((b) => b.addEventListener('click', () => { readPanel(); g.moves.splice(+b.dataset.mremove, 1); drawGroups(); }));
  }

  // Copy the visible panel's inputs back into `state`.
  function readPanel() {
    if (state.tab === 'moves') {
      panel.querySelectorAll('tbody tr[data-index]').forEach((tr) => {
        const m = state.moves[Number(tr.dataset.index)];
        tr.querySelectorAll('[data-f]').forEach((c) => { m[c.dataset.f] = c.type === 'checkbox' ? c.checked : c.value; });
        tr.querySelectorAll('[data-bonus]').forEach((c) => {
          if (c.value === '') delete m.points[c.dataset.bonus]; else m.points[c.dataset.bonus] = c.value;
        });
      });
    } else if (state.tab === 'bonuses') {
      panel.querySelectorAll('tbody tr[data-index]').forEach((tr) => {
        const b = state.bonuses[Number(tr.dataset.index)];
        tr.querySelectorAll('[data-f]').forEach((c) => { b[c.dataset.f] = c.value; });
      });
    } else if (state.tab === 'groups') {
      const g = state.groups[state.selectedGroup];
      const n = panel.querySelector('#g-name');
      if (g && n) g.name = n.value;
    }
  }
  const draw = () => ({ moves: drawMoves, bonuses: drawBonuses, groups: drawGroups })[state.tab]();
  const showTab = (tb) => {
    readPanel();
    state.tab = tb;
    form.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === tb;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    draw();
  };
  form.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  draw();

  // ---------------- actions ----------------
  el.querySelector('#copy-btn').addEventListener('click', () => openCopy(app, rs));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (ro) return;
    readPanel();
    form.querySelector('#form-alert').innerHTML = '';
    form.querySelectorAll('.has-error').forEach((f) => f.classList.remove('has-error'));
    form.querySelectorAll('.field-error').forEach((f) => { f.hidden = true; });
    const body = {
      row_version: rs.row_version,
      name: form.querySelector('#f-name').value,
      code: form.querySelector('#f-code').value,
      discipline: form.querySelector('#f-discipline').value,
      version: rs.version,
      bonuses: state.bonuses.map((b) => ({ key: b.key, name: b.name, short_label: b.short_label, exclusive_group: b.exclusive_group, requires: b.requires })),
      moves: state.moves.map((m) => ({
        key: m.key, name: m.name, short_label: m.short_label, base_points: m.base_points,
        is_sided: Boolean(m.is_sided), max_per_run: m.max_per_run, is_active: Boolean(m.is_active), points: m.points
      })),
      groups: state.groups.map((g) => ({ key: g.key, name: g.name, moves: g.moves }))
    };
    const btn = form.querySelector('#save-btn');
    btn.disabled = true;
    try {
      await api.put(`/rule-sets/${encodeURIComponent(rs.id)}`, body);
      toast(t('common.saved'));
      app.navigate('/rules');
    } catch (err) {
      btn.disabled = false;
      showSaveErrors(err);
    }
  });

  function showSaveErrors(err) {
    const lines = [];
    let firstTab = null;
    for (const [name, key] of Object.entries(err.fieldErrors || {})) {
      const m = name.match(/^(moves|bonuses|groups)\.(\d+)\.(\w+)$/);
      if (m) {
        const list = state[m[1]];
        const item = list[Number(m[2])];
        const label = item ? (item.name || t(`ruleSets.new${m[1] === 'moves' ? 'Move' : m[1] === 'bonuses' ? 'Bonus' : 'Group'}`)) : `#${+m[2] + 1}`;
        lines.push(`${t(`ruleSets.tab.${m[1]}`)} – ${label}: ${t(key)}`);
        firstTab = firstTab || m[1];
        continue;
      }
      if (name === 'moves') { lines.push(t(key)); continue; }
      const wrap = form.querySelector(`.field[data-field="${name}"]`);
      if (wrap) {
        wrap.classList.add('has-error');
        const f = wrap.querySelector('.field-error');
        if (f) { f.textContent = t(key); f.hidden = false; }
      }
    }
    form.querySelector('#form-alert').innerHTML = `<div class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}
      ${lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>`;
    if (firstTab && firstTab !== state.tab) showTab(firstTab);
    form.querySelector('#form-alert').scrollIntoView({ block: 'nearest' });
  }

  const del = form.querySelector('#delete-btn');
  if (del) del.addEventListener('click', () => confirmDelete({
    title: t('ruleSets.deleteTitle'),
    html: esc(t('ruleSets.deleteText', { name: '\u0000' })).replace('\u0000', `<strong>${esc(rs.name)}</strong>`),
    label: t('ruleSets.deleteConfirm'),
    match: rs.code,
    onConfirm: async () => {
      await api.del(`/rule-sets/${encodeURIComponent(rs.id)}`);
      toast(t('ruleSets.deleted'));
      app.navigate('/rules');
    }
  }));
}

// =========================================================================
// Progression systems
// =========================================================================
export async function renderProgressions(ctx, selectedId) {
  const { el, app } = ctx;
  loading(el);
  let items;
  try {
    ({ items } = await api.get('/progressions'));
  } catch (err) {
    el.innerHTML = errorBox(err);
    return;
  }
  const sel = items.find((p) => p.id === selectedId) || items[0];
  let p = null;
  if (sel) {
    try { p = await api.get(`/progressions/${encodeURIComponent(sel.id)}`); } catch (err) { el.innerHTML = errorBox(err); return; }
  }

  el.innerHTML = `
    <div class="page-head">
      <h1>${esc(t('menu.rules'))}</h1>
      <div class="head-actions">
        ${importButton()}
        <button type="button" class="btn btn-primary" id="add-prog">${icons.plus}${esc(t('progressions.add'))}</button>
      </div>
    </div>
    ${tabs('prog')}
    <div class="prog-layout">
      <nav class="prog-list" aria-label="${esc(t('ruleSets.tabProgressions'))}">
        ${items.map((x, i) => `
          ${i === 0 || x.group_name !== items[i - 1].group_name
            ? `<h2 class="prog-group">${esc(x.group_name || t('events.otherGroup'))}</h2>` : ''}
          <a href="#/rules/progressions/${encodeURIComponent(x.id)}" class="prog-item${sel && x.id === sel.id ? ' active' : ''}"${sel && x.id === sel.id ? ' aria-current="true"' : ''}>
            <span class="strong">${esc(x.group_name && hasRange(x) ? rangeLabel(x) : x.name)}</span>
            <span class="muted small">${esc(phaseSummary(x.phases))}</span>
            <span class="tags">${flags(x)}</span>
          </a>`).join('')}
      </nav>
      <div id="prog-editor" class="prog-editor"></div>
    </div>`;

  el.querySelector('#add-prog').addEventListener('click', () => formDialog({
    title: t('progressions.add'),
    fields: [{ name: 'name', label: t('ruleSets.name') }, { name: 'code', label: t('ruleSets.code'), upper: true }],
    submitLabel: t('common.save'),
    onSubmit: async (v) => {
      const np = await api.post('/progressions', v);
      toast(t('common.saved'));
      app.navigate(`/rules/progressions/${np.id}`);
    }
  }));
  wireImport(el, () => renderProgressions(ctx, selectedId));
  if (p) drawProgression(el.querySelector('#prog-editor'), app, p);
}

function drawProgression(host, app, p) {
  const ro = p.is_locked;
  const dis = ro ? ' disabled' : '';
  const rows = p.phases.map((ph) => ({ ...ph }));

  host.innerHTML = `
    ${ro ? `<p class="banner">${esc(t('progressions.lockedBanner'))}</p>` : ''}
    <form class="card form form-wide" id="prog-form" novalidate>
      <div id="form-alert"></div>
      <fieldset class="grid-3">
        <legend>${esc(t('progressions.title'))}</legend>
        <div class="field" data-field="name"><label for="p-name">${esc(t('ruleSets.name'))} <span class="req" aria-hidden="true">*</span></label>
          <input id="p-name" type="text" maxlength="200" value="${esc(p.name)}"${dis}><span class="field-error" hidden></span></div>
        <div class="field" data-field="code"><label for="p-code">${esc(t('ruleSets.code'))} <span class="req" aria-hidden="true">*</span></label>
          <input id="p-code" type="text" maxlength="50" class="upper" value="${esc(p.code)}"${dis}><span class="field-error" hidden></span></div>
        <div class="field" data-field="group_name"><label for="p-group">${esc(t('progressions.group'))}</label>
          <input id="p-group" type="text" maxlength="100" value="${esc(p.group_name || '')}" placeholder="${esc(t('progressions.groupHelp'))}"${dis}><span class="field-error" hidden></span></div>
        <div class="field span-2" data-field="description"><label for="p-desc">${esc(t('progressions.description'))}</label>
          <input id="p-desc" type="text" maxlength="500" value="${esc(p.description || '')}"${dis}><span class="field-error" hidden></span></div>
        <div class="field" data-field="tie"><label for="p-tie">${esc(t('progressions.tie'))}</label>
          <select id="p-tie"${dis}>${opts([['tie_break', t('progressions.tieBreak')], ['advance_all', t('progressions.advanceAll')]], p.tie_at_cut)}</select></div>
        <fieldset class="field span-2 range-field" data-field="max_athletes" aria-describedby="p-ath-help">
          <legend>${esc(t('progressions.athletes'))}</legend>
          <span class="help" id="p-ath-help">${esc(t('progressions.athletesHelp'))}</span>
          <div class="range-inputs">
            <label for="p-min" class="sr-only">${esc(t('progressions.min'))}</label>
            <input id="p-min" type="number" min="1" step="1" value="${esc(p.min_athletes ?? '')}" placeholder="${esc(t('progressions.min'))}"${dis}>
            <span aria-hidden="true">–</span>
            <label for="p-max" class="sr-only">${esc(t('progressions.max'))}</label>
            <input id="p-max" type="number" min="1" step="1" value="${esc(p.max_athletes ?? '')}" placeholder="${esc(t('progressions.noLimit'))}"${dis}>
          </div>
          <span class="field-error" hidden></span>
        </fieldset>
      </fieldset>
      <section class="phases">
        <div class="section-head">
          <h2>${esc(t('progressions.template'))}</h2>
          ${ro ? '' : `<button type="button" class="btn btn-primary btn-sm push-right" id="add-phase">${icons.plus}${esc(t('events.addPhase'))}</button>`}
        </div>
        <div class="table-wrap phase-table-wrap">
          <table class="data-table phase-table">
            <thead><tr>
              ${ro ? '' : `<th scope="col">${esc(t('events.col.order'))}</th>`}
              <th scope="col">${esc(t('phase.field.name'))}</th>
              <th scope="col">${esc(t('progressions.type'))}</th>
              <th scope="col">${esc(t('phase.field.ranking'))}</th>
              <th scope="col">${esc(t('phase.field.advance_count'))}</th>
              <th scope="col">${esc(t('progressions.zeroAdvance'))}</th>
              <th scope="col">${esc(t('progressions.startOrder'))}</th>
              ${ro ? '' : `<th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th>`}
            </tr></thead>
            <tbody id="ph-rows"></tbody>
          </table>
        </div>
        <p class="note">${esc(t('progressions.note'))}</p>
      </section>
      <div class="form-actions">
        ${ro ? '' : `<button type="submit" class="btn btn-save" id="save-btn">${esc(t('common.save'))}</button>`}
        <a class="btn btn-primary" href="/api/progressions/${encodeURIComponent(p.id)}/export" download>${svg.download}${esc(t('ruleSets.export'))}</a>
        <button type="button" class="btn btn-primary" id="copy-prog">${esc(t('ruleSets.copy'))}</button>
        ${ro ? '' : `<button type="button" class="btn btn-delete push-right" id="del-prog">${icons.trash}${esc(t('progressions.delete'))}</button>`}
      </div>
    </form>`;

  const tbody = host.querySelector('#ph-rows');
  const read = () => tbody.querySelectorAll('tr[data-index]').forEach((tr) => {
    const r = rows[+tr.dataset.index];
    tr.querySelectorAll('[data-f]').forEach((c) => { r[c.dataset.f] = c.type === 'checkbox' ? (c.checked ? 1 : 0) : c.value; });
  });
  const draw = () => {
    tbody.innerHTML = rows.map((r, i) => {
      const last = i === rows.length - 1;
      const nm = esc(r.name || t('events.newPhase'));
      return `
        <tr data-index="${i}" data-name="${nm}">
          ${ro ? '' : `<td class="nowrap">
            <button type="button" class="icon-btn" data-up="${i}" aria-label="${esc(t('ruleSets.moveUp', { name: r.name }))}"${i === 0 ? ' disabled' : ''}>${svg.up}</button>
            <button type="button" class="icon-btn" data-down="${i}" aria-label="${esc(t('ruleSets.moveDown', { name: r.name }))}"${last ? ' disabled' : ''}>${svg.down}</button></td>`}
          <td><input type="text" data-f="name" value="${esc(r.name)}" class="in-name" aria-label="${esc(t('phase.field.name'))}"${dis}></td>
          <td><select data-f="phase_type" aria-label="${nm} – ${esc(t('progressions.type'))}"${dis}>${opts(PHASE_TYPES.map((x) => [x, t(`phaseType.${x}`)]), r.phase_type)}</select></td>
          <td><select data-f="ranking" aria-label="${nm} – ${esc(t('phase.field.ranking'))}"${dis}>${opts(RANKINGS.map((x) => [x, t(`ranking.${x}`)]), r.ranking)}</select></td>
          <td>${last ? '<span class="muted">–</span>' : `<input type="number" min="1" data-f="advance_count" value="${esc(r.advance_count ?? '')}" class="in-num" aria-label="${nm} – ${esc(t('phase.field.advance_count'))}"${dis}>`}</td>
          <td>${last ? '<span class="muted">–</span>' : `<input type="checkbox" data-f="zero_score_advance" class="in-check"${r.zero_score_advance ? ' checked' : ''} aria-label="${esc(t('progressions.zeroAdvanceLabel', { name: r.name || t('events.newPhase') }))}"${dis}>`}</td>
          <td><select data-f="start_order_method" aria-label="${nm} – ${esc(t('progressions.startOrder'))}"${dis}>${opts(START_ORDERS.map((x) => [x, t(`startOrder.${x}`)]), r.start_order_method)}</select></td>
          ${ro ? '' : `<td class="actions"><button type="button" class="icon-btn icon-btn-del" data-del="${i}" aria-label="${esc(t('ruleSets.deleteItem', { name: r.name || t('events.newPhase') }))}"${rows.length === 1 ? ' disabled' : ''}>${svg.x}</button></td>`}
        </tr>`;
    }).join('');
  };
  draw();
  tbody.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    read();
    if (b.dataset.up) { const i = +b.dataset.up; [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; }
    if (b.dataset.down) { const i = +b.dataset.down; [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; }
    if (b.dataset.del) rows.splice(+b.dataset.del, 1);
    draw();
  });
  const form = host.querySelector('#prog-form');
  host.querySelector('#p-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });
  const add = host.querySelector('#add-phase');
  if (add) add.addEventListener('click', () => {
    read();
    rows.push({ id: null, name: '', phase_type: 'custom', ranking: 'best', advance_count: null, zero_score_advance: 1, start_order_method: 'reverse_rank' });
    draw();
    tbody.querySelector('tr:last-child .in-name').focus();
  });

  host.querySelector('#copy-prog').addEventListener('click', () => formDialog({
    title: t('progressions.copyTitle'),
    fields: [
      { name: 'name', label: t('ruleSets.name'), value: t('ruleSets.copyName', { name: p.name }) },
      { name: 'code', label: t('ruleSets.code'), value: `${p.code}-COPY`.slice(0, 50), upper: true }
    ],
    submitLabel: t('ruleSets.createCopy'),
    onSubmit: async (v) => {
      const c = await api.post(`/progressions/${encodeURIComponent(p.id)}/copy`, v);
      toast(t('ruleSets.copied'));
      app.navigate(`/rules/progressions/${c.id}`);
    }
  }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (ro) return;
    read();
    form.querySelector('#form-alert').innerHTML = '';
    const btn = form.querySelector('#save-btn');
    btn.disabled = true;
    try {
      await api.put(`/progressions/${encodeURIComponent(p.id)}`, {
        row_version: p.row_version, name: host.querySelector('#p-name').value, code: host.querySelector('#p-code').value,
        tie_at_cut: host.querySelector('#p-tie').value,
        group_name: host.querySelector('#p-group').value, description: host.querySelector('#p-desc').value,
        min_athletes: host.querySelector('#p-min').value, max_athletes: host.querySelector('#p-max').value,
        phases: rows.map((r) => ({ id: r.id, name: r.name, phase_type: r.phase_type, ranking: r.ranking,
          advance_count: r.advance_count === '' ? null : r.advance_count, zero_score_advance: Boolean(Number(r.zero_score_advance)),
          start_order_method: r.start_order_method }))
      });
      toast(t('common.saved'));
      app.navigate(`/rules/progressions/${p.id}`);
    } catch (err) {
      btn.disabled = false;
      const lines = Object.entries(err.fieldErrors || {}).map(([k, v]) => {
        const m = k.match(/^phases\.(\d+)\.(\w+)$/);
        if (m) return `${rows[+m[1]].name || t('events.newPhase')} – ${t(`phase.field.${m[2]}`)}: ${t(v)}`;
        const label = { name: 'ruleSets.name', code: 'ruleSets.code', min_athletes: 'progressions.athletes', max_athletes: 'progressions.athletes' }[k];
        return label ? `${t(label)}: ${t(v)}` : t(v);
      });
      form.querySelector('#form-alert').innerHTML = `<div class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}
        ${lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>`;
    }
  });

  const del = host.querySelector('#del-prog');
  if (del) del.addEventListener('click', () => confirmDelete({
    title: t('progressions.deleteTitle'),
    html: esc(t('progressions.deleteText', { name: '\u0000' })).replace('\u0000', `<strong>${esc(p.name)}</strong>`),
    label: t('ruleSets.deleteConfirm'),
    match: p.code,
    onConfirm: async () => {
      await api.del(`/progressions/${encodeURIComponent(p.id)}`);
      toast(t('ruleSets.deleted'));
      app.navigate('/rules/progressions');
    }
  }));
}

