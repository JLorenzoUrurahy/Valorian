// Valorian server: one address for the web app, accounts (/auth) and the
// db-sync server, which runs as a child process on a loopback port.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuthStore, CLIENT_ID, LoginThrottle, normalizeEmail } from "./auth.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 8080),
    host: env.HOST || "0.0.0.0",
    dataDir: path.resolve(env.VALORIAN_DATA_DIR || "data"),
    staticDir: path.resolve(env.VALORIAN_STATIC_DIR || path.join(here, "../../static")),
    syncAdapter: path.resolve(env.VALORIAN_SYNC_ADAPTER || path.join(here, "../db-sync/worker/dist/node-adapter.js")),
    syncPort: Number(env.VALORIAN_SYNC_PORT || 8787),
    issuer: env.VALORIAN_ISSUER || "valorian",
    trustProxy: env.VALORIAN_TRUST_PROXY !== "false",
  };
}

const SYNC_PREFIXES = ["/sync/", "/graphs", "/api/", "/assets/", "/e2ee", "/openapi.json", "/admin/"];

export function isSyncPath(p) {
  return p === "/health" || SYNC_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix));
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

// The app keeps its database in the browser (OPFS + SharedArrayBuffer),
// which needs a cross-origin isolated page.
const ISOLATION_HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

function sendJson(res, status, body, extra = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...extra });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function clientIp(req, cfg) {
  const fwd = cfg.trustProxy && req.headers["x-forwarded-for"];
  return (fwd ? String(fwd).split(",")[0] : req.socket.remoteAddress || "").trim();
}

function bearer(req) {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}

export function createAuthHandler(store, cfg) {
  const throttle = new LoginThrottle();
  return async function handleAuth(req, res, pathname) {
    if (req.method === "GET" && pathname === "/auth/jwks.json") {
      return sendJson(res, 200, { keys: [store.key.publicJwk] }, { "cache-control": "public, max-age=300" });
    }
    if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" });

    if (pathname === "/auth/login") {
      const { email, password } = JSON.parse((await readBody(req)) || "{}");
      const key = normalizeEmail(email);
      const ip = clientIp(req, cfg);
      if (throttle.locked(key, ip)) {
        return sendJson(res, 429, { error: "too_many_attempts" });
      }
      const user = store.checkLogin(key, password);
      if (!user) {
        throttle.fail(key, ip);
        return sendJson(res, 401, { error: "invalid_credentials" });
      }
      throttle.succeed(key);
      return sendJson(res, 200, {
        ...store.tokensFor(user, cfg.issuer),
        refresh_token: store.issueRefreshToken(user),
      });
    }

    if (pathname === "/auth/oauth2/token") {
      const form = new URLSearchParams(await readBody(req));
      if (form.get("grant_type") !== "refresh_token" || form.get("client_id") !== CLIENT_ID) {
        return sendJson(res, 400, { error: "unsupported_grant_type" });
      }
      const user = store.userForRefreshToken(form.get("refresh_token"));
      if (!user) return sendJson(res, 400, { error: "invalid_grant" });
      return sendJson(res, 200, store.tokensFor(user, cfg.issuer));
    }

    if (pathname === "/auth/logout") {
      const { refresh_token } = JSON.parse((await readBody(req)) || "{}");
      if (refresh_token) store.revokeRefreshToken(refresh_token);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/auth/file-sync/user_info") {
      const claims = store.verify(bearer(req));
      if (!claims) return sendJson(res, 401, { message: "Unauthorized" });
      return sendJson(res, 200, {
        UserGroups: [],
        Email: claims.email,
        Username: claims["cognito:username"],
      });
    }

    return sendJson(res, 404, { error: "not_found" });
  };
}

