'use strict';
// Polícia Civil de Minas Gerais — Atestado de Antecedentes.
// Calibrado em 09/12/2026: o formulário fica na própria página oficial.
// Campos: "Número da carteira de identidade" (CPF para quem tem a nova CIN; RG antigo para os demais),
// Data de Nascimento (campo de data), Nome Completo, Filiação (Pai ou Mãe),
// CAPTCHA de IMAGEM (intervenção humana: o funcionário digita o texto), botão "Obter Atestado".
// Quando há registros, a PCMG orienta atendimento presencial => status "Indisponível".
const { BasePortal } = require('./base');

module.exports = new BasePortal({
  id: 'pcmg',
  nome: 'Polícia Civil de MG — Atestado de Antecedentes',
  orgao: 'Polícia Civil do Estado de Minas Gerais',
  url: 'https://www.policiacivil.mg.gov.br/pagina/emissao-atestado',
  urlValidacao: 'https://www.policiacivil.mg.gov.br/pagina/emissao-atestado',
  emissao: 'imediata',
  tipos: [{ id: 'antecedentes', nome: 'Atestado de antecedentes' }],
  camposObrigatorios: ['cpf', 'nascimento', 'nome', 'mae'],
  campos: {
    // RG antigo (se cadastrado) tem prioridade; sem RG, usa o CPF (nova CIN)
    cpf: { seletor: 'input#cpf', formato: (v, p) => (p.rg ? String(p.rg).replace(/\D/g, '') : v) },
    nascimento: { seletor: 'input#dataNascimento' },
    nome: { seletor: 'input#nomeCompleto' },
    mae: { seletor: 'input#nomeFiliacao' },
  },
  captcha: { imagem: 'img[src*="atestado/imc"]', entrada: 'input#sg' },
  botaoEnviar: /obter atestado/i,
  validadeDias: 90,
});
