import { createPrivateKey, createSign, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";

/**
 * Web Push without payloads ("tickle" pushes).
 *
 * The push service is told only THAT something happened, never WHAT: the message body is empty, so no
 * message, name or voice data ever reaches Google/Apple/Mozilla/Microsoft. The service worker shows a
 * generic line and opens the notification center, which loads the details from VEYA over the signed-in
 * session. That also means no per-device encryption keys need to be stored.
 *
 * It is OFF unless the operator sets VAPID keys. It has been unit-tested against a fake push service
 * (headers, token signature, dead-endpoint cleanup) but NOT against a real one in this build.
 */
const b64u = (b: Buffer) => b.toString("base64url");

/** Only the push services browsers actually use. Stops a client from making the server call arbitrary URLs. */
const HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/,
];
export function allowedEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" && !u.username && !u.password && HOSTS.some((r) => r.test(u.hostname))
    );
  } catch {
    return false;
  }
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const j = privateKey.export({ format: "jwk" });
  const pub = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(pub.x as string, "base64url"),
    Buffer.from(pub.y as string, "base64url"),
  ]);
  return { publicKey: b64u(raw), privateKey: j.d as string };
}

/** The `Authorization` value for one push-service origin (RFC 8292). */
export function vapidAuthorization(
  audience: string,
  keys: { publicKey: string; privateKey: string },
  subject: string,
  now = Date.now(),
): string {
  const pub = Buffer.from(keys.publicKey, "base64url");
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: keys.privateKey,
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(
    Buffer.from(
      JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }),
    ),
  );
  const sig = createSign("SHA256")
    .update(`${head}.${body}`)
    .sign({ key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${keys.publicKey}`;
}

type Fetch = (url: string, init: RequestInit) => Promise<{ status: number }>;
export const MAX_SUBSCRIPTIONS_PER_USER = 5;

export function createPushService(ctx: Pick<AppContext, "db" | "env" | "log">) {
  const { db, env, log } = ctx;
  let doFetch: Fetch = (url, init) => fetch(url, init);
  const keys =
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
      ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
      : null;

  const config = () => ({ enabled: keys !== null, publicKey: keys?.publicKey ?? null });

  async function subscribe(userId: string, endpoint: string): Promise<boolean> {
    if (!keys || !allowedEndpoint(endpoint)) return false;
    // Keep the newest few per person; re-subscribing the same endpoint just refreshes it.
    await db.execute(sql`
      insert into push_subscriptions (user_id, endpoint) values (${userId}, ${endpoint})
      on conflict (endpoint) do update set user_id = excluded.user_id, failures = 0, updated_at = now()`);
    await db.execute(sql`
      delete from push_subscriptions where user_id = ${userId} and id not in (
        select id from push_subscriptions where user_id = ${userId} order by updated_at desc limit ${MAX_SUBSCRIPTIONS_PER_USER})`);
    return true;
  }
  async function unsubscribe(userId: string, endpoint: string): Promise<void> {
    await db.execute(
      sql`delete from push_subscriptions where user_id = ${userId} and endpoint = ${endpoint}`,
    );
  }

  /** Sends one empty push to each of the person's devices. Never throws. Returns how many were accepted. */
  async function send(userId: string): Promise<number> {
    if (!keys) return 0;
    try {
      const subs = await db.execute<{ id: string; endpoint: string }>(
        sql`select id, endpoint from push_subscriptions where user_id = ${userId}`,
      );
      let ok = 0;
      for (const s of subs.rows) {
        if (!allowedEndpoint(s.endpoint)) {
          await db.execute(sql`delete from push_subscriptions where id = ${s.id}`);
          continue;
        }
        try {
          const res = await doFetch(s.endpoint, {
            method: "POST",
            headers: {
              authorization: vapidAuthorization(
                new URL(s.endpoint).origin,
                keys,
                env.VAPID_SUBJECT,
              ),
              ttl: "3600",
              urgency: "normal",
              "content-length": "0",
            },
          });
          if (res.status === 404 || res.status === 410) {
            await db.execute(sql`delete from push_subscriptions where id = ${s.id}`);
          } else if (res.status >= 200 && res.status < 300) {
            ok++;
            await db.execute(
              sql`update push_subscriptions set last_success_at = now(), failures = 0 where id = ${s.id}`,
            );
          } else {
            await db.execute(
              sql`update push_subscriptions set failures = failures + 1 where id = ${s.id}`,
            );
          }
        } catch (e) {
          log.warn({ err: String(e) }, "push delivery failed");
          await db.execute(
            sql`update push_subscriptions set failures = failures + 1 where id = ${s.id}`,
          );
        }
      }
      // A device that has failed repeatedly is gone.
      await db.execute(
        sql`delete from push_subscriptions where user_id = ${userId} and failures >= 5`,
      );
      return ok;
    } catch (e) {
      log.warn({ err: String(e) }, "push failed");
      return 0;
    }
  }

  return {
    config,
    subscribe,
    unsubscribe,
    send,
    /** Tests replace the network call; production uses the real `fetch`. */
    setFetch(f: Fetch) {
      doFetch = f;
    },
  };
}
export type PushService = ReturnType<typeof createPushService>;

const pushes = new WeakMap<object, PushService>();
export function pushFor(ctx: AppContext): PushService {
  let s = pushes.get(ctx);
  if (!s) {
    s = createPushService(ctx);
    pushes.set(ctx, s);
  }
  return s;
}
