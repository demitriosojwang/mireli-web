import { NextResponse } from "next/server";

// Older passenger builds can still poll this URL. Keep the response shape;
// precise positions are available through the owned booking or transfer only.
export function GET() {
  return NextResponse.json({ cabs: [] }, { headers: { "cache-control": "no-store" } });
}
