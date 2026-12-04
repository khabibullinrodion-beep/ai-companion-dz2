import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sessionSeconds = 7 * 24 * 60 * 60;
const cookieName = 'evening_pause_session';
const runIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const loginPattern = /^[\p{Script=Latin}\p{Script=Cyrillic}0-9_-]{3,24}$/u;
const telegramPattern = /^[a-z][a-z0-9_]{2,31}$/i;
const concerns = new Set(['thoughts', 'day', 'breathing']);
const runFields = 'id, concern, started_at, completed_at, helpful';
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(64);

function json(response, data, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function normalize(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
}

function passwordHash(password, salt) {
  return scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicProfile(user) {
  return user?.login ? { name: user.name, telegram: user.telegram, login: user.login } : null;
}

function publicRun(run) {
  return { ...run, helpful: run.helpful === null ? null : Boolean(run.helpful) };
}

export function createLocalApi(directory, notifyRegistration = () => {}) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'evening-pause.sqlite'), { timeout: 5000 });
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT,
      telegram TEXT,
      login TEXT UNIQUE,
      salt BLOB,
      password_hash BLOB
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS practice_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      concern TEXT NOT NULL CHECK (concern IN ('thoughts', 'day', 'breathing')),
      started_at TEXT NOT NULL,
      completed_at TEXT,
      helpful INTEGER CHECK (helpful IN (0, 1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS practice_history ON practice_runs(user_id, started_at DESC);
  `);

  const sql = {
    session: db.prepare(`SELECT users.id, users.name, users.telegram, users.login
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE token_hash = ? AND expires_at > ?`),
    expireSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    removeSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    addSession: db.prepare('INSERT INTO sessions VALUES (?, ?, ?)'),
    addGuest: db.prepare('INSERT INTO users (id) VALUES (?)'),
    register: db.prepare(`UPDATE users SET name = ?, telegram = ?, login = ?, salt = ?, password_hash = ?
      WHERE id = ? AND login IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE login = ?)`),
    byLogin: db.prepare('SELECT * FROM users WHERE login = ?'),
    start: db.prepare(`INSERT INTO practice_runs (id, user_id, concern, started_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`),
    runOwner: db.prepare('SELECT user_id FROM practice_runs WHERE id = ?'),
    run: db.prepare(`SELECT ${runFields} FROM practice_runs WHERE id = ? AND user_id = ?`),
    finish: db.prepare(`UPDATE practice_runs SET completed_at = ?, helpful = ?
      WHERE id = ? AND user_id = ? AND completed_at IS NULL`),
    history: db.prepare(`SELECT ${runFields} FROM practice_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT 100`),
    metrics: db.prepare(`SELECT count(*) AS started, count(completed_at) AS completed,
      count(helpful) AS rated, count(*) FILTER (WHERE helpful = 1) AS helpful FROM practice_runs`),
  };
  let attempts = [];

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function issueSession(userId, previousHash) {
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    sql.expireSessions.run(now);
    if (previousHash) sql.removeSession.run(previousHash);
    sql.addSession.run(tokenHash(token), userId, now + sessionSeconds * 1000);
    return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionSeconds}`;
  }

  function openProfile(response, data, user, previousHash) {
    const { action, password } = data;
    const login = normalize(data.login).toLowerCase().normalize('NFKC');
    if (!['register', 'login'].includes(action) || !loginPattern.test(login) ||
        typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password) > 128) {
      return json(response, { error: 'invalid_input' }, 400);
    }
    const now = Date.now();
    attempts = attempts.filter(time => time > now - 60_000);
    if (attempts.length >= 12) return json(response, { error: 'rate_limit' }, 429);
    attempts.push(now);

    if (action === 'login') {
      const account = sql.byLogin.get(login);
      const candidate = passwordHash(password, account?.salt ?? dummySalt);
      if (!timingSafeEqual(candidate, account?.password_hash ?? dummyHash) || !account) {
        return json(response, { error: 'invalid_credentials' }, 401);
      }
      response.setHeader('Set-Cookie', transaction(() => issueSession(account.id, previousHash)));
      return json(response, publicProfile(account));
    }

    if (user?.login) return json(response, { error: 'profile_exists' }, 409);
    const name = normalize(data.name);
    const telegram = normalize(data.telegram).replace(/^@/, '');
    if (!name || name.length > 80 || /\p{C}/u.test(name)) return json(response, { error: 'invalid_name' }, 400);
    if (!telegramPattern.test(telegram)) return json(response, { error: 'invalid_telegram' }, 400);
    const salt = randomBytes(16);
    const hash = passwordHash(password, salt);

    const registration = transaction(() => {
      if (sql.byLogin.get(login)) return { error: 'nickname_taken' };
      const userId = user?.id ?? randomUUID();
      if (!user) sql.addGuest.run(userId);
      const { changes } = sql.register.run(name, telegram, login, salt, hash, userId, login);
      if (!changes) return { error: 'profile_exists' };
      return { cookie: issueSession(userId, previousHash) };
    });
    if (registration.error) return json(response, { error: registration.error }, 409);
    response.setHeader('Set-Cookie', registration.cookie);
    json(response, publicProfile({ name, telegram, login }), 201);
    Promise.resolve().then(() => notifyRegistration(`registration-${randomUUID()}`)).catch(() => {
      console.warn('Не удалось подтвердить доставку уведомления о регистрации.');
    });
  }

  return async (request, response, path) => {
    const data = request.method === 'POST' ? await readJson(request) : null;
    const token = request.headers.cookie?.match(/(?:^|;\s*)evening_pause_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    const previousHash = token && tokenHash(token);
    const user = previousHash && sql.session.get(previousHash, Date.now());

    if (request.method === 'GET') {
      if (path === '/api/profile') return json(response, publicProfile(user));
      if (path === '/api/history') return json(response, user ? sql.history.all(user.id).map(publicRun) : []);
      if (path === '/api/metrics') return json(response, sql.metrics.get());
    }

    if (request.method === 'POST') {
      if (!data) return json(response, { error: 'invalid_input' }, 400);
      if (path === '/api/profile') return openProfile(response, data, user, previousHash);
      if (path === '/api/logout') {
        if (previousHash) sql.removeSession.run(previousHash);
        response.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
        return json(response, null);
      }

      if (path === '/api/practices/start' || path === '/api/practices/finish') {
        if (typeof data.id !== 'string' || !runIdPattern.test(data.id)) return json(response, { error: 'invalid_input' }, 400);
        const time = new Date().toISOString();
        if (path === '/api/practices/start') {
          if (!concerns.has(data.concern)) return json(response, { error: 'invalid_input' }, 400);
          const result = transaction(() => {
            const existing = sql.runOwner.get(data.id);
            if (existing && existing.user_id !== user?.id) return null;
            const userId = user?.id ?? randomUUID();
            if (!user) sql.addGuest.run(userId);
            sql.start.run(data.id, userId, data.concern, time);
            const run = sql.run.get(data.id, userId);
            return { run, cookie: user ? null : issueSession(userId, previousHash) };
          });
          if (!result) return json(response, { error: 'practice_conflict' }, 409);
          if (result.cookie) response.setHeader('Set-Cookie', result.cookie);
          return json(response, publicRun(result.run));
        }
        if (data.helpful !== null && typeof data.helpful !== 'boolean') return json(response, { error: 'invalid_input' }, 400);
        if (!user) return json(response, { error: 'session_required' }, 401);
        const helpful = data.helpful === null ? null : Number(data.helpful);
        sql.finish.run(time, helpful, data.id, user.id);
        const run = sql.run.get(data.id, user.id);
        return run ? json(response, publicRun(run)) : json(response, { error: 'not_found' }, 404);
      }
    }

    return json(response, { error: 'not_found' }, 404);
  };
}
