/* FreestyleResults – common overlay script, shared by every overlay package.
 *
 * An overlay page in a package is plain HTML + the package's theme.css. This script gets
 * the data, keeps it live and writes it into the page through data-fr-* attributes, so a
 * package needs no JavaScript of its own.
 *
 * Page set-up:
 *   <link rel="stylesheet" href="/overlay-kit/overlay.css">
 *   <link rel="stylesheet" href="theme.css">
 *   <script src="/socket.io/socket.io.js"></script>
 *   <script src="/overlay-kit/overlay.js" defer></script>
 *   <body data-fr-overlay="athlete">        startlist | athlete | groupresults | leaderboard
 *
 * Bindings (a path is a dotted name in the data, e.g. athlete.name; "!path" = not):
 *   data-fr-text="path"                text of the element
 *   data-fr-if="path"                  element is shown only when the value is true / non-empty
 *   data-fr-class="cls:path cls2:!path"  adds the class when the value is true
 *   data-fr-attr="title:path"          sets attributes
 *   data-fr-var="--name:path"          sets a CSS custom property (e.g. a bar's width)
 *   <template data-fr-each="path">     repeats the template's content for every item of a list;
 *                                      inside it paths are read from the item, plus
 *                                      $index (0, 1, …), $number (1, 2, …), $odd, $even and $root.<path>
 *
 * Size: put the overlay in <div class="fr-stage">; it is drawn at 1920×1080 (or the body's
 * data-fr-width / data-fr-height) and scaled to the browser source's size, e.g. 1280×720.
 *
 * The <body> gets the class "fr-visible" when there is something to show (data.visible) and
 * "fr-hidden" when not, so theme.css can animate the overlay in and out.
 *
 * Data: GET /api/overlay/<type> (see src/api/overlay.js) plus
 *   clock  { has, seconds, seconds_text "34", text "0:34", running, total, progress (0–100),
 *            progress_pct "76%", low (10 s or less), ended (0 s) }  from the timing system
 *   page   { number, count, from, to, total, text "1–10 of 18", multi }  when a list is paged
 *
 * Address options (query string):
 *   ?phase=<id>&group=<n>   show a given phase / group instead of the current one
 *   ?rows=10                show the list ("rows") 10 at a time  (default: body's data-fr-rows)
 *   ?cycle=8                change the page every 8 seconds        (default: body's data-fr-cycle)
 *   ?hold=3                 athlete: keep an accepted score on screen at least 3 s before the
 *                           next athlete is shown (default: body's data-fr-hold)
 *   ?page=2                 show that page only (no cycling)
 *   ?demo=1                 sample data and a running clock, for designing a package
 *
 * Own JavaScript (optional): document.addEventListener('fr:render', (e) => e.detail)  // the data
 */
