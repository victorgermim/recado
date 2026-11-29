# Recado

**Mensageria transacional para quem atende por agendamento ou período.** Clínicas, academias,
escolas, salões, prestadores de serviço, hotelaria: confirmação do agendamento, lembrete antes do
atendimento, acompanhamento durante o período e um volte sempre ou uma pesquisa depois, agendados
a partir da lista de clientes, com opt-out respeitado e as respostas caindo direto no atendimento
da equipe.

Open source (AGPL-3.0) e **white label**: nome, cor e logo saem de variáveis de ambiente.

![Painel do Recado](docs/img/demo.gif)

| | |
|---|---|
| ![Envios](docs/img/01-dashboard.png) | ![Novo envio: jornada do atendimento](docs/img/03-novo-envio-jornada.png) |
| ![Clientes](docs/img/04-clientes.png) | ![Uso responsável e capacidade](docs/img/05-uso-responsavel.png) |

## O que faz

- **Importa listas** (Excel, CSV ou TXT com tabulação): mapeia as colunas sozinho (`inicio`, `fim`,
  `data_inicio`... e também os cabeçalhos antigos `checkin`/`checkout`), junta a família no mesmo
  telefone e aponta duplicatas antes de agendar.
- **Jornada do atendimento**: cada cliente recebe uma confirmação X dias antes da data de início e um
  volte sempre Y dias depois da data de fim, no horário da regra e no fuso do negócio (não no do
  navegador). Serve para consulta, matrícula, curso, plano, contrato ou hospedagem.
- **Fila confiável**: ritmo e limite diário por canal, janela de envio, retentativas e um estado
  "Verificar" para o que pode ter saído ou não. Nunca envia em dobro.
- **Opt-out**: quem responde "SAIR" sai de todas as filas na hora.
- **Clientes**: ficha com atendimentos, mensagens, etiquetas e campos livres.
- **Canais**: adaptador `MessageChannel` com duas implementações, **mock** (demo, não envia nada) e
  **Chatwoot** (caixa de API, de preferência ligada à WhatsApp Business Platform oficial).

## Demo rápida

Precisa só de Docker.

```bash
git clone https://github.com/victorgermim/recado.git && cd recado
docker compose up --build
```

Abra <http://localhost:3000> e entre com **`demo@exemplo.com` / `recado-demo`**.

A demo sobe o Postgres, a API (com o worker) e o painel, cria dados fictícios ("Clínica Exemplo",
"Academia Modelo", telefones `+55 11 90000-xxxx`) e usa o **canal mock**: as mensagens passam pela
fila de verdade, mas nada sai da máquina. Entrega, leitura e respostas são simuladas, inclusive
alguém respondendo "SAIR".

Quer ver a sua marca? `BRAND_NAME="Clínica Exemplo" BRAND_COLOR="#0f766e" docker compose up --build`.

## Arquitetura

```mermaid
flowchart LR
  subgraph Painel["Painel · Next.js 16 / React 19"]
    UI[Envios · Clientes · Automação · Canais]
  end
  subgraph API["API · Fastify 5 (APP_ROLE=api)"]
    R[Rotas REST<br/>JWT + revogação]
    WH[Webhook do Chatwoot]
  end
  subgraph Worker["Worker (APP_ROLE=worker)"]
    W[Laço de envio<br/>1 mensagem por canal por ciclo]
    S[Sincronização de status<br/>e monitor de canais]
  end
  DB[(Postgres 17<br/>campaign_messages = fila)]
  subgraph Canais["MessageChannel"]
    M[MockChannel<br/>demo, nada sai]
    C[ChatwootChannel<br/>caixa de API]
  end
  WA[WhatsApp Business Platform<br/>Cloud API]

  UI -->|HTTPS + cookie httpOnly| R
  R --> DB
  W -->|FOR UPDATE SKIP LOCKED| DB
  W --> M
  W --> C
  S --> C
  C --> CW[Chatwoot] --> WA
  CW -->|message_created / updated| WH --> DB
```

