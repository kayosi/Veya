import {
  type ApiErrorBody,
  type ErrorCode,
  type FieldIssue,
  HTTP_STATUS_BY_CODE,
} from "@veya/shared";
import type { z } from "zod";

/**
 * Throw this for any expected failure. The global error handler turns it into the
 * documented error body. Anything else becomes INTERNAL_ERROR with details hidden from the client.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly issues: FieldIssue[] | undefined;

  constructor(code: ErrorCode, message: string, issues?: FieldIssue[]) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.issues = issues;
  }

  get statusCode(): number {
    return HTTP_STATUS_BY_CODE[this.code];
  }
}

export function toErrorBody(err: AppError, requestId: string): ApiErrorBody {
  return {
    error: {
      code: err.code,
      message: err.message,
      requestId,
      ...(err.issues ? { issues: err.issues } : {}),
    },
  };
}

/**
 * Server-side input validation. ALWAYS validate request bodies, params and queries through this —
 * client-side checks are a convenience, never a control.
 */
export function validate<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      "The request is invalid.",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}
