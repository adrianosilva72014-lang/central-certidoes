'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const archiver = require('archiver');
const novoZip = () => (typeof archiver === 'function' ? archiver('zip', { zlib: { level: 6 } }) : new archiver.ZipArchive({ zlib: { level: 6 } }));
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const repo = require('./repo');
const auth = require('./auth');
const orq = require('./orquestrador');
const registro = require('./portals');
const { STATUS, FINAIS } = require('./status');
const { analisarPdf } = require('./classificador');
const C = require('./crypto');
const agente = require('./agente');
const diag = require('./diagnostico');
const notificador = require('./notificador');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' blob:; object-src 'self' blob:",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
});
app.use(auth.middleware);
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const ip = (req) => req.ip;
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  if (!e.status) console.error(e);
  res.status(e.status || 500).json({ erro: e.status ? e.message : 'Erro interno.' });
});
const id = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error('ID inválido'), { status: 400 }); return n; };

// ---------------- Autenticação ----------------
app.post('/api/login', h((req, res) => {
  const r = auth.login(req.body.email, req.body.senha, ip(req));
  res.set('Set-Cookie', auth.cookieSessao(r.token, config.sessionHoras * 3600)).json({ usuario: r.usuario });
}));
app.post('/api/logout', auth.exigir(), h((req, res) => {
  db.prepare('DELETE FROM sessoes WHERE token_hash=?').run(req.tokenHash);
  repo.auditar(req.usuario.id, 'logout', null, null, ip(req));
  res.set('Set-Cookie', auth.cookieSessao('', 0)).json({ ok: true });
}));
// Primeiro acesso: cria o administrador pela própria tela (só funciona enquanto não há usuários)
app.get('/api/setup', (req, res) => res.json({ precisa: !db.prepare('SELECT COUNT(*) n FROM usuarios').get().n, chave: config.masterKey ? null : config.keyFile, dados: config.dataDir }));
app.post('/api/setup', h((req, res) => {
  if (req.get('X-Central') !== '1') return res.status(403).json({ erro: 'Requisição bloqueada.' });
  if (db.prepare('SELECT COUNT(*) n FROM usuarios').get().n) return res.status(409).json({ erro: 'O sistema já foi configurado.' });
  const { nome, email, senha } = req.body || {};
  if (!nome || !email) return res.status(400).json({ erro: 'Informe nome e e-mail.' });
  auth.criarUsuario({ nome, email, senha, papel: 'admin' });
  repo.auditar(null, 'setup_admin', email, null, ip(req));
  const r = auth.login(email, senha, ip(req));
  res.set('Set-Cookie', auth.cookieSessao(r.token, config.sessionHoras * 3600)).json({ usuario: r.usuario });
}));
app.get('/api/me', auth.exigir(), (req, res) => res.json({ usuario: req.usuario, permissoes: auth.PERMISSOES[req.usuario.papel], versao: require('../package.json').version }));

// ---------------- Painel ----------------
app.get('/api/resumo', auth.exigir('ver'), h((req, res) => {
  const c = (sql) => db.prepare(sql).get().n;
  res.json({
    pessoas: c('SELECT COUNT(*) n FROM pessoas'),
    solicitadas: c('SELECT COUNT(*) n FROM tarefas'),
    emitidas: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('emitida','positiva','negativa')"),
    pendentes: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('aguardando_solicitacao','em_processamento','solicitada','aguardando_orgao')"),
    erros: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('erro','nova_tentativa')"),
    intervencao: c("SELECT COUNT(*) n FROM tarefas WHERE status='aguardando_intervencao'"),
    vencendo: c("SELECT COUNT(*) n FROM tarefas WHERE validade_ate IS NOT NULL AND validade_ate BETWEEN date('now') AND date('now','+15 days')"),
    vencidas: c("SELECT COUNT(*) n FROM tarefas WHERE validade_ate IS NOT NULL AND validade_ate < date('now') AND status IN ('emitida','positiva','negativa')"),
    a_conferir: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('emitida','positiva','negativa') AND resultado_conferido=0"),
  });
}));
app.get('/api/status', auth.exigir('ver'), (req, res) => res.json(STATUS));
app.get('/api/portais', auth.exigir('ver'), (req, res) => res.json(registro.listar().map((p) => ({
  id: p.id, nome: p.nome, orgao: p.orgao, url: p.url, emissao: p.emissao, tipos: p.tipos,
  obrigatorios: p.camposObrigatorios, opcionais: p.camposOpcionais, urlValidacao: p.urlValidacao,
}))));
app.get('/api/vencimentos', auth.exigir('ver'), h((req, res) => {
  const rows = db.prepare("SELECT t.id, t.pessoa_id, t.portal, t.tipo, t.validade_ate, p.cpf_mask, p.nome_enc FROM tarefas t JOIN pessoas p ON p.id=t.pessoa_id WHERE t.validade_ate IS NOT NULL AND t.validade_ate <= date('now','+15 days') AND t.status IN ('emitida','positiva','negativa') ORDER BY t.validade_ate").all();
  res.json(rows.map((r) => ({ ...r, nome: C.dec(r.nome_enc), nome_enc: undefined })));
}));

