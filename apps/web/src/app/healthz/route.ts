// Liveness for the hosting platform. No dependencies, no cookies, never cached.
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json(
    { status: "ok", service: "veya-web" },
    { headers: { "cache-control": "no-store" } },
  );
}