(function () {
  'use strict';

  var body = document.body;
  var params = new URLSearchParams(location.search);
  var type = body.getAttribute('data-fr-overlay') || document.documentElement.getAttribute('data-fr-overlay');
  var demo = params.get('demo') === '1' || params.get('demo') === 'true';
  var CLOCK_STALE_MS = 5000;

  var state = { data: null, clock: null, clockAt: 0, total: null, page: 0 };

  // ---- Paths ---------------------------------------------------------------
  function lookup(path, scope) {
    var neg = false;
    path = String(path || '').trim();
    if (path.charAt(0) === '!') { neg = true; path = path.slice(1).trim(); }
    var parts = path.split('.');
    var v;
    if (parts[0] === '$index') { v = scope.index; parts.shift(); }
    else if (parts[0] === '$number') { v = scope.index + 1; parts.shift(); }
    else if (parts[0] === '$odd') { v = scope.index % 2 === 1; parts.shift(); }
    else if (parts[0] === '$even') { v = scope.index % 2 === 0; parts.shift(); }
    else if (parts[0] === '$root') { v = scope.root; parts.shift(); }
    else v = scope.data;
    for (var i = 0; i < parts.length && v !== undefined && v !== null; i++) {
      if (parts[i] !== '') v = v[parts[i]];
    }
    if (neg) return !truthy(v);
    return v;
  }

  function truthy(v) {
    if (Array.isArray(v)) return v.length > 0;
    return v !== undefined && v !== null && v !== false && v !== '' && v !== 0;
  }

  function pairs(spec) {
    return String(spec || '').split(/\s+/).filter(Boolean).map(function (p) {
      var at = p.indexOf(':');
      return at > 0 ? [p.slice(0, at), p.slice(at + 1)] : null;
    }).filter(Boolean);
  }

  // ---- Binding -------------------------------------------------------------
  function bindElement(el, scope) {
    var a;
    if ((a = el.getAttribute('data-fr-text')) !== null) {
      var v = lookup(a, scope);
      var text = v === undefined || v === null ? '' : String(v);
      if (el.textContent !== text) el.textContent = text;
    }
    if ((a = el.getAttribute('data-fr-if')) !== null) {
      var show = truthy(lookup(a, scope));
      if (el.hidden === show) el.hidden = !show;
    }
    if ((a = el.getAttribute('data-fr-class')) !== null) {
      pairs(a).forEach(function (p) { el.classList.toggle(p[0], truthy(lookup(p[1], scope))); });
    }
    if ((a = el.getAttribute('data-fr-attr')) !== null) {
      pairs(a).forEach(function (p) {
        var val = lookup(p[1], scope);
        if (val === undefined || val === null || val === false) el.removeAttribute(p[0]);
        else el.setAttribute(p[0], val === true ? '' : String(val));
      });
    }
    if ((a = el.getAttribute('data-fr-var')) !== null) {
      pairs(a).forEach(function (p) {
        var val = lookup(p[1], scope);
        el.style.setProperty(p[0], val === undefined || val === null ? '' : String(val));
      });
    }
  }

  function bindEach(tpl, scope) {
    var list = lookup(tpl.getAttribute('data-fr-each'), scope);
    if (!Array.isArray(list)) list = [];
    var key = JSON.stringify(list);
    var nodes = tpl._frNodes || [];
    if (tpl._frKey === key && nodes.length) return;   // same items: keep the DOM as it is
    tpl._frKey = key;
    nodes.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    var made = [];
    var after = tpl;
    list.forEach(function (item, index) {
      var itemScope = { data: item, root: scope.root, index: index };
      var frag = tpl.content.cloneNode(true);
      var kids = Array.prototype.slice.call(frag.childNodes);
      kids.forEach(function (k) { k._frOwner = tpl; walkChildren(k, itemScope, true); });
      after.parentNode.insertBefore(frag, after.nextSibling);
      after = kids[kids.length - 1] || after;
      made = made.concat(kids);
    });
    tpl._frNodes = made;
  }

  // Binds `node` (when self is true) and its children; nodes made by a template are bound by it.
  function walkChildren(node, scope, self) {
    if (node.nodeType !== 1) return;
    if (self) {
      if (node.tagName === 'TEMPLATE') {
        if (node.hasAttribute('data-fr-each')) bindEach(node, scope);
        return;
      }
      bindElement(node, scope);
    }
    var child = node.firstChild;
    while (child) {
      if (!(child._frOwner && child._frOwner.parentNode === node)) walkChildren(child, scope, true);
      // The next sibling is read only now: a list (template) has just replaced its items, so a
      // sibling read before would be one of the removed items. The new items follow the
      // template and are bound by it; continue after them.
      var made = child.tagName === 'TEMPLATE' ? child._frNodes : null;
      child = made && made.length ? made[made.length - 1].nextSibling : child.nextSibling;
    }
  }

  // ---- Data ----------------------------------------------------------------
  function clockView() {
    var c = state.clock;
    var fresh = c && c.seconds !== null && c.seconds !== undefined && (demo || Date.now() - state.clockAt < CLOCK_STALE_MS);
    if (!fresh) return { has: false, seconds: null, seconds_text: '', text: '', running: false, total: null, progress: 0, progress_pct: '0%', low: false, ended: false };
    var s = c.seconds;
    var total = c.total || state.total || Math.max(45, s);
    var pct = Math.max(0, Math.min(100, Math.round((s / total) * 1000) / 10));
    return {
      has: true,
      seconds: s,
      seconds_text: String(s),
      text: Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'),
      running: c.running !== false,
      total: total,
      progress: pct,
      progress_pct: pct + '%',
      low: s <= 10,
      ended: s === 0
    };
  }

  function pageSize() {
    var n = Number(params.get('rows') || body.getAttribute('data-fr-rows') || 0);
    return Number.isInteger(n) && n > 0 ? n : 0;
  }

  function view() {
    var d = state.data ? Object.assign({}, state.data) : { visible: false };
    d.clock = clockView();
    var size = pageSize();
    if (size && Array.isArray(d.rows)) {
      var total = d.rows.length;
      var count = Math.max(1, Math.ceil(total / size));
      var fixed = Number(params.get('page'));
      var page = Number.isInteger(fixed) && fixed > 0 ? Math.min(fixed, count) - 1 : state.page % count;
      var from = page * size;
      d.rows = d.rows.slice(from, from + size);
      d.page = {
        number: page + 1, count: count, from: total ? from + 1 : 0, to: Math.min(total, from + size), total: total,
        text: total ? (from + 1) + '–' + Math.min(total, from + size) + ' / ' + total : '',
        multi: count > 1
      };
    }
    return d;
  }

  function render() {
    var d = view();
    walkChildren(body, { data: d, root: d, index: 0 }, false);
    body.classList.toggle('fr-visible', Boolean(d.visible));
    body.classList.toggle('fr-hidden', !d.visible);
    document.dispatchEvent(new CustomEvent('fr:render', { detail: d }));
  }

  function apiUrl() {
    var q = new URLSearchParams();
    ['phase', 'group'].forEach(function (k) { if (params.get(k)) q.set(k, params.get(k)); });
    var hold = params.get('hold') || body.getAttribute('data-fr-hold');
    if (hold) q.set('hold', hold);
    var s = q.toString();
    return demo
      ? '/overlay-kit/demo/' + encodeURIComponent(type) + '.json'
      : '/api/overlay/' + encodeURIComponent(type) + (s ? '?' + s : '');
  }

  var refreshTimer = null;
  var scoredShownAt = 0;
  var scoredKey = null;

  function holdSeconds() {
    var n = Number(params.get('hold') || body.getAttribute('data-fr-hold') || 0);
    return n > 0 ? Math.min(n, 30) : 0;
  }

  // With a hold, an accepted score stays on screen at least that long from the moment it
  // appeared, before data without it (e.g. the next athlete) replaces it. The server holds
  // it too (?hold=), so it is shown even when the next athlete came before the overlay asked.
  function holdBack(data) {
    var hold = holdSeconds();
    var cur = state.data && state.data.run;
    var next = data && data.run;
    var nextKey = next && next.scored ? (data.athlete && data.athlete.bib) + '/' + next.number : null;
    if (nextKey && nextKey !== scoredKey) { scoredKey = nextKey; scoredShownAt = Date.now(); }
    if (!hold || !cur || !cur.scored || nextKey === scoredKey) return false;
    var left = scoredShownAt + hold * 1000 - Date.now();
    if (left <= 0) { scoredKey = null; return false; }
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(load, left + 20);
    return true;
  }
  var loading = false;
  var again = false;
  function load() {
    if (loading) { again = true; return; }
    loading = true;
    fetch(apiUrl(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(r.status)); })
      .then(function (data) {
        if (holdBack(data)) return;
        state.data = data;
        render();
        // The server asks to be asked again, e.g. when a held score may be released.
        clearTimeout(refreshTimer);
        if (data && data.refresh_ms > 0) refreshTimer = setTimeout(load, Math.min(data.refresh_ms, 60000));
      })
      .catch(function () { /* keep showing the last data */ })
      .then(function () {
        loading = false;
        if (again) { again = false; load(); }
      });
  }

  var timer = null;
  function reload() {
    clearTimeout(timer);
    timer = setTimeout(load, 150);
  }

  function onClock(c) {
    if (!c) return;
    var prev = state.clock && state.clock.seconds;
    // A new countdown starts when the time goes up: its first value is the run time.
    if (typeof c.seconds === 'number' && (prev === null || prev === undefined || c.seconds > prev)) {
      state.total = Math.max(c.seconds, 1);
    }
    state.clock = c;
    state.clockAt = Date.now();
    render();
  }

  function startDemoClock() {
    var s = 45;
    onClock({ seconds: s, total: 45, running: true });
    setInterval(function () {
      s = s <= 0 ? 45 : s - 1;
      onClock({ seconds: s, total: 45, running: true });
    }, 1000);
  }

  function fitStage() {
    var w = Number(body.getAttribute('data-fr-width')) || 1920;
    var h = Number(body.getAttribute('data-fr-height')) || 1080;
    var root = document.documentElement.style;
    root.setProperty('--fr-w', w + 'px');
    root.setProperty('--fr-h', h + 'px');
    root.setProperty('--fr-scale', String(Math.min(window.innerWidth / w, window.innerHeight / h) || 1));
  }

  function start() {
    fitStage();
    window.addEventListener('resize', fitStage);
    if (!type) { console.error('FreestyleResults overlay: data-fr-overlay is missing on <body>'); return; }
    render();
    load();

    var cycle = Number(params.get('cycle') || body.getAttribute('data-fr-cycle') || 0);
    if (cycle > 0 && !params.get('page')) {
      setInterval(function () { state.page += 1; render(); }, cycle * 1000);
    }
    // The clock goes stale when the timing system stops sending.
    setInterval(function () { if (state.clock && !demo) render(); }, 1000);

    if (demo) { startDemoClock(); return; }
    setInterval(load, 30000);   // safety net if a message is missed

    if (typeof io !== 'function') { console.error('FreestyleResults overlay: /socket.io/socket.io.js is not loaded'); return; }
    // eslint-disable-next-line no-undef
    var socket = io();
    ['judging:current', 'judging:changed', 'results:changed', 'events:changed', 'athletes:changed', 'competition:active']
      .forEach(function (ev) { socket.on(ev, reload); });
    socket.on('connect', reload);
    socket.on('overlay:clock', onClock);
  }

  window.FreestyleOverlay = { render: render, reload: load, get data() { return view(); } };
  start();
})();
