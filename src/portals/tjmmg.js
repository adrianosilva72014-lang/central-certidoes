'use strict';
// Tribunal de Justiça Militar de Minas Gerais — CENEG.
// Calibrado em 09/12/2026: Nome completo, CPF (máscara ###.###.###-##), Data de nascimento (dd/mm/yyyy),
// Nome completo da mãe, reCAPTCHA "Não sou um robô" (intervenção humana), botão "Emitir".
const { BasePortal } = require('./base');

module.exports = new BasePortal({
  id: 'tjmmg',
  nome: 'TJM-MG — Justiça Militar de Minas Gerais',
  orgao: 'Tribunal de Justiça Militar do Estado de Minas Gerais',
  url: 'https://restrito.tjmmg.jus.br/ceneg/#/emitir',
  urlValidacao: 'https://restrito.tjmmg.jus.br/ceneg/#/validar',
  emissao: 'imediata',
  tipos: [{ id: 'criminal', nome: 'Criminal (CENEG)' }],
  camposObrigatorios: ['nome', 'cpf', 'nascimento', 'mae'],
  campos: {
    nome: { seletor: 'input[placeholder="Nome completo"]' },
    cpf: { seletor: 'input[placeholder="###.###.###-##"]' },
    nascimento: { seletor: 'input[placeholder="dd/mm/yyyy"]' },
    mae: { seletor: 'input[placeholder="Nome completo da mãe"]' },
  },
  esperarPor: 'input[placeholder="Nome completo"]',
  botaoEnviar: /^emitir$/i,
});
