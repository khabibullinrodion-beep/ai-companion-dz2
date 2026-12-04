import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/storage.js', ['storage.js', 'text/javascript']],
  ['/config.js', ['config.js', 'text/javascript']],
]);

const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end('Not found');
    return;
  }
  const [filename, type] = asset;
  try {
    const contents = await readFile(new URL(`./site/${filename}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
    response.end(contents);
  } catch {
    response.writeHead(500).end('Unable to serve this file');
  }
});

server.listen(Number(process.env.PREVIEW_PORT ?? 4173), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`);
});
