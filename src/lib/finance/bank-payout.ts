/**
 * Approved Business One / bank-transfer payout adapter for founder beneficiaries.
 *
 * Sandbox mode runs only in local demo or tests. It never calls a provider.
 * Live mode stays disabled until all credentials and payout rules are approved:
 * provider, HTTPS endpoint, API key, account id, rules approval flag and the
 * existing live payout switch.
 */
import { createHash } from "node:crypto";
import { DriverError } from "@/lib/driver/errors";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";

export type BankPayoutProvider = "business_one" | "bank_transfer";
export type BankPayoutMode = "sandbox" | "live";

export type BankPayoutConfig = {
  mode: BankPayoutMode | null;
  provider: BankPayoutProvider | null;
  apiUrl: string | null;
  apiKey: string | null;
  accountId: string | null;
  payoutsEnabled: boolean;
  rulesApproved: boolean;
  livePayoutsEnabled: boolean;
  sandboxAllowed: boolean;
};

export type BankBeneficiaryDetails = {
  founderKey: string;
  bankName: string | null;
  bankCode: string | null;
  accountName: string | null;
  accountNumber: string | null;
};

export type BankPayoutInstruction = {
  reference: string;
  founderKey: string;
  amountMinor: number;
  beneficiary: BankBeneficiaryDetails;
};

export type BankPayoutResult = {
  state: "succeeded" | "processing" | "failed" | "unknown";
  receipt: string | null;
  providerReference: string | null;
  resultCode: string;
  resultDesc: string;
};

export function resolveBankPayoutConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { localDemo?: boolean } = {},
): BankPayoutConfig {
  const rawMode = env.MIRELI_BANK_PAYOUT_MODE?.trim().toLowerCase();
  const mode: BankPayoutMode | null = rawMode === "sandbox" || rawMode === "live" ? rawMode : null;
  const rawProvider = env.MIRELI_BANK_PAYOUT_PROVIDER?.trim().toLowerCase();
  const provider: BankPayoutProvider | null =
    rawProvider === "business_one" || rawProvider === "bank_transfer" ? rawProvider : null;
  const localDemo = options.localDemo ?? isLocalDemoEnabled();
  return {
    mode,
    provider,
    apiUrl: env.MIRELI_BANK_PAYOUT_API_URL?.trim() || null,
    apiKey: env.MIRELI_BANK_PAYOUT_API_KEY?.trim() || null,
    accountId: env.MIRELI_BANK_PAYOUT_ACCOUNT_ID?.trim() || null,
    payoutsEnabled: env.MIRELI_BANK_PAYOUTS_ENABLED === "true",
    rulesApproved: env.MIRELI_BANK_PAYOUT_RULES_APPROVED === "true",
    livePayoutsEnabled: env.MPESA_LIVE_PAYOUTS_ENABLED === "true",
    sandboxAllowed: localDemo || env.NODE_ENV === "test",
  };
}

export function bankPayoutReadiness(config: BankPayoutConfig): { ready: boolean; reason: string } {
  if (!config.mode) {
    return { ready: false, reason: "MIRELI_BANK_PAYOUT_MODE must be sandbox or live." };
  }
  if (!config.provider) {
    return { ready: false, reason: "Choose an approved bank payout provider: business_one or bank_transfer." };
  }
  if (config.mode === "sandbox") {
    if (!config.sandboxAllowed) {
      return { ready: false, reason: "Bank payout sandbox is allowed only in local demo or tests." };
    }
    return { ready: true, reason: "Sandbox bank payout adapter is ready. No real money moves." };
  }
  if (!config.payoutsEnabled) {
    return { ready: false, reason: "Bank payouts are disabled until MIRELI_BANK_PAYOUTS_ENABLED=true." };
  }
  if (!config.rulesApproved) {
    return { ready: false, reason: "Bank payout rules are not approved yet." };
  }
  if (!config.livePayoutsEnabled) {
    return { ready: false, reason: "Live payouts are disabled until MPESA_LIVE_PAYOUTS_ENABLED=true." };
  }
  if (!config.apiUrl || !config.apiUrl.startsWith("https://")) {
    return { ready: false, reason: "A verified HTTPS bank payout endpoint is required." };
  }
  if (!config.apiKey) return { ready: false, reason: "Bank payout API credentials are not configured." };
  if (!config.accountId) return { ready: false, reason: "The approved company payout account is not configured." };
  return { ready: true, reason: "Live bank payout adapter is ready." };
}

