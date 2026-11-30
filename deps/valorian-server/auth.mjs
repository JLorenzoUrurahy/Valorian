// Valorian accounts: password login and RS256 tokens that the db-sync
// server verifies through /auth/jwks.json. Users live in a JSON file in the
// data directory; there is no public sign-up, accounts are made with cli.mjs.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CLIENT_ID = "valorian-web";
const TOKEN_TTL_S = 12 * 60 * 60;
const REFRESH_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_IP_FAILURES = 20;
const LOCK_MS = 15 * 60 * 1000;

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("A senha precisa ter pelo menos 10 caracteres.");
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${b64url(salt)}$${b64url(hash)}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt") throw new Error(`unknown password scheme ${scheme}`);
  const expected = Buffer.from(hash, "base64url");
  const actual = crypto.scryptSync(password, Buffer.from(salt, "base64url"), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

export class AuthStore {
  constructor(dataDir) {
    this.dir = path.join(dataDir, "auth");
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.usersFile = path.join(this.dir, "users.json");
    this.keyFile = path.join(this.dir, "signing-key.json");
    this.refreshFile = path.join(this.dir, "refresh-tokens.json");
    this.key = this.#loadKey();
  }

  #loadKey() {
    if (!fs.existsSync(this.keyFile)) {
      const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const jwk = privateKey.export({ format: "jwk" });
      writeJsonAtomic(this.keyFile, { kid: crypto.randomUUID(), jwk });
    }
    const { kid, jwk } = JSON.parse(fs.readFileSync(this.keyFile, "utf8"));
    const privateKey = crypto.createPrivateKey({ key: jwk, format: "jwk" });
    const pub = crypto.createPublicKey(privateKey).export({ format: "jwk" });
    return { kid, privateKey, publicJwk: { ...pub, kid, alg: "RS256", use: "sig" } };
  }

  #read(file) {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  }

  users() {
    return this.#read(this.usersFile);
  }

  createUser({ email, password, name }) {
    const users = this.users();
    const key = normalizeEmail(email);
    if (!key.includes("@")) throw new Error("E-mail inválido.");
    if (users[key]) throw new Error(`Já existe uma conta para ${key}.`);
    validatePassword(password);
    users[key] = {
      id: crypto.randomUUID(),
      email: key,
      name: name || key.split("@")[0],
      password: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.usersFile, users);
    return users[key];
  }

  setPassword(email, password) {
    const users = this.users();
    const key = normalizeEmail(email);
    if (!users[key]) throw new Error(`Não existe conta para ${key}.`);
    validatePassword(password);
    users[key].password = hashPassword(password);
    writeJsonAtomic(this.usersFile, users);
    this.revokeUser(users[key].id);
  }

  deleteUser(email) {
    const users = this.users();
    const key = normalizeEmail(email);
    const user = users[key];
    if (!user) throw new Error(`Não existe conta para ${key}.`);
    delete users[key];
    writeJsonAtomic(this.usersFile, users);
    this.revokeUser(user.id);
  }

  revokeUser(userId) {
    const tokens = this.#read(this.refreshFile);
    for (const [h, t] of Object.entries(tokens)) if (t.userId === userId) delete tokens[h];
    writeJsonAtomic(this.refreshFile, tokens);
  }

  checkLogin(email, password) {
    const user = this.users()[normalizeEmail(email)];
    // Hash anyway so a missing account takes as long as a wrong password.
    if (!user) {
      verifyPassword(String(password || ""), hashPassword("timing-equalizer"));
      return null;
    }
    return verifyPassword(String(password || ""), user.password) ? user : null;
  }

  issueRefreshToken(user) {
    const token = b64url(crypto.randomBytes(32));
    const tokens = this.#read(this.refreshFile);
    const now = Date.now();
    for (const [h, t] of Object.entries(tokens)) if (t.expiresAt < now) delete tokens[h];
    tokens[sha256(token)] = { userId: user.id, email: user.email, expiresAt: now + REFRESH_TTL_MS };
    writeJsonAtomic(this.refreshFile, tokens);
    return token;
  }

  userForRefreshToken(token) {
    const entry = this.#read(this.refreshFile)[sha256(String(token || ""))];
    if (!entry || entry.expiresAt < Date.now()) return null;
    const user = this.users()[entry.email];
    return user && user.id === entry.userId ? user : null;
  }

  revokeRefreshToken(token) {
    const tokens = this.#read(this.refreshFile);
    delete tokens[sha256(String(token || ""))];
    writeJsonAtomic(this.refreshFile, tokens);
  }

  sign(payload) {
    const header = { alg: "RS256", typ: "JWT", kid: this.key.kid };
    const body = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const sig = crypto.sign("sha256", Buffer.from(body), this.key.privateKey);
    return `${body}.${b64url(sig)}`;
  }

  verify(token) {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const ok = crypto.verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`),
      crypto.createPublicKey(this.key.privateKey), Buffer.from(parts[2], "base64url"));
    if (!ok) return null;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return claims.exp > Math.floor(Date.now() / 1000) ? claims : null;
  }

  tokensFor(user, issuer) {
    const now = Math.floor(Date.now() / 1000);
    const common = {
      iss: issuer,
      sub: user.id,
      email: user.email,
      email_verified: true,
      "cognito:username": user.name,
      iat: now,
      exp: now + TOKEN_TTL_S,
    };
    return {
      id_token: this.sign({ ...common, aud: CLIENT_ID, token_use: "id" }),
      access_token: this.sign({ ...common, client_id: CLIENT_ID, token_use: "access" }),
      expires_in: TOKEN_TTL_S,
      token_type: "Bearer",
    };
  }
}

// Failed-login throttle, per email and per client address.
export class LoginThrottle {
  constructor() {
    this.failures = new Map();
  }

  #key(kind, value) {
    return `${kind}:${value}`;
  }

  locked(email, ip) {
    const now = Date.now();
    return [[this.#key("e", email), MAX_FAILURES], [this.#key("i", ip), MAX_IP_FAILURES]].some(([k, max]) => {
      const f = this.failures.get(k);
      return f && f.count >= max && now - f.first < LOCK_MS;
    });
  }

  fail(email, ip) {
    const now = Date.now();
    for (const k of [this.#key("e", email), this.#key("i", ip)]) {
      const f = this.failures.get(k);
      if (!f || now - f.first >= LOCK_MS) this.failures.set(k, { count: 1, first: now });
      else f.count += 1;
    }
  }

  succeed(email) {
    this.failures.delete(this.#key("e", email));
  }
}
