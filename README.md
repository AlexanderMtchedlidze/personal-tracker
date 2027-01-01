# Pill tracker

[Open the tracker](https://alexandermtchedlidze.github.io/personal-tracker/) in desktop Chrome. GitHub Pages serves the app for free. The tracker saves changes to an ordinary SQLite file on your Mac.

## First use

1. Open the site in the Chrome profile where you previously logged pills. Refresh any older tracker tabs before editing.
2. Click **Create database**. In the folder picker, create and select a dedicated, empty folder outside the repository and any cloud-synced folder. Allow access to that folder.
3. The app creates `tracker.sqlite` there. If this browser already has records for this site, the tracker copies the treatment start date and pill history into the new file. The old browser data remains unchanged. Records stored only in the former cloud service are not copied.

Use **Open database** to select a file you already created. Opening a database never imports browser data. Chrome may ask you to **Reconnect** on a later visit. Clearing site data forgets the file location, so open the original file again.

## Keeping your records safe

- Wait for the saved message before closing the tab. If saving fails, reconnect to the file and retry the change. Use only one editor at a time.
- Keep the database in a private folder. It is a standard, unencrypted SQLite file. Anyone with access to it can read the entries. Avoid sharing the folder or committing it to Git.
- There is no account, automatic cloud backup or phone sync. If you lose the file, the site cannot restore it. You can include the folder in your usual Mac backups.
- Browsers without local file access cannot edit records. The site must load over HTTPS or localhost.

## Development

Serve the project directory on localhost using a static server. For example, run `python3 -m http.server 8000 --bind 127.0.0.1` and open `http://127.0.0.1:8000/`. Use a separate test file. The local server cannot see the live site's browser records.

The app uses [sql.js 1.17.0](https://github.com/sql-js/sql.js) bundled in `vendor/` under its [license](vendor/LICENSE). There is no build step or database server. The SQLite engine runs in the browser and the app writes the updated database to disk after each edit. IndexedDB remembers the file handle. The tracker never uploads entries.

Run `npm ci` and `npm test` with Node.js 22.12 or newer, desktop Google Chrome and the SQLite CLI. The tests use synthetic entries, an isolated browser profile and temporary files. They substitute the native file picker dialogs with handles from Chrome's private test storage.
