import { isKenyaCoordinate } from "@/lib/kenya";

export type TransferPin = { lat: number; lng: number };

/** Airport transfer pins are anywhere in Kenya — airports are countrywide. */
export function isTransferPin(value: unknown): value is TransferPin {
  if (!value || typeof value !== "object" || !("lat" in value) || !("lng" in value)) return false;
  return isKenyaCoordinate(value.lat, value.lng);
}

/** An airport pin must sit within about 2.4 km of the selected airport. */
export function nearAirport(pin: TransferPin, airport: TransferPin): boolean {
  return Math.hypot(pin.lat - airport.lat, pin.lng - airport.lng) <= 0.022;
}
