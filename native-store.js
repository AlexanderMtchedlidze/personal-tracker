import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { today, validDate, validEntry, maxEntries } from './database.js';

// The browser editor must never replace a database being managed by SQLite.
const localId = 0x50494c4d;
const browserId = 0x50494c4c;
const snapshotName = /^snapshot-\d{13}-[a-f0-9-]{36}\.sqlite$/;

function privateFolder(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error('Use a private local directory.');
  chmodSync(path, 0o700);
}

function checkDatabase(db, expectedId) {
  db.exec('PRAGMA trusted_schema=OFF');
  if (db.prepare('PRAGMA application_id').get().application_id !== expectedId ||
      db.prepare('PRAGMA user_version').get().user_version !== 1 ||
      db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view')").get()) {
    throw new Error('Unrecognized or damaged tracker. Preserve the file and check your backups.');
  }
}

function changeError(status, message) {
  return Object.assign(new Error(message), { status });
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function transferIfEmpty(db, file) {
  if (!existsSync(file) || db.prepare('SELECT revision FROM treatment').get().revision !== '') return;
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    checkDatabase(source, browserId);
    const { start } = source.prepare('SELECT start FROM treatment WHERE id=1').get();
    const rows = source.prepare('SELECT date,count FROM entries ORDER BY id LIMIT ?').all(maxEntries + 1);
    if ((start !== '' && !validDate(start)) || rows.length > maxEntries || !rows.every(validEntry)) {
      throw new Error('Invalid transfer file. The original database is unchanged.');
    }
    transaction(db, () => {
      const changed = db.prepare("UPDATE treatment SET start=?, revision=? WHERE id=1 AND revision=''").run(start, randomUUID());
      if (!changed.changes) return;
      const add = db.prepare('INSERT INTO entries(date,count) VALUES(?,?)');
      for (const row of rows) add.run(row.date, row.count);
    });
  } finally {
    source.close();
  }
}

function backup(db, directory) {
  let temporary;
  try {
    const snapshots = readdirSync(directory).filter(name => snapshotName.test(name)).sort();
    const previous = snapshots.length ? Number(snapshots.at(-1).split('-')[1]) : 0;
    const stamp = Math.max(Date.now(), previous + 1);
    const path = join(directory, 'snapshot-' + stamp + '-' + randomUUID() + '.sqlite');
    temporary = path + '.tmp';
    db.prepare('VACUUM INTO ?').run(temporary);
    chmodSync(temporary, 0o600);
    const copy = new DatabaseSync(temporary, { readOnly: true });
    try {
      checkDatabase(copy, localId);
    } finally {
      copy.close();
    }
    renameSync(temporary, path);
    temporary = undefined;
    for (const old of snapshots.slice(0, -29)) unlinkSync(join(directory, old));
    return true;
  } catch {
    if (temporary) {
      try { unlinkSync(temporary); } catch { /* No file was created, or the disk is unavailable. */ }
    }
    // The main transaction has already committed. Never invite a duplicate save.
    return false;
  }
}

export function openStore(directory) {
  privateFolder(directory);
  const backups = join(directory, 'backups');
  privateFolder(backups);
  privateFolder(join(directory, 'transfer'));
  const path = join(directory, 'tracker.sqlite');
  const fresh = !existsSync(path);
  if (fresh && readdirSync(backups).some(name => snapshotName.test(name))) {
    throw new Error('Database missing. Restore a backup before starting the tracker.');
  }
  if (!fresh && !lstatSync(path).isFile()) throw new Error('Expected a local database file.');
  const db = new DatabaseSync(path);
  let backedUp;
  try {
    chmodSync(path, 0o600);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON');
    if (fresh) {
      transaction(db, () => db.exec(`
        PRAGMA application_id=${localId};
        PRAGMA user_version=1;
        CREATE TABLE treatment (
          id INTEGER PRIMARY KEY CHECK(id=1), start TEXT NOT NULL, revision TEXT NOT NULL
        ) STRICT;
        INSERT INTO treatment VALUES(1,'','');
        CREATE TABLE entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL,
          count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 10000)
        ) STRICT;
      `));
    }
    checkDatabase(db, localId);
    transferIfEmpty(db, join(directory, 'transfer', 'tracker.sqlite'));
    const latest = readdirSync(backups).filter(name => snapshotName.test(name)).sort().at(-1);
    const revision = db.prepare('SELECT revision FROM treatment WHERE id=1').get().revision;
    let savedRevision;
    if (latest) {
      try {
        const copy = new DatabaseSync(join(backups, latest), { readOnly: true });
        try {
          checkDatabase(copy, localId);
          savedRevision = copy.prepare('SELECT revision FROM treatment WHERE id=1').get().revision;
        } finally {
          copy.close();
        }
      } catch {
        // A bad backup must not prevent opening the healthy primary database.
      }
    }
    backedUp = savedRevision === revision || backup(db, backups);
  } catch (error) {
    db.close();
    throw error;
  }

  function read() {
    const { start, revision } = db.prepare('SELECT start,revision FROM treatment WHERE id=1').get();
    const entries = db.prepare('SELECT id,date,count FROM entries ORDER BY date DESC,id DESC').all();
    return { start, revision, entries, backedUp };
  }

  function update(change) {
    transaction(db, () => {
      if (typeof change?.revision !== 'string') throw changeError(400, 'Invalid revision.');
      // A restored snapshot may reuse numeric row IDs. Never reuse a revision
      // for different content, even after restoring and editing a backup.
      const result = db.prepare('UPDATE treatment SET revision=? WHERE id=1 AND revision=?')
        .run(randomUUID(), change.revision);
      if (!result.changes) throw changeError(409, 'Records changed in another tab. Reload and check the history.');
      if (change.type === 'start' && (change.start === '' || (validDate(change.start) && change.start <= today()))) {
        db.prepare('UPDATE treatment SET start=? WHERE id=1').run(change.start);
      } else if (change.type === 'add' && validEntry(change) && change.date <= today()) {
        if (db.prepare('SELECT count(*) AS n FROM entries').get().n >= maxEntries) {
          throw changeError(400, 'The tracker has reached its limit of 100,000 entries.');
        }
        db.prepare('INSERT INTO entries(date,count) VALUES(?,?)').run(change.date, change.count);
      } else if (change.type === 'remove' && Number.isSafeInteger(change.id)) {
        if (!db.prepare('DELETE FROM entries WHERE id=?').run(change.id).changes) {
          throw changeError(409, 'Entry missing. Reload and check the history.');
        }
      } else {
        throw changeError(400, 'Check the date and pill count.');
      }
    });
    backedUp = backup(db, backups);
    return read();
  }

  return { read, update, close: () => db.close() };
}
