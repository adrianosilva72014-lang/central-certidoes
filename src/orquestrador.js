'use strict';
/**
 * Orquestrador de tarefas:
 *  - "Buscar todas": cria uma tarefa por portal/tipo, SEM duplicar tarefas ativas ou certidões válidas;
 *  - executa robôs em paralelo (limite configurável), cada um em contexto de navegador isolado;
 *  - intervenção humana (CAPTCHA/antifraude) com tela ao vivo, clique e digitação remotos;
 *  - retomada após queda do servidor sem reenviar solicitações já feitas;
 *  - novas tentativas com backoff e consulta periódica de emissões posteriores.
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const db = require('./db');
const repo = require('./repo');
const config = require('./config');
const registro = require('./portals');
const { ErroPortal, PortalIndisponivel, BasePortal } = require('./portals/base');
const temConsulta = (p) => !!p && p.consultar !== BasePortal.prototype.consultar;
const { analisarPdf } = require('./classificador');
const diag = require('./diagnostico');
const codigoFalta = (falta) => (falta.some((f) => /solicitante/i.test(f)) ? 'CONFIG_PENDENTE' : 'DADOS_INSUFICIENTES');
const { FINAIS } = require('./status');

const eventos = new EventEmitter();
eventos.setMaxListeners(200);

class IntervencaoExpirada extends Error {}
class IntervencaoCancelada extends Error {}

const fila = [];
const naFila = new Set();
let ativos = 0;
let navegador = null;
const intervencoesAtivas = new Map(); // id -> { page, resolve, reject, tarefaId }

function emitir(tipo, dados) { eventos.emit('evento', { tipo, ...dados, em: Date.now() }); }

function setStatus(id, status, extra = {}, msg) {
  repo.atualizarTarefa(id, { status, ...extra }, msg);
  const t = repo.tarefa(id);
  emitir('tarefa', { id, pessoa_id: t.pessoa_id, portal: t.portal, status, mensagem: extra.mensagem || msg || null });
  verificarLote(t);
}

function verificarLote(t) {
  if (!t.lote_id) return;
  // "concluída" só quando nada mais depende de alguém agir agora
  const r = db.prepare(`SELECT COUNT(*) total, SUM(status IN ('emitida','positiva','negativa','indisponivel','erro','nova_tentativa','aguardando_orgao')) parados FROM tarefas WHERE lote_id=?`).get(t.lote_id);
  const lote = db.prepare('SELECT * FROM lotes WHERE id=?').get(t.lote_id);
  if (r.total && r.total === r.parados && !lote.notificado) {
    db.prepare('UPDATE lotes SET notificado=1 WHERE id=?').run(t.lote_id);
    const c = db.prepare(`SELECT SUM(status IN ('emitida','positiva','negativa')) ok, SUM(status='aguardando_intervencao') hum, SUM(status IN ('erro','nova_tentativa')) err FROM tarefas WHERE lote_id=?`).get(t.lote_id);
    const p = repo.lerPessoa(t.pessoa_id);
    emitir('notificacao', { pessoa_id: t.pessoa_id, titulo: 'Busca concluída', texto: `${p ? p.nome : 'Pessoa'}: ${c.ok || 0} emitida(s), ${c.hum || 0} aguardando você, ${c.err || 0} com erro.` });
  }
}
try { db.exec('ALTER TABLE lotes ADD COLUMN notificado INTEGER NOT NULL DEFAULT 0'); } catch { /* já existe */ }

