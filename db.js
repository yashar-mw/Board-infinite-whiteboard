'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');

const DB_PATH = path.join(__dirname, 'board.db');

const db = new DatabaseSync(DB_PATH);

// Pragmas for reliability.
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS boards (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
`);

/* ============================================================
   Password hashing (scrypt, salted)
   ============================================================ */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const separator = stored.indexOf(':');
  if (separator === -1) return false;
  const salt = stored.slice(0, separator);
  const hash = stored.slice(separator + 1);
  try {
    const computed = crypto.scryptSync(password, salt, 64).toString('hex');
    const computedBuffer = Buffer.from(computed, 'hex');
    const storedBuffer = Buffer.from(hash, 'hex');
    if (computedBuffer.length !== storedBuffer.length) return false;
    return crypto.timingSafeEqual(computedBuffer, storedBuffer);
  } catch (error) {
    return false;
  }
}

/* ============================================================
   Password policy
   ============================================================ */

// 8+ characters, at least one uppercase and one lowercase letter.
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must contain at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must contain at least one lowercase letter.';
  }
  return null;
}

/* ============================================================
   Session helpers
   ============================================================ */

const SESSION_TTL_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_TTL_SHORT_MS = 12 * 60 * 60 * 1000; // 12 hours (browser session)

function makeToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSession(userId, rememberMe) {
  const token = makeToken();
  const tokenHash = hashToken(token);
  const expiresAt = Date.now() + (rememberMe ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_SHORT_MS);
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
  ).run(tokenHash, userId, expiresAt);
  return { token, expiresAt };
}

function getSession(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = db.prepare(
    'SELECT s.*, u.username, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ).get(tokenHash, Date.now());
  return row || null;
}

function deleteSession(token) {
  if (!token) return;
  const tokenHash = hashToken(token);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

function deleteExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

/* ============================================================
   Board helpers (one board per user)
   ============================================================ */

const EMPTY_BOARD = {
  version: 1,
  strokes: [],
  shapes: [],
  texts: [],
  nextId: 1,
  camera: { zoom: 1, panX: 0, panY: 0 }
};

function getBoardData(userId) {
  const row = db.prepare('SELECT data FROM boards WHERE user_id = ?').get(userId);
  if (!row) return null;
  try {
    return JSON.parse(row.data);
  } catch (error) {
    return null;
  }
}

function saveBoardData(userId, data) {
  const json = JSON.stringify(data);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO boards (user_id, data, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
  ).run(userId, json, now);
}

function ensureBoard(userId) {
  const existing = getBoardData(userId);
  if (existing) return existing;
  saveBoardData(userId, EMPTY_BOARD);
  return { ...EMPTY_BOARD };
}

function createUser(username, name, password) {
  const now = new Date().toISOString();
  const result = db.prepare(
    'INSERT INTO users (username, name, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run(username, name, hashPassword(password), now);
  const userId = result.lastInsertRowid;
  saveBoardData(userId, EMPTY_BOARD);
  return userId;
}

function findUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) || null;
}

function findUserById(userId) {
  return db.prepare('SELECT id, username, name, created_at FROM users WHERE id = ?').get(userId) || null;
}

// Remove any sessions that expired while the server was offline.
deleteExpiredSessions();

module.exports = {
  db,
  hashPassword,
  verifyPassword,
  validatePassword,
  makeToken,
  hashToken,
  createSession,
  getSession,
  deleteSession,
  deleteExpiredSessions,
  getBoardData,
  saveBoardData,
  ensureBoard,
  createUser,
  findUserByUsername,
  findUserById,
  EMPTY_BOARD
};
