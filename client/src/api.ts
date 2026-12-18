// Typed RPC client for the local server. Types come straight from
// `server/src/actions.ts` — no codegen. Each call POSTs
// { action, args } to ./actions and returns the typed response;
// a server error message is thrown as an Error for the UI to show.

import type { Actions } from "../../server/src/actions";

type ActionName = keyof Actions;
type Args<N extends ActionName> = Parameters<Actions[N]["handler"]>[1];
type Result<N extends ActionName> = Awaited<ReturnType<Actions[N]["handler"]>>;

export type Api = { [N in ActionName]: (args: Args<N>) => Promise<Result<N>> };
export type ApiResponse<A, N extends keyof A> =
  A[N] extends (...args: never[]) => Promise<infer R> ? R : never;
export type ApiRequest<A, N extends keyof A> =
  A[N] extends (args: infer T) => unknown ? T : never;

async function call(action: string, args: unknown): Promise<unknown> {
  const res = await fetch("./actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args: args ?? {} }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      body && typeof body === "object" && "error" in body &&
      typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : "صار خطأ، جرّب مرة ثانية";
    throw new Error(message);
  }
  return body;
}

export const api = new Proxy({} as Api, {
  get: (_target, prop) =>
    typeof prop === "string" ? (args: unknown) => call(prop, args) : undefined,
});
