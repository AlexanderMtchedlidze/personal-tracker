import { today, trackerDatabase } from './database.js';
import { lastFile, readFileBytes, saveFile } from './files.js';

const $ = id => document.getElementById(id);
const access = { mode: 'readwrite' };
const legacyKey = 'personal-tracker-v1';
const filename = 'tracker.sqlite';
const native = Boolean(document.querySelector('meta[name="tracker-storage"][content="native"]'));
let database;
let current;
let reconnect;
let busy = false;

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function controls() {
  $('intro').hidden = native || Boolean(current);
  $('create').hidden = native || Boolean(current);
  $('open').hidden = native;
  $('reconnect').hidden = !reconnect;
  $('tracker').hidden = !current;
  for (const control of document.querySelectorAll('button, input')) {
    control.disabled = busy || (Boolean(reconnect) && Boolean(control.closest('#tracker')));
  }
}

const format = date => new Date(date + 'T12:00:00').toLocaleDateString(undefined, {
  year: 'numeric', month: 'short', day: 'numeric'
});

function updateDates() {
  const now = today();
  if (!$('logDate').value || $('logDate').value === $('logDate').max) $('logDate').value = now;
  $('logDate').max = $('start').max = now;
  const start = current?.records.start;
  if (!start) {
    $('elapsed').textContent = '—';
    return;
  }
  const days = (Date.parse(now) - Date.parse(start)) / 86400000;
  const weeks = Math.floor(days / 7);
  $('elapsed').textContent = days < 0 ? 'Not started yet' :
    weeks + (weeks === 1 ? ' week, ' : ' weeks, ') + days % 7 + (days % 7 === 1 ? ' day' : ' days');
}

function render() {
  const { start, entries } = current.records;
  $('fileName').textContent = native ? 'Local SQLite database' : current.handle.name;
  $('start').value = start;
  $('started').textContent = start ? format(start) : '—';
  $('total').textContent = entries.reduce((sum, e) => sum + e.count, 0).toLocaleString();
  updateDates();
  const list = document.createDocumentFragment();
  if (!entries.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No entries yet.';
    list.append(empty);
  }
  for (const { id, date, count } of entries) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = format(date) + ' — ' + count + (count === 1 ? ' pill' : ' pills');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'danger';
    button.textContent = 'Remove';
    button.setAttribute('aria-label', 'Remove ' + label.textContent);
    button.onclick = () => {
      if (confirm('Remove this entry?')) save({ type: 'remove', id });
    };
    row.append(label, button);
    list.append(row);
  }
  $('entries').replaceChildren(list);
}

function messageFor(error) {
  if (error.name === 'NotAllowedError') return 'Allow file access to continue.';
  if (error.name === 'NotFoundError') return 'File not found. Open the database in its new location.';
  if (error.name === 'NoModificationAllowedError') return 'The file is busy. Close other editors and reconnect.';
  if (error.name === 'QuotaExceededError') return 'Check the available disk space.';
  return error.message || 'Please try again.';
}

