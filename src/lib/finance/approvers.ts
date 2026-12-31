/**
 * Second-approver allowlist for founder governance changes (settlements,
 * policies, beneficiaries).
 *
 * Staff sign in through the env allowlists (`MIRELI_STAFF_EMAILS` +
 * `MIRELI_ADMIN_EMAILS` / `DRIVER_FINANCE_REVIEWERS`), while the legacy admin
 * console stored admins in `PlatformConfig.adminEmails`. Checking only one of
 * the two meant a co-founder who could sign in was still rejected as "not a
 * listed administrator". Both lists are trusted here, so mutual approval
 * between the two listed founders works without weakening separation of
 * duties: the approver still has to be a different listed administrator.
 */
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function parseList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => EMAIL_PATTERN.test(email));
}

function parseAdminEmailsJson(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").map((email) => email.trim().toLowerCase()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

/** Allowlists coming from the environment (staff sign-in roles). */
export function envApproverEmails(): string[] {
  return [
    ...new Set([
      ...parseList(process.env.MIRELI_ADMIN_EMAILS),
      ...parseList(process.env.DRIVER_FINANCE_REVIEWERS),
    ]),
  ];
}

/** Merged, de-duplicated, lower-cased approver allowlist. */
export function mergeApprovers(dbAdminEmailsJson: string | null | undefined, env: string[] = envApproverEmails()): string[] {
  return [...new Set([...parseAdminEmailsJson(dbAdminEmailsJson), ...env])];
}

/** Approvers who may countersign for `actorEmail` (everyone listed except the caller). */
export function eligibleApprovers(approvers: string[], actorEmail: string | undefined): string[] {
  const actor = (actorEmail ?? "").trim().toLowerCase();
  return approvers.filter((email) => email && email !== actor);
}

export function isApprover(approvers: string[], email: string): boolean {
  return approvers.includes(email.trim().toLowerCase());
}
