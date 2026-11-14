import { type ApiErrorBody, apiErrorSchema, type ErrorCode } from "@veya/shared";
import type { z } from "zod";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(
  /\/$/,
  "",
);

/** Everything that can go wrong calling the API, in one shape the UI can switch on. */
export class ApiClientError extends Error {
  readonly kind: "network" | "timeout" | "api" | "invalid-response";
  readonly code: ErrorCode | undefined;
  readonly status: number | undefined;
  readonly requestId: string | undefined;

  constructor(
    kind: ApiClientError["kind"],
    message: string,
    extra: { code?: ErrorCode; status?: number; requestId?: string } = {},
  ) {
    super(message);
    this.name = "ApiClientError";
    this.kind = kind;
    this.code = extra.code;
    this.status = extra.status;
    this.requestId = extra.requestId;
  }
}

export interface ApiGetOptions {
  signal?: AbortSignal;
  /** Milliseconds before giving up. Mobile networks fail slowly; never hang forever. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * GET a JSON endpoint and validate the response body against a zod schema.
 * Non-2xx responses carrying the documented error body become ApiClientError("api").
 * Some endpoints (e.g. /ready) deliberately return a valid body with a non-2xx status;
 * pass `acceptStatuses` for those.
 */
export async function apiGet<S extends z.ZodType>(
  path: string,
  schema: S,
  options: ApiGetOptions & { acceptStatuses?: number[] } = {},
): Promise<z.output<S>> {
  const { signal, timeoutMs = 6000, fetchImpl = fetch, acceptStatuses = [] } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetchImpl(`${API_URL}${path}`, {
      headers: { accept: "application/json" },
      signal: combined,
    });
  } catch (err) {
    if (timeout.aborted) throw new ApiClientError("timeout", "The request took too long.");
    if (signal?.aborted) throw err;
    throw new ApiClientError("network", "Could not reach the server.");
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }

  if (!res.ok && !acceptStatuses.includes(res.status)) {
    const parsed = apiErrorSchema.safeParse(json);
    if (parsed.success) {
      const e: ApiErrorBody["error"] = parsed.data.error;
      throw new ApiClientError("api", e.message, {
        code: e.code,
        status: res.status,
        requestId: e.requestId,
      });
    }
    throw new ApiClientError("invalid-response", `Unexpected response (${res.status}).`, {
      status: res.status,
    });
  }

  const body = schema.safeParse(json);
  if (!body.success) {
    throw new ApiClientError("invalid-response", "The server sent an unexpected response.", {
      status: res.status,
    });
  }
  return body.data;
}
