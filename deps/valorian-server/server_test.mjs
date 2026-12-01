import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AuthStore, CLIENT_ID } from "./auth.mjs";
import { createServer, isSyncPath } from "./server.mjs";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "valorian-"));
  const staticDir = path.join(dir, "static");
  fs.mkdirSync(staticDir);
  fs.writeFileSync(path.join(staticDir, "index.html"), "<h1>Valorian</h1>");
  const cfg = { dataDir: dir, staticDir, syncPort: 1, issuer: "valorian-test", trustProxy: false };
  const store = new AuthStore(dir);
  store.createUser({ email: "Ana@Example.com", password: "senha-forte-123" });
  const server = createServer(cfg, store);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, store, base: `http://127.0.0.1:${server.address().port}` })),
  );
}

const login = (base, email, password) =>
  fetch(`${base}/auth/login`, { method: "POST", body: JSON.stringify({ email, password }) });

test("login issues tokens the JWKS verifies, with the claims db-sync reads", async () => {
  const { server, base } = await setup();
  try {
    const res = await login(base, " ana@example.com ", "senha-forte-123");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.refresh_token);
    const [h, p, s] = body.id_token.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url"));
    assert.equal(claims.iss, "valorian-test");
    assert.equal(claims.aud, CLIENT_ID);
    assert.equal(claims.email, "ana@example.com");
    assert.ok(claims.sub && claims["cognito:username"]);
    const access = JSON.parse(Buffer.from(body.access_token.split(".")[1], "base64url"));
    assert.equal(access.client_id, CLIENT_ID);

    const { keys } = await (await fetch(`${base}/auth/jwks.json`)).json();
    const header = JSON.parse(Buffer.from(h, "base64url"));
    const jwk = keys.find((k) => k.kid === header.kid);
    const ok = crypto.verify("sha256", Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
    assert.ok(ok);
    assert.equal(keys[0].d, undefined, "private key must not leak");
  } finally {
    server.close();
  }
});

test("wrong password is refused and repeated failures lock the account", async () => {
  const { server, base } = await setup();
  try {
    assert.equal((await login(base, "nobody@example.com", "x")).status, 401);
    for (let i = 0; i < 5; i++) assert.equal((await login(base, "ana@example.com", "errada")).status, 401);
    assert.equal((await login(base, "ana@example.com", "senha-forte-123")).status, 429);
  } finally {
    server.close();
  }
});

test("refresh grant returns new tokens and rejects unknown refresh tokens", async () => {
  const { server, base } = await setup();
  try {
    const { refresh_token } = await (await login(base, "ana@example.com", "senha-forte-123")).json();
    const form = (token) =>
      fetch(`${base}/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: token }),
      });
    const ok = await form(refresh_token);
    assert.equal(ok.status, 200);
    assert.ok((await ok.json()).id_token);
    const bad = await form("nope");
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "invalid_grant");

    await fetch(`${base}/auth/logout`, { method: "POST", body: JSON.stringify({ refresh_token }) });
    assert.equal((await form(refresh_token)).status, 400);
  } finally {
    server.close();
  }
});

test("set-password ends existing sessions", async () => {
  const { server, store, base } = await setup();
  try {
    const { refresh_token } = await (await login(base, "ana@example.com", "senha-forte-123")).json();
    store.setPassword("ana@example.com", "outra-senha-456");
    assert.equal(store.userForRefreshToken(refresh_token), null);
    assert.equal((await login(base, "ana@example.com", "outra-senha-456")).status, 200);
  } finally {
    server.close();
  }
});

test("user_info needs a valid token", async () => {
  const { server, base } = await setup();
  try {
    assert.equal((await fetch(`${base}/auth/file-sync/user_info`, { method: "POST" })).status, 401);
    const { id_token } = await (await login(base, "ana@example.com", "senha-forte-123")).json();
    const res = await fetch(`${base}/auth/file-sync/user_info`, { method: "POST", headers: { authorization: `Bearer ${id_token}` } });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).UserGroups, []);
  } finally {
    server.close();
  }
});

test("static files carry isolation headers and stay inside the static dir", async () => {
  const { server, base } = await setup();
  try {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.notEqual((await fetch(`${base}/..%2f..%2fetc%2fpasswd`)).status, 200);
    assert.notEqual((await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`)).status, 200);
  } finally {
    server.close();
  }
});

test("sync routes go to db-sync, the rest is the web app", () => {
  for (const p of ["/sync/abc", "/graphs", "/graphs/1", "/api/v1/graphs", "/assets/g/a", "/health", "/openapi.json", "/e2ee/user-keys"]) {
    assert.ok(isSyncPath(p), p);
  }
  for (const p of ["/", "/index.html", "/js/main.js", "/auth/login", "/static/x"]) assert.ok(!isSyncPath(p), p);
});

test("upstream failure is a 502, not a crash", async () => {
  const { server, base } = await setup();
  try {
    assert.equal((await fetch(`${base}/graphs`)).status, 502);
  } finally {
    server.close();
  }
});