// ---------------- Pessoas ----------------
app.get('/api/pessoas', auth.exigir('ver'), h((req, res) => {
  const lista = repo.listarPessoas(req.query.busca);
  if (req.usuario.papel === 'auditor') lista.forEach((p) => { p.nome = p.nome.split(' ')[0] + ' ***'; });
  res.json(lista);
}));
app.post('/api/pessoas', auth.exigir('cadastrar'), h((req, res) => {
  const p = pick(req.body);
  const erros = repo.validarPessoa(p);
  if (erros.length) return res.status(400).json({ erro: erros.join(' ') });
  p.consentimento_por = req.usuario.nome;
  const novo = repo.salvarPessoa(p, req.usuario.id);
  repo.auditar(req.usuario.id, 'cadastrar_pessoa', `pessoa:${novo}`, { base_legal: p.base_legal }, ip(req));
  res.status(201).json({ id: novo });
}));
app.get('/api/pessoas/:id', auth.exigir('ver_dados'), h((req, res) => {
  const p = repo.lerPessoa(id(req.params.id));
  if (!p) return res.status(404).json({ erro: 'Não encontrada' });
  repo.auditar(req.usuario.id, 'ver_pessoa', `pessoa:${p.id}`, null, ip(req));
  const tarefas = repo.tarefasDaPessoa(p.id);
  res.json({ pessoa: p, tarefas, pendencias: registro.listar().map((po) => ({ portal: po.id, faltam: registro.faltantes(po, p) })).filter((x) => x.faltam.length) });
}));
app.put('/api/pessoas/:id', auth.exigir('cadastrar'), h((req, res) => {
  const pid = id(req.params.id);
  const atual = repo.lerPessoa(pid);
  if (!atual) return res.status(404).json({ erro: 'Não encontrada' });
  const p = { ...atual, ...pick(req.body), id: pid };
  if (C.onlyDigits(p.cpf) !== C.onlyDigits(atual.cpf)) return res.status(400).json({ erro: 'O CPF não pode ser alterado. Exclua e cadastre novamente.' });
  const erros = repo.validarPessoa(p);
  if (erros.length) return res.status(400).json({ erro: erros.join(' ') });
  repo.salvarPessoa(p, req.usuario.id);
  repo.auditar(req.usuario.id, 'editar_pessoa', `pessoa:${pid}`, null, ip(req));
  res.json({ ok: true });
}));
app.delete('/api/pessoas/:id', auth.exigir('excluir'), h((req, res) => {
  const pid = id(req.params.id);
  repo.excluirPessoa(pid);
  repo.auditar(req.usuario.id, 'excluir_pessoa', `pessoa:${pid}`, { motivo: req.body && req.body.motivo }, ip(req));
  res.json({ ok: true });
}));
function pick(b) { const o = {}; for (const k of [...repo.CAMPOS, 'base_legal', 'consentimento_obs']) if (b[k] !== undefined) o[k] = typeof b[k] === 'string' ? b[k].trim() : b[k]; return o; }

