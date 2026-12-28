// Main application: header, menu, hash router, live updates.
import { loadLanguage, applyI18n, t } from './i18n.js';
import { api } from './api.js';
import { esc } from './util.js';
import * as competitions from './views/competitions.js';
import * as events from './views/events.js';
import * as rulesets from './views/rulesets.js';
import * as athletes from './views/athletes.js';
import * as imports from './views/import.js';
import * as judging from './views/judging.js';
import * as results from './views/results.js';
import * as streaming from './views/streaming.js';
import * as banners from './views/banners.js';
import * as website from './views/website.js';
import * as about from './views/about.js';

const content = document.getElementById('content');

const app = {
  activeCompetition: null,
  currentView: null,

  navigate(path) {
    if (location.hash === `#${path}`) render();
    else location.hash = path;
  },

  async setActiveCompetition(id) {
    const res = await api.put('/app-state/active-competition', { id });
    this.updateActive(res.activeCompetition);
  },

  updateActive(competition) {
    this.activeCompetition = competition;
    const nameEl = document.getElementById('active-competition');
    document.getElementById('title-sep').hidden = !competition;
    nameEl.textContent = competition ? competition.name : '';
    document.title = competition ? `${competition.name} – FreestyleResults` : 'FreestyleResults';
  }
};

// Route table: '#/section/sub' → view. Capture groups are passed to the view.
const routes = [
  [/^competitions$/, (ctx) => competitions.renderList(ctx)],
  [/^competitions\/new$/, (ctx) => competitions.renderForm(ctx, { mode: 'new' })],
  [/^competitions\/edit$/, (ctx) => competitions.renderForm(ctx, { mode: 'edit' })],
  [/^events$/, (ctx) => events.renderList(ctx)],
  [/^events\/new$/, (ctx) => events.renderAdd(ctx)],
  [/^events\/([^/]+)$/, (ctx, id) => events.renderEdit(ctx, decodeURIComponent(id))],
  [/^athletes$/, (ctx) => athletes.renderList(ctx)],
  [/^athletes\/new$/, (ctx) => athletes.renderEdit(ctx, null)],
  [/^athletes\/([^/]+)$/, (ctx, id) => athletes.renderEdit(ctx, decodeURIComponent(id))],
  [/^import$/, (ctx) => imports.renderMethods(ctx)],
  [/^import\/csv$/, (ctx) => imports.renderCsv(ctx)],
  [/^import\/starttiin$/, (ctx) => imports.renderStarttiin(ctx)],
  [/^judging$/, (ctx) => judging.renderHome(ctx)],
  [/^results$/, (ctx) => results.render(ctx)],
  [/^results\/([^/]+)$/, (ctx, id) => results.render(ctx, decodeURIComponent(id))],
  [/^banners$/, (ctx) => banners.render(ctx)],
  [/^streaming$/, (ctx) => streaming.render(ctx)],
  [/^website$/, (ctx) => website.render(ctx)],
  [/^about$/, (ctx) => about.render(ctx)],
  [/^rules$/, (ctx) => rulesets.renderList(ctx)],
  [/^rules\/progressions$/, (ctx) => rulesets.renderProgressions(ctx)],
  [/^rules\/progressions\/([^/]+)$/, (ctx, id) => rulesets.renderProgressions(ctx, decodeURIComponent(id))],
  [/^rules\/([^/]+)$/, (ctx, id) => rulesets.renderEdit(ctx, decodeURIComponent(id))]
];

function matchRoute(path) {
  for (const [re, view] of routes) {
    const m = path.match(re);
    if (m) return { view, args: m.slice(1), name: re.source };
  }
  return null;
}

function placeholder(section) {
  const needsCompetition = !app.activeCompetition;
  content.innerHTML = `
    <h1>${esc(t(`menu.${section}`))}</h1>
    <p>${esc(t(needsCompetition ? 'common.selectCompetitionFirst' : 'common.comingSoon'))}</p>
    ${needsCompetition ? `<a class="btn btn-primary" href="#/competitions">${esc(t('common.toCompetitions'))}</a>` : ''}`;
}

