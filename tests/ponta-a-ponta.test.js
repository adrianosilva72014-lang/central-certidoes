'use strict';
/**
 * Teste ponta a ponta com NAVEGADOR REAL (Chrome via Playwright) contra portais simulados locais.
 * Cobre: login, cadastro criptografado, "Buscar todas", CAPTCHA de imagem resolvido por humano,
 * verificação por clique (tela ao vivo), captura/armazenamento do PDF, classificação, protocolo de
 * emissão posterior, atendimento presencial, não duplicação, ZIP, auditoria e retomada após queda.
 */
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'); const path = require('path'); const fs = require('fs');
const express = require('express');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-'));
process.env.MASTER_KEY = 'b'.repeat(64);
process.env.PORT = '3991';
process.env.PORTAIS_TESTE = 'true';
process.env.HEADLESS = 'true';
process.env.CHROME_PATH = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p)) || '';
process.env.INTERVENCAO_TIMEOUT_MIN = '2';
process.env.NOTIF_AGRUPAR_MS = '1500';
const gerarPdf = require('./fixtures/pdf');

// ------------------- portal simulado -------------------
const fake = express();
fake.use(express.urlencoded({ extended: false }));
fake.get('/atestado/imc', (q, r) => r.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="50"><text x="20" y="35" font-size="28">X7K9</text></svg>'));
fake.get('/pcmg/form', (q, r) => r.send(formPcmg('')));
fake.post('/pcmg/emitir', (q, r) => (q.body.captcha !== 'X7K9' ? r.send(formPcmg('<p>Código incorreto</p>')) : r.send(formPcmg('<iframe src="/pcmg/resultado" width="800" height="200"></iframe>'))));
fake.get('/pcmg/resultado', (q, r) => r.send('<table><tr><td>ATESTADO GERADO COM SUCESSO!</td><td><a href="/pcmg/arquivo.pdf">Download</a></td></tr></table>'));
fake.get('/pcmg/arquivo.pdf', (q, r) => r.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="atestado.pdf"' }).send(gerarPdf(['ATESTADO DE ANTECEDENTES', 'Nome: MARIA TESTE DA SILVA', 'NADA CONSTA', 'Emitido em 07/12/2026'])));
function formPcmg(extra) { return `<form method="post" action="/pcmg/emitir"><label for="n">Nome completo</label><input id="n" name="nome"><label for="c">CPF</label><input id="c" name="cpf"><img src="/atestado/imc"><input id="sg" name="captcha" placeholder="Digite o Texto apresentado"><button>Obter Atestado</button></form>${extra}`; }
fake.get('/form/manutencao', (q, r) => r.send('<h1>Sistema em Manutenção</h1><p>Temporariamente indisponível.</p><button>Tentar novamente</button>'));
fake.get('/captcha.svg', (q, r) => r.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="50"><rect width="160" height="50" fill="#eee"/><text x="20" y="35" font-size="28" font-family="monospace">X7K9</text></svg>'));
fake.get('/form/:modo', (q, r) => {
  const widget = q.params.modo === 'widget';
  const posterior = q.params.modo === 'posterior';
  r.send(`<!doctype html><html lang="pt-BR"><body style="margin:0;font-family:sans-serif">
  ${widget ? '<div data-sitekey="teste" style="position:fixed;left:10px;top:10px;width:60px;height:60px;background:#ddd" onclick="document.getElementById(\'ok\').value=\'humano\';document.getElementById(\'tok\').value=\'token-de-verificacao-123456789\';this.style.background=\'#0a0\'"><textarea id="tok" name="g-recaptcha-response" style="display:none"></textarea></div>' : ''}
  <form method="post" action="/emitir/${q.params.modo}" style="margin-top:100px">
    <label for="n">Nome completo</label><input id="n" name="nome">
    <label for="c">CPF</label><input id="c" name="cpf">
    <label for="d">Data de nascimento</label><input id="d" name="nasc" ${widget ? 'type="date"' : ''}>
    <label for="m">Nome da mãe</label><input id="m" name="mae">
    <label for="t">Tipo de certidão</label><select id="t" name="tipo"><option></option><option>Cível</option><option>Criminal</option></select>
    ${widget ? '<input type="hidden" id="ok" name="ok">' : posterior ? '<img src="/atestado/imc"><input id="sg" name="captcha" placeholder="Digite o Texto apresentado">' : '<img id="imgCaptcha" src="/captcha.svg"><input name="captcha" placeholder="Digite os caracteres">'}
    ${q.params.modo === 'imediata' ? '<div class="grecaptcha-badge" style="position:fixed;right:0;bottom:0"><iframe src="about:blank#recaptcha-invisible" width="70" height="60"></iframe></div>' : ''}
    <button type="submit">Emitir certidão</button>
  </form></body></html>`);
});
fake.post('/emitir/:modo', (q, r) => {
  const b = q.body;
  if (q.params.modo === 'widget' ? b.ok !== 'humano' : b.captcha !== 'X7K9') return r.send('<p>Código de verificação incorreto.</p>');
  if (b.nome !== 'MARIA TESTE DA SILVA' || b.cpf.replace(/\D/g, '') !== '52998224725' || !['15/03/1990', '1990-03-15'].includes(b.nasc) || b.tipo !== 'Criminal') return r.send(`<p>Dados recebidos inesperados ${JSON.stringify(b)}</p>`);
  if (q.params.modo === 'posterior') return r.send('<h1>Solicitação registrada com sucesso</h1><p>Protocolo nº 2026-000123. A certidão será enviada para o e-mail cadastrado.</p>');
  if (q.params.modo === 'presencial') return r.send('<p>Não é possível emitir a certidão pela internet. Compareça a uma unidade de atendimento.</p>');
  if (q.params.modo === 'outro') return r.set({ 'Content-Type': 'application/pdf' }).send(gerarPdf(['CERTIDAO NEGATIVA', 'Nada consta em nome de JOSE QUALQUER PESSOA', 'Emitida em 07/12/2026']));
  const texto = q.params.modo === 'widget'
    ? ['CERTIDAO DE DISTRIBUICAO', 'Constam os seguintes processos em nome de MARIA TESTE DA SILVA:', '0001234-56.2020.8.13.0024', 'Emitida em 07/12/2026']
    : ['CERTIDAO NEGATIVA CRIMINAL', 'Certificamos que NADA CONSTA em nome de MARIA TESTE DA SILVA', 'Emitida em 07/12/2026 - Valida por 30 dias', 'Codigo de validacao: ABCD-1234-EFGH'];
  r.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="certidao.pdf"' }).send(gerarPdf(texto));
});

let fakeSrv, srv, cookie = '';
const API = 'http://127.0.0.1:3991';
async function api(url, opts = {}) {
  const r = await fetch(API + url, { method: opts.method || 'GET', headers: { 'Content-Type': 'application/json', 'X-Central': '1', Cookie: cookie }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
async function esperar(fn, ms = 60000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 400)); }
  if (pid) console.log('TAREFAS', JSON.stringify((await tarefas(pid)).map((t) => [t.portal, t.status, t.protocolo, t.erro, t.mensagem])));
  throw new Error('Tempo esgotado esperando condição');
}
const tarefas = async (pid) => (await api(`/api/pessoas/${pid}`)).body.tarefas;

let pid;
test.before(async () => {
  fakeSrv = fake.listen(3992);
  const { BasePortal } = require('../src/portals/base');
  const registro = require('../src/portals');
  registro.registrar(new BasePortal({ id: 't_pcmg', nome: 'Portal Teste PCMG', orgao: 'Teste', teste: true, url: 'http://127.0.0.1:3992/pcmg/form', tipos: [{ id: 'a', nome: 'Atestado' }],
    camposObrigatorios: ['nome', 'cpf'], captcha: { imagem: 'img[src*="atestado/imc"]', entrada: 'input#sg' }, botaoEnviar: /obter atestado/i }));
  for (const modo of ['imediata', 'posterior', 'presencial', 'widget', 'manutencao', 'outro']) {
    registro.registrar(new BasePortal({
      id: `t_${modo}`, nome: `Portal Teste ${modo}`, orgao: 'Teste', teste: true, url: `http://127.0.0.1:3992/form/${modo}`,
      emissao: modo === 'posterior' ? 'posterior' : 'imediata', tipos: [{ id: 'criminal', nome: 'Criminal' }],
      camposObrigatorios: ['nome', 'cpf', 'nascimento', 'mae'], selecoes: [{ rotulos: [/tipo de certid/i], opcao: /criminal/i }],
      botaoEnviar: /emitir/i,
      captcha: modo === 'posterior' ? { imagem: 'img[src*="atestado/imc"]', entrada: 'input#sg' } : undefined,
    }));
  }
  require('../src/auth').criarUsuario({ nome: 'Admin Teste', email: 'admin@escola.br', senha: 'senha-muito-forte', papel: 'admin' });
  srv = require('../src/server').iniciar();
});
test.after(async () => { await require('../src/orquestrador').encerrar(); srv.close(); fakeSrv.close(); setTimeout(() => process.exit(0), 200).unref(); });

test('segurança: rotas exigem login e cabeçalho anti-CSRF', async () => {
  assert.strictEqual((await api('/api/pessoas')).status, 401);
  const r = await api('/api/login', { method: 'POST', body: { email: 'admin@escola.br', senha: 'senha-muito-forte' } });
  assert.strictEqual(r.status, 200);
  const semCsrf = await fetch(API + '/api/tentar-pendencias', { method: 'POST', headers: { Cookie: cookie } });
  assert.strictEqual(semCsrf.status, 403);
});

test('cadastro: valida, criptografa e mascara CPF', async () => {
  assert.strictEqual((await api('/api/pessoas', { method: 'POST', body: { nome: 'X', cpf: '123', base_legal: 'x' } })).status, 400);
  const r = await api('/api/pessoas', { method: 'POST', body: { nome: 'Maria Teste da Silva', cpf: '529.982.247-25', nascimento: '1990-03-15', mae: 'Ana Teste', base_legal: 'Consentimento do titular (art. 7º, I)', tipo_cadastro: 'Funcionário' } });
  assert.strictEqual(r.status, 201); pid = r.body.id;
  assert.strictEqual((await api('/api/pessoas', { method: 'POST', body: { nome: 'Outra', cpf: '52998224725', base_legal: 'x' } })).status, 409);
  const lista = (await api('/api/pessoas')).body;
  assert.strictEqual(lista[0].cpf_mask, '***.982.***-**');
  const raw = require('../src/db').prepare('SELECT * FROM pessoas WHERE id=?').get(pid);
  assert.ok(!JSON.stringify(raw).includes('MARIA') && !JSON.stringify(raw).includes('52998224725'), 'dados pessoais não podem estar em texto puro no banco');
});

test('BUSCAR TODAS: CAPTCHA de imagem resolvido por humano → PDF capturado e classificado', async () => {
  const r = await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_imediata', 't_posterior', 't_presencial', 't_widget'] } });
  assert.strictEqual(r.body.criadas, 4);
  // não duplica ao clicar de novo
  const r2 = await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_imediata', 't_posterior', 't_presencial', 't_widget'] } });
  assert.strictEqual(r2.body.criadas, 0); assert.strictEqual(r2.body.reaproveitadas, 4);

  for (let i = 0; i < 3; i++) {          // os 3 portais com CAPTCHA de imagem
    const iv = await esperar(async () => (await api('/api/intervencoes')).body.find((x) => x.tipo === 'captcha_imagem' && x.ao_vivo));
    const tela = await api(`/api/intervencoes/${iv.id}/tela`);
    assert.strictEqual(tela.headers.get('content-type'), 'image/png');
    assert.strictEqual((await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'resposta', texto: 'X7K9' } })).status, 200);
  }
  const t = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_imediata' && x.status === 'negativa'));
  assert.strictEqual(t.codigo_validacao, 'ABCD-1234-EFGH');
  assert.strictEqual(t.emitida_em, '2026-12-07');
  assert.strictEqual(t.validade_ate, '2027-01-06');
  assert.strictEqual(t.resultado_conferido, 0);
  const pdf = await api(`/api/documentos/${t.documento_id}/arquivo?baixar=1`);
  assert.strictEqual(pdf.body.subarray(0, 4).toString(), '%PDF');
  // PDF fica criptografado em disco
  const d = require('../src/db').prepare('SELECT arquivo FROM documentos WHERE id=?').get(t.documento_id);
  const bruto = fs.readFileSync(path.join(process.env.DATA_DIR, 'documentos', d.arquivo));
  assert.notStrictEqual(bruto.subarray(0, 4).toString(), '%PDF');
  const aut = (await api(`/api/documentos/${t.documento_id}/autenticidade`)).body;
  assert.ok(aut.integro);
});

