import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { breathingSteps, dayOpening, eveningSteps } from './docs/practices.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/practices.js', ['practices.js', 'text/javascript']],
  ['/storage.js', ['storage.js', 'text/javascript']],
  ['/config.js', ['config.js', 'text/javascript']],
  ['/audio/evening-music.mp3', ['audio/evening-music.mp3', 'audio/mpeg']],
]);

for (const [, , clip] of [...eveningSteps, dayOpening, ...breathingSteps]) {
  const file = `audio/voice/${clip}.mp3`;
  assets.set(`/${file}`, [file, 'audio/mpeg']);
}

const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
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
});