// ---------------- Automação ----------------
app.post('/api/pessoas/:id/buscar-todas', auth.exigir('solicitar'), h((req, res) => {
  const pid = id(req.params.id);
  const r = orq.buscarTodas(pid, req.usuario.id, req.body && req.body.portais);
  repo.auditar(req.usuario.id, 'buscar_todas', `pessoa:${pid}`, r, ip(req));
  res.json(r);
}));
app.post('/api/tentar-pendencias', auth.exigir('solicitar'), h((req, res) => {
  const n = orq.tentarPendencias();
  repo.auditar(req.usuario.id, 'tentar_pendencias', null, { tarefas: n }, ip(req));
  res.json({ enfileiradas: n });
}));
app.post('/api/tarefas/:id/tentar-novamente', auth.exigir('solicitar'), h((req, res) => {
  const tid = id(req.params.id);
  orq.tentarNovamente(tid, { forcar: !!(req.body && req.body.forcar) });
  repo.auditar(req.usuario.id, 'tentar_novamente', `tarefa:${tid}`, null, ip(req));
  res.json({ ok: true });
}));
app.get('/api/tarefas/:id/historico', auth.exigir('ver'), h((req, res) => {
  res.json(db.prepare('SELECT status, mensagem, criado_em FROM tarefa_eventos WHERE tarefa_id=? ORDER BY id').all(id(req.params.id)));
}));
// Conferência humana do resultado (nunca "negativa" sem verificação)
app.post('/api/tarefas/:id/conferir', auth.exigir('documentos'), h((req, res) => {
  const tid = id(req.params.id);
  const t = repo.tarefa(tid);
  if (!t || !['emitida', 'positiva', 'negativa'].includes(t.status)) return res.status(409).json({ erro: 'Só é possível conferir certidões emitidas.' });
  const r = req.body.resultado;
  if (!['emitida', 'positiva', 'negativa'].includes(r)) return res.status(400).json({ erro: 'Resultado inválido' });
  if (!db.prepare('SELECT 1 FROM documentos WHERE tarefa_id=?').get(tid)) return res.status(409).json({ erro: 'Sem PDF oficial não é possível conferir.' });
  repo.atualizarTarefa(tid, { status: r, resultado_conferido: 1, validade_ate: req.body.validade_ate || t.validade_ate, mensagem: `Conferido por ${req.usuario.nome}` }, `Resultado conferido: ${STATUS[r]}`);
  repo.auditar(req.usuario.id, 'conferir_resultado', `tarefa:${tid}`, { resultado: r }, ip(req));
  orq.eventos.emit('evento', { tipo: 'tarefa', id: tid, pessoa_id: t.pessoa_id, status: r });
  res.json({ ok: true });
}));
app.put('/api/tarefas/:id', auth.exigir('documentos'), h((req, res) => {
  const tid = id(req.params.id);
  const campos = {};
  if (req.body.protocolo !== undefined) campos.protocolo = String(req.body.protocolo).slice(0, 60) || null;
  if (req.body.validade_ate !== undefined) { if (req.body.validade_ate && !/^\d{4}-\d{2}-\d{2}$/.test(req.body.validade_ate)) return res.status(400).json({ erro: 'Data inválida' }); campos.validade_ate = req.body.validade_ate || null; }
  repo.atualizarTarefa(tid, campos, 'Dados atualizados manualmente');
  repo.auditar(req.usuario.id, 'editar_tarefa', `tarefa:${tid}`, campos, ip(req));
  res.json({ ok: true });
}));
// PDF recebido fora do robô (ex.: TJMG envia por e-mail)
app.post('/api/tarefas/:id/documento', auth.exigir('documentos'), upload.single('arquivo'), h(async (req, res) => {
  const tid = id(req.params.id);
  const t = repo.tarefa(tid);
  if (!t) return res.status(404).json({ erro: 'Tarefa não encontrada' });
  if (!req.file) return res.status(400).json({ erro: 'Envie o PDF.' });
  const a = await analisarPdf(req.file.buffer).catch((e) => { throw Object.assign(e, { status: 400 }); });
  repo.salvarDocumento({ tarefaId: tid, pessoaId: t.pessoa_id, buffer: req.file.buffer, nomeOriginal: req.file.originalname, origem: 'manual', textoResumo: a.texto.slice(0, 4000) });
  repo.atualizarTarefa(tid, { status: a.resultado, emitida_em: a.emitida_em || new Date().toISOString().slice(0, 10), validade_ate: a.validade_ate, codigo_validacao: a.codigo_validacao, resultado_conferido: 0, mensagem: a.motivo }, 'PDF anexado manualmente');
  db.prepare("UPDATE intervencoes SET status='resolvida', resposta_por=?, resolvida_em=datetime('now') WHERE tarefa_id=? AND status='aberta' AND tipo='verificar_envio'").run(req.usuario.id, tid);
  repo.auditar(req.usuario.id, 'anexar_pdf', `tarefa:${tid}`, { nome: req.file.originalname }, ip(req));
  orq.eventos.emit('evento', { tipo: 'tarefa', id: tid, pessoa_id: t.pessoa_id, status: a.resultado });
  res.json({ ok: true, resultado: a.resultado, motivo: a.motivo });
}));

