'use strict';
/* Central Inteligente de Certidões — front-end (sem dependências) */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataBR = (s) => (s ? (s.length > 10 ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : s.split('-').reverse().join('/')) : '—');

const S = { usuario: null, perms: [], status: {}, portais: [], view: 'painel', pessoaId: null, ivAberta: null, ivTimer: null };
const NOMES_CAMPOS = { nome: 'Nome completo', cpf: 'CPF', rg: 'RG', rg_uf: 'UF do RG', nascimento: 'Data de nascimento', mae: 'Nome da mãe', pai: 'Nome do pai', titulo: 'Título de eleitor', comarca: 'Comarca', estado: 'Estado', email: 'E-mail', 'titulo ou cpf': 'Título ou CPF' };

async function api(url, opts = {}) {
  const o = { method: opts.method || 'GET', headers: { 'X-Central': '1' } };
  if (opts.body instanceof FormData) o.body = opts.body;
  else if (opts.body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
  const r = await fetch(url, o);
  if (r.status === 401 && !url.endsWith('/login')) { mostrarLogin(); throw new Error('Sessão expirada'); }
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error((j && j.erro) || `Erro ${r.status}`);
  return j;
}
function toast(msg, tipo = '') { const t = document.createElement('div'); t.className = `toast ${tipo}`; t.textContent = msg; $('#toasts').append(t); setTimeout(() => t.remove(), 5000); }
const st = (s) => `<span class="st ${esc(s)}">${esc(S.status[s] || s)}</span>`;
const pode = (p) => S.perms.includes(p);
const nomePortal = (id) => (S.portais.find((p) => p.id === id) || { nome: id }).nome;
const nomeTipo = (pid, tid) => ((S.portais.find((p) => p.id === pid) || { tipos: [] }).tipos.find((t) => t.id === tid) || { nome: tid }).nome;

// ---------------- Sessão ----------------
function mostrarLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#login-erro').textContent = '';
  try { await api('/api/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); iniciar(); }
  catch (er) { $('#login-erro').textContent = er.message; }
});
$('#sair').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); };
$('#abrir-menu').onclick = () => $('.side').classList.toggle('aberta');

$('#form-setup').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#setup-erro').textContent = '';
  try { await api('/api/setup', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); $('#setup').classList.add('hidden'); iniciar(); }
  catch (er) { $('#setup-erro').textContent = er.message; }
});

async function iniciar() {
  const su = await fetch('/api/setup').then((r) => r.json()).catch(() => ({}));
  if (su.precisa) {
    $('#setup-info').innerHTML = su.chave ? `Seus dados ficam criptografados em <b>${esc(su.dados)}</b>. Faça backup periódico dessa pasta — a chave de segurança está nela (<b>${esc(su.chave.split(/[\\/]/).pop())}</b>).` : 'Seus dados ficam criptografados no servidor.';
    $('#setup').classList.remove('hidden'); return;
  }
  try { const me = await api('/api/me'); S.usuario = me.usuario; S.perms = me.permissoes; S.versao = me.versao; } catch { return mostrarLogin(); }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#me').innerHTML = `<b style="color:#fff">${esc(S.usuario.nome)}</b><br><small>${esc(S.usuario.papel)} · versão ${esc(S.versao || '')}</small>`;
  $$('#menu a[data-perm]').forEach((a) => a.classList.toggle('hidden', !pode(a.dataset.perm)));
  if (!pode('intervir')) $('#menu a[data-view=intervencoes]').classList.add('hidden');
  if (!pode('documentos')) $('#menu a[data-view=documentos]').classList.add('hidden');
  [S.status, S.portais] = await Promise.all([api('/api/status'), api('/api/portais')]);
  conectarEventos();
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  ir(location.hash.slice(1) || 'painel');
  atualizarBadge();
  $('#ia-botao').classList.remove('hidden');
  setTimeout(popupIntervencao, 1200);
}
window.addEventListener('hashchange', () => ir(location.hash.slice(1) || 'painel', true));
$$('#menu a').forEach((a) => (a.onclick = () => { location.hash = a.dataset.view; $('.side').classList.remove('aberta'); }));

function ir(rota, doHash) {
  const [view, arg] = rota.split('/');
  S.view = view; S.pessoaId = view === 'pessoa' ? Number(arg) : null;
  if (S.ivTimer && view !== 'intervencoes' && !POP.atual) { clearInterval(S.ivTimer); S.ivTimer = null; }
  if (view === 'intervencoes' && POP.atual) { $('#iv-pop').classList.add('hidden'); $('#iv-pop-corpo').innerHTML = ''; POP.atual = null; }
  $$('#menu a').forEach((a) => a.classList.toggle('ativo', a.dataset.view === view || (view === 'pessoa' && a.dataset.view === 'painel') || (view === 'cadastro' && a.dataset.view === 'painel')));
  $('#top-acoes').innerHTML = '';
  ({ painel, pessoa, cadastro, intervencoes, documentos, portais: telaPortais, auditoria, usuarios, diagnostico }[view] || painel)(arg).catch((e) => toast(e.message, 'erro'));
}

// ---------------- Tempo real ----------------
let recarregarAgendado = null;
function conectarEventos() {
  const es = new EventSource('/api/eventos');
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.tipo === 'notificacao') {
      toast(`${e.titulo}: ${e.texto}`, 'ok');
      if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(e.titulo, { body: e.texto });
    }
    if (e.tipo === 'intervencao' && e.status && POP.atual === e.id) { $('#iv-pop').classList.add('hidden'); $('#iv-pop-corpo').innerHTML = ''; POP.atual = null; if (S.ivTimer) { clearInterval(S.ivTimer); S.ivTimer = null; } if (e.status === 'resolvida') toast('Verificação concluída — robô continuando.', 'ok'); }
    if (e.tipo === 'intervencao') setTimeout(popupIntervencao, 300);
    if (e.tipo === 'intervencao') {
      atualizarBadge();
      if (e.status === undefined) { toast('Um robô precisa de você na Central de Intervenções.'); if (document.hidden && Notification.permission === 'granted') new Notification('Intervenção necessária', { body: 'Um portal pediu verificação humana.' }); }
    }
    clearTimeout(recarregarAgendado);
    recarregarAgendado = setTimeout(() => {
      if (S.view === 'painel') painel(true);
      else if (S.view === 'pessoa' && e.pessoa_id === S.pessoaId) pessoa(S.pessoaId, true);
      else if (S.view === 'intervencoes' && e.tipo === 'intervencao') intervencoes();
    }, 400);
  };
  es.onerror = () => { es.close(); setTimeout(conectarEventos, 4000); };
}
async function atualizarBadge() { if (!pode('intervir')) return; const l = await api('/api/intervencoes').catch(() => []); $('#badge-iv').textContent = l.length || ''; }

