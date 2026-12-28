# Streaming overlay packages

Every directory here is one overlay package. FreestyleResults reads the packages when it
starts (and again from **Streaming › Reload packages**) from two places:

- `overlays/` next to the application (packages shipped with the app, e.g. `orange`)
- `<user data>/overlays/` (e.g. `%APPDATA%\FreestyleResults\overlays` on Windows) –
  copy your own packages here; a package with the same directory name replaces the shipped one

There is no default or active package. Every valid package is listed on the **Streaming**
page with the address of each overlay, and any overlay of any package can be added to the
streaming software (OBS, vMix…) as a browser source:

    http://<computer address>:<port>/overlays/<package>/<file>.html
    e.g. http://192.168.1.23:3030/overlays/orange/athlete.html

## Package contents

| File | |
|---|---|
| `package.json` | Description of the package (required) |
| `theme.css` | The package's look (required) |
| `preview.png` | Thumbnail shown in the catalogue, 16:9 (e.g. 960 × 540) |
| `*.html` | One page per overlay listed in `package.json` |
| anything else | Fonts, images… referenced by relative paths |

The directory name is the package id: lower-case letters, digits, `-` and `_`.

### package.json

```json
{
  "format": "freestyleresults.overlay",
  "formatVersion": 1,
  "name": "Orange",
  "version": "1.0.0",
  "description": "Dark navy panels with white text and an orange accent.",
  "author": "FreestyleResults",
  "resolution": "1920x1080",
  "overlays": [
    { "type": "startlist",    "file": "startlist.html",    "title": "Start list",       "description": "…" },
    { "type": "athlete",      "file": "athlete.html",      "title": "Athlete on water", "description": "…" },
    { "type": "groupresults", "file": "groupresults.html", "title": "Group results",    "description": "…" },
    { "type": "leaderboard",  "file": "leaderboard.html",  "title": "Event results",    "description": "…" }
  ]
}
```

Required: `name`, `version`, `description` and at least one overlay with `file` (an `.html`
file in the package directory). `format`, `formatVersion`, `author` and `resolution` are
optional. A package with problems is shown on the Streaming page with the reasons and its
files are not served.

## Writing an overlay page

A package needs no JavaScript: the common script `/overlay-kit/overlay.js` (shared by all
packages) gets the data, keeps it live and writes it into the page.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="/overlay-kit/overlay.css">
  <link rel="stylesheet" href="theme.css">
  <script src="/socket.io/socket.io.js"></script>
  <script src="/overlay-kit/overlay.js" defer></script>
</head>
<body data-fr-overlay="athlete">
  <div class="fr-stage">
    <div class="name" data-fr-text="athlete.name"></div>
    <div class="club" data-fr-text="athlete.club" data-fr-if="athlete.has_club"></div>
    <div data-fr-if="run.on_water">Time left <span data-fr-text="clock.text"></span></div>
  </div>
