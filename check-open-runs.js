// Shows every run whose score isn't accepted, with each judge's sheet. Read-only.
//
//   ELECTRON_RUN_AS_NODE=1 npx electron check-open-runs.js "<App data folder>"
//
// The App data folder is shown on the launcher window. The script reads fr.db
// (and settings.json for the active competition) from it; a path to a .db file works too.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const arg = process.argv[2];
if (!arg) { console.log('Usage: ELECTRON_RUN_AS_NODE=1 npx electron check-open-runs.js "<App data folder>"'); process.exit(1); }
let dbFile = arg;
if (fs.existsSync(arg) && fs.statSync(arg).isDirectory()) {
  const dbs = [];
  const walk = (d, depth) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (n.endsWith('.db') && fs.statSync(p).isFile()) dbs.push(p);
      else if (depth < 2 && fs.statSync(p).isDirectory()) walk(p, depth + 1);
    }
  };
  walk(arg, 0);
  if (!dbs.length) { console.log(`No .db file found in ${arg}`); process.exit(1); }
  dbFile = dbs.find((p) => path.basename(p) === 'fr.db') || dbs[0];
}
console.log(`Database: ${dbFile}`);

let active = null;
for (const p of [path.join(path.dirname(dbFile), 'settings.json'), path.join(path.dirname(dbFile), '..', 'settings.json')]) {
  try { const s = JSON.parse(fs.readFileSync(p, 'utf8')); active = s.activeCompetitionId || null; break; } catch { /* not here */ }
}

const db = new Database(dbFile, { readonly: true, fileMustExist: true });
const step = db.prepare("SELECT value FROM sync_setting WHERE key = 'data.missingJudgeSheets'").get();
console.log(`Start-up repair (data.missingJudgeSheets): ${step ? `ran ${step.value}` : 'NOT RUN – restart the app with the new files'}`);
console.log(`Active competition: ${active || '(unknown)'}\n`);

const runs = db.prepare(`
  SELECT r.id, r.run_number, r.status, r.created_at, r.deleted_at AS run_deleted,
         pe.deleted_at AS pe_deleted, pe.status AS pe_status,
         p.name AS phase, p.status AS phase_status, p.judge_count, p.deleted_at AS phase_deleted,
         e.code AS event, e.deleted_at AS event_deleted, c.id AS competition_id, c.name AS competition,
         en.bib, a.last_name
    FROM run r
    JOIN phase_entry pe ON pe.id = r.phase_entry_id
    JOIN phase p ON p.id = pe.phase_id
    JOIN event e ON e.id = p.event_id
    JOIN competition c ON c.id = e.competition_id
    JOIN entry en ON en.id = pe.entry_id
    JOIN athlete a ON a.id = en.athlete_id
   WHERE r.status <> 'confirmed' AND r.deleted_at IS NULL
   ORDER BY c.name, e.code, p.sequence, r.created_at`).all();

if (!runs.length) console.log('No unaccepted runs.');
const sheetStmt = db.prepare(`
  SELECT js.judge_slot, js.status, js.total_points, js.deleted_at,
         (SELECT COUNT(*) FROM scored_move sm WHERE sm.judge_score_id = js.id AND sm.deleted_at IS NULL) AS moves
    FROM judge_score js WHERE js.run_id = ? ORDER BY js.judge_slot, js.deleted_at IS NOT NULL`);
for (const r of runs) {
  const notes = [];
  if (active && r.competition_id !== active) notes.push('NOT in the active competition');
  if (r.pe_deleted) notes.push('athlete removed from the phase');
  if (r.phase_deleted) notes.push('phase deleted');
  if (r.event_deleted) notes.push('event deleted');
  console.log(`${r.competition} · ${r.event} · ${r.phase} (${r.phase_status}, ${r.judge_count} judges) · bib ${r.bib} ${r.last_name} · run ${r.run_number}`);
  console.log(`  run ${r.id} · status ${r.status} · made ${r.created_at}${notes.length ? ` · ${notes.join(', ')}` : ''}`);
  const sheets = sheetStmt.all(r.id);
  for (let slot = 1; slot <= Math.max(r.judge_count, ...sheets.map((s) => s.judge_slot)); slot++) {
    const s = sheets.filter((x) => x.judge_slot === slot);
    const liveSheet = s.find((x) => !x.deleted_at);
    const text = liveSheet
      ? `${liveSheet.status}, ${liveSheet.moves} moves, ${liveSheet.total_points} points`
      : s.length ? 'only a DELETED sheet' : 'NO sheet';
    console.log(`  J${slot}: ${text}${slot > r.judge_count ? ' (slot not used in this phase)' : ''}`);
  }
  console.log('');
}
