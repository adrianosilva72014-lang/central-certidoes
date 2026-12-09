'use strict';
// Uso: npm run criar-admin            (pergunta os dados)
//      ADMIN_NOME=.. ADMIN_EMAIL=.. ADMIN_SENHA=.. npm run criar-admin
const readline = require('readline');
const auth = require('../src/auth');

async function perguntar(q, oculto) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (oculto) rl._writeToOutput = (s) => rl.output.write(s.includes(q) ? s : '*');
  return new Promise((r) => rl.question(q, (a) => { rl.close(); if (oculto) console.log(); r(a.trim()); }));
}
(async () => {
  const nome = process.env.ADMIN_NOME || await perguntar('Nome: ');
  const email = process.env.ADMIN_EMAIL || await perguntar('E-mail: ');
  const senha = process.env.ADMIN_SENHA || await perguntar('Senha (mín. 10): ', true);
  const papel = process.env.ADMIN_PAPEL || 'admin';
  try { auth.criarUsuario({ nome, email, senha, papel }); console.log(`Usuário ${email} (${papel}) criado.`); }
  catch (e) { console.error('Erro:', e.message); process.exit(1); }
})();