</body>
</html>
```

`data-fr-overlay` on `<body>` picks the data feed: `startlist`, `athlete`, `groupresults`
or `leaderboard`. Put the content in `<div class="fr-stage">`: it is drawn at 1920 × 1080
(or `data-fr-width` / `data-fr-height` on the body) and scaled to the browser source size.

### Bindings

A path is a dotted name in the data, e.g. `athlete.name`; `!path` means "not".

| Attribute | |
|---|---|
| `data-fr-text="path"` | Text of the element |
| `data-fr-if="path"` | Shown only when the value is true or not empty |
| `data-fr-class="cls:path cls2:!path"` | Adds a class when the value is true |
| `data-fr-attr="title:path"` | Sets attributes |
| `data-fr-var="--name:path"` | Sets a CSS custom property, e.g. the width of the time bar |
| `<template data-fr-each="path">` | Repeats the template for each item of a list. Inside it paths are read from the item, plus `$index`, `$number` (1, 2, …), `$odd`, `$even` and `$root.<path>` |

The body gets the class `fr-visible` when there is something to show and `fr-hidden` when
not (no competition selected, no athlete on the water…), so `theme.css` can animate the
overlay in and out.

### Address options

| | |
|---|---|
| `?demo=1` | Sample data and a running clock, for designing a package without a competition |
| `?phase=<id>&group=<n>` | A given phase and group instead of the current one |
| `?rows=10` | Shows the list (`rows`) 10 at a time (default: `data-fr-rows` on the body) |
| `?cycle=8` | Changes the page every 8 seconds (default: `data-fr-cycle` on the body) |
| `?hold=3` | `athlete`: an accepted score stays on screen at least 3 s before the next athlete is shown (default: `data-fr-hold` on the body) |
| `?page=2` | Shows that page only |

## Data

"Current" follows the head judge: the group of the athlete put on the water last. After a
phase is finished the overlays keep showing it, except `athlete`, which only shows an athlete
who is on the water now. The data is `GET /api/overlay/<type>`; the overlays reload it on the
Socket.io messages `judging:current`, `judging:changed`, `results:changed`, `events:changed`,
`athletes:changed` and `competition:active`. Sample answers: `public/overlay-kit/demo/*.json`.

All feeds:

```
visible       true when there is something to show
competition   { name, short_name, display_name }
event         { code, name }
phase         { id, name, status, ranking ("best" | "sum2"), ranking_best, ranking_sum2,
                advance_count, has_advance, complete }
group         { number, of, run_number, has_runs, run_in_progress }
clock         { has, seconds, seconds_text, text "0:34", running, total, progress,
                progress_pct "76%", low (≤ 10 s), ended (0 s) }
page          { number, count, from, to, total, text "1–10 / 18", multi }   (paged lists only)
```

An athlete (in every list) has `bib, first_name, last_name, name, club, club_short, has_club`.
Scores are numbers (`score`, `total`) and text in the competition's language (`score_text`,
`total_text`).

In `athlete`, `run.live_score` is the score during the run: the mean of the judges' current
totals, updated whenever a judge's sheet changes (a judge who hasn't started counts as 0, as
in the accepted score). When the head judge accepts the run, `run.scored` turns true and
`run.score` is the final score.

With a hold (`?hold=` or `data-fr-hold`), the accepted score stays on screen at least that
long from the moment it appears, even if the head judge has already put the next athlete on
the water. During that time the feed answers with the accepted run (`run.held` true) and
`refresh_ms`, when the overlay asks again.

| Feed | Extra data |
|---|---|
| `startlist` | `athletes[]`: athlete + `order`, `on_water` |
| `athlete` | `athlete` (+ `position`, `of`), `run { number, status, on_water, scored, score, score_text, live_score, live_score_text, judges, judges_started, judges_done, held }`, `best { has, score, score_text, is_new }`, `standing { has, rank, rank_text, score, score_text }` |
| `groupresults` | `rows[]`: athlete + `ranked, rank, rank_text, score, score_text, runs_done, on_water, q` |
| `leaderboard` | `run_columns[] { number }`, `run_count`, `rows[]`: athlete + `ranked, rank, rank_text, total, total_text, on_water, q, cut, runs[] { number, scored, counted, on_water, score, score_text }`, `athlete_count`, `q_count` |

## Run clock (timing system)

The time comes from an external timing system. It connects to the FreestyleResults server
as a Socket.io client (default namespace, same address and port as the web UI) and sends
the event **`clock:time`** once per second with the time left in whole seconds:

```js
socket.emit('clock:time', { seconds: 34 });                                        // minimal
socket.emit('clock:time', { seconds: 34, total: 45, running: true, source: 'timing-1' });
socket.emit('clock:time', '34');              // shorthand, same as { seconds: 34 }
socket.emit('clock:time', { seconds: null }); // clears the time from the overlays
```

| Field | |
|---|---|
| `seconds` | Required. Integer 0–3599, time left. Only whole seconds are used (33.6 → 34) |
| `total` | Optional. Run time in seconds (e.g. 45), the length of the time bar. Without it the overlay uses the highest value since the countdown restarted |
| `running` | Optional, default `true`. `false` = the clock is stopped |
| `source` | Optional. Name of the sender, shown on the Streaming page |

With an acknowledgement callback the sender gets `{ ok: true }` or `{ ok: false, error }`.
The server passes the time on to the overlays as `overlay:clock`
`{ seconds, total, running, source, received_at }`. When nothing arrives for 5 seconds,
`clock.has` turns false and the Orange athlete overlay shows “––” instead of the time.
