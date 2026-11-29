import React from 'react';
import { AppShell } from '@/components/UiHelpers';

export default function PainelLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
