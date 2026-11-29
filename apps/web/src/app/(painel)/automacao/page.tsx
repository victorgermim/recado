'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { interpolateMessage } from '@recado/shared';
import { useApp } from '@/context/AppContext';
import { PageHeader, WhatsAppBubble } from '@/components/UiHelpers';
import { CustomSelect } from '@/components/CustomSelect';

export default function AutomacaoPage() {
  const router = useRouter();
  const { regras, atualizarRegra, templates, isAdmin } = useApp();

  const chatwootTemplates = templates.filter((t) => t.canal === 'chatwoot');
  const welcomeRule = regras.find((r) => r.id === 'boas_vindas');
  const farewellRule = regras.find((r) => r.id === 'volte_sempre');

  function renderPreview(templateNome: string) {
    const tpl = templates.find((t) => t.nome === templateNome);
    if (!tpl) return '';
    const sampleVars = tpl.variaveis.map((v) => {
      if (v === 'nome') return 'Ana';
      if (v === 'unidade') return 'Clínica Exemplo';
      if (v === 'inicio') return '28/11/2026';
      if (v === 'fim') return '03/12/2026';
      if (v === 'observacao') return 'Sala 2';
      if (v === 'horario') return '14:30';
      return 'Avaliação inicial';
    });
    return interpolateMessage(tpl.corpo, sampleVars);
  }

  return (
    <div className="tela">
      <PageHeader
        titulo="Automação de Início e Fim"
        sub="Configure uma única vez: ao subir sua planilha com as datas de início e fim, o sistema agenda tudo sozinho para cada cliente."
        acoes={
          <button type="button" className="btn" onClick={() => router.push('/novo')}>
            Subir planilha agora →
          </button>
        }
      />

      <section className="jornada" aria-label="Linha do tempo da jornada do cliente">
        <div className={`jornada-item ${welcomeRule?.ativa ? 'ativa' : 'pausada'}`}>
          <span className="jornada-tag">
            {welcomeRule?.ativa
              ? `${welcomeRule.dias} ${welcomeRule.dias === 1 ? 'dia' : 'dias'} antes · ${welcomeRule.horario}`
              : 'Desativada'}
          </span>
          <strong>1. Boas-vindas</strong>
          <small>Mensagem automática antes da data de início.</small>
        </div>

        <div className="jornada-item">
          <span className="jornada-tag">Data da planilha</span>
          <strong>2. Início</strong>
          <small>Ex.: a consulta da Ana na Clínica Exemplo é em 28/11.</small>
        </div>

        <div className="jornada-item">
          <span className="jornada-tag">Data da planilha</span>
          <strong>3. Fim</strong>
          <small>Ex.: o atendimento da Mariana termina em 03/12.</small>
        </div>

        <div className={`jornada-item ${farewellRule?.ativa ? 'ativa' : 'pausada'}`}>
          <span className="jornada-tag">
            {farewellRule?.ativa
              ? `${farewellRule.dias} ${farewellRule.dias === 1 ? 'dia' : 'dias'} depois · ${farewellRule.horario}`
              : 'Desativada'}
          </span>
          <strong>4. Volte sempre</strong>
          <small>Agradecimento e avaliação logo após o retorno pra casa.</small>
        </div>
      </section>

      <section className="grade-regras">
        {regras.map((rule) => {
          const isInicio = rule.referencia === 'inicio';
          return (
            <article
              key={rule.id}
              className={`regra-card ${rule.ativa ? 'ativa' : 'pausada'}`}
            >
              <div className="regra-topo">
                <div className="regra-titulo">
                  <div className="regra-icone">
                    {isInicio ? (
                      <svg
                        viewBox="0 0 24 24"
                        width="20"
                        height="20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <path
                          d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        width="20"
                        height="20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <path
                          d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </div>
                  <div>
                    <h2 style={{ marginBottom: 2 }}>{rule.titulo}</h2>
                    <p className="muted pequeno">{rule.descricao}</p>
                  </div>
                </div>

                <button
                  type="button"
                  className={`switch ${rule.ativa ? 'on' : ''}`}
                  disabled={!isAdmin}
                  aria-label={rule.ativa ? 'Desativar regra' : 'Ativar regra'}
                  onClick={() => void atualizarRegra(rule.id, { ativa: !rule.ativa })}
                />
              </div>

              <div className="regra-controles">
                <span>Enviar</span>
                <div className="stepper">
                  <button
                    type="button"
                    disabled={!isAdmin || rule.dias <= 0}
                    onClick={() =>
                      void atualizarRegra(rule.id, { dias: Math.max(0, rule.dias - 1) })
                    }
                  >
                    −
                  </button>
                  <b>
                    {rule.dias} {rule.dias === 1 ? 'dia' : 'dias'}
                  </b>
                  <button
                    type="button"
                    disabled={!isAdmin || rule.dias >= 15}
                    onClick={() =>
                      void atualizarRegra(rule.id, { dias: Math.min(15, rule.dias + 1) })
                    }
                  >
                    +
                  </button>
                </div>
                <span>
                  {rule.direcao === 'antes' ? 'antes do' : 'depois do'}{' '}
                  <b>{isInicio ? 'Início' : 'Fim'}</b>
                </span>
                <span>às</span>
                <input
                  type="time"
                  disabled={!isAdmin}
                  value={rule.horario}
                  style={{ padding: '5px 9px', width: 102 }}
                  onChange={(e) => void atualizarRegra(rule.id, { horario: e.target.value })}
                />
              </div>

              <label className="campo" style={{ marginBottom: 0 }}>
                <span>Mensagem enviada automaticamente</span>
                <CustomSelect
                  disabled={!isAdmin}
                  value={rule.templateNome}
                  onChange={(val) =>
                    void atualizarRegra(rule.id, { templateNome: val })
                  }
                  options={chatwootTemplates.map((t) => ({
                    value: t.nome,
                    label: t.titulo,
                  }))}
                />
              </label>

              <div className="tpl-bolha">
                <WhatsAppBubble texto={renderPreview(rule.templateNome)} hora={rule.horario} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="muted pequeno">
                  {rule.ativa
                    ? `Exemplo: ${
                        isInicio
                          ? 'início 28/11 → envia em 26/11'
                          : 'fim 03/12 → envia em 04/12'
                      } às ${rule.horario}`
                    : 'Regra pausada — não será agendada nos próximos envios.'}
                </span>
                <Link className="link pequeno" href="/templates">
                  {isAdmin ? 'Editar textos →' : 'Ver textos →'}
                </Link>
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
