'use client';

import { FeederApp } from '@/components/feeder/FeederApp';

export default function PassengerPage() {
  return <FeederApp initialRole="passenger" skipSplash={true} />;
}
