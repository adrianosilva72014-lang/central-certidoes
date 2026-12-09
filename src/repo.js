'use strict';
// Acesso a dados: pessoas (com criptografia), tarefas, documentos, auditoria.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const C = require('./crypto');

fs.mkdirSync(config.docsDir, { recursive: true });
fs.mkdirSync(config.shotsDir, { recursive: true });

const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

// ---------- Auditoria ----------
function auditar(usuarioId, acao, alvo, detalhes, ip) {
  db.prepare('INSERT INTO auditoria (usuario_id, acao, alvo, detalhes, ip) VALUES (?,?,?,?,?)')
    .run(usuarioId || null, acao, alvo || null, detalhes ? JSON.stringify(detalhes) : null, ip || null);
}

// ---------- Pessoas ----------
const CAMPOS = ['nome', 'cpf', 'rg', 'rg_uf', 'nascimento', 'mae', 'pai', 'titulo', 'comarca', 'estado', 'email', 'tipo_cadastro'];

function validarPessoa(p) {
  const erros = [];
  if (!p.nome || String(p.nome).trim().length < 3) erros.push('Nome completo é obrigatório.');
  if (!C.cpfValido(p.cpf)) erros.push('CPF inválido.');
  if (p.nascimento && !/^\d{4}-\d{2}-\d{2}$/.test(p.nascimento)) erros.push('Data de nascimento inválida.');
  if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) erros.push('E-mail inválido.');
  if (!p.base_legal) erros.push('Informe a base legal / consentimento (LGPD).');
  return erros;
}

function salvarPessoa(p, usuarioId) {
  const cpf = C.onlyDigits(p.cpf);
  const dias = config.retencaoDias;
  const vals = {
    cpf_idx: C.blindIndex(cpf), cpf_mask: C.mascararCpf(cpf),
    nome_enc: C.enc(String(p.nome).trim().toUpperCase()), cpf_enc: C.enc(cpf),
    rg_enc: C.enc(p.rg), rg_uf: p.rg_uf || null, nascimento_enc: C.enc(p.nascimento),
    mae_enc: C.enc(p.mae && String(p.mae).trim().toUpperCase()), pai_enc: C.enc(p.pai && String(p.pai).trim().toUpperCase()),
    titulo_enc: C.enc(C.onlyDigits(p.titulo) || null), comarca: p.comarca || null, estado: p.estado || null,
    email_enc: C.enc(p.email), tipo_cadastro: p.tipo_cadastro || null,
    base_legal: p.base_legal, consentimento_em: p.consentimento_em || now(), consentimento_por: p.consentimento_por || null,
    consentimento_obs: p.consentimento_obs || null,
  };
  if (p.id) {
    const sets = Object.keys(vals).map((k) => `${k}=@${k}`).join(',');
    db.prepare(`UPDATE pessoas SET ${sets}, atualizado_em=datetime('now') WHERE id=@id`).run({ ...vals, id: p.id });
    return p.id;
  }
  const existe = db.prepare('SELECT id FROM pessoas WHERE cpf_idx=?').get(vals.cpf_idx);
  if (existe) { const e = new Error('Já existe cadastro com este CPF.'); e.status = 409; e.id = existe.id; throw e; }
  const cols = Object.keys(vals);
  const r = db.prepare(`INSERT INTO pessoas (${cols.join(',')}, reter_ate, criado_por) VALUES (${cols.map((c) => '@' + c).join(',')}, date('now', '+${dias} days'), @criado_por)`)
    .run({ ...vals, criado_por: usuarioId || null });
  return r.lastInsertRowid;
}

function lerPessoa(id) {
  const r = db.prepare('SELECT * FROM pessoas WHERE id=?').get(id);
  if (!r) return null;
  return {
    id: r.id, nome: C.dec(r.nome_enc), cpf: C.dec(r.cpf_enc), cpf_mask: r.cpf_mask, rg: C.dec(r.rg_enc), rg_uf: r.rg_uf || '',
    nascimento: C.dec(r.nascimento_enc), mae: C.dec(r.mae_enc), pai: C.dec(r.pai_enc), titulo: C.dec(r.titulo_enc),
    comarca: r.comarca || '', estado: r.estado || '', email: C.dec(r.email_enc), tipo_cadastro: r.tipo_cadastro || '',
    base_legal: r.base_legal, consentimento_em: r.consentimento_em, consentimento_por: r.consentimento_por,
    consentimento_obs: r.consentimento_obs, reter_ate: r.reter_ate, criado_em: r.criado_em, atualizado_em: r.atualizado_em,
  };
}

