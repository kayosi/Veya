// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
/**
 * Real end-to-end check of VEYA communities, moderation, notifications and prompts in real browsers (390 px wide)
 * against a running API (:4000), web app (:3000) and the REAL voice engine (:4100). Nothing is mocked.
 *
 *   E2E_DATABASE_URL=postgres://…/veya_e2e node scripts/e2e-communities.cjs
 *
 * Push delivery is NOT covered: it needs a real push service and VAPID keys (see docs/notifications.md).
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
const TMP = fs.mkdtempSync("/tmp/veya-e2e-comm-");
const SHORT = path.join(TMP, "short.wav");
execFileSync("ffmpeg", [
  "-v",
  "error",
  "-y",
  "-f",
  "lavfi",
  "-i",
  "sine=frequency=220:duration=6",
  "-ar",
  "24000",
  "-ac",
  "1",
  SHORT,
]);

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
  return { ctx, page, username, id: r.json.user.id, tag };
}
const noOverflow = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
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
  return (
    await must(
      await fetch(`${ENGINE}/v1/recordings/${rec.id}/results/${res.resultId}/save`, {
        method: "POST",
      }),
      "save",
    )
  ).savedId;
}
const bellBadge = async (page) => {
  const t = await page
    .getByRole("link", { name: /^Notifications/ })
    .first()
    .getAttribute("aria-label");
  const m = /(\d+) unread/.exec(t ?? "");
  return m ? Number(m[1]) : 0;
};

const STAMP = Date.now().toString(36);
const NAME = `Philosophy ${STAMP}`;
const SLUG = `philosophy-${STAMP}`;
(async () => {
  const browser = await chromium.launch();
  const A = await person(browser, "ada"); // owner
  const B = await person(browser, "ben"); // member
  const C = await person(browser, "cy"); // outsider, then requester
  console.log(`Users: ${A.username} (owner), ${B.username} (member), ${C.username} (outsider)\n`);

  // 1. Create a community from a starter in the real UI.
  await A.page.goto(`${WEB}/communities/new`);
  await A.page.getByRole("button", { name: "Philosophy", exact: true }).click();
  await A.page.getByLabel("Name").fill(NAME);
  await A.page.getByLabel("Web address").fill(SLUG);
  await A.page.getByRole("button", { name: "Create", exact: true }).click();
  await A.page.waitForURL(`**/c/${SLUG}`);
  check(
    "create: a conversation space is created from a starter",
    sql(`select kind from communities where slug='${SLUG}'`) === "space",
  );
  check(
    "create: the creator is the one active owner",
    sql(
      `select count(*) from community_members m join communities c on c.id=m.community_id where c.slug='${SLUG}' and m.role='owner' and m.status='active'`,
    ) === "1",
  );

  // 2. Join, then post a discussion that mentions the owner.
  await B.page.goto(`${WEB}/c/${SLUG}`);
  await B.page.getByRole("button", { name: "Join", exact: true }).click();
  await B.page.getByRole("link", { name: "Start a discussion" }).waitFor();
  check(
    "join: a public community is joined immediately",
    sql(
      `select status from community_members m join communities c on c.id=m.community_id where c.slug='${SLUG}' and m.user_id='${B.id}'`,
    ) === "active",
  );
  await B.page.getByRole("link", { name: "Start a discussion" }).click();
  await B.page.getByRole("tab", { name: "Text" }).click();
  await B.page
    .getByLabel("What's on your mind?")
    .fill(`Is knowing the same as believing, @${A.username}?`);
  const shown = await B.page.getByLabel("Who can see this").count();
  check("composer: community mode hides the personal audience choice", shown === 0);
  check(
    "composer: community mode has no video tab",
    (await B.page.getByRole("tab", { name: "Video" }).count()) === 0,
  );
  await B.page.getByRole("button", { name: "Share", exact: true }).click();
  await B.page.waitForURL(/\/p\//);
  const textPost = /\/p\/([0-9a-f-]{36})/.exec(B.page.url())?.[1];
  check(
    "discussion: stored as a community post, not a personal one",
    sql(`select audience||':'||(community_id is not null) from posts where id='${textPost}'`) ===
      "community:true",
  );

  // 3. A real musical voice discussion via the real engine.
  const savedId = await engineSaved();
  const vp = await api(B.ctx, "POST", "/v1/posts/voice-import", {
    savedId,
    clientId: crypto.randomUUID(),
    caption: "A musical thought",
    community: SLUG,
  });
  check(
    "voice discussion: a real musical post is published into the community",
    vp.status === 201 && vp.json.post.voice?.kind === "musical",
    `status ${vp.status}`,
  );
  const voicePost = vp.json?.post?.id;

  // 4. Outsiders never see community posts in public feeds; members do see them in the community.
  const pub = await api(C.ctx, "GET", "/v1/posts?scope=latest");
  check(
    "privacy: community posts are absent from the public latest feed",
    !JSON.stringify(pub.json).includes(textPost),
  );
  await A.page.goto(`${WEB}/c/${SLUG}`);
  await A.page.getByText("Is knowing the same as believing").first().waitFor();
  check("discussions: the owner sees the discussion in the community", true);

  // 5. Notifications: the mention reached the owner; the bell, the centre, read state.
  await A.page.goto(`${WEB}/express`);
  await A.page.getByRole("link", { name: /^Notifications, \d+ unread/ }).waitFor();
  check("bell: shows unread notifications for the owner", (await bellBadge(A.page)) >= 1);
  check(
    "notifications: a mention was recorded for the owner",
    sql(`select count(*) from notifications where user_id='${A.id}' and kind='mention'`) === "1",
  );
  await A.page.getByRole("link", { name: /^Notifications/ }).click();
  await A.page
    .getByText(/mentioned you/)
    .first()
    .waitFor();
  check("notification centre: lists the mention in plain words", true);
  check("notification centre: no horizontal overflow", await noOverflow(A.page));
  await A.page.getByRole("button", { name: "Mark all as read" }).click();
  await A.page.waitForFunction(() => !document.querySelector('a[aria-label*="unread"]'));
  check(
    "mark all read: the bell clears and the server agrees",
    sql(`select count(*) from notifications where user_id='${A.id}' and read_at is null`) === "0",
  );

  // 6. Authorization: a plain member cannot moderate; a non-member gets nothing.
  const memberTry = await api(B.ctx, "POST", `/v1/communities/${SLUG}/posts/${textPost}/remove`, {
    reason: "nope",
  });
  const outsiderTry = await api(C.ctx, "POST", `/v1/communities/${SLUG}/posts/${textPost}/remove`, {
    reason: "nope",
  });
  const outsiderLog = await api(C.ctx, "GET", `/v1/communities/${SLUG}/moderation-log`);
  check(
    "moderation: a plain member is refused (403)",
    memberTry.status === 403,
    `got ${memberTry.status}`,
  );
  check(
    "moderation: a non-member cannot act at all (404)",
    outsiderTry.status === 404,
    `got ${outsiderTry.status}`,
  );
  check(
    "moderation: a non-member cannot read the log (403)",
    outsiderLog.status === 403,
    `got ${outsiderLog.status}`,
  );
  const otherUnread = await api(
    B.ctx,
    "POST",
    `/v1/notifications/${sql(`select id from notifications where user_id='${A.id}' limit 1`)}/read`,
  );
  check(
    "notifications: one person cannot mark another's notification as read",
    otherUnread.status === 404,
    `got ${otherUnread.status}`,
  );

  // 7. The owner removes a post in the UI with a reason; it is logged without content.
  await A.page.goto(`${WEB}/c/${SLUG}`);
  const card = A.page.locator("article", { hasText: "A musical thought" }).first();
  await card.getByRole("button", { name: "Remove (moderator)" }).click();
  await A.page.getByLabel(/Reason/).fill("Off topic");
  await A.page.getByRole("button", { name: "Remove post" }).click();
  await A.page.waitForFunction(() => !document.body.innerText.includes("A musical thought"));
  check(
    "moderation: the post disappears from the community",
    sql(`select count(*) from posts where id='${voicePost}'`) === "0",
  );
  check(
    "moderation: the action is in the log with a reason and no post content",
    sql(
      `select count(*) from community_mod_log l join communities c on c.id=l.community_id where c.slug='${SLUG}' and l.action='remove_post' and l.note like '%Off topic%' and l.note not like '%musical thought%'`,
    ) === "1",
  );

  // 8. Private community: card only for outsiders; request → approve in the UI.
  const priv = `private-${STAMP}`;
  const mk = await api(A.ctx, "POST", "/v1/communities", {
    slug: priv,
    name: `Private ${STAMP}`,
    description: "",
    access: "private",
    kind: "community",
    topics: [],
    rules: [],
  });
  check("private: created", mk.status === 201, `status ${mk.status}`);
  await C.page.goto(`${WEB}/c/${priv}`);
  await C.page.getByText("This community is private").waitFor();
  check(
    "private: an outsider sees only the card and an ask-to-join button",
    (await C.page.getByRole("button", { name: "Ask to join" }).count()) === 1,
  );
  const list = await api(C.ctx, "GET", "/v1/communities?scope=discover");
  check("private: not listed in discovery", !JSON.stringify(list.json).includes(priv));
  await C.page.getByRole("button", { name: "Ask to join" }).click();
  await C.page.getByText("Request sent").first().waitFor();
  await A.page.goto(`${WEB}/c/${priv}`);
  await A.page.getByRole("tab", { name: "Moderation" }).click();
  await A.page.getByRole("button", { name: "Approve" }).click();
  await A.page.getByText("No requests waiting").waitFor();
  check(
    "private: the owner approves the request and the person becomes a member",
    sql(
      `select status from community_members m join communities c on c.id=m.community_id where c.slug='${priv}' and m.user_id='${C.id}'`,
    ) === "active",
  );
  check(
    "notifications: the approved person was told",
    sql(
      `select count(*) from notifications where user_id='${C.id}' and kind='community_approved'`,
    ) === "1",
  );

  // 9. Prompts: the daily prompt is shown, answering tags the post.
  await C.page.goto(`${WEB}/express`);
  await C.page.getByText("Today's conversation").waitFor();
  check(
    "prompts: today's prompt and the weekly musical challenge are shown",
    (await C.page.getByText("This week's musical challenge").count()) === 1,
  );
  await C.page.getByRole("link", { name: "Answer", exact: true }).click();
  await C.page.getByRole("tab", { name: "Text" }).click();
  await C.page.getByLabel("What's on your mind?").fill("Small kindnesses, mostly.");
  await C.page.getByRole("button", { name: "Share", exact: true }).click();
  await C.page.waitForURL(/\/p\//);
  const ans = /\/p\/([0-9a-f-]{36})/.exec(C.page.url())?.[1];
  check(
    "prompts: an answer is tagged #dailytopic automatically",
    sql(`select count(*) from post_tags where post_id='${ans}' and tag='dailytopic'`) === "1",
  );
  const today = await api(C.ctx, "GET", "/v1/prompts/today");
  check("prompts: the answer count updates", today.json.daily.answers >= 1);

  // 10. Preferences: switching mentions off stops that notification.
  await api(A.ctx, "PATCH", "/v1/me/preferences", { notifyMentions: false });
  const before = sql(
    `select count(*) from notifications where user_id='${A.id}' and kind='mention'`,
  );
  await api(B.ctx, "POST", "/v1/posts", {
    body: `again @${A.username}`,
    audience: "public",
    clientId: crypto.randomUUID(),
  });
  check(
    "preferences: a switched-off kind creates no notification",
    before === sql(`select count(*) from notifications where user_id='${A.id}' and kind='mention'`),
  );
  check(
    "push: honestly off without keys",
    (await api(A.ctx, "GET", "/v1/push/config")).json.enabled === false,
  );

  // 11. Layout at 390 px.
  for (const u of [
    "/communities",
    "/communities/new",
    `/c/${SLUG}`,
    "/notifications",
    "/explore",
    "/express",
    "/express/new?prompt=weekly",
    `/express/new?community=${SLUG}`,
  ]) {
    await B.page.goto(`${WEB}${u}`);
    await B.page.waitForLoadState("networkidle");
    check(
      `layout: no horizontal overflow at 390 px on ${u.replace(STAMP, ":id")}`,
      await noOverflow(B.page),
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
