'use strict';
/**
 * Auditoria por execução: cada vez que um robô roda, grava uma "execução" com as etapas
 * (acesso, carregamento, preenchimento, aceite, envio, retorno, emissão, download, armazenamento,
 * validação), o código exato da falha e o motivo exato de cada intervenção humana.
 */
const db = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS execucoes (
  id INTEGER PRIMARY KEY, tarefa_id INTEGER NOT NULL REFERENCES tarefas(id) ON DELETE CASCADE,
  modo TEXT, inicio TEXT NOT NULL DEFAULT (datetime('now')), fim TEXT,
  resultado TEXT, codigo TEXT, detalhe TEXT, url_final TEXT, captura TEXT, passos TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS ix_exec_tarefa ON execucoes(tarefa_id);
`);
try { db.exec('ALTER TABLE tarefas ADD COLUMN codigo_falha TEXT'); } catch { /* já existe */ }
try { db.exec('ALTER TABLE intervencoes ADD COLUMN motivo TEXT'); } catch { /* já existe */ }

// Etapas auditadas (ordem da ordem de serviço)
const ETAPAS = {
  acesso: 'Portal acessado',
  pagina_carregou: 'Página carregou corretamente',
  campos_preenchidos: 'Campos preenchidos',
  dados_aceitos: 'Dados aceitos pelo portal',
  enviado: 'Solicitação enviada',
  retorno_orgao: 'Retorno do órgão',
  documento_emitido: 'Documento emitido',
  pdf_baixado: 'PDF baixado',
  armazenado: 'Armazenado (criptografado)',
  validado: 'Documento validado',
};

/**
 * Códigos de falha / intervenção. tipo:
 *  orgao       — depende do órgão público (fora do ar, manutenção, atendimento presencial)
 *  config      — falta configuração/cadastro na Central
 *  exigencia   — exigência real do portal (CAPTCHA, código por e-mail): intervenção obrigatória
 *  tecnica     — falha técnica da automação (deve ser corrigida no robô)
 *  operador    — ninguém respondeu / cancelado
 */
const CODIGOS = {
  PORTAL_MANUTENCAO: { tipo: 'orgao', texto: 'Portal em manutenção programada', acao: 'Automática: o sistema tenta de novo sozinho mais tarde.' },
  PORTAL_FORA_DO_AR: { tipo: 'orgao', texto: 'Portal fora do ar / sem resposta', acao: 'Automática: nova tentativa com espera crescente.' },
  ATENDIMENTO_PRESENCIAL: { tipo: 'orgao', texto: 'Órgão não emite online para este caso', acao: 'Solicitar presencialmente ao órgão e anexar o PDF recebido.' },
  AGUARDANDO_ORGAO: { tipo: 'orgao', texto: 'Solicitação registrada; o órgão emite depois', acao: 'Aguardar o e-mail do órgão e usar "Anexar PDF recebido".' },
  DADOS_INSUFICIENTES: { tipo: 'config', texto: 'Faltam dados no cadastro da pessoa', acao: 'Completar o cadastro (Editar) e clicar em "Tentar novamente".' },
  CONFIG_PENDENTE: { tipo: 'config', texto: 'Configuração da Central pendente', acao: 'Preencher em Portais (ex.: Solicitante do TJMG).' },
  DADOS_RECUSADOS: { tipo: 'config', texto: 'O portal recusou os dados informados', acao: 'Conferir nome, CPF e nascimento no cadastro.' },
  CAPTCHA_IMAGEM: { tipo: 'exigencia', texto: 'CAPTCHA de imagem (exigência do portal)', acao: 'Digitar o texto da imagem em Intervenções.' },
  RECAPTCHA: { tipo: 'exigencia', texto: '"Não sou um robô" / verificação humana (exigência do portal)', acao: 'Resolver na tela ao vivo em Intervenções.' },
  CODIGO_EMAIL: { tipo: 'exigencia', texto: 'Código de verificação por e-mail (exigência do portal)', acao: 'Digitar em Intervenções o código recebido por e-mail.' },
  CONFIRMAR_ENVIO: { tipo: 'exigencia', texto: 'Interrompido logo após o envio — evitar duplicidade', acao: 'Confirmar em Intervenções se o órgão registrou o pedido.' },
  FORMULARIO_NAO_CARREGOU: { tipo: 'tecnica', texto: 'O formulário não apareceu na página', acao: 'Tentar novamente; se persistir, ative "Mostrar janelas do Chrome" em Portais.' },
  CAMPO_NAO_ENCONTRADO: { tipo: 'tecnica', texto: 'Campo do formulário não encontrado (layout mudou)', acao: 'Recalibrar o portal (suporte Ultra Controle Pro).' },
  OPCAO_NAO_ENCONTRADA: { tipo: 'tecnica', texto: 'Opção de lista não encontrada no portal', acao: 'Recalibrar o portal (suporte Ultra Controle Pro).' },
  BOTAO_NAO_ENCONTRADO: { tipo: 'tecnica', texto: 'Botão de envio não encontrado', acao: 'Recalibrar o portal (suporte Ultra Controle Pro).' },
  RESULTADO_NAO_RECONHECIDO: { tipo: 'tecnica', texto: 'O robô não reconheceu a resposta do portal', acao: 'Ver a tela em Intervenções; enviar print ao suporte para ajuste.' },
  PDF_INVALIDO: { tipo: 'tecnica', texto: 'Arquivo recebido não é um PDF válido', acao: 'Tentar novamente.' },
  DOCUMENTO_NAO_CONFERE: { tipo: 'tecnica', texto: 'O PDF não menciona o nome/CPF desta pessoa', acao: 'Abrir o PDF e conferir; se estiver certo, usar "Conferir resultado".' },
  TIMEOUT: { tipo: 'tecnica', texto: 'Tempo esgotado esperando o portal', acao: 'Automática: nova tentativa.' },
  NAVEGADOR: { tipo: 'tecnica', texto: 'Falha ao abrir o Chrome dos robôs', acao: 'Verificar se o Google Chrome está instalado.' },
  SEM_RESPOSTA_HUMANA: { tipo: 'operador', texto: 'Ninguém respondeu a verificação a tempo', acao: 'Clicar em "Tentar novamente" e acompanhar Intervenções.' },
  CANCELADA: { tipo: 'operador', texto: 'Intervenção cancelada pelo operador', acao: 'Clicar em "Tentar novamente".' },
  DESCONHECIDO: { tipo: 'tecnica', texto: 'Falha não classificada', acao: 'Ver histórico e enviar ao suporte.' },
};

/** Classifica uma exceção num código específico (nunca um "erro genérico" único). */
function classificar(e) {
  if (e && e.codigo && CODIGOS[e.codigo]) return e.codigo;
  const m = String((e && e.message) || e || '');
  if (/manuten/i.test(m)) return 'PORTAL_MANUTENCAO';
  if (/Dados insuficientes|Complete o cadastro/i.test(m)) return 'DADOS_INSUFICIENTES';
  if (/Configure|solicitante/i.test(m)) return 'CONFIG_PENDENTE';
  if (/recusou os dados/i.test(m)) return 'DADOS_RECUSADOS';
  if (/formul[aá]rio .*n[aã]o (apareceu|exibiu)/i.test(m)) return 'FORMULARIO_NAO_CARREGOU';
  if (/Campo .* n[aã]o localizado/i.test(m)) return 'CAMPO_NAO_ENCONTRADO';
  if (/Op[cç][aã]o n[aã]o encontrada|N[aã]o encontrei a op[cç][aã]o/i.test(m)) return 'OPCAO_NAO_ENCONTRADA';
  if (/Bot[aã]o de envio/i.test(m)) return 'BOTAO_NAO_ENCONTRADO';
  if (/n[aã]o [eé] um PDF/i.test(m)) return 'PDF_INVALIDO';
  if (/Sem PDF ou protocolo|n[aã]o reconhec/i.test(m)) return 'RESULTADO_NAO_RECONHECIDO';
  if (/Timeout|timed out|tempo esgotado/i.test(m)) return 'TIMEOUT';
  if (/ERR_|net::|N[aã]o foi poss[ií]vel acessar|HTTP 5\d\d|indispon/i.test(m)) return 'PORTAL_FORA_DO_AR';
  if (/Executable|browserType\.launch|chrome/i.test(m)) return 'NAVEGADOR';
  return 'DESCONHECIDO';
}

const MOTIVO_INTERVENCAO = { captcha_imagem: 'CAPTCHA_IMAGEM', navegador: 'RECAPTCHA', codigo_email: 'CODIGO_EMAIL', verificar_envio: 'CONFIRMAR_ENVIO' };

class Execucao {
  constructor(tarefaId, modo) {
    this.id = db.prepare('INSERT INTO execucoes (tarefa_id, modo) VALUES (?,?)').run(tarefaId, modo).lastInsertRowid;
    this.passos = [];
  }
  passo(etapa, ok, detalhe) {
    const p = this.passos.find((x) => x.etapa === etapa);
    const reg = { etapa, nome: ETAPAS[etapa] || etapa, ok: ok === null ? null : !!ok, detalhe: detalhe ? String(detalhe).slice(0, 300) : null, em: new Date().toISOString() };
    if (p) Object.assign(p, reg); else this.passos.push(reg);
    db.prepare('UPDATE execucoes SET passos=? WHERE id=?').run(JSON.stringify(this.passos), this.id);
  }
  intervencao(tipo, detalhe) { this.passo(`intervencao_${this.passos.filter((p) => p.etapa.startsWith('intervencao_')).length + 1}`, null, `${CODIGOS[MOTIVO_INTERVENCAO[tipo]] ? CODIGOS[MOTIVO_INTERVENCAO[tipo]].texto : tipo}${detalhe ? ' — ' + detalhe : ''}`); }
  finalizar(resultado, codigo, detalhe, urlFinal, captura) {
    db.prepare("UPDATE execucoes SET fim=datetime('now'), resultado=?, codigo=?, detalhe=?, url_final=?, captura=? WHERE id=?")
      .run(resultado, codigo || null, detalhe ? String(detalhe).slice(0, 500) : null, urlFinal ? String(urlFinal).split('?')[0].slice(0, 300) : null, captura || null, this.id);
  }
}

/** Próxima ação recomendada para uma tarefa. */
function proximaAcao(t) {
  if (['negativa', 'positiva', 'emitida'].includes(t.status)) return t.resultado_conferido ? 'Concluída.' : 'Abrir o PDF e clicar em "Conferir resultado".';
  if (t.status === 'aguardando_intervencao') {
    const iv = db.prepare("SELECT tipo, motivo FROM intervencoes WHERE tarefa_id=? AND status='aberta' ORDER BY id DESC LIMIT 1").get(t.id);
    const c = iv && (iv.motivo || MOTIVO_INTERVENCAO[iv.tipo]);
    return c && CODIGOS[c] ? CODIGOS[c].acao : 'Resolver em Intervenções.';
  }
  if (t.status === 'em_processamento') return 'Robô trabalhando agora.';
  if (t.status === 'aguardando_solicitacao') return 'Na fila — o robô começa em instantes.';
  if (t.status === 'aguardando_orgao') return CODIGOS.AGUARDANDO_ORGAO.acao;
  if (t.status === 'indisponivel') return CODIGOS.ATENDIMENTO_PRESENCIAL.acao;
  const c = t.codigo_falha && CODIGOS[t.codigo_falha];
  return c ? c.acao : 'Clicar em "Tentar novamente".';
}

function diagnosticoTarefa(t) {
  const ult = db.prepare('SELECT * FROM execucoes WHERE tarefa_id=? ORDER BY id DESC LIMIT 1').get(t.id);
  const iv = t.status === 'aguardando_intervencao' ? db.prepare("SELECT tipo, motivo FROM intervencoes WHERE tarefa_id=? AND status='aberta' ORDER BY id DESC LIMIT 1").get(t.id) : null;
  const codigo = iv ? (iv.motivo || MOTIVO_INTERVENCAO[iv.tipo]) : (['erro', 'nova_tentativa'].includes(t.status) ? t.codigo_falha : (t.status === 'aguardando_orgao' ? 'AGUARDANDO_ORGAO' : t.status === 'indisponivel' ? 'ATENDIMENTO_PRESENCIAL' : null));
  const passos = ult ? JSON.parse(ult.passos) : [];
  const etapaAtual = [...passos].reverse().find((p) => p.ok !== false) || null;
  return {
    tarefa_id: t.id, portal: t.portal, tipo: t.tipo, status: t.status,
    etapa_atual: etapaAtual ? etapaAtual.nome : (t.etapa || '—'),
    codigo, categoria: codigo && CODIGOS[codigo] ? CODIGOS[codigo].tipo : null,
    motivo: codigo && CODIGOS[codigo] ? CODIGOS[codigo].texto : null,
    detalhe: t.erro ? t.erro.replace(/\[captura:.*\]/, '').trim() : t.mensagem,
    ultima_tentativa: ult ? ult.inicio : t.atualizado_em, tentativas: t.tentativas,
    proxima_acao: proximaAcao(t),
    execucoes: db.prepare('SELECT id, modo, inicio, fim, resultado, codigo, detalhe, url_final, passos FROM execucoes WHERE tarefa_id=? ORDER BY id DESC LIMIT 10').all(t.id)
      .map((e) => ({ ...e, passos: JSON.parse(e.passos) })),
  };
}

module.exports = { ETAPAS, CODIGOS, classificar, Execucao, diagnosticoTarefa, proximaAcao, MOTIVO_INTERVENCAO };
