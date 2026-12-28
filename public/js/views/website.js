// Website: connect this server to the FreestyleResults website (one-time link by
// email + code), sending on/off, and the people who have access to this server's
// competitions on the website.
//   #/website
import { api } from '../api.js';
import { t, formatDateTime } from '../i18n.js';
import { esc, toast } from '../util.js';
import { confirmDialog } from '../dialogs.js';

const check = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';

// What the user typed in the Connect form survives live refreshes.
const draft = { url: '', email: '', server_name: '' };
let peopleCache = null;
let countdown = null;

function errorText(err) {
  return esc(t(err.key || 'error.server'));
}

function host(url) {
  return String(url || '').replace(/^https?:\/\//, '');
}

function connectForm() {
  return `
    <section class="card ws-card" aria-labelledby="ws-c">
      <h2 id="ws-c">${esc(t('website.connectTitle'))}</h2>
      <p class="hint">${esc(t('website.connectIntro'))}</p>
      <form id="ws-connect" class="ws-form" novalidate>
        <div id="ws-alert"></div>
        <div class="field">
          <label for="ws-url">${esc(t('website.url'))}</label>
          <span class="help">${esc(t('website.urlHelp'))}</span>
          <input id="ws-url" name="url" type="url" inputmode="url" autocomplete="url" placeholder="https://" value="${esc(draft.url)}" required>
        </div>
        <div class="grid-2 ws-grid">
          <div class="field">
            <label for="ws-email">${esc(t('website.email'))}</label>
            <span class="help">${esc(t('website.emailHelp'))}</span>
            <input id="ws-email" name="email" type="email" autocomplete="email" value="${esc(draft.email)}" required>
          </div>
          <div class="field">
            <label for="ws-name">${esc(t('website.serverName'))}</label>
            <span class="help">${esc(t('website.serverNameHelp'))}</span>
            <input id="ws-name" name="server_name" type="text" maxlength="100" placeholder="${esc(t('website.serverNamePlaceholder'))}" value="${esc(draft.server_name)}" required>
          </div>
        </div>
        <div><button type="submit" class="btn btn-primary" id="ws-connect-btn">${esc(t('website.connect'))}</button></div>
      </form>
    </section>`;
}

function waiting(p) {
  const left = Math.max(0, Math.round((Date.parse(p.expires_at) - Date.now()) / 60000));
  return `
    <section class="card ws-card ws-wait" aria-labelledby="ws-w">
      <h2 id="ws-w">${esc(t('website.checkEmail'))}</h2>
      <p class="hint">${esc(t('website.sentTo', { email: '\u0000' })).replace('\u0000', `<b>${esc(p.email)}</b>`)}</p>
      <p class="ws-code-label">${esc(t('website.mustShow'))}</p>
      <div class="ws-code" aria-label="${esc(t('website.codeAria', { code: p.code.split('').join(' ') }))}">${esc(p.code.slice(0, 3))} ${esc(p.code.slice(3))}</div>
      <p class="hint" id="ws-left" aria-live="polite">${esc(t('website.waiting', { min: left }))}</p>
      <div class="ws-row ws-center">
        <button type="button" class="btn btn-sm ws-line" id="ws-resend">${esc(t('website.resend'))}</button>
        <button type="button" class="btn btn-sm btn-cancel" id="ws-cancel">${esc(t('common.cancel'))}</button>
      </div>
    </section>
    <p class="hint">${esc(t('website.noEmail'))}</p>`;
}

function ended(p) {
  return `<div class="alert alert-error" role="alert">${esc(t(p.status === 'rejected' ? 'website.rejected' : 'website.expired'))}</div>`;
}

function connected(s) {
  const lastSync = s.last_success_at ? formatDateTime(s.last_success_at) : '–';
  return `
    <section class="card ws-card" aria-labelledby="ws-s" id="ws-sync">
      <div class="ws-row ws-between">
        <h2 id="ws-s">${esc(t('website.syncTitle'))}</h2>
        ${s.token_readable
          ? `<span class="ws-ok">${check}${esc(t('website.connected'))}</span>`
          : `<span class="badge badge-archived">${esc(t('website.tokenUnreadable'))}</span>`}
      </div>
      <p class="hint">${esc(t('website.connectedAs', { site: host(s.site_url), email: s.account_email || '', server: s.server_name || '' }))}</p>
      ${s.last_error ? `<div class="alert alert-error" role="alert">${esc(t(s.last_error))}</div>` : ''}
      <div class="ws-stats">
        <div><small>${esc(t('website.lastSync'))}</small><b>${esc(lastSync)}</b></div>
        <div><small>${esc(t('website.waitingToSend'))}</small><b>${esc(t('website.changes', { n: s.pending }))}</b></div>
        <div><small>${esc(t('website.sentToday'))}</small><b>${esc(t('website.changes', { n: s.sent_today }))}</b></div>
        <div><small>${esc(t('website.rejectedRows'))}</small><b>${s.rejected_today ? esc(String(s.rejected_today)) : esc(t('website.none'))}</b></div>
      </div>
      <label class="checkbox"><input type="checkbox" id="ws-enabled"${s.enabled ? ' checked' : ''}>${esc(t('website.sendAuto'))}</label>
      <p class="hint">${esc(t('website.sendAutoHelp'))}</p>
      <div class="ws-row">
        <button type="button" class="btn btn-primary" id="ws-sendall">${esc(t('website.sendAll'))}</button>
        <a class="btn ws-line" href="${esc(s.site_url)}/index.php" target="_blank" rel="noopener">${esc(t('website.open'))}</a>
        <button type="button" class="btn btn-delete push-right" id="ws-disconnect">${esc(t('website.disconnect'))}</button>
      </div>
    </section>
    <section class="card ws-card" aria-labelledby="ws-a" id="ws-people">
      <h2 id="ws-a">${esc(t('website.peopleTitle'))}</h2>
      <p class="hint">${esc(t('website.peopleIntro'))}</p>
      <div id="ws-people-body"><p class="muted">${esc(t('common.loading'))}</p></div>
    </section>`;
}

function peopleTable(data) {
  const comps = data.competitions || [];
  const nameOf = (p) => (p.competition_id === '*' ? t('website.allCompetitions', { n: comps.length }) : (p.competition_name || '–'));
  const rows = (data.people || []).map((p) => `
    <tr>
      <td>${esc(p.email)}</td>
      <td><span class="ws-tag ${p.role === 'owner' ? 'ws-own' : 'ws-adm'}">${esc(t(p.role === 'owner' ? 'website.owner' : 'website.admin'))}</span></td>
      <td>${esc(nameOf(p))}</td>
      <td>${p.publisher ? esc(t('website.you')) : p.last_login_at ? esc(t('website.lastLogin', { date: formatDateTime(p.last_login_at.replace(' ', 'T') + 'Z') })) : `<span class="ws-tag ws-inv">${esc(t('website.invited'))}</span>`}</td>
      <td class="actions">${p.publisher ? '' : `<button type="button" class="btn btn-xs btn-delete" data-remove="${p.user_id}" data-comp="${esc(p.competition_id)}" data-email="${esc(p.email)}">${esc(t('common.remove'))}</button>`}</td>
    </tr>`).join('');
  return `
    <div class="table-wrap"><table class="data-table ws-table">
      <thead><tr><th scope="col">${esc(t('website.col.email'))}</th><th scope="col">${esc(t('website.col.role'))}</th><th scope="col">${esc(t('website.col.competitions'))}</th><th scope="col">${esc(t('website.col.status'))}</th><th scope="col"><span class="sr-only">${esc(t('competitions.col.actions'))}</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <form id="ws-invite" class="ws-add" novalidate>
      <div class="field"><label for="ws-i-email">${esc(t('website.col.email'))}</label><input id="ws-i-email" type="email" placeholder="name@example.com" required></div>
      <div class="field"><label for="ws-i-role">${esc(t('website.col.role'))}</label><select id="ws-i-role"><option value="admin">${esc(t('website.admin'))}</option><option value="owner">${esc(t('website.owner'))}</option></select></div>
      <div class="field"><label for="ws-i-comp">${esc(t('website.col.competitions'))}</label><select id="ws-i-comp">
        ${comps.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}
        <option value="*">${esc(t('website.allCompetitions', { n: comps.length }))}</option></select></div>
      <button type="submit" class="btn btn-primary">${esc(t('website.invite'))}</button>
    </form>
    <p class="hint">${esc(t('website.rolesHelp'))}</p>`;
}

async function loadPeople(el) {
  const box = el.querySelector('#ws-people-body');
  if (!box) return;
  if (peopleCache) box.innerHTML = peopleTable(peopleCache);
  try {
    peopleCache = await api.get('/website/people');
    box.innerHTML = peopleTable(peopleCache);
  } catch (err) {
    box.innerHTML = `<p class="alert alert-error" role="alert">${errorText(err)}</p>`;
    return;
  }
  bindPeople(el);
}

function bindPeople(el) {
  const form = el.querySelector('#ws-invite');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = form.querySelector('#ws-i-email').value.trim();
    if (!email) { form.querySelector('#ws-i-email').focus(); return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      peopleCache = await api.post('/website/people', {
        email, role: form.querySelector('#ws-i-role').value, competition_id: form.querySelector('#ws-i-comp').value
      });
      toast(t('website.invitationSent', { email }));
      loadPeople(el);
    } catch (err) {
      btn.disabled = false;
      toast(err.key === 'website.err.invalid' ? t('website.err.inviteInvalid') : t(err.key || 'error.server'), 'error');
    }
  });
  el.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => confirmDialog({
    title: t('website.removeTitle'),
    html: esc(t('website.removeText', { email: b.dataset.email })),
    okLabel: t('common.remove'),
    onConfirm: async () => {
      await api.del(`/website/people/${encodeURIComponent(b.dataset.remove)}?competition_id=${encodeURIComponent(b.dataset.comp)}`);
      toast(t('website.removed'));
      loadPeople(el);
    }
  })));
}