Monorepo com npm workspaces: `apps/api` (Node 24, Fastify 5, Prisma 6), `apps/web` (Next.js 16) e
`packages/shared` (regras de planilha, agendamento, janela e cadência, usadas nos dois lados).

## Decisões de arquitetura

**Postgres como fila, sem Redis.** A tabela `campaign_messages` é a fila. A mensagem, o agendamento,
o resultado e o histórico ficam na mesma linha, numa transação só. Para o volume de um negócio que
atende por agendamento (milhares por dia, não milhões por minuto), um broker separado seria mais uma peça para
operar, fazer backup e manter consistente com o banco, sem ganho real.

**`FOR UPDATE SKIP LOCKED`.** O worker reserva a próxima mensagem pronta e o próximo horário livre
do canal na mesma transação. Dois workers nunca pegam a mesma mensagem e nenhum espera o lock do
outro. Um índice parcial (`WHERE status = 'na_fila'`) mantém a reserva em 14 a 17 ms com 30 mil
mensagens na fila e 150 mil no histórico.

**Cadência por canal, não por envio.** `whatsapp_connections.proximo_envio_em` guarda quando o canal
pode enviar de novo. Dois envios no mesmo canal dividem o ritmo em vez de somar, o que respeita o
limite do provedor e espalha as respostas para a equipe conseguir atender. O intervalo é fixo e
previsível. O cliente fica com o canal que falou com ele primeiro.

**"Melhor atrasada do que em dobro."** Se a conexão cai depois de pedir o envio, não dá para saber
se a mensagem saiu. Ela vira `incerto` ("Verificar") e **nunca é reenviada sozinha**: mensagem
duplicada para um cliente é pior do que atrasada. `enviando` esquecido por mais de 5 minutos (o
processo caiu no meio) também vira `incerto`. Erro transitório volta para a fila com espera
crescente; token recusado devolve sem gastar tentativa e pausa o canal.

**Janela de envio.** `SEND_WINDOW` (padrão 08:00 às 20:00, no fuso `SEND_TIMEZONE`). Fora dela nada
sai, nem o envio adiantado nem o acúmulo depois de uma queda: ninguém recebe lembrete às 3 da manhã.

**`APP_ROLE` api/worker.** A mesma imagem roda como `api` (HTTP), `worker` (envio) ou `all` (dev e
demo). Em produção, separar isola CPU e conexões: importar uma lista de 5 mil não atrasa o envio, e
deploy da API não para a fila. O `/api/health` lê a batida do worker no banco, então funciona com
os dois em containers diferentes.

**Adaptador de canal.** O worker só conhece `MessageChannel` (`send`, `describe`,
`conversationMessages`) e `ChannelError` (`rede`, `ambiguo`). Fila, cadência, retentativas e o estado
incerto não mudam quando entra um canal novo.

## Segurança

- **Login**: 10 erros por IP e 20 por conta a cada 15 min (429 com `Retry-After`). O IP vem só do
  proxy confiável (`TRUST_PROXY`): `X-Forwarded-For` forjado não conta. E-mail inexistente também
  passa pelo bcrypt (o tempo não revela quem tem conta).
- **Sessão**: JWT HS256 (algoritmo fixo) com `jti`, em cookie httpOnly, conferido no banco a cada
  requisição. **Sair** revoga o token no servidor; trocar a senha derruba as outras sessões.
- **Usuários só nascem pelo banco**: não há rota nem tela de cadastro. O primeiro acesso usa uma
  senha provisória e obriga a definir a própria ([docs/usuarios-e-acessos.md](docs/usuarios-e-acessos.md)).
- **Headers**: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, CSP e HSTS em produção. O painel
  só conversa consigo e com a API.
- **Segredos**: o token do Chatwoot fica criptografado no banco (AES-256-GCM). Em produção a API
  recusa subir com segredo padrão ou fraco.
- **SSRF**: servidor Chatwoot digitado no painel precisa resolver para IP público; em produção, só
  as origens configuradas.
