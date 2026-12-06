import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { createEphemeralToken } from "./lib/session.mjs";
import { toHiragana } from "./lib/reading.mjs";
import { synthesize } from "./lib/speech.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 5173;

function publicError(error) {
  const message = error?.message || "接続の準備に失敗しました";
  return message.replace(/key=[^&\s]+/gi, "key=***").slice(0, 400);
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_000) throw new Error("読み上げる文が長すぎます");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/api/session" && req.method === "POST") {
    try {
      const session = await createEphemeralToken();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(session));
    } catch (error) {
      console.error(error);
      res.writeHead(500, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ error: publicError(error) }));
    }
    return;
  }

  if (url.pathname === "/api/speak" && req.method === "POST") {
    try {
      const body = await readJson(req);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        sendJson(res, 400, { error: "読み上げる文がありません" });
        return;
      }
      if (text.length > 5000) {
        sendJson(res, 400, { error: "読み上げる文が長すぎます" });
        return;
      }
      const reading = await toHiragana(text);
      const audio = await synthesize(reading);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(audio);
    } catch (error) {
      console.error(error?.message || error);
      sendJson(res, 500, { error: publicError(error) });
    }
    return;
  }

  if (url.pathname.startsWith("/images/")) {
    const name = normalize(url.pathname.slice("/images/".length)).replace(
      /^(\.\.(\/|\\|$))+/,
      "",
    );
    if (!/^[\w.-]+\.png$/i.test(name)) {
      res.writeHead(404);
      res.end();
      return;
    }
    try {
      const file = await readFile(join(root, "images", name));
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=3600",
      });
      res.end(file);
    } catch {
      res.writeHead(404);
      res.end();
    }
    return;
  }

  vite.middlewares(req, res, () => {
    res.writeHead(404);
    res.end();
  });
});

const vite = await createViteServer({
  root,
  appType: "spa",
  server: {
    middlewareMode: true,
    hmr: { server: httpServer },
  },
});

httpServer.listen(port, "127.0.0.1", () => {
  console.log(`キリリン先生: http://127.0.0.1:${port}`);
});
