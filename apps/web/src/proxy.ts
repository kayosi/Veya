import { type NextRequest, NextResponse } from "next/server";

/**
 * Content-Security-Policy with a per-request nonce (Next.js reads the nonce from the request header and
 * applies it to its own scripts). Scripts run only if they carry the nonce; `strict-dynamic` lets those
 * trusted scripts load their chunks. Pages are therefore rendered per request (see the root layout).
 */
export function buildCsp(nonce: string, dev: boolean, origins: { api: string; engine: string }) {
  const api = origins.api;
  const engine = origins.engine;
  const ws = api.replace(/^http/, "ws");
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Components set a few inline style attributes (widths, progress); CSS itself ships as files.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${api} ${engine}`,
    `media-src 'self' blob: ${api} ${engine}`,
    "font-src 'self'",
    `connect-src 'self' ${api} ${ws} ${engine}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

const origin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
};

export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce, process.env.NODE_ENV !== "production", {
    api: origin(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"),
    engine: origin(process.env.NEXT_PUBLIC_VOICE_ENGINE_URL ?? "http://localhost:4100"),
  });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|sw.js).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