test('emissão posterior registra protocolo; presencial vira Indisponível', async () => {
  const pos = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_posterior' && x.status === 'aguardando_orgao'));
  assert.strictEqual(pos.protocolo, '2026-000123');
  const pre = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_presencial' && x.status === 'indisponivel'));
  assert.ok(pre);
  // "Tentar pendências" NÃO reenvia a já protocolada
  await api('/api/tentar-pendencias', { method: 'POST' });
  await new Promise((r) => setTimeout(r, 1500));
  const depois = (await tarefas(pid)).filter((x) => x.portal === 't_posterior');
  assert.strictEqual(depois.length, 1); assert.strictEqual(depois[0].status, 'aguardando_orgao');
  const hist = (await api(`/api/tarefas/${pos.id}/historico`)).body;
  assert.ok(!hist.some((h) => /Robô iniciado/.test(h.mensagem || '') && hist.filter((x) => /Robô iniciado/.test(x.mensagem || '')).length > 1));
});

test('verificação por clique: operador clica na tela ao vivo e conclui', async () => {
  const iv = await esperar(async () => (await api('/api/intervencoes')).body.find((x) => x.tipo === 'navegador' && x.ao_vivo));
  await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'clique', x: 40, y: 40 } });
  // sem "Concluí": o robô detecta sozinho que a verificação foi resolvida
  await esperar(async () => !(await api('/api/intervencoes')).body.some((x) => x.id === iv.id), 20000);
  const t = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_widget' && ['positiva', 'emitida', 'erro', 'nova_tentativa'].includes(x.status)));
  assert.strictEqual(t.status, 'positiva', t.erro || t.mensagem);
});

