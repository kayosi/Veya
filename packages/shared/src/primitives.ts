import { z } from "zod";

/** Primary keys are UUIDs (see ADR 0004). */
export const idSchema = z.uuid();

/**
 * Public handle (the @name). Lowercase letters, digits, underscore; 3–30 chars;
 * must start with a letter. Uniqueness is case-insensitive and enforced in the database.
 */
export const handleSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{2,29}$/,
    "3–30 characters: lowercase letters, digits or underscore, starting with a letter",
  );

/** ISO 3166-1 alpha-2 country code. Country is coarse by design — never precise location. */
export const countryCodeSchema = z.string().regex(/^[A-Z]{2}$/, "Use a 2-letter ISO country code");

/** BCP 47 language tag, e.g. "en", "pt-BR", "zh-Hans". */
export const languageTagSchema = z
  .string()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Use a BCP 47 language tag such as en or pt-BR");

/** Opaque cursor pagination. Offset pagination is deliberately not offered (see ADR 0005). */
export const pageQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}
