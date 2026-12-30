import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PassengerHome } from "@/components/passenger/passenger-home";

export const metadata: Metadata = {
  title: "Mireli — Rides across Kenya",
  description:
    "Choose a destination, explore services and book SGR transfers, airport rides and city rides anywhere in Kenya with Mireli.",
};

export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = searchParams ? await searchParams : {};
  const type = typeof params.type === "string" ? params.type : null;
  // Old links pointed SGR / airport passengers at /?type=airport. Keep them
  // working by sending them to the SGR booking flow, which moved to /sgr.
  if (type === "airport" || type === "sgr") {
    const next = new URLSearchParams();
    next.set("type", type);
    if (typeof params.transfer === "string") next.set("transfer", params.transfer);
    redirect(`/sgr?${next.toString()}`);
  }
  return <PassengerHome />;
}
