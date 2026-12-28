// Database migrations, tracked with PRAGMA user_version.
//
// db/schema.sql always describes the latest structure, so a new database is
// created from it and stamped with SCHEMA_VERSION. Older databases are brought
// up to date by the steps below. Data steps (seeding) run for both.

const { softDelete, updateRow } = require('./repo');

const SCHEMA_VERSION = 11;   // structure level that schema.sql already includes

const STRUCTURE = [
  {
    version: 1,
    // event.boat_class_id becomes optional (SQLite needs a table rebuild).
    up(db) {
      db.exec(`
        CREATE TABLE event_new (
            id                    CHAR(36)     NOT NULL PRIMARY KEY,
            competition_id        CHAR(36)     NOT NULL REFERENCES competition (id),
            boat_class_id         CHAR(36)     REFERENCES boat_class (id),
            rule_set_id           CHAR(36)     NOT NULL REFERENCES rule_set (id),
            progression_system_id CHAR(36)     REFERENCES progression_system (id),
            code                  VARCHAR(20)  NOT NULL,
            name                  VARCHAR(200) NOT NULL,
            sort_order            INTEGER      NOT NULL DEFAULT 0,
            status                VARCHAR(20)  NOT NULL DEFAULT 'draft',
            created_at            TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at            TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            deleted_at            TEXT,
            row_version           INTEGER      NOT NULL DEFAULT 1,
            UNIQUE (competition_id, code)
        );
        INSERT INTO event_new SELECT * FROM event;
        DROP TABLE event;
        ALTER TABLE event_new RENAME TO event;
        CREATE INDEX ix_event_updated ON event (updated_at);
      `);
    }
  },
  {
    version: 2,
    // Progression systems carry the version of the file they were imported from.
    up(db) {
      db.exec('ALTER TABLE progression_system ADD COLUMN version VARCHAR(20)');
    }
  },
  {
    version: 3,
    // One progression system per range of athletes; phases may stop zero scores from advancing.
    up(db) {
      db.exec(`
        ALTER TABLE progression_system ADD COLUMN group_name VARCHAR(100);
        ALTER TABLE progression_system ADD COLUMN description VARCHAR(500);
        ALTER TABLE progression_system ADD COLUMN min_athletes INTEGER;
        ALTER TABLE progression_system ADD COLUMN max_athletes INTEGER;
        ALTER TABLE progression_phase ADD COLUMN zero_score_advance INTEGER NOT NULL DEFAULT 1 CHECK (zero_score_advance IN (0, 1));
        ALTER TABLE phase ADD COLUMN zero_score_advance INTEGER NOT NULL DEFAULT 1 CHECK (zero_score_advance IN (0, 1));
      `);
    }
  },
  {
    version: 4,
    // Athlete import: group per entry, and a local import history.
    up(db) {
      db.exec(`
        ALTER TABLE entry ADD COLUMN start_group INTEGER;
        CREATE TABLE athlete_import (
            id              CHAR(36)     NOT NULL PRIMARY KEY,
            competition_id  CHAR(36)     NOT NULL REFERENCES competition (id),
            method          VARCHAR(50)  NOT NULL,
            source          VARCHAR(500),
            event_codes     VARCHAR(500),
            added           INTEGER      NOT NULL DEFAULT 0,
            updated         INTEGER      NOT NULL DEFAULT 0,
            removed         INTEGER      NOT NULL DEFAULT 0,
            skipped         INTEGER      NOT NULL DEFAULT 0,
            created_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `);
    }
  },
  {
    version: 5,
    // Results: group size per phase, and the head judge's / admin's own choice for "Q".
    up(db) {
      db.exec(`
        ALTER TABLE phase ADD COLUMN group_size INTEGER;
        ALTER TABLE phase_entry ADD COLUMN q_override INTEGER CHECK (q_override IN (0, 1));
      `);
    }
  },
  {
    version: 6,
    // Banners: header and footer images of the printed results (local only, not synced).
    up(db) {
      db.exec(`
        CREATE TABLE print_banner (
            id              CHAR(36)     NOT NULL PRIMARY KEY,
            competition_id  CHAR(36)     NOT NULL REFERENCES competition (id),
            position        VARCHAR(10)  NOT NULL CHECK (position IN ('header', 'footer')),
            file_name       VARCHAR(255) NOT NULL,
            mime_type       VARCHAR(50)  NOT NULL,
            width           INTEGER,
            height          INTEGER,
            byte_size       INTEGER      NOT NULL,
            data            BLOB         NOT NULL,
            created_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            UNIQUE (competition_id, position)
        );
      `);
    }
  },
  {
    version: 7,
    // Competition type: what results show for an athlete – club (national), country code
    // (international) or country code for athletes from other countries (mixed).
    up(db) {
      db.exec("ALTER TABLE competition ADD COLUMN competition_type VARCHAR(20) NOT NULL DEFAULT 'national'");
    }
  },
  {
    version: 8,
    // Human-friendly address on the public website, and the address the website gave.
    up(db) {
      db.exec(`
        ALTER TABLE competition ADD COLUMN slug VARCHAR(100);
        CREATE TABLE website_competition (
            competition_id  CHAR(36)     NOT NULL PRIMARY KEY REFERENCES competition (id),
            slug            VARCHAR(100),
            url             VARCHAR(500),
            updated_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
      `);
    }
  },
  {
    version: 9,
    // DNS: the head judge set the run as "did not start" (status confirmed, score 0).
    up(db) {
      db.exec('ALTER TABLE run ADD COLUMN is_dns INTEGER NOT NULL DEFAULT 0 CHECK (is_dns IN (0, 1))');
    }
  },
  {
    version: 10,
    // Rerun: a run can be made again. The earlier sheets are kept as replaced, so a judge
    // can have several sheets on a run, but only one live one (table rebuild for the UNIQUE).
    up(db) {
      db.exec(`
        ALTER TABLE run ADD COLUMN rerun_count INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE judge_score_new (
            id              CHAR(36)     NOT NULL PRIMARY KEY,
            run_id          CHAR(36)     NOT NULL REFERENCES run (id),
            judge_slot      INTEGER      NOT NULL CHECK (judge_slot BETWEEN 1 AND 3),
            user_id         CHAR(36)     NOT NULL REFERENCES app_user (id),
            status          VARCHAR(20)  NOT NULL DEFAULT 'open',
            total_points    INTEGER      NOT NULL DEFAULT 0,
            submitted_at    TEXT,
            created_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at      TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            deleted_at      TEXT,
            row_version     INTEGER      NOT NULL DEFAULT 1
        );
        INSERT INTO judge_score_new SELECT id, run_id, judge_slot, user_id, status, total_points, submitted_at,
               created_at, updated_at, deleted_at, row_version FROM judge_score;
        DROP TABLE judge_score;
        ALTER TABLE judge_score_new RENAME TO judge_score;
        CREATE INDEX ix_judge_score_updated ON judge_score (updated_at);
        CREATE UNIQUE INDEX ux_judge_score_live ON judge_score (run_id, judge_slot) WHERE deleted_at IS NULL;
        CREATE INDEX ix_judge_score_run ON judge_score (run_id, judge_slot);
      `);
    }
  },
  {
    version: 11,
    // Rule sets and progression systems are independent: rule_set.progression_system_id
    // goes away. An event that got its phases through its rule set's progression keeps
    // it as its own, so nothing changes for existing events.
    up(db) {
      const has = db.prepare('PRAGMA table_info(rule_set)').all().some((c) => c.name === 'progression_system_id');
      if (!has) return;
      const events = db.prepare(`
        SELECT e.id, rs.progression_system_id AS pid FROM event e JOIN rule_set rs ON rs.id = e.rule_set_id
         WHERE e.progression_system_id IS NULL AND e.deleted_at IS NULL AND rs.progression_system_id IS NOT NULL`).all();
      for (const e of events) updateRow(db, 'event', e.id, { progression_system_id: e.pid });
      db.exec(`
        CREATE TABLE rule_set_new (
            id                    CHAR(36)     NOT NULL PRIMARY KEY,
            code                  VARCHAR(50)  NOT NULL UNIQUE,
            name                  VARCHAR(200) NOT NULL,
            discipline            VARCHAR(20)  NOT NULL,
            version               VARCHAR(20),
            is_official           INTEGER      NOT NULL DEFAULT 0 CHECK (is_official IN (0, 1)),
            is_locked             INTEGER      NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
            copied_from_id        CHAR(36)     REFERENCES rule_set (id),
            created_at            TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at            TEXT         NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            deleted_at            TEXT,
            row_version           INTEGER      NOT NULL DEFAULT 1
        );
        INSERT INTO rule_set_new SELECT id, code, name, discipline, version, is_official, is_locked, copied_from_id,
               created_at, updated_at, deleted_at, row_version FROM rule_set;
        DROP TABLE rule_set;
        ALTER TABLE rule_set_new RENAME TO rule_set;
      `);
    }
  }
];

