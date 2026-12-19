'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');

const db = require('./db.js');

const PORT = Number(process.env.PORT || 3000);
const PROJECT_DIR = path.resolve(__dirname);
const SESSION_COOKIE = 'board_session';

/* ============================================================
   Helpers
   ============================================================ */

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8'
};

function parseCookies(cookieHeader) {
  if (!cookieHeader) return {};
  return Object.fromEntries(
    cookieHeader.split(';').map((part) => {
      const eq = part.indexOf('=');
      if (eq === -1) return [part.trim(), ''];
      return [part.slice(0, eq).trim(), part.slice(eq + 1).trim()];
    })
  );
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(new Error('Request body too large'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function bodyErrorStatus(error) {
  return error && error.message === 'Request body too large' ? 413 : 400;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  });
}

function resolveStatic(fileName) {
  return path.join(PROJECT_DIR, fileName);
}

function isAuthenticated(req) {
  const cookies = parseCookies(req.headers.cookie);
  const session = db.getSession(cookies[SESSION_COOKIE]);
  return session;
}

/* ============================================================
   Auth / board API
   ============================================================ */

async function handleSignup(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (error) {
    return sendJson(res, bodyErrorStatus(error), {
      error: bodyErrorStatus(error) === 413 ? 'Request body too large.' : 'Invalid JSON body.'
    });
  }

  const source = body || {};
  const username = typeof source.username === 'string' ? source.username.trim() : '';
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  const password = source.password;
  const confirmPassword = source.confirmPassword;

  if (!username || !name || !password || !confirmPassword) {
    return sendJson(res, 400, { error: 'All fields are required.' });
  }

  if (username.length > 64) {
    return sendJson(res, 400, { error: 'Username must be 64 characters or fewer.', field: 'username' });
  }

  if (name.length > 100) {
    return sendJson(res, 400, { error: 'Name must be 100 characters or fewer.', field: 'name' });
  }

  if (typeof password !== 'string' || password.length > 200) {
    return sendJson(res, 400, { error: 'Password is too long.', field: 'password' });
  }

  if (password !== confirmPassword) {
    return sendJson(res, 400, { error: 'Passwords do not match.' });
  }

  const passwordError = db.validatePassword(password);
  if (passwordError) {
    return sendJson(res, 400, { error: passwordError, field: 'password' });
  }

  if (db.findUserByUsername(username)) {
    return sendJson(res, 409, { error: 'Username already taken.', field: 'username' });
  }

  let userId;
  try {
    userId = db.createUser(username, name, password);
  } catch (error) {
    if (String(error && error.message).includes('UNIQUE')) {
      return sendJson(res, 409, { error: 'Username already taken.', field: 'username' });
    }
    throw error;
  }
  const session = db.createSession(userId, false);

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Set-Cookie': cookieHeader(session.token, false)
  });
  res.end(JSON.stringify({ ok: true, user: db.findUserById(userId) }));
}

async function handleLogin(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (error) {
    return sendJson(res, bodyErrorStatus(error), {
      error: bodyErrorStatus(error) === 413 ? 'Request body too large.' : 'Invalid JSON body.'
    });
  }

  const source = body || {};
  const username = typeof source.username === 'string' ? source.username.trim() : '';
  const password = source.password;
  const rememberMe = source.rememberMe;

  if (!username || !password) {
    return sendJson(res, 400, { error: 'Username and password are required.' });
  }

  if (typeof password !== 'string' || password.length > 200) {
    return sendJson(res, 401, { error: 'Invalid username or password.' });
  }

  const user = db.findUserByUsername(username);
  if (!user || !db.verifyPassword(password, user.password_hash)) {
    return sendJson(res, 401, { error: 'Invalid username or password.' });
  }

  db.deleteExpiredSessions();
  const session = db.createSession(user.id, Boolean(rememberMe));

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Set-Cookie': cookieHeader(session.token, Boolean(rememberMe))
  });
  res.end(JSON.stringify({ ok: true, user: db.findUserById(user.id) }));
}

function handleLogout(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  db.deleteSession(cookies[SESSION_COOKIE]);

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Set-Cookie': cookieHeader('', false, true)
  });
  res.end(JSON.stringify({ ok: true }));
}

