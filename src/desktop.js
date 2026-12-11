'use strict';
// Inicializador do software no Windows: sobe o servidor em segundo plano e abre o painel no navegador.
//   node src/desktop.js          -> abre (e inicia, se preciso)
//   node src/desktop.js --parar  -> encerra
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, exec } = require('child_process');

const base = path.join(process.env.LOCALAPPDATA || process.env.HOME || __dirname, 'CentralCertidoes');
const PORTA = 3790;
const URL = `http://localhost:${PORTA}`;
fs.mkdirSync(path.join(base, 'dados'), { recursive: true });
const cfg = path.join(base, 'config.env');
if (!fs.existsSync(cfg)) {
  fs.writeFileSync(cfg, [
    '# Configurações da Central de Certidões (edite e reinicie o programa)',
    'ROBOS_SIMULTANEOS=3',
    'HEADLESS=true',
    'INTERVENCAO_TIMEOUT_MIN=15',
    'MAX_TENTATIVAS=3',
    'RETENCAO_DIAS=365',
    '# TJMG: pessoa/e-mail da escola que recebe o código e a certidão',
    'TJMG_SOLICITANTE_NOME=',
    'TJMG_SOLICITANTE_CPF=',
    'TJMG_SOLICITANTE_EMAIL=',
    '',
  ].join('\r\n'));
}
const pidFile = path.join(base, 'servidor.pid');

const ativo = () => new Promise((ok) => {
  const r = http.get(URL + '/api/setup', { timeout: 1500 }, (res) => { res.resume(); ok(true); });
  r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false); });
});
const abrir = () => exec(process.platform === 'win32' ? `start "" "${URL}"` : `xdg-open ${URL}`);
const logFile = path.join(base, 'registro.log');
const mostrarErro = (msg) => {
  fs.appendFileSync(logFile, `\n[${new Date().toLocaleString('pt-BR')}] ERRO AO ABRIR: ${msg}\n`);
  if (process.platform === 'win32') exec(`notepad "${logFile}"`);
};

(async () => {
  if (process.argv.includes('--parar')) {
    try { process.kill(Number(fs.readFileSync(pidFile, 'utf8'))); } catch { /* já parado */ }
    fs.rmSync(pidFile, { force: true });
    return;
  }
  if (await ativo()) return abrir();
  const log = fs.openSync(logFile, 'a');
  const filho = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    detached: true, windowsHide: true, stdio: ['ignore', log, log],
    // HEADLESS=false: no computador da escola os robôs usam janelas reais do Chrome,
    // que vêm para a frente quando um portal pede "Não sou um robô".
    env: { ...process.env, PORT: String(PORTA), DATA_DIR: path.join(base, 'dados'), CONFIG_FILE: cfg, NODE_ENV: 'production', HEADLESS: 'false' },
  });
  let saiu = null;
  filho.on('exit', (c) => { saiu = c; });
  fs.writeFileSync(pidFile, String(filho.pid));
  filho.unref();
  for (let i = 0; i < 80; i++) {
    if (await ativo()) return abrir();
    if (saiu !== null) return mostrarErro(`o servidor fechou (código ${saiu}). Veja as linhas acima.`);
    await new Promise((r) => setTimeout(r, 500));
  }
  mostrarErro('o servidor não respondeu em 40 segundos.');
})().catch((e) => { try { mostrarErro(e.stack || e.message); } catch { /* sem saída */ } });
