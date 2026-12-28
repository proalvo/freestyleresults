// Results › Print PDF: phase results, the results of every phase (the last first),
// the event's overall results or a phase's start list as a PDF file.
// The server makes the PDF (with the competition's banners from the Banners page);
// the browser saves it with its normal download.
import { api } from './api.js';
import { t } from './i18n.js';
import { esc, toast } from './util.js';

// Remembered on this computer, like the order of the Results table.
const saved = (() => {
  try { return JSON.parse(localStorage.getItem('fr.printOptions') || '{}') || {}; } catch { return {}; }
})();
const remember = (opts) => {
  try { localStorage.setItem('fr.printOptions', JSON.stringify(opts)); } catch { /* not remembered */ }
};

async function download(url) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw Object.assign(new Error('network'), { key: 'error.network' });
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || 'error.server'), { key: data.error || 'error.server' });
  }
  const name = decodeURIComponent(res.headers.get('X-File-Name') || 'results.pdf');
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
  return name;
}

// event: { id, code, name, phases: [{ id, name, status, has_start_list }] }
// phaseId: the phase open on the Results page; order: 'rank' | 'start'
export async function openPrintDialog({ event, phaseId, order }) {
  const held = event.phases.filter((p) => p.status !== 'skipped');
  const lastHeldId = held.length ? held[held.length - 1].id : null;
  const phases = held.filter((p) => p.has_start_list);
  let banners = { header: null, footer: null };
  try { banners = await api.get('/banners'); } catch { /* shown as none */ }

  const state = {
    kind: phases.length ? (['phase', 'phases', 'overall', 'startlist'].includes(saved.kind) ? saved.kind : 'phase') : 'overall',
    phaseId: phases.some((p) => p.id === phaseId) ? phaseId : (phases[phases.length - 1] || {}).id,
    order: order || 'rank',
    heading: saved.heading || 'auto',
    q: saved.q !== false,
    signature: Boolean(saved.signature),
    paper: saved.paper === 'letter' ? 'letter' : 'a4'
  };

  const dlg = document.createElement('dialog');
  dlg.className = 'dialog print-dialog';
  dlg.setAttribute('aria-labelledby', 'pd-title');
  const yes = (b) => esc(t(b ? 'print.bannerYes' : 'print.bannerNo'));

  dlg.innerHTML = `
    <form class="dialog-body" novalidate>
      <div class="pd-title">
        <h2 id="pd-title">${esc(t('print.title'))}</h2>
        <p class="muted">${esc(event.code)} · ${esc(event.name)}</p>
      </div>

      <fieldset class="pd-kinds">
        <legend>${esc(t('print.what'))}</legend>
        <label class="pd-kind"><input type="radio" name="kind" value="phase"${phases.length ? '' : ' disabled'}>
          <span><b>${esc(t('print.phase'))}</b><span class="small muted">${esc(t('print.phaseText'))}</span></span></label>
        <label class="pd-kind"><input type="radio" name="kind" value="phases"${phases.length ? '' : ' disabled'}>
          <span><b>${esc(t('print.allPhases'))}</b><span class="small muted">${esc(t('print.allPhasesText'))}</span></span></label>
        <label class="pd-kind"><input type="radio" name="kind" value="startlist"${phases.length ? '' : ' disabled'}>
          <span><b>${esc(t('print.startList'))}</b><span class="small muted">${esc(t('print.startListText'))}</span></span></label>
        <label class="pd-kind"><input type="radio" name="kind" value="overall">
          <span><b>${esc(t('print.overall'))}</b><span class="small muted">${esc(t('print.overallText'))}</span></span></label>
      </fieldset>

      <div class="pd-row pd-phase-opts">
        <div class="field"><label for="pd-phase">${esc(t('print.phaseLabel'))}</label>
          <select id="pd-phase">${phases.map((p) => `<option value="${esc(p.id)}"${p.id === state.phaseId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field pd-order"><span class="pd-label" id="pd-order-l">${esc(t('print.order'))}</span>
          <div class="pd-seg" role="group" aria-labelledby="pd-order-l">
            <button type="button" data-order="rank">${esc(t('results.byRank'))}</button>
            <button type="button" data-order="start">${esc(t('results.byStart'))}</button>
          </div></div>
      </div>

      <div class="pd-row">
        <div class="field pd-heading"><label for="pd-heading">${esc(t('print.heading'))}</label>
          <select id="pd-heading">
            <option value="auto">${esc(t('print.headingAuto'))}</option>
            <option value="results">${esc(t('print.results'))}</option>
            <option value="provisional">${esc(t('print.provisional'))}</option>
          </select></div>
        <div class="field"><label for="pd-paper">${esc(t('print.paper'))}</label>
          <select id="pd-paper">
            <option value="a4">${esc(t('print.a4'))}</option>
            <option value="letter">${esc(t('print.letter'))}</option>
          </select></div>
      </div>
      <p class="note pd-help">${esc(t('print.headingHelp'))}</p>

      <div class="pd-checks">
        <label class="checkbox pd-phase-only"><input type="checkbox" id="pd-q"> ${esc(t('print.showQ'))}</label>
        <label class="checkbox pd-sign"><input type="checkbox" id="pd-sign"> ${esc(t('print.signatureLine'))}</label>
      </div>

      <div class="pd-banners small">
        <span>${esc(t('print.bannersLine', { header: '§H', footer: '§F' })).replace('§H', `<b>${yes(banners.header)}</b>`).replace('§F', `<b>${yes(banners.footer)}</b>`)}</span>
        <a href="#/banners" id="pd-to-banners">${esc(t('menu.banners'))}</a>
      </div>

      <div id="pd-alert"></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-cancel" id="pd-cancel">${esc(t('common.cancel'))}</button>
        <button type="submit" class="btn btn-primary" id="pd-ok">${esc(t('print.save'))}</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);

  const $ = (sel) => dlg.querySelector(sel);
  const form = $('form');
  $('#pd-heading').value = state.heading;
  $('#pd-q').checked = state.q;
  $('#pd-sign').checked = state.signature;
  $('#pd-paper').value = state.paper;

  const draw = () => {
    form.querySelectorAll('input[name="kind"]').forEach((r) => {
      r.checked = r.value === state.kind;
      r.closest('.pd-kind').classList.toggle('is-on', r.checked);
    });
    const phase = state.kind === 'phase';
    const startList = state.kind === 'startlist';
    $('.pd-phase-opts').hidden = !phase && !startList;
    $('.pd-order').hidden = !phase;
    // A start list has no scores: no Results / Provisional heading, Q or signature.
    $('.pd-heading').hidden = startList;
    $('.pd-help').hidden = startList;
    $('.pd-sign').hidden = startList;
    // Q only means something when athletes advance to a later phase.
    $('.pd-phase-only').hidden = phase ? state.phaseId === lastHeldId : state.kind !== 'phases' || held.length < 2;
    form.querySelectorAll('[data-order]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.order === state.order)));
  };
  draw();

  form.querySelectorAll('input[name="kind"]').forEach((r) => r.addEventListener('change', () => { state.kind = r.value; draw(); }));
  form.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => { state.order = b.dataset.order; draw(); }));
  $('#pd-phase').addEventListener('change', (e) => { state.phaseId = e.target.value; draw(); });
  $('#pd-cancel').addEventListener('click', () => dlg.close());
  $('#pd-to-banners').addEventListener('click', () => dlg.close());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.heading = $('#pd-heading').value;
    state.q = $('#pd-q').checked;
    state.signature = $('#pd-sign').checked;
    state.paper = $('#pd-paper').value;
    remember({ kind: state.kind, heading: state.heading, q: state.q, signature: state.signature, paper: state.paper });

    const common = `heading=${encodeURIComponent(state.heading)}&signature=${state.signature ? 1 : 0}&paper=${state.paper}`;
    const q = `q=${state.q ? 1 : 0}`;
    const url = {
      phase: `/api/print/phases/${encodeURIComponent(state.phaseId)}?order=${state.order}&${q}&${common}`,
      phases: `/api/print/events/${encodeURIComponent(event.id)}/phases?${q}&${common}`,
      overall: `/api/print/events/${encodeURIComponent(event.id)}/overall?${common}`,
      startlist: `/api/print/phases/${encodeURIComponent(state.phaseId)}/start-list?paper=${state.paper}`
    }[state.kind];

    const ok = $('#pd-ok');
    ok.disabled = true;
    ok.textContent = t('print.making');
    $('#pd-alert').innerHTML = '';
    try {
      const name = await download(url);
      dlg.close();
      toast(t('print.saved', { name }));
    } catch (err) {
      ok.disabled = false;
      ok.textContent = t('print.save');
      $('#pd-alert').innerHTML = `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    }
  });

  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  $('#pd-ok').focus();
}
