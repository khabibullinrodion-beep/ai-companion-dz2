import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { breathingSteps, dayOpening, eveningSteps } from './docs/practices.js';
import { createLocalApi } from './local-api.mjs';

const databaseDirectory = fileURLToPath(new URL('./db/', import.meta.url));
try {
  loadEnvFile(new URL('./db/.env', import.meta.url));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const telegramUrl = process.env.TELEGRAM_APPS_SCRIPT_URL;
const telegramKey = process.env.TELEGRAM_INTEGRATION_KEY;
const telegramConfigured = Boolean(telegramKey && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(telegramUrl ?? ''));
const api = createLocalApi(databaseDirectory, telegramConfigured ? notifyRegistration : undefined);

async function notifyRegistration(eventId) {
  const body = JSON.stringify({
    key: telegramKey,
    event_id: eventId,
    data: { text: 'В приложении «Вдох-выдох» зарегистрирован новый профиль.' },
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const signal = AbortSignal.timeout(20_000);
    let result;
    try {
      result = await fetch(telegramUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal, redirect: 'manual',
      });
      if ([302, 303].includes(result.status)) {
        const location = result.headers.get('Location');
        if (!location?.startsWith('https://script.googleusercontent.com/')) break;
        result = await fetch(location, { signal, redirect: 'error' });
      }
    } catch {
      continue;
    }
    if (result.status === 429 || result.status >= 500) continue;
    if (!result.ok) break;
    const reply = await result.json().catch(() => null);
    if (reply?.ok === true && reply.event_id === eventId && Number.isInteger(reply.result?.message_id)) {
      console.info('Telegram подтвердил доставку уведомления о регистрации.');
      return;
    }
    if (!['BUSY', 'JOURNAL_UNAVAILABLE'].includes(reply?.code)) break;
  }
  throw new Error('Telegram delivery unconfirmed');
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/square-breathing.js', ['square-breathing.js', 'text/javascript']],
  ['/practices.js', ['practices.js', 'text/javascript']],
  ['/storage.js', ['storage.js', 'text/javascript']],
  ['/audio/evening-music.mp3', ['audio/evening-music.mp3', 'audio/mpeg']],
  ['/audio/welcome-song.mp3', ['audio/welcome-song.mp3', 'audio/mpeg']],
]);

for (const [, , clip] of [...eveningSteps, dayOpening, ...breathingSteps]) {
  const file = `audio/voice/${clip}.mp3`;
  assets.set(`/${file}`, [file, 'audio/mpeg']);
}

const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  const port = server.address().port;
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    response.writeHead(403).end();
    return;
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  if (path.startsWith('/api/')) {
    if (request.headers.origin && request.headers.origin !== `http://${host}`) {
      response.writeHead(403, { 'Content-Type': 'application/json' }).end('{"error":"forbidden"}');
      return;
    }
    try {
      await api(request, response, path);
    } catch {
      response.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end('{"error":"unavailable"}');
    }
    return;
  }
  if (path === '/config.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      .end('export const localApi = true; export const supabase = {};');
    return;
  }
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end('Not found');
    return;
  }
  const [filename, type] = asset;
  try {
    const contents = await readFile(new URL(`./docs/${filename}`, import.meta.url));
    const contentType = type === 'audio/mpeg' ? type : `${type}; charset=utf-8`;
    response.writeHead(200, { 'Content-Type': contentType, 'Content-Length': contents.length, 'Cache-Control': 'no-store' });
    response.end(contents);
  } catch {
    response.writeHead(500).end('Unable to serve this file');
  }
});

server.listen(Number(process.env.PREVIEW_PORT ?? 4173), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`);
  if (!telegramConfigured) console.log('Telegram: ожидаются URL Apps Script и ключ интеграции.');
});
