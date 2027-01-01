import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { chromium } from 'playwright-core';

const url = 'https://tracker.test/personal-tracker/';
const legacy = JSON.stringify({
  version: 1, start: '2024-01-05', entries: [{ date: '2024-01-10', count: 4 }]
});
let browser;
before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => browser?.close());

async function setup(t) {
  const context = await browser.newContext();
  const externalRequests = [];
  const errors = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const file = request.url().slice(url.length) || 'index.html';
    if (request.method() !== 'GET' || !request.url().startsWith(url) ||
        !['index.html', 'app.js', 'files.js', 'database.js', 'style.css',
          'vendor/sql-wasm.js', 'vendor/sql-wasm.wasm'].includes(file)) {
      externalRequests.push(request.url());
      return route.abort();
    }
    return route.fulfill({ path: file });
  });
  // Use Chrome's real file handles and writable streams in a disposable
  // profile. Only replace the OS dialogs, which require a human selection.
  await context.addInitScript(() => {
    window.showDirectoryPicker = () => navigator.storage.getDirectory();
    window.showOpenFilePicker = async () => {
      const folder = await navigator.storage.getDirectory();
      return [await folder.getFileHandle('tracker.sqlite')];
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  return page;
}

async function create(page, raw = legacy) {
  await page.evaluate(raw => localStorage.setItem('personal-tracker-v1', raw), raw);
  await page.reload();
  await page.getByRole('button', { name: 'Create database' }).click();
  await page.locator('#logForm button:enabled').waitFor();
}

async function expectTotal(page, value) {
  await page.waitForFunction(v => document.querySelector('#total').textContent === v, value);
  assert.equal(await page.locator('#total').textContent(), value);
}

test('migrates once, saves edits, reopens and never sends records', async t => {
  const page = await setup(t);
  await create(page);
  await expectTotal(page, '4');
  assert.equal(await page.inputValue('#start'), '2024-01-05');
  assert.equal(await page.evaluate(() => localStorage.getItem('personal-tracker-v1')), legacy);
  await page.fill('#count', '3');
  await page.click('#logForm button');
  await expectTotal(page, '7');
  await page.click('#clearStart');
  await page.waitForFunction(() => document.querySelector('#start').value === '');
  await page.reload();
  await expectTotal(page, '7');
  assert.equal(await page.inputValue('#start'), '');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#entries button').first().click();
  await expectTotal(page, '4');
  await page.fill('#start', '2025-02-03');
  await page.click('#startForm button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#started').textContent.includes('2025'));
  await page.reload();
  await expectTotal(page, '4');
  assert.equal(await page.inputValue('#start'), '2025-02-03');
  assert.equal(await page.locator('#export,#import,#cloudSignIn').count(), 0);
});

test('failed writes leave the last saved view and reconnect allows another try', async t => {
  const page = await setup(t);
  await create(page);
  await page.evaluate(() => {
    window.originalWrite = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async () => {
      throw new DOMException('Access revoked', 'NotAllowedError');
    };
  });
  await page.click('#logForm button');
  await page.getByText(/could not save/i).waitFor();
  assert.equal(await page.textContent('#total'), '4');
  assert.equal(await page.locator('#entries button').count(), 1);
  await page.evaluate(() => { FileSystemFileHandle.prototype.createWritable = window.originalWrite; });
  await page.getByRole('button', { name: /reconnect/i }).click();
  await page.click('#logForm button');
  await expectTotal(page, '5');
});

test('existing file is safe if the browser forgets the handle', async t => {
  const page = await setup(t);
  await create(page);
  await page.click('#logForm button');
  await expectTotal(page, '5');
  await page.evaluate(async () => {
    for (const {name} of await indexedDB.databases()) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = reject;
      });
    }
  });
  await page.reload();
  await page.getByRole('button', { name: 'Create database' }).click();
  await page.getByText(/already exists/i).waitFor();
  await page.getByRole('button', { name: 'Open database' }).click();
  await expectTotal(page, '5');
});

test('unsupported browsers explain the requirement and cannot log unsaved entries', async t => {
  const page = await setup(t);
  await page.addInitScript(() => { window.showDirectoryPicker = undefined; });
  await page.reload();
  await page.getByText(/desktop Chrome/i).waitFor();
  assert.equal(await page.locator('#logForm button:visible:enabled').count(), 0);
});

test('denied date update keeps the previously saved treatment date visible', async t => {
  const page = await setup(t);
  await create(page);
  await page.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = async () => {
      throw new DOMException('Access revoked', 'NotAllowedError');
    };
  });
  await page.fill('#start', '2024-04-20');
  await page.click('#startForm button[type=submit]');
  await page.getByText(/could not save/i).waitFor();
  assert.equal(await page.inputValue('#start'), '2024-01-05');
});

test('an aborted first write reports recovery and preserves browser records', async t => {
  const page = await setup(t);
  await page.evaluate(raw => {
    localStorage.setItem('personal-tracker-v1', raw);
    FileSystemFileHandle.prototype.createWritable = async () => {
      throw new DOMException('Aborted write', 'AbortError');
    };
  }, legacy);
  await page.click('#create');
  await page.waitForSelector('#create:enabled');
  assert.match(await page.textContent('#status'), /could not create.*folder/i);
  assert.equal(await page.evaluate(() => localStorage.getItem('personal-tracker-v1')), legacy);
  assert.equal(await page.isVisible('#tracker'), false);
});
