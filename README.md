# Pill tracker

## Run on your Mac

Use this version for automatic backups and native SQLite transactions. It works offline and needs Node.js 24 or newer. No package installation, account or external service is required to run it.

Double-click **Start Pill Tracker.command** or run `npm start` in the project directory. Keep its Terminal window open and visit [the local tracker](http://127.0.0.1:43127/). Press Control-C in that window to stop it. `npm run dev` starts the same server. Restarting it or clearing browser data preserves your history.

- The main database is `~/Pill Tracker/tracker.sqlite`. The app writes changes directly to this file, outside the repository. The server checks for stale edits, uses SQLite transactions and verifies the database at startup.
- Each successful change creates a verified SQLite snapshot in `~/Pill Tracker/backups/`. The tracker retains the latest 30 snapshots. If a backup fails, a warning distinguishes that from an unsuccessful save. Avoid logging the entry again.
- Keep this folder private. Files are unencrypted and restricted to your Mac account. The app listens only on 127.0.0.1 and checks browser requests. It has no login, so use it on a trusted Mac. Other local programs can access the server while it runs.
- Backups on this Mac can recover earlier entries. To protect against loss or failure of the Mac, include the folder in your usual encrypted device backup. This app never sends records to a cloud service.

## Bring over an existing website history

The [free GitHub Pages site](https://alexandermtchedlidze.github.io/personal-tracker/) is a separate browser-based editor. It works in desktop Chrome and saves to a file you select. It cannot see or update the native tracker's database. Neither version syncs across devices.

If you have records there, transfer them **before your first local edit**.

1. Stop the local server. Open the website in the same Chrome profile where you logged the entries and refresh old tabs.
2. Choose **Create database** and select the dedicated folder `~/Pill Tracker/transfer/`. The site copies the browser's saved entries there without a manual export. If you already have a website database, close it and put a copy named `tracker.sqlite` in that transfer folder instead. Keep the original file.
3. Start the local server. On startup it copies the date and entries into the untouched native tracker once. It leaves the transfer file unchanged. Check the local history and use the local tracker from then on.

If you have already edited the native tracker, the transfer is skipped to protect your records. Data held only in a previous cloud account is not transferred. Do not put the native database into the browser editor or grant the website access to your main folder.

## Restore a backup

1. Stop the server. In Finder, use **Go to Folder** and enter `~/Pill Tracker`.
2. Move the current `tracker.sqlite` and any matching journal files to a separate private folder for safekeeping. Leave the backups in place.
3. Copy the desired snapshot from `backups` into `~/Pill Tracker` and name the copy `tracker.sqlite`. Keep the original snapshot.
4. Start the tracker and verify the history. If the main file is missing while snapshots exist, startup stops to prevent accidental creation of a blank database.

## Development

Run `npm ci` and `npm test` with Node.js 24+, desktop Chrome and the SQLite CLI. Tests use synthetic entries and temporary directories. Browser file picker tests use file handles in a disposable Chrome profile. The native tests run a loopback server and exercise actual SQLite storage, backup rotation and restoration.

The local server uses Node's built-in SQLite. The separate website uses [sql.js 1.17.0](https://github.com/sql-js/sql.js) under its [license](vendor/LICENSE). GitHub Pages serves the static editor without running the Node server. IndexedDB remembers only the website's file handle.
