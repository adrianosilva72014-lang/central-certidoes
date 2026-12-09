'use strict';
const Database = require('better-sqlite3');
const config = require('./config');

const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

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
CREATE TABLE IF NOT EXISTS tentativas_login (ip TEXT, criado_em TEXT NOT NULL DEFAULT (datetime('now')));
`);

module.exports = db;
