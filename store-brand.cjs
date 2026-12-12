const { validStoreLogo, projectStoreBrand } = require('./portal/store-brand.cjs');

function createStoreBrand(database, normalizeLogo) {
  const read = database.prepare("SELECT value FROM app_settings WHERE key = 'store_brand'");
  const write = database.prepare(`
    INSERT INTO app_settings (key, value) VALUES ('store_brand', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  function get() {
    const row = read.get();
    return row ? projectStoreBrand(JSON.parse(row.value)) : null;
  }

  function save(input) {
    if (typeof input?.name !== 'string' || input.name.trim().length > 80) {
      throw new Error('Informe um nome de loja de até 80 caracteres.');
    }
    let logo = input.removeLogo === true ? '' : get()?.logo ?? '';
    if (input.image !== undefined) {
      if (!(input.image instanceof ArrayBuffer) || !input.image.byteLength || input.image.byteLength > 2 * 1024 * 1024) {
        throw new Error('Selecione um PNG ou JPEG de até 2 MB.');
      }
      logo = normalizeLogo(Buffer.from(input.image));
      if (!validStoreLogo(logo)) throw new Error('Não foi possível preparar o logotipo.');
    }
    const brand = projectStoreBrand({ name: input.name, logo });
    write.run(JSON.stringify(brand));
    return brand;
  }

  return { get, save };
}

module.exports = { createStoreBrand };
