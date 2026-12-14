const { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } = require('node:fs');
const { basename, dirname, join, resolve } = require('node:path');

const root = join(__dirname, '..');
const { version, devDependencies } = require('../package.json');
const output = join(root, 'desktop-dist');
const { packages } = require('../package-lock.json');

async function packageDesktop() {
  const runtime = process.env.BANCADA_ELECTRON_DIST
    ? resolve(process.env.BANCADA_ELECTRON_DIST)
    : dirname(require('electron'));
  const installed = readFileSync(join(runtime, 'version'), 'utf8').trim().replace(/^v/, '');
  if (installed !== devDependencies.electron) throw new Error('A versão do Electron não corresponde ao package.json.');
  const windows = existsSync(join(runtime, 'electron.exe'));
  const original = windows ? 'electron.exe' : 'electron';
  if (!existsSync(join(runtime, original))) throw new Error('Distribuição do Electron incompatível.');
  const platform = windows ? 'Windows-x64' : 'Linux-x64';
  const destination = join(output, `Bancada-Pro-${version}-${platform}`);
  if (existsSync(destination)) throw new Error(`Já existe um pacote em ${destination}. Mova-o antes de gerar outro.`);

  mkdirSync(output, { recursive: true });
  const temporary = mkdtempSync(join(output, '.bancada-build-'));
  try {
    const bundle = join(temporary, 'bundle');
    cpSync(runtime, bundle, { recursive: true });
    const executable = join(bundle, windows ? 'Bancada Pro.exe' : 'Bancada Pro');
    renameSync(join(bundle, original), executable);
    if (windows) {
      const { rcedit } = await import('rcedit');
      await rcedit(executable, { icon: join(root, 'ui', 'icone-bancada.ico') });
    }
    rmSync(join(bundle, 'resources', 'default_app.asar'), { force: true });

    const application = join(bundle, 'resources', 'app');
    mkdirSync(application, { recursive: true });
    for (const name of ['package.json', 'package-lock.json', ...readdirSync(root).filter(name => name.endsWith('.cjs') && name !== 'preview.cjs')]) {
      copyFileSync(join(root, name), join(application, name));
    }
    for (const directory of ['ui', 'portal']) {
      const target = join(application, directory);
      mkdirSync(target);
      for (const name of readdirSync(join(root, directory)).filter(name => /\.(?:cjs|js|html|css|png)$/.test(name))) {
        copyFileSync(join(root, directory, name), join(target, name));
      }
    }

    for (const [name, dependency] of Object.entries(packages)) {
      if (!name || dependency.dev) continue;
      const source = join(root, name);
      if (!existsSync(source) && dependency.optional) continue;
      const target = join(application, name);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target, { recursive: true, filter: path => basename(path) !== 'node_modules' });
    }
    renameSync(bundle, destination);
    console.log(`Pacote disponível em ${destination}`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

packageDesktop().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
