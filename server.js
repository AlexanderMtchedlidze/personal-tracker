import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from './native-store.js';

const address = '127.0.0.1';
const port = 43127;
const assets = new Map([
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'],
  ['/files.js', 'files.js'], ['/database.js', 'database.js'], ['/style.css', 'style.css']
]);

export function createTrackerServer(directory) {
  const store = openStore(directory);
  const server = createServer(async (req, res) => {
    function reply(status, body, type = 'application/json') {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    }
    const host = address + ':' + server.address().port;
    const origin = 'http://' + host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
      return reply(403, { error: 'Local requests only.' });
    }
    try {
      const name = assets.get(req.url);
      if (req.method === 'GET' && name) {
        const file = readFileSync(new URL(name, import.meta.url), 'utf8');
        if (name === 'index.html') {
          return reply(200, file.replace('<script src="./vendor/sql-wasm.js" defer></script>',
            '<meta name="tracker-storage" content="native">'), 'text/html');
        }
        return reply(200, file, name.endsWith('.css') ? 'text/css' : 'text/javascript');
      }
      if (req.url !== '/api/tracker') return reply(404, { error: 'Missing resource.' });
      if (req.headers['x-tracker'] !== '1' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        return reply(403, { error: 'Open the tracker on this Mac.' });
      }
      if (req.method === 'GET') return reply(200, store.read());
      if (req.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
        return reply(403, { error: 'Use the tracker form.' });
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return reply(413, { error: 'Request too large.' });
      }
      let change;
      try {
        change = JSON.parse(body);
      } catch {
        return reply(400, { error: 'Invalid record.' });
      }
      reply(200, store.update(change));
    } catch (error) {
      reply(error.status || 500, { error: error.status ? error.message : 'Database unavailable. Check your disk and reload.' });
    }
  });
  server.once('close', store.close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const directory = join(homedir(), 'Pill Tracker');
  const server = createTrackerServer(directory);
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'The tracker port is already in use.' : error.message);
    server.close();
    process.exitCode = 1;
  });
  server.listen(port, address, () => console.log('Pill tracker running at http://' + address + ':' + port + '/'));
}
