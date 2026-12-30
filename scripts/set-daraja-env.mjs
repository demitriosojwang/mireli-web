#!/usr/bin/env node
/**
 * Backend-only Daraja secret entry.
 *
 * Reads M-Pesa/Daraja values from the CURRENT PROCESS ENVIRONMENT (never from
 * command-line arguments, which leak into shell history and process lists)
 * and merges them into a server-side environment file such as
 * /etc/mireli/runtime.env on the production VM.
 *
 * Safety properties:
 *   - Refuses to write any file inside the repository tree.
 *   - Never prints secret values; only key names and change counts.
 *   - Empty / unset environment values leave existing file entries untouched.
 *   - Rejects values containing line breaks or NUL bytes (env injection).
 *   - Preserves all unrelated keys and comments; writes atomically with 0600.
 *
 * Usage:
 *   node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env --check
 *   node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env --dry-run
 *   node scripts/set-daraja-env.mjs --target /etc/mireli/runtime.env
 *
 * Input values are read from env vars documented in DARAJA_SECURE_SETUP.md.
 * Mireli's shell wrapper `scripts/daraja-secrets-prompt.ps1` (Windows) sets
 * them interactively with masked input.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Keys the backend reads. `secret: true` values are never echoed. */
export const DARAJA_ENV_KEYS = [
  { key: "MPESA_MODE", secret: false },
  { key: "MPESA_ENVIRONMENT", secret: false },
  { key: "MPESA_CONSUMER_KEY", secret: true },
  { key: "MPESA_CONSUMER_SECRET", secret: true },
  { key: "MPESA_SHORTCODE", secret: false },
  { key: "MPESA_PASSKEY", secret: true },
  { key: "MPESA_CALLBACK_BASE_URL", secret: false },
  { key: "MPESA_B2C_SHORTCODE", secret: false },
  { key: "MPESA_INITIATOR_NAME", secret: false },
  { key: "MPESA_INITIATOR_PASSWORD", secret: true },
  { key: "MPESA_SECURITY_CREDENTIAL", secret: true },
  { key: "MPESA_CERT", secret: true },
  { key: "MPESA_APPROVED_PRODUCTS", secret: false },
  { key: "MPESA_B2C_PRODUCT_APPROVED", secret: false },
  { key: "MPESA_LIVE_PAYOUTS_ENABLED", secret: false },
  { key: "MPESA_LIVE_REFUNDS_ENABLED", secret: false },
  { key: "MPESA_QR_TRX_CODE", secret: false },
  { key: "MPESA_MANUAL_PAYBILL_ENABLED", secret: false },
  { key: "MPESA_STK_TRANSACTION_TYPE", secret: false },
  { key: "MPESA_STK_PARTY_B", secret: false },
];

function parseArgs(argv) {
  const out = { target: null, check: false, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target") out.target = argv[++i] ?? null;
    else if (arg === "--check") out.check = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function isInsideRepo(target) {
  const rel = resolve(target);
  return rel === REPO_ROOT || rel.startsWith(REPO_ROOT + sep);
}

function parseEnvFile(text) {
  const entries = [];
  const byKey = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) {
      entries.push({ kind: "raw", line });
      continue;
    }
    const [, key, rawValue] = match;
    let value = rawValue;
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    const entry = { kind: "kv", key, value, raw: line };
    byKey.set(key, entry);
    entries.push(entry);
  }
  return { entries, byKey };
}