// ---------------- Diagnóstico (auditoria por certidão) ----------------
app.get('/api/diagnostico', auth.exigir('ver'), h((req, res) => {
  const filtro = req.query.pessoa ? 'WHERE t.pessoa_id=@p' : '';
  // só a solicitação mais recente de cada pessoa/portal/tipo
  const tarefas = db.prepare(`SELECT t.* FROM tarefas t ${filtro} ${filtro ? 'AND' : 'WHERE'} t.id = (SELECT MAX(id) FROM tarefas x WHERE x.pessoa_id=t.pessoa_id AND x.portal=t.portal AND x.tipo=t.tipo) ORDER BY t.pessoa_id, t.id`).all(req.query.pessoa ? { p: id(req.query.pessoa) } : {});
  const linhas = tarefas.map((t) => {
    const d = diag.diagnosticoTarefa(t);
    const p = registro.portais[t.portal];
    return { ...d, portal_nome: p ? p.nome : t.portal, tipo_nome: p ? (p.tipos.find((x) => x.id === t.tipo) || {}).nome : t.tipo, pessoa_id: t.pessoa_id, execucoes: undefined, n_execucoes: d.execucoes.length };
  });
  const n = linhas.length, emit = linhas.filter((l) => ['emitida', 'positiva', 'negativa'].includes(l.status)).length;
  const cat = (c) => linhas.filter((l) => l.categoria === c && !['emitida', 'positiva', 'negativa'].includes(l.status)).length;
  res.json({
    resumo: { total: n, emitidas: emit, taxa_emissao: n ? Math.round((emit / n) * 1000) / 10 : 0,
      intervencoes_obrigatorias: cat('exigencia'), falhas_tecnicas: cat('tecnica'), dependem_do_orgao: cat('orgao'), configuracao_pendente: cat('config'), sem_resposta: cat('operador') },
    linhas,
  });
}));
app.get('/api/tarefas/:id/diagnostico', auth.exigir('ver'), h((req, res) => {
  const t = repo.tarefa(id(req.params.id));
  if (!t) return res.status(404).json({ erro: 'Não encontrada' });
  res.json({ ...diag.diagnosticoTarefa(t), etapas: diag.ETAPAS });
}));

