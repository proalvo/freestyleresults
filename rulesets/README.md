# Rule set and progression files

Every `*.json` file in this folder, and in the `rulesets` folder next to `fr.db`
(user data folder), is imported when FreestyleResults starts. The same files can be
imported and exported on the Rule sets page.

## Import rules

The code identifies a rule set or progression system.

| Situation | Result |
|---|---|
| Not in the database | imported |
| Same or older `version` | skipped |
| At start-up, existing one is not locked (may have been edited) | skipped |
| Rule set already used for scored runs | skipped – publish a new rule set with its own code |
| Otherwise | updated in place |

Ids inside the files are kept, so all installations that import the same file
share the same UUIDs on the public website.

## Formats

```json
{
  "format": "freestyleresults.progression", "formatVersion": 2,
  "id": "uuid", "code": "ICF-2026-20-34", "name": "ICF 2026 · 20–34 athletes", "version": "2026.1",
  "group": "ICF 2026", "description": "…", "athletes": { "min": 20, "max": 34 },
  "official": true, "locked": true, "tieAtCut": "tie_break | advance_all",
  "phases": [
    { "id": "uuid", "type": "prelim|quarter|semi|final|custom", "name": "Heats",
      "ranking": "best | sum2", "advance": 10, "zeroScoreAdvance": false,
      "startOrder": "seed|reverse_rank|random" }
  ]
}
```

A progression system has no formulas. Each one is made for a range of athletes
(`athletes.min`/`max`, `null` = no limit); the admin picks the right one per event,
and the event page warns when its entries are outside the range. `group` groups the
menu (no group = "Other"). `zeroScoreAdvance: false` = athletes with 0 points can't
progress from that phase (default `true`). Files with `formatVersion: 1` are still
imported (no range, no group).

```json
{
  "format": "freestyleresults.ruleset", "formatVersion": 1,
  "id": "uuid", "code": "ICF-2026-SURFACE", "name": "…", "version": "2026.1",
  "discipline": "surface | squirt", "official": true, "locked": true,
  "progression": "ICF-2026",
  "bonuses": [ { "id": "uuid", "code": "CLEAN", "name": "Clean", "label": "CLEAN",
                 "exclusiveGroup": "optional", "requires": "OTHER_BONUS_CODE (optional)",
                 "names": { "ja": "optional local spelling" } } ],
  "moves":   [ { "id": "uuid", "code": "LOOP", "name": "Loop", "label": "LOOP", "base": 60,
                 "sided": false, "maxPerRun": 1, "active": true,
                 "bonuses": { "CLEAN": 30, "AIR": 30 }, "names": { "ja": "ループ" } } ],
  "groups":  [ { "id": "uuid", "code": "LOOPS", "name": "Loops", "moves": ["LOOP", "BACK_LOOP"] } ]
}
```

`ranking`: `best` = Best score, `sum2` = Best 2 scores added. A missing bonus in a
move's `bonuses` means the bonus can't be given for that move. `names` are optional
local spellings; they are imported for languages that exist in the database.

## icf-2026-surface.json

Built from the ICF Canoe Freestyle 2026 Rules Appendices:

- Moves and values: Appendix 1 B and Appendix 2 (entry moves).
- Bonus points by move value (≤ 30, 31–90, > 90): Appendix 3 A.
- Super Clean requires Clean (its points are added on top of Clean).
- Style is not given to moves of 30 points or less (Appendix 3 A).
- Bonus eligibility: Appendix 3 B. Where a row has fewer marks, the missing bonus
  follows from the rules (aerial moves can't get Air, A.iv) – except these rows,
  whose columns could not be read from the PDF and were inferred.
  **Check them before the first competition** (points can't be changed after
  scored runs):

  | Move | Marks in the table | Bonuses set in the file |
  |---|---|---|
  | Shuvit | 3 | Air, Huge, Link |
  | Felix | 2 | Clean, Link (not Air, per the note) |
  | Woo Tricky | 5 | all except Super Clean |
  | Tricky Woo | 5 | all except Super Clean |
  | Phonics Monkey | 5 | all except Super Clean |
  | Space Godzilla | 5 | all except Air (aerial loop) |
  | Pirouette / Orbit | 6 | all except Style (25 points) |

- Tablet groups (Flat & surf, Ends & wheels, Blunts, Loops, Aerials, Trophy & entry)
  are a suggestion; they are not part of the ICF rules.

## progression-icf-2026-*.json

Appendices 7 and 8, one file per range of athletes. The heats advance count,
(athletes + 10) / 3 rounded down to the nearest 5 (max 40), is fixed per range:

| Code | Athletes | Phases |
|---|---|---|
| ICF-2026-01-09 | 1–9 | Final |
| ICF-2026-10-19 | 10–19 | Semi-final (top 5), Final |
| ICF-2026-20-34 | 20–34 | Heats (top 10), Semi-final (top 5), Final |
| ICF-2026-35-49 | 35–49 | Heats 15, Semi-final 5, Final |
| ICF-2026-50-64 | 50–64 | Heats 20, Semi-final 5, Final |
| ICF-2026-65-79 | 65–79 | Heats 25, Semi-final 5, Final |
| ICF-2026-80-94 | 80–94 | Heats 30, Semi-final 5, Final |
| ICF-2026-95-109 | 95–109 | Heats 35, Semi-final 5, Final |
| ICF-2026-110 | 110+ | Heats 40, Semi-final 5, Final |

- Heats and semi-finals are “Best 2 scores added”; the final is “Best score”.
- Zero scores don't advance from heats or semi-finals.
- If the official rules change, publish new files (new codes or a higher version);
  no program change is needed.
- The earlier single `ICF-2026` system (heats count left to a formula) is removed on
  upgrade; if events already use it, it is kept, locked and marked “(old)”.
