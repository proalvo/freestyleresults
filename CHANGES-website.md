# Public website and synchronisation – changes

## Local app (Electron)
- **Competitions › Edit › Settings: Competition type** – National (club), International
  (country code), Mixed (country code for athletes from other countries than the
  competition's country, club for the others). New column `competition.competition_type`
  (migration 7, default `national`). Printed results follow the type (`src/team-label.js`).
- **Website** menu item (replaces the unbuilt "Synchronisation"): connect to a website with a
  one-time link and a 6-character code, sending on/off, Send all data again, Disconnect,
  and people with access to this server's competitions (invite owner/admin, remove).
- `src/sync.js` – pairing and sending: the outbox is sent in batches of 500 every 2 s,
  newest version of each row only; backs off while the website can't be reached. The
  token is stored encrypted with Electron safeStorage when available.
- `src/api/website.js` – REST API for the Website page.

## Website (new, `web/`)
PHP 8.1+ / MariaDB. All tables start with the prefix (default `fr_`). Installs in the web
root or a sub-directory, no URL rewriting needed. See `web/README.md`.

- Public: front page (hero, live strip, competitions by date with filters, athlete
  search, team results from chosen events), competition page (banner, description,
  Live button, events, social links, login), live results (polls every 3 s; a row with a
  new score is light yellow for 3 s), event page (status, results by rank per phase or
  overall, start lists by group), athlete results, team results.
- Admin (one-time email links, no passwords): competition page content, people with
  access, overview with servers; site owner: front page & hero image, publishers &
  servers (requests, open publishing, hide competitions), email settings.
- Isolation: every synced row is stored under its server (`(server_id, id)`).

## Tests
- `tests/run-website-e2e.sh` – installs a test website (MariaDB + `php -S`, in a
  sub-directory), runs two local servers and 73 end-to-end checks.
