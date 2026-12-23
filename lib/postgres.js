const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS qt_users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    full_name_key TEXT NOT NULL UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS qt_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES qt_users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS qt_sessions_expiry_idx ON qt_sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS qt_user_data (
    user_id TEXT NOT NULL REFERENCES qt_users(id) ON DELETE CASCADE,
    data_key TEXT NOT NULL,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, data_key)
  )`,
];

export function createPostgresStore(pool) {
  return {
    async initialize() {
      for (const statement of SCHEMA) await pool.query(statement);
      await pool.query("DELETE FROM qt_sessions WHERE expires_at <= $1", [
        new Date(),
      ]);
    },
    async createUser(user) {
      const { rows } = await pool.query(
        `INSERT INTO qt_users
          (id, full_name, full_name_key, password_salt, password_hash)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, full_name AS "fullName"`,
        [
          user.id,
          user.fullName,
          user.fullNameKey,
          user.passwordSalt,
          user.passwordHash,
        ],
      );
      return rows[0];
    },
    async findUserByName(fullNameKey) {
      const { rows } = await pool.query(
        `SELECT id, full_name AS "fullName", full_name_key AS "fullNameKey",
                password_salt AS "passwordSalt", password_hash AS "passwordHash"
         FROM qt_users WHERE full_name_key = $1`,
        [fullNameKey],
      );
      return rows[0] || null;
    },
    async createSession(tokenHash, userId, expiresAt) {
      await pool.query(
        `INSERT INTO qt_sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, $3)`,
        [tokenHash, userId, expiresAt],
      );
    },
    async findSession(tokenHash) {
      const { rows } = await pool.query(
        `SELECT u.id, u.full_name AS "fullName", s.expires_at AS "expiresAt"
         FROM qt_sessions s
         JOIN qt_users u ON u.id = s.user_id
         WHERE s.token_hash = $1`,
        [tokenHash],
      );
      const session = rows[0];
      if (!session || new Date(session.expiresAt).getTime() <= Date.now())
        return null;
      return { id: session.id, fullName: session.fullName };
    },
    async deleteSession(tokenHash) {
      await pool.query("DELETE FROM qt_sessions WHERE token_hash = $1", [
        tokenHash,
      ]);
    },
    async getData(userId, key, fallback) {
      const { rows } = await pool.query(
        `SELECT value FROM qt_user_data WHERE user_id = $1 AND data_key = $2`,
        [userId, key],
      );
      return rows.length ? rows[0].value : fallback;
    },
    async setData(userId, key, value) {
      await pool.query(
        `INSERT INTO qt_user_data (user_id, data_key, value)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (user_id, data_key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
        [userId, key, JSON.stringify(value)],
      );
    },
    async listData(key) {
      const { rows } = await pool.query(
        `SELECT user_id AS "userId", value
         FROM qt_user_data WHERE data_key = $1`,
        [key],
      );
      return rows;
    },
    async close() {
      await pool.end();
    },
  };
}

export async function connectPostgres(connectionString, { ssl = false } = {}) {
  if (!connectionString) throw new Error("DATABASE_URL is required.");
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString,
    ...(ssl ? { ssl: { rejectUnauthorized: true } } : {}),
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
  const store = createPostgresStore(pool);
  try {
    await store.initialize();
  } catch (error) {
    await pool.end();
    throw error;
  }
  return store;
}
