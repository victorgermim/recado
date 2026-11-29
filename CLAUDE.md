# Recado: notas para quem mexer no projeto

## Usuários e acessos

- **Usuário só nasce pelo banco.** Não existe tela nem rota de API para criar usuário ou
  redefinir senha, e isso é intencional (segurança). Quando pedirem um usuário novo ou uma
  senha esquecida, siga [docs/usuarios-e-acessos.md](docs/usuarios-e-acessos.md) e entregue o
  SQL de lá. **Não recrie** `POST /api/users`, `POST /api/users/:id/password` ou formulários de
  cadastro.
- O primeiro acesso usa a senha provisória `ADMIN_INITIAL_PASSWORD` e obriga a pessoa a definir a
  própria senha. O usuário de demonstração (`demo@exemplo.com`) só existe com `DEMO_MODE`.

## Canais e uso responsável

- O envio passa pelo adaptador `MessageChannel` (`apps/api/src/channels`). Canal novo implementa a
  interface; fila, cadência, retentativas e o estado `incerto` não mudam.
- O produto é para mensagens transacionais com opt-out. Não adicione recursos para simular
  comportamento humano, contornar limites do provedor ou usar WhatsApp não oficial.
- Dados de exemplo são sempre fictícios ("Clínica Exemplo", "Academia Modelo", `+55 11 90000-xxxx`, `@exemplo.com`).

## Antes de commitar

- O CI exige **100% de cobertura** (`npx vitest run --coverage`) e roda os E2E (`npx playwright test`).
- O `npm audit --audit-level=high` também roda no CI. `effect` e `deepmerge-ts` estão fixados por
  `overrides` (`package.json`) e no `package-lock.json`. Confira `npm ls effect` antes de commitar
  um lockfile novo: o npm 11 já apagou esses pacotes do lock uma vez e quebrou o CLI do Prisma.
