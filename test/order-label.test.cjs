const assert = require('node:assert/strict');
const { test } = require('node:test');
const QRCode = require('qrcode');
const { labelCode, readLabelOrderId, renderOrderLabel } = require('../order-label.cjs');

test('reconhece o QR de bancada e o número digitado sem aceitar links externos', () => {
  assert.equal(labelCode(123), 'OS-000123');
  assert.equal(readLabelOrderId('BANCADA-PRO:OS-000123\r\n'), 123);
  assert.equal(readLabelOrderId('os-000123'), 123);
  assert.equal(readLabelOrderId('123'), 123);
  for (const value of ['https://example.test/os/123', '0', '9007199254740992', 'BANCADA-PRO:123', null]) {
    assert.throws(() => readLabelOrderId(value), /Leia uma etiqueta/);
  }
});

test('gera etiqueta com QR interno e trata os campos do cliente como texto', async () => {
  const html = await renderOrderLabel({ id: 123, customer: '<script>', model: 'A & B', due_date: '2026-12-25' });
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /A &amp; B/);
  assert.match(html, /25\/12\/2026/);
  assert.doesNotMatch(html, /<script>/);
  const expected = await QRCode.toDataURL('BANCADA-PRO:OS-000123', { margin: 4, scale: 8, errorCorrectionLevel: 'M' });
  assert.ok(html.includes(expected));
});
