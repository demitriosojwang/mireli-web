/** Airport transfer destinations — Kenyan airports Mi-Reli serves.
 *  Airport transfers are private, distance-priced rides to or from any of these
 *  airports. The coastal airports also anchor shuttle-slot trips through the
 *  same scheduler used for SGR feeder shuttles. */

export type AirportCode = "MBA" | "UKA" | "MYD" | "LAU" | "VPG" | "NBO" | "WIL" | "KIS" | "EDL";

/** Kenyan airports enabled for private, paid airport transfers. */
export const AIRPORT_TRANSFER_IDS = ["mba", "uka", "myd", "lau", "vpg", "nbo", "wil", "kis", "edl"] as const;
export type AirportTransferId = (typeof AIRPORT_TRANSFER_IDS)[number];

export function isAirportTransferId(value: unknown): value is AirportTransferId {
  return typeof value === "string" && AIRPORT_TRANSFER_IDS.includes(value as AirportTransferId);
}

export interface AirportDestination {
  code: AirportCode;
  name: string;
  /** Short label used on buttons, lists and map pins. */
  shortName: string;
  /** Town or city the airport serves. */
  area: string;
  /** Shuttle travel time between Mombasa Terminus and the airport (coastal shuttles only). */
  durationMinutes?: number;
  /** Per-seat shared shuttle fare from the terminus in KSh (coastal shuttles only). */
  fare?: number;
  /** Door pickup surcharge per seat in KSh — passes to the driver in full (coastal shuttles only). */
  homeSurcharge?: number;
  lat: number;
  lng: number;
}

export const AIRPORT_DESTINATIONS: AirportDestination[] = [
  {
    code: "MBA",
    name: "Moi International Airport (Mombasa)",
    shortName: "Moi International Airport",
    area: "Mombasa",
    durationMinutes: 25,
    fare: 500,
    homeSurcharge: 100,
    lat: -4.0348,
    lng: 39.5942,
  },
  {
    code: "UKA",
    name: "Diani/Ukunda Airport",
    shortName: "Ukunda Airstrip",
    area: "Diani",
    durationMinutes: 75,
    fare: 800,
    homeSurcharge: 150,
    lat: -4.2855,
    lng: 39.586,
  },
  {
    code: "MYD",
    name: "Malindi International Airport",
    shortName: "Malindi International",
    area: "Malindi",
    durationMinutes: 120,
    fare: 900,
    homeSurcharge: 150,
    lat: -3.2279,
    lng: 40.1019,
  },
  {
    code: "LAU",
    name: "Manda Airport (Lamu)",
    shortName: "Manda Airport",
    area: "Lamu",
    durationMinutes: 180,
    fare: 1200,
    homeSurcharge: 200,
    lat: -2.2585,
    lng: 40.9019,
  },
  {
    code: "VPG",
    name: "Vipingo Ridge Airport",
    shortName: "Vipingo Ridge",
    area: "Vipingo",
    durationMinutes: 55,
    fare: 600,
    homeSurcharge: 100,
    lat: -3.8102,
    lng: 39.8569,
  },
  {
    code: "NBO",
    name: "Jomo Kenyatta International Airport",
    shortName: "JKIA",
    area: "Nairobi",
    lat: -1.3192,
    lng: 36.9278,
  },
  {
    code: "WIL",
    name: "Wilson Airport",
    shortName: "Wilson Airport",
    area: "Nairobi",
    lat: -1.3217,
    lng: 36.8158,
  },
  {
    code: "KIS",
    name: "Kisumu International Airport",
    shortName: "Kisumu International",
    area: "Kisumu",
    lat: -0.0861,
    lng: 34.7289,
  },
  {
    code: "EDL",
    name: "Eldoret International Airport",
    shortName: "Eldoret International",
    area: "Eldoret",
    lat: 0.4045,
    lng: 35.2383,
  },
];

export function getAirportByCode(code: string): AirportDestination | null {
  return AIRPORT_DESTINATIONS.find((airport) => airport.code === code.toUpperCase()) ?? null;
}
