// Standalone server: Node stdlib only.
//
//   POST /actions   { "action": "getState", "args": {} }
//                   -> the action's JSON response, or { "error": "..." }
//   GET  /healthz   -> { "ok": true }
//   GET  /*         -> the built client from dist/client (SPA fallback)
//
// Environment: PORT (default 8787), HOST (default 0.0.0.0),
// DB_PATH (default data/modrenhumanbrain.db).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import { Actions } from "./actions";
import { db, dbPath } from "./db";
import type { Ctx } from "./runtime";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";

// dist/server.mjs sits next to dist/client after `npm run build`;
// in dev (tsx server/src/index.ts) the build output is ../../dist/client.
const here = fileURLToPath(new URL(".", import.meta.url));
const clientDir = resolve(
  process.env.CLIENT_DIR ??
    (here.endsWith(join("server", "src") + "/") || here.endsWith(join("server", "src") + "\\")
      ? join(here, "..", "..", "dist", "client")
      : join(here, "client")),
);

const ctx: Ctx = {
  db: () => db,
  invalidateQueries: () => {},
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error("الطلب كبير زيادة");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function handleAction(req: IncomingMessage, res: ServerResponse) {
  let payload: { action?: unknown; args?: unknown };
  try {
    payload = JSON.parse(await readBody(req)) as typeof payload;
  } catch {
    return sendJson(res, 400, { error: "طلب غير صالح" });
  }
  const name = typeof payload.action === "string" ? payload.action : "";
  const def = Actions[name as keyof typeof Actions];
  if (!def) return sendJson(res, 404, { error: `أكشن غير معروف: ${name}` });
  try {
    const args = def.request.parse(payload.args ?? {});
    const result = await def.handler(ctx, args as never);
    return sendJson(res, 200, def.response.parse(result));
  } catch (err) {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return sendJson(res, 400, { error: first?.message ?? "بيانات غير صالحة" });
    }
    console.error(`[action ${name}]`, err);
    const message = err instanceof Error ? err.message : "صار خطأ، جرّب مرة ثانية";
    return sendJson(res, 500, { error: message });
  }
}

async function handleStatic(urlPath: string, res: ServerResponse) {
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  let file = join(clientDir, rel === "/" || rel === "." ? "index.html" : rel);
  try {
    if (!(await stat(file)).isFile()) throw new Error("not a file");
  } catch {
    file = join(clientDir, "index.html"); // SPA fallback
    try {
      await stat(file);
    } catch {
      return sendJson(res, 503, {
        error: "الواجهة ما انبنت بعد — شغّل npm run build أول، أو npm run dev للتطوير",
      });
    }
  }
  const body = await readFile(file);
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
  });
  res.end(body);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "POST" && url.pathname === "/actions") {
    void handleAction(req, res);
  } else if (req.method === "GET" && url.pathname === "/healthz") {
    sendJson(res, 200, { ok: true });
  } else if (req.method === "GET") {
    void handleStatic(url.pathname, res);
  } else {
    sendJson(res, 405, { error: "method not allowed" });
  }
});

server.listen(port, host, () => {
  console.log(`ModrenHumanBrain يعمل على http://${host}:${port}`);
  console.log(`قاعدة البيانات: ${dbPath}`);
});