export function validateBankBeneficiary(beneficiary: BankBeneficiaryDetails): string | null {
  if (!beneficiary.bankName || beneficiary.bankName.trim().length < 2) return "The approved bank name is missing.";
  if (!beneficiary.bankCode || !/^[A-Za-z0-9-]{2,20}$/.test(beneficiary.bankCode)) {
    return "The approved bank code is invalid.";
  }
  if (!beneficiary.accountName || beneficiary.accountName.trim().length < 2) {
    return "The approved account name is missing.";
  }
  if (!beneficiary.accountNumber || !/^[A-Za-z0-9-]{4,34}$/.test(beneficiary.accountNumber)) {
    return "The approved bank account number is invalid.";
  }
  return null;
}

/** Masked destination label for withdrawal records. Never stores the full account number. */
export function bankDestinationLabel(beneficiary: BankBeneficiaryDetails): string {
  const last4 = (beneficiary.accountNumber ?? "").replace(/\s+/g, "").slice(-4);
  return `BANK-${beneficiary.bankCode ?? "NA"}-${last4 || "****"}`;
}

export async function submitBankPayout(
  instruction: BankPayoutInstruction,
  deps: { config?: BankPayoutConfig; fetchImpl?: typeof fetch } = {},
): Promise<BankPayoutResult> {
  const config = deps.config ?? resolveBankPayoutConfig();
  const readiness = bankPayoutReadiness(config);
  if (!readiness.ready) {
    throw new DriverError(503, "BANK_TRANSFER_NOT_CONFIGURED", `${readiness.reason} No money was sent.`);
  }
  if (!Number.isSafeInteger(instruction.amountMinor) || instruction.amountMinor <= 0 || instruction.amountMinor % 100 !== 0) {
    throw new DriverError(409, "INVALID_PAYOUT", "Bank payout amounts must be whole shillings.");
  }
  const invalid = validateBankBeneficiary(instruction.beneficiary);
  if (invalid) throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", invalid);

  const digest = createHash("sha256").update(instruction.reference).digest("hex").slice(0, 8).toUpperCase();
  if (config.mode === "sandbox") {
    return {
      state: "succeeded",
      receipt: `SIMBANK${digest}`,
      providerReference: `SBOX-${digest}`,
      resultCode: "0",
      resultDesc: "Sandbox bank transfer completed.",
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(config.apiUrl!, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        accountId: config.accountId,
        reference: instruction.reference,
        amount: instruction.amountMinor / 100,
        currency: "KES",
        founderKey: instruction.founderKey,
        beneficiary: {
          bankName: instruction.beneficiary.bankName,
          bankCode: instruction.beneficiary.bankCode,
          accountName: instruction.beneficiary.accountName,
          accountNumber: instruction.beneficiary.accountNumber,
        },
      }),
    });
  } catch (error) {
    return {
      state: "unknown",
      receipt: null,
      providerReference: null,
      resultCode: "UNKNOWN",
      resultDesc: error instanceof Error ? error.message : "The bank provider could not be reached.",
    };
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const providerReference = typeof body.providerReference === "string" ? body.providerReference : null;
  const receipt = typeof body.receipt === "string" ? body.receipt : null;
  const providerStatus = typeof body.status === "string" ? body.status.toLowerCase() : "";
  if (response.ok && ["succeeded", "paid", "completed"].includes(providerStatus) && receipt) {
    return { state: "succeeded", receipt, providerReference, resultCode: "0", resultDesc: "Bank transfer completed." };
  }
  if (response.ok && ["accepted", "processing", "queued"].includes(providerStatus)) {
    return { state: "processing", receipt: null, providerReference, resultCode: "ACCEPTED", resultDesc: "Bank transfer accepted." };
  }
  if (response.ok && ["failed", "rejected"].includes(providerStatus)) {
    return { state: "failed", receipt: null, providerReference, resultCode: "FAILED", resultDesc: "The bank rejected the transfer." };
  }
  if (response.status >= 400 && response.status < 500) {
    return { state: "failed", receipt: null, providerReference, resultCode: String(response.status), resultDesc: "The bank rejected the transfer." };
  }
  return { state: "unknown", receipt: null, providerReference, resultCode: "UNKNOWN", resultDesc: "The bank payout result is unknown." };
}
