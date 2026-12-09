# Central Inteligente de Certidões — Escola Brasil

**Ultra Controle Pro** · módulo de solicitação, emissão, captura, validação, armazenamento e acompanhamento de certidões em 7 endereços de órgãos públicos (6 integrações — os dois endereços do TRF6 são o mesmo fluxo).

---

## 1. Instalação rápida

Requisitos: **Node.js 20+** e **Google Chrome** (ou o Chromium do Playwright).

```bash
npm install
npx playwright install chromium        # opcional se for usar o Chrome instalado (CHROME_PATH)
cp .env.example .env                   # no Windows: copy .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # cole em MASTER_KEY
npm run criar-admin
npm start                              # http://localhost:3000
```

> ⚠️ **Guarde a `MASTER_KEY` em local seguro.** Sem ela os dados pessoais e os PDFs criptografados não podem ser lidos.

### Onde rodar
| Opção | Quando usar |
|---|---|
| **PC da secretaria (Windows)** | Mais simples. Com `HEADLESS=false` a janela do Chrome aparece e o funcionário acompanha os robôs. |
| **Render (Docker)** | Acesso de qualquer lugar. Use `render.yaml` (plano com **disco persistente** em `/data`) e `COOKIE_SECURE=true`. |

---

## 2. Arquitetura

```
public/                 Dashboard (HTML/CSS/JS puro, responsivo, atualização em tempo real via SSE)
src/server.js           API REST + segurança (sessão, permissões, CSRF, cabeçalhos, auditoria)
src/db.js               Banco SQLite (WAL) — tabelas: usuarios, pessoas, tarefas, documentos, intervencoes, auditoria...
src/crypto.js           AES-256-GCM (dados e PDFs), índice cego HMAC p/ CPF, scrypt p/ senhas
src/repo.js             Acesso a dados (criptografa/descriptografa de forma transparente)
src/orquestrador.js     Fila, paralelismo, retomada, novas tentativas, intervenção humana, notificações
src/classificador.js    Leitura do PDF oficial, positiva/negativa conservadora, código, emissão, validade
src/portals/base.js     Motor genérico dos robôs (Playwright)
src/portals/*.js        Um módulo independente por portal (trf6, stm, tjmmg, tse, tjmg, pcmg)
scripts/calibrar.js     Mapeia os campos reais de um portal (rodar antes de produção)
tests/                  Testes unitários + ponta a ponta com navegador real
```

**Fluxo do botão BUSCAR TODAS AS CERTIDÕES**

1. O orquestrador cria **uma tarefa por portal/tipo de certidão** (ex.: TRF6 cível + TRF6 criminal).
   - Se já existir tarefa ativa → **reaproveita** (não duplica).
   - Se já existir certidão emitida e **ainda válida** → não pede outra.
   - Se faltar dado exigido por aquele portal → tarefa marcada com o que falta (as demais seguem).
2. Os robôs rodam em paralelo (`ROBOS_SIMULTANEOS`), cada um em contexto de navegador isolado.
3. Cada robô: acessa → identifica campos → preenche → envia → detecta emissão imediata/posterior → captura o PDF (download, nova aba ou resposta HTTP) → grava criptografado → registra protocolo/data → atualiza o painel.
4. O painel atualiza sozinho e notifica quando a busca da pessoa termina.

---

## 3. Portais integrados

| Portal | Certidões | Dados usados | Verificação humana | Emissão |
|---|---|---|---|---|
| TRF6 | Cível, Criminal | Só CPF (órgão "Regionalizada 1º e 2º Graus") | reCAPTCHA invisível — normalmente nenhuma | Imediata |
| STM — Justiça Militar da União | Criminal (CENEG) | Nome, CPF, nascimento, mãe | A confirmar (portal em manutenção em 09/12/2026) | Imediata |
| TJM-MG (CENEG) | Criminal | Nome, CPF, nascimento, mãe | "Não sou um robô" | Imediata |
| TSE | Quitação eleitoral, Crimes eleitorais | Nome, título **ou** CPF, nascimento, mãe (+ pai) | Possível na tela de emissão | Imediata |
| TJMG — RUPE | Cível, Criminal (1ª instância) | Nome **exato** + comarca; solicitante da escola no `.env` | Código por e-mail + "Não sou um robô" | Posterior, por e-mail |
| Polícia Civil MG | Atestado de antecedentes | CPF (nova CIN) ou RG antigo, nascimento, nome, mãe | CAPTCHA de imagem | Imediata ou presencial |

