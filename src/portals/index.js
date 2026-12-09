'use strict';
// Registro de portais (arquitetura plugável): todo arquivo .js nesta pasta que exporte um
// portal com { id, nome, executar } é registrado automaticamente. Para incluir um novo órgão,
// basta criar um arquivo novo — nada mais no sistema precisa mudar.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const portais = {};
const ORDEM = ['trf6', 'stm', 'tjmmg', 'tse', 'tjmg', 'pcmg'];
for (const f of fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !['base.js', 'index.js'].includes(f))) {
  const p = require(path.join(__dirname, f));
  if (p && p.id && typeof p.executar === 'function') portais[p.id] = p;
}
function registrar(p) { portais[p.id] = p; }
function listar(incluirTeste = config.portaisTeste) {
  return Object.values(portais)
    .filter((p) => incluirTeste || !p.teste)
    .sort((a, b) => (ORDEM.indexOf(a.id) + 1 || 99) - (ORDEM.indexOf(b.id) + 1 || 99));
}
function faltantes(portal, pessoa) {
  return [...portal.faltantes(pessoa), ...(portal.faltantesExtra ? portal.faltantesExtra(pessoa) : [])];
}
module.exports = { portais, registrar, listar, faltantes };
