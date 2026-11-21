import type { FastifyBaseLogger } from "fastify";
import type { Env } from "../config/env";
import type { Database } from "../db/client";
import type { Hub } from "../modules/talk/hub";
import type { EmailSender } from "./email";
import type { ObjectStorage } from "./storage";

/** Everything a module needs. Built once in buildApp and passed to each module's routes. */
export interface AppContext {
  env: Env;
  db: Database;
  log: FastifyBaseLogger;
  mailer: EmailSender;
  storage: ObjectStorage;
  /** Realtime fan-out to connected clients (notifications only; state lives in the database). */
  hub: Hub;
  /** Called after a block is recorded (ends live calls, etc.). Registered by modules that need it. */
  afterBlock: ((a: string, b: string) => Promise<void>)[];
}

/** Public web URL used in email links (the first configured web origin). */
export const appUrl = (env: Env): string =>
  env.WEB_ORIGIN[0]?.replace(/\/$/, "") ?? "http://localhost:3000";
