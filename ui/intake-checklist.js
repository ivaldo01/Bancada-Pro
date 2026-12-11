const intakeGroups = [
  {
    label: 'Condição do aparelho',
    items: [
      { value: 'Tela íntegra', label: 'Tela íntegra' },
      { value: 'Carcaça conferida', label: 'Carcaça' },
      { value: 'Bateria conferida', label: 'Bateria' },
      { value: 'Câmeras conferidas', label: 'Câmeras' },
      { value: 'Conector conferido', label: 'Conector' },
      { value: 'Botões conferidos', label: 'Botões' },
    ],
  },
  {
    label: 'Conferências adicionais',
    items: [
      { value: 'Liga', label: 'Liga' },
      { value: 'Carregador recebido', label: 'Carregador recebido' },
      { value: 'Chip/cartão removido', label: 'Chip/cartão removido' },
    ],
  },
];

if (typeof module !== 'undefined') module.exports = { intakeGroups };
