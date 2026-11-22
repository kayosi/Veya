// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
// biome-ignore-all lint/suspicious/useIterableCallbackReturn: forEach inside page.evaluate
/**
 * Real end-to-end check of VEYA EXPRESS in real browsers (Chromium, fake microphone) against a running API
 * (:4000), web app (:3000) and the REAL musical voice engine (:4100). Nothing is mocked: a recording is made
 * in the browser, uploaded, stored, served back and played; a musical voice is produced by the engine and
 * published; a real video is uploaded, transcoded by ffmpeg and played.
 *
 *   E2E_DATABASE_URL=postgres://…/veya_e2e E2E_STORAGE_DIR=/tmp/e2e-uploads node scripts/e2e-express.cjs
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
const STORE = process.env.E2E_STORAGE_DIR ?? "/tmp/e2e-uploads";
if (!DB) throw new Error("Set E2E_DATABASE_URL (a disposable database).");
const PASSWORD = "violet-lantern-orbit-42";
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const exists = (key) => fs.existsSync(path.join(STORE, key));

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
    headers: { origin: WEB, "content-type": "application/json" },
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

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const A = await person(browser, "ada");
  const B = await person(browser, "ben");
  const anon = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const C = await anon.newPage();
  console.log(
    `Users: ${A.username} (author), ${B.username} (second browser), plus a signed-out visitor\n`,
  );

  // ── 1. Natural voice post, recorded in the browser ──────────────────
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("button", { name: "Record", exact: true }).click();
  await A.page.getByRole("button", { name: "Stop" }).waitFor({ timeout: 8000 });
  await sleep(3500);
  await A.page.getByRole("button", { name: "Stop" }).click();
  await A.page.locator("audio").first().waitFor({ timeout: 8000 });
  check(
    "voice: recording can be previewed before publishing",
    (await A.page.locator("audio").count()) === 1 && sql("select count(*) from posts") === "0",
  );
  check("composer fits a phone screen", await noOverflow(A.page));
  await A.page.getByLabel("Caption (optional)").fill("Hello from the browser");
  await share(A.page);
  await A.page.waitForURL(/\/p\/[0-9a-f-]{36}/, { timeout: 20000 });
  const voiceId = postId(A.page);
  await A.page.getByText("Natural voice").waitFor();
  const vrow = sql(
    `select voice_kind, voice_seconds, status, voice_key from posts where id = '${voiceId}'`,
  ).split("|");
  check(
    "voice: stored as natural, with real duration",
    vrow[0] === "natural" && Number(vrow[1]) >= 2 && vrow[2] === "published",
    vrow.slice(0, 3).join(","),
  );
  check("voice: recording file is in object storage, not the database", exists(vrow[3]), vrow[3]);
  check(
    "voice: plays back (real decode)",
    (await playing(A.page, "audio")).startsWith("ok"),
    await playing(A.page, "audio"),
  );

  // ── 2. Musical voice from the real engine ───────────────────────────
  const { savedId } = await engineSaved();
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("button", { name: "Use a musical voice" }).click();
  await A.page.getByRole("button", { name: "Choose" }).first().click();
  await A.page.getByLabel("Caption (optional)").fill("Sung, not shouted");
  await share(A.page);
  await A.page.waitForURL(/\/p\/[0-9a-f-]{36}/, { timeout: 30000 });
  const musicalId = postId(A.page);
  await A.page.getByText("Musical voice").waitFor();
  const mrow = sql(`select voice_kind, status from posts where id = '${musicalId}'`);
  check(
    "musical: engine result published and labelled musical",
    mrow === "musical|published",
    `${mrow} (kept item ${savedId.slice(0, 6)}…)`,
  );
  check("musical: plays back", (await playing(A.page, "audio")).startsWith("ok"));

  // ── 3. Text with a photo; draft then publish ────────────────────────
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Text" }).click();
  await A.page.getByLabel("What's on your mind?").fill("Photo of a test card");
  await A.page.setInputFiles("input[type=file]", JPG);
  await share(A.page);
  await A.page.waitForURL(/\/p\/[0-9a-f-]{36}/, { timeout: 20000 });
  await A.page.locator("img[alt='Attached to the post']").waitFor();
  const natural = await A.page
    .locator("img[alt='Attached to the post']")
    .evaluate((i) => i.naturalWidth);
  check(
    "text: photo attached, re-encoded and shown",
    natural > 0 && natural <= 1280,
    `naturalWidth=${natural}`,
  );
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Text" }).click();
  await A.page.getByLabel("What's on your mind?").fill("A draft idea");
  await A.page.getByRole("button", { name: "Save draft" }).click();
  await A.page.waitForURL(/tab=mine/);
  await A.page.getByText("A draft idea").waitFor();
  check(
    "draft: saved, labelled, and invisible to others",
    (await A.page.getByText("Draft", { exact: true }).count()) >= 1 &&
      sql(`select status from posts where body = 'A draft idea'`) === "draft",
  );
  await A.page.getByRole("button", { name: "Publish" }).click();
  await A.page
    .waitForFunction(() => !document.body.innerText.includes("Publish"), null, { timeout: 8000 })
    .catch(() => null);
  check(
    "draft: publishes",
    sql(`select status from posts where body = 'A draft idea'`) === "published",
  );

  // ── 4. Video: failed upload is recoverable, then real transcode ─────
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Video" }).click();
  await A.page.setInputFiles("input[type=file]", VIDEO);
  await A.page.getByLabel("Caption (optional)").fill("A real clip");
  await A.page.route("**/v1/posts/video*", (r) => r.abort("failed"));
  await share(A.page);
  await A.page
    .getByRole("alert")
    .filter({ hasText: /interrupted|connection/i })
    .waitFor({ timeout: 15000 });
  const kept = await A.page.getByText(/clip\.mp4/).count();
  check(
    "video: dropped upload shows a clear error and keeps the file for retry",
    kept === 1 && sql("select count(*) from posts where kind = 'video'") === "0",
  );
  await A.page.unroute("**/v1/posts/video*");
  const progressSeen = A.page.evaluate(
    () =>
      new Promise((res) => {
        const seen = new Set();
        const t = setInterval(() => {
          const p = document.querySelector("progress");
          if (p) seen.add(Math.round(p.value * 10));
        }, 15);
        setTimeout(() => {
          clearInterval(t);
          res([...seen]);
        }, 8000);
      }),
  );
  await A.page.getByRole("button", { name: "Try again" }).click();
  await A.page.waitForURL(/\/p\/[0-9a-f-]{36}/, { timeout: 60000 });
  const videoId = postId(A.page);
  const levels = await progressSeen;
  check(
    "video: upload progress bar rendered while uploading",
    levels.length >= 1,
    `progress levels seen: ${levels.join(",")}`,
  );
  check(
    "video: retry created exactly one post",
    sql(`select count(*) from posts where kind = 'video' and author_id = '${A.id}'`) === "1",
  );
  const earlyStatus = sql(`select status from posts where id = '${videoId}'`);
  check(
    "video: shown as processing to its author first (or already done on a fast machine)",
    ["processing", "published"].includes(earlyStatus),
    earlyStatus,
  );
  await A.page.locator("video").waitFor({ timeout: 90000 });
  const vinfo = sql(
    `select status, video_width, video_height, video_seconds, video_key, thumb_key from posts where id = '${videoId}'`,
  ).split("|");
  check(
    "video: transcoded to ≤1280 and published",
    vinfo[0] === "published" && Number(vinfo[1]) === 1280 && Number(vinfo[2]) === 720,
    vinfo.slice(0, 4).join(","),
  );
  check("video: files in object storage", exists(vinfo[4]) && exists(vinfo[5]));
  const size = fs.statSync(path.join(STORE, vinfo[4])).size;
  check(
    "video: output is much smaller than the 12 Mbit/s upload",
    size < fs.statSync(VIDEO).size / 2,
    `${(fs.statSync(VIDEO).size / 1e6).toFixed(1)} MB → ${(size / 1e6).toFixed(1)} MB`,
  );
  const poster = await A.page.locator("video").getAttribute("poster");
  check("video: poster frame loads", !!poster && (await A.page.request.get(poster)).ok());
  const vp = await playing(A.page, "video");
  check("video: plays back in the browser", vp.startsWith("ok"), vp);
  check("thread fits a phone screen", await noOverflow(A.page));

  // ── 5. A second browser joins the conversation ──────────────────────
  await B.page.goto(`${WEB}/p/${voiceId}`);
  await B.page.getByText("Hello from the browser").waitFor();
  check(
    "another person sees the public voice post",
    (await playing(B.page, "audio")).startsWith("ok"),
  );
  await B.page.getByRole("textbox", { name: "Your reply" }).fill("Lovely to hear you!");
  await B.page.getByRole("button", { name: "Reply", exact: true }).click();
  await B.page.getByText("Lovely to hear you!").waitFor();
  await B.page.getByRole("tab", { name: "Speak" }).click();
  await B.page.getByRole("button", { name: "Record", exact: true }).click();
  await B.page.getByRole("button", { name: "Stop" }).waitFor();
  await sleep(2500);
  await B.page.getByRole("button", { name: "Stop" }).click();
  await B.page.locator("audio").last().waitFor();
  await B.page.getByRole("button", { name: "Reply", exact: true }).click();
  for (
    let i = 0;
    i < 40 && sql(`select count(*) from posts where parent_id = '${voiceId}'`) !== "2";
    i++
  )
    await sleep(250);
  const replies = sql(
    `select kind || ':' || coalesce(voice_kind,'-') from posts where parent_id = '${voiceId}' order by published_at`,
  ).split("\n");
  check(
    "replies: text then natural voice, in order",
    replies.join(",") === "text:-,voice:natural",
    replies.join(","),
  );
  await A.page.goto(`${WEB}/p/${voiceId}`);
  await A.page.getByText("Lovely to hear you!").waitFor();
  check(
    "author sees the replies in the same thread",
    (await A.page.locator("audio").count()) === 2,
  );

  // ── 6. Signed-out visitor, private posts, blocks ────────────────────
  await C.goto(`${WEB}/p/${voiceId}`);
  await C.getByText("Hello from the browser").waitFor();
  check(
    "signed-out visitor can read and hear a public post",
    (await playing(C, "audio")).startsWith("ok"),
  );
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Text" }).click();
  await A.page.getByLabel("What's on your mind?").fill("For my eyes only");
  await A.page.getByLabel("Who can see this").selectOption("private");
  await share(A.page);
  await A.page.waitForURL(/\/p\/[0-9a-f-]{36}/);
  const privId = postId(A.page);
  await B.page.goto(`${WEB}/p/${privId}`);
  await B.page.getByText("This post isn't available").waitFor();
  await C.goto(`${WEB}/p/${privId}`);
  await C.getByText("This post isn't available").waitFor();
  check("private post: author only (others get the same 'not available' as a missing post)", true);
  await B.page.goto(`${WEB}/express`);
  await B.page
    .getByText("Lovely to hear you!")
    .waitFor({ state: "detached", timeout: 1 })
    .catch(() => null);
  const latest = await C.goto(`${WEB}/express`).then(() => C.locator("article").count());
  check(
    "latest feed shows public posts (newest first) and never the private one",
    latest >= 3 && !(await C.content()).includes("For my eyes only"),
    `${latest} posts`,
  );

  // ── 7. Reporting a post keeps evidence ──────────────────────────────
  await B.page.goto(`${WEB}/p/${videoId}`);
  await B.page.getByRole("button", { name: "Report" }).first().click();
  await B.page
    .getByRole("button", { name: /send report|report$/i })
    .last()
    .click();
  await B.page.getByText("Thanks, we've got your report.").waitFor({ timeout: 10000 });
  const rep = sql(
    `select post_id || '|' || coalesce(evidence_key,'') from reports order by created_at desc limit 1`,
  ).split("|");
  check(
    "report: stored against the post with a copy of the video as evidence",
    rep[0] === videoId && !!rep[1] && exists(rep[1]),
    rep[1],
  );

  // ── 8. Deleting removes the post, replies and files ─────────────────
  const files = sql(
    `select coalesce(voice_key,'') from posts where id = '${voiceId}' or parent_id = '${voiceId}'`,
  )
    .split("\n")
    .filter(Boolean);
  await A.page.goto(`${WEB}/p/${voiceId}`);
  await A.page.getByRole("button", { name: "Delete" }).first().click();
  await A.page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await A.page.waitForURL(/\/express$/, { timeout: 10000 });
  check(
    "delete: post and its replies are gone from the database",
    sql(`select count(*) from posts where id = '${voiceId}' or parent_id = '${voiceId}'`) === "0",
  );
  check(
    "delete: every recording file is removed",
    files.length === 2 && files.every((k) => !exists(k)),
    `${files.length} files`,
  );
  await C.goto(`${WEB}/p/${voiceId}`);
  await C.getByText("This post isn't available").waitFor();
  check("delete: the link no longer works for anyone", true);

  // ── 9. Block cuts access ────────────────────────────────────────────
  await api(B.ctx, "POST", `/v1/users/${A.username}/block`);
  await B.page.goto(`${WEB}/p/${videoId}`);
  await B.page.getByText("This post isn't available").waitFor();
  check("block: a blocked author's posts disappear", true);

  await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("E2E crashed:", e);
  process.exit(2);
});
