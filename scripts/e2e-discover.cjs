// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
// biome-ignore-all lint/suspicious/useIterableCallbackReturn: forEach inside page.evaluate
/**
 * Real end-to-end check of VEYA feed and discovery in two real browsers (Chromium, fake microphone) against a running API
 * (:4000), web app (:3000) and the REAL musical voice engine (:4100). Nothing is mocked: a musical voice is produced by the
 * engine, published, found through the feed and search, and played in a real browser.
 *
 *   E2E_DATABASE_URL=postgres://…/veya_e2e node scripts/e2e-discover.cjs
 *
 * Needs Playwright + Chromium, psql, ffmpeg. Run only against a disposable database.
 */
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const WEB = process.env.E2E_WEB ?? "http://localhost:3000";
const API = process.env.E2E_API ?? "http://localhost:4000";
const ENGINE = process.env.E2E_ENGINE ?? "http://localhost:4100";
const DB = process.env.E2E_DATABASE_URL;
if (!DB) throw new Error("Set E2E_DATABASE_URL (a disposable database).");
const PASSWORD = "violet-lantern-orbit-42";
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

const TMP = fs.mkdtempSync("/tmp/veya-e2e-express-");
const MIC = path.join(TMP, "mic.wav");
const ff = (...a) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
ff("-f", "lavfi", "-i", "sine=frequency=220:duration=60", "-ar", "48000", "-ac", "1", MIC);
const SHORT = path.join(TMP, "short.wav");
ff("-f", "lavfi", "-i", "sine=frequency=220:duration=6", "-ar", "24000", "-ac", "1", SHORT);
const JPG = path.join(TMP, "photo.jpg");
ff("-f", "lavfi", "-i", "testsrc=size=1600x1000:duration=1", "-frames:v", "1", JPG);
// ~1080p, high bitrate: big enough that the upload takes several progress events.
const VIDEO = path.join(TMP, "clip.mp4");
ff(
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=1920x1080:rate=30:duration=12",
  "-f",
  "lavfi",
  "-i",
  "sine=frequency=330:duration=12",
  "-c:v",
  "libx264",
  "-preset",
  "ultrafast",
  "-b:v",
  "12M",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  VIDEO,
);

const ARGS = [
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
  `--use-file-for-fake-audio-capture=${MIC}`,
  "--autoplay-policy=no-user-gesture-required",
];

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
  const ctx = await browser.newContext({
    permissions: ["microphone"],
    viewport: { width: 390, height: 844 },
  });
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
  return { ctx, page, username, id: r.json.user.id, tag };
}
const postId = (page) => /\/p\/([0-9a-f-]{36})/.exec(page.url())?.[1];
const noOverflow = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const share = (page) => page.getByRole("button", { name: "Share", exact: true }).click();
const playing = (page, sel) =>
  page.evaluate(async (s) => {
    const el = document.querySelector(s);
    if (!el) return "missing";
    el.muted = true;
    await el.play().catch(() => null);
    await new Promise((r) => setTimeout(r, 1200));
    return el.currentTime > 0.3 && Number.isFinite(el.duration)
      ? `ok ${el.duration.toFixed(1)}s`
      : `stuck t=${el.currentTime} d=${el.duration} err=${el.error?.code}`;
  }, sel);

/** Makes a musical result in the REAL engine (upload → process → keep) and returns its saved id. */
async function engineSaved() {
  const must = async (res, what) => {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`engine ${what}: ${res.status} ${JSON.stringify(body)}`);
    return body;
  };
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(SHORT)], { type: "audio/wav" }), "rec.wav");
  const rec = await must(
    await fetch(`${ENGINE}/v1/recordings`, { method: "POST", body: form }),
    "upload",
  );
  const res = await must(
    await fetch(`${ENGINE}/v1/recordings/${rec.id}/process`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "melodic", params: {} }),
    }),
    "process",
  );
  const saved = await must(
    await fetch(`${ENGINE}/v1/recordings/${rec.id}/results/${res.resultId}/save`, {
      method: "POST",
    }),
    "save",
  );
  return { savedId: saved.savedId, recId: rec.id };
}

