'use strict';
// SQLite nativo do Node (sem compilação) — permite empacotar como software Windows.
const _emit = process.emitWarning;
process.emitWarning = (w, ...a) => { if (/SQLite/i.test(String(w && w.message ? w.message : w))) return; return _emit.call(process, w, ...a); };
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const raw = new DatabaseSync(config.dbFile);
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Camada compatível com a API usada no projeto (prepare().run/get/all, exec)
function prepare(sql) {
  const st = raw.prepare(sql);
  const nomes = new Set([...sql.matchAll(/[@:$]([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
  const ajustar = (args) => args.map((a) => {
    if (a && typeof a === 'object' && !Array.isArray(a) && !Buffer.isBuffer(a)) {
      const o = {}; for (const k of Object.keys(a)) if (nomes.has(k)) o[k] = a[k] === undefined ? null : a[k]; return o;
    }
    return a === undefined ? null : a;
  });
  const plain = (r) => (r ? { ...r } : r);
  return {
    run: (...a) => { const r = st.run(...ajustar(a)); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
    get: (...a) => plain(st.get(...ajustar(a))),
    all: (...a) => st.all(...ajustar(a)).map(plain),
  };
}
const db = { prepare, exec: (sql) => raw.exec(sql), close: () => raw.close() };

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
  senha_hash TEXT NOT NULL, papel TEXT NOT NULL CHECK (papel IN ('admin','operador','auditor')),
  ativo INTEGER NOT NULL DEFAULT 1, criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em TEXT NOT NULL, ip TEXT
);
-- Dados pessoais ficam criptografados (colunas *_enc). cpf_idx = índice cego para busca/unicidade.
CREATE TABLE IF NOT EXISTS pessoas (
  id INTEGER PRIMARY KEY,
  cpf_idx TEXT UNIQUE NOT NULL, cpf_mask TEXT NOT NULL,
  nome_enc TEXT NOT NULL, cpf_enc TEXT NOT NULL, rg_enc TEXT, rg_uf TEXT, nascimento_enc TEXT,
  mae_enc TEXT, pai_enc TEXT, titulo_enc TEXT, comarca TEXT, estado TEXT, email_enc TEXT,
  tipo_cadastro TEXT,
  base_legal TEXT NOT NULL, consentimento_em TEXT, consentimento_por TEXT, consentimento_obs TEXT,
  reter_ate TEXT,
  criado_por INTEGER REFERENCES usuarios(id), criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lotes (
  id INTEGER PRIMARY KEY, pessoa_id INTEGER NOT NULL REFERENCES pessoas(id) ON DELETE CASCADE,
  criado_por INTEGER REFERENCES usuarios(id), criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Uma tarefa = uma certidão de um portal para uma pessoa.
CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY,
  pessoa_id INTEGER NOT NULL REFERENCES pessoas(id) ON DELETE CASCADE,
  lote_id INTEGER REFERENCES lotes(id) ON DELETE SET NULL,
  portal TEXT NOT NULL, tipo TEXT NOT NULL DEFAULT 'padrao',
  status TEXT NOT NULL DEFAULT 'aguardando_solicitacao',
  etapa TEXT, protocolo TEXT, tentativas INTEGER NOT NULL DEFAULT 0,
  mensagem TEXT, erro TEXT, codigo_validacao TEXT,
  emitida_em TEXT, validade_ate TEXT, resultado_conferido INTEGER NOT NULL DEFAULT 0,
  proxima_consulta TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')), atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_tarefas_pessoa ON tarefas(pessoa_id);
CREATE INDEX IF NOT EXISTS ix_tarefas_status ON tarefas(status);
CREATE TABLE IF NOT EXISTS tarefa_eventos (
  id INTEGER PRIMARY KEY, tarefa_id INTEGER NOT NULL REFERENCES tarefas(id) ON DELETE CASCADE,
  status TEXT, mensagem TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER PRIMARY KEY, tarefa_id INTEGER NOT NULL REFERENCES tarefas(id) ON DELETE CASCADE,
  pessoa_id INTEGER NOT NULL REFERENCES pessoas(id) ON DELETE CASCADE,
  arquivo TEXT NOT NULL, nome_original TEXT, sha256 TEXT NOT NULL, tamanho INTEGER,
  origem TEXT NOT NULL DEFAULT 'robo', texto_resumo TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS intervencoes (
  id INTEGER PRIMARY KEY, tarefa_id INTEGER NOT NULL REFERENCES tarefas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL, instrucao TEXT, captura TEXT,
  status TEXT NOT NULL DEFAULT 'aberta', resposta_por INTEGER REFERENCES usuarios(id),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')), resolvida_em TEXT
);
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY, usuario_id INTEGER, acao TEXT NOT NULL, alvo TEXT, detalhes TEXT, ip TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS configuracoes (chave TEXT PRIMARY KEY, valor TEXT);
CREATE TABLE IF NOT EXISTS tentativas_login (ip TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now')));
`);

module.exports = db;
