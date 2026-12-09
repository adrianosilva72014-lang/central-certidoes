'use strict';
// Estados oficiais de cada certidão (seção 6 da especificação)
const STATUS = {
  aguardando_solicitacao: 'Aguardando solicitação',
  em_processamento: 'Em processamento',
  solicitada: 'Solicitada',
  aguardando_orgao: 'Aguardando análise do órgão',
  aguardando_intervencao: 'Aguardando intervenção humana',
  emitida: 'Emitida',
  positiva: 'Positiva',
  negativa: 'Negativa',
  indisponivel: 'Indisponível',
  erro: 'Erro na solicitação',
  nova_tentativa: 'Necessita nova tentativa',
};
const FINAIS = ['emitida', 'positiva', 'negativa', 'indisponivel'];
const PENDENTES = ['aguardando_solicitacao', 'em_processamento', 'solicitada', 'aguardando_orgao', 'aguardando_intervencao'];
const RETENTAVEIS = ['erro', 'nova_tentativa', 'aguardando_intervencao', 'aguardando_solicitacao', 'solicitada', 'aguardando_orgao'];
module.exports = { STATUS, FINAIS, PENDENTES, RETENTAVEIS };
