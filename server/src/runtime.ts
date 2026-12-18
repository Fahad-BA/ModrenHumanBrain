// Minimal local replacement for the hosted action runtime this app was
// first built on. An action is just { description, request, response,
// handler }: the server validates the request with the Zod schema, runs
// the handler with a context, and validates the response on the way out.

import type { z } from "zod";
import type { Db } from "./db";

export interface Ctx {
  /** The database. The type argument is accepted for call-site clarity. */
  db<T = unknown>(): Db;
  /** No-op locally: the client refetches after every mutation itself. */
  invalidateQueries(): void;
}

export interface ActionDef {
  description: string;
  request: z.ZodType;
  response: z.ZodType;
  handler: (ctx: Ctx, args: never) => Promise<unknown>;
}

export type ActionsModule = Record<string, ActionDef>;

export function defineAction<Req extends z.ZodType, Res extends z.ZodType>(def: {
  description: string;
  request: Req;
  response: Res;
  handler: (ctx: Ctx, args: z.infer<Req>) => Promise<z.infer<Res>>;
}) {
  return def;
}
