// Head judge tablet: select event / phase / group / run, then follow the
// judges' sheets side by side, accept the run score and send the next athlete.
//   #/            select page
//   #/run/<id>    scoring review of one run
import { loadLanguage, applyI18n, t, locale } from '../i18n.js';
import { api } from '../api.js';
import { esc } from '../util.js';

const root = document.getElementById('hj');

const S = {
  overview: null,       // GET /judging/overview
  sel: { eventId: null, phaseId: null, groupId: null, run: 1 },
  selAthletes: null,    // athletes of the selected group and run
  selKey: '',
  detail: null,         // GET /judging/runs/:id
  busy: false,
  presence: null,   // judges:presence – which judge tablets are connected
  askDns: false,    // the DNS confirm window is open
  askRerun: false   // the Rerun confirm window is open
};

// ---- Small helpers -----------------------------------------------------

const icon = {
  scoring: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
  review: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  final: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  check: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#1b5e20" stroke-width="3.2"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  back: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M15 6l-6 6 6 6"/></svg>',
  prev: '<svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8"><path d="M15 6l-6 6 6 6"/></svg>',
  next: '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8"><path d="M9 6l6 6-6 6"/></svg>',
  arrow: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  dns: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
  offline: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12.5a10 10 0 0 1 4-2.2M19 12.5a10 10 0 0 0-3.2-1.9M2 8.8a15 15 0 0 1 6-3.4M22 8.8a15 15 0 0 0-9.5-4M8.5 16.1a5 5 0 0 1 7 0M12 20h.01M3 3l18 18"/></svg>',
  dual: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg>',
  full: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  exitFull: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>',
  undo: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
  reopen: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5"/></svg>'
};

const fmt = (n) => (n == null ? '' : Number(n).toFixed(2));