// --------------------------------------------------------------------------
// Criação de tarefas (sem duplicar)
// --------------------------------------------------------------------------
function buscarTodas(pessoaId, usuarioId, filtroPortais) {
  const pessoa = repo.lerPessoa(pessoaId);
  if (!pessoa) throw Object.assign(new Error('Pessoa não encontrada'), { status: 404 });
  const lote = db.prepare('INSERT INTO lotes (pessoa_id, criado_por) VALUES (?,?)').run(pessoaId, usuarioId || null).lastInsertRowid;
  const resumo = { lote, criadas: 0, reaproveitadas: 0, validas: 0, sem_dados: [] };
  for (const portal of registro.listar()) {
    if (filtroPortais && filtroPortais.length && !filtroPortais.includes(portal.id)) continue;
    for (const tipo of portal.tipos) {
      const ultima = db.prepare('SELECT * FROM tarefas WHERE pessoa_id=? AND portal=? AND tipo=? ORDER BY id DESC LIMIT 1').get(pessoaId, portal.id, tipo.id);
      if (ultima && !FINAIS.includes(ultima.status)) {           // tarefa ativa: reaproveita, nunca duplica
        db.prepare('UPDATE tarefas SET lote_id=? WHERE id=?').run(lote, ultima.id);
        if (['erro', 'nova_tentativa', 'aguardando_solicitacao'].includes(ultima.status)) enfileirar(ultima.id);
        resumo.reaproveitadas++; continue;
      }
      if (ultima && FINAIS.includes(ultima.status) && ultima.status !== 'indisponivel' && ultima.validade_ate && ultima.validade_ate >= new Date().toISOString().slice(0, 10)) {
        resumo.validas++; continue;                                 // certidão ainda válida: não pede outra
      }
      const falta = registro.faltantes(portal, pessoa);
      const id = db.prepare('INSERT INTO tarefas (pessoa_id, lote_id, portal, tipo) VALUES (?,?,?,?)').run(pessoaId, lote, portal.id, tipo.id).lastInsertRowid;
      repo.atualizarTarefa(id, {}, 'Tarefa criada');
      if (falta.length) {
        setStatus(id, 'erro', { erro: `Dados insuficientes: ${falta.join(', ')}`, mensagem: `Complete: ${falta.join(', ')}`, codigo_falha: codigoFalta(falta) });
        resumo.sem_dados.push(`${portal.nome} (${tipo.nome})`);
      } else { enfileirar(id); }
      resumo.criadas++;
    }
  }
  return resumo;
}

function enfileirar(id, atrasoMs = 0) {
  if (naFila.has(id)) return;
  naFila.add(id);
  const entrar = () => { fila.push(id); bombear(); };
  if (atrasoMs) setTimeout(entrar, atrasoMs).unref(); else entrar();
}

function tentarNovamente(id, opts = {}) {
  const t = repo.tarefa(id);
  if (!t) throw Object.assign(new Error('Tarefa não encontrada'), { status: 404 });
  if (FINAIS.includes(t.status) && !opts.forcar) throw Object.assign(new Error('Certidão já concluída.'), { status: 409 });
  const iv = db.prepare("SELECT id FROM intervencoes WHERE tarefa_id=? AND status='aberta'").get(id);
  if (iv && intervencoesAtivas.has(iv.id)) throw Object.assign(new Error('Esta tarefa está aguardando você na Central de Intervenções.'), { status: 409 });
  if (iv) db.prepare("UPDATE intervencoes SET status='expirada', resolvida_em=datetime('now') WHERE id=?").run(iv.id);
  if (FINAIS.includes(t.status)) repo.atualizarTarefa(id, { status: 'aguardando_solicitacao', protocolo: null, etapa: null }, 'Nova emissão solicitada');
  else repo.atualizarTarefa(id, { status: t.status === 'aguardando_orgao' ? t.status : 'aguardando_solicitacao' }, 'Nova tentativa solicitada');
  emitir('tarefa', { id, pessoa_id: t.pessoa_id, status: repo.tarefa(id).status });
  enfileirar(id);
}

function tentarPendencias() {
  const ids = db.prepare(`SELECT id FROM tarefas WHERE status IN ('erro','nova_tentativa','aguardando_solicitacao','solicitada','aguardando_orgao')`).all().map((r) => r.id);
  let n = 0;
  for (const id of ids) {
    const t = repo.tarefa(id);
    const portal = registro.portais[t.portal];
    if (t.status === 'erro' && t.erro && t.erro.startsWith('Dados insuficientes')) {
      const falta = portal ? registro.faltantes(portal, repo.lerPessoa(t.pessoa_id)) : [];
      if (falta.length) continue;               // ainda faltam dados
    }
    enfileirar(id); n++;
  }
  return n;
}

