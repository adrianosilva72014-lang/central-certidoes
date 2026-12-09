'use strict';
// Leitura do PDF emitido e classificação CONSERVADORA do resultado.
// Regra: só marca "negativa" quando o texto oficial traz expressão inequívoca de negativa
// E não traz nenhuma expressão de positiva. Em qualquer dúvida => "emitida" (conferência humana).
let pdfjs;
async function extrairTexto(buffer) {
  if (!pdfjs) pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0, useSystemFonts: false }).promise;
  let texto = '';
  for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    texto += tc.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  await doc.destroy();
  return texto;
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ');

const NEGATIVA = [
  /CERTIDAO NEGATIVA/, /NADA CONSTA/, /NAO CONSTA(M)?\b/, /NAO HA (REGISTRO|ANOTAC|PROCESSO|FEITO)/,
  /INEXISTE(M)? (REGISTRO|ANOTAC|PROCESSO|FEITO)/, /NAO FORAM ENCONTRADO/, /NAO EXISTE(M)? (REGISTRO|ANOTAC|PROCESSO)/,
  /(?<!NAO |NAO ESTA )\bQUITE COM A JUSTICA ELEITORAL/, /NAO POSSUI (REGISTRO|ANTECEDENTE|ANOTAC)/,
];
const POSITIVA = [
  /CERTIDAO POSITIVA/, /(?<!NAO |NADA )\bCONSTA(M)? (O |OS |A |AS )?(SEGUINTE|PROCESSO|REGISTRO|FEITO|ACAO|ANOTAC)/,
  /POSITIVA COM EFEITO/, /(?<!NAO )FORAM ENCONTRADO/, /(?<!NAO )\bPOSSUI (REGISTRO|ANTECEDENTE|ANOTAC)/, /NAO (ESTA )?QUITE/,
  /(?<!NAO |NADA )\bCONSTA(M)? DO(S)? REGISTRO/,
];

function classificarTexto(texto) {
  const t = norm(texto);
  if (t.length < 40) return { resultado: 'emitida', motivo: 'Texto do PDF ilegível ou muito curto — conferir manualmente.' };
  const neg = NEGATIVA.filter((r) => r.test(t)).map(String);
  const pos = POSITIVA.filter((r) => r.test(t)).map(String);
  if (pos.length && !neg.length) return { resultado: 'positiva', motivo: 'Expressões de positiva encontradas no documento oficial.', pos };
  if (neg.length && !pos.length) return { resultado: 'negativa', motivo: 'Expressão inequívoca de negativa no documento oficial.', neg };
  return { resultado: 'emitida', motivo: neg.length && pos.length ? 'Texto ambíguo (indícios de negativa e positiva) — conferir.' : 'Resultado não identificado com segurança — conferir.', neg, pos };
}

function extrairDados(texto) {
  const t = String(texto || '');
  const codigo = (t.match(/(?:c[oó]digo|chave)\s*(?:de\s*)?(?:valida[cç][aã]o|verifica[cç][aã]o|autenticidade|controle)?\s*[:nº°.]*\s*([A-Z0-9][A-Z0-9.\-/]{5,40})/i) || [])[1];
  const validade = (t.match(/v[aá]lid[ao]\s*(?:at[eé]|por)\s*:?\s*(\d{2}\/\d{2}\/\d{4})/i) || [])[1];
  const dias = (t.match(/v[aá]lid[ao]\s*por\s*(\d{1,3})\s*dias/i) || [])[1];
  const emissao = (t.match(/(?:emitid[ao]|expedid[ao]|gerad[ao])\s*(?:em|no dia)?\s*:?\s*(\d{2}\/\d{2}\/\d{4})/i) || [])[1];
  const iso = (d) => d && d.split('/').reverse().join('-');
  let validade_ate = iso(validade) || null;
  const emitida_em = iso(emissao) || null;
  if (!validade_ate && dias && emitida_em) {
    const d = new Date(emitida_em); d.setDate(d.getDate() + Number(dias)); validade_ate = d.toISOString().slice(0, 10);
  }
  return { codigo_validacao: codigo || null, validade_ate, emitida_em };
}

async function analisarPdf(buffer) {
  if (!buffer || buffer.subarray(0, 4).toString() !== '%PDF') throw new Error('Arquivo recebido não é um PDF válido.');
  let texto = '';
  try { texto = await extrairTexto(buffer); } catch { texto = ''; }
  return { texto, ...classificarTexto(texto), ...extrairDados(texto) };
}

module.exports = { analisarPdf, classificarTexto, extrairDados };