let alertTimer = null;
function showError(err, vars) {
  const el = document.getElementById('alert');
  el.textContent = t(err?.key || err || 'error.server', vars);
  el.hidden = false;
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// Connection of a judge's tablet: 'online', 'offline' (no tablet) or 'dual' (2+ tablets).
// Unknown (no presence message yet) counts as online, so nothing is flagged by mistake.
function connState(slot) {
  const p = S.presence?.judges?.[slot];
  if (!p) return 'online';
  return p.count === 0 ? 'offline' : p.count > 1 ? 'dual' : 'online';
}

const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

// Offline / 2 tablets replace the sheet status on the chip while they last.
function judgeChip(sheet, small = false) {
  const conn = connState(sheet.slot);
  const state = sheet.state === 'dns' ? 'dns' : conn === 'online' ? sheet.state : conn;
  return `<span class="jchip st-${state}${small ? ' small' : ''}">
    ${small ? '' : icon[state]}
    ${small ? '' : `<span class="slot">J${sheet.slot}</span>`}
    <span class="lbl">${esc(t(`hj.state.${state}`))}</span></span>`;
}

function fullButton() {
  if (!document.fullscreenEnabled) return '';
  const on = Boolean(document.fullscreenElement);
  const label = t(on ? 'judge.exitFullScreen' : 'judge.fullScreen');
  return `<span class="hj-divider" aria-hidden="true"></span>
    <button type="button" class="btn hj-full" data-act="full" aria-label="${esc(label)}" title="${esc(label)}">${on ? icon.exitFull : icon.full}</button>`;
}

// Judges of the selected phase (for the connection chips while nobody is on the water).
function selectedJudgeCount() {
  const p = findPhase(findEvent(S.sel.eventId), S.sel.phaseId);
  return p ? p.judge_count : 3;
}

// Always visible: the judges' status for the athlete on the water. The athlete's
// name is left out when the page already shows that athlete.
function judgeStrip(showWho = true) {
  const cur = S.overview?.current;
  if (!cur) {
    const problems = [1, 2, 3].slice(0, selectedJudgeCount())
      .filter((slot) => connState(slot) !== 'online').map((slot) => judgeChip({ slot, state: 'scoring' })).join('');
    return `<div class="judge-strip"><span class="who">${esc(t('hj.noneOnWater'))}</span>${problems}</div>`;
  }
  return `<div class="judge-strip" aria-label="${esc(t('hj.judgeStatus'))}">
    ${showWho ? `<span class="who">${esc(t('hj.bibName', { bib: cur.athlete.bib, name: cur.athlete.last_name }))}</span>` : ''}
    ${cur.sheets.map((s) => judgeChip(cur.run.is_dns ? { ...s, state: 'dns' } : s)).join('')}
  </div>`;
}

// ---- Data --------------------------------------------------------------

async function loadOverview() {
  S.overview = await api.get('/judging/overview');
  fixSelection();
}

const events = () => S.overview?.events || [];
const findEvent = (id) => events().find((e) => e.id === id);
const findPhase = (e, id) => e?.phases.find((p) => p.id === id);
const findGroup = (p, id) => p?.groups.find((g) => g.id === id);

function groupRuns(g) {
  return g.runs.length ? g.runs : [{ number: 1, started: 0, confirmed: 0 }];
}

function pickGroup(phase) {
  const cur = S.overview?.current;
  if (cur && cur.phase.id === phase.id) return { groupId: cur.group.id, run: cur.run.number };
  const open = phase.groups.find((g) => {
    const last = g.runs[g.runs.length - 1];
    return !last || last.confirmed < g.size;
  }) || phase.groups[phase.groups.length - 1];
  if (!open) return { groupId: null, run: 1 };
  const runs = groupRuns(open);
  return { groupId: open.id, run: runs[runs.length - 1].number };
}

function pickPhase(event) {
  const held = event.phases.filter((p) => p.status !== 'skipped');
  return held.find((p) => p.status === 'running') ||
    held.find((p) => p.status === 'pending') ||
    held[held.length - 1] || null;
}

function selectEvent(event) {
  const phase = (S.overview.current && S.overview.current.event.id === event.id)
    ? findPhase(event, S.overview.current.phase.id) : pickPhase(event);
  S.sel = { eventId: event.id, phaseId: phase ? phase.id : null, ...(phase ? pickGroup(phase) : { groupId: null, run: 1 }) };
}

// Keeps the selection valid after data changes; follows the athlete on the water at first.
function fixSelection() {
  const list = events();
  if (!list.length) { S.sel = { eventId: null, phaseId: null, groupId: null, run: 1 }; return; }
  let event = findEvent(S.sel.eventId);
  if (!event) {
    event = (S.overview.current && findEvent(S.overview.current.event.id)) || list[0];
    selectEvent(event);
    return;
  }
  const phase = findPhase(event, S.sel.phaseId);
  if (!phase || phase.status === 'skipped') { selectEvent(event); return; }
  const group = findGroup(phase, S.sel.groupId);
  if (!group) Object.assign(S.sel, pickGroup(phase));
}

async function loadSelAthletes() {
  const key = `${S.sel.groupId}|${S.sel.run}`;
  if (!S.sel.groupId) { S.selAthletes = null; S.selKey = ''; return; }
  const res = await api.get(`/judging/groups/${encodeURIComponent(S.sel.groupId)}/runs/${S.sel.run}`);
  if (`${S.sel.groupId}|${S.sel.run}` === key) { S.selAthletes = res.athletes; S.selKey = key; }
}

// ---- Select page -------------------------------------------------------

function headerSelect() {
  return `<header class="hj-header">${judgeStrip()}${fullButton()}</header>`;
}

function renderSelect() {
  if (!S.overview?.competition) {
    root.innerHTML = `${headerSelect()}<div class="center-msg"><p>${esc(t('hj.noCompetition'))}</p></div>`;
    return;
  }
  if (!events().length) {
    root.innerHTML = `${headerSelect()}<div class="center-msg"><p>${esc(t('hj.noEvents'))}</p></div>`;
    return;
  }
  const event = findEvent(S.sel.eventId);
  const phase = findPhase(event, S.sel.phaseId);

  const eventButtons = events().map((e) => `
    <button type="button" class="ev-btn${e.id === event.id ? ' is-sel' : ''}" data-act="event" data-id="${esc(e.id)}"
      aria-pressed="${e.id === event.id}">
      <span class="code">${esc(e.code)}</span>
      <span class="nm">${esc(e.name)} · ${esc(t('hj.athletesN', { n: e.entry_count }))}</span>
    </button>`).join('');

  const phaseButtons = event.phases.map((p) => {
    const skipped = p.status === 'skipped';
    const sel = phase && p.id === phase.id;
    const meta = skipped ? t('hj.notHeld')
      : p.start_list_ready ? t('hj.phaseMeta', { n: p.athletes, g: p.groups.length })
        : t('hj.noStartList');
    return `<button type="button" class="ph-btn${sel ? ' is-sel' : ''}" data-act="phase" data-id="${esc(p.id)}"
        ${skipped ? 'disabled' : ''} aria-pressed="${Boolean(sel)}">
      <span class="nm">${esc(p.name)}</span>
      <span class="badge ph-${esc(p.status)}">${esc(t(`hj.phase.${p.status}`))}</span>
      <span class="meta">${esc(meta)}</span>
    </button>`;
  }).join('');

  root.innerHTML = `
    ${headerSelect()}
    <div class="sel-body">
      <nav class="sel-events" aria-label="${esc(t('hj.event'))}">
        <div class="sel-label">${esc(t('hj.event'))}</div>
        ${eventButtons}
      </nav>
      <main class="sel-main">
        <div class="sel-head">
          <h1><span class="mono">${esc(event.code)}</span> ${esc(event.name)}</h1>
          <span class="info">${esc(t('hj.athletesN', { n: event.entry_count }))}</span>
        </div>
        <div class="sel-label">${esc(t('hj.phaseLabel'))}</div>
        <div class="phase-row" style="grid-template-columns: repeat(${Math.max(1, event.phases.length)}, minmax(0, 1fr))">${phaseButtons}</div>
        ${phase ? groupsSection(event, phase) : ''}
      </main>
    </div>`;
}

function groupsSection(event, phase) {
  const head = `<div class="groups-head">
    <div class="sel-label">${esc(t('hj.groupsAndRuns', { phase: phase.name }))}</div>
    <span class="info">${esc(t('hj.rankingInfo', { ranking: t(`ranking.${phase.ranking}`) }))}</span>
  </div>`;

  if (!phase.start_list_ready) {
    return `${head}<div class="groups"><div class="empty-box">
      <p>${esc(t(phase.start_list_blocker || 'judging.noAthletes'))}</p>
    </div></div>`;
  }

  const rows = phase.groups.map((g) => {
    const runs = groupRuns(g);
    const last = g.runs[g.runs.length - 1];
    const state = !last ? 'waiting' : last.confirmed >= g.size ? 'runsDone' : 'running';
    const isSelGroup = g.id === S.sel.groupId;
    return `<div class="grp${isSelGroup ? ' is-cur' : ''}">
      <div class="grp-name">
        <b>${esc(t('hj.groupN', { n: g.number }))}<span> / ${phase.groups.length}</span></b>
        <small>${esc(t('hj.athletesN', { n: g.size }))} · ${esc(t(`hj.group.${state}`))}</small>
      </div>
      <div class="runs">${runs.map((r) => {
        const sel = isSelGroup && r.number === S.sel.run;
        const done = r.confirmed >= g.size;
        const sub = r.started ? t('hj.scoredOf', { n: r.confirmed, of: g.size }) : t('hj.notStarted');
        return `<button type="button" class="run-btn${sel ? ' is-sel' : ''}" data-act="run" data-group="${esc(g.id)}" data-run="${r.number}" aria-pressed="${sel}">
          <b>${esc(t('hj.runN', { n: r.number }))}${done ? icon.check : ''}</b><small>${esc(sub)}</small>
        </button>`;
      }).join('')}</div>
    </div>`;
  }).join('');

  const g = findGroup(phase, S.sel.groupId);
  const r = g && groupRuns(g).find((x) => x.number === S.sel.run);
  let sub = '';
  if (g && r) {
    sub = t('hj.scoredInGroup', { n: r.confirmed, of: g.size });
    const list = S.selKey === `${g.id}|${S.sel.run}` ? S.selAthletes : null;
    if (list) {
      const next = list.find((a) => a.run_status !== 'confirmed');
      sub += ' · ' + (next ? t('hj.nextToStart', { bib: next.bib, name: `${next.last_name} ${next.first_name}` }) : t('hj.runDone'));
    }
  }
  return `${head}
    <div class="groups">${rows}</div>
    <div class="sel-bottom">
      <div>
        <div class="t">${g ? esc(t('hj.selTitle', { code: event.code, phase: phase.name, g: g.number, of: phase.groups.length, run: S.sel.run })) : ''}</div>
        <div class="s">${esc(sub)}</div>
      </div>
      <button type="button" class="btn btn-primary btn-big" data-act="open" ${g ? '' : 'disabled'}>${esc(t('hj.openScoring'))}${icon.arrow}</button>
    </div>`;
}

// ---- Scoring page ------------------------------------------------------

function sheetHtml(s, d) {
  if (d.run.is_dns) {
    return `<article class="sheet st-dns" aria-label="${esc(t('hj.judgeN', { n: s.slot }))}">
      <div class="sheet-head">
        <div class="l"><b>${esc(t('hj.judgeN', { n: s.slot }))}</b>${judgeChip({ ...s, state: 'dns' }, true)}</div>
      </div>
      <div class="dns-msg"><b>${esc(t('hj.dnsTitle'))}</b><span>${esc(t('hj.dnsColumn'))}</span></div>
      <div class="sheet-foot"><small>${esc(t('hj.note.dns'))}</small></div>
    </article>`;
  }
  const moves = s.moves.map((m) => {
    const off = !m.is_counted || m.is_void;
    const tag = m.is_void ? t('hj.voided') : !m.is_counted ? t('hj.notCounted') : '';
    return `<div class="mv${off ? ' off' : ''}${m.is_void ? ' void' : ''}">
      <span class="no">${m.sequence}</span>
      <div>
        <div class="nm">${esc(m.move_name)}${m.side ? ` <span class="side">${esc(m.side)}</span>` : ''} <span class="base">· ${m.base_points}</span></div>
        ${m.bonuses.length || tag ? `<div class="chips">
          ${m.bonuses.map((b) => `<span class="chip">${esc(b.name)} +${b.points}</span>`).join('')}
          ${tag ? `<span class="chip tag">${esc(tag)}</span>` : ''}
        </div>` : ''}
      </div>
      <span class="pts">${off ? '–' : m.points}</span>
    </div>`;
  }).join('');
  const note = s.state === 'final' ? t('hj.note.final')
    : s.state === 'review' ? t('hj.note.review')
      : s.reopened ? t('hj.note.reopened') : s.started ? t('hj.note.live') : t('hj.note.waiting');
  const conn = connState(s.slot);
  const connNote = conn === 'offline'
    ? (S.presence.judges[s.slot].since ? t('hj.offlineSince', { time: timeOf(S.presence.judges[s.slot].since) }) : t('hj.offlineNever'))
    : conn === 'dual' ? t('hj.twoTablets', { n: s.slot }) : '';
  return `<article class="sheet st-${s.state}${conn === 'online' ? '' : ' conn-bad'}" aria-label="${esc(t('hj.judgeN', { n: s.slot }))}">
    <div class="sheet-head">
      <div class="l"><b>${esc(t('hj.judgeN', { n: s.slot }))}</b>${judgeChip(s, true)}</div>
      <div class="r"><span class="tot">${s.total}</span><small>${esc(t(`hj.total.${s.state}`))}</small></div>
    </div>
    ${connNote ? `<div class="conn-note" role="status">${icon[conn]}<span>${esc(connNote)}</span></div>` : ''}
    ${d.run.rerun_count && d.run.status !== 'confirmed' && s.replaced_total != null
      ? `<div class="rerun-note" role="status">${icon.reopen}<span>${esc(t(d.run.rerun_count > 1 ? 'hj.rerunClearedN' : 'hj.rerunCleared', { total: s.replaced_total }))}</span></div>` : ''}
    <div class="moves">
      ${moves}
      ${s.state === 'scoring' ? `<div class="live">${icon.scoring}${esc(t(s.started ? 'hj.liveScoring' : 'hj.waitingJudge'))}</div>` : ''}
    </div>
    <div class="sheet-foot">
      <small>${esc(note)}</small>
      ${s.state !== 'scoring' ? `<button type="button" class="btn" data-act="reopen" data-slot="${s.slot}">${icon.reopen}${esc(t('hj.reopenTo', { slot: `J${s.slot}` }))}</button>` : ''}
    </div>
  </article>`;
}

function renderScore() {
  const d = S.detail;
  const cur = S.overview?.current;
  const confirmed = d.run.status === 'confirmed';
  const dns = d.run.is_dns;
  const pending = d.sheets.filter((s) => s.state !== 'final');

  let score;
  let scoreNote;
  if (dns) {
    score = t('hj.dns');
    scoreNote = t('hj.dnsNote');
  } else if (confirmed) {
    score = fmt(d.run.final_score);
    scoreNote = t('hj.meanOf', { list: d.sheets.map((s) => `J${s.slot} ${s.total}`).join(' · ') });
  } else if (d.all_final) {
    score = fmt(d.mean);
    scoreNote = t('hj.meanOf', { list: d.sheets.map((s) => `J${s.slot} ${s.total}`).join(' · ') });
  } else if (d.run.rerun_count && !d.sheets.some((s) => s.started)) {
    score = '– – –';
    scoreNote = t(d.run.rerun_count > 1 ? 'hj.rerunNoteN' : 'hj.rerunNote', { score: fmt(d.run.replaced_score) });
  } else {
    score = '– – –';
    scoreNote = t('hj.waitingFor', { n: d.sheets.length - pending.length, of: d.sheets.length, list: pending.map((s) => `J${s.slot}`).join(', ') });
  }

  // DNS is offered until the run's score has been accepted; Rerun also after it (not on a DNS run).
  // They share one slot, stacked, so the athlete's name keeps its room.
  const sideBtns = dns ? '' : `<div class="hj-side">
      ${confirmed ? '' : `<button type="button" class="btn hj-dns" data-act="dns-open" aria-label="${esc(t('hj.dnsTitle'))}" title="${esc(t('hj.dnsTitle'))}">${esc(t('hj.dns'))}</button>`}
      <button type="button" class="btn hj-rerun" data-act="rerun-open" title="${esc(t('hj.rerunTitle'))}">${icon.reopen}${esc(t('hj.rerun'))}</button>
    </div>`;
  const acceptBtn = dns
    ? `<div class="accepted dns">${esc(t('hj.dnsBadge'))}</div>
       <button type="button" class="btn btn-big" data-act="undo-dns">${icon.undo}${esc(t('hj.undoDns'))}</button>`
    : confirmed
    ? `<div class="accepted">${icon.final}${esc(t('hj.accepted'))}</div>`
    : d.all_final
      ? `<button type="button" class="btn btn-save btn-big" data-act="accept">${icon.final}${esc(t('hj.accept'))}</button>`
      : `<button type="button" class="btn btn-ghost btn-big" disabled>${esc(t('hj.accept'))}</button>`;

  let nextBtn = '';
  if (d.is_current && d.next_athlete && !d.is_group_end) {
    nextBtn = `<button type="button" class="btn btn-primary btn-big btn-stack" data-act="next">
      <span>${esc(t('hj.nextAthlete'))}</span><small>${esc(`${d.next_athlete.bib} ${d.next_athlete.last_name}`)}</small></button>`;
  } else if (!d.is_current && cur) {
    nextBtn = `<button type="button" class="btn btn-primary btn-big btn-stack" data-act="to-current">
      <span>${esc(t('hj.backToCurrent'))}</span><small>${esc(`${cur.athlete.bib} ${cur.athlete.last_name}`)}</small></button>`;
  }

  // Footer only at the group's end, for the head judge's decision; otherwise the space goes to the moves.
  let footer = '';
  if (d.is_group_end) {
    const ng = d.next_group_first;
    footer = `<div class="decide">
        <b>${esc(t('hj.lastOfRun', { run: d.run.number, g: d.group.number }))}</b>
        <small>${esc(t('hj.decideHelp'))}</small>
      </div>
      <button type="button" class="btn btn-primary btn-big btn-stack" data-act="next-run">
        <span>${esc(t('hj.nextRun'))}</span><small>${esc(t('hj.runN', { n: d.run.number + 1 }))} · ${esc(`${d.next_run_first.bib} ${d.next_run_first.last_name}`)}</small></button>
      ${ng
        ? `<button type="button" class="btn btn-big btn-stack" data-act="next-group">
            <span>${esc(t('hj.groupFinished'))}</span><small>${esc(t('hj.groupN', { n: ng.group_number }))} · ${esc(`${ng.bib} ${ng.last_name}`)}</small></button>`
        : `<button type="button" class="btn btn-big btn-stack" data-act="finish-phase">
            <span>${esc(t('hj.phaseFinished'))}</span><small>${esc(t('hj.backToPhases'))}</small></button>`}`;
  }

  root.innerHTML = `
    <header class="hj-header">
      <div class="hj-header-left">
        <button type="button" class="btn" data-act="phases">${icon.back}${esc(t('hj.phases'))}</button>
        <div class="hj-title">
          <strong><span class="mono">${esc(d.event.code)}</span> · ${esc(d.phase.name)}</strong>
        </div>
        <div class="hj-counters">
          <span class="counter solid"><span class="k">${esc(t('hj.group'))}</span><span class="v">${d.group.number}</span><span class="of">/ ${d.group.of}</span></span>
          <span class="counter"><span class="k">${esc(t('hj.run'))}</span><span class="v">${d.run.number}</span></span>
          ${d.run.rerun_count && !dns ? `<span class="counter rerun">${icon.reopen}${esc(t('hj.rerun'))}</span>` : ''}
        </div>
      </div>
      <div class="hj-header-right">${judgeStrip(!d.is_current)}${fullButton()}</div>
    </header>
    ${d.is_current ? '' : `<div class="viewing"><span>${esc(t('hj.viewingEarlier'))}</span></div>`}
    <section class="athlete-bar" aria-label="${esc(t('hj.athlete'))}">
      <div class="bib"><small>${esc(t('hj.bib'))}</small><b>${esc(d.athlete.bib)}</b></div>
      <div class="who">
        <span class="ln">${esc(d.athlete.last_name)}</span>
        <span class="sub">${esc([d.athlete.first_name, d.athlete.country_code].filter(Boolean).join(' · '))} · ${esc(t('hj.positionInGroup', { i: d.athlete.position, n: d.group.size, g: d.group.number }))}</span>
      </div>
      <div class="run-score">
        <span class="k">${esc(t('hj.runScore'))}</span>
        <span class="v${confirmed || d.all_final ? '' : ' waiting'}">${esc(score)}</span>
        <span class="n">${esc(scoreNote)}</span>
      </div>
      <div class="controls">
        <button type="button" class="btn btn-icon" data-act="prev" aria-label="${esc(t('hj.previous'))}" ${d.prev_run_id ? '' : 'disabled'}>${icon.prev}</button>
        ${sideBtns}
        ${acceptBtn}
        ${nextBtn}
      </div>
    </section>
    <div class="sheets" style="grid-template-columns: repeat(${d.sheets.length}, minmax(0, 1fr))">
      ${d.sheets.map((s) => sheetHtml(s, d)).join('')}
    </div>
    ${footer ? `<footer class="hj-footer">${footer}</footer>` : ''}
    ${S.askDns && !confirmed ? dnsModal(d) : ''}
    ${S.askRerun && !dns ? rerunModal(d) : ''}`;
}

// "Rerun this run?" – lists the scores that are cleared; the athlete makes the run again.
function rerunModal(d) {
  const started = d.sheets.filter((s) => s.started || s.state !== 'scoring');
  let list = started.length
    ? d.sheets.map((s) => `J${s.slot} ${s.total}${s.state === 'final' ? '' : ` (${t(`hj.total.${s.state}`)})`}`).join(' · ')
    : t('hj.rerunNoScores');
  if (d.run.status === 'confirmed') list += ` · ${t('hj.rerunAccepted', { score: fmt(d.run.final_score) })}`;
  return `<div class="jt-backdrop">
    <div class="jt-modal hj-dns-modal" role="dialog" aria-modal="true" aria-labelledby="rerun-title">
      <div class="jt-modal-head"><b id="rerun-title">${esc(t('hj.rerunQuestion'))}</b></div>
      <div class="dns-who">
        <div class="bib bib-sm"><small>${esc(t('hj.bib'))}</small><b>${esc(d.athlete.bib)}</b></div>
        <div><b>${esc(`${d.athlete.last_name} ${d.athlete.first_name}`)}</b>
          <span>${esc(t('hj.dnsWhere', { g: d.group.number, run: d.run.number }))}</span></div>
      </div>
      <div class="rerun-clear"><small>${esc(t('hj.rerunToClear'))}</small><b>${esc(list)}</b></div>
      <p class="dns-text">${esc(t('hj.rerunText', { run: d.run.number }))}</p>
      <div class="jt-modal-foot">
        <button type="button" class="btn jt-cancel" data-act="rerun-cancel">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn-primary jt-add" data-act="rerun-confirm">${esc(t('hj.rerunConfirm'))}</button>
      </div>
    </div>
  </div>`;
}

// "Did not start?" – a second, deliberate tap sets the run to 0 points.
function dnsModal(d) {
  return `<div class="jt-backdrop">
    <div class="jt-modal hj-dns-modal" role="dialog" aria-modal="true" aria-labelledby="dns-title">
      <div class="jt-modal-head"><b id="dns-title">${esc(t('hj.dnsQuestion'))}</b></div>
      <div class="dns-who">
        <div class="bib bib-sm"><small>${esc(t('hj.bib'))}</small><b>${esc(d.athlete.bib)}</b></div>
        <div><b>${esc(`${d.athlete.last_name} ${d.athlete.first_name}`)}</b>
          <span>${esc(t('hj.dnsWhere', { g: d.group.number, run: d.run.number }))}</span></div>
      </div>
      <p class="dns-text">${esc(t('hj.dnsText'))}</p>
      <div class="jt-modal-foot">
        <button type="button" class="btn jt-cancel" data-act="dns-cancel">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn-primary jt-add" data-act="dns-confirm">${esc(t('hj.dnsConfirm'))}</button>
      </div>
    </div>
  </div>`;
}

// ---- Actions -----------------------------------------------------------

async function putOnWater(phaseEntryId, runNumber) {
  const detail = await api.post('/judging/current', { phase_entry_id: phaseEntryId, run_number: runNumber });
  S.detail = detail;
  if (S.overview) S.overview.current = detail;
  go(`/run/${detail.run.id}`);
}

function go(path) {
  if (location.hash === `#${path}`) render();
  else location.hash = path;
}

const actions = {
  event: (el) => { selectEvent(findEvent(el.dataset.id)); render(); },
  phase: (el) => {
    const phase = findPhase(findEvent(S.sel.eventId), el.dataset.id);
    Object.assign(S.sel, { phaseId: phase.id }, pickGroup(phase));
    render();
  },
  run: (el) => { S.sel.groupId = el.dataset.group; S.sel.run = Number(el.dataset.run); render(); },
  // Opens scoring for the selected group and run: the first athlete without an
  // accepted score goes on the water; a finished run opens for review.
  open: async () => {
    await loadSelAthletes();
    const list = S.selAthletes || [];
    if (!list.length) return showError('judging.noAthletes');
    const next = list.find((a) => a.run_status !== 'confirmed');
    if (next) return putOnWater(next.phase_entry_id, S.sel.run);
    const last = [...list].reverse().find((a) => a.run_id);
    go(`/run/${last.run_id}`);
  },
  phases: () => go('/'),
  full: async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { /* the browser refused */ }
  },
  prev: () => { if (S.detail.prev_run_id) go(`/run/${S.detail.prev_run_id}`); },
  'to-current': () => { if (S.overview?.current) go(`/run/${S.overview.current.run.id}`); },
  'dns-open': () => { S.askDns = true; render(); },
  'dns-cancel': () => { S.askDns = false; render(); },
  'dns-confirm': async () => {
    S.askDns = false;
    S.detail = await api.post(`/judging/runs/${encodeURIComponent(S.detail.run.id)}/dns`);
    render();
  },
  'rerun-open': () => { S.askRerun = true; render(); },
  'rerun-cancel': () => { S.askRerun = false; render(); },
  'rerun-confirm': async () => {
    S.askRerun = false;
    S.detail = await api.post(`/judging/runs/${encodeURIComponent(S.detail.run.id)}/rerun`);
    render();
    scheduleRefresh();
  },
  'undo-dns': async () => {
    S.detail = await api.post(`/judging/runs/${encodeURIComponent(S.detail.run.id)}/undo-dns`);
    render();
  },
  accept: async () => {
    S.detail = await api.post(`/judging/runs/${encodeURIComponent(S.detail.run.id)}/accept`);
    render();
  },
  reopen: async (el) => {
    S.detail = await api.post(`/judging/runs/${encodeURIComponent(S.detail.run.id)}/reopen`, { slot: Number(el.dataset.slot) });
    render();
  },
  next: () => putOnWater(S.detail.next_athlete.phase_entry_id, S.detail.run.number),
  'next-run': () => putOnWater(S.detail.next_run_first.phase_entry_id, S.detail.run.number + 1),
  'next-group': () => putOnWater(S.detail.next_group_first.phase_entry_id, 1),
  'finish-phase': async () => {
    try {
      await api.post(`/judging/phases/${encodeURIComponent(S.detail.phase.id)}/finish`);
    } catch (err) {
      if (err.key === 'judging.unconfirmedRuns') return showError('hj.unconfirmedRuns');
      throw err;
    }
    S.detail = null;
    await loadOverview();
    go('/');
  }
};

