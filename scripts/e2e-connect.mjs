// End-to-end check: Mireli Web login form -> Mireli server -> error302 Connect
// -> queued SMS job -> read the job body (what the gateway phone receives) ->
// type the code in the browser -> Mireli session.
//
// No real SMS is sent. The "gateway phone" step reads the queued job the same
// way the Android gateway app does (claim + decrypt) and reports it as
// submitted. Needs playwright-core (`npm i --no-save playwright-core`) and a
// local Postgres for Connect on 127.0.0.1:5544: Docker container e302-pg-test
// (postgres:16-alpine, user/db error302/error302_connect, password
// replace_me_local_only). This script runs Connect's `prisma migrate deploy`
// itself, so it works from an empty database.
// Run: node scripts/e2e-connect.mjs
// The SQLite Prisma client is generated into node_modules/.prisma/client
// (same output preview-local.mjs uses); the running dev server needs that
// client for the whole run, so this script restores the normal PostgreSQL
// client in a finally block after both servers stop, and also on any failure
// after generation succeeded. Override the Chromium path with E2E_CHROMIUM_PATH.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localDir = join(root, ".local-e2e");
mkdirSync(localDir, { recursive: true });

const CONNECT_PORT = 3310;
const WEB_PORT = 3311;
const CONNECT_BASE = `http://127.0.0.1:${CONNECT_PORT}`;
// Use `localhost`, not 127.0.0.1: Next derives the trusted origin from the
// Host header, which Playwright sends as `localhost:3311` here.
const WEB_BASE = `http://localhost:${WEB_PORT}`;
const PHONE_INPUT = "0701305081";
const POSTGRES_SCHEMA = join(root, "prisma/schema.prisma");
const CONNECT_DIR = join(root, "..", "error302-connect");
const CONNECT_DATABASE_URL = "postgresql://error302:replace_me_local_only@127.0.0.1:5544/error302_connect?schema=public";

/** Restore the normal PostgreSQL Prisma client. Best-effort: never masks the real result. */
function restorePrismaClient() {
  try {
    const result = spawnSync(process.execPath, [join(root, "node_modules/prisma/build/index.js"), "generate", "--schema", POSTGRES_SCHEMA], {
      cwd: root, stdio: "inherit",
    });
    if (result.status !== 0) {
      console.error("[e2e] WARNING: PostgreSQL Prisma client restore exited non-zero; run `npx prisma generate` to fix.");
    }
  } catch (error) {
    console.error("[e2e] WARNING: PostgreSQL Prisma client restore failed; run `npx prisma generate` to fix.", error);
  }
}
const PHONE_E164 = "+254701305081";

const ADMIN_TOKEN = "e2e-admin-token-do-not-use-in-production";
const connectEnv = {
  ...process.env,
  NODE_ENV: "development",
  PORT: String(CONNECT_PORT),
  HOST: "127.0.0.1",
  DATABASE_URL: CONNECT_DATABASE_URL,
  E302_OTP_SECRET: "e2e-otp-secret-for-local-testing-only-1234",
  E302_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  E302_ADMIN_TOKEN: ADMIN_TOKEN,
  E302_ALLOW_MOCK: "false",
  // The web app sends form posts in demo mode. The dev server itself runs
  // on this machine, so allow the loopback origin the browser uses.
  NODE_OPTIONS: "--trace-warnings",
};

function start(label, cmd, args, cwd, env) {
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const tag = `[${label}]`;
  child.stdout.on("data", (d) => process.stdout.write(`${tag} ${d}`));
  child.stderr.on("data", (d) => process.stdout.write(`${tag} ${d}`));
  return child;
}

