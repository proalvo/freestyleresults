// Athlete import: check (plan) and import (apply), shared by every import method.
//
// Input rows (from ./csv.js or an integration):
//   { line, classCode, firstName, lastName, bib, group, country, club, icfId, nfId }
// An integration may add `startOrder` (shown in the check) and `sourceWarnings`
// ([{ key, params }], shown with the row's own warnings).
//
// Rules
// - The class code is the event code in the competition; events must exist.
// - Seed = order of the rows of the same class code (first row = seed 1).
// - Group = the athlete's group (heat) in the first phase.
// - Bib is unique in the competition (one athlete may keep the same bib in several events).
// - An existing athlete is found by ICF ID, then national federation ID, then
//   first name + last name + country; found athletes are updated, not duplicated.
// - Events that already have scored runs are not changed by an import.
// - mode 'keep': athletes already in an event but not in the file stay (seeded after
//   the file's athletes); mode 'replace': they are removed from the event.
const { insertRow, updateRow, softDelete, uuidv7 } = require('../repo');

const LIMITS = { firstName: 50, lastName: 50, bib: 10, club: 200, icfId: 50, nfId: 50 };
const lower = (s) => String(s || '').trim().toLocaleLowerCase();
const nameKey = (first, last, country) => `${lower(first)}|${lower(last)}|${lower(country)}`;

function eventHasRuns(db, eventId) {
  return Boolean(db.prepare(`
    SELECT 1 FROM run r
      JOIN phase_entry pe ON pe.id = r.phase_entry_id
      JOIN phase p ON p.id = pe.phase_id
     WHERE p.event_id = ? AND r.deleted_at IS NULL LIMIT 1`).get(eventId));
}

function loadContext(db, competitionId) {
  const events = db.prepare(`
    SELECT e.id, e.code, e.name, ps.name AS progression_name, ps.min_athletes, ps.max_athletes
      FROM event e LEFT JOIN progression_system ps ON ps.id = e.progression_system_id
     WHERE e.competition_id = ? AND e.deleted_at IS NULL ORDER BY e.sort_order, e.code`).all(competitionId);
  const entryStmt = db.prepare(`SELECT * FROM entry WHERE event_id = ? AND deleted_at IS NULL ORDER BY seed IS NULL, seed`);
  for (const e of events) {
    e.has_runs = eventHasRuns(db, e.id);
    e.entries = entryStmt.all(e.id);
  }
  const athletes = db.prepare('SELECT * FROM athlete WHERE deleted_at IS NULL').all();
  const clubs = db.prepare('SELECT id, name FROM club WHERE deleted_at IS NULL').all();
  return {
    events: new Map(events.map((e) => [e.code.toUpperCase(), e])),
    byIcf: new Map(athletes.filter((a) => a.international_id).map((a) => [lower(a.international_id), a])),
    byNf: new Map(athletes.filter((a) => a.national_id).map((a) => [lower(a.national_id), a])),
    byName: new Map(athletes.map((a) => [nameKey(a.first_name, a.last_name, a.country_code), a])),
    athletes: new Map(athletes.map((a) => [a.id, a])),
    clubs: new Map(clubs.map((c) => [lower(c.name), c])),
    clubById: new Map(clubs.map((c) => [c.id, c]))
  };
}

// The athlete a row refers to, or null for a new one.
function matchAthlete(ctx, r) {
  if (r.icfId && ctx.byIcf.has(lower(r.icfId))) return { athlete: ctx.byIcf.get(lower(r.icfId)), by: 'icf' };
  if (r.nfId && ctx.byNf.has(lower(r.nfId))) return { athlete: ctx.byNf.get(lower(r.nfId)), by: 'nf' };
  const a = ctx.byName.get(nameKey(r.firstName, r.lastName, r.country));
  // Same name but a different ICF ID is someone else.
  if (a && !(r.icfId && a.international_id && lower(a.international_id) !== lower(r.icfId))) return { athlete: a, by: 'name' };
  return null;
}

