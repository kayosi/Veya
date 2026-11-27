/**
 * Times real API endpoints against a seeded database (see docs/performance.md). Local numbers on one machine:
 * they show query behaviour at scale, NOT network, device or production-infrastructure latency.
 *   E2E_DATABASE_URL=… node scripts/perf-endpoints.cjs
 */
const { execFileSync } = require("node:child_process");
const API = process.env.E2E_API ?? "http://localhost:4000";
const WEB = process.env.E2E_WEB ?? "http://localhost:3000";
const DB = process.env.E2E_DATABASE_URL;
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
const PASSWORD = "violet-lantern-orbit-42";
const N = Number(process.env.N ?? 40);

(async () => {
  const stamp = Date.now().toString(36);
  const email = `perf_${stamp}@example.com`;
  const post = (p, b, cookie) =>
    fetch(`${API}${p}`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(b),
    });
  let r = await post("/v1/auth/register", {
    email,
    password: PASSWORD,
    username: `pf${stamp}`,
    displayName: "Perf Viewer",
    ageConfirmed: true,
    acceptTerms: true,
  });
  if (r.status !== 202) throw new Error(`register ${r.status}`);
  sql(`update user_credentials set email_verified_at = now() where email = '${email}'`);
  r = await post("/v1/auth/login", { email, password: PASSWORD });
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const me = (await r.json()).user.id;
  const h = { origin: WEB, "content-type": "application/json", cookie };
  await fetch(`${API}/v1/me/profile`, {
    method: "PATCH",
    headers: h,
    body: JSON.stringify({ primaryLanguage: "en", languages: ["en"] }),
  });
  await fetch(`${API}/v1/me/onboarding/complete`, { method: "POST", headers: h, body: "{}" });
  sql(
    `insert into follows (follower_id, followee_id) select '${me}', user_id from profiles where handle like 'perf_%' limit 200 on conflict do nothing`,
  );
  const cases = [
    ["feed: latest", "/v1/posts?scope=latest&limit=20"],
    ["feed: following (200 followed)", "/v1/posts?scope=following&limit=20"],
    ["feed: active conversations", "/v1/posts?scope=active&limit=20"],
    ["discover feed", "/v1/discover/feed?limit=20"],
    ["search: common word (matches all 200k posts)", "/v1/search?q=music&type=posts"],
    ["search: rare word (matches ~1 post)", "/v1/search?q=15000&type=posts"],
    ["search: people", "/v1/search?q=perf&type=people"],
    ["meet: people discovery", "/v1/discover"],
    ["notifications", "/v1/notifications"],
  ];
  const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
  console.log(`| Endpoint | p50 ms | p95 ms | max ms | status |\n|---|---|---|---|---|`);
  for (const [name, path] of cases) {
    const t = [];
    let status = 0;
    for (let i = 0; i < N; i++) {
      const s = performance.now();
      const res = await fetch(`${API}${path}`, { headers: { origin: WEB, cookie } });
      await res.arrayBuffer();
      status = res.status;
      t.push(performance.now() - s);
    }
    t.sort((a, b) => a - b);
    console.log(
      `| ${name} | ${pct(t, 50).toFixed(0)} | ${pct(t, 95).toFixed(0)} | ${t[t.length - 1].toFixed(0)} | ${status} |`,
    );
  }
})();
