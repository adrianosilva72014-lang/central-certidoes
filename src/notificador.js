'use strict';
/**
 * Avisos no celular quando um robô precisa de alguém (CAPTCHA, código por e-mail) ou quando uma busca termina.
 * Canais gratuitos:
 *  - WhatsApp via CallMeBot (o número autoriza uma vez e recebe as mensagens)
 *  - ntfy (app gratuito para Android/iPhone, sem cadastro)
 * Várias verificações que surgem juntas viram UMA mensagem (agrupamento de 20 s),
 * para a pessoa resolver tudo de uma vez pelo celular.
 */
const os = require('os');
const db = require('./db');
const repo = require('./repo');
const config = require('./config');
const C = require('./crypto');

const nomesPortal = () => { const r = require('./portals'); return (id) => (r.portais[id] ? r.portais[id].nome.split(' — ')[0] : id); };

function ipsLocais() {
  const out = [];
  for (const lista of Object.values(os.networkInterfaces())) for (const i of lista || []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  return out;
}
function urlBase() {
  const salvo = repo.lerConfig('notif_url_base');
  if (salvo) return salvo.replace(/\/+$/, '');
  const ip = ipsLocais()[0];
  return ip ? `http://${ip}:${config.port}` : `http://localhost:${config.port}`;
}
function cfg() {
  return {
    canal: repo.lerConfig('notif_canal'), telefone: repo.lerConfig('notif_telefone'), apikey: repo.lerConfig('notif_apikey'),
    topico: repo.lerConfig('notif_topico'), url_base: urlBase(), ips: ipsLocais(),
  };
}

async function enviar(texto, link) {
  const c = cfg();
  const corpo = link ? `${texto}\n${link}` : texto;
  if (process.env.NOTIF_URL_TESTE) {                       // usado nos testes automatizados
    await fetch(process.env.NOTIF_URL_TESTE, { method: 'POST', body: corpo });
    return true;
  }
  if (c.canal === 'whatsapp' && c.telefone && c.apikey) {
    const u = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(c.telefone.replace(/\D/g, ''))}&text=${encodeURIComponent(corpo)}&apikey=${encodeURIComponent(c.apikey)}`;
    const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`WhatsApp (CallMeBot) respondeu HTTP ${r.status}`);
    return true;
  }
  if (c.canal === 'ntfy' && c.topico) {
    const headers = { Title: 'Central de Certidoes', Priority: 'high', Tags: 'bell' };
    if (link) headers.Click = link;
    const r = await fetch(`https://ntfy.sh/${encodeURIComponent(c.topico)}`, { method: 'POST', body: texto, headers, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`ntfy respondeu HTTP ${r.status}`);
    return true;
  }
  return false;
}

// ---------------- agrupamento ----------------
let timer = null;
function agendarResumoIntervencoes(atrasoMs) {
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    const abertas = db.prepare("SELECT i.tipo, t.portal, p.nome_enc FROM intervencoes i JOIN tarefas t ON t.id=i.tarefa_id JOIN pessoas p ON p.id=t.pessoa_id WHERE i.status='aberta' AND i.notificada=0").all();
    if (!abertas.length) return;
    const np = nomesPortal();
    const itens = abertas.map((a) => `• ${np(a.portal)} — ${C.dec(a.nome_enc).split(' ')[0]} (${{ captcha_imagem: 'código da imagem', navegador: 'verificação na tela', codigo_email: 'código do e-mail', verificar_envio: 'confirmar envio' }[a.tipo] || a.tipo})`);
    const texto = `Central de Certidões: ${abertas.length} verificação(ões) esperando você:\n${itens.join('\n')}\nResolva pelo celular (leva segundos):`;
    try {
      if (await enviar(texto, `${urlBase()}/#intervencoes`)) db.prepare("UPDATE intervencoes SET notificada=1 WHERE status='aberta' AND notificada=0").run();
    } catch (e) { console.error('[avisos]', e.message); }
  }, atrasoMs);
  timer.unref && timer.unref();
}

function iniciar(eventos) {
  try { db.exec('ALTER TABLE intervencoes ADD COLUMN notificada INTEGER NOT NULL DEFAULT 0'); } catch { /* já existe */ }
  eventos.on('evento', (e) => {
    const c = cfg();
    if (!c.canal) return;
    if (e.tipo === 'intervencao' && e.status === undefined) agendarResumoIntervencoes(Number(process.env.NOTIF_AGRUPAR_MS || 20000));
    if (e.tipo === 'notificacao') enviar(`Central de Certidões — ${e.titulo}: ${e.texto}`, `${urlBase()}/#pessoa/${e.pessoa_id}`).catch((er) => console.error('[avisos]', er.message));
  });
}

module.exports = { iniciar, enviar, cfg, ipsLocais };
