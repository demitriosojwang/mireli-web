import type { Metadata } from "next";
import { CityRideClient, type CityRideInitialRoute } from "@/components/passenger/city-ride-client";

export const metadata: Metadata = {
  title: "Mireli Ride — City rides across Kenya",
  description:
    "Tell us your pickup and destination anywhere in Kenya. We work out the route and show one upfront price — pay by M-Pesa and we take you there.",
};

function text(value: string | string[] | undefined) {
  return typeof value === "string" ? value.trim().slice(0, 160) : "";
}

function num(value: string | string[] | undefined) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export default async function RidePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = searchParams ? await searchParams : {};
  const initial: CityRideInitialRoute = {
    pickupLabel: text(params.pickup) || undefined,
    pickupLat: num(params.pickupLat),
    pickupLng: num(params.pickupLng),
    dropoffLabel: text(params.dropoff) || undefined,
    dropoffLat: num(params.dropoffLat),
    dropoffLng: num(params.dropoffLng),
    service: text(params.service) === "executive" ? "executive" : "ride",
  };
  return <CityRideClient initial={initial} />;
}
