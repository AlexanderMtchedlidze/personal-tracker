import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, statSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { createTrackerServer } from '../server.js';
import { trackerDatabase } from '../database.js';
import initSqlJs from '../vendor/sql-wasm.js';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'native-tracker-'));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}

async function start(t, dir) {
  const server = createTrackerServer(dir);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(() => server.listening && stop());
  const url = 'http://127.0.0.1:' + server.address().port;
  async function api(change, headers = {}) {
    const response = await fetch(url + '/api/tracker', {
      method: change ? 'POST' : 'GET',
      headers: { 'X-Tracker': '1', 'Content-Type': 'application/json', Origin: url, ...headers },
      body: change ? JSON.stringify(change) : undefined
    });
    return { status: response.status, data: await response.json() };
  }
  return { api, url, stop };
}
const entry = { type: 'add', date: '2024-04-28', count: 3 };
const backups = dir => readdirSync(join(dir, 'backups')).filter(f => f.endsWith('.sqlite')).sort();

test('native transactions survive restart, reject stale edits and can restore a prior snapshot', async t => {
  const dir = temp(t);
  const { api, stop } = await start(t, dir);
  const initial = (await api()).data;
  assert.deepEqual(initial.entries, []);
  const added = await api({ ...entry, revision: initial.revision });
  assert.equal(added.status, 200);
  assert.equal(added.data.entries[0].count, 3);
  assert.equal((await api({ ...entry, revision: initial.revision })).status, 409);
  assert.equal((await api({ ...entry, count: 0, revision: added.data.revision })).status, 400);
  const changed = await api({ type: 'start', start: '2024-02-29', revision: added.data.revision });
  const snapshot = join(dir, 'backups', backups(dir).at(-1));
  const deleted = await api({ type: 'remove', id: added.data.entries[0].id, revision: changed.data.revision });
  assert.equal(deleted.data.entries.length, 0);
  await stop();
  const restarted = await start(t, dir);
  assert.equal((await restarted.api()).data.entries.length, 0);
  assert.equal((await restarted.api()).data.start, '2024-02-29');
  const restored = temp(t);
  copyFileSync(snapshot, join(restored, 'tracker.sqlite'));
  const recovered = await start(t, restored);
  assert.equal((await recovered.api()).data.entries[0].count, 3);
  assert.equal((await recovered.api()).data.start, '2024-02-29');
  for (const file of [snapshot, join(dir, 'tracker.sqlite')]) {
    assert.equal(statSync(file).mode & 0o077, 0);
    const db = new DatabaseSync(file, { readOnly: true });
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    db.close();
  }
});

