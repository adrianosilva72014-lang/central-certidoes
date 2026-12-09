'use strict';
// Criptografia de dados pessoais e documentos: AES-256-GCM + índice cego (HMAC) para CPF.
const crypto = require('crypto');
const config = require('./config');

let KEY_ENC, KEY_IDX;
function keys() {
  if (KEY_ENC) return;
  let master = config.masterKey;
  if (!/^[0-9a-f]{64}$/i.test(master)) {
    const fs = require('fs');
    if (fs.existsSync(config.keyFile)) master = fs.readFileSync(config.keyFile, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(master)) {
      master = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(config.keyFile, master, { mode: 0o600, flag: 'wx' });
      console.log(`[seguranca] Chave mestra criada em ${config.keyFile} — FAÇA BACKUP deste arquivo.`);
    }
  }
  const m = Buffer.from(master, 'hex');
  KEY_ENC = crypto.createHmac('sha256', m).update('enc').digest();
  KEY_IDX = crypto.createHmac('sha256', m).update('idx').digest();
}

function encryptBuffer(buf) {
  keys();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY_ENC, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from('CC1'), iv, c.getAuthTag(), enc]);
}
function decryptBuffer(blob) {
  keys();
  if (blob.subarray(0, 3).toString() !== 'CC1') throw new Error('Formato criptografado desconhecido');
  const iv = blob.subarray(3, 15), tag = blob.subarray(15, 31), data = blob.subarray(31);
  const d = crypto.createDecipheriv('aes-256-gcm', KEY_ENC, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}
const enc = (v) => (v === null || v === undefined || v === '' ? null : encryptBuffer(Buffer.from(String(v), 'utf8')).toString('base64'));
const dec = (v) => (v ? decryptBuffer(Buffer.from(v, 'base64')).toString('utf8') : '');

function blindIndex(v) { keys(); return crypto.createHmac('sha256', KEY_IDX).update(String(v)).digest('hex'); }

const onlyDigits = (s) => String(s || '').replace(/\D/g, '');
function cpfValido(cpf) {
  cpf = onlyDigits(cpf);
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false;
  for (const t of [9, 10]) {
    let s = 0;
    for (let i = 0; i < t; i++) s += Number(cpf[i]) * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== Number(cpf[t])) return false;
  }
  return true;
}
const mascararCpf = (cpf) => { cpf = onlyDigits(cpf); return cpf.length === 11 ? `***.${cpf.slice(3, 6)}.***-**` : '***'; };
const formatarCpf = (cpf) => onlyDigits(cpf).replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');

function hashSenha(senha) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(senha, salt, 64);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
function conferirSenha(senha, armazenado) {
  const [, s, h] = String(armazenado).split('$');
  if (!s || !h) return false;
  const calc = crypto.scryptSync(senha, Buffer.from(s, 'hex'), 64);
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
}

module.exports = { encryptBuffer, decryptBuffer, enc, dec, blindIndex, onlyDigits, cpfValido, mascararCpf, formatarCpf, hashSenha, conferirSenha };
