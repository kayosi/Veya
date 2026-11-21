// biome-ignore-all lint/performance/useDomNodeTextContent: these are Playwright locators, not DOM nodes
// biome-ignore-all lint/suspicious/useIterableCallbackReturn: forEach inside page.evaluate
/**
 * Real end-to-end check of VEYA TALK with TWO SEPARATE BROWSERS (Chromium, fake microphone) against a
 * running API (:4000) and web app (:3000). Nothing here is mocked: audio must actually cross a WebRTC
 * connection between the two browsers.
 *
 *   E2E_DATABASE_URL=postgres://…/veya_e2e node scripts/e2e-calls.cjs
 *
 * It needs: Playwright with Chromium, psql, ffmpeg, and root for iptables (the media-blackout step; it is
 * skipped if iptables is unavailable). Run only against a disposable database.
 */
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const WEB = process.env.E2E_WEB ?? "http://localhost:3000";
const API = process.env.E2E_API ?? "http://localhost:4000";
const DB = process.env.E2E_DATABASE_URL;
if (!DB) throw new Error("Set E2E_DATABASE_URL (a disposable database).");
const PASSWORD = "violet-lantern-orbit-42";
const sql = (q) => execFileSync("psql", [DB, "-At", "-c", q], { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

const MIC = "/tmp/veya-e2e-mic.wav";
if (!fs.existsSync(MIC))
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=120",
    "-ar",
    "48000",
    "-ac",
    "1",
    MIC,
  ]);
const ARGS = [
  "--use-fake-device-for-media-stream",
  `--use-file-for-fake-audio-capture=${MIC}`,
  "--autoplay-policy=no-user-gesture-required",
  "--disable-features=WebRtcHideLocalIpsWithMdns",
];
const INIT = () => {
  window.__pcs = [];
  window.__sockets = [];
  const PC = window.RTCPeerConnection;
  window.RTCPeerConnection = (...a) => {
    const pc = new PC(...a);
    window.__pcs.push(pc);
    return pc;
  };
  window.RTCPeerConnection.prototype = PC.prototype;
  const WS = window.WebSocket;
  window.WebSocket = (...a) => {
    const s = new WS(...a);
    window.__sockets.push(s);
    return s;
  };
  window.WebSocket.prototype = WS.prototype;
  Object.assign(window.WebSocket, { OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3 });
};

async function api(ctx, method, path, body) {
  const res = await ctx.request.fetch(`${API}${path}`, {
    method,
    headers: { origin: WEB, "content-type": "application/json" },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status(), json: text ? JSON.parse(text) : null };
}

async function newPerson(browser, tag, { denyMic = false } = {}) {
  const ctx = await browser.newContext({ permissions: ["microphone"] });
  await ctx.addInitScript(INIT);
  // Headless Chromium cannot show a permission prompt (it answers NotSupportedError, not what a real user
  // who clicks "Block" produces). So denial is simulated by rejecting exactly as browsers do on "Block".
  if (denyMic)
    await ctx.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
    });
  const stamp = Date.now().toString(36);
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
  await api(ctx, "PATCH", "/v1/me/preferences", { whoCanMessage: "everyone" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`   [${tag} pageerror] ${e.message}`));
  return { ctx, page, username, id: r.json.user.id, tag };
}

const panel = (p, phase) => p.page.locator(`[data-testid=call-panel][data-phase=${phase}]`);
const phaseOf = (p) =>
  p.page
    .locator("[data-testid=call-panel]")
    .getAttribute("data-phase", { timeout: 500 })
    .catch(() => "none");
const stats = (p) =>
  p.page.evaluate(async () => {
    const pc = window.__pcs.at(-1);
    if (!pc) return null;
    const rep = await pc.getStats();
    const o = {};
    const cands = {};
    rep.forEach((x) => {
      if (x.type === "local-candidate" || x.type === "remote-candidate") cands[x.id] = x;
    });
    rep.forEach((x) => {
      if (x.type === "inbound-rtp" && x.kind === "audio")
        Object.assign(o, {
          bytes: x.bytesReceived,
          packets: x.packetsReceived,
          lost: x.packetsLost,
          jitter: x.jitter,
          energy: x.totalAudioEnergy,
        });
      if (x.type === "outbound-rtp" && x.kind === "audio") o.sent = x.bytesSent;
      if (x.type === "candidate-pair" && x.nominated && x.state === "succeeded") {
        o.rtt = x.currentRoundTripTime;
        o.pair = `${cands[x.localCandidateId]?.candidateType}/${cands[x.remoteCandidateId]?.candidateType} ${cands[x.localCandidateId]?.protocol}`;
      }
    });
    o.ice = pc.iceConnectionState;
    return o;
  });
