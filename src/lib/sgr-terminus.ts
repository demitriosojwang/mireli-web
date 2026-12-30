/**
 * SGR feeder routes are anchored at one of the two Madaraka Express termini.
 * Mombasa Terminus (MTM) routes serve the coast; Nairobi Terminus (NTM) routes
 * serve Nairobi, so drivers are dispatched on whichever side the passenger
 * arrives or departs. A route's terminus is read from its stage 0 name or its
 * route name (for example "Nairobi Terminus ↔ Westlands").
 */
export type SgrTerminusCode = "MTM" | "NTM";

export const SGR_TERMINUSES = {
  MTM: { code: "MTM", name: "Mombasa Terminus", short: "Mombasa", lat: -4.009, lng: 39.601 },
  NTM: { code: "NTM", name: "Nairobi Terminus", short: "Nairobi", lat: -1.3538, lng: 36.8983 },
} as const satisfies Record<SgrTerminusCode, { code: SgrTerminusCode; name: string; short: string; lat: number; lng: number }>;

function saysNairobi(text: string | null | undefined) {
  return /nairobi|syokimau/i.test(text ?? "");
}

/** Terminus for a route, from the route name and (when known) its stage 0 name. */
export function terminusForRoute(input: { name?: string | null; stages?: Array<{ order?: number; name?: string | null }> | null }): SgrTerminusCode {
  const originStage = input.stages?.find((stage) => stage.order === 0);
  if (originStage?.name) return saysNairobi(originStage.name) ? "NTM" : "MTM";
  return saysNairobi(input.name) ? "NTM" : "MTM";
}

/** Trains that serve a route at [terminus] for a journey direction.
 *  FROM_TERMINUS = train arrives at the terminus, cab takes the passenger out.
 *  TO_TERMINUS   = cab brings the passenger in, train departs from the terminus. */
export function trainsForTerminus(terminus: SgrTerminusCode, direction: "FROM_TERMINUS" | "TO_TERMINUS") {
  if (terminus === "NTM") return direction === "FROM_TERMINUS" ? "MBA_TO_NBO" : "NBO_TO_MBA";
  return direction === "FROM_TERMINUS" ? "NBO_TO_MBA" : "MBA_TO_NBO";
}

/** True when this train departs from the given terminus (origin event). */
export function trainDepartsAtTerminus(terminus: SgrTerminusCode, trainDirection: string) {
  return terminus === "NTM" ? trainDirection === "NBO_TO_MBA" : trainDirection === "MBA_TO_NBO";
}

export function terminusLabel(terminus: SgrTerminusCode) {
  return SGR_TERMINUSES[terminus].name;
}
