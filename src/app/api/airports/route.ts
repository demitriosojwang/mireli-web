import { NextResponse } from "next/server";
import { AIRPORT_TRANSFER_IDS, getAirportByCode } from "@/lib/airport-catalogue";

export function GET() {
  const airports = AIRPORT_TRANSFER_IDS.map((id) => getAirportByCode(id.toUpperCase())).filter((airport) => airport !== null)
    .map(({ code, name, lat, lng }) => ({ code, name, lat, lng, slots: [] }));
  return NextResponse.json({ airports, slotCount: 0, bookingMode: "private_transfer", bookingPath: "/airport-transfers" });
}