test('anexar PDF recebido por e-mail e conferência humana', async () => {
  const pos = (await tarefas(pid)).find((x) => x.portal === 't_posterior');
  const fd = new FormData();
  fd.append('arquivo', new Blob([gerarPdf(['CERTIDAO NEGATIVA', 'Nada consta em nome de MARIA TESTE DA SILVA no periodo pesquisado.'])], { type: 'application/pdf' }), 'tjmg.pdf');
  const r = await fetch(`${API}/api/tarefas/${pos.id}/documento`, { method: 'POST', headers: { 'X-Central': '1', Cookie: cookie }, body: fd });
  assert.strictEqual((await r.json()).resultado, 'negativa');
  assert.strictEqual((await api(`/api/tarefas/${pos.id}/conferir`, { method: 'POST', body: { resultado: 'negativa' } })).status, 200);
  const t = (await tarefas(pid)).find((x) => x.id === pos.id);
  assert.strictEqual(t.resultado_conferido, 1);
});

test('ZIP, painel e auditoria', async () => {
  const zip = await api(`/api/pessoas/${pid}/zip`);
  assert.strictEqual(zip.body.subarray(0, 2).toString(), 'PK');
  const res = (await api('/api/resumo')).body;
  assert.strictEqual(res.pessoas, 1); assert.ok(res.emitidas >= 3);
  const aud = (await api('/api/auditoria')).body.map((a) => a.acao);
  for (const a of ['login', 'cadastrar_pessoa', 'buscar_todas', 'baixar_pdf', 'baixar_zip', 'ver_pessoa', 'anexar_pdf', 'conferir_resultado']) assert.ok(aud.includes(a), `auditoria sem ${a}`);
});