function quoteEnvValue(value) {
  // Values are single-line (validated before calling). Double-quote so spaces,
  // '#' and certificate newlines (escaped as \n) survive a dotenv parser.
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function validateValue(key, value) {
  if (value.includes("\0")) throw new Error(`${key}: value contains a NUL byte.`);
  if (/[\r\n]/.test(value) && key !== "MPESA_CERT") {
    throw new Error(`${key}: value must be a single line.`);
  }
  if (key === "MPESA_CERT" && /"""/.test(value)) {
    throw new Error(`${key}: unexpected triple quote in certificate.`);
  }
}

export function applyEnvUpdate(existingText, incoming) {
  const parsed = parseEnvFile(existingText);
  const changed = [];
  for (const { key, value } of incoming) {
    const entry = parsed.byKey.get(key);
    if (entry) {
      entry.value = value;
      entry.raw = `${key}=${quoteEnvValue(value)}`;
    } else {
      const fresh = { kind: "kv", key, value, raw: `${key}=${quoteEnvValue(value)}` };
      parsed.entries.push(fresh);
      parsed.byKey.set(key, fresh);
    }
    changed.push(key);
  }
  const nextText = parsed.entries
    .map((entry) => (entry.kind === "raw" ? entry.line : entry.raw))
    .join("\n")
    .replace(/\n+$/, "") + "\n";
  return { text: nextText, changed };
}

function summarize(value) {
  return `set (${value.length} chars)`;
}

export function run(argv, env = process.env, stdout = (line) => process.stdout.write(`${line}\n`)) {
  const args = parseArgs(argv);
  if (args.help) {
    stdout("Usage: node scripts/set-daraja-env.mjs --target <env-file> [--check|--dry-run] [--json]");
    stdout("Values are read only from environment variables; nothing is printed verbatim.");
    return 0;
  }
  const target = args.target || (process.platform !== "win32" && existsSync("/etc/mireli") ? "/etc/mireli/runtime.env" : null);
  if (!target) {
    throw new Error("--target <path to server env file> is required (for example /etc/mireli/runtime.env).");
  }
  const absolute = resolve(target);
  if (isInsideRepo(absolute)) {
    throw new Error("Refusing to write Daraja credentials inside the repository. Use the server env path outside the repo.");
  }

  const exists = existsSync(absolute);
  const existingText = exists ? readFileSync(absolute, "utf8") : "";
  const parsed = parseEnvFile(existingText);

  if (args.check) {
    const rows = DARAJA_ENV_KEYS.map(({ key, secret }) => {
      const present = parsed.byKey.has(key) && parsed.byKey.get(key).value !== "";
      return { key, secret, present, ...(secret ? {} : { value: present ? parsed.byKey.get(key).value : "" }) };
    });
    if (args.json) stdout(JSON.stringify({ target: absolute, exists, keys: rows }, null, 2));
    else {
      stdout(`Target: ${absolute} (${exists ? "exists" : "missing"})`);
      for (const row of rows) {
        const shown = !row.present ? "unset" : row.secret ? "set (hidden)" : row.value;
        stdout(`  ${row.key}: ${shown}`);
      }
    }
    return 0;
  }

  const incoming = [];
  const skipped = [];
  for (const { key } of DARAJA_ENV_KEYS) {
    const value = env[key];
    if (value === undefined || value === "") {
      skipped.push(key);
      continue;
    }
    validateValue(key, value);
    incoming.push({ key, value });
  }
  if (incoming.length === 0) {
    stdout("No Daraja environment variables were provided; nothing changed.");
    return 2;
  }
  const { text, changed } = applyEnvUpdate(existingText, incoming);
  if (!args.dryRun) {
    if (!existsSync(dirname(absolute))) mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
    const tmp = `${absolute}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* Windows has no POSIX mode */ }
    renameSync(tmp, absolute);
    try { chmodSync(absolute, 0o600); } catch { /* ignore */ }
  }
  if (args.json) {
    stdout(JSON.stringify({ target: absolute, dryRun: args.dryRun, changed: changed.map((key) => ({ key, value: summarize(env[key]) })), skipped }, null, 2));
  } else {
    stdout(`${args.dryRun ? "Would update" : "Updated"} ${changed.length} key(s) in ${absolute}; ${skipped.length} key(s) left unchanged.`);
    for (const key of changed) stdout(`  ${key}: ${summarize(env[key])}`);
  }
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`set-daraja-env: ${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  }
}
