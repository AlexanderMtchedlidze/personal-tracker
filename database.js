const appId = 0x50494c4c; // PILL
export const maxEntries = 100000;

export function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')].join('-');
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validEntry(entry) {
  return entry && validDate(entry.date) && Number.isSafeInteger(entry.count)
    && entry.count > 0 && entry.count <= 10000;
}

function legacyRecords(raw) {
  if (raw === null) return { start: '', entries: [] };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // Invalid JSON must never be mistaken for a fresh installation.
  }
  if (data?.version !== 1 || !(data.start === '' || validDate(data.start))
      || !Array.isArray(data.entries) || data.entries.length > maxEntries
      || !data.entries.every(validEntry)) {
    throw new Error('The saved browser records could not be read. They have been left unchanged.');
  }
  return data;
}

export function trackerDatabase(SQL) {
  function createDatabase(legacyJSON) {
    const { start, entries } = legacyRecords(legacyJSON);
    const db = new SQL.Database();
    try {
      db.run(`PRAGMA application_id = ${appId};
        PRAGMA user_version = 1;
        CREATE TABLE treatment (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          start TEXT NOT NULL
        ) STRICT;
        CREATE TABLE entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 10000)
        ) STRICT;
        BEGIN;`);
      db.run('INSERT INTO treatment VALUES (1, ?)', [start]);
      const insert = db.prepare('INSERT INTO entries (date, count) VALUES (?, ?)');
      try {
        for (const entry of entries) insert.run([entry.date, entry.count]);
      } finally {
        insert.free();
      }
      db.run('COMMIT');
      return db.export();
    } finally {
      db.close();
    }
  }

  function scalar(db, sql) {
    return db.exec(sql)[0]?.values[0][0];
  }

  function readDatabase(bytes) {
    let db;
    try {
      db = new SQL.Database(bytes);
      db.run('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON');
      if (scalar(db, 'PRAGMA application_id') !== appId ||
          scalar(db, 'PRAGMA user_version') !== 1 ||
          scalar(db, 'PRAGMA quick_check') !== 'ok' ||
          scalar(db, "SELECT count(*) FROM sqlite_schema WHERE type IN ('trigger','view')") !== 0 ||
          scalar(db, 'SELECT count(*) FROM treatment') !== 1 ||
          scalar(db, 'SELECT count(*) FROM entries') > maxEntries) throw new Error();
      const start = scalar(db, 'SELECT start FROM treatment WHERE id = 1');
      const rows = db.exec('SELECT id, date, count FROM entries ORDER BY date DESC, id DESC');
      const entries = (rows[0]?.values ?? []).map(([id, date, count]) => ({ id, date, count }));
      if ((start !== '' && !validDate(start)) ||
          !entries.every(e => Number.isSafeInteger(e.id) && e.id > 0 && validEntry(e))) throw new Error();
      return { start, entries };
    } catch {
      throw new Error('This file is not a readable Pill tracker database. Open a different file.');
    } finally {
      db?.close();
    }
  }

  // Only edit a snapshot that has already passed readDatabase. The UI retains
  // the old bytes until the new snapshot has been validated and written.
  function editDatabase(bytes, change) {
    const db = new SQL.Database(bytes);
    try {
      db.run('PRAGMA trusted_schema = OFF');
      if (change.type === 'start' &&
          (change.start === '' || (validDate(change.start) && change.start <= today()))) {
        db.run('UPDATE treatment SET start = ? WHERE id = 1', [change.start]);
      } else if (change.type === 'add' && validEntry(change) && change.date <= today()) {
        if (scalar(db, 'SELECT count(*) FROM entries') >= maxEntries) {
          throw new Error('This tracker has reached its limit of 100,000 entries.');
        }
        db.run('INSERT INTO entries (date, count) VALUES (?, ?)', [change.date, change.count]);
      } else if (change.type === 'remove' && Number.isSafeInteger(change.id)) {
        db.run('DELETE FROM entries WHERE id = ?', [change.id]);
      } else {
        throw new Error('Check the date and number of pills.');
      }
      if (db.getRowsModified() !== 1) throw new Error('Entry missing. Reopen the database.');
      return db.export();
    } finally {
      db.close();
    }
  }

  return { createDatabase, readDatabase, editDatabase };
}