// ---------------- Documentos ----------------
app.get('/api/documentos', auth.exigir('documentos'), h((req, res) => {
  const rows = db.prepare(`SELECT d.id, d.tarefa_id, d.pessoa_id, d.nome_original, d.tamanho, d.origem, d.criado_em, d.sha256,
    t.portal, t.tipo, t.status, t.protocolo, t.emitida_em, t.validade_ate, t.codigo_validacao, t.resultado_conferido, p.cpf_mask, p.nome_enc
    FROM documentos d JOIN tarefas t ON t.id=d.tarefa_id JOIN pessoas p ON p.id=d.pessoa_id
    ${req.query.pessoa ? 'WHERE d.pessoa_id=@p' : ''} ORDER BY d.id DESC LIMIT 500`).all(req.query.pessoa ? { p: id(req.query.pessoa) } : {});
  res.json(rows.map((r) => ({ ...r, nome: C.dec(r.nome_enc), nome_enc: undefined })));
}));
app.get('/api/documentos/:id/arquivo', auth.exigir('documentos'), h((req, res) => {
  const d = repo.lerDocumento(id(req.params.id));
  if (!d) return res.status(404).json({ erro: 'Não encontrado' });
  const baixar = req.query.baixar === '1';
  repo.auditar(req.usuario.id, baixar ? 'baixar_pdf' : 'abrir_pdf', `documento:${d.id}`, null, ip(req));
  const t = repo.tarefa(d.tarefa_id);
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': `${baixar ? 'attachment' : 'inline'}; filename="${t.portal}-${t.tipo}-${d.id}.pdf"` });
  res.send(d.buffer);
}));
app.get('/api/documentos/:id/autenticidade', auth.exigir('documentos'), h((req, res) => {
  const d = repo.lerDocumento(id(req.params.id));
  if (!d) return res.status(404).json({ erro: 'Não encontrado' });
  const t = repo.tarefa(d.tarefa_id);
  const p = registro.portais[t.portal];
  const integro = crypto.createHash('sha256').update(d.buffer).digest('hex') === d.sha256;
  repo.auditar(req.usuario.id, 'verificar_autenticidade', `documento:${d.id}`, { integro }, ip(req));
  res.json({ integro, sha256: d.sha256, codigo_validacao: t.codigo_validacao, protocolo: t.protocolo, url_validacao: p && p.urlValidacao, emitida_em: t.emitida_em });
}));
app.get('/api/pessoas/:id/zip', auth.exigir('documentos'), h((req, res) => {
  const pid = id(req.params.id);
  const docs = db.prepare('SELECT d.id, t.portal, t.tipo, t.status FROM documentos d JOIN tarefas t ON t.id=d.tarefa_id WHERE d.pessoa_id=? ORDER BY d.id').all(pid);
  if (!docs.length) return res.status(404).json({ erro: 'Nenhum PDF para esta pessoa.' });
  repo.auditar(req.usuario.id, 'baixar_zip', `pessoa:${pid}`, { documentos: docs.length }, ip(req));
  const p = repo.lerPessoa(pid);
  const nome = p.nome.split(' ')[0].normalize('NFD').replace(/[^\w]/g, '');
  res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="certidoes-${nome}-${pid}.zip"` });
  const zip = novoZip();
  zip.on('error', () => res.end());
  zip.pipe(res);
  for (const d of docs) zip.append(repo.lerDocumento(d.id).buffer, { name: `${d.portal}-${d.tipo}-${d.status}-${d.id}.pdf` });
  zip.finalize();
}));

// ---------------- Intervenção humana ----------------
app.get('/api/intervencoes', auth.exigir('intervir'), h((req, res) => {
  const rows = db.prepare(`SELECT i.*, t.portal, t.tipo tipo_certidao, t.pessoa_id, p.cpf_mask, p.nome_enc FROM intervencoes i
    JOIN tarefas t ON t.id=i.tarefa_id JOIN pessoas p ON p.id=t.pessoa_id WHERE i.status='aberta' ORDER BY i.id`).all();
  res.json(rows.map((r) => ({ ...r, nome: C.dec(r.nome_enc), nome_enc: undefined, ao_vivo: orq.intervencoesAtivas.has(r.id) })));
}));
app.get('/api/intervencoes/:id/tela', auth.exigir('intervir'), h(async (req, res) => {
  const png = await orq.telaIntervencao(id(req.params.id), req.query.inteira === '1');
  if (!png) return res.status(404).end();
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).send(png);
}));
app.post('/api/intervencoes/:id/acao', auth.exigir('intervir'), h(async (req, res) => {
  const ivId = id(req.params.id);
  const r = await orq.agirIntervencao(ivId, req.body || {}, req.usuario.id);
  if (!['clique', 'digitar', 'tecla', 'rolar'].includes(req.body.acao)) repo.auditar(req.usuario.id, 'intervencao_' + req.body.acao, `intervencao:${ivId}`, null, ip(req));
  res.json(r);
}));

// ---------------- Eventos em tempo real (SSE) ----------------
app.get('/api/eventos', auth.exigir('ver'), (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const enviar = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  orq.eventos.on('evento', enviar);
  req.on('close', () => { clearInterval(ping); orq.eventos.off('evento', enviar); });
});

// ---------------- Auditoria e usuários ----------------
app.get('/api/auditoria', auth.exigir('auditoria'), h((req, res) => {
  res.json(db.prepare('SELECT a.*, u.nome usuario FROM auditoria a LEFT JOIN usuarios u ON u.id=a.usuario_id ORDER BY a.id DESC LIMIT 500').all());
}));
app.get('/api/usuarios', auth.exigir('usuarios'), (req, res) => res.json(db.prepare('SELECT id, nome, email, papel, ativo, criado_em FROM usuarios').all()));
app.post('/api/usuarios', auth.exigir('usuarios'), h((req, res) => {
  const novo = auth.criarUsuario(req.body);
  repo.auditar(req.usuario.id, 'criar_usuario', `usuario:${novo}`, { papel: req.body.papel }, ip(req));
  res.status(201).json({ id: novo });
}));
app.put('/api/usuarios/:id', auth.exigir('usuarios'), h((req, res) => {
  const uid = id(req.params.id);
  if (uid === req.usuario.id && req.body.ativo === false) return res.status(400).json({ erro: 'Você não pode desativar a si mesmo.' });
  if (req.body.ativo !== undefined) { db.prepare('UPDATE usuarios SET ativo=? WHERE id=?').run(req.body.ativo ? 1 : 0, uid); if (!req.body.ativo) db.prepare('DELETE FROM sessoes WHERE usuario_id=?').run(uid); }
  if (req.body.papel && auth.PERMISSOES[req.body.papel]) db.prepare('UPDATE usuarios SET papel=? WHERE id=?').run(req.body.papel, uid);
  repo.auditar(req.usuario.id, 'editar_usuario', `usuario:${uid}`, req.body, ip(req));
  res.json({ ok: true });
}));

// ---------------- Configurações ----------------
app.get('/api/configuracoes', auth.exigir('usuarios'), (req, res) => {
  const s = repo.solicitanteTJMG();
  const ia = agente.configIA();
  res.json({ tjmg_nome: s.nome, tjmg_cpf: s.cpf ? C.mascararCpf(s.cpf) : '', tjmg_email: s.email,
    navegador_visivel: repo.lerConfig('navegador_visivel') === '1',
    ia_provedor: ia.provedor, ia_modelo: ia.modelo, ia_chave: ia.chave ? '••••' + ia.chave.slice(-4) : '',
    provedores: Object.fromEntries(Object.entries(agente.PROVEDORES).map(([k, v]) => [k, { nome: v.nome, modelo: v.modelo, chave: v.chave }])) });
});
app.get('/api/configuracoes/avisos', auth.exigir('usuarios'), (req, res) => {
  const c = notificador.cfg();
  res.json({ canal: c.canal, telefone: c.telefone, topico: c.topico, apikey: c.apikey ? '••••' : '', url_base: c.url_base, ips: c.ips, url_salva: !!repo.lerConfig('notif_url_base') });
});
app.put('/api/configuracoes/avisos', auth.exigir('usuarios'), h((req, res) => {
  const b = req.body || {};
  if (b.canal !== undefined && !['', 'whatsapp', 'ntfy'].includes(b.canal)) return res.status(400).json({ erro: 'Canal inválido.' });
  if (b.canal !== undefined) repo.gravarConfig('notif_canal', b.canal);
  if (b.telefone !== undefined) repo.gravarConfig('notif_telefone', String(b.telefone).replace(/[^\d+]/g, ''));
  if (b.apikey) repo.gravarConfig('notif_apikey', String(b.apikey).trim());
  if (b.topico !== undefined) repo.gravarConfig('notif_topico', String(b.topico).trim().replace(/[^\w-]/g, ''));
  if (b.url_base !== undefined) repo.gravarConfig('notif_url_base', String(b.url_base).trim());
  repo.auditar(req.usuario.id, 'editar_avisos', b.canal || null, null, ip(req));
  res.json({ ok: true });
}));
app.post('/api/configuracoes/avisos/teste', auth.exigir('usuarios'), h(async (req, res) => {
  const ok = await notificador.enviar('Central de Certidões: aviso de teste. Se você recebeu, está tudo certo! ✅', `${notificador.cfg().url_base}/#intervencoes`)
    .catch((e) => { throw Object.assign(e, { status: 502 }); });
  if (!ok) return res.status(400).json({ erro: 'Escolha um canal e preencha os dados antes de testar.' });
  res.json({ ok: true });
}));
app.put('/api/configuracoes/navegador', auth.exigir('usuarios'), h((req, res) => {
  repo.gravarConfig('navegador_visivel', req.body && req.body.visivel ? '1' : '');
  repo.auditar(req.usuario.id, 'editar_navegador', null, { visivel: !!(req.body && req.body.visivel) }, ip(req));
  res.json({ ok: true });
}));
app.put('/api/configuracoes/ia', auth.exigir('usuarios'), h((req, res) => {
  const b = req.body || {};
  if (b.ia_provedor && !agente.PROVEDORES[b.ia_provedor]) return res.status(400).json({ erro: 'Provedor inválido.' });
  if (b.ia_provedor) repo.gravarConfig('ia_provedor', b.ia_provedor);
  if (b.ia_modelo !== undefined) repo.gravarConfig('ia_modelo', String(b.ia_modelo).trim());
  if (b.ia_chave) repo.gravarConfig('ia_chave', String(b.ia_chave).trim());
  if (b.remover_chave) repo.gravarConfig('ia_chave', '');
  repo.auditar(req.usuario.id, 'editar_ia', b.ia_provedor || null, null, ip(req));
  res.json({ ok: true });
}));
app.post('/api/agente', auth.exigir('ver'), h(async (req, res) => {
  const msgs = Array.isArray(req.body && req.body.mensagens) ? req.body.mensagens : [];
  if (!msgs.length) return res.status(400).json({ erro: 'Mensagem vazia.' });
  const r = await agente.conversar(msgs, { usuario: req.usuario, permissoes: auth.PERMISSOES[req.usuario.papel], ip: ip(req) });
  res.json(r);
}));
app.put('/api/configuracoes', auth.exigir('usuarios'), h((req, res) => {
  const b = req.body || {};
  if (b.tjmg_cpf && !C.cpfValido(b.tjmg_cpf)) return res.status(400).json({ erro: 'CPF do solicitante inválido.' });
  if (b.tjmg_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.tjmg_email)) return res.status(400).json({ erro: 'E-mail inválido.' });
  if (b.tjmg_nome !== undefined) repo.gravarConfig('tjmg_nome', String(b.tjmg_nome).trim().toUpperCase());
  if (b.tjmg_cpf) repo.gravarConfig('tjmg_cpf', C.onlyDigits(b.tjmg_cpf));
  if (b.tjmg_email !== undefined) repo.gravarConfig('tjmg_email', String(b.tjmg_email).trim());
  repo.auditar(req.usuario.id, 'editar_configuracoes', 'tjmg_solicitante', null, ip(req));
  const n = orq.tentarPendencias();
  res.json({ ok: true, reenfileiradas: n });
}));

