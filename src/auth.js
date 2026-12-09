'use strict';
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const C = require('./crypto');
const repo = require('./repo');

const PERMISSOES = {
  admin: ['ver', 'cadastrar', 'solicitar', 'intervir', 'documentos', 'excluir', 'usuarios', 'auditoria', 'ver_dados'],
  operador: ['ver', 'cadastrar', 'solicitar', 'intervir', 'documentos', 'ver_dados'],
  auditor: ['ver', 'auditoria'],
};

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
function cookies(req) {
  const out = {};
  for (const p of String(req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}

function login(email, senha, ip) {
  const recentes = db.prepare("SELECT COUNT(*) n FROM tentativas_login WHERE ip=? AND criado_em > datetime('now','-15 minutes')").get(ip).n;
  if (recentes >= 8) throw Object.assign(new Error('Muitas tentativas. Aguarde 15 minutos.'), { status: 429 });
  const u = db.prepare('SELECT * FROM usuarios WHERE email=? AND ativo=1').get(String(email || '').toLowerCase().trim());
  if (!u || !C.conferirSenha(String(senha || ''), u.senha_hash)) {
    db.prepare('INSERT INTO tentativas_login (ip) VALUES (?)').run(ip);
    repo.auditar(null, 'login_falhou', email, null, ip);
    throw Object.assign(new Error('E-mail ou senha inválidos.'), { status: 401 });
  }
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(`INSERT INTO sessoes (token_hash, usuario_id, expira_em, ip) VALUES (?,?,datetime('now','+${config.sessionHoras} hours'),?)`).run(hashToken(token), u.id, ip);
  repo.auditar(u.id, 'login', null, null, ip);
  return { token, usuario: { id: u.id, nome: u.nome, email: u.email, papel: u.papel } };
}

function cookieSessao(token, maxAge) {
  return `cc_sessao=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAge}${config.cookieSecure ? '; Secure' : ''}`;
}

function middleware(req, res, next) {
  const tok = cookies(req).cc_sessao;
  if (tok) {
    const s = db.prepare("SELECT u.id, u.nome, u.email, u.papel FROM sessoes s JOIN usuarios u ON u.id=s.usuario_id WHERE s.token_hash=? AND s.expira_em > datetime('now') AND u.ativo=1").get(hashToken(tok));
    if (s) { req.usuario = s; req.tokenHash = hashToken(tok); }
  }
  next();
}

function exigir(perm) {
  return (req, res, next) => {
    if (!req.usuario) return res.status(401).json({ erro: 'Faça login.' });
    if (perm && !PERMISSOES[req.usuario.papel].includes(perm)) return res.status(403).json({ erro: 'Sem permissão para esta ação.' });
    // Proteção CSRF: requisições que alteram dados exigem cabeçalho próprio (não enviável por formulários de outros sites)
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Central') !== '1') return res.status(403).json({ erro: 'Requisição bloqueada (CSRF).' });
    next();
  };
}

function criarUsuario({ nome, email, senha, papel }) {
  if (!PERMISSOES[papel]) throw Object.assign(new Error('Papel inválido'), { status: 400 });
  if (!senha || senha.length < 10) throw Object.assign(new Error('A senha deve ter ao menos 10 caracteres.'), { status: 400 });
  return db.prepare('INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES (?,?,?,?)').run(nome, String(email).toLowerCase().trim(), C.hashSenha(senha), papel).lastInsertRowid;
}

module.exports = { PERMISSOES, login, middleware, exigir, criarUsuario, cookieSessao, hashToken };