// --------------------------------------------------------------------------
// Execução
// --------------------------------------------------------------------------
const navegadores = {};
async function obterNavegador(forcarVisivel) {
  const visivel = forcarVisivel || repo.lerConfig('navegador_visivel') === '1' || !config.headless;
  const chave = visivel ? 'visivel' : 'oculto';
  if (navegadores[chave] && navegadores[chave].isConnected()) return navegadores[chave];
  try { navegadores[chave] = await abrirNavegador(visivel); }
  catch (e) { if (!visivel) throw e; navegadores[chave] = await abrirNavegador(false); } // sem tela disponível: segue em segundo plano
  navegador = navegadores[chave];
  return navegador;
}
async function abrirNavegador(visivel) {
  let navegador;
  const { chromium } = require('playwright');
  const opts = { headless: !visivel, args: ['--disable-dev-shm-usage'] };
  if (config.chromePath && require('fs').existsSync(config.chromePath)) opts.executablePath = config.chromePath;
  else { try { navegador = await chromium.launch(opts); return navegador; } catch { opts.channel = 'chrome'; } }
  navegador = await chromium.launch(opts);
  return navegador;
}

function bombear() {
  while (ativos < config.concurrency && fila.length) {
    const id = fila.shift();
    naFila.delete(id);
    ativos++;
    processar(id).catch((e) => console.error('[orquestrador]', e)).finally(() => { ativos--; bombear(); });
  }
}

