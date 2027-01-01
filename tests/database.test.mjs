import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackerDatabase } from '../database.js';
import { readFileBytes, saveFile } from '../files.js';
import initSqlJs from '../vendor/sql-wasm.js';

const SQL = await initSqlJs();
const { createDatabase, readDatabase, editDatabase } = trackerDatabase(SQL);
const dose = { date: '2024-02-29', count: 2 };
const old = JSON.stringify({ version: 1, start: '2024-01-30', entries: [dose, dose] });

test('native SQLite can read the migrated start date and both identical doses', t => {
  const bytes = createDatabase(old);
  const dir = mkdtempSync(join(tmpdir(), 'tracker-test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'tracker.sqlite');
  writeFileSync(path, bytes);
  const results = execFileSync('sqlite3', ['-readonly', path,
    'PRAGMA integrity_check; SELECT start FROM treatment; SELECT id, date, count FROM entries ORDER BY id;'
  ], { encoding: 'utf8' });
  assert.equal(results.trim(), 'ok\n2024-01-30\n1|2024-02-29|2\n2|2024-02-29|2');
  assert.equal(readDatabase(bytes).entries.length, 2);
});

test('edits persist by id in a new snapshot and leave prior data unchanged', () => {
  const original = createDatabase(old);
  const removed = editDatabase(original, { type: 'remove', id: 2 });
  const added = editDatabase(removed, { type: 'add', date: '2024-03-01', count: 3 });
  const cleared = editDatabase(added, { type: 'start', start: '' });
  assert.deepEqual(readDatabase(cleared), {
    start: '', entries: [{ id: 3, date: '2024-03-01', count: 3 }, { id: 1, ...dose }]
  });
  assert.equal(readDatabase(original).start, '2024-01-30');
  assert.equal(readDatabase(original).entries.length, 2);
  assert.deepEqual(readDatabase(createDatabase(null)), { start: '', entries: [] });
});

test('bad legacy records cannot silently become a blank or partial database', () => {
  for (const raw of ['{', 'null', '', '{"version":2}', ...[
    { date: '2023-02-29', count: 2 }, null, ...[0, 1.5, '1', 10001].map(count => ({ ...dose, count }))
  ].map(entry => JSON.stringify({ version: 1, start: '', entries: [dose, entry] }))]) {
    assert.throws(() => createDatabase(raw), /browser/i);
  }
});

test('invalid edits cannot produce a saved database', () => {
  const original = createDatabase(null);
  for (const change of [
    { type: 'start', start: '2023-02-29' }, { type: 'add', ...dose, count: -1 },
    { type: 'add', ...dose, date: '9999-12-31' }, { type: 'remove', id: 123 }
  ]) assert.throws(() => editDatabase(original, change));
});

test('rejects empty files, corrupted pages and other SQLite databases', () => {
  const other = new SQL.Database();
  other.run('CREATE TABLE favorites (title TEXT)');
  const bytes = createDatabase(old);
  for (const bad of [new Uint8Array(), new Uint8Array(100), bytes.slice(0, 150), other.export()]) {
    assert.throws(() => readDatabase(bad));
  }
  other.close();
});

function sampleFile(contents) {
  return {
    getFile: async () => new Blob([contents]),
    async createWritable() {
      let staged;
      return {
        async write(value) { staged = value; },
        async close() { contents = staged; },
        async abort() {}
      };
    }
  };
}

test('creation refuses an existing file and a stale tab cannot replace another edit', async () => {
  const file = sampleFile(new Uint8Array());
  const first = createDatabase(null);
  await saveFile(file, new Uint8Array(), first);
  await assert.rejects(saveFile(file, new Uint8Array(), createDatabase(old)));
  const edit = editDatabase(first, { type: 'add', ...dose });
  await saveFile(file, first, edit);
  await assert.rejects(saveFile(file, first, createDatabase(old)));
  assert.deepEqual(await readFileBytes(file), edit);
});