const TAG = `jazz${Date.now().toString(36)}`;
const WORD = `zephyrquill${Date.now().toString(36)}`;
(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const A = await person(browser, "ada");
  const B = await person(browser, "ben");
  const D = await person(browser, "dee");
  console.log(
    `Users: ${A.username} (author), ${B.username} (author), ${D.username} (brand-new viewer)\n`,
  );

  // 1. Two authors share posts with the same hashtag (a topic needs several people).
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Text" }).click();
  await A.page.getByLabel("What's on your mind?").fill(`Anyone else into #${TAG}? ${WORD}`);
  await share(A.page);
  await A.page.waitForURL(/\/p\//);
  const textId = postId(A.page);
  check("composer: a text post with a hashtag is published", Boolean(textId));
  check(
    "hashtags: stored normalised, once",
    sql(`select count(*) from post_tags where post_id='${textId}' and tag='${TAG}'`) === "1",
  );
  const { savedId } = await engineSaved();
  const vp = await api(B.ctx, "POST", "/v1/posts/voice-import", {
    savedId,
    clientId: crypto.randomUUID(),
    caption: `My first musical post #${TAG}`,
  });
  check(
    "musical post: published through the real engine",
    vp.status === 201 && vp.json.post.voice?.kind === "musical",
    `status ${vp.status}`,
  );
  const voiceId = vp.json?.post?.id;

  // 2. A brand-new person with no follows and no interests: honest cold start, real content.
  await D.page.goto(`${WEB}/express`);
  await D.page.getByText(`Anyone else into`).first().waitFor();
  check("for you: a new person with no follows still sees real posts", true);
  check(
    "for you: each post says why it is shown",
    (await D.page.locator("[class*=why]").count()) > 0,
  );
  check(
    "cold start: the page admits it knows nothing about the person yet",
    (await D.page.getByText(/interests/i).count()) > 0,
  );

  // 3. Hashtag link opens the topic page with both authors.
  await D.page
    .getByRole("link", { name: `#${TAG}` })
    .first()
    .click();
  await D.page.waitForURL(new RegExp(`/t/${TAG}`));
  await D.page.getByText(`Anyone else into`).first().waitFor();
  await D.page.getByText("My first musical post").first().waitFor();
  check("hashtag: the link opens the topic page with posts from both people", true);
  await D.page.getByRole("button", { name: "Video" }).click();
  await D.page
    .getByText(/Nothing tagged|Nothing here|nothing/i)
    .first()
    .waitFor();
  check("topic page: the kind filter narrows to an honest empty state", true);
  await D.page.getByRole("button", { name: "Musical" }).click();
  await D.page.getByText("My first musical post").first().waitFor();
  check("topic page: the musical filter shows only the musical post", true);

  // 4. Search finds a person, a topic and a post.
  await D.page.goto(`${WEB}/explore?q=${encodeURIComponent(A.username)}`);
  await D.page
    .getByRole("link", { name: new RegExp(`@${A.username}`) })
    .first()
    .waitFor();
  check("search: finds a person by username", true);
  await D.page.goto(`${WEB}/explore?q=${TAG}`);
  await D.page
    .getByRole("link", { name: new RegExp(`#${TAG}`) })
    .first()
    .waitFor();
  check("search: finds a topic by hashtag", true);
  await D.page.goto(`${WEB}/explore?q=${WORD}`);
  await D.page.getByText(WORD).first().waitFor();
  check("search: finds a post by its words", true);
  await D.page.goto(`${WEB}/explore?q=qqqqnotathing`);
  await D.page.getByText(/Nothing found/).waitFor();
  check("search: an empty result is explained", true);

  // 5. Trending topics (two authors) and new voices on the public Explore page.
  await D.page.goto(`${WEB}/explore`);
  await D.page
    .getByRole("link", { name: new RegExp(`#${TAG}`) })
    .first()
    .waitFor();
  check("explore: a topic used by two people is trending", true);
  await D.page
    .getByRole("link", { name: new RegExp(`@${B.username}`) })
    .first()
    .waitFor();
  check("explore: new voices lists real new people, not invented ones", true);

  // 6. Privacy: hidden-from-discovery and blocked people.
  await api(B.ctx, "PATCH", "/v1/me/preferences", { discoveryVisibility: "hidden" });
  const find = await api(D.ctx, "GET", `/v1/search?q=${B.username.slice(0, 6)}&type=people`);
  check(
    "search: a person hidden from discovery is not found by partial name",
    !find.json.people.some((p) => p.username === B.username),
  );
  await api(A.ctx, "POST", `/v1/users/${D.username}/block`);
  const blocked = await api(D.ctx, "GET", `/v1/search?q=${WORD}&type=posts`);
  check(
    "search: a blocked person no longer finds the blocker's posts",
    !blocked.json.posts.some((p) => p.id === textId),
  );
  await api(A.ctx, "DELETE", `/v1/users/${D.username}/block`);

  // 7. Analytics: playing a musical post in a real browser is counted, once, as a count only.
  await D.page.goto(`${WEB}/p/${voiceId}`);
  await D.page.locator("audio").first().waitFor({ state: "attached" });
  const audio = await playing(D.page, "audio");
  check("playback: the musical post plays in a real browser", audio.startsWith("ok"), audio);
  await D.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await D.page.waitForTimeout(500);
  await D.page.evaluate(() =>
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }),
  );
  await D.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await D.page.waitForTimeout(1500);
  const plays = sql(
    `select coalesce(sum(plays),0) from post_stats_daily where post_id='${voiceId}'`,
  );
  check("analytics: the play was counted", Number(plays) >= 1, `plays=${plays}`);
  const cols = sql(
    `select string_agg(column_name, ',') from information_schema.columns where table_name='post_stats_daily'`,
  );
  check(
    "analytics: stored as aggregate counts with no person or device columns",
    !/user|ip|agent|device/.test(cols),
    cols,
  );
  await B.page.goto(`${WEB}/insights`);
  await B.page.getByText("Musical voice").first().waitFor();
  check("insights: the author sees counts for their own post", true);
  const other = await api(D.ctx, "GET", "/v1/me/insights");
  check(
    "insights: only the author's own posts are included",
    !other.json.posts.some((p) => p.postId === voiceId),
  );

  // 8. Opt-out: nothing is recorded for a person who asked not to be counted.
  await api(D.ctx, "PATCH", "/v1/me/preferences", { analyticsOptOut: true });
  const before = sql(
    `select coalesce(sum(impressions),0) from post_stats_daily where post_id='${textId}'`,
  );
  await api(D.ctx, "POST", "/v1/events", { events: [{ type: "impression", postId: textId }] });
  const after = sql(
    `select coalesce(sum(impressions),0) from post_stats_daily where post_id='${textId}'`,
  );
  check("opt-out: events from a person who opted out are not recorded", before === after);

  // 9. Layout.
  for (const u of ["/explore", `/t/${TAG}`, "/insights", "/express"]) {
    await D.page.goto(`${WEB}${u}`);
    await D.page.waitForLoadState("networkidle");
    check(
      `layout: no horizontal overflow at 390 px on ${u.replace(TAG, ":tag")}`,
      await noOverflow(D.page),
    );
  }

  await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("E2E crashed:", e);
  process.exit(2);
});