// ---------------------------------------------------------------------
// Check: what an import would do. Nothing is written.
// ---------------------------------------------------------------------
function planImport(db, competitionId, input, { mode = 'keep' } = {}) {
  const ctx = loadContext(db, competitionId);
  const persons = new Map();      // person key → { key, athlete, by, rows: [] }
  const seen = new Map();         // person key + class → line
  const bibs = new Map();         // bib → { personKey, line }
  const seedNext = new Map();     // event code → next seed
  const unknownCodes = new Map(); // code → rows
  const newClubs = new Map();
  const lockedCodes = new Map();  // event code with scored runs → rows

  const rows = input.map((src) => {
    const r = {
      line: src.line,
      classCode: String(src.classCode || '').trim().toUpperCase(),
      firstName: String(src.firstName || '').trim(),
      lastName: String(src.lastName || '').trim(),
      bib: String(src.bib || '').trim(),
      group: String(src.group || '').trim(),
      country: String(src.country || '').trim().toUpperCase(),
      club: String(src.club || '').trim(),
      icfId: String(src.icfId || '').trim(),
      nfId: String(src.nfId || '').trim(),
      ...(src.startOrder != null ? { startOrder: src.startOrder } : {}),
      errors: [],
      warnings: Array.isArray(src.sourceWarnings) ? src.sourceWarnings.slice() : []
    };
    const err = (key, params) => r.errors.push({ key, params });
    const warn = (key, params) => r.warnings.push({ key, params });

    for (const [f, k] of [['classCode', 'classCode'], ['firstName', 'firstName'], ['lastName', 'lastName'], ['bib', 'bib'], ['group', 'group']]) {
      if (!r[f]) err('import.err.required', { field: k });
    }
    for (const [f, max] of Object.entries(LIMITS)) if (r[f].length > max) err('import.err.tooLong', { field: f, max });
    if (r.group && !/^[1-9]\d?$/.test(r.group)) err('import.err.group');
    if (r.country && !/^[A-Z]{3}$/.test(r.country)) err('import.err.country');
    if (src.extra) warn('import.warn.extraColumns');

    const event = r.classCode ? ctx.events.get(r.classCode) : null;
    if (r.classCode && !event) {
      err('import.err.noEvent', { code: r.classCode });
      unknownCodes.set(r.classCode, (unknownCodes.get(r.classCode) || 0) + 1);
    } else if (event && event.has_runs) {
      err('import.err.eventHasRuns', { code: event.code });
      lockedCodes.set(event.code, (lockedCodes.get(event.code) || 0) + 1);
    }

    // Who is this?
    const m = r.firstName && r.lastName ? matchAthlete(ctx, r) : null;
    const key = m ? `id:${m.athlete.id}`
      : r.icfId ? `icf:${lower(r.icfId)}` : r.nfId ? `nf:${lower(r.nfId)}` : `name:${nameKey(r.firstName, r.lastName, r.country)}`;
    r.personKey = key;
    if (m) {
      r.athleteId = m.athlete.id;
      r.foundBy = m.by;
      if (m.by === 'name') warn('import.warn.foundByName');
    }

    const dupKey = `${key}#${r.classCode}`;
    if (r.classCode && seen.has(dupKey)) err('import.err.duplicate', { line: seen.get(dupKey) });

    if (r.bib) {
      const other = bibs.get(r.bib);
      if (other && other.personKey !== key) err('import.err.bibInFile', { line: other.line });
      else if (!other && !r.errors.length) bibs.set(r.bib, { personKey: key, line: r.line });
    }
    if (!r.errors.length) seen.set(dupKey, r.line);
    r.eventId = event ? event.id : null;
    r._match = m;
    return r;
  });

  // Bibs held in the database by other athletes, as they will be after the import:
  // entries the file rewrites (or, in replace mode, removes) no longer count.
  const touched = new Map();   // eventId → Set(athleteId) in the file
  for (const r of rows) if (!r.errors.length) {
    if (!touched.has(r.eventId)) touched.set(r.eventId, new Set());
    if (r.athleteId) touched.get(r.eventId).add(r.athleteId);
  }
  const holders = new Map();   // bib → entry + event code
  for (const e of ctx.events.values()) {
    const inFile = touched.get(e.id);
    for (const en of e.entries) {
      if (!en.bib) continue;
      if (inFile && (inFile.has(en.athlete_id) || mode === 'replace')) continue;
      if (!holders.has(en.bib)) holders.set(en.bib, { ...en, code: e.code });
    }
  }
  for (const r of rows) {
    if (r.errors.length || !r.bib) continue;
    const h = holders.get(r.bib);
    if (h && h.athlete_id !== r.athleteId) {
      const a = ctx.athletes.get(h.athlete_id);
      r.errors.push({ key: 'import.err.bibUsed', params: { bib: r.bib, name: a ? `${a.first_name} ${a.last_name}` : '?', code: h.code } });
    }
  }

  // Seeds, persons and clubs from the rows that will be imported.
  for (const r of rows) {
    const m = r._match;
    delete r._match;
    if (r.errors.length) { r.status = 'error'; continue; }
    const code = r.classCode;
    r.seed = (seedNext.get(code) || 0) + 1;
    seedNext.set(code, r.seed);
    const key = r.personKey;
    if (!persons.has(key)) persons.set(key, { key, athlete: m ? m.athlete : null, by: m ? m.by : null, rows: [] });
    persons.get(key).rows.push(r);
    if (r.club && !ctx.clubs.has(lower(r.club))) newClubs.set(lower(r.club), r.club);
    r.status = m ? 'found' : 'new';
    if (m) r.changes = athleteChanges(ctx, m.athlete, r);
  }

  // Per event: what the start list will look like after the import.
  const inFile = new Map();
  for (const r of rows) if (r.status !== 'error') {
    if (!inFile.has(r.eventId)) inFile.set(r.eventId, []);
    inFile.get(r.eventId).push(r);
  }
  const events = [];
  for (const e of ctx.events.values()) {
    const list = inFile.get(e.id);
    if (!list) continue;
    const fileAthletes = new Set(list.map((r) => r.athleteId).filter(Boolean));
    const others = e.entries.filter((en) => !fileAthletes.has(en.athlete_id));
    const kept = mode === 'replace' ? 0 : others.length;
    const total = list.length + kept;
    const groups = [...new Set(list.map((r) => Number(r.group)))].sort((a, b) => a - b);
    events.push({
      code: e.code, name: e.name, athletes: list.length, kept, removed: mode === 'replace' ? others.length : 0, total,
      groups, seeds: [1, list.length],
      progression: e.progression_name || null,
      progressionFits: e.min_athletes || e.max_athletes
        ? (!e.min_athletes || total >= e.min_athletes) && (!e.max_athletes || total <= e.max_athletes) : null
    });
  }
  for (const [code, count] of unknownCodes) events.push({ code, unknown: true, athletes: count });
  for (const [code, count] of lockedCodes) events.push({ code, hasRuns: true, athletes: count });

  const personsList = [...persons.values()];
  return {
    mode,
    rows,
    events,
    newClubs: [...newClubs.values()],
    counts: {
      rows: rows.length,
      newAthletes: personsList.filter((p) => !p.athlete).length,
      found: personsList.filter((p) => p.athlete).length,
      warnings: rows.filter((r) => r.warnings.length).length,
      errors: rows.filter((r) => r.errors.length).length,
      importable: rows.filter((r) => r.status !== 'error').length
    },
    _persons: personsList
  };
}

