// SQLite access. Creates fr.db from db/schema.sql when it does not exist.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { runMigrations } = require('./migrations');

function openDatabase(dbFile, schemaFile) {
  const isNew = !fs.existsSync(dbFile);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });

  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');   // readers don't block the writer
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');

  if (isNew) {
    try {
      const schema = fs.readFileSync(schemaFile, 'utf8');
      // FK enforcement can't change inside a transaction; schema sets it, so
      // run the whole script in one transaction with FKs off, then turn them on.
      db.pragma('foreign_keys = OFF');
      db.exec('BEGIN');
      db.exec(schema.replace(/^\s*PRAGMA\s+foreign_keys\s*=\s*ON\s*;/gim, ''));
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
      db.close();
      fs.rmSync(dbFile, { force: true });   // don't leave a half-built database
      throw new Error(`Creating database failed: ${err.message}`);
    }
  }

  db.pragma('foreign_keys = ON');
  runMigrations(db, { isNew });
  return { db, created: isNew };
}

function getDefaultLanguage(db) {
  const row = db
    .prepare('SELECT code FROM language WHERE is_default = 1 AND deleted_at IS NULL LIMIT 1')
    .get();
  return row ? row.code : 'en';
}

module.exports = { openDatabase, getDefaultLanguage };