async function localRecords(change) {
  const response = await fetch('/api/tracker', {
    method: change ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Tracker': '1' },
    body: change ? JSON.stringify({ ...change, revision: current.records.revision }) : undefined
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function saved(message) {
  if (current.records.backedUp === false) {
    status('Saved to SQLite, but the backup failed. Check free disk space and folder permissions.', true);
  } else {
    status(native ? 'Saved on this Mac. Automatic backups are on.' : message);
  }
}

async function save(change) {
  if (!current || busy || reconnect) return;
  busy = true;
  controls();
  status('Saving…');
  try {
    if (native) {
      current = { records: await localRecords(change) };
    } else {
      const bytes = database.editDatabase(current.bytes, change);
      const records = database.readDatabase(bytes);
      await saveFile(current.handle, current.bytes, bytes);
      current = { handle: current.handle, bytes, records };
    }
    if (change.type === 'add') $('count').value = '1';
    render();
    saved('Saved on this Mac.');
  } catch (error) {
    $('start').value = current.records.start;
    reconnect = native || current.handle;
    status((native ? 'Save not confirmed. Reload and check history. ' : 'Could not save. ') + messageFor(error), true);
  } finally {
    busy = false;
    controls();
  }
}

function pickerCancelled(error) {
  if (error.name !== 'AbortError') throw error;
  return null;
}

async function createFile() {
  // A Save As picker may truncate an existing file before returning a handle.
  // Create only a new file in a folder the user selects. Never retain the folder.
  const folder = await window.showDirectoryPicker(access).catch(pickerCancelled);
  if (!folder) return null;
  const raw = localStorage.getItem(legacyKey);
  const bytes = database.createDatabase(raw);
  const records = database.readDatabase(bytes);
  try {
    await folder.getFileHandle(filename);
    throw new Error('tracker.sqlite already exists. Open it or choose another folder.');
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  try {
    const handle = await folder.getFileHandle(filename, { create: true });
    await saveFile(handle, new Uint8Array(), bytes);
    return { handle, bytes, records };
  } catch (error) {
    // The browser may have created an empty file. Never delete a user's file.
    throw new Error('Could not create the database. ' + messageFor(error)
      + ' Your browser records are unchanged. Retry in a new empty folder.');
  }
}

async function openFile(handle) {
  if (!handle) {
    const files = await window.showOpenFilePicker({
      types: [{ description: 'SQLite database', accept: { 'application/octet-stream': ['.sqlite', '.sqlite3', '.db'] } }]
    }).catch(pickerCancelled);
    if (!files) return null;
    [handle] = files;
  }
  if (await handle.requestPermission(access) !== 'granted') {
    throw new DOMException('Access denied', 'NotAllowedError');
  }
  const bytes = await readFileBytes(handle);
  return { handle, bytes, records: database.readDatabase(bytes) };
}

async function connect(select) {
  if (busy) return;
  busy = true;
  controls();
  try {
    const selected = await select();
    if (!selected) return;
    current = selected;
    reconnect = undefined;
    render();
    status('Changes save automatically on this Mac.');
    try {
      await lastFile(current.handle);
    } catch {
      status('Changes save to this file. Open it again on your next visit.');
    }
  } catch (error) {
    status(messageFor(error), true);
  } finally {
    busy = false;
    controls();
  }
}

$('create').onclick = () => connect(createFile);
$('open').onclick = () => connect(() => openFile());
$('reconnect').onclick = () => connect(() => openFile(reconnect));
$('startForm').onsubmit = event => {
  event.preventDefault();
  save({ type: 'start', start: $('start').value });
};
$('clearStart').onclick = () => save({ type: 'start', start: '' });
$('logForm').onsubmit = event => {
  event.preventDefault();
  save({ type: 'add', date: $('logDate').value, count: Number($('count').value) });
};
window.addEventListener('focus', updateDates);
window.addEventListener('beforeunload', event => {
  if (busy && current) {
    event.preventDefault();
    event.returnValue = true;
  }
});

async function init() {
  if (native) {
    $('actions').hidden = false;
    $('reconnect').textContent = 'Reload';
    $('reconnect').onclick = () => location.reload();
    controls();
    try {
      current = { records: await localRecords() };
      render();
      saved();
    } catch {
      reconnect = true;
      status('Cannot read the database. Check the local server and reload.', true);
    }
    controls();
    return;
  }
  if (!window.showDirectoryPicker || !window.showOpenFilePicker || !window.isSecureContext) {
    status('Open this site in desktop Chrome over HTTPS to use a local SQLite file.', true);
    return;
  }
  database = trackerDatabase(await window.initSqlJs({
    locateFile: name => new URL('./vendor/' + name, import.meta.url).href
  }));
  try {
    reconnect = await lastFile();
  } catch {
    // The picker can still be used when the browser cannot remember a handle.
  }
  $('actions').hidden = false;
  if (reconnect) {
    $('fileName').textContent = reconnect.name;
    status('Reconnect to your local file to continue.');
    controls();
    if (await reconnect.queryPermission(access) === 'granted') {
      await connect(() => openFile(reconnect));
    }
    return;
  }
  controls();
  try {
    status(localStorage.getItem(legacyKey) === null
      ? 'Keep your pill history in a SQLite file on this Mac.'
      : 'Creating a database will copy the records saved in this browser.');
  } catch {
    status('Browser records are unavailable. Open an existing database or allow site storage.', true);
  }
}

init().catch(() => status('Could not start SQLite. Reload the page to try again.', true));