- **Logs e dados**: `?secret=`/`token` saem mascarados do log; erro 500 não devolve detalhe interno;
  CSV exportado neutraliza fórmulas; documento do cliente aparece mascarado para operador.
- Regressões de segurança: `apps/api/src/__tests__/seguranca.test.ts` e `auth.security.test.ts`.

## Testes e CI

```bash
docker compose up -d postgres   # Postgres 17 com os bancos recado e recado_test
cp .env.example .env
npm install
npm run db:deploy && npm run db:seed
npm run test:db:setup
npm run test:coverage           # Vitest: unidade + integração HTTP, cobertura mínima de 100%
npm run test:e2e                # Playwright: sobe API e painel e testa os fluxos no navegador
npm run dev                     # API + worker (3333) e painel (3000)
```

A CI (`.github/workflows/ci.yml`) roda em cada push e PR: `npm audit --audit-level=high`, tipos da
API e do painel, Vitest com **100% de linhas, branches, funções e statements**, e o E2E completo no
Chromium, num Postgres 17 da própria CI.

## Capacidade

Teste de carga com **150 mil mensagens** no histórico, 30 mil na fila, 25 mil clientes e 15
requisições simultâneas, enquanto uma lista de 5 mil clientes era importada:

| Operação sob carga | Mediana | p95 |
|---|---|---|
| Ficha completa do cliente | 52,9 ms | 75,1 ms |
| Detalhe de um envio de 5 mil mensagens | 189,6 ms | 351,5 ms |
| Busca textual em 25 mil clientes (GIN `pg_trgm`) | 299,6 ms | 415,6 ms |
| Prévia de importação de 5 mil clientes | 1,42 s (era 3,61 s) | — |
| Reserva atômica do worker, 30 mil na fila | 14 a 17 ms | — |

Gargalos encontrados, correções e números completos em
[docs/uso-responsavel-e-capacidade.md](docs/uso-responsavel-e-capacidade.md).

## Uso responsável

O Recado é para **mensagens transacionais a quem é seu cliente**, não para disparo em massa.

- Só para quem tem agendamento, matrícula ou reserva e deu o telefone para receber avisos do próprio serviço.
- Consentimento registrado e **opt-out sempre respeitado**: "SAIR", "PARAR" ou "não quero receber"
  tiram o telefone de todas as filas na hora, e os modelos de exemplo lembram como sair.
- Em produção, use uma caixa do Chatwoot ligada à **WhatsApp Business Platform oficial (Cloud API)**
  e siga a [política do WhatsApp Business](https://business.whatsapp.com/policy).
- Ritmo e limite diário por canal são tetos de vazão, volume e custo, não algo a contornar: limite
  cheio segura a mensagem para o dia seguinte.

## Roadmap

- **Canal direto para a WhatsApp Cloud API** (sem Chatwoot), com webhook de status da Meta.
- Envio de **modelos aprovados** (`template_params`) pelo canal do Chatwoot, para mensagens fora da
  janela de 24 h da Cloud API.
- Outros canais no mesmo adaptador: SMS e e-mail transacional.
- Registro de consentimento por cliente (origem e data) no cadastro.
- Integração com sistemas de agenda e gestão (clínica, academia, escola, hotel) para importar
  atendimentos sem planilha.

## Configuração

Todas as variáveis estão comentadas em [.env.example](.env.example). Deploy com Docker em
[docs/deploy.md](docs/deploy.md). White label: `NEXT_PUBLIC_BRAND_NAME`, `NEXT_PUBLIC_BRAND_COLOR`
e `NEXT_PUBLIC_BRAND_LOGO_URL` no build do painel, e `BRAND_NAME` na API.

## Licença

[AGPL-3.0](LICENSE). Pode usar, estudar, modificar e oferecer como serviço, desde que publique o
código das suas modificações para quem usa.

## Autor

**Victor Germim** · [victorgermim.com](https://victorgermim.com) ·
[LinkedIn](https://www.linkedin.com/in/victor-germim)
