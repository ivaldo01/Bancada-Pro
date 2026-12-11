const maxPublicPhotos = 5;
const maxPublicPhotoBytes = 150 * 1024;

function validPublicPhoto(data) {
  return typeof data === 'string'
    && data.length <= Math.ceil(maxPublicPhotoBytes / 3) * 4
    && data.length % 4 === 0
    && /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(data);
}

module.exports = { maxPublicPhotos, maxPublicPhotoBytes, validPublicPhoto };
