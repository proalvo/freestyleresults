// Generic data layer for synced tables.
// Every change bumps updated_at / row_version and writes a sync_outbox row
// in the same transaction (see conventions in db/schema.sql).
const crypto = require('crypto');

// UUID v7: time-ordered, so new rows index well and sort by creation.
function uuidv7() {
  const b = crypto.randomBytes(16);
  const ts = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Same format as the schema defaults: 2026-10-22T09:40:00.123Z
const nowIso = () => new Date().toISOString();

// Table and column names below always come from code, never from requests.
function writeOutbox(db, table, row, operation) {
  db.prepare(
    `INSERT INTO sync_outbox (id, table_name, row_id, operation, row_version, payload)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(uuidv7(), table, row.id, operation, row.row_version, JSON.stringify(row));
}

function getRow(db, table, id) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

function insertRow(db, table, data) {
  const ts = nowIso();
  const row = { ...data, id: data.id || uuidv7(), created_at: ts, updated_at: ts };
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => '@' + c).join(', ')})`
  ).run(row);
  const saved = getRow(db, table, row.id);
  writeOutbox(db, table, saved, 'upsert');
  return saved;
}

// Returns the updated row, null if not found, or throws {code:'CONFLICT'}
// when expectedVersion is given and someone else changed the row first.
function updateRow(db, table, id, changes, expectedVersion) {
  const current = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) return null;
  if (expectedVersion != null && Number(expectedVersion) !== current.row_version) {
    const err = new Error('Row was changed by another user');
    err.code = 'CONFLICT';
    err.current = current;
    throw err;
  }
  const cols = Object.keys(changes);
  const sets = cols.map((c) => `${c} = @${c}`);
  sets.push('updated_at = @__ts', 'row_version = row_version + 1');
  db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = @__id`).run({
    ...changes,
    __ts: nowIso(),
    __id: id
  });
  const saved = getRow(db, table, id);
  writeOutbox(db, table, saved, 'upsert');
  return saved;
}

// Soft-deletes every live row matching `where`; returns their ids.
function softDelete(db, table, where, params = []) {
  const rows = db
    .prepare(`SELECT * FROM ${table} WHERE deleted_at IS NULL AND (${where})`)
    .all(...params);
  const ts = nowIso();
  const stmt = db.prepare(
    `UPDATE ${table} SET deleted_at = ?, updated_at = ?, row_version = row_version + 1 WHERE id = ?`
  );
  for (const r of rows) {
    stmt.run(ts, ts, r.id);
    writeOutbox(db, table, { ...r, deleted_at: ts, updated_at: ts, row_version: r.row_version + 1 }, 'delete');
  }
  return rows.map((r) => r.id);
}

// Brings a soft-deleted row back (UNIQUE keys include deleted rows, so
// re-adding e.g. a move to a group revives the old row instead of failing).
function reviveRow(db, table, id, changes = {}) {
  const cols = Object.keys(changes);
  const sets = cols.map((c) => `${c} = @${c}`);
  sets.push('deleted_at = NULL', 'updated_at = @__ts', 'row_version = row_version + 1');
  db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = @__id`).run({ ...changes, __ts: nowIso(), __id: id });
  const saved = getRow(db, table, id);
  writeOutbox(db, table, saved, 'upsert');
  return saved;
}

// Insert, revive or update the row identified by its unique `keys`.
// Only changed fields are written, so unchanged rows produce no sync traffic.
function upsertChild(db, table, keys, fields = {}) {
  const where = Object.keys(keys).map((k) => `${k} = @${k}`).join(' AND ');
  const row = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(keys);
  if (!row) return insertRow(db, table, { ...keys, ...fields });
  const diff = Object.fromEntries(Object.entries(fields).filter(([k, v]) => k !== 'id' && row[k] !== v));
  if (row.deleted_at) return reviveRow(db, table, row.id, diff);
  return Object.keys(diff).length ? updateRow(db, table, row.id, diff) : row;
}

module.exports = { uuidv7, nowIso, insertRow, updateRow, softDelete, getRow, reviveRow, upsertChild };