// Data steps run once per database (tracked in sync_setting). Rule sets and
// progression systems are no longer seeded here: they are imported from the
// JSON files in rulesets/ by src/library.js.
const DATA = [
  {
    // Competitions made before addresses existed get one from their name.
    key: 'data.competitionSlugs',
    up(db) {
      const { uniqueSlug } = require('./api/competitions');
      for (const c of db.prepare('SELECT id, name FROM competition WHERE slug IS NULL AND deleted_at IS NULL ORDER BY created_at').all()) {
        updateRow(db, 'competition', c.id, { slug: uniqueSlug(db, c.name, c.id) });
      }
    }
  },
  {
    // The single "ICF-2026" system (heats advance by formula) is replaced by one
    // system per range of athletes (ICF-2026-01-09 … ICF-2026-110). An unused old
    // one is removed; one that events already use is kept and renamed.
    key: 'data.retireIcf2026Formula',
    up(db) {
      const old = db.prepare("SELECT * FROM progression_system WHERE code = 'ICF-2026' AND deleted_at IS NULL").get();
      if (!old) return;
      const used = db.prepare('SELECT 1 FROM event WHERE progression_system_id = ? AND deleted_at IS NULL').get(old.id);
      if (used) {
        updateRow(db, 'progression_system', old.id, { name: `${old.name} (old)`, is_locked: 1 });
        return;
      }
      softDelete(db, 'progression_phase', 'progression_system_id = ?', [old.id]);
      db.prepare('UPDATE progression_system SET code = ? WHERE id = ?').run(`~${old.id.slice(-12)}`, old.id);
      softDelete(db, 'progression_system', 'id = ?', [old.id]);
    }
  },
  {
    // Runs whose score isn't accepted and whose judges have no sheet – a 0 run left
    // when the head judge sent the next athlete before the judges confirmed – get
    // open sheets, so the judges are brought back to them and they can be accepted.
    key: 'data.missingJudgeSheets',
    up(db) {
      const { ensureSheets } = require('./sheets');
      const runs = db.prepare(`
        SELECT r.id, p.judge_count FROM run r
          JOIN phase_entry pe ON pe.id = r.phase_entry_id AND pe.deleted_at IS NULL
          JOIN phase p ON p.id = pe.phase_id AND p.deleted_at IS NULL
         WHERE r.deleted_at IS NULL AND r.status <> 'confirmed' ORDER BY r.created_at`).all();
      for (const r of runs) ensureSheets(db, r.id, r.judge_count);
    }
  }
];

function runMigrations(db, { isNew }) {
  let version = db.pragma('user_version', { simple: true });
  if (isNew) {
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    version = SCHEMA_VERSION;
  }

  for (const step of STRUCTURE) {
    if (step.version <= version) continue;
    // Table rebuilds need foreign keys off, which only works outside a transaction.
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        step.up(db);
        const problems = db.pragma('foreign_key_check');
        if (problems.length) throw new Error(`Migration ${step.version} broke foreign keys`);
        db.pragma(`user_version = ${step.version}`);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    version = step.version;
  }

  for (const step of DATA) {
    const done = db.prepare('SELECT value FROM sync_setting WHERE key = ?').get(step.key);
    if (done) continue;
    db.transaction(() => {
      step.up(db);
      db.prepare('INSERT INTO sync_setting (key, value) VALUES (?, ?)').run(step.key, new Date().toISOString());
    })();
  }
}

module.exports = { runMigrations, SCHEMA_VERSION };



