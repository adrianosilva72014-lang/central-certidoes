'use strict';
const path = require('path');
const fs = require('fs');

// Carrega .env simples (sem dependência externa)
for (const envFile of [process.env.CONFIG_FILE, path.join(__dirname, '..', '.env')].filter(Boolean)) {
  if (!fs.existsSync(envFile)) continue;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined && m[2] !== '') process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true });

module.exports = {
  port: Number(process.env.PORT || 3000),
  dataDir,
  dbFile: path.join(dataDir, 'central.db'),
  docsDir: path.join(dataDir, 'documentos'),       // privado: nunca servido como estático
  shotsDir: path.join(dataDir, 'capturas'),         // capturas para intervenção humana
  // Chave mestra AES-256 (64 hex). OBRIGATÓRIA em produção.
  masterKey: process.env.MASTER_KEY || '',
  // Sem MASTER_KEY: a chave é gerada uma vez e guardada neste arquivo (faça backup dele!)
  keyFile: process.env.KEY_FILE || path.join(dataDir, 'chave-mestra.key'),
  // Navegador: headless=false mostra a janela no PC do servidor (bom para CAPTCHA de clique)
  headless: process.env.HEADLESS !== 'false',
  chromePath: process.env.CHROME_PATH || undefined,
  concurrency: Number(process.env.ROBOS_SIMULTANEOS || 2),
  humanTimeoutMin: Number(process.env.INTERVENCAO_TIMEOUT_MIN || 15),
  maxTentativas: Number(process.env.MAX_TENTATIVAS || 3),
  retencaoDias: Number(process.env.RETENCAO_DIAS || 365),
  sessionHoras: Number(process.env.SESSAO_HORAS || 8),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // TJMG/RUPE exige um SOLICITANTE (quem pede a certidão) com e-mail para receber o código e a certidão.
  tjmgSolicitante: { nome: process.env.TJMG_SOLICITANTE_NOME || '', cpf: process.env.TJMG_SOLICITANTE_CPF || '', email: process.env.TJMG_SOLICITANTE_EMAIL || '' },
  // Permite registrar portais de teste (usado nos testes automatizados)
  portaisTeste: process.env.PORTAIS_TESTE === 'true',
};