function bindSync(el, s) {
  el.querySelector('#ws-enabled').addEventListener('change', async (e) => {
    try { await api.post('/website/enabled', { enabled: e.target.checked }); } catch (err) { toast(t(err.key || 'error.server'), 'error'); }
  });
  el.querySelector('#ws-sendall').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const r = await api.post('/website/send-all');
      toast(t('website.queued', { n: r.queued }));
    } catch (err) {
      toast(t(err.key || 'error.server'), 'error');
    }
    e.target.disabled = false;
  });
  el.querySelector('#ws-disconnect').addEventListener('click', () => confirmDialog({
    title: t('website.disconnectTitle'),
    html: esc(t('website.disconnectText', { site: host(s.site_url) })),
    okLabel: t('website.disconnect'),
    onConfirm: async () => {
      await api.post('/website/disconnect');
      peopleCache = null;
      render({ el });
    }
  }));
}

export async function render({ el }) {
  clearInterval(countdown);
  let s;
  try {
    s = await api.get('/website');
  } catch (err) {
    el.innerHTML = `<p class="alert alert-error" role="alert">${errorText(err)}</p>`;
    return;
  }
  const p = s.pairing;
  let body;
  if (s.connected) body = connected(s);
  else if (p && p.status === 'pending') body = waiting(p);
  else body = (p ? ended(p) : '') + connectForm();

  el.innerHTML = `
    <div class="website-page">
      <div class="page-head"><h1>${esc(t('website.title'))}</h1></div>
      <p class="hint ws-lead">${esc(t('website.lead'))}</p>
      ${body}
    </div>`;

  // ---- Connect -----------------------------------------------------------
  const form = el.querySelector('#ws-connect');
  if (form) {
    if (!draft.url && p) { draft.url = p.site_url || ''; draft.email = p.email || ''; draft.server_name = p.server_name || ''; }
    form.addEventListener('input', (e) => { if (e.target.name in draft) draft[e.target.name] = e.target.value; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('#ws-connect-btn');
      btn.disabled = true;
      form.querySelector('#ws-alert').innerHTML = '';
      try {
        await api.post('/website/connect', { url: draft.url, email: draft.email, server_name: draft.server_name });
        render({ el });
      } catch (err) {
        btn.disabled = false;
        form.querySelector('#ws-alert').innerHTML = `<p class="alert alert-error" role="alert">${errorText(err)}</p>`;
      }
    });
    if (!draft.url) form.querySelector('#ws-url').focus();
  }

  // ---- Waiting for the approval ---------------------------------------------
  if (p && p.status === 'pending' && !s.connected) {
    countdown = setInterval(() => {
      const left = el.querySelector('#ws-left');
      if (!left) { clearInterval(countdown); return; }
      left.textContent = t('website.waiting', { min: Math.max(0, Math.round((Date.parse(p.expires_at) - Date.now()) / 60000)) });
    }, 15000);
    el.querySelector('#ws-resend').addEventListener('click', async () => {
      try { await api.post('/website/resend'); toast(t('website.resent')); } catch (err) { toast(t(err.key || 'error.server'), 'error'); }
    });
    el.querySelector('#ws-cancel').addEventListener('click', async () => {
      await api.post('/website/cancel');
      render({ el });
    });
  }

  // ---- Connected ------------------------------------------------------------
  if (s.connected) {
    bindSync(el, s);
    loadPeople(el);
  }
}

// Live refresh (website:changed): only the synchronisation card is redrawn while
// connected, so the people list and anything typed there stay as they are.
export async function refresh({ el }) {
  const s = await api.get('/website').catch(() => null);
  if (!s) return;
  const card = el.querySelector('#ws-sync');
  if (!s.connected || !card) {
    const active = document.activeElement;
    if (active && active.closest && active.closest('#ws-connect')) return;   // the user is typing
    render({ el });
    return;
  }
  const tmp = document.createElement('div');
  tmp.innerHTML = connected(s);
  const fresh = tmp.querySelector('#ws-sync');
  const focusId = document.activeElement && card.contains(document.activeElement) ? document.activeElement.id : null;
  card.replaceWith(fresh);
  bindSync(el, s);
  if (focusId && el.querySelector(`#${focusId}`)) el.querySelector(`#${focusId}`).focus();
}