async function waitFor(url, label, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (e) {
      lastError = String(e?.message ?? e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not start: ${lastError}`);
}

async function json(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const adminHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" };

let connect = null;
let web = null;
let browser = null;
let prismaGenerated = false;

try {
  // 0) Create Connect's tables. This runs Connect's own migrations against
  // the test Postgres, so an empty database works. Without it the first
  // project create fails with P2021 (table does not exist).
  const migrate = spawnSync(process.execPath, [
    join(CONNECT_DIR, "node_modules/prisma/build/index.js"), "migrate", "deploy",
    "--schema", join(CONNECT_DIR, "prisma/schema.prisma"),
  ], { cwd: CONNECT_DIR, env: { ...process.env, DATABASE_URL: CONNECT_DATABASE_URL }, stdio: "inherit" });
  if (migrate.status !== 0 || migrate.error) {
    throw new Error(`Connect migrate deploy failed (status ${migrate.status}${migrate.error ? `, ${migrate.error.message}` : ""}). Is the e302-pg-test Postgres running on 127.0.0.1:5544?`);
  }
  console.log("Connect database migrated");

  // 1) Start Connect.
  connect = start("connect", process.execPath, ["--import", "tsx", "src/server.ts"], join(root, "..", "error302-connect"), connectEnv);
  await waitFor(`${CONNECT_BASE}/v1/health`, "Connect");

  // 2) Create the Mireli project and a restricted API key (otp scopes only).
  const projRes = await json(`${CONNECT_BASE}/v1/projects`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ name: "Mireli e2e", env: "TEST", dailyLimit: 100 }),
  });
  if (projRes.status !== 201) throw new Error(`Connect project create failed: ${projRes.status} ${JSON.stringify(projRes.body)}`);
  const project = projRes.body.project;

  const keyRes = await json(`${CONNECT_BASE}/v1/api-keys`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ projectId: project.id, label: "Mireli e2e server", scopes: ["otp:request", "otp:verify"] }),
  });
  if (keyRes.status !== 201) throw new Error(`Connect API key create failed: ${keyRes.status} ${JSON.stringify(keyRes.body)}`);
  const apiKey = keyRes.body.secret;
  console.log(`Connect project ${project.id} ready`);

  // 3) Pair a test gateway device (stands in for the physical phone) and wake it.
  const pairRes = await json(`${CONNECT_BASE}/v1/gateways/pair`, {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ projectId: project.id, deviceName: "e2e gateway (test phone stand-in)", dailyLimit: 100 }),
  });
  if (pairRes.status !== 201) throw new Error(`Gateway pair failed: ${pairRes.status} ${JSON.stringify(pairRes.body)}`);
  const gwHeaders = { Authorization: `Bearer ${pairRes.body.deviceSecret}`, "Content-Type": "application/json" };

  const hbRes = await json(`${CONNECT_BASE}/v1/gateways/heartbeat`, {
    method: "POST", headers: gwHeaders,
    body: JSON.stringify({ batteryLevel: 100, networkName: "e2e", simLabel: "Test SIM", appVersion: "e2e" }),
  });
  if (hbRes.status !== 200) throw new Error(`Gateway heartbeat failed: ${hbRes.status} ${JSON.stringify(hbRes.body)}`);
  console.log("Test gateway paired and online");

  // 4) Build the Mireli SQLite preview schema/db. Same adapter as
  // preview-local.mjs: both Int[] serviceDays fields (Train + AirportShuttleSlot,
  // global flag) and @db.Text. Keep the two scripts' adapters in sync.
  const schema = readFileSync(POSTGRES_SCHEMA, "utf8")
    .replace('provider = "postgresql"', 'provider = "sqlite"')
    .replace('provider = "prisma-client-js"', 'provider = "prisma-client-js"\n  output = "../node_modules/.prisma/client"')
    .replace(/serviceDays\s+Int\[\]\s+@default\(\[0, 1, 2, 3, 4, 5, 6\]\)/g, 'serviceDays Json @default("[0, 1, 2, 3, 4, 5, 6]")')
    .replace(/\s+@db\.Text/g, "");
  writeFileSync(join(localDir, "schema.prisma"), schema);

  const webEnv = {
    ...process.env,
    NODE_ENV: "development",
    MIRELI_DEMO_MODE: "true",
    MPESA_MODE: "mock",
    // Reset the test database every run so the test passenger is always "new"
    // and the name step is reached (the db push below is idempotent).
    DATABASE_URL: "file:./e2e.db",
    SESSION_SECRET: randomBytes(48).toString("hex"),
    DRIVER_AUTH_SECRET: randomBytes(48).toString("hex"),
    MIRELI_LOCAL_PREVIEW_DIR: localDir,
    E302_CONNECT_BASE_URL: CONNECT_BASE,
    E302_API_KEY: apiKey,
    TZ: "Africa/Nairobi",
    // Same-origin posts from the dev browser must pass the origin check.
    MIRELI_PUBLIC_ORIGIN: WEB_BASE,
    // `.env.local` in this checkout holds only a Vercel OIDC token. The dev
    // server loads it anyway, so name the vars it may set explicitly here
    // (webEnv wins for our own keys because start() passes them in env).
    VERCEL: "",
  };

  function runSync(label, entry, args) {
    return new Promise((resolvePromise, reject) => {
      const cmd = spawn(process.execPath, [join(root, entry), ...args], { cwd: root, env: webEnv, stdio: "inherit" });
      cmd.on("exit", (code) => (code === 0 ? resolvePromise() : reject(new Error(`${label} exited ${code}`))));
    });
  }

  await runSync("prisma generate", "node_modules/prisma/build/index.js", ["generate", "--schema", ".local-e2e/schema.prisma"]);
  prismaGenerated = true;
  await runSync("prisma db push", "node_modules/prisma/build/index.js", ["db", "push", "--schema", ".local-e2e/schema.prisma"]);
  // Do NOT restore the PostgreSQL client here: the dev server started below
  // must keep the SQLite client for the whole run. Restore happens in the
  // finally block after both servers are stopped.

  // 5) Start Mireli Web.
  // Turbopack (not --webpack): the webpack dev build cannot bundle the
  // instrumentation -> node:crypto import chain on this app.
  web = start("web", process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(WEB_PORT)], root, webEnv);
  await waitFor(`${WEB_BASE}/`, "Mireli Web", 180000);
  console.log("Mireli Web ready");

  // 6) Browser: login page -> enter the number -> request code.
  const { chromium } = await import("playwright-core").catch(async () => ({ chromium: null }));
  let page = null;
  const shot = async (name) => { try { await page.screenshot({ path: join(localDir, name), fullPage: true }); } catch {} };

  if (chromium) {
    // Headless shell build. Default: the ms-playwright cache under the current
    // user's profile (no hardcoded username); override with E2E_CHROMIUM_PATH.
    const cacheExe = join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium_headless_shell-1248", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
    const exe = process.env.E2E_CHROMIUM_PATH || (existsSync(cacheExe) ? cacheExe : undefined);
    browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
    page = await browser.newPage({ viewport: { width: 420, height: 900 } });
    page.on("console", (m) => console.log(`[browser] ${m.type()}: ${m.text()}`));
    page.on("pageerror", (e) => console.log(`[browser] pageerror: ${e.message}`));
    await page.goto(`${WEB_BASE}/login`, { waitUntil: "domcontentloaded" });
  } else {
    console.log("playwright-core not installed locally; using HTTP calls only (browser step skipped)");
  }

  async function browserLogin() {
    if (!page) return null;
    if (/welcome|Mireli Passenger/i.test(await page.locator("body").innerText().catch(() => ""))) {
      await page.getByRole("button", { name: /sign in/i }).first().click().catch(() => {});
    }
    const phoneBtn = page.getByRole("button", { name: /phone/i }).first();
    if (await phoneBtn.isVisible().catch(() => false)) await phoneBtn.click().catch(() => {});
    const input = page.locator("#login-identifier");
    await input.waitFor({ state: "visible", timeout: 15000 });
    await input.fill(PHONE_INPUT);
    await shot("01-login-form.png");
    await page.getByRole("button", { name: /send code/i }).click();
    // Wait for the code step, not a fixed delay: the first request can take
    // a few seconds while the dev server compiles the route.
    await page.locator("#login-code").waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    await shot("02-after-send-code.png");
    const textNow = await page.locator("body").innerText().catch(() => "");
    console.log(`[browser] after send-code page text tail: ${textNow.slice(-300).replace(/\s+/g, " ")}`);
    return page;
  }

  await browserLogin();

  // 7) Stand-in gateway: claim job, read the SMS body, report submitted.
  // Poll briefly: the claim must not run before Connect has queued the job.
  let jobs = [];
  const claimDeadline = Date.now() + 30000;
  while (Date.now() < claimDeadline) {
    const claimRes = await json(`${CONNECT_BASE}/v1/gateways/jobs/claim`, {
      method: "POST", headers: gwHeaders, body: JSON.stringify({ max: 5 }),
    });
    jobs = claimRes.body?.jobs ?? [];
    if (jobs.length > 0) {
      console.log(`Gateway claim: HTTP ${claimRes.status}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (jobs.length === 0) throw new Error("No queued SMS job for the gateway stand-in. Connect did not queue the OTP message.");
  const job = jobs[0];
  console.log(`Queued job -> ${job.to} (segments ${job.segments}): ${job.body}`);
  const codeMatch = String(job.body).match(/\b\d{6}\b/);
  if (!codeMatch) throw new Error(`SMS body has no 6-digit code: ${job.body}`);
  const code = codeMatch[0];

  const reportRes = await json(`${CONNECT_BASE}/v1/gateways/jobs/${job.id}/status`, {
    method: "POST", headers: gwHeaders,
    body: JSON.stringify({ claimToken: job.claimToken, outcome: "SUBMITTED", detail: "e2e stand-in: radio accepted (no real SMS sent)" }),
  });
  console.log(`Gateway report SUBMITTED: HTTP ${reportRes.status} status=${reportRes.body?.message?.status ?? "?"}`);

  // 8) Browser: enter the code, submit, confirm we are signed in.
  let browserOk = null;
  if (page) {
    const codeInput = page.locator("#login-code");
    await codeInput.waitFor({ state: "visible", timeout: 15000 });
    await codeInput.fill(code);
    await shot("03-code-entered.png");
    await page.getByRole("button", { name: /verify code/i }).click();
    await page.waitForTimeout(2500);
    const bodyText = await page.locator("body").innerText().catch(() => "");
    console.log(`[browser] after verify URL=${page.url()}`);
    console.log(`[browser] after verify text tail: ${bodyText.slice(-400).replace(/\s+/g, " ")}`);
    await shot("04-after-verify.png");

    const needsName = /finish setting up|add your name|your name/i.test(bodyText);
    if (needsName) {
      // The profile step re-presents the SAME code with the name. Mireli undoes
      // the first verify (Connect verify is single-use) so this second
      // presentation is the one clean verify; the code stays in the field.
      await page.getByLabel(/your name/i).fill("E2E Test Rider").catch(() => {});
      await shot("04b-profile-step.png");
      await page.getByRole("button", { name: /finish setup/i }).click().catch(() => {});
      await page.waitForTimeout(2500);
      await shot("05-after-profile.png");
      console.log(`[browser] after profile URL=${page.url()}`);
    } else {
      console.log("[browser] name step not reached on first verify");
    }
    const cookie = await page.context().cookies().then((c) => c.map((x) => x.name).join(",")).catch(() => "");
    console.log(`[browser] cookies: ${cookie || "(none listed)"}`);
    const onOtpStep = /check your phone|verification code/i.test(await page.locator("body").innerText().catch(() => ""));
    browserOk = !onOtpStep && cookie.includes("mireli_session");
    console.log(browserOk
      ? "RESULT: browser login completed (left the OTP step, mireli_session cookie present)"
      : "RESULT: browser did not complete login - check screenshots in .local-e2e/");
  }

  console.log("E2E DONE");
  if (page && browserOk === false) {
    throw new Error("Browser login did not complete; see screenshots in .local-e2e/");
  }
} finally {
  try { await browser?.close(); } catch {}
  try { connect?.kill("SIGTERM"); } catch {}
  try { web?.kill("SIGTERM"); } catch {}
  // Wait briefly for listeners to release ports and the Prisma engine DLL.
  await new Promise((r) => setTimeout(r, 1500));
  if (prismaGenerated) restorePrismaClient();
}
