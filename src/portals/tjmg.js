'use strict';
// TJMG — RUPE (Criação de Solicitação de Certidão, acesso público).
// Calibrado em 09/12/2026. Formulário JSF com ids fixos:
//   Certidão: Instância (1ª/2ª), Tipo (Normal, Vintenária…), Natureza (Cível/Criminal), Comarca (lista)
//   Dados da Certidão: Pessoa (Física/Jurídica), Nome (consulta por nome EXATAMENTE igual)
//   Solicitante: Nome, CPF, E-mail, Confirmação, Código de Verificação (enviado por e-mail ao clicar "Gerar Código")
//   reCAPTCHA "Não sou um robô" + botão "Salvar".
// A certidão é enviada depois ao e-mail do solicitante => status "Aguardando análise do órgão";
// quando chegar, o funcionário anexa o PDF no painel.
const { BasePortal, ErroPortal, DadosInsuficientes } = require('./base');
const repo = require('../repo');

const F = (id) => `[id="formCriacaoSolicitacaoCertidao:${id}"]`;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

class PortalTJMG extends BasePortal {
  faltantes(p) {
    const f = ['nome', 'comarca'].filter((c) => !p[c]);
    const s = repo.solicitanteTJMG();
    if (!s.nome || !s.cpf || !s.email) f.push('solicitante do TJMG (Portais → Solicitante TJMG)');
    return f;
  }

  async executar(ctx) {
    const { pessoa, tipo } = ctx;
    const sol = repo.solicitanteTJMG();
    if (!sol.nome || !sol.cpf || !sol.email) throw new DadosInsuficientes('Configure o solicitante do TJMG em Portais.', 'CONFIG_PENDENTE');
    await this.abrir(ctx);
    const page = ctx.page;
    ctx.etapa('preenchendo', 'Preenchendo formulário do RUPE');

    await page.locator(F('tipoInstanciaCertidao:0')).check();
    await page.locator(F('tipoCertidaoCertidao')).selectOption('NORMAL');
    await page.locator(F(`tipoNaturezaCertidao:${tipo === 'criminal' ? 1 : 0}`)).check();
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

    const comarca = page.locator(F('comarcaCertidao2'));
    const opcoes = await comarca.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    const alvo = opcoes.find((o) => norm(o.t) === norm(pessoa.comarca));
    if (!alvo) throw new ErroPortal(`Comarca "${pessoa.comarca}" não existe no TJMG. Corrija o cadastro (ex.: BELO HORIZONTE, CONTAGEM).`, { retentavel: false, codigo: 'DADOS_INSUFICIENTES' });
    await comarca.selectOption(alvo.v);

    await page.locator(F('tipoDocPesquisado:0')).check();      // Pessoa FÍSICA
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    // se aparecer campo de documento do pesquisado, preenche com o CPF
    const doc = page.locator('input[id*="Pesquisado" i]:not([id*="nome" i]):not([type="radio"]):visible').first();
    if (await doc.count()) await doc.fill(pessoa.cpf);
    await page.locator(F('nomePesquisado')).fill(pessoa.nome);

    await page.locator(F('nomeSolicitante')).fill(sol.nome);
    await page.locator(F('cpfSolicitante')).fill(String(sol.cpf).replace(/\D/g, ''));
    await page.locator(F('email')).fill(sol.email);
    await page.locator(F('confirmacaoEmail')).fill(sol.email);

    // Código de verificação enviado por e-mail: o funcionário lê o e-mail e digita no painel
    await page.locator(F('btnGerarCodigo')).click();
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    const r = await ctx.intervencao({ tipo: 'codigo_email', instrucao: `O TJMG enviou um código de verificação para ${sol.email}. Abra o e-mail e digite o código aqui.` });
    if (!r || !r.texto) throw new ErroPortal('Código de verificação não informado.');
    await page.locator(F('codigoVerificacao')).fill(r.texto);

    await this.tratarCaptcha(ctx, page);                        // "Não sou um robô"
    ctx.etapa('enviado', 'Enviando solicitação ao TJMG');
    const pdf = ctx.capturarPdf(20000);
    await page.locator('input[value="Salvar"]:visible').first().click();
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    const res = await this.interpretarResultado(ctx, pdf);
    if (res) return res;
    const capt = ctx.capturarPdf(ctx.timeoutHumanoMs);
    await ctx.intervencao({ tipo: 'navegador', motivo: 'RESULTADO_NAO_RECONHECIDO', instrucao: 'Confira a resposta do TJMG na tela. Se houver erro, corrija; depois clique em "Concluí".' });
    const p2 = await Promise.race([capt, new Promise((ok) => setTimeout(() => ok(null), 4000))]);
    if (p2) return { pdf: p2 };
    const texto = await this.lerTexto(page);
    const prot = ((texto.match(this.sinais.protocolo) || [])[1] || '').replace(/[.\-/]+$/, '');
    if (prot || this.sinais.posterior.test(texto)) return { status: 'aguardando_orgao', protocolo: prot || null, mensagem: `Solicitação registrada; a certidão será enviada para ${sol.email}.` };
    throw new ErroPortal('Não foi possível confirmar o registro da solicitação no TJMG.');
  }
}

module.exports = new PortalTJMG({
  id: 'tjmg',
  nome: 'TJMG — Tribunal de Justiça de Minas Gerais',
  orgao: 'Tribunal de Justiça do Estado de Minas Gerais',
  url: 'https://rupe.tjmg.jus.br/rupe/justica/publico/certidoes/criarSolicitacaoCertidao.rupe?solicitacaoPublica=true',
  urlValidacao: 'https://rupe.tjmg.jus.br/rupe/justica/publico/certidoes/validarCertidao.rupe',
  emissao: 'posterior',
  tipos: [
    { id: 'civel', nome: 'Cível' },
    { id: 'criminal', nome: 'Criminal' },
  ],
  camposObrigatorios: ['nome', 'comarca'],   // o TJMG pesquisa pelo nome EXATO + comarca
  botaoEnviar: /salvar/i,
});
