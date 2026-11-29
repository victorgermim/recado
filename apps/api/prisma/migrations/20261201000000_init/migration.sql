-- Busca textual (ILIKE "%...%") em nome, e-mail e telefone: índices GIN com pg_trgm.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'operator',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "senha_alterada_em" TIMESTAMPTZ(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_connections" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL DEFAULT 'chatwoot',
    "url" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "inbox_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "cadencia_padrao" TEXT NOT NULL DEFAULT 'segura',
    "nome_caixa" TEXT,
    "numero" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "conectado_em" TIMESTAMPTZ(3),
    "proximo_envio_em" TIMESTAMPTZ(3),
    "falhas_seguidas" INTEGER NOT NULL DEFAULT 0,
    "pausa_motivo" TEXT,
    "verificado_em" TIMESTAMPTZ(3),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "limite_diario" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "whatsapp_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "templates" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "canal" TEXT NOT NULL DEFAULT 'chatwoot',
    "categoria" TEXT NOT NULL DEFAULT 'OPERACIONAL',
    "status" TEXT NOT NULL DEFAULT 'PRONTO',
    "idioma" TEXT NOT NULL DEFAULT 'pt_BR',
    "corpo" TEXT NOT NULL,
    "variaveis" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" TEXT NOT NULL,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "titulo" TEXT NOT NULL,
    "descricao" TEXT NOT NULL,
    "referencia" TEXT NOT NULL,
    "direcao" TEXT NOT NULL,
    "dias" INTEGER NOT NULL DEFAULT 1,
    "horario" TEXT NOT NULL DEFAULT '09:00',
    "template_nome" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "canal" TEXT NOT NULL DEFAULT 'chatwoot',
    "template_nome" TEXT NOT NULL,
    "corpo_customizado" TEXT,
    "tipo_automacao" TEXT,
    "cadencia" TEXT NOT NULL DEFAULT 'segura',
    "origem" TEXT,
    "preco_unitario" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "criada_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agendada_para" TIMESTAMPTZ(3),
    "pausada" BOOLEAN NOT NULL DEFAULT false,
    "sender_id" TEXT,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_messages" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "variaveis" JSONB NOT NULL,
    "inicio" TEXT,
    "fim" TEXT,
    "agendada_para" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'na_fila',
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "proxima_tentativa_em" TIMESTAMPTZ(3),
    "enviando_desde" TIMESTAMPTZ(3),
    "enviada_em" TIMESTAMPTZ(3),
    "erro_codigo" INTEGER,
    "erro_motivo" TEXT,
    "resposta" TEXT,
    "wamid" TEXT,
    "conversa_chatwoot" INTEGER,
    "sender_id" TEXT,
    "reserva_id" TEXT,
    "tipo" TEXT,
    "template_nome" TEXT,
    "corpo_customizado" TEXT,
    "prioridade" INTEGER NOT NULL DEFAULT 0,
    "chave_duplicata" TEXT,
    "atualizado" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contacts" (
    "telefone" TEXT NOT NULL,
    "nome" TEXT,
    "sender_id" TEXT,
    "chatwoot_contact_id" INTEGER,
    "opt_out" BOOLEAN NOT NULL DEFAULT false,
    "opt_out_em" TIMESTAMPTZ(3),
    "opt_out_mensagem" TEXT,
    "ultimo_envio_em" TIMESTAMPTZ(3),
    "ultima_resposta_em" TIMESTAMPTZ(3),
    "email" TEXT,
    "documento" TEXT,
    "origem_cliente" TEXT,
    "observacoes" TEXT,
    "etiquetas" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "campos_extras" JSONB NOT NULL DEFAULT '{}',
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "contacts_pkey" PRIMARY KEY ("telefone")
);

