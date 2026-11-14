import { describe, expect, it } from "vitest";
import {
  apiErrorSchema,
  countryCodeSchema,
  ERROR_CODES,
  HTTP_STATUS_BY_CODE,
  handleSchema,
  languageTagSchema,
  pageQuerySchema,
} from "./index";

describe("error contract", () => {
  it("maps every error code to an HTTP status", () => {
    for (const code of ERROR_CODES) expect(HTTP_STATUS_BY_CODE[code]).toBeGreaterThanOrEqual(400);
  });
  it("accepts a well-formed error body and rejects unknown codes", () => {
    const ok = { error: { code: "NOT_FOUND", message: "x", requestId: "r1" } };
    expect(apiErrorSchema.safeParse(ok).success).toBe(true);
    expect(apiErrorSchema.safeParse({ error: { ...ok.error, code: "NOPE" } }).success).toBe(false);
  });
});

describe("primitives", () => {
  it("validates handles", () => {
    expect(handleSchema.safeParse("ada_l").success).toBe(true);
    for (const bad of ["ab", "Ada", "1ada", "a-b-c", "a".repeat(31), "añb"]) {
      expect(handleSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
  it("validates country codes and language tags", () => {
    expect(countryCodeSchema.safeParse("KE").success).toBe(true);
    expect(countryCodeSchema.safeParse("ke").success).toBe(false);
    expect(languageTagSchema.safeParse("pt-BR").success).toBe(true);
    expect(languageTagSchema.safeParse("english").success).toBe(false);
  });
  it("coerces and bounds pagination", () => {
    expect(pageQuerySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(pageQuerySchema.parse({}).limit).toBe(20);
    expect(pageQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
  });
});