const flow = async (p, ms = 2500) => {
  const a = await stats(p);
  await sleep(ms);
  const b = await stats(p);
  return {
    dBytes: (b?.bytes ?? 0) - (a?.bytes ?? 0),
    dEnergy: (b?.energy ?? 0) - (a?.energy ?? 0),
    b,
  };
};
const waitPhase = async (p, phase, timeout = 15000) => {
  const t0 = Date.now();
  try {
    await panel(p, phase).waitFor({ timeout });
    return Date.now() - t0;
  } catch {
    return -1;
  }
};
const lastCall = () =>
  sql(
    "select status || ':' || coalesce(end_reason,'') || ':' || coalesce(extract(epoch from (ended_at - connected_at))::int::text,'') from calls order by created_at desc limit 1",
  );

async function startCallFrom(caller, callee) {
  await caller.page.getByTestId("start-call").click();
  const ring = await waitPhase(callee, "incoming", 8000);
  return ring;
}

(async () => {
  const browser = await chromium.launch({ args: [...ARGS, "--use-fake-ui-for-media-stream"] });
  const A = await newPerson(browser, "ada");
  const B = await newPerson(browser, "ben");
  const C = await newPerson(browser, "cy");
  console.log(
    `Users: ${A.username}, ${B.username} (two separate browser contexts), ${C.username} (outsider)\n`,
  );

  // ── Messaging between two real browsers ──────────────────────────
  await A.page.goto(`${WEB}/talk`);
  await A.page.getByRole("button", { name: "New chat" }).click();
  await A.page.getByLabel("Username").fill(B.username);
  await A.page.getByRole("button", { name: "Open chat" }).click();
  await A.page.waitForURL(/\/talk\/[0-9a-f-]{36}/);
  const convUrl = A.page.url();
  await B.page.goto(convUrl);
  await B.page.getByRole("log").waitFor();
  await A.page.getByRole("textbox", { name: "Message" }).fill("Hello Ben, live from Ada");
  await A.page.getByRole("button", { name: "Send", exact: true }).click();
  const gotLive = await B.page
    .getByText("Hello Ben, live from Ada")
    .waitFor({ timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  check("text message arrives in the other browser without reloading", gotLive);
  await B.page.getByRole("textbox", { name: "Message" }).fill("Hi Ada!");
  await B.page.getByRole("button", { name: "Send", exact: true }).click();
  check(
    "reply arrives back",
    await A.page
      .getByText("Hi Ada!")
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false),
  );
  check(
    "read receipt reaches the sender",
    await A.page
      .getByText("Read", { exact: true })
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false),
  );

  // ── Outsider cannot open the conversation ────────────────────────
  await C.page.goto(convUrl);
  check(
    "an outsider's browser cannot open the conversation",
    await C.page
      .getByText("This conversation isn't available")
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false),
  );

  // ── Call 1: connect, media, mute, quality, signaling drop, blackout ──
  await B.page.goto(convUrl);
  await B.page.getByRole("log").waitFor();
  const tStart = Date.now();
  const ring = await startCallFrom(A, B);
  check("callee's browser rings", ring >= 0, `${ring} ms`);
  check(
    "caller sees 'Calling…'",
    (await panel(A, "outgoing").count()) === 1 ||
      (await A.page.getByTestId("call-status").innerText()).length > 0,
  );
  await B.page.getByTestId("call-accept").click();
  const ca = await waitPhase(A, "connected", 20000);
  const cb = await waitPhase(B, "connected", 20000);
  check(
    "both browsers reach 'connected'",
    ca >= 0 && cb >= 0,
    `ring→connected ≈ ${Date.now() - tStart} ms total from click`,
  );
  await sleep(1500);
  const fa = await flow(A);
  const fb = await flow(B);
  check(
    "audio is flowing A→B (inbound bytes grow at B)",
    fb.dBytes > 2000 && fb.dEnergy > 0,
    `B received +${fb.dBytes} B, audio energy +${fb.dEnergy.toFixed(4)} in 2.5 s`,
  );
  check(
    "audio is flowing B→A (inbound bytes grow at A)",
    fa.dBytes > 2000 && fa.dEnergy > 0,
    `A received +${fa.dBytes} B, audio energy +${fa.dEnergy.toFixed(4)} in 2.5 s`,
  );
  console.log(
    `   path: ${fb.b?.pair}  rtt=${fb.b?.rtt}s  jitter=${fb.b?.jitter}s  lost=${fb.b?.lost}`,
  );
  const rem = await B.page.evaluate(() => {
    const a = document.querySelector("[data-testid=remote-audio]");
    return { has: !!a?.srcObject, paused: a?.paused };
  });
  check(
    "remote stream is attached to a playing <audio> element",
    rem.has && !rem.paused,
    JSON.stringify(rem),
  );
  await sleep(2500);
  check(
    "quality indicator shows a measured value",
    ["good", "fair", "poor"].includes(
      await A.page.getByTestId("call-quality").getAttribute("data-quality"),
    ),
    await A.page.getByTestId("call-quality").getAttribute("data-quality"),
  );

  // mute
  await A.page.getByTestId("call-mute").click();
  await sleep(800);
  const muted = await flow(B, 2500);
  await A.page.getByTestId("call-mute").click();
  await sleep(800);
  const unmuted = await flow(B, 2500);
  check(
    "muting silences what the other person hears (audio energy ≈ 0), unmuting restores it",
    muted.dEnergy < unmuted.dEnergy * 0.05 && unmuted.dEnergy > 0,
    `muted +${muted.dEnergy.toExponential(2)} vs unmuted +${unmuted.dEnergy.toFixed(4)}`,
  );

  // signaling socket dropped mid-call
  const socketsBefore = await B.page.evaluate(() => window.__sockets.length);
  await B.page.evaluate(() => window.__sockets.forEach((s) => s.close()));
  await sleep(300);
  const during = await flow(B, 1500);
  const reopened = await B.page
    .waitForFunction(
      (n) => window.__sockets.length > n && window.__sockets.at(-1).readyState === 1,
      socketsBefore,
      { timeout: 10000 },
    )
    .then(() => true)
    .catch(() => false);
  check(
    "call media keeps flowing while the signaling socket is down",
    during.dBytes > 1000 && (await phaseOf(B)) === "connected",
    `+${during.dBytes} B`,
  );
  check("the browser re-opens the signaling socket by itself", reopened);

  // media path blackout
  let blackout = "skipped";
  try {
    execFileSync("iptables", ["-I", "INPUT", "-p", "udp", "!", "--sport", "53", "-j", "DROP"]);
    blackout = "applied";
  } catch (e) {
    console.log("   iptables unavailable:", e.message);
  }
  if (blackout === "applied") {
    const t0 = Date.now();
    let sawReconnecting = -1;
    while (Date.now() - t0 < 25000) {
      if ((await phaseOf(A)) === "reconnecting" || (await phaseOf(B)) === "reconnecting") {
        sawReconnecting = Date.now() - t0;
        break;
      }
      await sleep(500);
    }
    const stillUp = await lastCall();
    check(
      "a UDP media blackout is shown to the user as 'Reconnecting…' (not silently ignored)",
      sawReconnecting >= 0,
      `after ${sawReconnecting} ms`,
    );
    await sleep(3000);
    execFileSync("iptables", ["-D", "INPUT", "-p", "udp", "!", "--sport", "53", "-j", "DROP"]);
    const t1 = Date.now();
    const backA = await waitPhase(A, "connected", 40000);
    const backB = await waitPhase(B, "connected", 40000);
    const rec = await flow(B, 2500);
    check(
      "after the network returns, the call recovers on its own and audio flows again",
      backA >= 0 && backB >= 0 && rec.dBytes > 2000,
      `reconnected ≈ ${Date.now() - t1} ms after restore; +${rec.dBytes} B; DB: ${stillUp}`,
    );
  }

  // hang up
  await sleep(1500);
  await A.page.getByTestId("call-hangup").click();
  check(
    "hang-up ends the call in the other browser too",
    (await waitPhase(B, "ended", 8000)) >= 0,
    await B.page
      .getByTestId("call-status")
      .innerText()
      .catch(() => ""),
  );
  const rowDone = await lastCall();
  check(
    "call history records a completed call with a duration",
    /^ended:completed:\d+$/.test(rowDone) && Number(rowDone.split(":")[2]) >= 8,
    rowDone,
  );
  await A.page.getByTestId("call-dismiss").click();
  await B.page.getByTestId("call-dismiss").click();

  // ── Decline ──────────────────────────────────────────────────────
  await startCallFrom(A, B);
  await B.page.getByTestId("call-decline").click();
  check(
    "decline is shown to the caller",
    await A.page
      .getByTestId("call-status")
      .getByText(/couldn't take the call/)
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false),
  );
  check("decline is recorded", (await lastCall()).startsWith("ended:declined"), await lastCall());
  await A.page.getByTestId("call-dismiss").click();

  // ── Cancel while ringing → missed for the callee ─────────────────
  await startCallFrom(A, B);
  await A.page.getByTestId("call-hangup").click();
  check(
    "caller cancelling stops the ring on the callee's browser",
    await B.page
      .getByTestId("call-status")
      .getByText(/stopped calling/)
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false),
  );
  check(
    "a cancelled ring appears as a missed call for the callee",
    await B.page.evaluate(async (api) => {
      const r = await fetch(`${api}/v1/calls`, { credentials: "include" });
      return (await r.json()).calls[0]?.missed;
    }, API),
  );
  await B.page.getByTestId("call-dismiss").click();
  await A.page
    .getByTestId("call-dismiss")
    .click({ timeout: 3000 })
    .catch(() => {});

  // ── Reload mid-call ends it for the other person ─────────────────
  await startCallFrom(A, B);
  await B.page.getByTestId("call-accept").click();
  await waitPhase(A, "connected", 20000);
  await B.page.reload();
  const endedByReload = await waitPhase(A, "ended", 10000);
  check(
    "reloading one browser mid-call ends the call for the other (no dead line)",
    endedByReload >= 0,
    `${await lastCall()} after ${endedByReload} ms`,
  );
  await A.page.getByTestId("call-dismiss").click();

  // ── Hard drop (browser killed): server grace period ends it as 'network' ─────
  await B.page.goto(convUrl);
  await B.page.getByRole("log").waitFor();
  await startCallFrom(A, B);
  await B.page.getByTestId("call-accept").click();
  await waitPhase(A, "connected", 20000);
  const t0 = Date.now();
  await B.ctx.close({ reason: "simulate crash" }); // no clean goodbye
  const gone = await waitPhase(A, "ended", 70000);
  const last = await lastCall();
  check(
    "a browser that vanishes mid-call ends the call for the other side",
    gone >= 0,
    `${last}; A noticed after ${Date.now() - t0} ms`,
  );

  // ── Microphone permission denied ─────────────────────────────────
  const D = await newPerson(browser, "dee", { denyMic: true });
  const E = await newPerson(browser, "eli");
  await D.page.goto(`${WEB}/talk`);
  await D.page.getByRole("button", { name: "New chat" }).click();
  await D.page.getByLabel("Username").fill(E.username);
  await D.page.getByRole("button", { name: "Open chat" }).click();
  await D.page.waitForURL(/\/talk\/[0-9a-f-]{36}/);
  const dUrl = D.page.url();
  await E.page.goto(dUrl);
  await E.page.getByRole("log").waitFor();
  await D.page.getByRole("textbox", { name: "Message" }).fill("denial test hello");
  await D.page.getByRole("button", { name: "Send", exact: true }).click();
  await E.page
    .getByText("denial test hello")
    .waitFor({ timeout: 8000 })
    .catch(async (err) => {
      await E.page.screenshot({ path: "/tmp/e2e-E.png" });
      await D.page.screenshot({ path: "/tmp/e2e-D.png" });
      throw err;
    });
  await E.page.getByRole("textbox", { name: "Message" }).fill("denial test reply");
  await E.page.getByRole("button", { name: "Send", exact: true }).click();
  await D.page.getByText("denial test reply").waitFor();
  const callsBefore = Number(sql("select count(*) from calls"));
  await D.page.getByTestId("start-call").click();
  const deniedOk = await D.page
    .getByTestId("call-status")
    .getByText(/Microphone access is blocked/)
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check(
    "caller who denies the microphone gets a clear message",
    deniedOk,
    deniedOk
      ? ""
      : `saw: ${await D.page
          .getByTestId("call-panel")
          .innerText()
          .catch(() => "(no panel)")}`,
  );
  check(
    "…and no call is created (the other person's phone never rings)",
    Number(sql("select count(*) from calls")) === callsBefore &&
      (await panel(E, "incoming").count()) === 0,
  );
  await D.page.getByTestId("call-dismiss").click();
  await E.page.getByTestId("start-call").click();
  await panel(D, "incoming").waitFor({ timeout: 8000 });
  await D.page.getByTestId("call-accept").click();
  check(
    "callee who denies the microphone sees why",
    await D.page
      .getByTestId("call-status")
      .getByText(/Microphone access is blocked/)
      .waitFor({ timeout: 8000 })
      .then(() => true)
      .catch(() => false),
  );
  check(
    "…and the caller is told the call was declined",
    await E.page
      .getByTestId("call-status")
      .getByText(/couldn't take the call/)
      .waitFor({ timeout: 8000 })
      .then(() => true)
      .catch(() => false),
  );

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  try {
    execFileSync("iptables", ["-D", "INPUT", "-p", "udp", "!", "--sport", "53", "-j", "DROP"]);
  } catch {}
  console.error("E2E crashed:", e);
  process.exit(2);
});