// ---------------- Retenção (LGPD) ----------------
function aplicarRetencao() {
  if (process.env.RETENCAO_AUTOMATICA !== 'true') return 0;
  const vencidas = db.prepare("SELECT id FROM pessoas WHERE reter_ate IS NOT NULL AND reter_ate < date('now')").all();
  for (const p of vencidas) { repo.excluirPessoa(p.id); repo.auditar(null, 'retencao_exclusao', `pessoa:${p.id}`, null, 'sistema'); }
  db.prepare("DELETE FROM sessoes WHERE expira_em < datetime('now')").run();
  db.prepare("DELETE FROM tentativas_login WHERE criado_em < datetime('now','-1 day')").run();
  return vencidas.length;
}
app.get('/api/retencao', auth.exigir('usuarios'), (req, res) => res.json({
  automatica: process.env.RETENCAO_AUTOMATICA === 'true', dias: config.retencaoDias,
  vencidas: db.prepare("SELECT COUNT(*) n FROM pessoas WHERE reter_ate < date('now')").get().n,
}));

app.use('/api', (req, res) => res.status(404).json({ erro: 'Rota não encontrada' }));

function iniciar() {
  orq.iniciar();
  notificador.iniciar(orq.eventos);
  setInterval(aplicarRetencao, 24 * 3600e3).unref();
  aplicarRetencao();
  // Hospedagens sem terminal (ex.: Render grátis): cria o 1º administrador a partir das variáveis de ambiente
  if (!db.prepare('SELECT COUNT(*) n FROM usuarios').get().n && process.env.ADMIN_EMAIL && process.env.ADMIN_SENHA) {
    try { auth.criarUsuario({ nome: process.env.ADMIN_NOME || 'Administrador', email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_SENHA, papel: 'admin' }); console.log(`Administrador ${process.env.ADMIN_EMAIL} criado.`); }
    catch (e) { console.error('Falha ao criar administrador:', e.message); }
  }
  if (!db.prepare('SELECT COUNT(*) n FROM usuarios').get().n) console.log('\n⚠  Nenhum usuário. Crie o administrador:  npm run criar-admin\n');
  return app.listen(config.port, () => console.log(`Central de Certidões rodando em http://localhost:${config.port}`));
}

if (require.main === module) {
  const srv = iniciar();
  const sair = async () => { await orq.encerrar(); srv.close(); process.exit(0); };
  process.on('SIGINT', sair); process.on('SIGTERM', sair);
}

module.exports = { app, iniciar };
