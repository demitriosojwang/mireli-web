import { NextResponse } from "next/server";
import { AIRPORT_DESTINATIONS } from "@/lib/airport-catalogue";

export function GET() {
  const airports = AIRPORT_DESTINATIONS
    .map(({ code, name, lat, lng }) => ({ code, name, lat, lng, slots: [] }));
  return NextResponse.json({ airports, slotCount: 0, bookingMode: "private_transfer", bookingPath: "/airport-transfers" });
}