test('retomada após queda: envio interrompido em portal posterior pede confirmação humana (não reenvia)', async () => {
  const db = require('../src/db');
  const id = db.prepare("INSERT INTO tarefas (pessoa_id, portal, tipo, status, etapa) VALUES (?, 't_posterior', 'civel', 'em_processamento', 'enviado')").run(pid).lastInsertRowid;
  require('../src/orquestrador').retomar();
  const t = db.prepare('SELECT status FROM tarefas WHERE id=?').get(id);
  assert.strictEqual(t.status, 'aguardando_intervencao');
  const iv = (await api('/api/intervencoes')).body.find((x) => x.tarefa_id === id);
  assert.strictEqual(iv.tipo, 'verificar_envio');
  await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'ja_enviada', protocolo: 'P-999' } });
  const t2 = db.prepare('SELECT status, protocolo FROM tarefas WHERE id=?').get(id);
  assert.deepStrictEqual({ ...t2 }, { status: 'aguardando_orgao', protocolo: 'P-999' });
});

test('portal em manutenção: reconhece e agenda nova tentativa (sem erro definitivo)', async () => {
  await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_manutencao'] } });
  const t = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_manutencao' && ['nova_tentativa', 'erro'].includes(x.status)));
  assert.strictEqual(t.status, 'nova_tentativa', t.erro);
  assert.match(t.erro, /manuten/i);
});