**Calibração feita em 09/12/2026** direto nos portais oficiais (sem enviar solicitações). Os seletores de TRF6, TJM-MG, TSE (tela de autenticação), TJMG e PCMG foram ajustados aos formulários reais. O STM estava em manutenção; o robô reconhece isso e tenta de novo sozinho.

**TJMG:** preencha no `.env` `TJMG_SOLICITANTE_NOME`, `TJMG_SOLICITANTE_CPF` e `TJMG_SOLICITANTE_EMAIL` (um funcionário/e-mail da escola). O código de verificação e a certidão chegam nesse e-mail.

### Recalibração
Os portais mudam de layout sem aviso e não foi possível acessá-los a partir do ambiente onde este sistema foi desenvolvido. O motor localiza campos por **rótulo, placeholder e atributos** (resistente a mudanças), mas cada portal deve ser **calibrado uma vez** no computador que vai rodar o sistema:

```bash
npm run calibrar -- trf6      # repita para stm, tjmmg, tse, tjmg, pcmg
```
O comando abre o Chrome no portal; navegue até o formulário e pressione ENTER. Ele grava `data/calibracao/<portal>.json` + captura de tela com todos os campos, rótulos, opções de select e indícios de CAPTCHA. Se algum rótulo não bater, ajuste o `campos`/`selecoes` do arquivo `src/portals/<portal>.js` (ex.: `campos: { mae: { seletor: '#nomeMae' } }`).

Em seguida, faça a primeira emissão real de cada portal com uma pessoa de teste que autorizou a consulta, acompanhando pela Central de Intervenções.

---

## 4. CAPTCHA, antifraude e intervenção humana

Os robôs **não burlam** CAPTCHA, autenticação ou controles antifraude — não usam serviços de quebra de CAPTCHA nem tentam contornar verificações. Quando um portal exige verificação:

- **CAPTCHA de imagem** → a tarefa vai para *Aguardando intervenção humana*; o funcionário vê a imagem no painel e digita os caracteres; o robô continua.
- **reCAPTCHA / hCaptcha / Turnstile / desafio** → o painel mostra a **tela ao vivo** do navegador do robô; o funcionário clica e digita como se estivesse no portal e clica em **Concluí**.
- **Resultado não reconhecido** → mesma tela ao vivo; qualquer PDF baixado nesse momento é capturado.
- Sem resposta em `INTERVENCAO_TIMEOUT_MIN` → *Necessita nova tentativa*.

Notificações do navegador e avisos no painel informam quando há intervenção pendente.

---

## 5. Status

`Aguardando solicitação` · `Em processamento` · `Solicitada` · `Aguardando análise do órgão` · `Aguardando intervenção humana` · `Emitida` · `Positiva` · `Negativa` · `Indisponível` · `Erro na solicitação` · `Necessita nova tentativa`

**Positiva/negativa:** o sistema lê o texto do PDF oficial. Só sugere *Negativa* com expressão inequívoca (ex.: "nada consta", "não constam processos") **e** sem nenhum indício de positiva; em qualquer dúvida fica *Emitida*. Toda classificação aparece como **"a conferir"** até um funcionário abrir o PDF e confirmar no botão *Conferir resultado*. Quando o órgão orienta atendimento presencial, o status é *Indisponível* — nunca *Positiva* sem documento.

---

## 6. Retomada sem duplicar

- O robô marca a etapa `enviado` imediatamente antes de clicar em enviar.
- Se o servidor cair: tarefas com PDF salvo ficam como emitidas; com protocolo, passam a só consultar; interrompidas **antes** do envio são reexecutadas; interrompidas **logo após** o envio em portais de emissão posterior (TJMG) abrem uma intervenção **"Confirmar envio"** — o funcionário informa se já foi registrada (e o protocolo) ou autoriza reenviar.
- *Tentar novamente as pendências* nunca reenvia tarefas já protocoladas.
- Falhas temporárias (portal fora do ar) têm novas tentativas automáticas com espera crescente (2, 4, 8 min…), até `MAX_TENTATIVAS`.

