import type { FastifyBaseLogger } from "fastify";
import type { Env } from "../config/env";
import type { Database } from "../db/client";
import type { EmailSender } from "./email";
import type { ObjectStorage } from "./storage";

/** Everything a module needs. Built once in buildApp and passed to each module's routes. */
export interface AppContext {
  env: Env;
  db: Database;
  log: FastifyBaseLogger;
  mailer: EmailSender;
  storage: ObjectStorage;
}

/** Public web URL used in email links (the first configured web origin). */
export const appUrl = (env: Env): string =>
  env.WEB_ORIGIN[0]?.replace(/\/$/, "") ?? "http://localhost:3000";