async function processar(id) {
  const t = repo.tarefa(id);
  if (!t || FINAIS.includes(t.status) || t.status === 'em_processamento') return;
  const portal = registro.portais[t.portal];
  if (!portal) return setStatus(id, 'erro', { erro: `Portal "${t.portal}" não registrado.` });
  const pessoa = repo.lerPessoa(t.pessoa_id);
  const falta = registro.faltantes(portal, pessoa);
  if (falta.length) return setStatus(id, 'erro', { erro: `Dados insuficientes: ${falta.join(', ')}`, mensagem: `Complete: ${falta.join(', ')}`, codigo_falha: codigoFalta(falta) });

  const consulta = ['aguardando_orgao', 'solicitada'].includes(t.status); // já enviada: só consulta, nunca reenvia
  if (consulta && !temConsulta(portal)) {
    return setStatus(id, 'aguardando_orgao', { mensagem: 'Aguardando o órgão. Quando o PDF chegar (ex.: por e-mail), anexe-o aqui.' });
  }
  setStatus(id, 'em_processamento', { tentativas: t.tentativas + 1, erro: null, codigo_falha: null, mensagem: consulta ? 'Consultando andamento' : 'Robô iniciado' });
  const exec = new diag.Execucao(id, consulta ? 'consulta' : 'emissao');

  let context;
  const pdfsCapturados = [];
  let esperandoPdf = [];
  try {
    let browser;
    try { browser = await obterNavegador(!!portal.navegadorVisivel); } catch (e) { throw Object.assign(e, { codigo: 'NAVEGADOR' }); }
    context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1280, height: 900 } });
    context.setDefaultTimeout(20000);

    // Captura de PDF por qualquer via: download, resposta HTTP ou aba nova
    const vistos = new Set();
    const receberPdf = (buf, nome) => {
      if (!buf || buf.subarray(0, 4).toString() !== '%PDF') return;
      const h = require('crypto').createHash('sha256').update(buf).digest('hex');
      if (vistos.has(h)) return;                       // mesmo PDF chegando por dois caminhos
      vistos.add(h);
      pdfsCapturados.push({ buf, nome });
      const w = esperandoPdf; esperandoPdf = []; w.forEach((r) => r({ buf, nome }));
    };
    const ligarPagina = (pg) => {
      pg.on('load', async () => {
        const u = pg.url();
        if (!u.startsWith('blob:') && !/\.pdf(\?|$)/i.test(u)) return;
        try {
          const b64 = await pg.evaluate(async (url) => { const r = await fetch(url); const a = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); }, u);
          receberPdf(Buffer.from(b64, 'base64'), 'certidao.pdf');
        } catch { /* ignora */ }
      });
      pg.on('download', async (d) => { try { const p = await d.path(); receberPdf(fs.readFileSync(p), d.suggestedFilename()); } catch { /* ignora */ } });
      pg.on('response', async (r) => {
        const ct = (r.headers()['content-type'] || '').toLowerCase();
        if (ct.includes('application/pdf') || ct.includes('application/octet-stream')) { try { receberPdf(await r.body(), path.basename(new URL(r.url()).pathname) || 'certidao.pdf'); } catch { /* ignora */ } }
      });
    };
    context.on('page', ligarPagina);
    // PDF aberto direto na aba (visualizador do Chrome), inclusive resposta de POST: lê a resposta oficial
    // Só navegações de página (documentos) — nunca XHR/fetch, e nunca serviços de verificação:
    // interceptar essas requisições quebra reCAPTCHA/hCaptcha e o captcha do TSE.
    const VERIFICACAO = /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|google\.com|gstatic\.com|captcha/i;
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (req.resourceType() !== 'document' || VERIFICACAO.test(req.url())) return route.continue();
      let resp;
      try { resp = await route.fetch(); } catch { return route.continue().catch(() => {}); }
      const ct = (resp.headers()['content-type'] || '').toLowerCase();
      if (/application\/(pdf|octet-stream|x-pdf)/.test(ct)) { try { receberPdf(await resp.body(), path.basename(new URL(req.url()).pathname) || 'certidao.pdf'); } catch { /* ignora */ } }
      return route.fulfill({ response: resp }).catch(() => {});
    });
    const page = await context.newPage();

    const ctx = {
      page, pessoa, tarefa: t, tipo: t.tipo, portal, exec,
      passo: (etapa, ok, detalhe) => exec.passo(etapa, ok, detalhe),
      timeoutHumanoMs: config.humanTimeoutMin * 60000,
      etapa: (etapa, msg) => { repo.atualizarTarefa(id, { etapa, mensagem: msg }); emitir('tarefa', { id, pessoa_id: t.pessoa_id, status: 'em_processamento', mensagem: msg }); },
      capturarPdf: (timeout) => new Promise((resolve) => {
        const ja = pdfsCapturados.shift(); if (ja) return resolve(ja);
        const timer = setTimeout(() => { esperandoPdf = esperandoPdf.filter((f) => f !== fn); resolve(null); }, timeout);
        const fn = (v) => { clearTimeout(timer); pdfsCapturados.shift(); resolve(v); };
        esperandoPdf.push(fn);
      }),
      intervencao: (opts) => abrirIntervencao(id, ctx, opts),
    };

    const r = consulta ? await portal.consultar(ctx) : await portal.executar(ctx);
    if (consulta && !r) {
      const prox = new Date(Date.now() + 6 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
      return setStatus(id, 'aguardando_orgao', { proxima_consulta: prox, mensagem: !temConsulta(portal) ? 'Aguardando o órgão. Quando o PDF chegar (ex.: por e-mail), anexe-o aqui.' : 'Ainda em análise no órgão.' });
    }
    await concluir(id, t, portal, r, exec, pessoa);
    exec.finalizar(repo.tarefa(id).status, null, null, context.pages().slice(-1)[0] && context.pages().slice(-1)[0].url());
  } catch (e) {
    await tratarErro(id, t, e, context, exec);
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

const normal = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
/** O documento é desta pessoa? (nome completo, primeiro+último nome, ou CPF) */
function documentoConfere(texto, pessoa) {
  const t = normal(texto), digitos = String(texto || '').replace(/\D/g, '');
  if (!t) return null;                                   // PDF sem texto (imagem): não dá para validar sozinho
  const nome = normal(pessoa.nome), partes = nome.split(' ');
  if (t.includes(nome)) return true;
  if (partes.length > 1 && t.includes(partes[0]) && t.includes(partes[partes.length - 1])) return true;
  if (pessoa.cpf && digitos.includes(String(pessoa.cpf).replace(/\D/g, ''))) return true;
  return false;
}

async function concluir(id, t, portal, r, exec, pessoa) {
  const passo = (e, ok, d) => exec && exec.passo(e, ok, d);
  if (r.protocolo) repo.atualizarTarefa(id, { protocolo: r.protocolo }, `Protocolo: ${r.protocolo}`);
  if (r.pdf) {
    passo('documento_emitido', true, r.pdf.nome);
    let analise;
    try { analise = await analisarPdf(r.pdf.buf); } catch (e) { passo('pdf_baixado', false, e.message); throw Object.assign(new ErroPortal(e.message), { codigo: 'PDF_INVALIDO' }); }
    passo('pdf_baixado', true, `${Math.round(r.pdf.buf.length / 1024)} KB`);
    repo.salvarDocumento({ tarefaId: id, pessoaId: t.pessoa_id, buffer: r.pdf.buf, nomeOriginal: r.pdf.nome, origem: r.pdf.nome === 'certidao-tela.pdf' ? 'tela' : 'robo', textoResumo: analise.texto.slice(0, 4000) });
    passo('armazenado', true, 'PDF criptografado salvo no cadastro');
    const confere = pessoa ? documentoConfere(analise.texto, pessoa) : null;
    if (confere === false) {
      passo('validado', false, 'nome/CPF da pessoa não encontrado no documento');
      return setStatus(id, 'erro', { erro: 'O PDF obtido não menciona o nome nem o CPF desta pessoa.', codigo_falha: 'DOCUMENTO_NAO_CONFERE', mensagem: 'PDF guardado para conferência — não foi marcado como emitido.' });
    }
    passo('validado', confere === null ? null : true, confere === null ? 'PDF sem texto: conferir manualmente' : `pessoa confere; código ${analise.codigo_validacao || 'não encontrado'}`);
    let validade = analise.validade_ate;
    const emitida = analise.emitida_em || new Date().toISOString().slice(0, 10);
    if (!validade && portal.validadeDias && analise.emitida_em) { const d = new Date(emitida); d.setDate(d.getDate() + portal.validadeDias); validade = d.toISOString().slice(0, 10); }
    return setStatus(id, analise.resultado, {
      emitida_em: emitida, validade_ate: validade || null, codigo_validacao: analise.codigo_validacao,
      resultado_conferido: 0, etapa: 'concluida', mensagem: analise.motivo,
    });
  }
  if (r.status === 'aguardando_orgao') {
    passo('documento_emitido', null, 'emissão posterior pelo órgão');
    const prox = new Date(Date.now() + 6 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
    return setStatus(id, 'aguardando_orgao', { proxima_consulta: prox, etapa: 'protocolada', mensagem: r.mensagem || 'Aguardando o órgão.' });
  }
  if (r.status) return setStatus(id, r.status, { etapa: 'concluida', mensagem: r.mensagem || null });
  throw new ErroPortal('Resultado desconhecido do robô.');
}

async function tratarErro(id, t, e, context, exec) {
  const codigo = e instanceof IntervencaoCancelada ? 'CANCELADA' : e instanceof IntervencaoExpirada ? 'SEM_RESPOSTA_HUMANA' : diag.classificar(e);
  const fim = (status, captura2) => { if (exec) exec.finalizar(status, codigo, e && e.message, context && context.pages().slice(-1)[0] && context.pages().slice(-1)[0].url(), captura2); };
  let captura = null;
  try {
    const pg = context && context.pages().slice(-1)[0];
    if (pg) { captura = `erro-${id}-${Date.now()}.png`; await pg.screenshot({ path: path.join(config.shotsDir, captura), fullPage: false }); }
  } catch { captura = null; }
  const atual = repo.tarefa(id);
  const tentativas = atual.tentativas;
  repo.atualizarTarefa(id, { codigo_falha: codigo });
  fim(codigo, captura);
  if (e instanceof IntervencaoCancelada) return setStatus(id, 'nova_tentativa', { erro: 'Intervenção cancelada pelo operador.', mensagem: 'Cancelada — use "Tentar novamente".' });
  if (e instanceof IntervencaoExpirada) return setStatus(id, 'nova_tentativa', { erro: 'Tempo de intervenção humana esgotado.', mensagem: 'Ninguém respondeu a verificação a tempo.' });
  const msg = (e && e.message ? e.message : String(e)).split('\n')[0].slice(0, 400);
  const detalhe = captura ? `${msg} [captura: ${captura}]` : msg;
  if (e instanceof ErroPortal && e.statusFinal) return setStatus(id, e.statusFinal, { erro: detalhe, mensagem: msg });
  const retentavel = !(e instanceof ErroPortal) || e.retentavel;
  if (retentavel && tentativas < config.maxTentativas) {
    const atraso = Math.min(30, 2 ** tentativas) * 60000; // 2, 4, 8... min
    setStatus(id, 'nova_tentativa', { erro: detalhe, mensagem: `${diag.CODIGOS[codigo].texto}: nova tentativa automática em ${atraso / 60000} min.` });
    return enfileirar(id, atraso);
  }
  // Interrompida após o envio num portal de emissão posterior: confirmar com humano antes de reenviar
  if (atual.etapa === 'enviado' && registro.portais[t.portal] && registro.portais[t.portal].emissao === 'posterior') {
    return criarVerificacaoEnvio(id, 'Falha logo após o envio. Verifique no portal se a solicitação foi registrada antes de reenviar.');
  }
  setStatus(id, retentavel ? 'nova_tentativa' : 'erro', { erro: detalhe, mensagem: msg });
}

// --------------------------------------------------------------------------
// Intervenção humana
// --------------------------------------------------------------------------
async function abrirIntervencao(tarefaId, ctx, opts) {
  const { tipo, instrucao, elemento } = opts;
  const page = ctx.page;
  const captura = `iv-${tarefaId}-${Date.now()}.png`;
  try {
    if (elemento) await elemento.screenshot({ path: path.join(config.shotsDir, captura) });
    else await page.screenshot({ path: path.join(config.shotsDir, captura) });
  } catch { await page.screenshot({ path: path.join(config.shotsDir, captura) }).catch(() => {}); }
  const motivo = opts.motivo || diag.MOTIVO_INTERVENCAO[tipo];
  const ivId = db.prepare('INSERT INTO intervencoes (tarefa_id, tipo, instrucao, captura, motivo) VALUES (?,?,?,?,?)').run(tarefaId, tipo, instrucao, captura, motivo).lastInsertRowid;
  if (ctx.exec) ctx.exec.intervencao(tipo, opts.detalhe);
  setStatus(tarefaId, 'aguardando_intervencao', { mensagem: instrucao });
  emitir('intervencao', { id: ivId, tarefa_id: tarefaId, tipo_intervencao: tipo });

  // Verificação de clique (reCAPTCHA/hCaptcha): traz a janela REAL do portal para a frente.
  // A pessoa resolve lá mesmo e o robô percebe sozinho quando a verificação foi concluída.
  let vigia = null;
  if (tipo === 'navegador') {
    await page.bringToFront().catch(() => {});
    vigia = setInterval(async () => {
      const a = intervencoesAtivas.get(ivId);
      if (!a) return;
      for (const f of ctx.page.frames()) {
        const ok = await f.evaluate(() => {
          const el = document.querySelector('textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"], input[name="cf-turnstile-response"]');
          return !!(el && el.value && el.value.length > 20);
        }).catch(() => false);
        if (ok) { fecharIntervencao(ivId, 'resolvida'); a.resolve({ concluido: true, automatico: true }); return; }
      }
    }, 1500);
  }

  ativos--; bombear();          // libera a vaga enquanto espera o humano
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { intervencoesAtivas.delete(ivId); fecharIntervencao(ivId, 'expirada'); reject(new IntervencaoExpirada()); }, ctx.timeoutHumanoMs);
      intervencoesAtivas.set(ivId, {
        tarefaId, tipo, getPage: () => ctx.page, elemento: tipo === 'captcha_imagem' ? elemento : null,
        resolve: (v) => { clearTimeout(timer); intervencoesAtivas.delete(ivId); resolve(v); },
        reject: (e) => { clearTimeout(timer); intervencoesAtivas.delete(ivId); reject(e); },
      });
    });
  } finally {
    if (vigia) clearInterval(vigia);
    ativos++;
    const t = repo.tarefa(tarefaId);
    if (t && t.status === 'aguardando_intervencao') setStatus(tarefaId, 'em_processamento', { mensagem: 'Retomando após intervenção' });
  }
}

