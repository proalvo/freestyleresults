// Streaming: the catalogue of overlay packages found under the "overlays" directories.
// Each overlay has an address to add to the streaming software (OBS, vMix…) as a
// browser source. There is no default or active package: any of them can be used.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast } from '../util.js';

const icon = {
  open: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
  copy: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>',
  eye: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  reload: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>'
};

let clockTimer = null;
let lastClock = null;

function packageCard(p) {
  const preview = p.preview_url
    ? `<img class="overlay-preview" src="${esc(p.preview_url)}?t=${Date.now()}" alt="${esc(t('streaming.previewAlt', { name: p.name }))}" width="480" height="270">`
    : `<div class="overlay-preview overlay-preview-none" role="img" aria-label="${esc(t('streaming.noPreview'))}">${esc(t('streaming.noPreview'))}</div>`;
  const notes = [
    ...p.errors.map((e) => `<li class="note-warn">${esc(e)}</li>`),
    ...p.warnings.map((w) => `<li>${esc(w)}</li>`)
  ];
  const rows = p.overlays.map((o) => `
    <tr>
      <th scope="row" class="overlay-name">${esc(o.title)}<span class="hint">${esc(o.description)}</span></th>
      <td><span class="mono overlay-url">${esc(o.url)}</span></td>
      <td class="actions">
        <button type="button" class="btn btn-sm btn-primary" data-copy="${esc(o.url)}" ${p.valid ? '' : 'disabled'}>${icon.copy}${esc(t('streaming.copy'))}</button>
        ${p.valid ? `<a class="btn btn-sm btn-cancel" href="${esc(o.path)}" target="_blank" rel="noopener">${icon.open}${esc(t('streaming.open'))}</a>
        <a class="btn btn-sm btn-cancel" href="${esc(o.path)}?demo=1" target="_blank" rel="noopener">${icon.eye}${esc(t('streaming.sample'))}</a>` : ''}
      </td>
    </tr>`).join('');

  return `
    <article class="card overlay-package${p.valid ? '' : ' is-invalid'}" aria-labelledby="pkg-${esc(p.id)}">
      <div class="overlay-package-head">
        ${preview}
        <div class="overlay-package-info">
          <h2 id="pkg-${esc(p.id)}">${esc(p.name)} ${p.version ? `<span class="badge badge-draft">${esc(p.version)}</span>` : ''}</h2>
          <p>${esc(p.description)}</p>
          <dl class="overlay-meta">
            ${p.author ? `<div><dt>${esc(t('streaming.author'))}</dt><dd>${esc(p.author)}</dd></div>` : ''}
            ${p.resolution ? `<div><dt>${esc(t('streaming.resolution'))}</dt><dd>${esc(p.resolution)}</dd></div>` : ''}
            <div><dt>${esc(t('streaming.directory'))}</dt><dd class="mono">${esc(p.directory)}</dd></div>
          </dl>
          ${p.valid ? '' : `<p class="note note-warn">${esc(t('streaming.invalid'))}</p>`}
          ${notes.length ? `<ul class="overlay-notes">${notes.join('')}</ul>` : ''}
        </div>
      </div>
      ${rows ? `<div class="table-wrap"><table class="data-table overlay-table">
        <thead><tr>
          <th scope="col">${esc(t('streaming.colOverlay'))}</th>
          <th scope="col">${esc(t('streaming.colAddress'))}</th>
          <th scope="col" class="actions"><span class="sr-only">${esc(t('streaming.colActions'))}</span></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : ''}
    </article>`;
}

function clockText(c) {
  if (!c) return t('streaming.clockNone');
  if (c.seconds === null) return t('streaming.clockCleared');
  const ago = Math.max(0, Math.round((Date.now() - new Date(c.received_at).getTime()) / 1000));
  const vars = { seconds: c.seconds, ago, source: c.source || t('streaming.clockUnnamed') };
  if (ago > 5) return t('streaming.clockStale', vars);
  return t(c.running ? 'streaming.clockRunning' : 'streaming.clockStopped', vars);
}

function paintClock() {
  const el = document.getElementById('clock-status');
  if (!el) { clearInterval(clockTimer); clockTimer = null; return; }
  const fresh = lastClock && lastClock.seconds !== null && Date.now() - new Date(lastClock.received_at).getTime() <= 5000;
  el.textContent = clockText(lastClock);
  el.className = `clock-status ${fresh ? 'ok' : 'idle'}`;
}

// Live clock messages while the page is open (called from app.js).
export function onClock(clock) {
  lastClock = clock;
  paintClock();
}

export async function render(ctx) {
  const { el } = ctx;
  let data;
  let clock = null;
  try {
    [data, { clock }] = await Promise.all([api.get('/streaming/overlays'), api.get('/streaming/clock')]);
  } catch {
    el.innerHTML = `<h1>${esc(t('streaming.title'))}</h1><p class="note note-warn">${esc(t('error.network'))}</p>`;
    return;
  }
  lastClock = clock;
  paint(ctx, data);
}

function paint(ctx, data) {
  const { el, app } = ctx;
  const valid = data.packages.filter((p) => p.valid).length;

  el.innerHTML = `
    <div class="page-head">
      <h1>${esc(t('streaming.title'))}</h1>
      <button type="button" class="btn btn-cancel" id="rescan">${icon.reload}${esc(t('streaming.rescan'))}</button>
    </div>
    <p class="intro">${esc(t('streaming.intro'))}</p>
    ${app.activeCompetition
      ? `<p class="intro">${esc(t('streaming.follows', { name: '\u0000' })).replace('\u0000', `<strong>${esc(app.activeCompetition.name)}</strong>`)}</p>`
      : `<p class="note note-warn">${esc(t('streaming.noCompetition'))}</p>`}

    <section class="card overlay-clock" aria-labelledby="clock-title">
      <h2 id="clock-title" class="card-title inline">${esc(t('streaming.clockTitle'))}</h2>
      <span id="clock-status" class="clock-status" role="status"></span>
      <details class="clock-format">
        <summary>${esc(t('streaming.clockFormat'))}</summary>
        <p>${esc(t('streaming.clockFormatText', { url: data.base_url }))}</p>
        <pre class="mono">socket.emit('clock:time', { "seconds": 34 })
socket.emit('clock:time', { "seconds": 34, "total": 45, "running": true, "source": "timing-1" })
socket.emit('clock:time', "34")              // same as { "seconds": 34 }
socket.emit('clock:time', { "seconds": null }) // clears the time</pre>
        <p class="hint">${esc(t('streaming.clockFormatHelp'))}</p>
      </details>
    </section>

    <h2 class="overlay-catalogue-title">${esc(t('streaming.catalogue', { n: valid }))}</h2>
    ${data.packages.length
      ? `<div class="overlay-catalogue">${data.packages.map(packageCard).join('')}</div>`
      : `<p class="note">${esc(t('streaming.empty'))}</p>`}

    <p class="note">${esc(t('streaming.dirs'))} ${data.directories.map((d) => `<span class="mono">${esc(d)}</span>`).join(', ')}</p>
    <p class="note">${esc(t('streaming.network'))}</p>`;

  paintClock();
  if (!clockTimer) clockTimer = setInterval(paintClock, 1000);

  el.querySelector('#rescan').addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      paint(ctx, await api.post('/streaming/overlays/rescan'));
      toast(t('streaming.rescanned'));
    } catch {
      toast(t('error.network'), 'error');
      e.currentTarget.disabled = false;
    }
  });

  el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      toast(t('streaming.copied'));
    } catch {
      toast(t('streaming.copyFailed'), 'error');
    }
  }));
}
