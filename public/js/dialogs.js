// Reusable "type to confirm" delete dialog.
import { t } from './i18n.js';
import { esc } from './util.js';

// Small form in a dialog.
// formDialog({ title, html?, fields: [{ name, label, value, type: 'text'|'select', options: [[v, label]], upper }],
//              submitLabel, onSubmit(values) }) – onSubmit may throw an ApiError with fieldErrors.
export function formDialog({ title, html, fields, submitLabel, onSubmit }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  const control = (f) => (f.type === 'select'
    ? `<select id="dlg-${f.name}" name="${f.name}">${f.options.map(([v, l]) =>
      `<option value="${esc(v)}"${String(v) === String(f.value ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
    : `<input id="dlg-${f.name}" name="${f.name}" type="text" value="${esc(f.value ?? '')}" autocomplete="off"${f.upper ? ' class="upper"' : ''}>`);
  dlg.innerHTML = `
    <form class="dialog-body" novalidate>
      <h2 id="dlg-title">${esc(title)}</h2>
      ${html ? `<p>${html}</p>` : ''}
      ${fields.map((f) => `
        <div class="field" data-field="${f.name}">
          <label for="dlg-${f.name}">${esc(f.label)}</label>
          ${control(f)}
          <span class="field-error" hidden></span>
        </div>`).join('')}
      <div id="dlg-alert"></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-cancel" id="dlg-cancel">${esc(t('common.cancel'))}</button>
        <button type="submit" class="btn btn-save" id="dlg-ok">${esc(submitLabel)}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('form');
  dlg.querySelector('#dlg-cancel').addEventListener('click', () => dlg.close());
  form.querySelectorAll('input.upper').forEach((i) => i.addEventListener('input', () => { i.value = i.value.toUpperCase(); }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    form.querySelectorAll('.field').forEach((f) => {
      f.classList.remove('has-error');
      const m = f.querySelector('.field-error'); m.hidden = true; m.textContent = '';
    });
    dlg.querySelector('#dlg-alert').innerHTML = '';
    const values = Object.fromEntries(fields.map((f) => [f.name, form.elements[f.name].value]));
    const ok = dlg.querySelector('#dlg-ok');
    ok.disabled = true;
    try {
      await onSubmit(values);
      dlg.close();
    } catch (err) {
      ok.disabled = false;
      let shown = false;
      for (const [name, key] of Object.entries(err.fieldErrors || {})) {
        const wrap = form.querySelector(`.field[data-field="${name}"]`);
        if (!wrap) continue;
        wrap.classList.add('has-error');
        const m = wrap.querySelector('.field-error'); m.textContent = t(key); m.hidden = false;
        shown = true;
      }
      if (!shown) dlg.querySelector('#dlg-alert').innerHTML = `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  const first = form.querySelector('input, select');
  if (first) first.focus();
}

// Plain message dialog (e.g. an import report). `html` must already be escaped.
export function infoDialog({ title, html }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="dlg-title">${esc(title)}</h2>
      <div class="dialog-text">${html}</div>
      <div class="dialog-actions"><button type="submit" class="btn btn-primary">${esc(t('common.ok'))}</button></div>
    </form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

// confirmDelete({ title, html, warning, label, match, onConfirm })
// `html` must already be escaped. onConfirm may throw an ApiError; its message is shown.
export function confirmDelete({ title, html, warning, label, match, onConfirm }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="dlg-title">${esc(title)}</h2>
      <p>${html}</p>
      ${warning ? `<p class="alert alert-error">${esc(warning)}</p>` : ''}
      <div class="field">
        <label for="dlg-confirm">${esc(label)}</label>
        <input id="dlg-confirm" type="text" autocomplete="off" placeholder="${esc(match)}">
      </div>
      <div id="dlg-alert"></div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" class="btn btn-cancel">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn-delete" id="dlg-delete" disabled>${esc(t('common.delete'))}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);

  const input = dlg.querySelector('#dlg-confirm');
  const del = dlg.querySelector('#dlg-delete');
  const matches = () => input.value.trim().toUpperCase() === String(match).trim().toUpperCase();
  input.addEventListener('input', () => { del.disabled = !matches(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!del.disabled) del.click(); }
  });
  del.addEventListener('click', async () => {
    del.disabled = true;
    try {
      await onConfirm();
      dlg.close();
    } catch (err) {
      del.disabled = false;
      dlg.querySelector('#dlg-alert').innerHTML =
        `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  input.focus();
}

// Simple yes/no dialog. `html` must already be escaped.
// confirmDialog({ title, html, okLabel, okClass = 'btn-delete', onConfirm }) – onConfirm may throw an ApiError.
export function confirmDialog({ title, html, okLabel, okClass = 'btn-delete', onConfirm }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'dlg-title');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="dlg-title">${esc(title)}</h2>
      <p>${html}</p>
      <div id="dlg-alert"></div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" class="btn btn-cancel">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn ${esc(okClass)}" id="dlg-ok">${esc(okLabel)}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  const ok = dlg.querySelector('#dlg-ok');
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    try {
      await onConfirm();
      dlg.close();
    } catch (err) {
      ok.disabled = false;
      dlg.querySelector('#dlg-alert').innerHTML =
        `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    }
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  ok.focus();
}