// Fields a row would change on an existing athlete. Empty optional cells change nothing.
function athleteChanges(ctx, a, r) {
  const ch = [];
  if (r.firstName !== a.first_name) ch.push('firstName');
  if (r.lastName !== a.last_name) ch.push('lastName');
  if (r.country && r.country !== a.country_code) ch.push('country');
  if (r.club) {
    const cur = a.club_id ? ctx.clubById.get(a.club_id) : null;
    if (!cur || lower(cur.name) !== lower(r.club)) ch.push('club');
  }
  if (r.icfId && r.icfId !== a.international_id) ch.push('icfId');
  if (r.nfId && r.nfId !== a.national_id) ch.push('nfId');
  return ch;
}

// ---------------------------------------------------------------------
// Import: applies a plan made in the same transaction (call inside db.transaction).
// ---------------------------------------------------------------------
function applyImport(db, competitionId, plan, { method, source }) {
  const clubIds = new Map(db.prepare('SELECT id, name FROM club WHERE deleted_at IS NULL').all().map((c) => [lower(c.name), c.id]));
  const clubFor = (name, country) => {
    if (!name) return undefined;
    if (!clubIds.has(lower(name))) clubIds.set(lower(name), insertRow(db, 'club', { name, country_code: country || null }).id);
    return clubIds.get(lower(name));
  };

  let added = 0;
  let updated = 0;
  for (const p of plan._persons) {
    // The first row carries the person's details; later rows may fill in missing ones.
    const pick = (f) => p.rows.map((r) => r[f]).find((v) => v) || '';
    const first = p.rows[0];
    const fields = {
      first_name: first.firstName, last_name: first.lastName,
      country_code: pick('country') || undefined,
      club_id: clubFor(pick('club'), pick('country')),
      international_id: pick('icfId') || undefined,
      national_id: pick('nfId') || undefined
    };
    for (const k of Object.keys(fields)) if (fields[k] === undefined) delete fields[k];
    let athleteId;
    if (p.athlete) {
      const diff = Object.fromEntries(Object.entries(fields).filter(([k, v]) => p.athlete[k] !== v));
      if (Object.keys(diff).length) updateRow(db, 'athlete', p.athlete.id, diff);
      athleteId = p.athlete.id;
      updated++;
    } else {
      athleteId = insertRow(db, 'athlete', fields).id;
      added++;
    }
    for (const r of p.rows) r.athleteId = athleteId;
  }

  // Entries, event by event, in file order.
  const byEvent = new Map();
  for (const r of plan.rows) if (r.status !== 'error') {
    if (!byEvent.has(r.eventId)) byEvent.set(r.eventId, []);
    byEvent.get(r.eventId).push(r);
  }
  let removed = 0;
  const codes = [];
  for (const [eventId, list] of byEvent) {
    codes.push(db.prepare('SELECT code FROM event WHERE id = ?').get(eventId).code);
    const inFile = new Set();
    list.forEach((r, i) => {
      inFile.add(r.athleteId);
      const fields = { bib: r.bib, seed: i + 1, start_group: Number(r.group) };
      const row = db.prepare('SELECT * FROM entry WHERE event_id = ? AND athlete_id = ?').get(eventId, r.athleteId);
      if (!row) insertRow(db, 'entry', { event_id: eventId, athlete_id: r.athleteId, status: 'entered', ...fields });
      else if (row.deleted_at) {
        db.prepare(`UPDATE entry SET deleted_at = NULL, status = 'entered' WHERE id = ?`).run(row.id);
        updateRow(db, 'entry', row.id, fields);
      } else {
        const diff = Object.fromEntries(Object.entries(fields).filter(([k, v]) => row[k] !== v));
        if (Object.keys(diff).length) updateRow(db, 'entry', row.id, diff);
      }
    });
    const others = db.prepare(`SELECT * FROM entry WHERE event_id = ? AND deleted_at IS NULL ORDER BY seed IS NULL, seed`)
      .all(eventId).filter((en) => !inFile.has(en.athlete_id));
    if (plan.mode === 'replace') {
      for (const en of others) { softDelete(db, 'entry', 'id = ?', [en.id]); removed++; }
    } else {
      others.forEach((en, k) => {
        const seed = list.length + k + 1;
        if (en.seed !== seed) updateRow(db, 'entry', en.id, { seed });
      });
    }
  }

  const summary = { added, updated, removed, skipped: plan.counts.errors, events: codes };
  db.prepare(`INSERT INTO athlete_import (id, competition_id, method, source, event_codes, added, updated, removed, skipped)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(uuidv7(), competitionId, method, source || null, codes.join(', '), added, updated, removed, plan.counts.errors);
  return summary;
}

// Public part of a plan (drops internals).
function planForClient(plan) {
  const { _persons, ...rest } = plan;
  return {
    ...rest,
    rows: plan.rows.map(({ personKey, eventId, ...r }) => r)
  };
}

module.exports = { planImport, applyImport, planForClient, eventHasRuns };

