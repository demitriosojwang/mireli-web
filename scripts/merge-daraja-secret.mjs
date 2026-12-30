#!/usr/bin/env node
/**
 * Backend-only Daraja secret entry into the existing AWS Secrets Manager JSON.
 *
 * Production runtime secrets live in a single Secrets Manager JSON object
 * (MireliRuntimeSecret-…) that also holds POSTGRES_* and other keys. This
 * script MERGES Daraja keys from the current process environment into that
 * existing JSON object; it never replaces the object and never prints secret
 * values. Values are passed to the AWS CLI through a temporary JSON file with
 * no BOM (the VM's jq parser rejects BOMs), and the file is removed afterwards.
 *
 * Requires an authenticated admin session: `aws login --profile mireli`.
 *
 * Usage:
 *   node scripts/merge-daraja-secret.mjs --secret-id <arn-or-name> --region eu-north-1 --profile mireli --check
 *   node scripts/merge-daraja-secret.mjs --secret-id <arn-or-name> --region eu-north-1 --profile mireli --dry-run
 *   node scripts/merge-daraja-secret.mjs --secret-id <arn-or-name> --region eu-north-1 --profile mireli
 *
 * Input values are read only from environment variables (see
 * DARAJA_SECURE_SETUP.md). On the VM, the keys must also be present in the
 * `/usr/local/bin/mireli-start` allowlist before the service can see them.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DARAJA_ENV_KEYS } from "./set-daraja-env.mjs";

function parseArgs(argv) {
  const out = { secretId: null, region: "eu-north-1", profile: null, check: false, dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--secret-id") out.secretId = argv[++i] ?? null;
    else if (arg === "--region") out.region = argv[++i] ?? "eu-north-1";
    else if (arg === "--profile") out.profile = argv[++i] ?? null;
    else if (arg === "--check") out.check = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function validateValue(key, value) {
  if (value.includes("\0")) throw new Error(`${key}: value contains a NUL byte.`);
  if (/[\r\n]/.test(value) && key !== "MPESA_CERT") throw new Error(`${key}: value must be a single line.`);
}

/** Merge Daraja env vars into an existing secret JSON string. Pure function. */
export function mergeDarajaSecret(existingText, env) {
  const parsed = JSON.parse(existingText);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Existing secret is not a JSON object; refusing to modify it.");
  }
  const merged = { ...parsed };
  const changed = [];
  const skipped = [];
  for (const { key } of DARAJA_ENV_KEYS) {
    const value = env[key];
    if (value === undefined || value === "") {
      skipped.push(key);
      continue;
    }
    validateValue(key, value);
    if (merged[key] !== value) changed.push(key);
    merged[key] = value;
  }
  return { json: JSON.stringify(merged), changed, skipped, keyCount: Object.keys(merged).length };
}

/** Redacted presence summary of an existing secret JSON string. Pure function. */
export function summarizeSecret(existingText) {
  const parsed = JSON.parse(existingText);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Existing secret is not a JSON object.");
  }
  return DARAJA_ENV_KEYS.map(({ key, secret }) => {
    const present = typeof parsed[key] === "string" ? parsed[key] !== "" : parsed[key] !== undefined && parsed[key] !== null;
    return {
      key,
      secret,
      present,
      ...(secret ? {} : { value: present ? String(parsed[key]) : "" }),
    };
  });
}

function aws(args, profile) {
  const full = [...args, ...(profile ? ["--profile", profile] : [])];
  return execFileSync("aws", full, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 });
}

export function run(argv, env = process.env, stdout = (line) => process.stdout.write(`${line}\n`)) {
  const args = parseArgs(argv);
  if (args.help) {
    stdout("Usage: node scripts/merge-daraja-secret.mjs --secret-id <arn-or-name> [--region eu-north-1] [--profile mireli] [--check|--dry-run]");
    return 0;
  }
  if (!args.secretId) throw new Error("--secret-id <arn-or-name> is required.");
  const existing = aws([
    "secretsmanager", "get-secret-value",
    "--secret-id", args.secretId,
    "--region", args.region,
    "--query", "SecretString",
    "--output", "text",
  ], args.profile).trim();
  if (!existing) throw new Error("Secret has no SecretString payload.");
  if (args.check) {
    const rows = summarizeSecret(existing);
    if (args.json) stdout(JSON.stringify({ secretId: args.secretId, keys: rows }, null, 2));
    else for (const row of rows) stdout(`  ${row.key}: ${row.present ? (row.secret ? "set (hidden)" : row.value) : "unset"}`);
    return 0;
  }
  const { json, changed, skipped, keyCount } = mergeDarajaSecret(existing, env);
  if (args.dryRun) {
    stdout(`Dry run: would update ${changed.length} key(s) in ${args.secretId}; ${skipped.length} left unchanged; ${keyCount} total keys preserved.`);
    for (const key of changed) stdout(`  ${key}`);
    return 0;
  }
  const dir = mkdtempSync(join(tmpdir(), "mireli-secret-"));
  try {
    const file = join(dir, "secret.json");
    // UTF-8 without BOM, single line JSON — matches the VM jq parser requirement.
    writeFileSync(file, json, { encoding: "utf8", mode: 0o600 });
    aws([
      "secretsmanager", "put-secret-value",
      "--secret-id", args.secretId,
      "--region", args.region,
      "--secret-string", `file://${file}`,
    ], args.profile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  stdout(`Updated secret ${args.secretId}: ${changed.length} key(s) changed, ${skipped.length} left unchanged, ${keyCount} total keys preserved.`);
  for (const key of changed) stdout(`  ${key}`);
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed";
    process.stderr.write(`merge-daraja-secret: ${message}\n`);
    process.exitCode = 1;
  }
}
