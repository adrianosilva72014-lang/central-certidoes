'use strict';
// TRF6 — Certidões da Justiça Federal da 6ª Região (MG).
// certidao.trf6.jus.br e sistemas.trf6.jus.br/certidao/#/solicitacao são o MESMO fluxo (uma integração).
// Calibrado em 09/12/2026: tipo (Cível | Criminal | Para fins eleitorais), órgão (lista), CPF/CNPJ, CPF,
// botão "Emitir Certidão". Usa reCAPTCHA invisível (selo no canto) — normalmente sem ação humana;
// se o Google pedir desafio, o robô abre intervenção.
const { BasePortal } = require('./base');

module.exports = new BasePortal({
  id: 'trf6',
  nome: 'TRF6 — Justiça Federal da 6ª Região',
  orgao: 'Tribunal Regional Federal da 6ª Região',
  url: 'https://sistemas.trf6.jus.br/certidao/#/solicitacao',
  urlEntrada: 'https://certidao.trf6.jus.br/',
  urlValidacao: 'https://sistemas.trf6.jus.br/certidao/#/validacao',
  emissao: 'imediata',
  tipos: [
    { id: 'civel', nome: 'Cível' },
    { id: 'criminal', nome: 'Criminal' },
  ],
  camposObrigatorios: ['cpf'],          // o TRF6 pede só o CPF
  selecoes: [
    { rotulos: [/tipo de certid/i], opcao: (tipo) => (tipo === 'civel' ? /^c[ií]vel$/i : /^criminal$/i) },
    // "Regionalizada (1º e 2º Graus)" abrange Seção Judiciária de MG e o Tribunal
    { rotulos: [/selecionar um [oó]rg[aã]o/i, /[oó]rg[aã]o/i], opcao: /regionalizada/i },
  ],
  campos: {
    cpf: { seletor: 'input[formcontrolname*="cpf" i], input[name*="cpf" i], input[id*="cpf" i], mat-form-field:has-text("CPF") input[type="text"]' },
  },
  botaoEnviar: /emitir certid/i,
  validadeDias: 30,
});
