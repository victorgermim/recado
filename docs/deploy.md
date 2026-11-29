# Deploy

O Recado são duas imagens Docker e um Postgres 17:

| Serviço | Imagem | Porta | Observação |
|---|---|---|---|
| `postgres` | `postgres:17-alpine` | interna | A fila de envio mora aqui. Backup diário. |
| `api` | `apps/api/Dockerfile` (`APP_ROLE=api`) | 3333 | Aplica as migrations ao subir. Healthcheck `/api/health`. |
| `worker` | mesma imagem (`APP_ROLE=worker`) | nenhuma | Só o motor de envio. Responde `/api/health` (503 se o laço parar). |
| `web` | `apps/web/Dockerfile` | 3000 | Next.js `standalone`. Healthcheck `/login`. |

Para economizar memória, dá para rodar só a `api` com `APP_ROLE=all` (API + worker juntos), ao
custo de cada deploy da API interromper o envio por alguns segundos. Dois workers por engano não
duplicam envio: a reserva da mensagem é atômica no banco (`FOR UPDATE SKIP LOCKED`).

## Variáveis da API e do worker

| Variável | Valor |
|---|---|
| `APP_ROLE` | `api` ou `worker` |
| `DATABASE_URL` | URL interna do Postgres |
| `JWT_SECRET` | `openssl rand -hex 32` |
| `CREDENTIALS_SECRET` | opcional, `openssl rand -hex 32`; **o mesmo** na API e no worker |
| `CORS_ORIGIN` | domínio do painel (só a API) |
| `ADMIN_EMAIL` / `ADMIN_INITIAL_PASSWORD` | primeiro admin e senha provisória (≥ 12). Ver [usuarios-e-acessos.md](usuarios-e-acessos.md) |
| `CHATWOOT_URL` / `CHATWOOT_ACCOUNT_ID` / `CHATWOOT_INBOX_ID` / `CHATWOOT_API_TOKEN` | opcionais: a caixa também é configurada pelo painel |
| `CHATWOOT_WEBHOOK_SECRET` | `openssl rand -hex 24` (obrigatório em produção) |
| `PUBLIC_API_URL` | `https://api.<dominio>/api` (URL do webhook montada no servidor) |
| `SEND_WINDOW` / `SEND_TIMEZONE` | `08:00-20:00` / `America/Sao_Paulo` |
| `TRUST_PROXY` | `1` com um proxy reverso na frente (padrão em produção) |
| `ALERT_WEBHOOK_URL` ou `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` | alertas do worker |
| `BRAND_NAME` | nome da marca nos alertas e no webhook |

Com segredo faltando ou fraco, a API recusa subir **antes** de tocar no banco e o log diz o que falta.
**Não use `DEMO_MODE=true` em produção**: ele cria um usuário com senha conhecida.

## Painel

Build arguments (gravados no bundle):

- `NEXT_PUBLIC_API_URL=https://api.<dominio>/api`
- White label: `NEXT_PUBLIC_BRAND_NAME`, `NEXT_PUBLIC_BRAND_COLOR` (`#rrggbb`) e
  `NEXT_PUBLIC_BRAND_LOGO_URL` (caminho em `/public` ou URL `https`).

```bash
docker build -f apps/web/Dockerfile \
  --build-arg NEXT_PUBLIC_API_URL=https://api.exemplo.com/api \
  --build-arg NEXT_PUBLIC_BRAND_NAME="Pousada Exemplo" \
  --build-arg NEXT_PUBLIC_BRAND_COLOR="#0f766e" .
```

## Canal do Chatwoot

1. No Chatwoot, crie a caixa. Recomendado: **WhatsApp Cloud API** (WhatsApp Business Platform
   oficial). Para testar sem enviar nada a ninguém, uma caixa do tipo **API** serve.
2. No painel, **Canais → Conectar uma caixa do Chatwoot**: endereço, conta, caixa e a chave de
   acesso de um administrador. A chave fica criptografada no banco (AES-256-GCM).
3. **Ativar recebimento automático**: cadastra o webhook (`message_created` e `message_updated`)
   com o segredo na URL. Eventos de outras caixas da conta são ignorados.
4. Os atendentes que vão responder precisam estar na caixa do Chatwoot.

Na Cloud API, mensagem iniciada pela empresa fora da janela de 24 h precisa de **modelo aprovado
pela Meta**. Cadastre na Meta modelos com o mesmo texto dos modelos do Recado (ver o roadmap no
README sobre o envio de `template_params`).

## Conferência pós-deploy

- `GET https://api.<dominio>/api/health` → `status: ok` e `worker.ativo: true`.
- No painel, valide a caixa e faça um envio de teste para 1 número dentro da janela.
