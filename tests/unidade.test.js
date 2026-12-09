'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'); const path = require('path'); const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-unit-'));
process.env.MASTER_KEY = 'a'.repeat(64);
const C = require('../src/crypto');
const { classificarTexto, extrairDados, analisarPdf } = require('../src/classificador');
const gerarPdf = require('./fixtures/pdf');

test('CPF: validação e máscara', () => {
  assert.ok(C.cpfValido('529.982.247-25'));
  assert.ok(!C.cpfValido('111.111.111-11'));
  assert.ok(!C.cpfValido('529.982.247-24'));
  assert.strictEqual(C.mascararCpf('52998224725'), '***.982.***-**');
});

test('Criptografia AES-GCM: ida e volta e detecção de adulteração', () => {
  const e = C.enc('MARIA DA SILVA');
  assert.notStrictEqual(e, 'MARIA DA SILVA');
  assert.strictEqual(C.dec(e), 'MARIA DA SILVA');
  const b = Buffer.from(e, 'base64'); b[b.length - 1] ^= 1;
  assert.throws(() => C.dec(b.toString('base64')));
  assert.strictEqual(C.blindIndex('123'), C.blindIndex('123'));
});

test('Senhas com scrypt', () => {
  const h = C.hashSenha('senha-forte-123');
  assert.ok(C.conferirSenha('senha-forte-123', h));
  assert.ok(!C.conferirSenha('errada', h));
});

const base = 'PODER JUDICIARIO - CERTIDAO EMITIDA PARA FULANO DE TAL, CPF 529.982.247-25. ';
test('Classificador: negativa só com expressão inequívoca', () => {
  assert.strictEqual(classificarTexto(base + 'CERTIFICAMOS QUE NADA CONSTA contra o pesquisado.').resultado, 'negativa');
  assert.strictEqual(classificarTexto(base + 'Não constam processos em tramitação.').resultado, 'negativa');
  assert.strictEqual(classificarTexto(base + 'Não foram encontrados registros.').resultado, 'negativa');
  assert.strictEqual(classificarTexto(base + 'O eleitor está quite com a Justiça Eleitoral.').resultado, 'negativa');
});
test('Classificador: positiva', () => {
  assert.strictEqual(classificarTexto(base + 'CONSTAM OS SEGUINTES PROCESSOS: 0001234-56.2020.').resultado, 'positiva');
  assert.strictEqual(classificarTexto(base + 'CERTIDÃO POSITIVA de distribuição.').resultado, 'positiva');
  assert.strictEqual(classificarTexto(base + 'O eleitor não está quite com a Justiça Eleitoral.').resultado, 'positiva');
});
test('Classificador: dúvida => emitida (conferência humana)', () => {
  assert.strictEqual(classificarTexto(base + 'Documento gerado eletronicamente.').resultado, 'emitida');
  assert.strictEqual(classificarTexto(base + 'NADA CONSTA. Constam os seguintes processos: 123.').resultado, 'emitida');
  assert.strictEqual(classificarTexto('curto').resultado, 'emitida');
});
test('Extração de código, emissão e validade', () => {
  const d = extrairDados('Emitida em 07/12/2026. Válida por 30 dias. Código de validação: AB12-CD34-EF56');
  assert.strictEqual(d.emitida_em, '2026-12-07');
  assert.strictEqual(d.validade_ate, '2027-01-06');
  assert.strictEqual(d.codigo_validacao, 'AB12-CD34-EF56');
});
test('PDF real é lido e classificado', async () => {
  const a = await analisarPdf(gerarPdf(['CERTIDAO NEGATIVA', 'Certificamos que NADA CONSTA em nome de FULANO DE TAL', 'Emitida em 07/12/2026']));
  assert.strictEqual(a.resultado, 'negativa');
  await assert.rejects(analisarPdf(Buffer.from('não é pdf')));
});
