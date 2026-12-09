'use strict';
// Tribunal Superior Eleitoral — Autoatendimento Eleitoral.
// Calibrado em 09/12/2026: cada certidão tem rota própria e abre uma janela "Autenticação" com:
// Nome do eleitor, Número do título eleitoral ou CPF, Data de nascimento (dia/mês/ano),
// Opção de filiação (select), Nome da mãe, Nome do pai, botão "Entrar".
// A tela seguinte (emissão) pode exigir verificação humana — o robô abre intervenção se precisar.
const { BasePortal } = require('./base');

const BASE = 'https://www.tse.jus.br/servicos-eleitorais/autoatendimento-eleitoral';
const ROTAS = { quitacao: '#/certidoes-eleitor/certidao-quitacao-eleitoral', crimes: '#/certidoes-eleitor/certidao-crimes-eleitorais' };

class PortalTSE extends BasePortal {
  async executar(ctx) {
    ctx.urlInicial = BASE + ROTAS[ctx.tipo];
    return super.executar(ctx);
  }
}

module.exports = new PortalTSE({
  id: 'tse',
  nome: 'TSE — Tribunal Superior Eleitoral',
  orgao: 'Tribunal Superior Eleitoral',
  url: BASE,
  urlValidacao: BASE + '#/certidoes-eleitor/validacao',
  emissao: 'imediata',
  tipos: [
    { id: 'quitacao', nome: 'Quitação eleitoral' },
    { id: 'crimes', nome: 'Crimes eleitorais' },
  ],
  camposObrigatorios: ['nome', 'titulo', 'nascimento', 'mae'],
  camposOpcionais: ['pai'],
  selecoes: [
    { rotulos: [/filia[cç][aã]o/i], opcao: (_t, p) => (p.pai ? /^NOME DE M[AÃ]E E NOME DE PAI$/i : /^APENAS NOME DE M[AÃ]E$/i) },
  ],
  campos: {
    nome: { seletor: 'input[placeholder="Nome do eleitor"]' },
    // aceita título OU CPF: usa o título se houver, senão o CPF
    titulo: { seletor: 'input[placeholder*="título eleitoral ou CPF" i]', formato: (v, p) => v || p.cpf },
    nascimento: { seletor: 'input[placeholder*="Data de nascimento" i]' },
    mae: { seletor: 'input[placeholder="Nome da mãe"]' },
    pai: { seletor: 'input[placeholder="Nome do pai"]' },
  },
  // Em modo invisível o TSE não exibe a janela de autenticação; com o Chrome visível ela abre
  // normalmente (verificado no navegador do usuário em 09/12/2026).
  navegadorVisivel: true,
  esperarPor: 'input[placeholder="Nome do eleitor"]',   // a janela de autenticação abre alguns segundos depois
  botaoEnviar: /^entrar$/i,
  validadeDias: 30,
});
// "titulo" é obrigatório no formulário, mas o CPF serve no lugar: nunca falta.
module.exports.faltantes = function (p) { return ['nome', 'nascimento', 'mae'].filter((c) => !p[c]); };