// ---------------- Painel ----------------
async function painel(silencioso) {
  $('#titulo').textContent = 'Painel';
  const acoes = [];
  if (pode('solicitar')) acoes.push('<button class="btn" id="bt-pend">↻ Tentar novamente as pendências</button>');
  if (pode('cadastrar')) acoes.push('<button class="btn primary" id="bt-novo">+ Nova pessoa</button>');
  $('#top-acoes').innerHTML = acoes.join('');
  if ($('#bt-novo')) $('#bt-novo').onclick = () => (location.hash = 'cadastro');
  if ($('#bt-pend')) $('#bt-pend').onclick = tentarPendencias;
  const busca = silencioso && $('#busca') ? $('#busca').value : '';
  const [r, pessoas] = await Promise.all([api('/api/resumo'), api('/api/pessoas' + (busca ? `?busca=${encodeURIComponent(busca)}` : ''))]);
  const kpi = (lbl, v, cls = '', alvo = '') => `<div class="kpi ${cls} ${alvo ? 'clic' : ''}" ${alvo ? `data-ir="${alvo}"` : ''}><small>${lbl}</small><b>${v}</b></div>`;
  const html = `
    <div class="kpis">
      ${kpi('Pessoas cadastradas', r.pessoas)}${kpi('Certidões solicitadas', r.solicitadas)}
      ${kpi('Emitidas', r.emitidas, 'ok', 'documentos')}${kpi('Pendentes', r.pendentes, 'warn')}
      ${kpi('Com erro', r.erros, 'err')}${kpi('Intervenção humana', r.intervencao, 'hum', 'intervencoes')}
      ${kpi('Vencem em 15 dias', r.vencendo, 'warn', 'vencimentos')}${kpi('Resultado a conferir', r.a_conferir, '', 'documentos')}
    </div>
    <div class="card">
      <div class="barra-busca"><input id="busca" placeholder="Buscar por nome ou CPF completo…" value="${esc(busca)}"><span class="mut" id="qtd">${pessoas.length} pessoa(s)</span></div>
      ${pessoas.length ? `<table class="tabela"><thead><tr><th>Pessoa</th><th>CPF</th><th>Certidões</th><th>Status</th><th>Última atualização</th><th></th></tr></thead><tbody>
      ${pessoas.map((p) => {
        const t = p.total || 1, pct = (n) => (n / t) * 100;
        let resumo = p.total ? (p.intervencao ? st('aguardando_intervencao') : p.erros ? st('erro') : p.andamento ? st('em_processamento') : st('emitida')) : '<span class="st">Sem solicitações</span>';
        return `<tr><td><a href="#pessoa/${p.id}"><b>${esc(p.nome)}</b></a><br><small>${esc(p.tipo_cadastro || '')}</small></td>
        <td class="mono">${esc(p.cpf_mask)}</td>
        <td>${p.emitidas}/${p.total}${p.positivas ? ` <small style="color:var(--warn)">· ${p.positivas} positiva(s)</small>` : ''}<div class="progresso"><i class="p-ok" style="width:${pct(p.emitidas)}%"></i><i class="p-hum" style="width:${pct(p.intervencao)}%"></i><i class="p-and" style="width:${pct(p.andamento)}%"></i><i class="p-err" style="width:${pct(p.erros)}%"></i></div></td>
        <td>${resumo}</td><td><small>${dataBR(p.atualizado_em)}</small></td>
        <td style="text-align:right">${pode('solicitar') ? `<button class="btn sm" data-buscar="${p.id}">⚡ Buscar todas</button>` : ''} <a class="btn sm" href="#pessoa/${p.id}">Abrir</a></td></tr>`;
      }).join('')}</tbody></table>` : '<div class="vazio">Nenhuma pessoa cadastrada ainda.</div>'}
    </div>`;
  $('#view').innerHTML = html;
  const bi = $('#busca'); let tm; bi.oninput = () => { clearTimeout(tm); tm = setTimeout(() => painel(true).then(() => { const n = $('#busca'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }), 350); };
  $$('[data-buscar]').forEach((b) => (b.onclick = () => buscarTodas(Number(b.dataset.buscar), b)));
  $$('.kpi[data-ir]').forEach((k) => (k.onclick = () => (k.dataset.ir === 'vencimentos' ? modalVencimentos() : (location.hash = k.dataset.ir))));
}

async function buscarTodas(pid, botao) {
  if (botao) botao.disabled = true;
  try {
    const r = await api(`/api/pessoas/${pid}/buscar-todas`, { method: 'POST', body: {} });
    let msg = `${r.criadas} certidão(ões) iniciada(s)`;
    if (r.reaproveitadas) msg += `, ${r.reaproveitadas} já em andamento`;
    if (r.validas) msg += `, ${r.validas} ainda válida(s)`;
    toast(msg, 'ok');
    if (r.sem_dados.length) toast(`Faltam dados para: ${r.sem_dados.join(', ')}`, 'erro');
  } catch (e) { toast(e.message, 'erro'); } finally { if (botao) botao.disabled = false; }
}
async function tentarPendencias() { const r = await api('/api/tentar-pendencias', { method: 'POST' }); toast(`${r.enfileiradas} pendência(s) reenfileirada(s).`, 'ok'); }

async function modalVencimentos() {
  const l = await api('/api/vencimentos');
  abrirModal(`<h2>Certidões vencidas ou vencendo</h2>${l.length ? `<table class="tabela"><thead><tr><th>Pessoa</th><th>Certidão</th><th>Validade</th></tr></thead><tbody>${l.map((v) => `<tr><td><a href="#pessoa/${v.pessoa_id}" data-fechar>${esc(v.nome)}</a></td><td>${esc(nomePortal(v.portal))} · ${esc(nomeTipo(v.portal, v.tipo))}</td><td>${dataBR(v.validade_ate)}</td></tr>`).join('')}</tbody></table>` : '<p class="vazio">Nada vencendo nos próximos 15 dias.</p>'}`);
}

// ---------------- Pessoa ----------------
async function pessoa(id, silencioso) {
  const { pessoa: p, tarefas, pendencias } = await api(`/api/pessoas/${id}`);
  $('#titulo').textContent = p.nome;
  const ac = [];
  if (pode('documentos') && tarefas.some((t) => t.documento_id)) ac.push(`<a class="btn" href="/api/pessoas/${p.id}/zip">⇩ Baixar todas (ZIP)</a>`);
  ac.push(`<a class="btn" href="#diagnostico/${p.id}">⚕ Diagnóstico</a>`);
  if (pode('cadastrar')) ac.push(`<a class="btn" href="#cadastro/${p.id}">✎ Editar</a>`);
  if (pode('solicitar')) ac.push('<button class="btn hero" id="bt-todas">⚡ BUSCAR TODAS AS CERTIDÕES</button>');
  $('#top-acoes').innerHTML = ac.join('');
  if ($('#bt-todas')) $('#bt-todas').onclick = (e) => buscarTodas(p.id, e.currentTarget);

  const ultimaPorChave = {};
  for (const t of tarefas) { const k = `${t.portal}:${t.tipo}`; if (!ultimaPorChave[k]) ultimaPorChave[k] = t; }
  const cards = [];
  for (const po of S.portais) for (const tp of po.tipos) {
    const t = ultimaPorChave[`${po.id}:${tp.id}`];
    const falta = (pendencias.find((x) => x.portal === po.id) || { faltam: [] }).faltam;
    cards.push(cardCertidao(po, tp, t, falta));
  }
  $('#view').innerHTML = `
    <div class="card pessoa-head"><div class="info">
      <h2>${esc(p.nome)} <small class="mono">${esc(p.cpf_mask)}</small></h2>
      <div class="dados">
        ${[['CPF', fmtCpf(p.cpf)], ['RG', p.rg ? `${p.rg} ${p.rg_uf}` : ''], ['Nascimento', dataBR(p.nascimento)], ['Mãe', p.mae], ['Pai', p.pai], ['Título', p.titulo], ['Comarca', p.comarca && `${p.comarca}/${p.estado}`], ['E-mail', p.email], ['Tipo', p.tipo_cadastro]]
          .map(([l, v]) => `<div><small>${l}</small>${esc(v || '—')}</div>`).join('')}
      </div>
      <p class="mut" style="margin:12px 0 0;font-size:12px">Base legal: <b>${esc(p.base_legal)}</b> · registrada em ${dataBR(p.consentimento_em)} por ${esc(p.consentimento_por || '—')} · retenção até ${dataBR(p.reter_ate)}</p>
    </div></div>
    ${pendencias.length ? `<div class="alerta">Dados faltando para alguns portais: ${pendencias.map((x) => `<b>${esc(nomePortal(x.portal))}</b> (${x.faltam.map((f) => NOMES_CAMPOS[f] || f).join(', ')})`).join(' · ')}</div>` : ''}
    <div class="portais-grid">${cards.join('')}</div>`;
  ligarAcoesCert();
}
const fmtCpf = (c) => String(c || '').replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');

function cardCertidao(po, tp, t, falta) {
  const a = [];
  if (t) {
    if (t.documento_id && pode('documentos')) a.push(`<button class="btn sm" data-ver="${t.documento_id}">Abrir PDF</button><a class="btn sm" href="/api/documentos/${t.documento_id}/arquivo?baixar=1">Baixar</a><button class="btn sm" data-aut="${t.documento_id}">Autenticidade</button>`);
    if (['emitida', 'positiva', 'negativa'].includes(t.status) && t.documento_id && pode('documentos') && !t.resultado_conferido) a.push(`<button class="btn sm primary" data-conferir="${t.id}">Conferir resultado</button>`);
    if (t.status === 'aguardando_intervencao' && pode('intervir')) a.push('<a class="btn sm primary" href="#intervencoes">Resolver agora</a>');
    if (['erro', 'nova_tentativa'].includes(t.status) && pode('solicitar')) a.push(`<button class="btn sm" data-retry="${t.id}">Tentar novamente</button>`);
    if (['emitida', 'positiva', 'negativa', 'indisponivel'].includes(t.status) && pode('solicitar')) a.push(`<button class="btn sm ghost" data-reemitir="${t.id}">Nova emissão</button>`);
    if (['aguardando_orgao', 'solicitada', 'aguardando_intervencao', 'erro', 'nova_tentativa', 'indisponivel'].includes(t.status) && pode('documentos')) a.push(`<button class="btn sm" data-anexar="${t.id}">Anexar PDF recebido</button>`);
    a.push(`<button class="btn sm ghost" data-diag="${t.id}">Diagnóstico</button>`);
  }
  return `<div class="cert">
    <div class="topo"><div><b>${esc(po.nome)}</b><br><small>${esc(tp.nome)} · emissão ${po.emissao === 'imediata' ? 'imediata' : 'posterior'}</small></div>${t ? st(t.status) : '<span class="st">Não solicitada</span>'}</div>
    ${t && (t.mensagem || t.erro) ? `<div class="msg">${esc(t.erro && ['erro', 'nova_tentativa'].includes(t.status) ? t.erro.replace(/\[captura:.*\]/, '') : t.mensagem)}</div>` : ''}
    ${!t && falta.length ? `<div class="msg" style="color:var(--warn)">Falta: ${falta.map((f) => NOMES_CAMPOS[f] || f).join(', ')}</div>` : ''}
    ${t ? `<div class="meta">${t.protocolo ? `<span>Protocolo: <b class="mono">${esc(t.protocolo)}</b></span>` : ''}${t.emitida_em ? `<span>Emitida em ${dataBR(t.emitida_em)}${t.validade_ate ? ` · válida até <b>${dataBR(t.validade_ate)}</b>` : ''}</span>` : ''}${t.resultado_conferido ? '<span style="color:var(--ok)">✓ Resultado conferido</span>' : ''}<span>Atualizado ${dataBR(t.atualizado_em)} · tentativa ${t.tentativas}</span></div>` : ''}
    <div class="acoes">${a.join('')}</div></div>`;
}

function ligarAcoesCert() {
  $$('[data-ver]').forEach((b) => (b.onclick = () => abrirModal(`<h2>Certidão</h2><iframe class="pdf-frame" src="/api/documentos/${b.dataset.ver}/arquivo"></iframe>`)));
  $$('[data-aut]').forEach((b) => (b.onclick = () => autenticidade(b.dataset.aut)));
  $$('[data-retry]').forEach((b) => (b.onclick = async () => { try { await api(`/api/tarefas/${b.dataset.retry}/tentar-novamente`, { method: 'POST', body: {} }); toast('Tarefa reenfileirada.', 'ok'); } catch (e) { toast(e.message, 'erro'); } }));
  $$('[data-reemitir]').forEach((b) => (b.onclick = async () => { if (!confirm('Solicitar uma NOVA emissão desta certidão?')) return; try { await api(`/api/tarefas/${b.dataset.reemitir}/tentar-novamente`, { method: 'POST', body: { forcar: true } }); toast('Nova emissão iniciada.', 'ok'); } catch (e) { toast(e.message, 'erro'); } }));
  $$('[data-diag]').forEach((b) => (b.onclick = () => modalDiagnostico(b.dataset.diag)));
  $$('[data-hist]').forEach((b) => (b.onclick = async () => {
    const h = await api(`/api/tarefas/${b.dataset.hist}/historico`);
    abrirModal(`<h2>Histórico da solicitação</h2><div class="timeline">${h.map((e) => `<div><small>${dataBR(e.criado_em)}</small><span>${e.status ? st(e.status) + ' ' : ''}${esc(e.mensagem || '')}</span></div>`).join('')}</div>`);
  }));
  $$('[data-anexar]').forEach((b) => (b.onclick = () => {
    abrirModal(`<h2>Anexar PDF oficial recebido</h2><p class="mut">Use quando o órgão enviar a certidão por e-mail ou quando a emissão foi concluída manualmente no portal.</p>
      <form id="f-anexo" class="linha"><input type="file" name="arquivo" accept="application/pdf" required><button class="btn primary">Enviar</button></form>`);
    $('#f-anexo').onsubmit = async (e) => { e.preventDefault(); try { const r = await api(`/api/tarefas/${b.dataset.anexar}/documento`, { method: 'POST', body: new FormData(e.target) }); fecharModal(); toast(`PDF salvo · ${S.status[r.resultado]}: ${r.motivo}`, 'ok'); } catch (er) { toast(er.message, 'erro'); } };
  }));
  $$('[data-conferir]').forEach((b) => (b.onclick = () => conferir(b.dataset.conferir, S.pessoaId)));
}
async function conferir(id, pessoaId) {
    const docs = await api(`/api/documentos?pessoa=${pessoaId}`);
    const d = docs.find((x) => String(x.tarefa_id) === id);
    abrirModal(`<h2>Conferir resultado oficial</h2>
      <p class="alerta info">O robô sugeriu <b>${esc(S.status[d.status])}</b>. Leia o documento e confirme. Uma certidão só é registrada como negativa após conferência do conteúdo oficial.</p>
      <iframe class="pdf-frame" style="height:55vh" src="/api/documentos/${d.id}/arquivo"></iframe>
      <div class="linha" style="margin-top:12px"><label style="flex:1">Validade (se informada no documento)<input type="date" id="cf-val" value="${esc(d.validade_ate || '')}"></label></div>
      <div class="linha" style="margin-top:12px"><button class="btn primary" data-r="negativa">Confirmar NEGATIVA</button><button class="btn" data-r="positiva" style="color:var(--warn)">Confirmar POSITIVA</button><button class="btn" data-r="emitida">Emitida (sem classificação)</button></div>`);
    $$('#modal [data-r]').forEach((x) => (x.onclick = async () => { await api(`/api/tarefas/${id}/conferir`, { method: 'POST', body: { resultado: x.dataset.r, validade_ate: $('#cf-val').value || null } }); fecharModal(); toast('Resultado conferido.', 'ok'); if (S.view === 'pessoa') pessoa(S.pessoaId); else documentos(); }));
}
async function autenticidade(docId) {
  const a = await api(`/api/documentos/${docId}/autenticidade`);
  abrirModal(`<h2>Verificação de autenticidade</h2>
    <div class="dados">
      <div><small>Integridade do arquivo</small>${a.integro ? '<b style="color:var(--ok)">✓ Íntegro (sem alteração desde a captura)</b>' : '<b style="color:var(--err)">✗ Divergente</b>'}</div>
      <div><small>Código de validação</small><span class="mono">${esc(a.codigo_validacao || 'não identificado no PDF')}</span></div>
      <div><small>Protocolo</small><span class="mono">${esc(a.protocolo || '—')}</span></div>
      <div><small>Emitida em</small>${dataBR(a.emitida_em)}</div>
    </div>
    <p class="mono mut" style="word-break:break-all;font-size:11px">SHA-256: ${esc(a.sha256)}</p>
    ${a.url_validacao ? `<p>A validação oficial é feita no site do órgão emissor: <a href="${esc(a.url_validacao)}" target="_blank" rel="noopener noreferrer">abrir página de validação ↗</a></p>` : ''}`);
}

// ---------------- Cadastro ----------------
async function cadastro(id) {
  const ed = id ? (await api(`/api/pessoas/${id}`)).pessoa : {};
  $('#titulo').textContent = id ? 'Editar cadastro' : 'Nova pessoa';
  const usa = (campo) => S.portais.filter((p) => p.obrigatorios.includes(campo)).map((p) => `<span>${esc(p.id.toUpperCase())}</span>`).join('') || '<span>opcional</span>';
  const campo = (n, l, tipo = 'text', extra = '') => `<label>${l}<input name="${n}" type="${tipo}" value="${esc(ed[n] || '')}" ${extra}><div class="usa">${usa(n)}</div></label>`;
  const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
  $('#view').innerHTML = `<form class="card" id="f-pessoa"><h2>Dados pessoais</h2>
    <p class="mut" style="margin-top:-6px">As etiquetas mostram quais portais exigem cada dado. Preencha só o necessário para as certidões desejadas.</p>
    <div class="form-grid">
      <div class="full">${campo('nome', 'Nome completo *', 'text', 'required')}</div>
      ${campo('cpf', 'CPF *', 'text', `required inputmode="numeric" ${id ? 'readonly' : ''}`)}
      <label>RG<input name="rg" value="${esc(ed.rg || '')}"><div class="usa"><span>PCMG: só p/ quem ainda tem RG antigo</span></div></label>
      <label>UF do RG<select name="rg_uf"><option value=""></option>${UFS.map((u) => `<option ${ed.rg_uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select><div class="usa"><span>PCMG</span></div></label>
      ${campo('nascimento', 'Data de nascimento', 'date')}
      ${campo('mae', 'Nome da mãe')}${campo('pai', 'Nome do pai')}
      ${campo('titulo', 'Título de eleitor', 'text', 'inputmode="numeric"')}
      ${campo('comarca', 'Comarca (TJMG)', 'text', 'placeholder="Ex.: Belo Horizonte, Contagem"')}
      <label>Estado<select name="estado">${UFS.map((u) => `<option ${(ed.estado || 'MG') === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
      ${campo('email', 'E-mail', 'email')}
      <label>Tipo de cadastro<select name="tipo_cadastro">${['Aluno', 'Responsável', 'Funcionário', 'Professor', 'Prestador de serviço', 'Candidato', 'Outro'].map((t) => `<option ${ed.tipo_cadastro === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div class="full lgpd"><b>LGPD — base legal *</b>
        <label>Base legal para o tratamento<select name="base_legal" required>
          ${['Consentimento do titular (art. 7º, I)', 'Cumprimento de obrigação legal ou regulatória (art. 7º, II)', 'Execução de contrato (art. 7º, V)', 'Exercício regular de direitos (art. 7º, VI)', 'Legítimo interesse (art. 7º, IX)'].map((b) => `<option ${ed.base_legal === b ? 'selected' : ''}>${b}</option>`).join('')}
        </select></label>
        <label>Observação / referência do termo assinado<input name="consentimento_obs" value="${esc(ed.consentimento_obs || '')}" placeholder="Ex.: Termo de autorização assinado em 07/12/2026, arquivado na secretaria"></label>
        <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" required style="width:auto" ${id ? 'checked' : ''}> Confirmo que a pessoa autorizou (ou existe base legal) para consultar e armazenar estas certidões.</label>
      </div>
    </div>
    <p class="erro" id="f-erro"></p>
    <div class="linha"><button class="btn primary">${id ? 'Salvar alterações' : 'Cadastrar'}</button>${!id ? '<button class="btn hero" data-e-buscar="1">Cadastrar e ⚡ buscar todas</button>' : ''}<a class="btn ghost" href="${id ? '#pessoa/' + id : '#painel'}">Cancelar</a>
    ${id && pode('excluir') ? '<button type="button" class="btn danger" id="bt-excluir" style="margin-left:auto">Excluir cadastro e documentos</button>' : ''}</div>
  </form>`;
  const f = $('#f-pessoa');
  f.cpf.oninput = () => { f.cpf.value = f.cpf.value.replace(/\D/g, '').slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2'); };
  if (ed.cpf) f.cpf.value = fmtCpf(ed.cpf);
  let buscarDepois = false;
  $$('[data-e-buscar]').forEach((b) => (b.onclick = () => { buscarDepois = true; }));
  f.onsubmit = async (e) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(f));
    try {
      if (id) { await api(`/api/pessoas/${id}`, { method: 'PUT', body: dados }); toast('Cadastro atualizado.', 'ok'); location.hash = `pessoa/${id}`; }
      else { const r = await api('/api/pessoas', { method: 'POST', body: dados }); toast('Pessoa cadastrada.', 'ok'); location.hash = `pessoa/${r.id}`; if (buscarDepois) buscarTodas(r.id); }
    } catch (er) { $('#f-erro').textContent = er.message; buscarDepois = false; }
  };
  if ($('#bt-excluir')) $('#bt-excluir').onclick = async () => {
    const motivo = prompt('Excluir DEFINITIVAMENTE o cadastro, as solicitações e os PDFs. Informe o motivo (fica na auditoria):');
    if (!motivo) return;
    await api(`/api/pessoas/${id}`, { method: 'DELETE', body: { motivo } }); toast('Cadastro excluído.', 'ok'); location.hash = 'painel';
  };
}

// ---------------- Intervenções ----------------
async function intervencoes() {
  $('#titulo').textContent = 'Central de Intervenções';
  const lista = await api('/api/intervencoes');
  $('#badge-iv').textContent = lista.length || '';
  if (S.ivAberta && !lista.find((i) => i.id === S.ivAberta)) S.ivAberta = null;
  if (!S.ivAberta && lista.length) S.ivAberta = lista[0].id;
  const iv = lista.find((i) => i.id === S.ivAberta);
  $('#view').innerHTML = `
    <div class="alerta info">Os robôs <b>não</b> resolvem CAPTCHA nem burlam verificações dos portais. Quando um portal pede verificação humana, a tarefa para aqui e você conclui pela tela ao vivo.</div>
    ${!lista.length ? '<div class="card vazio">Nenhuma intervenção pendente. 🎉</div>' : `
    <div class="card"><table class="tabela"><thead><tr><th>Pessoa</th><th>Portal</th><th>Tipo</th><th>Desde</th><th></th></tr></thead><tbody>
    ${lista.map((i) => `<tr ${i.id === S.ivAberta ? 'style="background:var(--hum-soft)"' : ''}><td>${esc(i.nome)} <small class="mono">${esc(i.cpf_mask)}</small></td><td>${esc(nomePortal(i.portal))}</td><td>${esc({ captcha_imagem: 'Código da imagem', codigo_email: 'Código enviado por e-mail', navegador: 'Verificação no navegador', verificar_envio: 'Confirmar envio' }[i.tipo])}${i.tipo !== 'verificar_envio' && !i.ao_vivo ? ' <small style="color:var(--err)">(sessão expirada)</small>' : ''}</td><td><small>${dataBR(i.criado_em)}</small></td><td><button class="btn sm" data-iv="${i.id}">Abrir</button></td></tr>`).join('')}
    </tbody></table></div>
    <div class="card iv" id="painel-iv">${iv ? painelIntervencao(iv) : ''}</div>`}`;
  $$('[data-iv]').forEach((b) => (b.onclick = () => { S.ivAberta = Number(b.dataset.iv); intervencoes(); }));
  if (iv) ligarIntervencao(iv);
}
function painelIntervencao(i) {
  const cab = `<h2>${esc(nomePortal(i.portal))} · ${esc(nomeTipo(i.portal, i.tipo_certidao))} — ${esc(i.nome)}</h2><p>${esc(i.instrucao)}</p>`;
  if (i.tipo === 'verificar_envio') return cab + `<div class="linha"><input id="iv-prot" placeholder="Protocolo (se houver)"><button class="btn primary" id="iv-ja">Já foi enviada ao órgão</button><button class="btn" id="iv-reenv">Não foi enviada — reenviar</button></div>`;
  if (!i.ao_vivo) return cab + `<p class="alerta">A sessão do navegador terminou (tempo esgotado ou reinício). Volte à pessoa e use "Tentar novamente".</p><a class="btn" href="#pessoa/${i.pessoa_id}">Ir para a pessoa</a>`;
  if (i.tipo === 'captcha_imagem' || i.tipo === 'codigo_email') return cab + `${i.tipo === 'captcha_imagem' ? `<img class="captcha-img" id="iv-img" src="/api/intervencoes/${i.id}/tela?c=${Date.now()}" alt="Imagem de verificação">` : '<img class="captcha-img hidden" id="iv-img" alt="">'}
    <form class="linha" id="iv-resp"><input name="texto" placeholder="${i.tipo === 'codigo_email' ? 'Código recebido por e-mail' : 'Digite os caracteres da imagem'}" autocomplete="off" autofocus required><button class="btn primary">Enviar ao portal</button><button type="button" class="btn ghost" id="iv-tela">Ver página inteira</button><button type="button" class="btn danger" id="iv-cancel">Cancelar</button></form>`;
  return cab + `<div class="alerta info" style="font-size:14px"><b>No computador:</b> a janela do portal já abriu na sua frente. Marque a verificação lá — <b>o robô continua sozinho</b>, não precisa clicar em nada aqui.<div class="linha" style="margin-top:8px"><button class="btn primary" id="iv-janela">🖥 Mostrar a janela do portal</button></div></div>
    <p class="mut" style="font-size:12px;margin:4px 0">No celular ou se a janela não aparecer: use a tela abaixo (clique na imagem).</p>
    <div class="tela-wrap"><img id="iv-tela-img" src="/api/intervencoes/${i.id}/tela?c=${Date.now()}" alt="Tela do portal — clique para interagir"></div>
    <div class="linha"><input id="iv-digitar" placeholder="Texto para digitar no campo selecionado"><button class="btn" id="iv-dig">Digitar</button>
    <button class="btn sm" data-tecla="Enter">Enter</button><button class="btn sm" data-tecla="Tab">Tab</button><button class="btn sm" data-tecla="Backspace">⌫</button><button class="btn sm" data-rolar="400">Rolar ↓</button><button class="btn sm" data-rolar="-400">Rolar ↑</button></div>
    <div class="linha"><button class="btn primary" id="iv-ok">✓ Concluí — robô pode continuar</button><button class="btn danger" id="iv-cancel">Cancelar tarefa</button><small class="mut">A tela atualiza sozinha a cada 2 s. Clique na imagem para clicar no portal.</small></div>`;
}
function ligarIntervencao(i, aoTerminar) {
  const terminar = aoTerminar || (() => { S.ivAberta = null; intervencoes(); });
  const acao = (body) => api(`/api/intervencoes/${i.id}/acao`, { method: 'POST', body });
  const recarregar = () => { const im = $('#iv-tela-img'); if (im) im.src = `/api/intervencoes/${i.id}/tela?c=${Date.now()}`; };
  if (S.ivTimer) clearInterval(S.ivTimer);
  if ($('#iv-tela-img')) S.ivTimer = setInterval(recarregar, 2000);
  const img = $('#iv-tela-img');
  if (img) img.onclick = async (e) => { const r = img.getBoundingClientRect(); const esc2 = img.naturalWidth / r.width; await acao({ acao: 'clique', x: Math.round((e.clientX - r.left) * esc2), y: Math.round((e.clientY - r.top) * esc2) }).catch((er) => toast(er.message, 'erro')); recarregar(); };
  if ($('#iv-janela')) $('#iv-janela').onclick = async () => { await acao({ acao: 'mostrar_janela' }).then(() => toast('Janela do portal trazida para a frente.', 'ok')).catch((er) => toast(er.message, 'erro')); };
  if ($('#iv-dig')) $('#iv-dig').onclick = async () => { await acao({ acao: 'digitar', texto: $('#iv-digitar').value }); $('#iv-digitar').value = ''; recarregar(); };
  $$('[data-tecla]').forEach((b) => (b.onclick = async () => { await acao({ acao: 'tecla', tecla: b.dataset.tecla }); recarregar(); }));
  $$('[data-rolar]').forEach((b) => (b.onclick = async () => { await acao({ acao: 'rolar', dy: Number(b.dataset.rolar) }); recarregar(); }));
  if ($('#iv-ok')) $('#iv-ok').onclick = async () => { await acao({ acao: 'concluir' }).catch((e) => toast(e.message, 'erro')); toast('Robô retomando.', 'ok'); terminar(); };
  if ($('#iv-cancel')) $('#iv-cancel').onclick = async () => { if (!confirm('Cancelar esta tarefa?')) return; await acao({ acao: 'cancelar' }).catch(() => {}); terminar(); };
  if ($('#iv-resp')) $('#iv-resp').onsubmit = async (e) => { e.preventDefault(); await acao({ acao: 'resposta', texto: e.target.texto.value }).catch((er) => toast(er.message, 'erro')); toast('Código enviado. Robô retomando.', 'ok'); terminar(); };
  if ($('#iv-tela')) $('#iv-tela').onclick = () => { $('#iv-img').src = `/api/intervencoes/${i.id}/tela?inteira=1&c=${Date.now()}`; $('#iv-img').classList.remove('hidden'); $('#iv-img').style.maxWidth = '100%'; };
  if ($('#iv-ja')) $('#iv-ja').onclick = async () => { await acao({ acao: 'ja_enviada', protocolo: $('#iv-prot').value }); terminar(); };
  if ($('#iv-reenv')) $('#iv-reenv').onclick = async () => { if (!confirm('Confirma que a solicitação NÃO foi registrada no portal? Será reenviada.')) return; await acao({ acao: 'reenviar' }); terminar(); };
}

// ---------------- Documentos ----------------
async function documentos() {
  $('#titulo').textContent = 'Central de Documentos';
  const docs = await api('/api/documentos');
  $('#view').innerHTML = `<div class="card">${docs.length ? `<table class="tabela"><thead><tr><th>Pessoa</th><th>Certidão</th><th>Resultado</th><th>Protocolo</th><th>Emissão</th><th>Validade</th><th></th></tr></thead><tbody>
    ${docs.map((d) => `<tr><td><a href="#pessoa/${d.pessoa_id}">${esc(d.nome)}</a><br><small class="mono">${esc(d.cpf_mask)}</small></td>
      <td>${esc(nomePortal(d.portal))}<br><small>${esc(nomeTipo(d.portal, d.tipo))}${d.origem === 'manual' ? ' · anexado' : ''}</small></td>
      <td>${st(d.status)}${d.resultado_conferido ? '<br><small style="color:var(--ok)">✓ conferido</small>' : '<br><small style="color:var(--warn)">a conferir</small>'}</td>
      <td class="mono">${esc(d.protocolo || '—')}</td><td>${dataBR(d.emitida_em)}</td>
      <td>${d.validade_ate ? `<span style="${d.validade_ate < new Date().toISOString().slice(0, 10) ? 'color:var(--err)' : ''}">${dataBR(d.validade_ate)}</span>` : '—'}</td>
      <td style="text-align:right;white-space:nowrap"><button class="btn sm" data-ver="${d.id}">Abrir</button> <a class="btn sm" href="/api/documentos/${d.id}/arquivo?baixar=1">Baixar</a> <button class="btn sm" data-aut="${d.id}">✓</button>${!d.resultado_conferido ? ` <button class="btn sm primary" data-conferir-doc="${d.tarefa_id}" data-pessoa="${d.pessoa_id}">Conferir</button>` : ''}</td></tr>`).join('')}
    </tbody></table>` : '<div class="vazio">Nenhum documento capturado ainda.</div>'}</div>`;
  ligarAcoesCert();
  $$('[data-conferir-doc]').forEach((b) => (b.onclick = () => conferir(b.dataset.conferirDoc, Number(b.dataset.pessoa))));
}

// ---------------- Janela automática de verificação (CAPTCHA por cima de qualquer tela) ----------------
const POP = { atual: null, adiado: new Set() };
async function popupIntervencao() {
  if (!pode('intervir') || S.view === 'intervencoes' || POP.atual) return;
  const lista = await api('/api/intervencoes').catch(() => []);
  const i = lista.find((x) => !POP.adiado.has(x.id) && (x.ao_vivo || x.tipo === 'verificar_envio'));
  if (!i) return;
  POP.atual = i.id;
  const restantes = lista.filter((x) => x.id !== i.id && (x.ao_vivo || x.tipo === 'verificar_envio')).length;
  $('#iv-pop-corpo').innerHTML = `<div class="iv-pop-topo"><span class="st aguardando_intervencao">O robô precisa de você</span>${restantes ? `<small>+${restantes} na fila</small>` : ''}</div><div class="iv">${painelIntervencao(i)}</div>
    <div class="linha" style="margin-top:10px"><button class="btn ghost sm" id="iv-pop-depois">Resolver depois</button></div>`;
  $('#iv-pop').classList.remove('hidden');
  const fechar = () => { if (S.ivTimer) { clearInterval(S.ivTimer); S.ivTimer = null; } $('#iv-pop').classList.add('hidden'); $('#iv-pop-corpo').innerHTML = ''; POP.atual = null; };
  ligarIntervencao(i, () => { fechar(); atualizarBadge(); setTimeout(popupIntervencao, 800); });
  $('#iv-pop-depois').onclick = () => { POP.adiado.add(i.id); fechar(); toast('Fica em Intervenções quando quiser resolver.'); };
  const inp = $('#iv-pop input[name=texto]'); if (inp) inp.focus();
}

// ---------------- Diagnóstico ----------------
const CAT = { exigencia: ['Exigência do portal', 'var(--hum)'], tecnica: ['Falha técnica', 'var(--err)'], orgao: ['Depende do órgão', 'var(--warn)'], config: ['Configuração/cadastro', '#0369a1'], operador: ['Sem resposta humana', 'var(--mut)'] };
async function diagnostico(pid) {
  $('#titulo').textContent = 'Diagnóstico das certidões';
  const d = await api('/api/diagnostico' + (pid ? `?pessoa=${pid}` : ''));
  const r = d.resumo;
  const k = (l, v, c = '') => `<div class="kpi ${c}"><small>${l}</small><b>${v}</b></div>`;
  $('#view').innerHTML = `<div class="kpis">${k('Taxa de emissão', r.taxa_emissao + '%', 'ok')}${k('Emitidas', `${r.emitidas}/${r.total}`)}${k('Intervenções obrigatórias', r.intervencoes_obrigatorias, 'hum')}${k('Falhas técnicas', r.falhas_tecnicas, 'err')}${k('Dependem do órgão', r.dependem_do_orgao, 'warn')}${k('Configuração pendente', r.configuracao_pendente)}</div>
  <div class="card">${d.linhas.length ? `<table class="tabela"><thead><tr><th>Portal</th><th>Etapa atual</th><th>Resultado</th><th>Motivo da falha</th><th>Última tentativa</th><th>Próxima ação</th></tr></thead><tbody>
  ${d.linhas.map((l) => `<tr style="cursor:pointer" data-diag="${l.tarefa_id}"><td><b>${esc(l.portal_nome)}</b><br><small>${esc(l.tipo_nome || '')}</small></td><td>${esc(l.etapa_atual)}</td><td>${st(l.status)}</td>
    <td>${l.motivo ? `<span style="color:${CAT[l.categoria] ? CAT[l.categoria][1] : 'inherit'};font-weight:600">${esc(l.motivo)}</span><br><small>${esc(CAT[l.categoria] ? CAT[l.categoria][0] : '')} · <span class="mono">${esc(l.codigo)}</span></small>${l.detalhe ? `<br><small>${esc(l.detalhe).slice(0, 160)}</small>` : ''}` : '—'}</td>
    <td><small>${dataBR(l.ultima_tentativa)}<br>${l.tentativas} tentativa(s) · ${l.n_execucoes} execução(ões)</small></td><td><small>${esc(l.proxima_acao)}</small></td></tr>`).join('')}</tbody></table>` : '<div class="vazio">Nenhuma solicitação ainda.</div>'}</div>`;
  $$('[data-diag]').forEach((b) => (b.onclick = () => modalDiagnostico(b.dataset.diag)));
}
async function modalDiagnostico(tid) {
  const d = await api(`/api/tarefas/${tid}/diagnostico`);
  const ic = (ok) => (ok === true ? '<b style="color:var(--ok)">✓</b>' : ok === false ? '<b style="color:var(--err)">✗</b>' : '<b style="color:var(--hum)">●</b>');
  abrirModal(`<h2>Diagnóstico — ${esc(nomePortal(d.portal))} · ${esc(nomeTipo(d.portal, d.tipo))}</h2>
    <div class="dados"><div><small>Resultado</small>${st(d.status)}</div><div><small>Etapa atual</small>${esc(d.etapa_atual)}</div><div><small>Motivo</small>${esc(d.motivo || '—')}</div><div><small>Próxima ação</small>${esc(d.proxima_acao)}</div></div>
    <h3 style="margin-top:18px">Execuções (mais recente primeiro)</h3>
    ${d.execucoes.length ? d.execucoes.map((e) => `<div class="card" style="margin-bottom:10px;padding:12px"><div class="linha" style="justify-content:space-between"><b>${dataBR(e.inicio)} · ${esc(e.modo)}</b><span class="mono">${esc(e.codigo || e.resultado || 'em andamento')}</span></div>
      <div class="timeline" style="margin-top:8px">${e.passos.map((p) => `<div><small>${ic(p.ok)} ${esc(p.nome)}</small><span>${esc(p.detalhe || '')}</span></div>`).join('') || '<small class="mut">Sem etapas registradas.</small>'}</div>
      ${e.detalhe ? `<p class="mut" style="font-size:12px;margin:8px 0 0">${esc(e.detalhe)}</p>` : ''}${e.url_final ? `<p class="mono mut" style="font-size:11px;margin:4px 0 0">${esc(e.url_final)}</p>` : ''}</div>`).join('') : '<p class="mut">Nenhuma execução registrada (versões anteriores à 1.0.5 não guardavam etapas).</p>'}`);
}

// ---------------- Portais ----------------
async function telaPortais() {
  $('#titulo').textContent = 'Portais integrados';
  const cfg = pode('usuarios') ? await api('/api/configuracoes') : null;
  $('#view').innerHTML = (cfg ? `<form class="card" id="f-cfg"><h2>Solicitante do TJMG</h2>
    <p class="mut" style="margin-top:-6px">O TJMG exige uma pessoa da escola como solicitante. O código de verificação e as certidões chegam neste e-mail.</p>
    <div class="form-grid"><label>Nome<input name="tjmg_nome" value="${esc(cfg.tjmg_nome)}" required></label>
    <label>CPF<input name="tjmg_cpf" placeholder="${cfg.tjmg_cpf ? esc(cfg.tjmg_cpf) + ' (salvo)' : ''}" ${cfg.tjmg_cpf ? '' : 'required'}></label>
    <label>E-mail<input name="tjmg_email" type="email" value="${esc(cfg.tjmg_email)}" required></label></div>
    <p class="erro" id="cfg-erro"></p><button class="btn primary">Salvar</button></form>
    <form class="card" id="f-av"><h2>Avisos no celular</h2>
    <p class="mut" style="margin-top:-6px">Quando um portal pedir CAPTCHA ou código, a Central manda UM aviso com todas as verificações pendentes e um link para resolver pelo celular.</p>
    <div class="form-grid"><label>Canal<select name="canal"><option value="">Desligado</option><option value="whatsapp">WhatsApp (CallMeBot, grátis)</option><option value="ntfy">App ntfy (grátis, Android/iPhone)</option></select></label>
    <label class="av-wa">Seu WhatsApp (com DDI)<input name="telefone" placeholder="+5531999999999"></label>
    <label class="av-wa">Chave CallMeBot<input name="apikey" type="password" autocomplete="off"></label>
    <label class="av-ntfy">Tópico ntfy (nome secreto)<input name="topico" placeholder="ex.: escolabrasil-certidoes-8f3k2"></label>
    <label class="full">Endereço que o celular usa para abrir a Central<input name="url_base"></label></div>
    <p class="mut av-wa" style="font-size:12px">Ativar o WhatsApp (uma vez): siga as instruções em <a href="https://www.callmebot.com/blog/free-api-whatsapp-messages/" target="_blank" rel="noopener noreferrer">callmebot.com</a> — você manda uma mensagem de autorização para o número deles e recebe a sua chave. Cole a chave acima.</p>
    <p class="mut av-ntfy" style="font-size:12px">Instale o app <b>ntfy</b> no celular, toque em “+” e assine o mesmo tópico digitado acima.</p>
    <p class="mut" style="font-size:12px" id="av-ip"></p>
    <p class="erro" id="av-erro"></p><div class="linha"><button class="btn primary">Salvar avisos</button><button type="button" class="btn" id="av-teste">Enviar aviso de teste</button></div></form>
    <div class="card"><h2>Navegador dos robôs</h2>
    <label style="display:flex;gap:10px;align-items:center;font-weight:500"><input type="checkbox" id="nav-visivel" style="width:auto" ${cfg.navegador_visivel ? 'checked' : ''}> Mostrar as janelas do Chrome enquanto os robôs trabalham</label>
    <p class="mut" style="font-size:12px;margin:8px 0 0">Recomendado se algum portal (ex.: TSE) não mostrar o formulário: os robôs passam a usar uma janela normal do Chrome, que você pode acompanhar e onde pode resolver verificações diretamente.</p></div>
    <form class="card" id="f-ia"><h2>Assistente de IA</h2>
    <p class="mut" style="margin-top:-6px">Sem chave, o assistente responde as perguntas mais comuns. Com uma chave (o Google Gemini e o Groq têm plano grátis) ele conversa livremente e executa ações. Nomes das pessoas são enviados ao provedor; CPF completo, RG, filiação e e-mail nunca são enviados.</p>
    <div class="form-grid"><label>Provedor<select name="ia_provedor">${Object.entries(cfg.provedores).map(([k, v]) => `<option value="${k}" ${cfg.ia_provedor === k ? 'selected' : ''}>${esc(v.nome)}</option>`).join('')}</select></label>
    <label>Modelo<input name="ia_modelo" value="${esc(cfg.ia_modelo)}"></label>
    <label>Chave da API<input name="ia_chave" type="password" placeholder="${cfg.ia_chave ? esc(cfg.ia_chave) + ' (salva)' : 'cole aqui a chave'}" autocomplete="off"></label></div>
    <p class="mut" style="font-size:12px">Pegar chave grátis: <a id="ia-link" target="_blank" rel="noopener noreferrer" href="${esc(cfg.provedores[cfg.ia_provedor].chave)}">${esc(cfg.provedores[cfg.ia_provedor].chave)}</a></p>
    <p class="erro" id="ia-erro"></p><div class="linha"><button class="btn primary">Salvar IA</button>${cfg.ia_chave ? '<button type="button" class="btn danger" id="ia-remover">Remover chave</button>' : ''}</div></form>` : '') + `<div class="portais-grid">${S.portais.map((p) => `<div class="cert"><div class="topo"><b>${esc(p.nome)}</b><span class="st">${p.emissao === 'imediata' ? 'Emissão imediata' : 'Emissão posterior'}</span></div>
    <small>${esc(p.orgao)}</small><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" class="mono" style="font-size:11.5px;word-break:break-all">${esc(p.url)}</a>
    <div class="meta"><span>Certidões: ${p.tipos.map((t) => esc(t.nome)).join(', ')}</span><span>Exige: ${p.obrigatorios.map((c) => NOMES_CAMPOS[c] || c).join(', ')}</span>${p.opcionais.length ? `<span>Opcional: ${p.opcionais.map((c) => NOMES_CAMPOS[c] || c).join(', ')}</span>` : ''}</div></div>`).join('')}</div>`;
  if ($('#f-av')) {
    const f = $('#f-av'); const av = await api('/api/configuracoes/avisos');
    f.canal.value = av.canal || ''; f.telefone.value = av.telefone || ''; f.topico.value = av.topico || ''; f.url_base.value = av.url_base || '';
    if (av.apikey) f.apikey.placeholder = 'salva';
    $('#av-ip').innerHTML = `O celular precisa estar no <b>mesmo Wi-Fi</b> deste computador. Na primeira vez, se o Windows perguntar sobre o firewall do Node.js, clique em <b>Permitir</b>.${av.ips.length > 1 ? ' IPs deste computador: ' + av.ips.map(esc).join(', ') : ''}`;
    const mostrar = () => { $$('.av-wa').forEach((e) => e.classList.toggle('hidden', f.canal.value !== 'whatsapp')); $$('.av-ntfy').forEach((e) => e.classList.toggle('hidden', f.canal.value !== 'ntfy')); };
    f.canal.onchange = mostrar; mostrar();
    f.onsubmit = async (e) => { e.preventDefault(); try { await api('/api/configuracoes/avisos', { method: 'PUT', body: Object.fromEntries(new FormData(f)) }); toast('Avisos salvos.', 'ok'); } catch (er) { $('#av-erro').textContent = er.message; } };
    $('#av-teste').onclick = async () => { $('#av-erro').textContent = ''; try { await api('/api/configuracoes/avisos', { method: 'PUT', body: Object.fromEntries(new FormData(f)) }); await api('/api/configuracoes/avisos/teste', { method: 'POST' }); toast('Aviso de teste enviado. Confira o celular.', 'ok'); } catch (er) { $('#av-erro').textContent = er.message; } };
  }
  if ($('#nav-visivel')) $('#nav-visivel').onchange = async (e) => { await api('/api/configuracoes/navegador', { method: 'PUT', body: { visivel: e.target.checked } }); toast(e.target.checked ? 'Os robôs vão usar janelas visíveis do Chrome.' : 'Os robôs vão trabalhar em segundo plano.', 'ok'); };
  if ($('#f-ia')) {
    const f = $('#f-ia');
    f.ia_provedor.onchange = () => { const p = cfg.provedores[f.ia_provedor.value]; f.ia_modelo.value = p.modelo; $('#ia-link').href = p.chave; $('#ia-link').textContent = p.chave; };
    f.onsubmit = async (e) => { e.preventDefault(); try { await api('/api/configuracoes/ia', { method: 'PUT', body: Object.fromEntries(new FormData(f)) }); toast('Assistente configurado.', 'ok'); telaPortais(); } catch (er) { $('#ia-erro').textContent = er.message; } };
    if ($('#ia-remover')) $('#ia-remover').onclick = async () => { await api('/api/configuracoes/ia', { method: 'PUT', body: { remover_chave: true } }); telaPortais(); };
  }
  if ($('#f-cfg')) $('#f-cfg').onsubmit = async (e) => {
    e.preventDefault(); $('#cfg-erro').textContent = '';
    const dados = Object.fromEntries(new FormData(e.target)); if (!dados.tjmg_cpf) delete dados.tjmg_cpf;
    try { const r = await api('/api/configuracoes', { method: 'PUT', body: dados }); toast(`Salvo. ${r.reenfileiradas} pendência(s) retomada(s).`, 'ok'); telaPortais(); }
    catch (er) { $('#cfg-erro').textContent = er.message; }
  };
}

// ---------------- Auditoria / Usuários ----------------
async function auditoria() {
  $('#titulo').textContent = 'Auditoria de acessos';
  const l = await api('/api/auditoria');
  $('#view').innerHTML = `<div class="card"><table class="tabela"><thead><tr><th>Quando</th><th>Usuário</th><th>Ação</th><th>Alvo</th><th>IP</th></tr></thead><tbody>
    ${l.map((a) => `<tr><td><small>${dataBR(a.criado_em)}</small></td><td>${esc(a.usuario || '—')}</td><td>${esc(a.acao.replace(/_/g, ' '))}</td><td class="mono">${esc(a.alvo || '')}</td><td class="mono">${esc(a.ip || '')}</td></tr>`).join('')}</tbody></table></div>`;
}
async function usuarios() {
  $('#titulo').textContent = 'Usuários e permissões';
  const l = await api('/api/usuarios');
  $('#view').innerHTML = `<div class="card"><table class="tabela"><thead><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Situação</th><th></th></tr></thead><tbody>
    ${l.map((u) => `<tr><td>${esc(u.nome)}</td><td>${esc(u.email)}</td><td>${esc(u.papel)}</td><td>${u.ativo ? 'Ativo' : '<span style="color:var(--err)">Inativo</span>'}</td><td>${u.id !== S.usuario.id ? `<button class="btn sm" data-u="${u.id}" data-ativo="${u.ativo ? 0 : 1}">${u.ativo ? 'Desativar' : 'Reativar'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <form class="card" id="f-user"><h2>Novo usuário</h2><div class="form-grid">
      <label>Nome<input name="nome" required></label><label>E-mail<input name="email" type="email" required></label>
      <label>Senha (mín. 10)<input name="senha" type="password" minlength="10" required></label>
      <label>Papel<select name="papel"><option value="operador">Operador — cadastra, solicita, resolve intervenções, vê documentos</option><option value="auditor">Auditor — vê indicadores e auditoria, sem dados pessoais</option><option value="admin">Administrador — tudo, inclusive exclusões e usuários</option></select></label>
    </div><p class="erro" id="fu-erro"></p><button class="btn primary">Criar usuário</button></form>`;
  $$('[data-u]').forEach((b) => (b.onclick = async () => { await api(`/api/usuarios/${b.dataset.u}`, { method: 'PUT', body: { ativo: b.dataset.ativo === '1' } }); usuarios(); }));
  $('#f-user').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/usuarios', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Usuário criado.', 'ok'); usuarios(); } catch (er) { $('#fu-erro').textContent = er.message; } };
}

// ---------------- Assistente ----------------
const IA = { msgs: [], ocupado: false };
function mdLeve(t) {
  // escapa tudo e só então aplica negrito, quebras, listas e links INTERNOS (#...)
  return esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((#[a-z0-9/_-]+)\)/gi, '<a href="$2">$1</a>')
    .replace(/^- (.*)$/gm, '• $1').replace(/\n/g, '<br>');
}
function iaRender() {
  const box = $('#ia-msgs');
  if (!IA.msgs.length) box.innerHTML = `<div class="ia-msg ia">Olá, ${esc(S.usuario.nome.split(' ')[0])}! Sou o assistente da Central. Posso consultar certidões, explicar erros e até disparar buscas. Ex.: <b>"buscar todas da Maria"</b>.</div>`;
  else box.innerHTML = IA.msgs.map((m) => `<div class="ia-msg ${m.role === 'user' ? 'eu' : 'ia'}">${m.role === 'user' ? esc(m.content) : mdLeve(m.content)}</div>`).join('') + (IA.ocupado ? '<div class="ia-msg ia pensando">pensando…</div>' : '');
  box.scrollTop = box.scrollHeight;
  $('#ia-sugestoes').classList.toggle('hidden', IA.msgs.length > 0);
}
async function iaEnviar(texto) {
  texto = String(texto || '').trim(); if (!texto || IA.ocupado) return;
  IA.msgs.push({ role: 'user', content: texto }); IA.ocupado = true; iaRender();
  try {
    const r = await api('/api/agente', { method: 'POST', body: { mensagens: IA.msgs } });
    IA.msgs.push({ role: 'assistant', content: r.resposta });
    $('#ia-modo').textContent = r.modo === 'ia' ? 'IA conectada' : 'Modo básico (sem IA)';
    if (r.acoes && r.acoes.length) { if (S.view === 'painel') painel(true); else if (S.view === 'pessoa') pessoa(S.pessoaId, true); }
  } catch (e) { IA.msgs.push({ role: 'assistant', content: `⚠️ ${e.message}` }); }
  IA.ocupado = false; iaRender();
}
$('#ia-botao').onclick = () => { $('#ia-painel').classList.toggle('hidden'); iaRender(); $('#ia-input').focus(); };
$('#ia-fechar').onclick = () => $('#ia-painel').classList.add('hidden');
$('#ia-form').onsubmit = (e) => { e.preventDefault(); const v = $('#ia-input').value; $('#ia-input').value = ''; iaEnviar(v); };
$$('#ia-sugestoes button').forEach((b) => (b.onclick = () => iaEnviar(b.textContent)));
$('#ia-msgs').addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]') && window.innerWidth < 860) $('#ia-painel').classList.add('hidden'); });

// ---------------- Modal ----------------
function abrirModal(html) { $('#modal-corpo').innerHTML = html; $('#modal').classList.remove('hidden'); }
function fecharModal() { $('#modal').classList.add('hidden'); $('#modal-corpo').innerHTML = ''; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-fechar]')) fecharModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharModal(); });

iniciar();
