const { projectSnapshot } = require('./public-order.cjs');

const demoOrder = projectSnapshot({
  published: true,
  orderCode: 'OS-001042',
  device: 'Samsung Galaxy S23 Ultra',
  customerLabel: 'Carlos',
  receivedAt: '2026-12-09T14:32:00Z',
  dueDate: '2026-12-14',
  status: 'Em reparo',
  budget: {
    revision: '0123456789abcdef0123456789abcdef',
    items: [
      { description: 'Módulo de tela', kind: 'Peça', unitCents: 48000, quantity: 1 },
      { description: 'Troca e testes', kind: 'Mão de obra', unitCents: 20000, quantity: 1 },
    ],
  },
  timeline: [
    { status: 'Recebida', at: '2026-12-09T14:32:00Z' },
    { status: 'Em diagnóstico', at: '2026-12-09T16:15:00Z' },
    { status: 'Aguardando aprovação', at: '2026-12-10T12:30:00Z' },
    { status: 'Em reparo', at: '2026-12-11T13:10:00Z' },
  ],
  publicUpdate: {
    technician: 'Lucas',
    at: '2026-12-11T13:10:00Z',
    text: 'A troca do módulo de tela foi concluída. Agora estamos testando o toque e os sensores antes de liberar o aparelho.',
  },
});

module.exports = { demoOrder };