function handleMe(req, res) {
  const session = isAuthenticated(req);
  if (!session) {
    return sendJson(res, 401, { error: 'Not authenticated.' });
  }
  const user = db.findUserById(session.user_id);
  if (!user) {
    return sendJson(res, 401, { error: 'Not authenticated.' });
  }
  res.end(JSON.stringify({ ok: true, user: { id: user.id, username: user.username, name: user.name } }));
}

function handleGetBoard(req, res) {
  const session = isAuthenticated(req);
  if (!session) {
    return sendJson(res, 401, { error: 'Not authenticated.' });
  }
  const board = db.ensureBoard(session.user_id);
  res.end(JSON.stringify({ ok: true, board }));
}

async function handleSaveBoard(req, res) {
  const session = isAuthenticated(req);
  if (!session) {
    return sendJson(res, 401, { error: 'Not authenticated.' });
  }

  let body;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024 * 1024));
  } catch (error) {
    return sendJson(res, bodyErrorStatus(error), {
      error: bodyErrorStatus(error) === 413
        ? 'Board is too large to save (8 MB limit).'
        : 'Invalid JSON body.'
    });
  }

  const { board } = body || {};
  if (!board) {
    return sendJson(res, 400, { error: 'Board data is required.' });
  }

  db.saveBoardData(session.user_id, board);
  res.end(JSON.stringify({ ok: true }));
}

function cookieHeader(token, rememberMe, clear = false) {
  if (clear) {
    return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`;
  }
  const maxAge = rememberMe ? 30 * 24 * 60 * 60 : 0; // 0 = browser session
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge ? `; Max-Age=${maxAge}` : ''}`;
}

/* ============================================================
   Static file routing
   ============================================================ */

const PUBLIC_FILES = new Set([
  '/index.html',
  '/app.js',
  '/style.css',
  '/login.html',
  '/login.css',
  '/login.js'
]);

function servePublic(res, fileName) {
  const filePath = resolveStatic(fileName);
  const ext = path.extname(fileName).toLowerCase();
  const contentType = mimeTypes[ext] || 'application/octet-stream';
  sendFile(res, filePath, contentType);
}

/* ============================================================
   Request router
   ============================================================ */

async function onRequest(req, res) {
  const parsed = url.parse(req.url);
  const pathname = decodedPath(parsed.pathname);

  // Normalise trailing slash.
  let target = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');

  // CORS preflight-ish headers not needed for same-origin.

  // --- API routes ---
  if (target === '/api/signup' && req.method === 'POST') {
    return handleSignup(req, res);
  }
  if (target === '/api/login' && req.method === 'POST') {
    return handleLogin(req, res);
  }
  if (target === '/api/logout' && req.method === 'POST') {
    return handleLogout(req, res);
  }
  if (target === '/api/me' && req.method === 'GET') {
    return handleMe(req, res);
  }
  if (target === '/api/board' && req.method === 'GET') {
    return handleGetBoard(req, res);
  }
  if (target === '/api/board' && req.method === 'PUT') {
    return handleSaveBoard(req, res);
  }

  // --- Page routes ---
  if (target === '/' || target === '/index.html') {
    const session = isAuthenticated(req);
    if (session) {
      return servePublic(res, '/index.html');
    }
    res.writeHead(302, { Location: '/login' });
    res.end();
    return;
  }
  if (target === '/login') {
    const session = isAuthenticated(req);
    if (session) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    return servePublic(res, '/login.html');
  }

  // --- Static assets (always accessible; app handles its own auth) ---
  if (PUBLIC_FILES.has(target)) {
    return servePublic(res, target);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

function decodedPath(p) {
  try {
    return decodeURIComponent(p);
  } catch (error) {
    return p;
  }
}

/* ============================================================
   Start server
   ============================================================ */

const server = http.createServer((req, res) => {
  onRequest(req, res).catch((error) => {
    // eslint-disable-next-line no-console
    console.error('Unhandled request error:', error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error.' });
    } else {
      res.end();
    }
  });
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Board server listening on http://localhost:${PORT}`);
});
