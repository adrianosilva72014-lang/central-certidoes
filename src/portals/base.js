'use strict';
/**
 * Motor genérico dos robôs. Cada portal descreve SEU fluxo (url, navegação, campos, botão,
 * sinais de resultado) e pode sobrescrever etapas. O motor:
 *  - preenche campos por rótulo/placeholder/name (resistente a mudanças de layout);
 *  - detecta CAPTCHA/antifraude e PARA, abrindo intervenção humana (nunca tenta burlar);
 *  - captura PDF por download, nova aba ou resposta HTTP application/pdf;
 *  - identifica protocolo, emissão posterior, indisponibilidade e erros.
 */

class ErroPortal extends Error { constructor(msg, { retentavel = true, status, codigo } = {}) { super(msg); this.retentavel = retentavel; this.statusFinal = status; this.codigo = codigo; } }
class PortalIndisponivel extends ErroPortal { constructor(msg, codigo) { super(msg || 'Portal indisponível no momento.', { retentavel: true, codigo: codigo || 'PORTAL_FORA_DO_AR' }); } }
class DadosInsuficientes extends ErroPortal { constructor(msg, codigo) { super(msg, { retentavel: false, codigo: codigo || 'DADOS_INSUFICIENTES' }); } }

const ROTULOS = {
  nome: [/^nome( completo)?\b(?!.*(m[aã]e|pai|social))/i, /nome do (requerente|interessado|pesquisado)/i, /^nome$/i],
  cpf: [/\bcpf\b/i, /cpf\/cnpj/i, /documento/i],
  rg: [/\brg\b/i, /identidade/i, /registro geral/i],
  rg_uf: [/uf.*(rg|identidade|emiss)/i, /[oó]rg[aã]o.*emissor/i],
  nascimento: [/nascimento/i, /data de nasc/i],
  mae: [/m[aã]e/i, /genitora/i, /filia[cç][aã]o.*1/i],
  pai: [/\bpai\b/i, /genitor\b/i, /filia[cç][aã]o.*2/i],
  titulo: [/t[ií]tulo/i, /inscri[cç][aã]o eleitoral/i],
  email: [/e-?mail/i],
  comarca: [/comarca/i],
  estado: [/^uf$/i, /estado/i],
};

const fmt = {
  data: (iso) => (iso ? iso.split('-').reverse().join('/') : ''),
  cpf: (c) => String(c || '').replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'),
};

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
// compara a opção com e sem acentos (portais variam na codificação)
const casa = (rx, texto) => { const t = String(texto || '').replace(/\s+/g, ' ').trim(); return rx.test(t.normalize('NFC')) || rx.test(semAcento(t)); };
function regexEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

class BasePortal {
  constructor(def) {
    Object.assign(this, {
      emissao: 'imediata',          // 'imediata' | 'posterior'
      tipos: [{ id: 'padrao', nome: 'Certidão' }],
      camposObrigatorios: ['nome', 'cpf'],
      camposOpcionais: [],
      navegacao: [],                // passos antes do formulário: { clicar: /texto/i } | { abrir: url }
      campos: {},                   // chave -> { rotulos?, formato?, seletor? }
      selecoes: [],                 // [{ rotulos:[/tipo/i], opcao: (tipo, pessoa) => /criminal/i }]
      botaoEnviar: /emitir|gerar|solicitar|pesquisar|consultar|enviar|confirmar/i,
      sinais: {},
      validadeDias: null,
      urlValidacao: null,
    }, def);
    this.sinais = {
      protocolo: /protocolo\s*(?:n[ºo°.]*)?\s*:?\s*([A-Z0-9][A-Z0-9.\-/]{3,40})/i,
      posterior: /(ser[aá] enviad[ao]|encaminhad[ao]).{0,60}(e-?mail)|em an[aá]lise|aguard(e|ar) (a )?an[aá]lise|solicita[cç][aã]o (registrada|recebida|efetuada)/i,
      indisponivel: /compare[cç]a|n[aã]o (foi|[eé]) poss[ií]vel (a )?emi(tir|ss[aã]o).{0,80}(internet|online|eletr[oô]nic)|dirija-se|atendimento presencial/i,
      dadosInvalidos: /(cpf|data|nome).{0,30}(inv[aá]lid|incorret|n[aã]o confere|diverg)/i,
      sucesso: /(gerad|emitid)[oa]s? com sucesso|certid[aã]o (foi )?(gerada|emitida)|atestado gerado/i,
      foraDoAr: /servi[cç]o (temporariamente )?indispon[ií]vel|manuten[cç][aã]o|503 service|bad gateway|gateway time-?out/i,
      ...(def.sinais || {}),
    };
  }