root.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || S.busy) return;
  const act = actions[el.dataset.act];
  if (!act) return;
  S.busy = true;
  try {
    await act(el);
  } catch (err) {
    showError(err);
  } finally {
    S.busy = false;
  }
});

// ---- Rendering and live updates ----------------------------------------

function route() {
  const m = location.hash.match(/^#\/run\/([^/]+)$/);
  return m ? { page: 'run', id: decodeURIComponent(m[1]) } : { page: 'select' };
}

async function render() {
  const r = route();
  try {
    if (!S.overview) await loadOverview();
    if (r.page === 'run') {
      if (!S.detail || S.detail.run.id !== r.id) S.detail = await api.get(`/judging/runs/${encodeURIComponent(r.id)}`);
      renderScore();
    } else {
      renderSelect();
      const key = `${S.sel.groupId}|${S.sel.run}`;
      if (S.sel.groupId && S.selKey !== key) {
        await loadSelAthletes();
        if (route().page === 'select') renderSelect();
      }
    }
  } catch (err) {
    if (r.page === 'run' && err.status === 404) { S.detail = null; go('/'); return; }
    showError(err);
  }
}

// Socket messages arrive in bursts (several judges at once): refresh at most every 250 ms.
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try {
      await loadOverview();
      S.selKey = '';
      if (route().page === 'run' && S.detail) {
        S.detail = await api.get(`/judging/runs/${encodeURIComponent(S.detail.run.id)}`);
      }
    } catch (err) {
      if (err.status === 404) S.detail = null;
    }
    render();
  }, 250);
}

