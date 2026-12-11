const { copyFile, mkdir } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { portalAssets } = require('../portal/assets.cjs');

const root = join(__dirname, '..');
Promise.all(portalAssets.map(async ([target, source]) => {
  const path = join(root, 'portal-dist', target);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(join(root, source), path);
})).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