  /** Campos realmente necessários para este portal/tipo (seção 3: não exigir o desnecessário). */
  faltantes(pessoa) {
    const faltam = this.camposObrigatorios.filter((c) => !pessoa[c]);
    // pai: alguns portais aceitam "não consta"; o portal decide via camposObrigatorios
    return faltam;
  }

  // ------------------------ utilidades de página ------------------------
  async localizarCampo(page, chave) {
    const def = this.campos[chave] || {};
    if (def.seletor) { const l = page.locator(def.seletor).first(); if (await l.count()) return l; }
    const rotulos = def.rotulos || ROTULOS[chave] || [new RegExp(regexEscape(chave), 'i')];
    for (const r of rotulos) {
      for (const cand of [page.getByLabel(r), page.getByPlaceholder(r), page.getByRole('textbox', { name: r }), page.getByRole('combobox', { name: r })]) {
        const l = cand.first();
        try { if (await l.count() && await l.isVisible()) return l; } catch { /* continua */ }
      }
    }
    // fallback por atributos name/id/formcontrolname
    const nomes = def.atributos || { nome: ['nome', 'name'], cpf: ['cpf'], rg: ['rg', 'identidade'], nascimento: ['nasc', 'dtnasc', 'datanasc'], mae: ['mae', 'nomemae'], pai: ['pai', 'nomepai'], titulo: ['titulo', 'inscricao'], email: ['email'], comarca: ['comarca'], estado: ['uf', 'estado'] }[chave] || [chave];
    for (const n of nomes) {
      const l = page.locator(`input[name*="${n}" i], input[id*="${n}" i], input[formcontrolname*="${n}" i], select[name*="${n}" i], select[id*="${n}" i]`).first();
      if (await l.count() && await l.isVisible().catch(() => false)) return l;
    }
    return null;
  }

  async preencher(page, chave, valor) {
    const campo = await this.localizarCampo(page, chave);
    if (!campo) return false;
    const tag = await campo.evaluate((e) => e.tagName.toLowerCase());
    if (tag === 'select') { await this.selecionarOpcao(campo, new RegExp(regexEscape(valor), 'i')); return true; }
    if ((await campo.getAttribute('type')) === 'date') {   // <input type=date> exige aaaa-mm-dd
      const iso = String(valor).replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
      await campo.fill(iso); return true;
    }
    await campo.click({ timeout: 5000 }).catch(() => {});
    await campo.fill('');
    await campo.fill(String(valor)).catch(() => {});
    const atual = await campo.inputValue().catch(() => '');
    const so = (s) => String(s).replace(/\W/g, '').toUpperCase();
    if (so(atual) !== so(valor)) {   // campos com máscara: digitar caractere a caractere
      await campo.fill('');
      const s = String(valor);
      await campo.pressSequentially(/^[\d.\-/ ]+$/.test(s) ? s.replace(/\D/g, '') : s, { delay: 40 });
    }
    await campo.press('Tab').catch(() => {});
    return true;
  }

  async selecionarOpcao(select, regex) {
    const opcoes = await select.locator('option').allTextContents();
    const alvo = opcoes.find((o) => casa(regex, o));
    if (!alvo) throw new ErroPortal(`Opção não encontrada (${regex}). Disponíveis: ${opcoes.slice(0, 12).join(' | ')}`, { retentavel: false, codigo: 'OPCAO_NAO_ENCONTRADA' });
    await select.selectOption({ label: alvo.trim() });
  }

  async escolher(page, rotulos, regexOpcao) {
    const fim = Date.now() + 15000;
    for (;;) {
      try { return await this.escolherUmaVez(page, rotulos, regexOpcao); }
      catch (e) { if (Date.now() > fim) throw e; await page.waitForTimeout(1000); }
    }
  }

