# FreestyleResults
<<<<<<< HEAD
Results software for the canoe freestyle competitions.

Coming soon: Totally new version of the FreestyleResults software for Windows 11 and Linux, with option to publish resuls on https://freestyleresults.com. Be in contant if you are intrested to test the software before the first release.  

## Main features'
- **Results** – live rankings with ICF/Paddle Worldwide tie-breaks, qualification (Q) and advancing athletes to the next phase.
- **Competitions and events** – competitions, events and phases built from ICF or custom progression systems.
- **Athletes** – athlete entries, bibs and seeding, with CSV import, with option to integration with registration system.
- **Rule sets** – moves, bonuses and progression systems, imported and exported as JSON files.
- **Judging** – tablets for up to three judges and the head judge, with scores following each run live.
- **Streaming** – overlays for live video, including the run clock from a timing system.
- **Printed results** – PDF results with the competition's header and footer banners.
- **Website** – results published to the FreestyleResults website as they happen.
=======

Scoring application for freestyle kayaking (Electron, Windows / Linux).

## Run

```
npm install      # also rebuilds better-sqlite3 for Electron
npm start
```

Build installers: `npm run dist:win` (NSIS) or `npm run dist:linux` (AppImage).

## What happens at start

1. `fr.db` is opened from the user data folder
   (Windows: `%APPDATA%\FreestyleResults\fr.db`, Linux: `~/.config/FreestyleResults/fr.db`).
   If it does not exist it is created from `db/schema.sql` in one transaction.
2. The web server (Express + Socket.io) starts on the saved port (default 3030),
   listening on all interfaces so tablets on the LAN can connect.
3. The launcher window (500 × 600) shows name, version, default language,
   port and the LAN address of the web UI.

Changing the port (type it, press Enter or leave the field) restarts the server
and saves the port to `settings.json` next to the database. If the port is busy
the server stays on the previous port and an error is shown.

## Layout

```
main.js              Electron main process
preload.js           launcher ↔ main IPC bridge
src/db.js            SQLite open / create
src/server.js        Express + Socket.io, LAN address
src/settings.js      local settings (port, active competition)
src/repo.js          data layer: UUID v7, row_version, sync_outbox
src/migrations.js    schema upgrades (PRAGMA user_version)
src/library.js       rule set / progression JSON import and export
src/api/             REST API (competitions, events, rule sets, athletes, app state, lookups)
src/import/          athlete import: csv.js (file → rows), athletes.js (check and import, shared by all methods)
rulesets/            rule set and progression files shipped with the app
launcher/            launcher window (html, css, js)
public/              web UI root (index.html, single-page app)
public/js/           app.js (router), i18n.js, api.js, views/
public/i18n/         translations (en.json); add fi.json etc. for new languages
public/css/          main.css, tablet.css, overlay.css
db/schema.sql        database schema
assets/              favicon.svg / .ico, icon.png
```

## Competitions

- List with search and status filter; "Open" makes a competition the active one
  (stored in `settings.json`, shown in the header, broadcast to all browsers).
- Add competition: start and end date default to today, time zone to the computer's.
- Edit the active competition; saving uses `row_version`, so two admins can't
  silently overwrite each other (the second gets a "changed by someone else" message).
- Delete asks for the competition name, then soft-deletes it with all its events,
  phases, entries, runs, scores and team rankings, writing a `delete` to `sync_outbox`
  for each row so the public website follows.

## Events

- List of the active competition's events; up/down buttons set the order used in
  results, on the website and in the head judge's event list.
- Add event: code, name, rule set (competition default) and progression system.
  All phases of the progression are created at once and stay editable.
- Edit event: judges, ranking ("Best score" / "Best 2 scores added"), advance count
  and scheduled start per phase; pending phases can be set to Skipped and back.
  Official phases are read-only. Rule set and progression lock once a run exists;
  before that, changing the progression recreates the phases.
- Delete asks for the event code; the event and everything under it is soft-deleted
  and its code is freed for reuse.

## Athletes

- List of the active competition's athletes (entries) with search and event / status
  filters. With one event selected, up/down buttons change the seeding (until the
  event's first start list exists).
- Add / edit: name, country, club (created if new), ICF ID, national federation ID –
  shared by all competitions – and the athlete's events here with bib, seed, group
  and status (entered, withdrawn, DSQ). "Remove from competition" removes the
  athlete's entries; the athlete stays for other competitions.

## Import athletes

The Import athletes page lists the import methods: CSV file now; integrations to
external systems add their own card and first step and reuse the same check and
import steps (`src/import/athletes.js`).

CSV columns, in this order (`;`, `,` or tab; UTF-8 or Windows; header row optional):

    class code;first name;last name;bib;group;country;club;icf id;national federation id

- Class code = event code; group = heat in the first phase; the last four are optional.
- Seed = order of the rows within the class code.
- Existing athletes are found by ICF ID, then national federation ID, then name +
  country, and updated. Bibs must be unique in the competition.
- The Check step shows every row (new / found / warning / error), a summary per event
  with the progression check, and nothing is saved until Import. Rows with errors can
  be skipped. Athletes already in an event but not in the file are kept, or removed
  ("the file is the full start list"). Events with scored runs are not changed.

## Rule sets

- Rule sets and progression systems come from JSON files: the ones in `rulesets/`
  are shipped with the app, and any file placed in the `rulesets` folder next to
  `fr.db` is imported on start. The Rule sets page has Import and Export buttons.
  Format and import rules: `rulesets/README.md`.
- Shipped: ICF 2026 Surface (38 moves, 6 bonuses, from the 2026 Rules Appendices),
  nine ICF 2026 progression systems (one per range of athletes: 1–9, 10–19, 20–34 …
  110+) and Final only. They are locked;
  copy one to make your own version.
- Progression systems have no formulas: each has a group, a description, a range of
  athletes and fixed advance counts per phase, plus “Zero score advances”. On the
  event page the menu is grouped, systems that fit the number of entries are marked
  ✓, and a mismatch shows a warning with a suggested system; nothing changes until
  the admin chooses it.
- Editor tabs: Moves and points (bonus points per move), Bonuses (exclusive groups,
  requires), Tablet groups (tabs and button order on the judge tablet).
- Once a rule set has scored runs, points, sides, max per run and bonus rules are
  frozen and nothing can be removed; names, labels, groups and new moves are still
  allowed. Scores are stored with every scored move, so results never need the rules.

## Database upgrades

`db/schema.sql` always describes the latest structure. An existing `fr.db` is
upgraded on start by `src/migrations.js`:
version 1 makes `event.boat_class_id` optional, version 2 adds
`progression_system.version`, version 3 adds the progression group, description,
athlete range and the phases' “zero score advances”, version 4 adds the entry's
group (`entry.start_group`) and the athlete import history. An earlier empty "ICF 2026 Surface" placeholder is
filled from the shipped file in place, so events that use it keep working.
>>>>>>> code-from-localhost
