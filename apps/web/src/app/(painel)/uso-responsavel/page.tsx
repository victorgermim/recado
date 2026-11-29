'use client';

import React from 'react';
import Link from 'next/link';
import { CADENCE_CONFIG } from '@recado/shared';
import { PageHeader } from '@/components/UiHelpers';

/** Regras de uso que o produto pressupõe (e que o motor ajuda a cumprir). */
const COMPROMISSOS = [
  {
    titulo: 'Só para quem é seu cliente',
    texto:
      'Clientes com agendamento, matrícula ou reserva, que deram o telefone para receber avisos sobre o próprio serviço. Nada de listas compradas ou contatos frios.',
  },
  {
    titulo: 'Só mensagem transacional',
    texto:
      'Confirmação do agendamento, lembrete antes do atendimento, acompanhamento durante o período e um volte sempre depois. Promoção em massa não é o propósito do sistema.',
  },
  {
    titulo: 'Opt-out sempre respeitado',
    texto:
      'Quem responde "SAIR", "PARAR" ou "não quero receber" sai de todas as filas na hora. Os modelos de exemplo já lembram como sair.',
  },
  {
    titulo: 'Canal oficial',
    texto:
      'Em produção, use uma caixa do Chatwoot ligada à WhatsApp Business Platform oficial (Cloud API) e siga a política do WhatsApp Business: modelos aprovados e consentimento do cliente.',
  },
];

/** O que o motor de envio faz sozinho para isso acontecer. */
const GARANTIAS = [
  {
    titulo: 'Ritmo por canal',
    texto: `Intervalo fixo entre mensagens do mesmo canal (${Object.values(CADENCE_CONFIG)
      .map((c) => c.rotulo.split(' (')[0].toLowerCase() + ' ' + c.segMedio + ' s')
      .join(', ')}). Respeita o limite de vazão do provedor e espalha as respostas para a equipe conseguir atender.`,
  },
  {
    titulo: 'Limite diário',
    texto:
      'Cada canal pode ter um teto de mensagens por dia (volume e custo sob controle). Chegou no teto, o resto espera o dia seguinte: outro canal não "fura" o limite.',
  },
  {
    titulo: 'Janela de envio',
    texto:
      'Fora do horário configurado (padrão 08:00 às 20:00, horário de Brasília) nada sai, nem envio adiantado, nem o acúmulo depois de uma queda.',
  },
  {
    titulo: 'Melhor atrasada do que em dobro',
    texto:
      'Se a conexão cai no passo final, a mensagem fica como "Verificar" e nunca é reenviada sozinha. Duplicatas do mesmo atendimento são apontadas antes de agendar.',
  },
  {
    titulo: 'Para sozinho quando algo dá errado',
    texto:
      'Três falhas seguidas ou chave recusada pausam o canal e mandam alerta (webhook ou Telegram) antes de acumular erros na lista.',
  },
];

/** Medido com Postgres 17 (shared_buffers 128 MB, max_connections 40): ver docs/uso-responsavel-e-capacidade.md. */
const CAPACIDADE = [
  ['Abrir a ficha de um cliente', '52,9 ms', '75,1 ms'],
  ['Abrir um envio de 5 mil mensagens', '189,6 ms', '351,5 ms'],
  ['Listar 25 mil clientes (paginado)', '192,4 ms', '364,8 ms'],
  ['Busca textual em 25 mil clientes', '299,6 ms', '415,6 ms'],
  ['Prévia de importação de 5 mil clientes', '1,42 s', '—'],
  ['Reserva atômica do worker (30 mil na fila)', '13,9 a 17,2 ms', '—'],
];

export default function UsoResponsavelPage() {
  return (
    <div className="tela">
      <PageHeader
        titulo="Uso responsável e capacidade"
        sub="Mensagens transacionais para quem é seu cliente, no ritmo do canal oficial, com opt-out respeitado."
      />

      <section className="cartao">
        <h2 style={{ fontSize: 18 }}>O compromisso</h2>
        <div className="grade-regras" style={{ marginTop: 12 }}>
          {COMPROMISSOS.map((c) => (
            <div key={c.titulo} className="regra-card">
              <strong>{c.titulo}</strong>
              <p className="muted" style={{ marginTop: 6, lineHeight: 1.5 }}>
                {c.texto}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="cartao" style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 18 }}>O que o motor de envio garante</h2>
        <ul className="motivos" style={{ marginTop: 12 }}>
          {GARANTIAS.map((g) => (
            <li key={g.titulo} style={{ display: 'block' }}>
              <strong style={{ display: 'block', fontSize: 13.5 }}>{g.titulo}</strong>
              <small className="muted" style={{ lineHeight: 1.5 }}>
                {g.texto}
              </small>
            </li>
          ))}
        </ul>
      </section>

      <section className="cartao" style={{ marginTop: 16 }}>
        <div className="cartao-topo" style={{ padding: 0, marginBottom: 12 }}>
          <h2 style={{ fontSize: 18 }}>Capacidade medida</h2>
          <span className="selo selo-lido">150 mil mensagens · 25 mil clientes</span>
        </div>
        <p className="muted pequeno" style={{ marginBottom: 12, lineHeight: 1.5 }}>
          Teste de carga com 150 mil mensagens no histórico, 30 mil na fila e 15 requisições
          simultâneas, enquanto uma lista de 5 mil clientes era importada. O painel continua rápido
          porque a fila usa um índice parcial e a reserva é <code>FOR UPDATE SKIP LOCKED</code>.
        </p>
        <div className="tabela-rolagem">
          <table className="tabela">
            <thead>
              <tr>
                <th>Operação sob carga</th>
                <th>Mediana</th>
                <th>p95</th>
              </tr>
            </thead>
            <tbody>
              {CAPACIDADE.map(([op, p50, p95]) => (
                <tr key={op}>
                  <td>{op}</td>
                  <td className="mono">{p50}</td>
                  <td className="mono">{p95}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="muted pequeno" style={{ marginTop: 16 }}>
        Quem pediu para sair aparece em{' '}
        <Link className="link" href="/canais">
          Canais → Pediram para não receber
        </Link>
        .
      </p>
    </div>
  );
}