  async escolherUmaVez(page, rotulos, regexOpcao) {
    // select nativo
    for (const r of rotulos) {
      const s = page.getByLabel(r).first();
      if (await s.count() && (await s.evaluate((e) => e.tagName).catch(() => '')) === 'SELECT') return this.selecionarOpcao(s, regexOpcao);
    }
    // qualquer <select> visível que tenha a opção procurada
    for (const s of await page.locator('select').all()) {
      if (!(await s.isVisible().catch(() => false))) continue;
      const ops = await s.locator('option').allTextContents();
      if (ops.some((o) => casa(regexOpcao, o))) return this.selecionarOpcao(s, regexOpcao);
    }
    // radio / checkbox / botão / combobox de frameworks (Angular Material, PrimeNG etc.)
    for (const cand of [page.getByRole('radio', { name: regexOpcao }), page.getByLabel(regexOpcao)]) {
      const l = cand.first(); if (await l.count() && await l.isVisible().catch(() => false)) { await l.check({ force: true }).catch(() => l.click()); return; }
    }
    for (const r of rotulos) {
      for (const papel of ['combobox', 'listbox']) {
        const combo = page.getByRole(papel, { name: r }).first();
        if (await combo.count() && await combo.isVisible().catch(() => false)) {
          await combo.click(); await page.getByRole('option', { name: regexOpcao }).first().click(); return;
        }
      }
    }
    const btn = page.getByRole('button', { name: regexOpcao }).or(page.getByRole('link', { name: regexOpcao })).first();
    if (await btn.count()) { await btn.click(); return; }
    throw new ErroPortal(`Não encontrei a opção ${regexOpcao} no portal.`, { retentavel: false, codigo: 'OPCAO_NAO_ENCONTRADA' });
  }

  async fecharAvisos(page) {
    for (const r of [/rejeitar.*(n[aã]o necess|opcion|todos)/i, /^recusar/i, /^entendi/i, /^ok$/i, /^fechar$/i, /prosseguir/i]) {
      const b = page.getByRole('button', { name: r }).first();
      if (await b.count() && await b.isVisible().catch(() => false)) await b.click({ timeout: 2000 }).catch(() => {});
    }
  }

