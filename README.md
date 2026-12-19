# Board

**Board** is an infinite whiteboard web application with per-user saved boards, built with a zero-dependency Node.js backend.

Draw with a pen, erase with a radius-based eraser, add text notes, draw shapes (arrow, rectangle, circle, line), zoom and pan infinitely, and undo up to 20 actions. A draggable, resizable calculator widget is included and hidden by default.

---

## Features

| Feature | Description |
|---------|-------------|
| 🔐 **Authentication** | Signup / Login tabs with password validation (8+ chars, uppercase + lowercase), remember-me sessions (30 days), and scrypt password hashing |
| 💾 **Auto-save** | Every board change is debounced and saved to SQLite — strokes, shapes, text, clear, undo, zoom, and pan all persist |
| 🎨 **Infinite whiteboard** | No viewport clamping — draw anywhere; zoom (0.25×–4×) and pan freely; camera restored on reload |
| 🧮 **Calculator widget** | Draggable, resizable, hideable calculator with `transform: scale()` (0.6–1.8), hidden by default |
| ⎌ **Undo** | Ctrl+Z / Cmd+Z, limited to the last 20 drawing/erasing actions |
| 🔒 **Zero dependencies** | Built with Node.js built-ins only: `node:http`, `node:sqlite`, `node:crypto`, `node:fs`, `node:path` |

---

## Database

SQLite file (`board.db`) is created at runtime in the project folder:

```sql
users     (id, username, name, password_hash, created_at)
boards    (user_id PK, data JSON, updated_at)   -- exactly one board per user
sessions  (token_hash PK, user_id, expires_at)
```

Board data is stored as JSON including `strokes`, `shapes`, `texts`, `nextId`, and `camera` (`zoom`, `panX`, `panY`).

---

## Getting Started

### Prerequisites
- **Node.js ≥ 22** (uses built-in `node:sqlite` — no native modules to compile)

### Run

```bash
# Clone or download the project
cd Board

# Install nothing — zero npm dependencies
npm start          # or: node server.js

# Open in your browser
open http://localhost:3000
```

Opening `index.html` directly via `file://` will not work — authentication requires HTTP, so you must run the server.

---

## API

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/signup` | POST | Create account + empty board, auto-login |
| `/api/login` | POST | Sign in; optional `rememberMe` for 30-day session |
| `/api/logout` | POST | End session and clear cookie |
| `/api/me` | GET | Current authenticated user |
| `/api/board` | GET | Load current user's board |
| `/api/board` | PUT | Save current user's board |

Session cookie: `board_session` — `HttpOnly`, `SameSite=Lax`.

---

## Project Structure

```
/home/yashar/Board/
├── server.js        # HTTP server, routing, auth API, static files
├── db.js            # SQLite connection, schema, password hashing (scrypt)
├── package.json     # "start": "node server.js", Node >=22
├── .gitignore       # Excludes board.db*, node_modules/, .DS_Store
├── board.db         # Created at runtime (SQLite)
├── index.html       # Main whiteboard app (title: "Board")
├── app.js           # Whiteboard logic, auth check, load/save board, camera
├── style.css        # Board + toolbar + save-status styling
├── login.html       # Login / Sign up tabs page
├── login.css        # Login page styling (same palette as board)
└── login.js         # Login / signup form handling
```

---

## License

MIT
