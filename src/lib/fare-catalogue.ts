/** Driver fare values transcribed from the owner-supplied 1 Dec 2026 passenger fare sheet.
 *  Coordinates and door-to-door surcharges are deliberately not part of this
 *  catalogue because the sheet does not specify them.
 *
 *  The sheet prices each stop as the **driver fare per seat**. Mi-Reli adds a
 *  separate KSh 50 platform fee per seat (PlatformConfig.bookingFeeAmount), so
 *  the passenger total for one seat is the listed fare plus KSh 50. */
export const APPROVED_STAGE_FARES = [
  { coast: "north", name: "Kiembeni Mwisho", fare: 430 },
  { coast: "north", name: "Kiembeni Police", fare: 430 },
  { coast: "north", name: "Ananda Marga", fare: 430, aliases: ["Ananda Magaya", "Ananda Magog"] },
  { coast: "north", name: "San Sera", fare: 430 },
  { coast: "north", name: "Green Estate", fare: 430 },
  { coast: "north", name: "Kora Kiembeni", fare: 430, aliases: ["Kona Kiembeni"] },
  { coast: "north", name: "Bamburi Mwisho", fare: 430 },
  { coast: "north", name: "Bamburi Naivas", fare: 430, aliases: ["Naivas Bamburi"] },
  { coast: "north", name: "Total Bamburi", fare: 430 },
  { coast: "north", name: "Fisheries", fare: 430 },
  { coast: "north", name: "Mwambeni", fare: 430, aliases: ["Mwenbeni", "Mwembeni"] },
  { coast: "north", name: "ICC Junction", fare: 430, aliases: ["GCC Junction", "JCC Junction"] },
  { coast: "north", name: "Nyali Centre", fare: 430, aliases: ["Nyali Center"] },
  { coast: "north", name: "VOK", fare: 430 },
  { coast: "north", name: "Bambolulu", fare: 430, aliases: ["Bombolulu"] },
  { coast: "north", name: "Lights", fare: 430 },
  { coast: "north", name: "Mtwapa", fare: 430 },
  { coast: "north", name: "Malindi", fare: 730 },
  { coast: "north", name: "Changamwe", fare: 230 },
  { coast: "north", name: "Mikindani", fare: 280 },
  { coast: "north", name: "Miritini", fare: 280 },
  { coast: "north", name: "Town (CBD) / Mwembe Tayari", fare: 330, aliases: ["Town CBD", "Mwembe Tayari"] },
  { coast: "south", name: "Likoni Ferry Container", fare: 430 },
  { coast: "south", name: "Kona Mpya (Fayaz)", fare: 430, aliases: ["Fayaz (Kona Mpya)"] },
  { coast: "south", name: "Shika Adabu (Checkpoint)", fare: 430, aliases: ["ShikaAdabu Checkpoint"] },
  { coast: "south", name: "Diani Naivas", fare: 530 },
] as const;

function normalizeStageName(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const fareByStageName = new Map<string, number>();
for (const stage of APPROVED_STAGE_FARES) {
  fareByStageName.set(normalizeStageName(stage.name), stage.fare);
  for (const alias of "aliases" in stage ? stage.aliases : []) {
    fareByStageName.set(normalizeStageName(alias), stage.fare);
  }
}

/** Returns the approved fare when the stop is on the supplied price sheet. */
export function getApprovedStageFare(name: string): number | null {
  return fareByStageName.get(normalizeStageName(name)) ?? null;
}