test('assistente sem IA: responde resumo, situação e dispara busca por nome', async () => {
  const r1 = (await api('/api/agente', { method: 'POST', body: { mensagens: [{ role: 'user', content: 'resumo de hoje' }] } })).body;
  assert.strictEqual(r1.modo, 'local'); assert.match(r1.resposta, /pessoas/);
  const r2 = (await api('/api/agente', { method: 'POST', body: { mensagens: [{ role: 'user', content: 'certidões da Maria' }] } })).body;
  assert.match(r2.resposta, /MARIA TESTE DA SILVA/); assert.match(r2.resposta, /#pessoa\//);
  const r3 = (await api('/api/agente', { method: 'POST', body: { mensagens: [{ role: 'user', content: 'tem captcha esperando?' }] } })).body;
  assert.ok(r3.resposta.length > 5);
});

test('assistente com IA (provedor simulado): usa ferramentas e não vaza CPF completo', async () => {
  const visto = [];
  const ia = express(); ia.use(express.json({ limit: '2mb' }));
  ia.post('/v1/chat/completions', (q, r) => {
    visto.push(JSON.stringify(q.body.messages));
    const temTool = q.body.messages.some((m) => m.role === 'tool');
    if (!temTool) return r.json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'certidoes_da_pessoa', arguments: JSON.stringify({ nome: 'Maria' }) } }] } }] });
    const dados = JSON.parse(q.body.messages.find((m) => m.role === 'tool').content);
    r.json({ choices: [{ message: { role: 'assistant', content: `${dados.nome} tem ${dados.certidoes.length} certidões. [Ver](${dados.link})` } }] });
  });
  const s = ia.listen(3993);
  process.env.IA_URL_TESTE = 'http://127.0.0.1:3993/v1/chat/completions';
  try {
    const r = (await api('/api/agente', { method: 'POST', body: { mensagens: [{ role: 'user', content: 'Como estão as certidões da Maria?' }] } })).body;
    assert.strictEqual(r.modo, 'ia');
    assert.match(r.resposta, /MARIA TESTE DA SILVA tem \d+ certidões/);
    assert.ok(!visto.join('').includes('52998224725') && !visto.join('').includes('529.982.247-25'), 'CPF completo não pode ir para a IA');
  } finally { delete process.env.IA_URL_TESTE; s.close(); }
});

