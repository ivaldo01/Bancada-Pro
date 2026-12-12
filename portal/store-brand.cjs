const maxLogoBytes = 96 * 1024;

function validStoreLogo(value) {
  return typeof value === 'string' && value.length <= Math.ceil(maxLogoBytes / 3) * 4
    && value.length % 4 === 0 && /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value);
}

function projectStoreBrand(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const logo = validStoreLogo(input?.logo) ? input.logo : '';
  return (name || logo) ? { name: name.slice(0, 80), logo } : null;
}

module.exports = { maxLogoBytes, validStoreLogo, projectStoreBrand };
