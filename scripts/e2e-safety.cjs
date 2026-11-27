// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
/**
 * Real end-to-end check of VEYA trust and safety in a real browser (390 px wide) against a running API (:4000)
 * and web app (:3000). Also asserts the Content-Security-Policy is delivered and that no page logs a CSP violation.
 *   E2E_DATABASE_URL=postgres://…/veya_e2e node scripts/e2e-safety.cjs
 */
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");

const WEB = process.env.E2E_WEB ?? "http://localhost:3000";
const API = process.env.E2E_API ?? "http://localhost:4000";
const DB = process.env.E2E_DATABASE_URL;
if (!DB) throw new Error("Set E2E_DATABASE_URL (a disposable database).");
const PASSWORD = "violet-lantern-orbit-42";
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const cspProblems = [];

async function api(ctx, method, p, body) {
  const res = await ctx.request.fetch(`${API}${p}`, {
    method,
    headers:
      body === undefined ? { origin: WEB } : { origin: WEB, "content-type": "application/json" },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status(), json: text ? JSON.parse(text) : null };
}
async function person(browser, tag) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const username = `${tag}_${stamp}`;
  const email = `${username}@example.com`;
  let r = await api(ctx, "POST", "/v1/auth/register", {
    email,
    password: PASSWORD,
    username,
    displayName: `${tag.toUpperCase()} ${stamp}`,
    ageConfirmed: true,
    acceptTerms: true,
  });
  if (r.status !== 202) throw new Error(`register ${r.status}`);
  sql(`update user_credentials set email_verified_at = now() where email = '${email}'`);
  r = await api(ctx, "POST", "/v1/auth/login", { email, password: PASSWORD });
  if (r.status !== 200) throw new Error(`login ${r.status}`);
  await api(ctx, "PATCH", "/v1/me/profile", { primaryLanguage: "en", languages: ["en"] });
  await api(ctx, "POST", "/v1/me/onboarding/complete", {});
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`   [${tag} pageerror] ${e.message}`));
  page.on("console", (m) => {
    if (/content security policy|refused to (load|execute|apply)/i.test(m.text()))
      cspProblems.push(`${tag}: ${m.text()}`);
  });
  return { ctx, page, username, email, id: r.json.user.id, tag };
}
const noOverflow = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const grant = (u, role) => sql(`update users set staff_role='${role}' where id='${u.id}'`);

