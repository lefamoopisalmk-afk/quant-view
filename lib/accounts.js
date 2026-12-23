import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";

const COOKIE_NAME = "qt_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_BYTES = 64;

const httpError = (status, message) =>
  Object.assign(new Error(message), { status });

function hashPassword(password, salt) {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, HASH_BYTES, SCRYPT_OPTIONS, (error, key) =>
      error ? reject(error) : resolve(key.toString("hex")),
    );
  });
}

function digestToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function parseCookies(header = "") {
  const cookies = new Map();
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!cookies.has(name)) cookies.set(name, value);
  }
  return cookies;
}

function normaliseFullName(value) {
  if (typeof value !== "string") throw httpError(400, "Enter your full name.");
  const fullName = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  const length = [...fullName].length;
  if (length < 2 || length > 80 || /[\u0000-\u001f\u007f]/.test(fullName))
    throw httpError(400, "Full name must be 2–80 characters.");
  return { fullName, fullNameKey: fullName.toLowerCase() };
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 12)
    throw httpError(400, "Use a password with at least 12 characters.");
  if (Buffer.byteLength(password, "utf8") > 1024)
    throw httpError(400, "Password is too long.");
}

function requestAddress(req) {
  return req.socket?.remoteAddress || "unknown";
}

function limited(map, key, max, windowMs) {
  const now = Date.now();
  const current = map.get(key);
  if (map.size >= 10000) {
    for (const [entryKey, attempt] of map)
      if (now - attempt.startedAt >= windowMs) map.delete(entryKey);
    if (map.size >= 10000 && !current)
      throw httpError(429, "Too many account requests. Please try again later.");
  }
  if (!current || now - current.startedAt >= windowMs) {
    map.set(key, { startedAt: now, count: 1 });
    return;
  }
  if (current.count >= max)
    throw httpError(429, "Too many attempts. Please wait and try again.");
  current.count += 1;
}

export function createAccountService(store, { secureCookies = true } = {}) {
  const loginAttempts = new Map();
  const registrationAttempts = new Map();
  const loginAddressAttempts = new Map();
  const registrationAddressAttempts = new Map();

  function addressKey(req) {
    return createHash("sha256").update(requestAddress(req)).digest("hex");
  }

  function attemptKey(req, nameKey) {
    return createHash("sha256")
      .update(`${requestAddress(req)}\0${nameKey}`)
      .digest("hex");
  }

  function cookie(token) {
    return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_MS / 1000)}${secureCookies ? "; Secure" : ""}`;
  }

  function clearCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookies ? "; Secure" : ""}`;
  }

  async function issueSession(user) {
    const token = randomBytes(32).toString("base64url");
    await store.createSession(
      digestToken(token),
      user.id,
      new Date(Date.now() + SESSION_MS),
    );
    return { user: { id: user.id, fullName: user.fullName }, cookie: cookie(token) };
  }

  return {
    async register(req, input) {
      const { fullName, fullNameKey } = normaliseFullName(input?.fullName);
      validatePassword(input?.password);
      limited(
        registrationAddressAttempts,
        addressKey(req),
        10,
        60 * 60 * 1000,
      );
      limited(
        registrationAttempts,
        attemptKey(req, fullNameKey),
        3,
        60 * 60 * 1000,
      );
      const passwordSalt = randomBytes(16).toString("hex");
      const passwordHash = await hashPassword(input.password, passwordSalt);
      let user;
      try {
        user = await store.createUser({
          id: randomUUID(),
          fullName,
          fullNameKey,
          passwordSalt,
          passwordHash,
        });
      } catch (error) {
        if (error.code === "23505")
          throw httpError(409, "That full name is already in use.");
        throw error;
      }
      return issueSession(user);
    },
    async login(req, input) {
      const { fullNameKey } = normaliseFullName(input?.fullName);
      validatePassword(input?.password);
      limited(loginAddressAttempts, addressKey(req), 40, 15 * 60 * 1000);
      limited(loginAttempts, attemptKey(req, fullNameKey), 8, 15 * 60 * 1000);
      const user = await store.findUserByName(fullNameKey);
      const salt = user?.passwordSalt || "quant-view-unknown-user-salt";
      const actual = await hashPassword(input.password, salt);
      const expected = user?.passwordHash || "0".repeat(HASH_BYTES * 2);
      const actualBytes = Buffer.from(actual, "hex");
      const expectedBytes = Buffer.from(expected, "hex");
      const valid =
        user &&
        actualBytes.length === expectedBytes.length &&
        timingSafeEqual(actualBytes, expectedBytes);
      if (!valid)
        throw httpError(401, "Full name or password is incorrect.");
      return issueSession(user);
    },
    async authenticate(req) {
      const token = parseCookies(req.headers.cookie).get(COOKIE_NAME);
      if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
      return store.findSession(digestToken(token));
    },
    async logout(req) {
      const token = parseCookies(req.headers.cookie).get(COOKIE_NAME);
      if (token && /^[A-Za-z0-9_-]{40,60}$/.test(token))
        await store.deleteSession(digestToken(token));
      return clearCookie();
    },
  };
}

export { COOKIE_NAME, normaliseFullName, validatePassword };
