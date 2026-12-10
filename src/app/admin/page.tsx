'use client';

import { FeederApp } from '@/components/feeder/FeederApp';

export default function AdminPage() {
  return <FeederApp initialRole="admin" skipSplash={true} />;
}