-- CreateTable
CREATE TABLE "reservas" (
    "id" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "nome_cliente" TEXT NOT NULL,
    "unidade" TEXT,
    "inicio" DATE,
    "fim" DATE,
    "horario" TEXT,
    "servico" TEXT,
    "observacao" TEXT,
    "dados_extras" JSONB NOT NULL DEFAULT '{}',
    "campaign_id" TEXT,
    "criada_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campos_cliente" (
    "id" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "rotulo" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'texto',
    "opcoes" JSONB NOT NULL DEFAULT '[]',
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campos_cliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tokens_revogados" (
    "jti" TEXT NOT NULL,
    "expira_em" TIMESTAMPTZ(3) NOT NULL,
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tokens_revogados_pkey" PRIMARY KEY ("jti")
);

-- CreateTable
CREATE TABLE "worker_heartbeats" (
    "id" TEXT NOT NULL,
    "batida_em" TIMESTAMPTZ(3) NOT NULL,
    "info" JSONB,

    CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "user_email" TEXT NOT NULL,
    "acao" TEXT NOT NULL,
    "alvo" TEXT,
    "detalhes" JSONB,
    "ip" TEXT,
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "templates_nome_key" ON "templates"("nome");

-- CreateIndex
CREATE INDEX "campaigns_criada_em_idx" ON "campaigns"("criada_em");

-- CreateIndex
CREATE INDEX "campaigns_agendada_para_idx" ON "campaigns"("agendada_para");

-- CreateIndex
CREATE INDEX "campaign_messages_campaign_id_status_idx" ON "campaign_messages"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "campaign_messages_status_agendada_para_idx" ON "campaign_messages"("status", "agendada_para");

-- CreateIndex
CREATE INDEX "campaign_messages_telefone_idx" ON "campaign_messages"("telefone");

-- CreateIndex
CREATE INDEX "campaign_messages_conversa_chatwoot_idx" ON "campaign_messages"("conversa_chatwoot");

-- CreateIndex
CREATE INDEX "campaign_messages_wamid_idx" ON "campaign_messages"("wamid");

-- CreateIndex
CREATE INDEX "campaign_messages_sender_id_enviada_em_idx" ON "campaign_messages"("sender_id", "enviada_em");

-- CreateIndex
CREATE INDEX "campaign_messages_reserva_id_idx" ON "campaign_messages"("reserva_id");

-- CreateIndex
CREATE INDEX "campaign_messages_chave_duplicata_idx" ON "campaign_messages"("chave_duplicata");

-- CreateIndex
CREATE INDEX "campaign_messages_status_prioridade_idx" ON "campaign_messages"("status", "prioridade");

-- CreateIndex
CREATE INDEX "campaign_messages_nome_trgm_idx" ON "campaign_messages" USING GIN ("nome" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "contacts_sender_id_idx" ON "contacts"("sender_id");

-- CreateIndex
CREATE INDEX "contacts_opt_out_idx" ON "contacts"("opt_out");

-- CreateIndex
CREATE INDEX "contacts_origem_cliente_idx" ON "contacts"("origem_cliente");

-- CreateIndex
CREATE INDEX "contacts_atualizado_em_idx" ON "contacts"("atualizado_em");

-- CreateIndex
CREATE INDEX "contacts_nome_trgm_idx" ON "contacts" USING GIN ("nome" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "contacts_email_trgm_idx" ON "contacts" USING GIN ("email" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "contacts_telefone_trgm_idx" ON "contacts" USING GIN ("telefone" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "reservas_telefone_inicio_fim_idx" ON "reservas"("telefone", "inicio", "fim");

-- CreateIndex
CREATE INDEX "reservas_campaign_id_idx" ON "reservas"("campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "campos_cliente_chave_key" ON "campos_cliente"("chave");

-- CreateIndex
CREATE INDEX "tokens_revogados_expira_em_idx" ON "tokens_revogados"("expira_em");

-- CreateIndex
CREATE INDEX "audit_logs_criado_em_idx" ON "audit_logs"("criado_em");

-- CreateIndex
CREATE INDEX "audit_logs_acao_idx" ON "audit_logs"("acao");

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "whatsapp_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_messages" ADD CONSTRAINT "campaign_messages_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_messages" ADD CONSTRAINT "campaign_messages_reserva_id_fkey" FOREIGN KEY ("reserva_id") REFERENCES "reservas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "whatsapp_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservas" ADD CONSTRAINT "reservas_telefone_fkey" FOREIGN KEY ("telefone") REFERENCES "contacts"("telefone") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservas" ADD CONSTRAINT "reservas_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Índice parcial da fila ativa: o worker reserva a próxima mensagem sem olhar o histórico.
CREATE INDEX "campaign_messages_fila_pronta_idx"
  ON "campaign_messages"("prioridade" DESC, "agendada_para" ASC NULLS FIRST, "id" ASC)
  WHERE "status" = 'na_fila';

-- Índice parcial da sincronização de status/respostas (ignora o histórico já concluído).
CREATE INDEX "campaign_messages_sync_pendente_idx"
  ON "campaign_messages"("atualizado" ASC)
  WHERE "conversa_chatwoot" IS NOT NULL AND "status" IN ('enviado', 'entregue', 'incerto');
