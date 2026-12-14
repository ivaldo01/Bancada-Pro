const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { portalAssets } = require('./portal/assets.cjs');
const { demoOrder } = require('./portal/demo.cjs');

const assets = new Map([
  ['/', ['ui/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['ui/styles.css', 'text/css; charset=utf-8']],
  ['/intake-checklist.js', ['ui/intake-checklist.js', 'text/javascript; charset=utf-8']],
  ['/order-budget.js', ['ui/order-budget.js', 'text/javascript; charset=utf-8']],
  ['/service-desk.js', ['ui/service-desk.js', 'text/javascript; charset=utf-8']],
  ['/kanban.js', ['ui/kanban.js', 'text/javascript; charset=utf-8']],
  ['/dashboard.js', ['ui/dashboard.js', 'text/javascript; charset=utf-8']],
  ['/inventory.js', ['ui/inventory.js', 'text/javascript; charset=utf-8']],
  ['/finance.js', ['ui/finance.js', 'text/javascript; charset=utf-8']],
  ['/warranty.js', ['ui/warranty.js', 'text/javascript; charset=utf-8']],
  ['/repair-knowledge.js', ['ui/repair-knowledge.js', 'text/javascript; charset=utf-8']],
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

for (const name of ['logo-bancada.png', 'arte-login.png']) {
  assets.set(`/${name}`, [`ui/${name}`, 'image/png']);
}

for (const [target, source, type] of portalAssets) {
  assets.set(`/${target}`, [source, type]);
}

const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/api/public-order') {
    const valid = url.searchParams.get('token') === 'demo';
    const data = valid ? { order: demoOrder, example: true } : { error: 'not_found' };
    response.writeHead(valid ? 200 : 404, {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    }).end(request.method === 'HEAD' ? undefined : JSON.stringify(data));
    return;
  }

  const path = /^\/os\/[^/]+\/?$/.test(url.pathname) ? '/portal/index.html' : url.pathname;
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }

  const [source, contentType] = asset;
  try {
    const body = await readFile(join(__dirname, source));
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
