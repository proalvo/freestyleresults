// Banners: header and footer images of the printed results of the active competition.
//   #/banners
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast } from '../util.js';
import { confirmDialog } from '../dialogs.js';
import { needCompetition } from './athletes.js';

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/svg+xml'];
const ACCEPT = '.png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml';

const icon = {
  upload: '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>'
};

const fileOk = (file) => TYPES.includes(file.type) || /\.(png|jpe?g|svg)$/i.test(file.name);

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function card(position, info) {
  const name = t(`banners.${position}`);
  const id = `bn-${position}`;
  const size = info && info.width && info.height ? `${info.width} × ${info.height} px` : t('banners.noSize');
  const body = info
    ? `<div class="bn-preview bn-drop" data-drop="${position}">
         <img src="${esc(info.url)}" alt="${esc(t('banners.previewOf', { position: name.toLowerCase() }))}">
       </div>
       <div class="bn-meta">
         <span><b>${esc(info.file_name)}</b> <span class="muted">· ${esc(t('banners.fileInfo', { size, kb: Math.max(1, Math.round(info.byte_size / 1024)) }))}</span></span>
         <span class="bn-actions">
           <label class="btn btn-sm btn-primary file-btn">${esc(t('banners.replace'))}
             <input type="file" accept="${ACCEPT}" class="sr-only" data-file="${position}"></label>
           <button type="button" class="btn btn-sm btn-delete" data-remove="${position}">${esc(t('banners.remove'))}</button>
         </span>
       </div>`
    : `<div class="drop-zone bn-empty bn-drop bn-${position}-empty" data-drop="${position}">
         <span class="muted">${icon.upload}</span>
         <span>${esc(t('banners.drop'))}</span>
         <label class="btn btn-sm btn-primary file-btn">${esc(t('banners.choose'))}
           <input type="file" accept="${ACCEPT}" class="sr-only" data-file="${position}"></label>
       </div>`;
  return `<section class="card bn-card" aria-labelledby="${id}">
    <div class="bn-head">
      <h2 id="${id}">${esc(name)}</h2>
      <span class="badge ${info ? 'badge-active' : 'badge-draft'}">${esc(t(info ? 'banners.inUse' : 'banners.notUploaded'))}</span>
    </div>
    ${body}
    <p class="bn-status" aria-live="polite" data-status="${position}"></p>
  </section>`;
}

// A small A4 page showing where the banners go.
function pageThumb(b) {
  const lines = Array.from({ length: 7 }, () => '<span class="bn-line"></span>').join('');
  return `<figure class="bn-thumb">
    <div class="bn-page" aria-hidden="true">
      ${b.header ? `<img class="bn-page-head" src="${esc(b.header.url)}" alt="">` : '<span class="bn-page-gap"></span>'}
      <div class="bn-page-body"><span class="bn-title"></span><span class="bn-sub"></span>${lines}</div>
      <span class="bn-page-foot-text"></span>
      ${b.footer ? `<img class="bn-page-foot" src="${esc(b.footer.url)}" alt="">` : ''}
    </div>
    <figcaption class="small muted">${esc(t('banners.onPage'))}</figcaption>
  </figure>`;
}

export async function render(ctx) {
  const { el } = ctx;
  if (needCompetition(ctx, 'menu.banners')) return;
  let b;
  try {
    b = await api.get('/banners');
  } catch (err) {
    el.innerHTML = `<p class="alert alert-error" role="alert">${esc(t(err.key || 'error.server'))}</p>`;
    return;
  }

  el.innerHTML = `
    <div class="page-head"><h1>${esc(t('banners.title'))}</h1></div>
    <p class="hint bn-intro">${esc(t('banners.intro'))}</p>
    ${card('header', b.header)}
    ${card('footer', b.footer)}
    <div class="bn-info">
      <div class="bn-files">
        <b>${esc(t('banners.filesTitle'))}</b>
        <span>${esc(t('banners.filesTypes'))}</span>
        <span>${esc(t('banners.filesHeader'))}<br>${esc(t('banners.filesFooter'))}</span>
        <span>${esc(t('banners.filesMax'))}</span>
      </div>
      ${pageThumb(b)}
    </div>`;

  wire(ctx, b);
}

function wire(ctx, b) {
  const { el } = ctx;
  const status = (position, text, error = false) => {
    const s = el.querySelector(`[data-status="${position}"]`);
    if (!s) return;
    s.textContent = text;
    s.classList.toggle('field-error', error);
  };

  async function upload(position, file) {
    if (!file) return;
    if (!fileOk(file)) return status(position, t('banners.errorType'), true);
    if (file.size > MAX_BYTES) return status(position, t('banners.errorTooBig'), true);
    if (!file.size) return status(position, t('banners.errorEmpty'), true);
    status(position, t('banners.uploading'));
    el.querySelectorAll('input[type="file"], [data-remove]').forEach((x) => { x.disabled = true; });
    try {
      await api.put(`/banners/${position}`, { file_name: file.name, data: await readBase64(file) });
      toast(t('banners.uploaded'));
      await render(ctx);
    } catch (err) {
      el.querySelectorAll('input[type="file"], [data-remove]').forEach((x) => { x.disabled = false; });
      status(position, t(err.key || 'error.server'), true);
    }
  }

  el.querySelectorAll('[data-file]').forEach((input) => input.addEventListener('change', () => {
    upload(input.dataset.file, input.files[0]);
    input.value = '';
  }));

  el.querySelectorAll('[data-drop]').forEach((zone) => {
    const position = zone.dataset.drop;
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      upload(position, e.dataTransfer.files[0]);
    });
  });

  el.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', () => {
    const position = btn.dataset.remove;
    const name = t(`banners.${position}`);
    confirmDialog({
      title: t('banners.removeTitle', { position: name.toLowerCase() }),
      html: esc(t('banners.removeText', { name: b[position].file_name })),
      okLabel: t('banners.remove'),
      onConfirm: async () => {
        await api.del(`/banners/${position}`);
        toast(t('banners.removed'));
        await render(ctx);
      }
    });
  }));
}