test('only same-origin app requests can use the API and private files are never served', async t => {
  const { url, api } = await start(t, temp(t));
  assert.equal((await fetch(url + '/api/tracker')).status, 403);
  assert.equal((await api(undefined, { Origin: 'https://unrelated.test' })).status, 403);
  assert.equal((await api(entry, { Origin: 'https://unrelated.test' })).status, 403);
  for (const path of ['/tracker.sqlite', '/backups/', '/server.js', '/.git/config']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal((await api()).data.entries.length, 0);
});

test('rotation retains the latest 30 valid snapshots and unrelated files', async t => {
  const dir = temp(t);
  const { api } = await start(t, dir);
  const other = join(dir, 'backups', 'keep.txt');
  writeFileSync(other, 'keep');
  let { data } = await api();
  for (let i = 0; i < 32; i++) {
    const next = await api({ ...entry, revision: data.revision });
    assert.equal(next.status, 200);
    data = next.data;
  }
  assert.equal(backups(dir).length, 30);
  assert.equal(readFileSync(other, 'utf8'), 'keep');
  const last = new DatabaseSync(join(dir, 'backups', backups(dir).at(-1)), { readOnly: true });
  assert.equal(last.prepare('SELECT count(*) AS n FROM entries').get().n, 32);
  last.close();
});

test('a missing or damaged database never silently becomes an empty tracker', async t => {
  const dir = temp(t);
  const { api, stop } = await start(t, dir);
  await api({ ...entry, revision: (await api()).data.revision });
  await stop();
  const path = join(dir, 'tracker.sqlite');
  rmSync(path);
  assert.throws(() => createTrackerServer(dir), /backup/i);
  writeFileSync(path, 'unreadable', { mode: 0o600 });
  assert.throws(() => createTrackerServer(dir));
  assert.equal(readFileSync(path, 'utf8'), 'unreadable');
});

test('one-time transfer reads a separate website file without duplicate entries', async t => {
  const dir = temp(t);
  const web = trackerDatabase(await initSqlJs());
  const bytes = web.createDatabase(JSON.stringify({ version: 1, start: '2024-04-01', entries: [entry, entry] }));
  mkdirSync(join(dir, 'transfer'));
  const source = join(dir, 'transfer', 'tracker.sqlite');
  writeFileSync(source, bytes);
  const first = await start(t, dir);
  assert.equal((await first.api()).data.entries.length, 2);
  await first.stop();
  const second = await start(t, dir);
  assert.equal((await second.api()).data.entries.length, 2);
  assert.deepEqual(new Uint8Array(readFileSync(source)), bytes);
  assert.throws(() => web.readDatabase(readFileSync(join(dir, 'tracker.sqlite'))));
});

test('the local web page saves to disk without loading the website SQLite editor', async t => {
  const { chromium } = await import('playwright-core');
  const dir = temp(t);
  const { url, api } = await start(t, dir);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const unwanted = [];
  page.on('request', request => {
    if (!request.url().startsWith(url + '/') || request.url().includes('/vendor/')) unwanted.push(request.url());
  });
  await page.goto(url);
  await page.locator('#logForm button:enabled').waitFor();
  assert.equal(await page.isVisible('#create'), false);
  await page.fill('#count', '5');
  await page.click('#logForm button');
  await page.waitForFunction(() => document.querySelector('#total').textContent === '5');
  assert.equal((await api()).data.entries[0].count, 5);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#total').textContent === '5');
  const other = await api({ ...entry, revision: (await api()).data.revision });
  assert.equal(other.status, 200);
  await page.click('#logForm button');
  await page.locator('#status').filter({ hasText: /changed in another tab/i }).waitFor();
  await page.getByRole('button', { name: 'Reload' }).click();
  await page.waitForFunction(() => document.querySelector('#total').textContent === '8');
  assert.deepEqual(unwanted, []);
});

test('restoring a backup cannot let an old tab remove a new entry with the same id', async t => {
  const dir = temp(t);
  const first = await start(t, dir);
  const original = await first.api({ ...entry, revision: (await first.api()).data.revision });
  const snapshot = join(dir, 'backups', backups(dir).at(-1));
  const stale = await first.api({ ...entry, revision: original.data.revision });
  await first.stop();
  copyFileSync(snapshot, join(dir, 'tracker.sqlite'));
  const current = await start(t, dir);
  const fresh = await current.api({ ...entry, count: 12, revision: (await current.api()).data.revision });
  assert.equal(fresh.data.entries[0].id, stale.data.entries[0].id);
  const rejected = await current.api({ type: 'remove', id: stale.data.entries[0].id, revision: stale.data.revision });
  assert.equal(rejected.status, 409);
  assert.equal((await current.api()).data.entries[0].count, 12);
});

test('a clock adjustment cannot make the latest backup appear older', async t => {
  const dir = temp(t);
  const { api } = await start(t, dir);
  const revision = (await api()).data.revision;
  t.mock.method(Date, 'now', () => 1700000000000);
  const result = await api({ ...entry, revision });
  assert.equal(result.data.backedUp, true);
  const last = new DatabaseSync(join(dir, 'backups', backups(dir).at(-1)), { readOnly: true });
  assert.equal(last.prepare('SELECT count(*) AS n FROM entries').get().n, 1);
  last.close();
});

test('backup rename failure leaves one committed edit and no stray temp file', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const dir = temp(t);
  const { api } = await start(t, dir);
  const revision = (await api()).data.revision;
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('Cannot rename'); });
  syncBuiltinESMExports();
  try {
    const result = await api({ ...entry, revision });
    assert.equal(result.status, 200);
    assert.equal(result.data.backedUp, false);
    assert.equal((await api()).data.entries.length, 1);
    assert.equal(readdirSync(join(dir, 'backups')).filter(name => name.endsWith('.tmp')).length, 0);
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
});
