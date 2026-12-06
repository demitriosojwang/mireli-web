/**
 * Shared off-stage rides put several passengers in one cab. The driver needs
 * the exact door, but a co-rider being dropped off later must never see it.
 * This turns a stored address into the short area label used on shared
 * manifests; the precise address stays in the driver-only field.
 */
export function sharedAddressBrief(address: string | null | undefined, maxLength = 48): string | null {
  if (typeof address !== "string") return null;
  const normalised = address.replace(/\s+/g, " ").trim();
  if (!normalised) return null;

  // Drop a leading house/building number ("12 Links Road" → "Links Road").
  const withoutNumber = normalised.replace(/^\d{1,4}[a-z]?\s+/i, "");
  const area = (withoutNumber.split(",")[0] ?? withoutNumber).trim() || normalised;
  const clipped = area.length > maxLength ? `${area.slice(0, maxLength - 1).trimEnd()}…` : area;
  return /(^|\s)area$/i.test(clipped) ? clipped : `${clipped} area`;
}