(async () => {
  const browser = await chromium.launch();
  const A = await person(browser, "ana");
  const B = await person(browser, "ben");
  const M = await person(browser, "mod");
  const M2 = await person(browser, "mod");
  grant(M, "moderator");
  grant(M2, "moderator");

  // CSP is delivered with a nonce, and the page still runs.
  const resp = await A.page.goto(`${WEB}/`);
  const csp = resp.headers()["content-security-policy"] ?? "";
  check(
    "CSP header delivered with a nonce, no unsafe-inline script",
    /script-src[^;]*'nonce-/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp),
  );

  // Mute from the profile (real UI).
  await A.page.goto(`${WEB}/u/${B.username}`);
  await A.page.getByRole("button", { name: /^Mute / }).click();
  await A.page.getByText(/Muted\./).waitFor({ timeout: 8000 });
  let m = await api(A.ctx, "GET", "/v1/me/mutes");
  check(
    "Mute button mutes the person",
    m.json.items.some((x) => x.username === B.username),
  );
  check("profile has no horizontal overflow at 390 px", await noOverflow(A.page));
  await A.page.goto(`${WEB}/settings/standing`);
  await A.page.getByText("Muted people").waitFor({ timeout: 8000 });
  await A.page.getByRole("button", { name: "Unmute" }).click();
  await A.page.getByText("You haven't muted anyone.").waitFor({ timeout: 8000 });
  m = await api(A.ctx, "GET", "/v1/me/mutes");
  check("Unmute from the standing page works", m.json.items.length === 0);

  // Report, then non-staff cannot reach the console.
  const rep = await api(A.ctx, "POST", "/v1/reports", {
    target: "user",
    id: B.username,
    reason: "harassment",
    details: "Repeated unwanted messages.",
  });
  check("report is accepted", rep.status === 201, String(rep.status));
  await A.page.goto(`${WEB}/staff`);
  await A.page.getByText("Page not found").waitFor({ timeout: 8000 });
  check(
    "non-staff sees nothing at /staff",
    (await api(A.ctx, "GET", "/v1/staff/reports")).status === 404,
  );

  // Moderator reviews and restricts through the real UI.
  await M.page.goto(`${WEB}/staff`);
  await M.page.getByRole("heading", { name: "Moderation" }).waitFor({ timeout: 8000 });
  await M.page
    .locator("li", { hasText: `@${B.username}` })
    .getByRole("button", { name: "Review" })
    .click();
  await M.page.getByText("Repeated unwanted messages.").waitFor({ timeout: 8000 });
  await M.page.getByLabel("Decision").selectOption("restrict");
  await M.page.getByLabel("What to restrict").selectOption("messaging");
  await M.page
    .getByLabel(/Reason shown to the person/)
    .fill("Repeated unwanted messages to another member.");
  check("staff console fits 390 px", await noOverflow(M.page));
  await M.page.getByRole("button", { name: "Record decision" }).click();
  await M.page.getByRole("heading", { name: "Moderation" }).waitFor();
  await M.page.waitForFunction((u) => !document.body.innerText.includes(`@${u}`), B.username, {
    timeout: 8000,
  });
  check(
    "restriction recorded and queue updated",
    sql(`select count(*) from moderation_actions where kind='restrict'`) >= "1",
  );

  // The restricted person sees it and appeals in the UI.
  await B.page.goto(`${WEB}/settings/standing`);
  await B.page.getByText(/Restriction: sending messages/).waitFor({ timeout: 8000 });
  check(
    "person sees the decision in plain words, without staff notes",
    !(await B.page.content()).includes("staff note"),
  );
  await B.page.getByRole("button", { name: "Appeal this decision" }).click();
  await B.page.getByRole("textbox").fill("I did not mean to bother anyone, please look again.");
  await B.page.getByRole("button", { name: "Send appeal" }).click();
  await B.page.getByText(/waiting for review/).waitFor({ timeout: 8000 });
  check("appeal submitted and shown as waiting", true);

  // Four-eyes: the original moderator cannot decide; another can.
  const list = await api(M.ctx, "GET", "/v1/staff/appeals");
  const ap = list.json.items[0];
  const own = await api(M.ctx, "POST", `/v1/staff/appeals/${ap.id}/decide`, {
    decision: "overturn",
    note: "Trying to review my own decision",
  });
  check(
    "moderator cannot decide an appeal of their own action",
    own.status >= 400 && own.status < 500,
    String(own.status),
  );
  await M2.page.goto(`${WEB}/staff`);
  await M2.page.getByRole("tab", { name: "Appeals" }).click();
  await M2.page.getByText(/please look again/).waitFor({ timeout: 8000 });
  await M2.page.getByLabel(/Note shown to the person/).fill("Reviewed, restriction lifted.");
  await M2.page.getByRole("button", { name: "Overturn" }).click();
  await M2.page.getByText("No open appeals").waitFor({ timeout: 8000 });
  await B.page.reload();
  await B.page.getByText(/the decision was reversed/).waitFor({ timeout: 8000 });
  check("overturned appeal reverses the restriction for the person", true);

  // Suspension: login refused with a pointer to /appeal; appeal with credentials.
  const rep2 = await api(M2.ctx, "POST", "/v1/reports", {
    target: "user",
    id: B.username,
    reason: "impersonation",
    details: "Pretends to be someone else.",
  });
  const q = await api(M.ctx, "GET", "/v1/staff/reports");
  const rid = q.json.items.find((i) => i.targetUsername === B.username)?.id;
  const susp = await api(M.ctx, "POST", `/v1/staff/reports/${rid}/resolve`, {
    outcome: "suspend",
    days: 3,
    publicReason: "Impersonating another person.",
  });
  check(
    "moderator can suspend",
    susp.status === 200,
    `${susp.status} ${JSON.stringify(susp.json)?.slice(0, 200)} rep2=${rep2.status}`,
  );
  check(
    "suspension revokes the person's session",
    (await api(B.ctx, "GET", "/v1/me")).status === 401,
  );
  const fresh = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const lp = await fresh.newPage();
  lp.on("console", (mm) => {
    if (/content security policy|refused to (load|execute|apply)/i.test(mm.text()))
      cspProblems.push(`login: ${mm.text()}`);
  });
  await lp.goto(`${WEB}/login`);
  await lp.getByLabel("Email").fill(B.email);
  await lp.getByLabel("Password").fill(PASSWORD);
  await lp.getByRole("button", { name: /^Sign in$/ }).click();
  await lp.getByRole("link", { name: "Appeal this decision" }).waitFor({ timeout: 8000 });
  check("suspended login shows a link to appeal", true);
  await lp.getByRole("link", { name: "Appeal this decision" }).click();
  await lp.getByLabel("Email").fill(B.email);
  await lp.getByLabel("Password").fill(PASSWORD);
  await lp
    .getByRole("textbox")
    .last()
    .fill("I was not impersonating anyone, this is my own account.");
  await lp.getByRole("button", { name: "Send appeal" }).click();
  await lp.getByRole("heading", { name: "Appeal sent" }).waitFor({ timeout: 8000 });
  check("suspended person can appeal with credentials; /appeal fits 390 px", await noOverflow(lp));

  check(
    "no Content-Security-Policy violations logged in any page",
    cspProblems.length === 0,
    cspProblems.slice(0, 3).join(" | "),
  );
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