function serveStatic(req, res, cfg, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.join(cfg.staticDir, path.normalize(rel));
  if (!file.startsWith(cfg.staticDir + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...ISOLATION_HEADERS });
      res.end("Not found");
      return;
    }
    const ext = path.extname(file);
    const headers = {
      "content-type": MIME[ext] || "application/octet-stream",
      "content-length": st.size,
      "cache-control": ext === ".html" ? "no-cache" : "public, max-age=3600",
      ...ISOLATION_HEADERS,
    };
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function forwardedHeaders(req, cfg) {
  const headers = { ...req.headers };
  if (!cfg.trustProxy || !headers["x-forwarded-proto"]) {
    headers["x-forwarded-proto"] = req.socket.encrypted ? "https" : "http";
  }
  headers["x-forwarded-host"] = headers["x-forwarded-host"] || req.headers.host;
  return headers;
}

function proxyHttp(req, res, cfg) {
  const upstream = http.request(
    { host: "127.0.0.1", port: cfg.syncPort, method: req.method, path: req.url, headers: forwardedHeaders(req, cfg) },
    (up) => {
      // Sync responses may be loaded by the isolated page.
      res.writeHead(up.statusCode, { ...up.headers, "cross-origin-resource-policy": "same-origin" });
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) sendJson(res, 502, { error: "sync_unavailable" });
    else res.destroy();
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head, cfg) {
  const upstream = net.connect(cfg.syncPort, "127.0.0.1", () => {
    const headers = forwardedHeaders(req, cfg);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) {
      for (const value of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${value}`);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", close);
  socket.on("error", close);
}

export function createServer(cfg, store) {
  const handleAuth = createAuthHandler(store, cfg);
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://valorian.local");
    try {
      if (pathname.startsWith("/auth/")) return await handleAuth(req, res, pathname);
      if (isSyncPath(pathname)) return proxyHttp(req, res, cfg);
      return serveStatic(req, res, cfg, pathname);
    } catch (err) {
      if (err instanceof SyntaxError) return sendJson(res, 400, { error: "invalid_json" });
      if (err.status) return sendJson(res, err.status, { error: err.message });
      console.error("[valorian]", err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    }
  });
  server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url, "http://valorian.local");
    if (pathname.startsWith("/sync/")) proxyUpgrade(req, socket, head, cfg);
    else socket.destroy();
  });
  return server;
}

export function startSync(cfg, env = process.env) {
  const child = spawn(process.execPath, [cfg.syncAdapter], {
    stdio: "inherit",
    env: {
      ...env,
      DB_SYNC_PORT: String(cfg.syncPort),
      DB_SYNC_DATA_DIR: path.join(cfg.dataDir, "db-sync"),
      COGNITO_ISSUER: cfg.issuer,
      COGNITO_CLIENT_ID: CLIENT_ID,
      COGNITO_JWKS_URL: `http://127.0.0.1:${cfg.port}/auth/jwks.json`,
    },
  });
  return child;
}

async function main() {
  const cfg = loadConfig();
  if (!fs.existsSync(path.join(cfg.staticDir, "index.html"))) {
    throw new Error(`web app not found in ${cfg.staticDir}`);
  }
  if (!fs.existsSync(cfg.syncAdapter)) throw new Error(`db-sync adapter not found at ${cfg.syncAdapter}`);
  const store = new AuthStore(cfg.dataDir);
  if (Object.keys(store.users()).length === 0) {
    console.log("[valorian] Nenhuma conta ainda. Crie a sua com: node cli.mjs create-user <email>");
  }
  const server = createServer(cfg, store);
  await new Promise((resolve) => server.listen(cfg.port, cfg.host, resolve));
  console.log(`[valorian] ouvindo em ${cfg.host}:${cfg.port}`);
  const child = startSync(cfg);
  child.on("exit", (code) => {
    console.error(`[valorian] servidor de sincronização parou (código ${code})`);
    process.exit(1);
  });
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => {
      child.kill(sig);
      server.close(() => process.exit(0));
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("[valorian]", err.message);
    process.exit(1);
  });
}
