const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const assets = new Map([
  ['/', ['ui/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['ui/styles.css', 'text/css; charset=utf-8']],
  ['/intake-checklist.js', ['ui/intake-checklist.js', 'text/javascript; charset=utf-8']],
  ['/service-desk.js', ['ui/service-desk.js', 'text/javascript; charset=utf-8']],
  ['/kanban.js', ['ui/kanban.js', 'text/javascript; charset=utf-8']],
  ['/dashboard.js', ['ui/dashboard.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['ui/app.js', 'text/javascript; charset=utf-8']],
]);

for (const [family, file] of [
  ['@fontsource-variable/plus-jakarta-sans', 'plus-jakarta-sans-latin-wght-normal.woff2'],
  ['@fontsource/cinzel', 'cinzel-latin-400-normal.woff2'],
  ['@fontsource/jetbrains-mono', 'jetbrains-mono-latin-400-normal.woff2'],
]) {
  const path = `node_modules/${family}/files/${file}`;
  assets.set(`/${path}`, [path, 'font/woff2']);
}

const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const asset = assets.get(request.url.split('?')[0]);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }

  const [path, contentType] = asset;
  try {
    const body = await readFile(join(__dirname, path));
    response.writeHead(200, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, process.env.HOST ?? '127.0.0.1', () => {
  console.log(`Prévia do Bancada Pro na porta ${server.address().port}`);
});
