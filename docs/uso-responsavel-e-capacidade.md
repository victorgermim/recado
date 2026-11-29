# Uso responsável e capacidade

O Recado envia **mensagens transacionais** para quem é cliente: confirmação do agendamento,
lembrete antes do atendimento, acompanhamento durante o período e um volte sempre (ou uma
pesquisa) depois. Este documento diz
como usar o sistema com responsabilidade e mostra quanto ele aguenta. No painel, a versão curta
fica em **Uso responsável**.

## 1. O compromisso

- **Só para quem é seu cliente.** Clientes com agendamento, matrícula ou reserva, que deram o
  telefone para receber avisos sobre o próprio serviço. Nada de listas compradas ou contatos frios.
- **Só mensagem transacional.** O sistema foi feito para a jornada do atendimento (antes, durante e
  depois). Promoção em massa não é o propósito dele.
- **Consentimento e opt-out.** Registre o consentimento no seu cadastro de clientes. Quem responde
  "SAIR", "PARAR" ou "não quero receber" sai de todas as filas na hora (`contacts.opt_out`), e o
  envio para esse telefone falha com o código 470, que "Reenviar pendentes" nunca devolve.
  Os modelos de exemplo já terminam com "Para não receber mais mensagens, responda SAIR."
- **Canal oficial.** Em produção, use uma caixa do Chatwoot ligada à **WhatsApp Business Platform
  oficial (Cloud API)** e siga a [política do WhatsApp Business](https://business.whatsapp.com/policy):
  modelos aprovados pela Meta para mensagens iniciadas pela empresa, consentimento e opt-out.

## 2. O que o motor de envio garante

| Garantia | Como funciona |
|---|---|
| **Ritmo por canal** | Intervalo fixo entre duas mensagens do mesmo canal: Rápido 3 s, Normal 10 s (padrão), Lento 30 s. É um limite de vazão previsível: respeita o limite do provedor e espalha as respostas no tempo, para a equipe conseguir atender. Dois envios no mesmo canal dividem o ritmo em vez de somar. |
| **Limite diário** | Cada canal pode ter um teto de mensagens por dia (fuso de `SEND_TIMEZONE`), para controlar volume e custo. Chegou no teto, o resto espera o dia seguinte: outro canal não assume para "furar" o limite. |
| **Janela de envio** | `SEND_WINDOW` (padrão 08:00 às 20:00). Fora dela nada sai: nem envio adiantado, nem individual, nem o acúmulo depois de uma queda. |
| **Melhor atrasada do que em dobro** | Queda de conexão no passo final vira `incerto` ("Verificar" no painel) e **nunca é reenviada sozinha**. `enviando` esquecido por mais de 5 min também vira `incerto`. |
| **Duplicatas** | Mesmo atendimento (telefone + início + fim) + mesmo modelo já na fila ou enviado não é agendado de novo (o operador pode marcar "enviar mesmo assim"). |
| **Circuit breaker** | 3 falhas seguidas pausam o canal por 5 min; chave recusada (401/403) pausa por 10 min. Alerta por webhook ou Telegram, sem repetir o mesmo alerta por 30 min. |
| **Canal indisponível** | O worker confere cada canal a cada minuto. Caixa que pede nova autorização ou sumiu do Chatwoot sai do ar até voltar. |

## 3. Teste de carga: 150 mil mensagens

Objetivo: garantir que o painel continua rápido com meses de histórico e com uma lista grande
sendo importada no meio do expediente.

**Ambiente.** PostgreSQL 17 com `shared_buffers = 128MB` e `max_connections = 40` (os mesmos
limites do `docker-compose.yml`).

**Massa de dados.**

- 25.000 clientes (`contacts`) e 25.000 reservas (`reservas`);
- 150.000 mensagens em `campaign_messages`: 120.000 históricas (enviadas, lidas, respondidas) e
  30.000 na fila (`na_fila`), sendo 5.000 prontas para sair e 25.000 agendadas para 15 dias.

**Carga concorrente.** 15 requisições paralelas contínuas nas rotas de listagem, busca e detalhe,
mais a importação simultânea de uma lista de 5.000 clientes (10.000 mensagens na jornada) enquanto
10 operadores navegavam sem parar em `/envios` e `/clientes`.

### Gargalos encontrados e o que mudou

1. **Cache de `Intl.DateTimeFormat`** (`packages/shared`): calcular 10.000 agendamentos na prévia
   criava 20.000 formatadores e travava o event loop por ~3,1 s. Com cache por fuso, a prévia caiu
   pela metade e o pico sentido pelos outros operadores caiu 3,1x.
2. **Índices GIN `pg_trgm`** em `nome`, `email` e `telefone` de `contacts`, e B-tree em
   `atualizado_em`: busca parcial (`ILIKE '%...%'`) sem varredura sequencial.
3. **Índice parcial da fila** (`campaign_messages_fila_pronta_idx`, `WHERE status = 'na_fila'`),
   ordenado por `(prioridade DESC, agendada_para ASC NULLS FIRST, id)`: o worker ignora o histórico.
4. **Agregação única** na home de envios (`GET /api/campaigns`).
5. **Importação em lotes de 1.000** dentro da transação.

### Resultados (depois das otimizações, sob concorrência)

| Operação (150 mil mensagens / 25 mil clientes) | Concorrência | Mediana | p95 |
|---|---|---|---|
| `GET /api/contacts/:tel` (ficha completa do cliente) | 15 simultâneos | 52,9 ms | 75,1 ms |
| `GET /api/campaigns/:id` (envio de 5 mil mensagens) | 15 simultâneos | 189,6 ms | 351,5 ms |
| `GET /api/contacts` (paginação sobre 25 mil) | 15 simultâneos | 192,4 ms | 364,8 ms |
| `GET /api/contacts?q=...` (busca textual) | 15 simultâneos | 299,6 ms | 415,6 ms |
| Prévia de importação de 5 mil clientes (10 mil mensagens) | +10 usuários | 1,42 s (antes 3,61 s) | — |
| Gravação de 5 mil clientes + 5 mil reservas + 10 mil mensagens | +10 usuários | 10,76 s | — |
| Navegação dos outros 10 operadores durante a importação | 10 simultâneos | 197,9 ms | 398,6 ms |
| Reserva atômica do worker (`claimNextMessage`, 30 mil na fila) | `EXPLAIN ANALYZE` | 13,9 a 17,2 ms | — |

A reserva usa `FOR UPDATE OF m SKIP LOCKED`: dois workers nunca pegam a mesma mensagem, e
nenhum espera o lock do outro.

### Quanto isso representa

No ritmo Normal (10 s), um canal envia até 360 mensagens por hora e cerca de 4.300 numa janela
de 12 horas. Na jornada do atendimento (confirmação antes do início, volte sempre depois
do fim), os envios já se espalham pelos dias da semana. O banco não é o limite: o limite é o
ritmo escolhido e o que o provedor permite.

**Recomendação para produção:** rodar `api` (`APP_ROLE=api`) e `worker` (`APP_ROLE=worker`)
separados, para isolar CPU e conexões entre a navegação da equipe e o motor de envio
([deploy.md](deploy.md)).
