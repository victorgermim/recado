'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { BrandLoader, useSplashGate } from '@/components/BrandLogo';
import { brand } from '@/lib/brand';

export default function HomePage() {
  const router = useRouter();
  const { user, loadingAuth } = useApp();
  const { showSplash, fadingOut } = useSplashGate(!loadingAuth, 2200);

  useEffect(() => {
    if (!loadingAuth && !showSplash) {
      router.replace(user ? '/envios' : '/login');
    }
  }, [loadingAuth, showSplash, user, router]);

  return (
    <div className={`login-palco splash-palco${fadingOut ? ' saindo' : ''}`}>
      <BrandLoader size="lg" label={`Inicializando ${brand.nome}…`} />
    </div>
  );
}
