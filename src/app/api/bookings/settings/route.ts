import { NextResponse } from 'next/server';
import { getPricingSettings } from '@/lib/server-pricing';

/**
 * GET /api/bookings/settings — current pricing/timing settings for client
 * DISPLAY. The server recomputes every fare at booking time from the same
 * row; this only keeps the UI consistent with it.
 */
export async function GET() {
  const settings = await getPricingSettings();
  return NextResponse.json({ settings });
}