  /** Detecta CAPTCHA / desafio antifraude. Retorna { tipo, elemento? } ou null. */
  async detectarCaptcha(page) {
    if (this.captcha && this.captcha.imagem) {                // CAPTCHA de imagem mapeado na calibração
      const img = page.locator(this.captcha.imagem).first();
      if (await img.count() && await img.isVisible().catch(() => false)) return { tipo: 'captcha_imagem', elemento: img, entrada: page.locator(this.captcha.entrada).first() };
    }
    for (const w of await page.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]').all()) {
      if (!(await w.isVisible().catch(() => false))) continue;
      // selo do reCAPTCHA invisível (v3) não exige ação humana
      if (await w.evaluate((e) => !!e.closest('.grecaptcha-badge') || (e.tagName === 'IFRAME' && /size=invisible/.test(e.src))).catch(() => false)) continue;
      return { tipo: 'navegador' };
    }
    const img = page.locator('img[src*="captcha" i], img[id*="captcha" i], img[alt*="captcha" i], img[class*="captcha" i], canvas[id*="captcha" i]').first();
    const inp = page.locator('input[name*="captcha" i], input[id*="captcha" i], input[placeholder*="imagem" i], input[placeholder*="caracteres" i], input[placeholder*="texto apresentado" i], input[aria-label*="captcha" i]').first();
    if (await img.count() && await img.isVisible().catch(() => false)) return { tipo: 'captcha_imagem', elemento: img, entrada: (await inp.count()) ? inp : null };
    return null;
  }

  /** Para tudo e pede ajuda humana. NUNCA resolve CAPTCHA automaticamente. */
  async tratarCaptcha(ctx, page) {
    const c = await this.detectarCaptcha(page);
    if (!c) return false;
    if (c.tipo === 'navegador' && ctx.verificacaoHumanaFeita) return false; // já resolvido nesta sessão
    if (c.tipo === 'captcha_imagem' && c.entrada) {
      const resp = await ctx.intervencao({ tipo: 'captcha_imagem', instrucao: 'Digite os caracteres exibidos na imagem de verificação do portal.', elemento: c.elemento });
      if (resp && resp.texto) { await c.entrada.fill(resp.texto); }
      return true;
    }
    await ctx.intervencao({ tipo: 'navegador', instrucao: 'O portal exige verificação humana. Resolva o desafio na tela abaixo (clique/digite) e depois clique em "Concluí".' });
    ctx.verificacaoHumanaFeita = true;
    return true;
  }

  /** Texto da página INCLUINDO quadros internos (iframes) — portais como a PCMG mostram o resultado num quadro. */
  async lerTexto(page) {
    const partes = [];
    for (const f of page.frames()) {
      const t = await f.locator('body').innerText({ timeout: 3000 }).catch(() => '');
      if (t) partes.push(t);
    }
    return partes.join('\n');
  }

  /** Procura um elemento em todos os quadros da página; devolve o primeiro visível. */
  async acharEmQuadros(page, fabrica) {
    for (const f of page.frames()) {
      const l = fabrica(f).first();
      if (await l.count().catch(() => 0) && await l.isVisible().catch(() => false)) return l;
    }
    return null;
  }

  // ------------------------ fluxo padrão ------------------------
  async abrir(ctx) {
    const { page } = ctx;
    ctx.etapa('acessando', `Acessando ${this.nome}`);
    let resp;
    try { resp = await page.goto(ctx.urlInicial || this.url, { waitUntil: 'domcontentloaded', timeout: 45000 }); } catch (e) { ctx.passo('acesso', false, e.message.split('\n')[0]); throw new PortalIndisponivel(`Não foi possível acessar o portal: ${e.message.split('\n')[0]}`, /timeout/i.test(e.message) ? 'TIMEOUT' : 'PORTAL_FORA_DO_AR'); }
    ctx.passo('acesso', true, `HTTP ${resp ? resp.status() : '—'}`);
    if (resp && resp.status() >= 500) { ctx.passo('pagina_carregou', false, `HTTP ${resp.status()}`); throw new PortalIndisponivel(`Portal respondeu HTTP ${resp.status()}.`); }
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    if (this.sinais.foraDoAr.test(await this.lerTexto(page)) && !(await page.locator('input[type=text]:visible, input:not([type]):visible').count())) {
      ctx.passo('pagina_carregou', false, 'página de manutenção');
      throw new PortalIndisponivel('Portal em manutenção/indisponível no momento.', 'PORTAL_MANUTENCAO');
    }
    await this.fecharAvisos(page);
    for (const passo of (ctx.navegacao || this.navegacao)) {
      if (passo.abrir) { await page.goto(passo.abrir, { waitUntil: 'domcontentloaded' }); continue; }
      const alvo = page.getByRole('link', { name: passo.clicar }).or(page.getByRole('button', { name: passo.clicar })).or(page.getByText(passo.clicar)).first();
      await alvo.waitFor({ timeout: 20000 }).catch(() => { throw new ErroPortal(`Caminho de navegação mudou (não achei "${passo.clicar}").`, { retentavel: false, codigo: 'CAMPO_NAO_ENCONTRADO' }); });
      const novaAba = ctx.page.context().waitForEvent('page', { timeout: 4000 }).catch(() => null);
      await alvo.click();
      const aba = await novaAba;
      if (aba) { await aba.waitForLoadState('domcontentloaded'); ctx.page = aba; }
      await ctx.page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await this.fecharAvisos(ctx.page);
    }
    ctx.passo('pagina_carregou', true, await ctx.page.title().catch(() => ''));
  }

  valorCampo(chave, pessoa) {
    const def = this.campos[chave] || {};
    const v = pessoa[chave];
    if (def.formato) return def.formato(v, pessoa);
    if (chave === 'nascimento') return fmt.data(v);
    return v;
  }

  async preencherFormulario(ctx) {
    const { pessoa, tipo } = ctx;
    const page = ctx.page;
    ctx.etapa('preenchendo', 'Preenchendo formulário');
    if (this.esperarPor) {
      const alvo = page.locator(this.esperarPor).first();
      const apareceu = await alvo.waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
      if (!apareceu) {
        // Não falha às cegas: mostra a tela ao vivo para o funcionário ver o que o portal exibiu
        await ctx.intervencao({ tipo: 'navegador', motivo: 'FORMULARIO_NAO_CARREGOU', instrucao: 'O formulário do portal não apareceu. Veja a tela: se houver verificação ou aviso, resolva/feche; quando o formulário aparecer, clique em "Concluí".' });
        const depois = await alvo.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false);
        if (!depois) { ctx.passo('pagina_carregou', false, 'formulário não apareceu'); throw new PortalIndisponivel('O portal não exibiu o formulário (pode estar bloqueando ou fora do ar).', 'FORMULARIO_NAO_CARREGOU'); }
      }
    }
    for (const s of this.selecoes) {
      const rx = typeof s.opcao === 'function' ? s.opcao(tipo, pessoa) : s.opcao;
      if (rx) await this.escolher(page, s.rotulos, rx);
    }
    const chaves = [...this.camposObrigatorios, ...this.camposOpcionais];
    const feitos = [];
    for (const chave of chaves) {
      const valor = this.valorCampo(chave, pessoa);
      if (!valor) continue;
      const ok = await this.preencher(page, chave, valor);
      if (ok) feitos.push(chave);
      if (!ok && this.camposObrigatorios.includes(chave)) ctx.passo('campos_preenchidos', false, `não achou: ${chave}`);
      if (!ok && this.camposObrigatorios.includes(chave)) throw new ErroPortal(`Campo "${chave}" não localizado no portal (layout mudou).`, { retentavel: false, codigo: 'CAMPO_NAO_ENCONTRADO' });
    }
    ctx._feitos = feitos;
  }

  async enviar(ctx) {
    ctx.passo('campos_preenchidos', true, (ctx._feitos || []).join(', '));
    const page = ctx.page;
    await this.tratarCaptcha(ctx, page);
    ctx.etapa('enviado', 'Enviando solicitação');
    const botao = page.getByRole('button', { name: this.botaoEnviar }).or(page.locator('input[type=submit]')).first();
    if (!(await botao.count())) { ctx.passo('enviado', false, 'botão não encontrado'); throw new ErroPortal('Botão de envio não encontrado.', { retentavel: false, codigo: 'BOTAO_NAO_ENCONTRADO' }); }
    const pdf = ctx.capturarPdf(45000);
    await botao.click();
    ctx.passo('enviado', true, 'formulário enviado');
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    // CAPTCHA recusado ou exibido só após o clique: pede ajuda de novo (no máx. 2 vezes),
    // mas só se nenhum PDF chegou — senão reenviaríamos a solicitação.
    const ESPERA = Symbol('espera');
    for (let i = 0; i < 2; i++) {
      const rapido = await Promise.race([pdf, new Promise((r) => setTimeout(() => r(ESPERA), 4000))]);
      if (rapido !== ESPERA) return Promise.resolve(rapido);
      // Resultado já na tela (ex.: PCMG mostra "gerado com sucesso" e mantém o formulário com CAPTCHA novo):
      // NÃO pedir verificação de novo — seguir para baixar o documento.
      if (await this.temResultado(page)) break;
      if (!(await this.detectarCaptcha(page))) break;
      ctx.verificacaoHumanaFeita = false;
      await this.tratarCaptcha(ctx, page);
      const b2 = page.getByRole('button', { name: this.botaoEnviar }).first();
      if (await b2.count() && await b2.isVisible().catch(() => false)) await b2.click().catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    }
    return pdf;
  }

  /** A página já mostra o resultado do pedido? */
  async temResultado(page) {
    const t = await this.lerTexto(page);
    if (this.sinais.sucesso.test(t) || this.sinais.protocolo.test(t) || this.sinais.posterior.test(t) || this.sinais.indisponivel.test(t) || this.sinais.dadosInvalidos.test(t)) return true;
    return !!(await this.acharEmQuadros(page, (f) => f.locator('iframe[src*=".pdf" i], embed[type="application/pdf"], object[type="application/pdf"], a[href*=".pdf" i], a:text-is("Download"), a:text-is("Baixar")')));
  }

  /** Depois do envio: tenta botão de download/impressão, lê sinais da página. */
  async interpretarResultado(ctx, pdfPromise) {
    const page = ctx.page;
    let pdf = await Promise.race([pdfPromise, new Promise((r) => setTimeout(() => r(null), 8000))]);
    if (!pdf) {
      const baixar = await this.acharEmQuadros(page, (f) => f.getByRole('link', { name: /^\s*(baixar|download)/i })
        .or(f.getByRole('button', { name: /baixar|download|imprimir|visualizar|gerar pdf|emitir certid/i }))
        .or(f.getByRole('link', { name: /baixar|download|imprimir|visualizar|pdf/i })));
      if (baixar) {
        const p2 = ctx.capturarPdf(30000); await baixar.click().catch(() => {}); pdf = await p2;
      } else pdf = await pdfPromise;
    }
    const texto = await this.lerTexto(ctx.page);
    const protocolo = ((texto.match(this.sinais.protocolo) || [])[1] || '').replace(/[.\-/]+$/, '') || null;
    if (!pdf) pdf = await this.pdfDaPagina(ctx.page, texto);
    if (pdf) { ctx.passo('dados_aceitos', true); ctx.passo('retorno_orgao', true, pdf.nome === 'certidao-tela.pdf' ? 'certidão exibida na tela' : 'arquivo PDF recebido'); return { pdf, protocolo }; }
    if (this.sinais.foraDoAr.test(texto)) throw new PortalIndisponivel('Portal informou indisponibilidade/manutenção.', 'PORTAL_MANUTENCAO');
    if (this.sinais.dadosInvalidos.test(texto)) { ctx.passo && ctx.passo('dados_aceitos', false, (texto.match(this.sinais.dadosInvalidos) || [''])[0]); throw new ErroPortal(`Portal recusou os dados: "${(texto.match(this.sinais.dadosInvalidos) || [''])[0]}". Revise o cadastro.`, { retentavel: false, codigo: 'DADOS_RECUSADOS' }); }
    if (this.sinais.indisponivel.test(texto)) ctx.passo('retorno_orgao', true, 'órgão orienta atendimento presencial');
    if (protocolo || this.sinais.posterior.test(texto)) { ctx.passo('dados_aceitos', true); ctx.passo('retorno_orgao', true, protocolo ? `protocolo ${protocolo}` : 'pedido registrado'); }
    if (this.sinais.indisponivel.test(texto)) return { status: 'indisponivel', mensagem: 'Emissão online não disponível para este caso — o órgão orienta atendimento presencial/solicitação formal.', protocolo };
    if (protocolo || this.sinais.posterior.test(texto)) return { status: 'aguardando_orgao', protocolo, mensagem: 'Solicitação registrada; o órgão emitirá posteriormente.' };
    ctx.passo('retorno_orgao', false, 'resposta não reconhecida: ' + texto.replace(/\s+/g, ' ').slice(0, 160));
    return null; // não reconhecido
  }

  /** Se a certidão oficial aparece na tela (HTML) e não há arquivo, salva a própria página em PDF. */
  async pdfDaPagina(page, texto) {
    const t = texto || await this.lerTexto(page);
    const pareceCertidao = /certid[aã]o|atestado/i.test(t) && /(nada consta|n[aã]o consta|negativ|positiv|constam|quite)/i.test(t) && /\d{3}\.?\d{3}\.?\d{3}-?\d{2}|c[oó]digo de (valida|autentic|verifica)/i.test(t);
    if (!pareceCertidao) return null;
    try { return { buf: await page.pdf({ format: 'A4', printBackground: true }), nome: 'certidao-tela.pdf' }; } catch { return null; }
  }

  /** Ponto de entrada chamado pelo orquestrador. */
  async executar(ctx) {
    await this.abrir(ctx);
    // Desafio bloqueando a página inteira (antes do formulário)? Pede ajuda já.
    if (!(await ctx.page.locator('input:visible, select:visible').count())) await this.tratarCaptcha(ctx, ctx.page);
    await this.preencherFormulario(ctx);
    const pdfPromise = await this.enviar(ctx);
    const r = await this.interpretarResultado(ctx, pdfPromise);
    if (r) return r;
    // Resultado não reconhecido: humano conclui na tela; qualquer PDF baixado é capturado.
    const capt = ctx.capturarPdf(ctx.timeoutHumanoMs);
    await ctx.intervencao({ tipo: 'navegador', motivo: 'RESULTADO_NAO_RECONHECIDO', instrucao: 'O robô não reconheceu a resposta do portal. Confira a tela, conclua a emissão (ex.: clique em imprimir/baixar) e clique em "Concluí".' });
    const pdf = await Promise.race([capt, new Promise((r2) => setTimeout(() => r2(null), 5000))]) || await this.pdfDaPagina(ctx.page);
    if (pdf) return { pdf };
    const texto = await this.lerTexto(ctx.page);
    const protocolo = ((texto.match(this.sinais.protocolo) || [])[1] || '').replace(/[.\-/]+$/, '');
    if (protocolo) return { status: 'aguardando_orgao', protocolo };
    throw new ErroPortal('Sem PDF ou protocolo após a intervenção.', { retentavel: true, codigo: 'RESULTADO_NAO_RECONHECIDO' });
  }

  /** Consulta de solicitações com emissão posterior (opcional por portal). */
  async consultar(/* ctx */) { return null; }
}

module.exports = { BasePortal, ErroPortal, PortalIndisponivel, DadosInsuficientes, fmt, ROTULOS };