function fecharIntervencao(ivId, status, usuarioId) {
  db.prepare("UPDATE intervencoes SET status=?, resposta_por=?, resolvida_em=datetime('now') WHERE id=?").run(status, usuarioId || null, ivId);
  emitir('intervencao', { id: ivId, status });
}

function criarVerificacaoEnvio(tarefaId, instrucao) {
  const ivId = db.prepare("INSERT INTO intervencoes (tarefa_id, tipo, instrucao) VALUES (?, 'verificar_envio', ?)").run(tarefaId, instrucao).lastInsertRowid;
  setStatus(tarefaId, 'aguardando_intervencao', { mensagem: instrucao });
  emitir('intervencao', { id: ivId, tarefa_id: tarefaId, tipo_intervencao: 'verificar_envio' });
}

async function telaIntervencao(ivId, inteira) {
  const a = intervencoesAtivas.get(ivId);
  if (a && a.elemento && !inteira) { const img = await a.elemento.screenshot({ type: 'png' }).catch(() => null); if (img) return img; }
  if (a) return a.getPage().screenshot({ type: 'png' });
  const iv = db.prepare('SELECT captura FROM intervencoes WHERE id=?').get(ivId);
  if (iv && iv.captura && fs.existsSync(path.join(config.shotsDir, iv.captura))) return fs.readFileSync(path.join(config.shotsDir, iv.captura));
  return null;
}