**PDF que chega por e-mail** (comum no TJMG): botão *Anexar PDF recebido* na certidão — o arquivo passa pela mesma leitura e classificação.

---

## 7. Segurança e LGPD

| Requisito | Implementação |
|---|---|
| Criptografia de dados pessoais | AES-256-GCM em todos os campos pessoais; CPF buscável por índice cego HMAC-SHA256 |
| Armazenamento privado dos documentos | PDFs criptografados em `data/documentos` (fora da pasta pública), servidos só por API autenticada |
| Permissões por usuário | `admin` (tudo), `operador` (cadastra, solicita, intervém, vê documentos), `auditor` (indicadores e auditoria, sem dados pessoais) |
| Auditoria | Login, falhas de login, ver cadastro, abrir/baixar PDF, ZIP, autenticidade, conferência, intervenções, exclusões |
| Base legal / consentimento | Obrigatório no cadastro (base legal do art. 7º + referência do termo + quem registrou e quando) |
| Retenção e exclusão | Data de retenção por cadastro (`RETENCAO_DIAS`); exclusão automática opcional (`RETENCAO_AUTOMATICA=true`); exclusão manual apaga dados, tarefas e PDFs |
| Proteção contra acesso indevido | Sessão HttpOnly/SameSite=Strict, anti-CSRF por cabeçalho, limite de tentativas de login, CSP e cabeçalhos de segurança, senhas com scrypt |
| CPF mascarado | `***.982.***-**` em listas, intervenções e documentos |

Recomendações: rode atrás de HTTPS, faça backup da pasta `data` **e** da `MASTER_KEY` (separadamente), e mantenha arquivado o termo de autorização assinado por cada pessoa.

---

## 8. Incluir um novo portal

Crie `src/portals/novo-orgao.js` — é registrado automaticamente, sem mexer no resto do sistema:

```js
const { BasePortal } = require('./base');
module.exports = new BasePortal({
  id: 'trt3',
  nome: 'TRT3 — Justiça do Trabalho MG',
  orgao: 'Tribunal Regional do Trabalho da 3ª Região',
  url: 'https://...',
  urlValidacao: 'https://...',
  emissao: 'imediata',                       // ou 'posterior'
  tipos: [{ id: 'trabalhista', nome: 'Trabalhista' }],
  camposObrigatorios: ['nome', 'cpf'],
  botaoEnviar: /emitir/i,
  // opcional: navegacao, selecoes, campos (rótulos/seletores), sinais, validadeDias
});
```
Para fluxos muito diferentes, estenda a classe e sobrescreva `executar(ctx)` e/ou `consultar(ctx)` (consulta periódica de solicitações com protocolo). Se o órgão oferecer **API oficial**, implemente `executar` chamando a API — o orquestrador, o painel e o armazenamento continuam iguais.

---

## 9. Testes

```bash
npm test
```
17 testes: unitários (CPF, criptografia, senhas, classificador, leitura de PDF) e **ponta a ponta com Chrome real** contra 4 portais simulados (CAPTCHA de imagem, verificação por clique na tela ao vivo, emissão posterior com protocolo, atendimento presencial). Cobrem login, CSRF, criptografia no banco e em disco, "Buscar todas" sem duplicar, captura e classificação do PDF, anexo manual, conferência, ZIP, auditoria e retomada após queda.

Os testes contra os portais reais dependem da calibração (seção 3) e devem ser feitos com uma pessoa que autorizou a consulta.

---

## 10. Variáveis de ambiente
Veja `.env.example`. Principais: `MASTER_KEY`, `DATA_DIR`, `HEADLESS`, `CHROME_PATH`, `ROBOS_SIMULTANEOS`, `INTERVENCAO_TIMEOUT_MIN`, `MAX_TENTATIVAS`, `RETENCAO_DIAS`, `RETENCAO_AUTOMATICA`, `COOKIE_SECURE`.
