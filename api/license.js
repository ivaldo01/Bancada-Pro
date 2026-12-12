const { createLicenseHandler } = require('../portal/license.cjs');

module.exports = createLicenseHandler(process.env);