test('auditoria: execução registra cada etapa e códigos de falha específicos', async () => {
  const ts = await tarefas(pid);
  const ok = ts.find((x) => x.portal === 't_imediata');
  const d = (await api(`/api/tarefas/${ok.id}/diagnostico`)).body;
  const passos = Object.fromEntries(d.execucoes[0].passos.map((p) => [p.etapa, p.ok]));
  for (const e of ['acesso', 'pagina_carregou', 'campos_preenchidos', 'enviado', 'dados_aceitos', 'retorno_orgao', 'documento_emitido', 'pdf_baixado', 'armazenado', 'validado']) assert.strictEqual(passos[e], true, `etapa ${e}`);
  assert.ok(d.execucoes[0].passos.some((p) => p.etapa.startsWith('intervencao_') && /CAPTCHA de imagem/.test(p.detalhe)), 'motivo da intervenção registrado');
  const man = (await api(`/api/tarefas/${ts.find((x) => x.portal === 't_manutencao').id}/diagnostico`)).body;
  assert.strictEqual(man.codigo, 'PORTAL_MANUTENCAO'); assert.strictEqual(man.categoria, 'orgao');
  const g = (await api('/api/diagnostico')).body;
  assert.ok(g.resumo.total >= 6 && typeof g.resumo.taxa_emissao === 'number');
});

test('não marca como emitida um PDF que não é da pessoa', async () => {
  await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_outro'] } });
  const iv = await esperar(async () => (await api('/api/intervencoes')).body.find((x) => x.tipo === 'captcha_imagem' && x.ao_vivo && x.portal === 't_outro'));
  await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'resposta', texto: 'X7K9' } });
  const t = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_outro' && ['erro', 'negativa', 'emitida', 'nova_tentativa'].includes(x.status)));
  assert.strictEqual(t.status, 'erro'); assert.strictEqual(t.codigo_falha, 'DOCUMENTO_NAO_CONFERE');
});

test('avisos no celular: verificações pendentes viram UMA mensagem com link', async () => {
  const recebidas = [];
  const mock = express(); mock.use(express.text({ type: '*/*' }));
  mock.post('/aviso', (q, r) => { recebidas.push(q.body); r.send('ok'); });
  const s = mock.listen(3994);
  process.env.NOTIF_URL_TESTE = 'http://127.0.0.1:3994/aviso';
  try {
    assert.strictEqual((await api('/api/configuracoes/avisos', { method: 'PUT', body: { canal: 'ntfy', topico: 'teste-escola', url_base: 'http://192.168.0.10:3991' } })).status, 200);
    await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_presencial'] } });
    const msg = await esperar(async () => recebidas.find((m) => /verifica/.test(m)), 60000);
    assert.match(msg, /Portal Teste presencial — MARIA/);
    assert.match(msg, /http:\/\/192\.168\.0\.10:3991\/#intervencoes/);
    assert.ok(!/52998224725|529\.982/.test(msg), 'sem CPF na mensagem');
    const iv = (await api('/api/intervencoes')).body.find((x) => x.portal === 't_presencial');
    if (iv) await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'resposta', texto: 'X7K9' } });
  } finally { delete process.env.NOTIF_URL_TESTE; s.close(); }
});

test('resultado na tela com formulário/CAPTCHA novo (caso PCMG): baixa o PDF sem pedir CAPTCHA de novo', async () => {
  await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: { portais: ['t_pcmg'] } });
  const iv = await esperar(async () => (await api('/api/intervencoes')).body.find((x) => x.portal === 't_pcmg' && x.ao_vivo));
  await api(`/api/intervencoes/${iv.id}/acao`, { method: 'POST', body: { acao: 'resposta', texto: 'X7K9' } });
  const t = await esperar(async () => (await tarefas(pid)).find((x) => x.portal === 't_pcmg' && !['em_processamento', 'aguardando_solicitacao'].includes(x.status)));
  assert.strictEqual(t.status, 'negativa', `${t.status} ${t.erro || t.mensagem}`);
  const db = require('../src/db');
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM intervencoes WHERE tarefa_id=?").get(t.id).n, 1, 'só um CAPTCHA');
});
