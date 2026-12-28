// Judging: the addresses of the head judge's and judges' tablets, each with
// a button to open it here, show it as a QR code for the tablet's camera, or copy it.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { esc, toast } from '../util.js';
import { infoDialog } from '../dialogs.js';
import { needCompetition } from './athletes.js';

const icon = {
  open: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
  qr: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v1M14 20h1M17 17h4v4h-4"/></svg>',
  copy: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>'
};

export async function renderHome(ctx) {
  const { el, app } = ctx;
  if (needCompetition(ctx, 'menu.judging')) return;
  let info = { headJudgeUrl: '', judgeUrls: ['', '', ''] };
  try { info = await api.get('/judging/info'); } catch { /* the address column stays empty */ }

  const tablets = [
    { key: 'head', name: t('judging.headJudgeTitle'), text: t('judging.headJudgeText'), url: info.headJudgeUrl, href: 'head-judge.html' },
    ...[1, 2, 3].map((n) => ({
      key: `judge${n}`, name: t('judging.judgeTitleN', { n }), text: '', url: info.judgeUrls[n - 1], href: `judge.html?judge=${n}`
    }))
  ];

  el.innerHTML = `
    <div class="page-head"><h1>${esc(t('judging.title'))}</h1></div>
    <p class="intro">${esc(t('judging.intro', { name: '\u0000' })).replace('\u0000', `<strong>${esc(app.activeCompetition.name)}</strong>`)}</p>
    <div class="card table-wrap">
      <table class="data-table tablet-table">
        <thead><tr>
          <th scope="col">${esc(t('judging.colTablet'))}</th>
          <th scope="col">${esc(t('judging.tabletAddress'))}</th>
          <th scope="col" class="actions"><span class="sr-only">${esc(t('judging.colActions'))}</span></th>
        </tr></thead>
        <tbody>${tablets.map((tb) => `
          <tr>
            <th scope="row" class="tablet-name">${esc(tb.name)}</th>
            <td><span class="mono tablet-url">${esc(tb.url) || '<span class="muted">–</span>'}</span></td>
            <td class="actions">
              <button type="button" class="btn btn-sm btn-primary" data-qr="${esc(tb.key)}" data-name="${esc(tb.name)}" data-url="${esc(tb.url)}" ${tb.url ? '' : 'disabled'}>${icon.qr}${esc(t('judging.showQr'))}</button>
              <button type="button" class="btn btn-sm btn-cancel" data-copy="${esc(tb.url)}" ${tb.url ? '' : 'disabled'}>${icon.copy}${esc(t('judging.copy'))}</button>
              <a class="btn btn-sm btn-cancel" href="${esc(tb.href)}" target="_blank" rel="noopener">${icon.open}${esc(t('judging.open'))}</a>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <p class="note">${esc(t('judging.network'))}</p>`;

  el.querySelectorAll('[data-qr]').forEach((b) => b.addEventListener('click', () => {
    infoDialog({
      title: t('judging.qrTitle', { name: b.dataset.name }),
      html: `<div class="qr-box">
          <img src="/api/judging/qr/${encodeURIComponent(b.dataset.qr)}?t=${Date.now()}" alt="${esc(t('judging.qrAlt', { name: b.dataset.name }))}" width="320" height="320">
          <p class="mono tablet-url">${esc(b.dataset.url)}</p>
          <p class="muted">${esc(t('judging.qrHelp'))}</p>
        </div>`
    });
  }));

  el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      toast(t('judging.copied'));
    } catch {
      toast(t('judging.copyFailed'), 'error');
    }
  }));
}