/** Ações do operador. Clique/digitação são repassados ao navegador real — é o HUMANO quem resolve. */
async function agirIntervencao(ivId, acao, usuarioId) {
  const iv = db.prepare('SELECT * FROM intervencoes WHERE id=?').get(ivId);
  if (!iv || iv.status !== 'aberta') throw Object.assign(new Error('Intervenção não está aberta.'), { status: 409 });

  if (iv.tipo === 'verificar_envio') {
    if (acao.acao === 'ja_enviada') {
      fecharIntervencao(ivId, 'resolvida', usuarioId);
      setStatus(iv.tarefa_id, 'aguardando_orgao', { protocolo: acao.protocolo || null, mensagem: 'Operador confirmou envio ao órgão.' });
    } else if (acao.acao === 'reenviar') {
      fecharIntervencao(ivId, 'resolvida', usuarioId);
      repo.atualizarTarefa(iv.tarefa_id, { status: 'aguardando_solicitacao', etapa: null }, 'Operador autorizou reenvio');
      enfileirar(iv.tarefa_id);
    } else throw Object.assign(new Error('Ação inválida'), { status: 400 });
    return { ok: true };
  }

  const a = intervencoesAtivas.get(ivId);
  if (!a) { fecharIntervencao(ivId, 'expirada'); throw Object.assign(new Error('A sessão do navegador desta intervenção não está mais ativa. Use "Tentar novamente".'), { status: 410 }); }
  const page = a.getPage();
  switch (acao.acao) {
    case 'clique': {
      const vp = page.viewportSize() || { width: 1280, height: 900 };
      const x = Math.max(0, Math.min(vp.width, Number(acao.x))), y = Math.max(0, Math.min(vp.height, Number(acao.y)));
      await page.mouse.click(x, y); await page.waitForTimeout(600); return { ok: true };
    }
    case 'digitar': await page.keyboard.type(String(acao.texto || '').slice(0, 200), { delay: 30 }); return { ok: true };
    case 'tecla': {
      const ok = ['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp'];
      if (!ok.includes(acao.tecla)) throw Object.assign(new Error('Tecla não permitida'), { status: 400 });
      await page.keyboard.press(acao.tecla); return { ok: true };
    }
    case 'rolar': await page.mouse.wheel(0, Number(acao.dy) || 300); return { ok: true };
    case 'mostrar_janela': await page.bringToFront(); return { ok: true };
    case 'resposta':
      fecharIntervencao(ivId, 'resolvida', usuarioId); a.resolve({ texto: String(acao.texto || '').trim() }); return { ok: true };
    case 'concluir':
      fecharIntervencao(ivId, 'resolvida', usuarioId); a.resolve({ concluido: true }); return { ok: true };
    case 'cancelar':
      fecharIntervencao(ivId, 'cancelada', usuarioId); a.reject(new IntervencaoCancelada()); return { ok: true };
    default: throw Object.assign(new Error('Ação inválida'), { status: 400 });
  }
}

