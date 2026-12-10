'use client';

import { FeederApp } from '@/components/feeder/FeederApp';

export default function DriverPage() {
  return <FeederApp initialRole="driver" skipSplash={true} />;
}