function connectSocket() {
  const conn = document.getElementById('conn');
  // eslint-disable-next-line no-undef
  const socket = io();
  socket.on('connect', () => { conn.hidden = true; scheduleRefresh(); });
  socket.on('disconnect', () => { conn.textContent = t('status.disconnected'); conn.hidden = false; });
  socket.on('judges:presence', (p) => { S.presence = p; render(); });
  socket.on('judging:changed', scheduleRefresh);
  socket.on('judging:dns', scheduleRefresh);
  socket.on('judging:rerun', scheduleRefresh);
  socket.on('judging:current', scheduleRefresh);
  socket.on('events:changed', scheduleRefresh);
  socket.on('athletes:changed', scheduleRefresh);
  socket.on('competition:active', () => { S.detail = null; S.sel.eventId = null; go('/'); scheduleRefresh(); });
}

async function init() {
  let state = { language: 'en' };
  try { state = await api.get('/app-state'); } catch { /* the connection banner tells */ }
  await loadLanguage(state.language);
  applyI18n();
  document.title = t('hj.pageTitle');
  document.addEventListener('fullscreenchange', render);
  window.addEventListener('hashchange', () => { document.getElementById('alert').hidden = true; S.askDns = false; S.askRerun = false; render(); });
  connectSocket();
  render();
}

init();



