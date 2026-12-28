/* Venue Display – makes a long name fit its line on the big screen (no "…").
   <div data-fit="170:96">: largest and smallest font size in px; the text is made smaller
   until it fits. With data-fit-short="athlete", a name that doesn't fit even at the smallest
   size is shown as the first names' initials and the last name ("M. Hämäläinen-Kärkkäinen"),
   made smaller again if needed. data-fit-short="self" reads the names from the element's own
   data-first and data-last attributes (rows of a list, set with data-fr-attr).
   Runs after every update of the common overlay script (fr:render) and when the fonts have loaded. */
(function () {
  'use strict';
  var last = null;   // the data of the latest update

  function initials(first) {
    return String(first || '').split(/[\s]+/).filter(Boolean).map(function (part) {
      return part.split('-').map(function (p) { return p.charAt(0) + '.'; }).join('-');
    }).join(' ');
  }

  function shrink(el, max, min) {
    var size = max;
    el.style.fontSize = size + 'px';
    while (size > min && el.scrollWidth > el.clientWidth + 1) {
      size -= 2;
      el.style.fontSize = size + 'px';
    }
    return el.scrollWidth <= el.clientWidth + 1;
  }

  function fit() {
    document.querySelectorAll('[data-fit]').forEach(function (el) {
      if (!el.getClientRects().length) return;   // hidden
      var p = el.getAttribute('data-fit').split(':').map(Number);
      var max = p[0] || 100;
      var min = p[1] || Math.round(max / 2);
      var key = el.textContent + '|' + el.clientWidth;
      if (el._fitKey === key) return;
      if (shrink(el, max, min)) { el._fitKey = key; return; }
      var who = el.getAttribute('data-fit-short');
      var a = who === 'self' ? { first_name: el.getAttribute('data-first'), last_name: el.getAttribute('data-last') }
        : who && last && last[who];
      if (a && a.last_name) {
        var short = (initials(a.first_name) + ' ' + a.last_name).trim();
        if (short !== el.textContent) {
          el.textContent = short;           // the next update writes the full name back first
          shrink(el, max, Math.round(min * 0.75));
        }
      }
      el._fitKey = el.textContent + '|' + el.clientWidth;
      el._fullKey = key;
    });
  }

  document.addEventListener('fr:render', function (e) {
    last = e.detail;
    // The overlay script has just written the full text back: a name shortened before needs no new measuring.
    document.querySelectorAll('[data-fit-short]').forEach(function (el) {
      if (el._fullKey === el.textContent + '|' + el.clientWidth) el._fitKey = null;
    });
    fit();
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      document.querySelectorAll('[data-fit]').forEach(function (el) { el._fitKey = null; el._fullKey = null; });
      fit();
    });
  }
})();
