'use strict';
// Superior Tribunal Militar — CENEG (Certidão Negativa da Justiça Militar da União).
// Em 09/12/2026 o portal estava em "Manutenção Programada": o robô reconhece a mensagem,
// marca "Necessita nova tentativa" e tenta de novo sozinho mais tarde.
// Campos presumidos (mesmo sistema CENEG do TJM-MG); confirmar com `npm run calibrar -- stm` quando voltar.
const { BasePortal } = require('./base');

module.exports = new BasePortal({
  id: 'stm',
  nome: 'Justiça Militar da União (STM)',
  orgao: 'Superior Tribunal Militar',
  url: 'https://www2.stm.jus.br/ceneg_internet/emitir/index.php',
  urlValidacao: 'https://www2.stm.jus.br/ceneg_internet/validar/index.php',
  emissao: 'imediata',
  tipos: [{ id: 'criminal', nome: 'Criminal (CENEG)' }],
  camposObrigatorios: ['nome', 'cpf', 'nascimento', 'mae'],
  botaoEnviar: /emitir|gerar|pesquisar/i,
  sinais: { foraDoAr: /manuten[cç][aã]o|servi[cç]o (temporariamente )?indispon[ií]vel|temporariamente indispon/i },
});
