'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { PageHeader } from '@/components/UiHelpers';
import { useToast } from '@/components/Toast';

export default function ContaPage() {
  const router = useRouter();
  const { user, atualizarPerfil, trocarSenha, logout } = useApp();
  const toast = useToast();

  const [nome, setNome] = useState(user?.name ?? '');
  const [salvandoPerfil, setSalvandoPerfil] = useState(false);
  const [erroPerfil, setErroPerfil] = useState('');

  const [senhaAtual, setSenhaAtual] = useState('');
  const [novaSenha, setNovaSenha] = useState('');
  const [confirmacao, setConfirmacao] = useState('');
  const [salvandoSenha, setSalvandoSenha] = useState(false);
  const [erroSenha, setErroSenha] = useState('');
  const [okSenha, setOkSenha] = useState('');

  const [temaEscuro, setTemaEscuro] = useState(false);

  useEffect(() => {
    if (user?.name) setNome(user.name);
  }, [user?.name]);

  useEffect(() => {
    try {
      setTemaEscuro(document.documentElement.dataset.theme === 'dark');
    } catch {}
    const onTheme = () => {
      setTemaEscuro(document.documentElement.dataset.theme === 'dark');
    };
    window.addEventListener('ar-theme-change', onTheme);
    return () => window.removeEventListener('ar-theme-change', onTheme);
  }, []);

  function aplicarTema(escuro: boolean) {
    setTemaEscuro(escuro);
    document.documentElement.dataset.theme = escuro ? 'dark' : 'light';
    try {
      localStorage.setItem('ar_theme', escuro ? 'dark' : 'light');
    } catch {}
    window.dispatchEvent(new Event('ar-theme-change'));
  }

  async function handleSalvarPerfil(e: React.FormEvent) {
    e.preventDefault();
    setErroPerfil('');
    const limpo = nome.trim();
    if (limpo.length < 2) {
      setErroPerfil('Informe seu nome (mínimo 2 caracteres).');
      return;
    }
    setSalvandoPerfil(true);
    try {
      await atualizarPerfil(limpo);
      toast.success('Perfil atualizado com sucesso!');
    } catch (err: any) {
      setErroPerfil(err?.message || 'Não foi possível atualizar seu perfil.');
    } finally {
      setSalvandoPerfil(false);
    }
  }

  async function handleTrocarSenha(e: React.FormEvent) {
    e.preventDefault();
    setErroSenha('');
    setOkSenha('');
    if (novaSenha.length < 8) {
      setErroSenha('A nova senha precisa ter pelo menos 8 caracteres.');
      return;
    }
    if (novaSenha !== confirmacao) {
      setErroSenha('As duas senhas novas não conferem.');
      return;
    }
    setSalvandoSenha(true);
    try {
      await trocarSenha(senhaAtual, novaSenha);
      setSenhaAtual('');
      setNovaSenha('');
      setConfirmacao('');
      setOkSenha('Senha alterada com sucesso.');
      toast.success('Senha alterada com sucesso!');
    } catch (err: any) {
      setErroSenha(err?.message || 'Não foi possível alterar a senha.');
    } finally {
      setSalvandoSenha(false);
    }
  }

  function handleSair() {
    logout();
    router.replace('/login');
  }

  if (!user) return null;

  const iniciais =
    user.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase() || 'AR';

  return (
    <div className="tela">
      <div className="cabecalho-eyebrow">Perfil e preferências</div>
      <PageHeader
        titulo="Minha conta"
        sub="Atualize seus dados pessoais, altere sua senha e ajuste a aparência do painel."
      />

      <div className="grade-conta">
        <form className="cartao" onSubmit={handleSalvarPerfil}>
          <div className="conta-perfil-topo">
            <span className="conta-avatar">{iniciais}</span>
            <div>
              <h2>{user.name}</h2>
              <span className="selo selo-neutro">
                {user.role === 'admin' ? 'Administrador' : 'Operador'}
              </span>
            </div>
          </div>

          <label className="campo">
            <span>Nome de exibição</span>
            <input
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              placeholder="Seu nome"
              required
            />
          </label>

          <label className="campo">
            <span>E-mail de acesso</span>
            <input type="email" value={user.email} disabled />
            <small className="muted">O e-mail de login é fixo e não pode ser alterado.</small>
          </label>

          {erroPerfil && <p className="tag-erro bloco">{erroPerfil}</p>}

          <div className="linha-acoes" style={{ marginTop: 14 }}>
            <button
              type="submit"
              className="btn"
              disabled={salvandoPerfil || nome.trim() === user.name}
            >
              {salvandoPerfil ? 'Salvando…' : 'Salvar perfil'}
            </button>
          </div>
        </form>

        <form className="cartao" onSubmit={handleTrocarSenha}>
          <h2>Alterar senha</h2>
          <p className="muted pequeno" style={{ marginBottom: 16 }}>
            Use pelo menos 8 caracteres. Ao salvar, outras sessões abertas são encerradas.
          </p>

          <label className="campo">
            <span>Senha atual</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={senhaAtual}
              onChange={(e) => setSenhaAtual(e.target.value)}
            />
          </label>

          <label className="campo">
            <span>Nova senha</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={novaSenha}
              onChange={(e) => setNovaSenha(e.target.value)}
            />
          </label>

          <label className="campo">
            <span>Repita a nova senha</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
            />
          </label>

          {erroSenha && <p className="tag-erro bloco">{erroSenha}</p>}
          {okSenha && <p className="tag-ok bloco">{okSenha}</p>}

          <div className="linha-acoes" style={{ marginTop: 14 }}>
            <button type="submit" className="btn" disabled={salvandoSenha}>
              {salvandoSenha ? 'Salvando…' : 'Salvar nova senha'}
            </button>
          </div>
        </form>
      </div>

      <section className="cartao conta-rodape-card">
        <div>
          <h2>Aparência do painel</h2>
          <p className="muted pequeno">Escolha o tema que fica mais confortável para trabalhar.</p>
        </div>
        <div className="conta-tema-opcoes">
          <button
            type="button"
            className={`conta-tema-btn${!temaEscuro ? ' ativo' : ''}`}
            onClick={() => aplicarTema(false)}
          >
            ☀ Modo claro
          </button>
          <button
            type="button"
            className={`conta-tema-btn${temaEscuro ? ' ativo' : ''}`}
            onClick={() => aplicarTema(true)}
          >
            ☾ Modo escuro
          </button>
        </div>
      </section>

      <section className="cartao conta-rodape-card">
        <div>
          <h2>Sessão</h2>
          <p className="muted pequeno">Encerre sua sessão neste navegador com segurança.</p>
        </div>
        <button type="button" className="btn-sec btn-perigo-sutil" onClick={handleSair}>
          Sair da conta
        </button>
      </section>
    </div>
  );
}
