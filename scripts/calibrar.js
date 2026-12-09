'use strict';
/**
 * Calibração de portal — rode ANTES de colocar um robô em produção e sempre que o órgão mudar o site.
 *   npm run calibrar -- trf6
 * Abre o navegador VISÍVEL no portal, executa a navegação configurada e grava em
 * data/calibracao/<portal>.json todos os campos, rótulos, botões, selects e indícios de CAPTCHA.
 * Você pode navegar manualmente até o formulário e pressionar ENTER no terminal para registrar.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { chromium } = require('playwright');
const config = require('../src/config');
const registro = require('../src/portals');

(async () => {
  const id = process.argv[2];
  const portal = registro.portais[id];
  if (!portal) { console.log('Portais:', Object.keys(registro.portais).join(', ')); process.exit(1); }
  const browser = await chromium.launch({ headless: false, executablePath: config.chromePath }).catch(() => chromium.launch({ headless: false, channel: 'chrome' }));
  const context = await browser.newContext({ locale: 'pt-BR' });
  let page = await context.newPage();
  context.on('page', (p) => { page = p; });
  await page.goto(portal.url, { waitUntil: 'domcontentloaded' });
  console.log(`\nAberto: ${portal.url}\nNavegue até o FORMULÁRIO da certidão (sem enviar) e pressione ENTER aqui...`);
  await new Promise((r) => readline.createInterface({ input: process.stdin }).once('line', r));

  const mapa = await page.evaluate(() => {
    const rot = (el) => {
      if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText.trim(); }
      const p = el.closest('label'); if (p) return p.innerText.trim();
      return el.getAttribute('aria-label') || el.placeholder || '';
    };
    const campos = [...document.querySelectorAll('input, select, textarea')].filter((e) => e.type !== 'hidden').map((e) => ({
      tag: e.tagName.toLowerCase(), type: e.type, name: e.name, id: e.id, rotulo: rot(e), placeholder: e.placeholder || '',
      formcontrolname: e.getAttribute('formcontrolname'), obrigatorio: e.required, visivel: !!(e.offsetWidth || e.offsetHeight),
      opcoes: e.tagName === 'SELECT' ? [...e.options].map((o) => o.text.trim()).slice(0, 80) : undefined,
    }));
    const botoes = [...document.querySelectorAll('button, input[type=submit], a.btn, [role=button]')].map((b) => (b.innerText || b.value || '').trim()).filter(Boolean);
    const captcha = [...document.querySelectorAll('iframe, img, [data-sitekey]')].map((e) => e.src || e.getAttribute('data-sitekey') || '').filter((s) => /captcha|turnstile|sitekey/i.test(s) || s.length === 40);
    return { url: location.href, titulo: document.title, campos, botoes, captcha };
  });
  const dir = path.join(config.dataDir, 'calibracao');
  fs.mkdirSync(dir, { recursive: true });
  const arq = path.join(dir, `${id}.json`);
  fs.writeFileSync(arq, JSON.stringify(mapa, null, 2));
  await page.screenshot({ path: path.join(dir, `${id}.png`), fullPage: true });
  console.log(`\n${mapa.campos.length} campos, ${mapa.botoes.length} botões, CAPTCHA: ${mapa.captcha.length ? 'SIM' : 'não detectado'}`);
  console.table(mapa.campos.filter((c) => c.visivel).map((c) => ({ rotulo: c.rotulo.slice(0, 40), name: c.name, id: c.id, tag: c.tag, obrigatorio: c.obrigatorio })));
  console.log(`Mapa salvo em ${arq}. Ajuste src/portals/${id}.js se algum rótulo não bater.`);
  await browser.close();
})();