// --------------------------------------------------------------------------
// Retomada após reinício e rotinas periódicas
// --------------------------------------------------------------------------
function retomar() {
  // Intervenções abertas perderam o navegador
  const abertas = db.prepare("SELECT i.id, i.tarefa_id FROM intervencoes i WHERE i.status='aberta' AND i.tipo!='verificar_envio'").all();
  for (const iv of abertas) db.prepare("UPDATE intervencoes SET status='expirada', resolvida_em=datetime('now') WHERE id=?").run(iv.id);

  const interrompidas = db.prepare("SELECT * FROM tarefas WHERE status IN ('em_processamento','aguardando_intervencao')").all();
  for (const t of interrompidas) {
    const temVerif = db.prepare("SELECT 1 FROM intervencoes WHERE tarefa_id=? AND status='aberta' AND tipo='verificar_envio'").get(t.id);
    if (temVerif) continue;
    const temDoc = db.prepare('SELECT 1 FROM documentos WHERE tarefa_id=?').get(t.id);
    const portal = registro.portais[t.portal];
    if (temDoc) { repo.atualizarTarefa(t.id, { status: 'emitida', mensagem: 'PDF já capturado antes da interrupção — conferir resultado.' }, 'Retomada'); continue; }
    if (t.protocolo) { repo.atualizarTarefa(t.id, { status: 'aguardando_orgao' }, 'Retomada: já protocolada, apenas consulta'); continue; }
    if (t.etapa === 'enviado' && portal && portal.emissao === 'posterior') {
      criarVerificacaoEnvio(t.id, 'O sistema foi reiniciado logo após o envio. Confirme no portal se a solicitação foi registrada antes de reenviar.');
      continue;
    }
    repo.atualizarTarefa(t.id, { status: 'aguardando_solicitacao', etapa: null }, 'Retomada após reinício');
    enfileirar(t.id);
  }
  db.prepare("SELECT id FROM tarefas WHERE status='aguardando_solicitacao'").all().forEach((r) => enfileirar(r.id));
}

function rotinaPeriodica() {
  const due = db.prepare("SELECT id FROM tarefas WHERE status='aguardando_orgao' AND protocolo IS NOT NULL AND (proxima_consulta IS NULL OR proxima_consulta <= datetime('now'))").all();
  for (const r of due) {
    const t = repo.tarefa(r.id);
    if (temConsulta(registro.portais[t.portal])) enfileirar(r.id);
  }
}

function iniciar() {
  retomar();
  setInterval(rotinaPeriodica, 30 * 60000).unref();
}

async function encerrar() { for (const b of Object.values(navegadores)) await b.close().catch(() => {}); }

module.exports = { eventos, buscarTodas, tentarNovamente, tentarPendencias, enfileirar, agirIntervencao, telaIntervencao, iniciar, encerrar, intervencoesAtivas, retomar };
