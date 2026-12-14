const portalAssets = [
  ['portal/logo-bancada.png', 'ui/logo-bancada.png', 'image/png'],
  ['portal/index.html', 'portal/index.html', 'text/html; charset=utf-8'],
  ['portal/portal.css', 'portal/portal.css', 'text/css; charset=utf-8'],
  ['portal/portal.js', 'portal/portal.js', 'text/javascript; charset=utf-8'],
];

for (const [family, file] of [
  ['@fontsource-variable/plus-jakarta-sans', 'plus-jakarta-sans-latin-wght-normal.woff2'],
  ['@fontsource/cinzel', 'cinzel-latin-400-normal.woff2'],
  ['@fontsource/jetbrains-mono', 'jetbrains-mono-latin-400-normal.woff2'],
]) {
  portalAssets.push([`portal/fonts/${file}`, `node_modules/${family}/files/${file}`, 'font/woff2']);
}

module.exports = { portalAssets };
