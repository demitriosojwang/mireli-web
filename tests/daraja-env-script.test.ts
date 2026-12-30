import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applyEnvUpdate, run } from "../scripts/set-daraja-env.mjs";
import { mergeDarajaSecret, summarizeSecret } from "../scripts/merge-daraja-secret.mjs";

/** Scripts only read the keys they know about; tests pass plain objects. */
const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

const collect = (lines: string[]) => (line: string) => { lines.push(line); return true; };

const dirs: string[] = [];
function tempFile(initial?: string) {
  const dir = mkdtempSync(join(tmpdir(), "mireli-daraja-env-"));
  dirs.push(dir);
  const file = join(dir, "runtime.env");
  if (initial !== undefined) writeFileSync(file, initial, "utf8");
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("set-daraja-env script (backend-only secret entry)", () => {
  it("refuses to write credentials anywhere inside the repository", () => {
    expect(() => run(["--target", "runtime.env"], env({}), () => true)).toThrow(/inside the repository/i);
    const absoluteRepoFile = resolve(process.cwd(), "prisma", "runtime.env");
    expect(() => run(["--target", absoluteRepoFile], env({}), () => true)).toThrow(/inside the repository/i);
  });

  it("merges values into a server env file while preserving unrelated entries and comments", () => {
    const file = tempFile("# production runtime\nDATABASE_URL=\"postgres://user:pass@host/db\"\nMPESA_SHORTCODE=\"old\"\n");
    const lines: string[] = [];
    const code = run(["--target", file], env({
      MPESA_SHORTCODE: "7106604",
      MPESA_CONSUMER_KEY: "live-key-value-123",
      MPESA_APPROVED_PRODUCTS: "stk_push,c2b,dynamic_qr,transaction_status,account_balance,pull_transactions",
    }), collect(lines));
    expect(code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# production runtime");
    expect(text).toContain('DATABASE_URL="postgres://user:pass@host/db"');
    expect(text).toContain('MPESA_SHORTCODE="7106604"');
    expect(text).toContain('MPESA_CONSUMER_KEY="live-key-value-123"');
    expect(text.match(/MPESA_SHORTCODE=/g)).toHaveLength(1);
    const output = lines.join("\n");
    // Never echo secrets — even non-secret values are summarised by length.
    expect(output).not.toContain("live-key-value-123");
    expect(output).toMatch(/MPESA_CONSUMER_KEY: set \(\d+ chars\)/);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it("leaves existing values untouched when env input is blank and supports dry-run", () => {
    const file = tempFile('MPESA_SHORTCODE="7106604"\nMPESA_PASSKEY="existing-passkey"\n');
    const code = run(["--target", file, "--dry-run"], env({ MPESA_SHORTCODE: "999999", MPESA_PASSKEY: "" }), () => true);
    expect(code).toBe(0);
    // Dry-run did not modify the file.
    expect(readFileSync(file, "utf8")).toContain('MPESA_SHORTCODE="7106604"');
    const blank = run(["--target", file], env({ MPESA_PASSKEY: "" }), () => true);
    expect(blank).toBe(2);
    expect(readFileSync(file, "utf8")).toContain('MPESA_PASSKEY="existing-passkey"');
  });

  it("check mode reports presence without revealing secret values", () => {
    const file = tempFile('MPESA_SHORTCODE="7106604"\nMPESA_PASSKEY="super-secret-passkey"\n');
    const lines: string[] = [];
    expect(run(["--target", file, "--check"], env({}), collect(lines))).toBe(0);
    const output = lines.join("\n");
    expect(output).toContain("MPESA_SHORTCODE: 7106604");
    expect(output).toContain("MPESA_PASSKEY: set (hidden)");
    expect(output).not.toContain("super-secret-passkey");
    expect(output).toContain("MPESA_CONSUMER_KEY: unset");
  });

  it("refuses multi-line values for non-certificate keys", () => {
    const file = tempFile();
    expect(() => run(["--target", file], env({ MPESA_CONSUMER_KEY: "line1\nline2" }), () => true)).toThrow(/single line/i);
    // Validation happens before any write, so nothing is created.
    expect(existsSync(file)).toBe(false);
  });

  it("merges Daraja keys into the existing runtime secret JSON without dropping other keys", () => {
    const existing = JSON.stringify({
      DATABASE_URL: "postgres://user:pass@host/db",
      SESSION_SECRET: "keep-me",
      MPESA_SHORTCODE: "old",
    });
    const result = mergeDarajaSecret(existing, {
      MPESA_SHORTCODE: "7106604",
      MPESA_CONSUMER_KEY: "live-key",
      MPESA_ENVIRONMENT: "production",
      MPESA_PASSKEY: "",
    });
    const merged = JSON.parse(result.json);
    expect(merged.DATABASE_URL).toBe("postgres://user:pass@host/db");
    expect(merged.SESSION_SECRET).toBe("keep-me");
    expect(merged.MPESA_SHORTCODE).toBe("7106604");
    expect(merged.MPESA_CONSUMER_KEY).toBe("live-key");
    expect(merged.MPESA_ENVIRONMENT).toBe("production");
    expect(result.changed).toEqual(["MPESA_ENVIRONMENT", "MPESA_CONSUMER_KEY", "MPESA_SHORTCODE"]);
    expect(result.json.startsWith("\uFEFF")).toBe(false);

    const summary = summarizeSecret(result.json);
    const passkey = summary.find((row: { key: string }) => row.key === "MPESA_PASSKEY");
    const keyRow = summary.find((row: { key: string }) => row.key === "MPESA_CONSUMER_KEY");
    expect(passkey).toMatchObject({ present: false, secret: true });
    expect(JSON.stringify(passkey)).not.toContain("value");
    expect(JSON.stringify(keyRow)).not.toContain("live-key");
    expect(summary.find((row: { key: string }) => row.key === "MPESA_SHORTCODE")).toMatchObject({ present: true, value: "7106604" });
  });

  it("refuses to modify a secret payload that is not a JSON object", () => {
    expect(() => mergeDarajaSecret('"plain-string"', { MPESA_SHORTCODE: "7106604" })).toThrow(/not a JSON object/i);
    expect(() => mergeDarajaSecret("[]", { MPESA_SHORTCODE: "7106604" })).toThrow(/not a JSON object/i);
  });

  it("quotes and escapes values with spaces, hashes and quotes", () => {
    const { text } = applyEnvUpdate("", [{ key: "MPESA_CERT", value: '-----BEGIN CERTIFICATE-----\nabc"def\n-----END CERTIFICATE-----' }]);
    expect(text).toContain('MPESA_CERT="-----BEGIN CERTIFICATE-----\\nabc\\"def\\n-----END CERTIFICATE-----"');
  });
});
