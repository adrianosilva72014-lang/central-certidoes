'use strict';
/**
 * Assistente (agente) da Central de Certidões.
 * - Com chave de IA configurada: usa qualquer provedor compatível com a API OpenAI (Gemini, Groq,
 *   OpenRouter, OpenAI, Anthropic) com "ferramentas" que consultam e operam o sistema.
 * - Sem chave: modo local, entende as perguntas mais comuns por palavras-chave.
 * Privacidade: as ferramentas nunca entregam CPF completo, RG, filiação ou e-mail à IA.
 */
const db = require('./db');
const repo = require('./repo');
const registro = require('./portals');
const { STATUS } = require('./status');
const C = require('./crypto');

const PROVEDORES = {
  gemini: { nome: 'Google Gemini (grátis)', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', modelo: 'gemini-2.5-flash', chave: 'https://aistudio.google.com/apikey' },
  groq: { nome: 'Groq (grátis)', url: 'https://api.groq.com/openai/v1/chat/completions', modelo: 'llama-3.3-70b-versatile', chave: 'https://console.groq.com/keys' },
  openrouter: { nome: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions', modelo: 'meta-llama/llama-3.3-70b-instruct:free', chave: 'https://openrouter.ai/keys' },
  anthropic: { nome: 'Claude (Anthropic)', url: 'https://api.anthropic.com/v1/chat/completions', modelo: 'claude-haiku-5-5', chave: 'https://console.anthropic.com/' },
  openai: { nome: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions', modelo: 'gpt-4o-mini', chave: 'https://platform.openai.com/api-keys' },
};

function configIA() {
  const provedor = repo.lerConfig('ia_provedor') || 'gemini';
  const p = PROVEDORES[provedor] || PROVEDORES.gemini;
  return { provedor, chave: repo.lerConfig('ia_chave'), modelo: repo.lerConfig('ia_modelo') || p.modelo, url: p.url, testeUrl: process.env.IA_URL_TESTE };
}

// ------------------------------------------------------------------ ferramentas
const nomePortal = (id) => (registro.portais[id] || { nome: id }).nome;
const nomeTipo = (pid, tid) => (((registro.portais[pid] || {}).tipos || []).find((t) => t.id === tid) || { nome: tid }).nome;

function acharPessoa(args) {
  if (args.pessoa_id) return repo.lerPessoa(Number(args.pessoa_id));
  if (args.nome) {
    const l = repo.listarPessoas(args.nome);
    if (l.length === 1) return repo.lerPessoa(l[0].id);
    if (l.length > 1) return { ambiguo: l.slice(0, 8).map((p) => ({ pessoa_id: p.id, nome: p.nome, cpf: p.cpf_mask })) };
  }
  return null;
}

const FERRAMENTAS = [
  { nome: 'resumo_geral', desc: 'Números do painel: pessoas, certidões emitidas, pendentes, com erro, aguardando intervenção, vencendo.', params: {}, perm: 'ver',
    exec: () => {
      const c = (sql) => db.prepare(sql).get().n;
      return {
        pessoas: c('SELECT COUNT(*) n FROM pessoas'), solicitadas: c('SELECT COUNT(*) n FROM tarefas'),
        emitidas: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('emitida','positiva','negativa')"),
        positivas: c("SELECT COUNT(*) n FROM tarefas WHERE status='positiva'"),
        pendentes: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('aguardando_solicitacao','em_processamento','solicitada','aguardando_orgao')"),
        com_erro: c("SELECT COUNT(*) n FROM tarefas WHERE status IN ('erro','nova_tentativa')"),
        aguardando_intervencao: c("SELECT COUNT(*) n FROM tarefas WHERE status='aguardando_intervencao'"),
        vencendo_15_dias: c("SELECT COUNT(*) n FROM tarefas WHERE validade_ate BETWEEN date('now') AND date('now','+15 days')"),
      };
    } },
  { nome: 'listar_pessoas', desc: 'Lista pessoas cadastradas (filtro opcional por parte do nome) com contagem de certidões.', params: { busca: { type: 'string', description: 'parte do nome' } }, perm: 'ver',
    exec: (a) => repo.listarPessoas(a.busca).slice(0, 25).map((p) => ({ pessoa_id: p.id, nome: p.nome, cpf: p.cpf_mask, emitidas: p.emitidas, total: p.total, erros: p.erros, intervencao: p.intervencao, link: `#pessoa/${p.id}` })) },
  { nome: 'certidoes_da_pessoa', desc: 'Situação de cada certidão de uma pessoa (por id ou nome): status, mensagem, erro, protocolo, validade.', params: { pessoa_id: { type: 'integer' }, nome: { type: 'string' } }, perm: 'ver',
    exec: (a) => {
      const p = acharPessoa(a);
      if (!p) return { erro: 'Pessoa não encontrada.' };
      if (p.ambiguo) return { varias_pessoas: p.ambiguo };
      const faltam = registro.listar().map((po) => ({ portal: po.nome, faltam: registro.faltantes(po, p) })).filter((x) => x.faltam.length);
      return {
        pessoa_id: p.id, nome: p.nome, cpf: p.cpf_mask, link: `#pessoa/${p.id}`, dados_faltando: faltam,
        certidoes: repo.tarefasDaPessoa(p.id).map((t) => ({ tarefa_id: t.id, portal: nomePortal(t.portal), tipo: nomeTipo(t.portal, t.tipo), status: STATUS[t.status], mensagem: t.mensagem, erro: t.erro && t.erro.replace(/\[captura:.*\]/, ''), protocolo: t.protocolo, emitida_em: t.emitida_em, validade_ate: t.validade_ate, tem_pdf: !!t.documento_id, conferido: !!t.resultado_conferido })),
      };
    } },
  { nome: 'buscar_todas_certidoes', desc: 'Dispara a busca de TODAS as certidões de uma pessoa (botão BUSCAR TODAS). Só use quando o usuário pedir.', params: { pessoa_id: { type: 'integer' }, nome: { type: 'string' } }, perm: 'solicitar', acao: true,
    exec: (a, ctx) => {
      const p = acharPessoa(a);
      if (!p) return { erro: 'Pessoa não encontrada.' };
      if (p.ambiguo) return { varias_pessoas: p.ambiguo, aviso: 'Pergunte ao usuário qual pessoa.' };
      const r = require('./orquestrador').buscarTodas(p.id, ctx.usuario.id);
      repo.auditar(ctx.usuario.id, 'agente_buscar_todas', `pessoa:${p.id}`, r, ctx.ip);
      return { ok: true, pessoa: p.nome, link: `#pessoa/${p.id}`, ...r };
    } },
  { nome: 'tentar_pendencias', desc: 'Coloca de volta na fila todas as certidões com erro ou pendentes (botão TENTAR NOVAMENTE AS PENDÊNCIAS). Só use quando o usuário pedir.', params: {}, perm: 'solicitar', acao: true,
    exec: (a, ctx) => { const n = require('./orquestrador').tentarPendencias(); repo.auditar(ctx.usuario.id, 'agente_tentar_pendencias', null, { n }, ctx.ip); return { reenfileiradas: n }; } },
  { nome: 'tentar_novamente', desc: 'Tenta de novo uma certidão específica (tarefa_id). Só use quando o usuário pedir.', params: { tarefa_id: { type: 'integer' } }, perm: 'solicitar', acao: true,
    exec: (a, ctx) => { require('./orquestrador').tentarNovamente(Number(a.tarefa_id)); repo.auditar(ctx.usuario.id, 'agente_tentar_novamente', `tarefa:${a.tarefa_id}`, null, ctx.ip); return { ok: true }; } },
  { nome: 'intervencoes_abertas', desc: 'Lista as verificações (CAPTCHA, código por e-mail) esperando um humano.', params: {}, perm: 'ver',
    exec: () => db.prepare("SELECT i.id, i.tipo, i.instrucao, t.portal, t.pessoa_id, p.nome_enc FROM intervencoes i JOIN tarefas t ON t.id=i.tarefa_id JOIN pessoas p ON p.id=t.pessoa_id WHERE i.status='aberta'").all()
      .map((r) => ({ portal: nomePortal(r.portal), tipo: r.tipo, instrucao: r.instrucao, pessoa: C.dec(r.nome_enc), link: '#intervencoes' })) },
  { nome: 'vencimentos', desc: 'Certidões vencidas ou que vencem nos próximos N dias.', params: { dias: { type: 'integer' } }, perm: 'ver',
    exec: (a) => db.prepare("SELECT t.portal, t.tipo, t.validade_ate, t.pessoa_id, p.nome_enc FROM tarefas t JOIN pessoas p ON p.id=t.pessoa_id WHERE t.validade_ate IS NOT NULL AND t.validade_ate <= date('now', ?) ORDER BY t.validade_ate").all(`+${Number(a.dias) || 15} days`)
      .map((r) => ({ pessoa: C.dec(r.nome_enc), certidao: `${nomePortal(r.portal)} · ${nomeTipo(r.portal, r.tipo)}`, validade: r.validade_ate, link: `#pessoa/${r.pessoa_id}` })) },
  { nome: 'portais', desc: 'Portais integrados, certidões de cada um, dados exigidos e tipo de emissão.', params: {}, perm: 'ver',
    exec: () => registro.listar().map((p) => ({ portal: p.nome, certidoes: p.tipos.map((t) => t.nome), exige: p.camposObrigatorios, emissao: p.emissao })) },
];

const SISTEMA = `Você é o Assistente da Central de Certidões da Escola Brasil (software Ultra Controle Pro).
Responda SEMPRE em português do Brasil, de forma curta, clara e prática, para funcionários da secretaria.
Use as ferramentas para consultar dados reais — nunca invente números, nomes ou status.
Ações (buscar certidões, tentar novamente) só quando o usuário pedir claramente; depois diga o que foi feito.
Para levar o usuário a uma tela, use links markdown internos: [Ver Maria](#pessoa/3), [Intervenções](#intervencoes), [Documentos](#documentos), [Portais](#portais).
Conhecimento do sistema:
- "Buscar todas" cria uma tarefa por certidão (9 no total) e os robôs trabalham em paralelo.
- CAPTCHA/"Não sou um robô"/código por e-mail: o robô para e o funcionário resolve em Intervenções (o sistema nunca burla CAPTCHA).
- TJMG exige solicitante da escola (Portais → Solicitante do TJMG) e envia certidão por e-mail; anexar com "Anexar PDF recebido".
- Polícia Civil: CPF para quem tem a nova carteira (CIN); RG para quem tem a antiga. Com registros, orienta atendimento presencial (status Indisponível).
- "Negativa"/"Positiva" são sugestões lidas do PDF oficial; precisam de "Conferir resultado".
- Portal em manutenção => "Necessita nova tentativa", o sistema tenta sozinho depois.
Não peça nem repita CPF completo, RG ou dados sensíveis.`;

// ------------------------------------------------------------------ modo com IA
async function conversarIA(mensagens, ctx, cfg) {
  const perms = ctx.permissoes;
  const ferr = FERRAMENTAS.filter((f) => perms.includes(f.perm));
  const tools = ferr.map((f) => ({ type: 'function', function: { name: f.nome, description: f.desc, parameters: { type: 'object', properties: f.params } } }));
  const hist = [{ role: 'system', content: SISTEMA }, ...mensagens.slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 2000) }))];
  const acoes = [];
  for (let passo = 0; passo < 6; passo++) {
    const resp = await fetch(cfg.testeUrl || cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.chave}`, 'x-api-key': cfg.chave, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: cfg.modelo, messages: hist, tools, tool_choice: 'auto', temperature: 0.2 }),
      signal: AbortSignal.timeout(45000),
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = (j.error && (j.error.message || j.error)) || `HTTP ${resp.status}`;
      throw Object.assign(new Error(`A IA recusou a solicitação: ${String(msg).slice(0, 200)}`), { status: 502 });
    }
    const m = j.choices && j.choices[0] && j.choices[0].message;
    if (!m) throw Object.assign(new Error('Resposta vazia da IA.'), { status: 502 });
    if (!m.tool_calls || !m.tool_calls.length) return { resposta: m.content || '(sem resposta)', acoes, modo: 'ia' };
    hist.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
    for (const tc of m.tool_calls) {
      const f = ferr.find((x) => x.nome === tc.function.name);
      let saida;
      try {
        const args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        saida = f ? await f.exec(args, ctx) : { erro: 'Ferramenta indisponível para seu perfil.' };
        if (f && f.acao) acoes.push(f.nome);
      } catch (e) { saida = { erro: e.message }; }
      hist.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(saida).slice(0, 12000) });
    }
  }
  return { resposta: 'Fiz várias consultas mas não consegui concluir. Pode reformular a pergunta?', acoes, modo: 'ia' };
}

// ------------------------------------------------------------------ modo local (sem chave)
function conversarLocal(texto, ctx) {
  const t = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const f = (n) => FERRAMENTAS.find((x) => x.nome === n);
  const pode = (n) => ctx.permissoes.includes(f(n).perm);
  const nomeNaFrase = () => { const m = String(texto).match(/(?:de|do|da|para|pra)\s+([A-Za-zÀ-ú]+(?:\s+[A-Za-zÀ-ú]+){0,4})\s*\??$/); return m && m[1]; };

  if (/(busca|buscar|emitir|tirar|solicitar).*(todas|certid)/.test(t) && nomeNaFrase() && pode('buscar_todas_certidoes')) {
    const r = f('buscar_todas_certidoes').exec({ nome: nomeNaFrase() }, ctx);
    if (r.erro) return `Não encontrei "${nomeNaFrase()}" no cadastro.`;
    if (r.varias_pessoas) return 'Encontrei mais de uma pessoa:\n' + r.varias_pessoas.map((p) => `- [${p.nome}](#pessoa/${p.pessoa_id}) ${p.cpf}`).join('\n') + '\nAbra a pessoa e clique em BUSCAR TODAS.';
    return `Pronto! Iniciei a busca de **${r.criadas}** certidão(ões) de **${r.pessoa}**${r.reaproveitadas ? ` (${r.reaproveitadas} já estavam em andamento)` : ''}. [Acompanhar](${r.link})`;
  }
  if (/tent.*(de novo|novamente)|pendenc/.test(t) && pode('tentar_pendencias')) {
    return `Coloquei **${f('tentar_pendencias').exec({}, ctx).reenfileiradas}** pendência(s) de volta na fila.`;
  }
  if (/interven|captcha|robo parado|esperando/.test(t)) {
    const l = f('intervencoes_abertas').exec();
    return l.length ? `Há **${l.length}** verificação(ões) esperando você:\n${l.map((i) => `- ${i.portal} — ${i.pessoa}`).join('\n')}\n[Abrir Intervenções](#intervencoes)` : 'Nenhuma verificação esperando agora. 🎉';
  }
  if (/venc/.test(t)) {
    const l = f('vencimentos').exec({ dias: 15 });
    return l.length ? `Vencidas ou vencendo em 15 dias:\n${l.map((v) => `- [${v.pessoa}](${v.link}) — ${v.certidao}: ${v.validade.split('-').reverse().join('/')}`).join('\n')}` : 'Nenhuma certidão vencendo nos próximos 15 dias.';
  }
  if (/(certid|situac|status).*(de|do|da)\s/.test(t) && nomeNaFrase()) {
    const r = f('certidoes_da_pessoa').exec({ nome: nomeNaFrase() });
    if (r.erro) return `Não encontrei "${nomeNaFrase()}" no cadastro.`;
    if (r.varias_pessoas) return 'Encontrei mais de uma pessoa:\n' + r.varias_pessoas.map((p) => `- [${p.nome}](#pessoa/${p.pessoa_id})`).join('\n');
    if (!r.certidoes.length) return `${r.nome} ainda não tem solicitações. Peça "buscar todas de ${r.nome.split(' ')[0]}".`;
    return `**${r.nome}**:\n${r.certidoes.map((c) => `- ${c.portal} (${c.tipo}): **${c.status}**${c.erro ? ` — ${c.erro}` : ''}`).join('\n')}\n[Abrir cadastro](${r.link})`;
  }
  if (/erro|falh|problema|nao funciona/.test(t)) {
    const l = db.prepare("SELECT t.portal, t.erro, t.pessoa_id, p.nome_enc FROM tarefas t JOIN pessoas p ON p.id=t.pessoa_id WHERE t.status IN ('erro','nova_tentativa') ORDER BY t.atualizado_em DESC LIMIT 8").all();
    if (!l.length) return 'Nenhuma certidão com erro agora.';
    return 'Certidões com erro:\n' + l.map((e) => `- [${C.dec(e.nome_enc)}](#pessoa/${e.pessoa_id}) — ${nomePortal(e.portal)}: ${String(e.erro || '').replace(/\[captura:.*\]/, '')}`).join('\n') + '\nDica: "Dados insuficientes" = completar o cadastro; "manutenção" = o sistema tenta sozinho depois.';
  }
  if (/quant|resumo|painel|total|como esta/.test(t)) {
    const r = f('resumo_geral').exec();
    return `Hoje: **${r.pessoas}** pessoas · **${r.emitidas}** certidões emitidas (${r.positivas} positiva[s]) · **${r.pendentes}** pendentes · **${r.com_erro}** com erro · **${r.aguardando_intervencao}** esperando você.`;
  }
  return `Posso ajudar com:
- "resumo" — números do painel
- "certidões da Maria" — situação de uma pessoa
- "buscar todas da Maria" — dispara as certidões
- "o que está com erro?"
- "tem captcha esperando?"
- "tentar pendências de novo"
- "o que vence esse mês?"
Para conversar livremente, um administrador pode ativar a IA em [Portais](#portais).`;
}

async function conversar(mensagens, ctx) {
  const cfg = configIA();
  if (cfg.chave || cfg.testeUrl) return conversarIA(mensagens, ctx, cfg);
  const ultima = [...mensagens].reverse().find((m) => m.role === 'user');
  return { resposta: conversarLocal(ultima && ultima.content, ctx), acoes: [], modo: 'local' };
}

module.exports = { conversar, PROVEDORES, configIA, FERRAMENTAS };
