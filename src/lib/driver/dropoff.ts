/**
 * Shared-hail drop-offs are the part of the trip the driver is most likely to
 * shortcut: the passenger paid for a door, but the stage is easier to stop at.
 * These helpers give the driver app one object with the address, the pin, a
 * one-tap navigation link and the exact money the detour adds to their earning,
 * so the drop-off is visibly worth doing.
 */

export type DropoffPin = { latitude: number; longitude: number };

export type DropoffSummary = {
  address: string;
  pin: DropoffPin | null;
  /** Google Maps handoff — works on a phone with no map SDK configured. */
  navigationUrl: string | null;
  /** The surcharge the passenger paid on top of the stage fare. */
  surchargeMinor: number;
  /** What actually reaches the driver after VAT is withheld from the gross. */
  surchargeKeepMinor: number;
  /** One line the app can print beside the earning. */
  surchargeLabel: string;
  /** "Drop at <address> — not at <stage>." */
  instructions: string;
};

/**
 * The surcharge is paid to the driver in full but sits inside a VAT-inclusive
 * fare, so the driver keeps the same proportion of it as of the rest of the
 * fare. For a KSh 730 fare (KSh 116.80 VAT) and a KSh 250 surcharge that is
 * KSh 210 — exactly the gap between a 730 and a 480 settlement.
 */
export function driverSurchargeKeepMinor(params: {
  fareMinor: number;
  vatMinor: number;
  surchargeMinor: number;
}): number {
  const { fareMinor, vatMinor, surchargeMinor } = params;
  for (const value of [fareMinor, vatMinor, surchargeMinor]) {
    if (!Number.isSafeInteger(value) || value < 0) return 0;
  }
  if (fareMinor === 0 || surchargeMinor === 0) return 0;
  if (vatMinor >= fareMinor) return 0;
  const keep = Math.round((surchargeMinor * (fareMinor - vatMinor)) / fareMinor);
  return Number.isSafeInteger(keep) && keep > 0 ? Math.min(keep, surchargeMinor) : 0;
}

export function dropoffNavigationUrl(pin: DropoffPin | null | undefined): string | null {
  if (!pin || !Number.isFinite(pin.latitude) || !Number.isFinite(pin.longitude) ||
      Math.abs(pin.latitude) > 90 || Math.abs(pin.longitude) > 180) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${pin.latitude},${pin.longitude}&travelmode=driving`;
}

function ksh(minor: number): string {
  return `KSh ${Math.round(minor / 100).toLocaleString("en-KE")}`;
}

export function dropoffSummary(input: {
  address: string | null | undefined;
  pin: DropoffPin | null | undefined;
  stageName: string | null | undefined;
  passengerName?: string | null;
  fareAmountMinor: number;
  vatMinor: number;
  surchargeMinor: number;
}): DropoffSummary | null {
  const address = typeof input.address === "string" ? input.address.trim() : "";
  if (!address) return null;

  const pin = input.pin && Number.isFinite(input.pin.latitude) && Number.isFinite(input.pin.longitude)
    ? { latitude: input.pin.latitude, longitude: input.pin.longitude }
    : null;
  const stage = typeof input.stageName === "string" && input.stageName.trim()
    ? input.stageName.trim().replace(/^Home (drop-off|pickup) · /, "").replace(/ area$/, "")
    : null;
  const surchargeMinor = Number.isSafeInteger(input.surchargeMinor) && input.surchargeMinor > 0
    ? input.surchargeMinor : 0;
  const surchargeKeepMinor = driverSurchargeKeepMinor({
    fareMinor: input.fareAmountMinor,
    vatMinor: input.vatMinor,
    surchargeMinor,
  });

  return {
    address,
    pin,
    navigationUrl: dropoffNavigationUrl(pin),
    surchargeMinor,
    surchargeKeepMinor,
    surchargeLabel: surchargeKeepMinor > 0
      ? `Address drop-off surcharge · ${ksh(surchargeKeepMinor)} added to your earning`
      : "Address drop-off · no detour surcharge on this trip",
    instructions: stage
      ? `Drop ${input.passengerName?.trim() || "the passenger"} at ${address} — not at ${stage}.`
      : `Drop ${input.passengerName?.trim() || "the passenger"} at ${address}.`,
  };
}
