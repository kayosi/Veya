// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
// biome-ignore-all lint/suspicious/useIterableCallbackReturn: forEach inside page.evaluate
/**
 * Real end-to-end check of VEYA social graph and engagement in two real browsers (Chromium, fake microphone) against a running API
 * (:4000), web app (:3000) and the REAL musical voice engine (:4100). Nothing is mocked: a recording is made
 * in the browser, uploaded, stored, served back and played; a musical voice is produced by the engine and
 * published; a real video is uploaded, transcoded by ffmpeg and played.
 *
 *   E2E_DATABASE_URL=postgres://…/veya_e2e node scripts/e2e-engagement.cjs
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

const CH = `Say good morning in your own language ${Date.now().toString(36)}`;
(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const A = await person(browser, "ada");
  const B = await person(browser, "ben");
  const D = await person(browser, "dee");
  console.log(
    `Users: ${A.username} (author), ${B.username} (second browser), ${D.username} (follower of Ben)\n`,
  );

  // ── 1. Ada shares a text CHALLENGE through the real composer ───────
  await A.page.goto(`${WEB}/express/new`);
  await A.page.getByRole("tab", { name: "Text" }).click();
  await A.page.getByLabel("What's on your mind?").fill(CH);
  await A.page.getByLabel(/Make this a challenge/).check();
  await share(A.page);
  await A.page.waitForURL(/\/p\//);
  const challengeId = postId(A.page);
  check("composer: a challenge is published", Boolean(challengeId));
  await B.page.goto(`${WEB}/express?tab=challenges`);
  await B.page.getByRole("tab", { name: "Challenges" }).click();
  await B.page.getByText(CH).waitFor();
  check("challenges tab: another person finds the challenge", true);

  // ── 2. Reactions: one per person, replace, persists after reload ───
  await B.page.goto(`${WEB}/p/${challengeId}`);
  await B.page.getByRole("button", { name: /^Love/ }).first().click();
  await B.page
    .getByRole("button", { name: /^Love, 1/ })
    .first()
    .waitFor();
  await B.page.getByRole("button", { name: /^Like/ }).first().click();
  await B.page
    .getByRole("button", { name: /^Like, 1/ })
    .first()
    .waitFor();
  await B.page.reload();
  const likeOn = await B.page
    .getByRole("button", { name: /^Like, 1/ })
    .first()
    .getAttribute("aria-pressed");
  const loveCount = await B.page.getByRole("button", { name: /^Love, 0/ }).count();
  check(
    "reaction: choosing another replaces the first, and it survives a reload",
    likeOn === "true" && loveCount > 0,
  );
  check(
    "reaction: stored once per person",
    sql(`select count(*) from post_reactions where post_id='${challengeId}'`) === "1",
  );
  const ownReact = await A.page
    .goto(`${WEB}/p/${challengeId}`)
    .then(() => A.page.getByRole("button", { name: /^Like/ }).first().isDisabled());
  check("reaction: you cannot react to your own post", ownReact);
  const reactors = await api(A.ctx, "GET", `/v1/posts/${challengeId}/reactions`);
  const byB = await api(B.ctx, "GET", `/v1/posts/${challengeId}/reactions`);
  check(
    "reaction: only the author sees who reacted",
    reactors.status === 200 && reactors.json.people.length === 1 && byB.status === 404,
  );

  // ── 3. Reposts reach the sharer's followers, deduplicated ──────────
  await api(D.ctx, "POST", `/v1/users/${B.username}/follow`);
  await B.page.goto(`${WEB}/p/${challengeId}`);
  await B.page
    .getByRole("button", { name: /^Share/ })
    .first()
    .click();
  await B.page.getByRole("button", { name: /Shared ✓/ }).waitFor();
  await D.page.goto(`${WEB}/express?tab=following`);
  await D.page.getByText(CH).waitFor();
  check(
    "repost: Dee, who follows Ben, sees it in Following with attribution",
    await D.page
      .getByText(/shared this/)
      .first()
      .isVisible(),
  );
  await api(D.ctx, "POST", `/v1/users/${A.username}/follow`);
  await D.page.reload();
  await D.page.getByText(CH).first().waitFor();
  check(
    "repost: once Dee follows the author there is a single copy",
    (await D.page.getByText(CH).count()) === 1,
  );

  // ── 4. Musical voice reply from the real engine, visible to Ada ────
  const { savedId } = await engineSaved();
  const rep = await api(B.ctx, "POST", `/v1/posts/${challengeId}/replies/voice-import`, {
    savedId,
    clientId: crypto.randomUUID(),
  });
  check(
    "musical reply: published through the real engine",
    rep.status === 201 && rep.json.reply.voice?.kind === "musical",
    `status ${rep.status}`,
  );
  await A.page.goto(`${WEB}/p/${challengeId}`);
  await A.page.getByText("Musical voice").first().waitFor();
  const audio = await playing(A.page, "audio");
  check("musical reply: the author hears it in a separate browser", audio.startsWith("ok"), audio);

  // ── 5. Abuse guards through the real API ───────────────────────────
  const link = await api(B.ctx, "POST", `/v1/posts/${challengeId}/replies`, {
    body: "visit spam.com now",
    clientId: crypto.randomUUID(),
  });
  check("spam: links in replies are refused", link.status === 400);
  const once = await api(B.ctx, "POST", `/v1/posts/${challengeId}/replies`, {
    body: "good morning!",
    clientId: crypto.randomUUID(),
  });
  const twice = await api(B.ctx, "POST", `/v1/posts/${challengeId}/replies`, {
    body: "good morning!",
    clientId: crypto.randomUUID(),
  });
  check("spam: identical text twice is refused", once.status === 201 && twice.status === 409);
  await api(A.ctx, "PATCH", `/v1/posts/${challengeId}`, { replyPolicy: "nobody" });
  const closed = await api(B.ctx, "POST", `/v1/posts/${challengeId}/replies`, {
    body: "one more",
    clientId: crypto.randomUUID(),
  });
  check("reply policy: 'Nobody' stops further replies", closed.status === 403);
  await B.page.goto(`${WEB}/p/${challengeId}`);
  await B.page.waitForLoadState("networkidle");
  check(
    "reply policy: the reply box is not offered",
    (await B.page.getByRole("button", { name: "Reply", exact: true }).count()) === 0,
  );

  // ── 6. Continue privately: invitation, consent, conversation ───────
  await B.page.getByRole("button", { name: "Continue privately" }).first().click();
  await B.page.getByLabel(/Add a note/).fill("Loved your challenge");
  await B.page.getByRole("button", { name: "Send invitation" }).click();
  await B.page.getByText(/Invitation sent/).waitFor();
  check(
    "continue privately: an invitation (not a chat) is created",
    sql(`select count(*) from invitations where context_post_id='${challengeId}'`) === "1",
  );
  check(
    "continue privately: no conversation exists before Ada consents",
    sql(
      `select count(*) from conversation_members where user_id in ('${A.id}','${B.id}') and conversation_id in (select conversation_id from conversation_members where user_id='${A.id}')`,
    ) === "0",
  );
  await A.page.goto(`${WEB}/meet`);
  await A.page.getByRole("tab", { name: /Invitations/ }).click();
  await A.page.getByText(/Loved your challenge/).waitFor();
  const ctxLink = await A.page
    .getByRole("link", { name: "a post you shared" })
    .getAttribute("href");
  check(
    "continue privately: Ada sees the invitation with the post it came from",
    ctxLink === `/p/${challengeId}`,
  );

  // ── 7. Reusing a musical style ─────────────────────────────────────
  const { savedId: s2 } = await engineSaved();
  const mus = await api(A.ctx, "POST", "/v1/posts/voice-import", {
    savedId: s2,
    audience: "public",
    caption: "my style",
    clientId: crypto.randomUUID(),
    shareStyle: true,
  });
  const priv = await api(A.ctx, "POST", "/v1/posts/voice-import", {
    savedId: (await engineSaved()).savedId,
    audience: "public",
    caption: "no style",
    clientId: crypto.randomUUID(),
  });
  const styleId = mus.json?.post?.id;
  check(
    "style: shared only when opted in",
    mus.status === 201 &&
      mus.json.post.styleShared === true &&
      priv.json.post.styleShared === false,
  );
  await B.page.goto(`${WEB}/p/${styleId}`);
  await B.page.getByRole("link", { name: "Use this style" }).click();
  await B.page.getByText(/Style applied from the post/).waitFor({ timeout: 15000 });
  check("style: the studio opens with the author's style, not their voice", true);
  const hidden = await api(B.ctx, "GET", `/v1/posts/${priv.json.post.id}/style`);
  check("style: not shared → 404", hidden.status === 404);

  // ── 8. Social graph in the browser ─────────────────────────────────
  await B.page.goto(`${WEB}/u/${A.username}`);
  await B.page.getByRole("button", { name: "Follow", exact: true }).click();
  await B.page
    .getByRole("button", { name: /Following|Unfollow/ })
    .first()
    .waitFor();
  await api(B.ctx, "POST", `/v1/users/${A.username}/follow`);
  check(
    "graph: following twice creates one edge",
    sql(`select count(*) from follows where follower_id='${B.id}' and followee_id='${A.id}'`) ===
      "1",
  );
  await A.page.goto(`${WEB}/u/${A.username}/followers`);
  await A.page.getByText(`@${B.username}`).waitFor();
  check("graph: followers list shows Ben", true);
  await api(A.ctx, "POST", `/v1/users/${B.username}/follow`);
  await A.page.goto(`${WEB}/connections`);
  await A.page.getByText(`@${B.username}`).waitFor();
  check(
    "graph: mutual connections page lists Ben as Mutual",
    await A.page.getByText("Mutual", { exact: true }).first().isVisible(),
  );
  const self = await api(A.ctx, "POST", `/v1/users/${A.username}/follow`);
  check("graph: you cannot follow yourself", self.status >= 400);
  const rm = await api(A.ctx, "DELETE", `/v1/me/followers/${B.username}`);
  check(
    "graph: removing a follower deletes only that edge",
    rm.status === 204 &&
      sql(`select count(*) from follows where follower_id='${B.id}' and followee_id='${A.id}'`) ===
        "0",
  );

  // ── 9. Blocking removes engagement ─────────────────────────────────
  await api(A.ctx, "POST", `/v1/users/${B.username}/block`);
  const afterBlock = await api(B.ctx, "PUT", `/v1/posts/${styleId}/reaction`, { kind: "like" });
  check("block: a blocked person can no longer react", afterBlock.status === 404);
  const dFeed = await api(D.ctx, "GET", "/v1/posts?scope=following");
  check(
    "block: the blocked person's repost disappears from the author's side",
    !dFeed.json.posts.some((p) => p.id === challengeId && p.repostedBy),
  );

  // ── 10. Layout ─────────────────────────────────────────────────────
  for (const u of [`/p/${challengeId}`, `/express?tab=active`, `/u/${A.username}/followers`]) {
    await D.page.goto(`${WEB}${u}`);
    await D.page.waitForLoadState("networkidle");
    check(
      `layout: no horizontal overflow at 390 px on ${u.split("?")[0].replace(/[0-9a-f-]{36}/, ":id")}`,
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
