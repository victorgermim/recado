# Usuários e acessos

Como criar usuário, recuperar senha e tirar acesso no Recado. **Tudo é feito direto no
banco de dados**, nunca pela tela.

## Regras

- **Não existe** tela de cadastro, "esqueci minha senha" nem "redefinir senha de outra pessoa".
  A API também não tem rota para isso: `POST /api/users` e `POST /api/users/:id/password`
  foram removidas de propósito, para não haver porta de entrada por HTTP. Não recrie essas
  rotas nem essas telas.
- **Por enquanto, todos os usuários são administradores** (`role = 'admin'`). O código ainda
  conhece o papel `operator`, mas ele não é usado.
- **Senha provisória = `ADMIN_INITIAL_PASSWORD`** (variável de ambiente da **API**).
  Quem é criado pelo banco, ou teve a senha zerada, fica com `password_hash` vazio e entra com
  ela.
- **No primeiro acesso, a pessoa é obrigada a definir a própria senha** (mínimo 8 caracteres,
  diferente da provisória). Até isso acontecer, o painel mostra só a tela "Defina sua senha", e
  a API recusa tudo (`403`, `code: 'TROCAR_SENHA'`) menos `/api/auth/me`, `/api/auth/password`
  e `/api/auth/logout`.
- Sem `ADMIN_INITIAL_PASSWORD`, ou com menos de 12 caracteres em produção, **ninguém entra pela
  senha provisória**.
- No painel, **Canais → Equipe e acessos** só lista quem tem acesso e permite
  remover. Quem ainda não definiu a senha aparece como "Aguardando primeiro acesso".

## Como abrir o banco

Use o `psql` do container do Postgres (ou qualquer cliente SQL com acesso à rede interna):

```sh
docker compose exec postgres psql -U recado -d recado
```

Rode o SQL da seção que você precisa. Para sair do `psql`, use `\q`.

## Criar um usuário

```sql
INSERT INTO users (id, name, email, password_hash, role)
VALUES (gen_random_uuid()::text, 'Nome da Pessoa', lower('email@dominio.com'), '', 'admin');
```

- O e-mail precisa ficar em **minúsculas**, porque o login compara assim (o `lower()` já cuida
  disso).
- Passe a senha provisória (o valor de `ADMIN_INITIAL_PASSWORD`) **por um canal seguro**, e peça
  para a pessoa entrar logo. Enquanto ela não definir a própria senha, quem souber a provisória e
  o e-mail consegue entrar.
- Depois do primeiro acesso, a conta passa a valer só com a senha que a pessoa escolheu.

## Senha esquecida

```sql
UPDATE users
SET password_hash = '', senha_alterada_em = now()
WHERE email = lower('email@dominio.com');
```

As sessões abertas dessa pessoa caem na hora (por causa do `senha_alterada_em`). Ela entra de
novo com a senha provisória e define uma nova.

## Tirar o acesso

Pelo painel (**Equipe e acessos → Remover acesso**) ou pelo banco:

```sql
DELETE FROM users WHERE email = lower('email@dominio.com');
```

Vale na hora: toda requisição confere o usuário no banco. Nenhuma tabela depende de `users`, e a
trilha de auditoria guarda só o e-mail, então apagar não quebra nada.

## Conferir quem tem acesso

```sql
SELECT email, name, role, password_hash = '' AS aguardando_primeiro_acesso, created_at
FROM users
ORDER BY created_at;
```

## Banco vazio (primeiro deploy)

No boot, se não houver nenhum admin, a API cria `ADMIN_EMAIL` já com a senha provisória:
basta entrar com `ADMIN_EMAIL` + `ADMIN_INITIAL_PASSWORD` e definir a senha. Por isso
`ADMIN_INITIAL_PASSWORD` precisa continuar configurada no app da API, e não só no primeiro boot.

## Desenvolvimento e testes

- **Dev e demo (`DEMO_MODE`):** o usuário de demonstração é `demo@exemplo.com` / `recado-demo`,
  criado pelo seed (`npm run db:seed`) ou no boot do banco vazio, ignorando `ADMIN_INITIAL_PASSWORD`.
  Nunca ligue `DEMO_MODE` em produção.
- **Testes de API:** usam `criarUsuarioNoBanco` (`apps/api/src/__tests__/helpers/usuarios.ts`).
- **Testes E2E:** usam o mesmo helper em `e2e/helpers/db.ts`. O Playwright sobe a API com
  `ADMIN_INITIAL_PASSWORD=provisoria-e2e-123`.