function listarPessoas(busca) {
  const rows = db.prepare(`
    SELECT p.id, p.nome_enc, p.cpf_mask, p.tipo_cadastro, p.atualizado_em,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id) total,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id AND t.status IN ('emitida','positiva','negativa')) emitidas,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id AND t.status IN ('erro','nova_tentativa')) erros,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id AND t.status='aguardando_intervencao') intervencao,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id AND t.status IN ('em_processamento','solicitada','aguardando_orgao','aguardando_solicitacao')) andamento,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id=p.id AND t.status='positiva') positivas,
      (SELECT MAX(atualizado_em) FROM tarefas t WHERE t.pessoa_id=p.id) ult_tarefa
    FROM pessoas p ORDER BY p.atualizado_em DESC`).all();
  let lista = rows.map((r) => ({
    id: r.id, nome: C.dec(r.nome_enc), cpf_mask: r.cpf_mask, tipo_cadastro: r.tipo_cadastro,
    total: r.total, emitidas: r.emitidas, erros: r.erros, intervencao: r.intervencao, andamento: r.andamento, positivas: r.positivas,
    atualizado_em: r.ult_tarefa && r.ult_tarefa > r.atualizado_em ? r.ult_tarefa : r.atualizado_em,
  }));
  if (busca) {
    const b = busca.toUpperCase().trim(), dig = C.onlyDigits(busca);
    lista = lista.filter((p) => p.nome.includes(b) || (dig.length === 11 && db.prepare('SELECT 1 FROM pessoas WHERE id=? AND cpf_idx=?').get(p.id, C.blindIndex(dig))));
  }
  return lista;
}

function excluirPessoa(id) {
  for (const d of db.prepare('SELECT arquivo FROM documentos WHERE pessoa_id=?').all(id)) {
    fs.rmSync(path.join(config.docsDir, d.arquivo), { force: true });
  }
  for (const i of db.prepare('SELECT i.captura FROM intervencoes i JOIN tarefas t ON t.id=i.tarefa_id WHERE t.pessoa_id=?').all(id)) {
    if (i.captura) fs.rmSync(path.join(config.shotsDir, i.captura), { force: true });
  }
  db.prepare('DELETE FROM pessoas WHERE id=?').run(id);
}

// ---------- Tarefas ----------
function tarefa(id) { return db.prepare('SELECT * FROM tarefas WHERE id=?').get(id); }
function atualizarTarefa(id, campos, mensagemEvento) {
  const keys = Object.keys(campos);
  if (keys.length) db.prepare(`UPDATE tarefas SET ${keys.map((k) => `${k}=@${k}`).join(',')}, atualizado_em=datetime('now') WHERE id=@id`).run({ ...campos, id });
  if (campos.status || mensagemEvento) {
    db.prepare('INSERT INTO tarefa_eventos (tarefa_id, status, mensagem) VALUES (?,?,?)')
      .run(id, campos.status || null, mensagemEvento || campos.mensagem || null);
  }
}
function tarefasDaPessoa(pessoaId) {
  return db.prepare(`SELECT t.*, (SELECT id FROM documentos d WHERE d.tarefa_id=t.id ORDER BY d.id DESC LIMIT 1) documento_id,
    (SELECT id FROM intervencoes i WHERE i.tarefa_id=t.id AND i.status='aberta' ORDER BY i.id DESC LIMIT 1) intervencao_id
    FROM tarefas t WHERE pessoa_id=? ORDER BY t.id DESC`).all(pessoaId);
}

// ---------- Documentos (PDF criptografado em disco) ----------
function salvarDocumento({ tarefaId, pessoaId, buffer, nomeOriginal, origem, textoResumo }) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const dup = db.prepare('SELECT id FROM documentos WHERE tarefa_id=? AND sha256=?').get(tarefaId, sha256);
  if (dup) return dup.id;
  const arquivo = `${pessoaId}/${tarefaId}-${Date.now()}.pdf.enc`;
  fs.mkdirSync(path.join(config.docsDir, String(pessoaId)), { recursive: true });
  fs.writeFileSync(path.join(config.docsDir, arquivo), C.encryptBuffer(buffer), { mode: 0o600 });
  const r = db.prepare('INSERT INTO documentos (tarefa_id, pessoa_id, arquivo, nome_original, sha256, tamanho, origem, texto_resumo) VALUES (?,?,?,?,?,?,?,?)')
    .run(tarefaId, pessoaId, arquivo, nomeOriginal || null, sha256, buffer.length, origem || 'robo', textoResumo || null);
  return r.lastInsertRowid;
}
function lerDocumento(id) {
  const d = db.prepare('SELECT * FROM documentos WHERE id=?').get(id);
  if (!d) return null;
  return { ...d, buffer: C.decryptBuffer(fs.readFileSync(path.join(config.docsDir, d.arquivo))) };
}

// ---------- Configurações (valores criptografados) ----------
function lerConfig(chave) { const r = db.prepare('SELECT valor FROM configuracoes WHERE chave=?').get(chave); return r ? C.dec(r.valor) : ''; }
function gravarConfig(chave, valor) {
  if (valor === null || valor === undefined || valor === '') db.prepare('DELETE FROM configuracoes WHERE chave=?').run(chave);
  else db.prepare('INSERT INTO configuracoes (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor').run(chave, C.enc(valor));
}
function solicitanteTJMG() {
  const env = config.tjmgSolicitante;
  return { nome: lerConfig('tjmg_nome') || env.nome, cpf: lerConfig('tjmg_cpf') || env.cpf, email: lerConfig('tjmg_email') || env.email };
}

module.exports = { lerConfig, gravarConfig, solicitanteTJMG, now, auditar, CAMPOS, validarPessoa, salvarPessoa, lerPessoa, listarPessoas, excluirPessoa, tarefa, atualizarTarefa, tarefasDaPessoa, salvarDocumento, lerDocumento };