async function render() {
  const path = (location.hash.replace(/^#\/?/, '') || 'competitions').replace(/\/$/, '');
  const section = path.split('/')[0];

  document.querySelectorAll('#menu a').forEach((a) => {
    const on = a.dataset.section === section;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });

  const route = matchRoute(path);
  app.currentView = path;
  if (route) await route.view({ el: content, app }, ...route.args);
  else placeholder(section);
  content.focus({ preventScroll: true });
}

function connectSocket() {
  const status = document.getElementById('status');
  const setStatus = (key, cls) => { status.textContent = t(key); status.className = `app-status ${cls}`; };
  // eslint-disable-next-line no-undef
  const socket = io();
  socket.on('connect', () => setStatus('status.connected', 'ok'));
  socket.on('disconnect', () => setStatus('status.disconnected', 'bad'));
  socket.on('competition:active', ({ competition }) => {
    const switched = (app.activeCompetition && app.activeCompetition.id) !== (competition && competition.id);
    app.updateActive(competition);
    if (switched) {
      // Event pages belong to the active competition; follow the switch.
      if (/^events\//.test(app.currentView)) app.navigate('/events');
      else if (app.currentView === 'events') events.renderList({ el: content, app });
      else if (/^athletes\//.test(app.currentView)) app.navigate('/athletes');
      else if (app.currentView === 'athletes') athletes.renderList({ el: content, app });
      else if (/^import/.test(app.currentView)) app.navigate('/import');
      else if (app.currentView === 'judging') judging.renderHome({ el: content, app });
      else if (/^results/.test(app.currentView)) app.navigate('/results');
    }
    if (app.currentView === 'competitions/edit' && !competition) app.navigate('/competitions');
    if (switched && app.currentView === 'streaming') streaming.render({ el: content, app });
    if (switched && app.currentView === 'banners') banners.render({ el: content, app });
  });
  // Streaming page: the run clock from the timing system and rescanned overlay packages.
  socket.on('overlay:clock', (clock) => { if (app.currentView === 'streaming') streaming.onClock(clock); });
  socket.on('overlays:changed', () => { if (app.currentView === 'streaming') streaming.render({ el: content, app }); });
  socket.on('banners:changed', ({ competitionId }) => {
    const mine = app.activeCompetition && app.activeCompetition.id === competitionId;
    if (mine && app.currentView === 'banners') banners.render({ el: content, app });
  });
  // Website: connection, approval and sending status.
  let websiteTimer = null;
  socket.on('website:changed', () => {
    if (app.currentView !== 'website') return;
    clearTimeout(websiteTimer);
    websiteTimer = setTimeout(() => website.refresh({ el: content, app }), 400);
  });
  socket.on('competitions:changed', () => {
    if (app.currentView === 'competitions') competitions.renderList({ el: content, app });
    // The website gave the competition its address.
    if (app.currentView === 'competitions/edit') competitions.refreshAddress({ el: content, app });
  });
  socket.on('rulesets:changed', () => {
    if (app.currentView === 'rules') rulesets.renderList({ el: content, app });
  });
  socket.on('athletes:changed', ({ competitionId }) => {
    const mine = app.activeCompetition && app.activeCompetition.id === competitionId;
    if (mine && app.currentView === 'athletes') athletes.renderList({ el: content, app });
  });
  // Scores and Q change live while the Results page is open.
  let resultsTimer = null;
  const refreshResults = ({ competitionId } = {}) => {
    const mine = app.activeCompetition && app.activeCompetition.id === competitionId;
    if (!mine || !/^results(\/|$)/.test(app.currentView || '')) return;
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#content select')) return;
    clearTimeout(resultsTimer);
    resultsTimer = setTimeout(() => {
      const m = (app.currentView || '').match(/^results\/(.+)$/);
      results.render({ el: content, app }, m ? decodeURIComponent(m[1]) : undefined);
    }, 300);
  };
  socket.on('results:changed', refreshResults);
  socket.on('judging:changed', refreshResults);
  socket.on('judging:current', refreshResults);
  socket.on('events:changed', ({ competitionId }) => {
    const mine = app.activeCompetition && app.activeCompetition.id === competitionId;
    if (mine && app.currentView === 'events') events.renderList({ el: content, app });
  });
}

async function init() {
  content.tabIndex = -1;
  let state = { language: 'en', activeCompetition: null };
  try { state = await api.get('/app-state'); } catch { /* shown by the status line */ }
  await loadLanguage(state.language);
  applyI18n();
  app.updateActive(state.activeCompetition);
  connectSocket();
  window.addEventListener('hashchange', render);
  render();
}

init();

