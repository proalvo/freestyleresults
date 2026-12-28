// CSV file → normalized athlete rows.
//
// Columns, in this order (trailing optional columns may be missing):
//   class code; first name; last name; bib; group; country; club; ICF ID; national federation ID
//
// Every import method (CSV, integrations) produces the same row objects, so the
// check and import steps in ./athletes.js are shared.

const COLUMNS = ['classCode', 'firstName', 'lastName', 'bib', 'group', 'country', 'club', 'icfId', 'nfId'];

// Picks the separator that splits the first lines into the most consistent columns.
function detectSeparator(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best = ';';
  let bestScore = -1;
  for (const sep of [';', ',', '\t']) {
    const counts = lines.map((l) => parseLine(l, sep).length);
    if (!counts.length || counts[0] < 2) continue;
    const same = counts.filter((c) => c === counts[0]).length;
    const score = same * 100 + counts[0];
    if (score > bestScore) { best = sep; bestScore = score; }
  }
  return best;
}

// One line, with "quoted ""fields""" support (no line breaks inside fields).
function parseLine(line, sep) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
    else if (ch === sep) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

// text: the file decoded to a string (the browser decodes UTF-8 / Windows).
// Returns { separator, rows: [{ line, classCode, firstName, ... }] }
function parseAthleteCsv(text, { separator = 'auto', header = true } = {}) {
  const clean = String(text || '').replace(/^﻿/, '');
  const sep = separator === 'auto' ? detectSeparator(clean) : separator;
  const rows = [];
  clean.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    if (header && i === 0) return;
    const cells = parseLine(raw, sep);
    if (cells.every((c) => c === '')) return;
    const row = { line: i + 1, extra: cells.length > COLUMNS.length };
    COLUMNS.forEach((c, k) => { row[c] = cells[k] ?? ''; });
    rows.push(row);
  });
  return { separator: sep, rows };
}

module.exports = { parseAthleteCsv, detectSeparator, COLUMNS };
