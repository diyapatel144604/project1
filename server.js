const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'borrow_and_give.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// --- Database Schema ---
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  pass_iter INTEGER NOT NULL,
  college TEXT NOT NULL,
  course TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year BETWEEN 1 AND 8),
  city TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  item_condition TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('borrow','rent','free')),
  price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
  college TEXT NOT NULL,
  city TEXT NOT NULL,
  pickup TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','given')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_items_owner ON items(owner_id);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  total_price REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','cancelled','handed_over','returned')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_req_owner ON requests(owner_id);
CREATE INDEX IF NOT EXISTS ix_req_requester ON requests(requester_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_req_open ON requests(item_id, requester_id)
  WHERE status IN ('pending','accepted','handed_over');
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_msg_req ON messages(request_id);
CREATE TABLE IF NOT EXISTS wishlist (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  request_id INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_note_user ON notifications(user_id);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  reviewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (request_id, reviewer_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('item','user')),
  target_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

const CATEGORIES = [
  "Books", "Electronics", "Calculators", "Lab equipment", "Stationery",
  "Sports", "Musical instruments", "Hostel essentials", "Clothing", "Other"
];
const CONDITIONS = ["New", "Like new", "Good", "Fair"];

// --- Seed Initial Demo Data if DB is empty ---
const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
if (userCount === 0) {
  const insUser = db.prepare(`INSERT INTO users (name, email, pass_salt, pass_hash, pass_iter, college, course, year, city) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const makeUser = (name, email, pass, college, course, year, city) => {
    const salt = crypto.randomBytes(16).toString('hex');
    const iter = 10000;
    const hash = crypto.pbkdf2Sync(pass, salt, iter, 32, 'sha256').toString('hex');
    return insUser.run(name, email, salt, hash, iter, college, course, year, city).lastInsertRowid;
  };
  const u1 = makeUser('Aarav Patel', 'aarav@demo.edu', 'password123', 'LD College of Engineering', 'Computer Engineering', 2, 'Ahmedabad');
  const u2 = makeUser('Diya Sharma', 'diya@demo.edu', 'password123', 'Nirma University', 'Electronics & Comm.', 3, 'Ahmedabad');
  const u3 = makeUser('Rohan Mehta', 'rohan@demo.edu', 'password123', 'DAIICT', 'ICT', 2, 'Gandhinagar');

  const insItem = db.prepare(`INSERT INTO items (owner_id, title, description, category, item_condition, type, price, college, city, pickup, instructions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insItem.run(u1, 'Casio fx-991EX ClassWiz Scientific Calculator', 'Non-programmable scientific calculator allowed in semester exams. Fresh battery installed.', 'Calculators', 'Like new', 'borrow', 0, 'LD College of Engineering', 'Ahmedabad', 'Main Library Gate', 'Please return right after your exam week.');
  insItem.run(u2, 'Canon EOS 1500D DSLR Camera + 18-55mm Lens', 'Great for college fest photography and project shoots. Includes strap, charger, and 32GB SD card.', 'Electronics', 'Good', 'rent', 150, 'Nirma University', 'Ahmedabad', 'Canteen Block B', 'Bring college ID during pickup.');
  insItem.run(u3, 'Database System Concepts (Korth, 7th Ed)', 'Hardcover textbook used for DBMS course. Clean pages with minimal pencil notes.', 'Books', 'Good', 'free', 0, 'DAIICT', 'Gandhinagar', 'Hostel Wing 4 Lobby', 'Free for any 2nd-year student.');
  insItem.run(u1, 'Arduino Uno R3 Starter Kit + Breadboard', 'Includes jumper wires, ultrasonic sensor, servo motor, and USB cable for lab mini-projects.', 'Lab equipment', 'Like new', 'borrow', 0, 'LD College of Engineering', 'Ahmedabad', 'CE Department Lab 2', 'Check all sensors before returning.');
  insItem.run(u2, 'Bajaj 1.5L Electric Kettle', 'Boils water in 3 minutes. Moving out of hostel so giving it away.', 'Hostel essentials', 'Fair', 'free', 0, 'Nirma University', 'Ahmedabad', 'Girls Hostel Gate 1', 'Works properly, cord included.');
  insItem.run(u3, 'Yamaha F280 Acoustic Guitar with Bag', 'Well-maintained acoustic guitar with extra set of strings and picks.', 'Musical instruments', 'Good', 'rent', 80, 'DAIICT', 'Gandhinagar', 'Student Activity Center', 'Keep inside padded bag when not playing.');
}

// --- Error & Validation Helpers ---
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hasBadControl(s, allowNewline) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x7f) return true;
    if (c < 0x20 && !(allowNewline && (c === 10 || c === 13 || c === 9))) return true;
  }
  return false;
}

function reqStr(obj, key, minLen, maxLen, multiline = false) {
  const val = obj ? obj[key] : undefined;
  if (val === undefined || val === null) {
    if (minLen === 0) return '';
    throw new ApiError(400, 'validation', `${key} is required`);
  }
  if (typeof val !== 'string') throw new ApiError(400, 'validation', `${key} must be text`);
  const s = val.trim();
  const len = [...s].length;
  if (len < minLen) {
    throw new ApiError(400, 'validation', minLen === 1 ? `${key} is required` : `${key} must be at least ${minLen} characters`);
  }
  if (len > maxLen) throw new ApiError(400, 'validation', `${key} must be at most ${maxLen} characters`);
  if (hasBadControl(s, multiline)) throw new ApiError(400, 'validation', `${key} contains invalid characters`);
  return s;
}

function reqInt(obj, key, lo, hi) {
  const val = obj ? obj[key] : undefined;
  if (val === undefined || val === null) throw new ApiError(400, 'validation', `${key} is required`);
  if (typeof val !== 'number' || !Number.isInteger(val)) throw new ApiError(400, 'validation', `${key} must be a whole number`);
  if (val < lo || val > hi) throw new ApiError(400, 'validation', `${key} must be between ${lo} and ${hi}`);
  return val;
}

function optNum(obj, key, lo, hi, dflt) {
  const val = obj ? obj[key] : undefined;
  if (val === undefined || val === null) return dflt;
  if (typeof val !== 'number' || !Number.isFinite(val)) throw new ApiError(400, 'validation', `${key} must be a number`);
  if (val < lo || val > hi) throw new ApiError(400, 'validation', `${key} is out of range`);
  return val;
}

function parseId(raw) {
  if (!/^[1-9][0-9]{0,14}$/.test(String(raw))) throw new ApiError(404, 'not_found', 'Not found');
  return Number(raw);
}

function validEmail(email) {
  if (email.length < 3 || email.length > 254) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(email);
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1970 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function dateToDays(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function todayDays() {
  const now = new Date();
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86400000);
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function notify(userId, kind, text, requestId = null) {
  db.prepare('INSERT INTO notifications (user_id, kind, text, request_id) VALUES (?, ?, ?, ?)').run(userId, kind, text, requestId);
}

function formatUser(u, includeEmail = false) {
  const out = {
    id: Number(u.id),
    name: u.name,
    college: u.college,
    course: u.course,
    year: Number(u.year),
    city: u.city,
    created_at: u.created_at
  };
  if (includeEmail) out.email = u.email;
  return out;
}

function formatItem(r) {
  return {
    id: Number(r.id),
    title: r.title,
    description: r.description,
    category: r.category,
    condition: r.item_condition,
    type: r.type,
    price: Number(r.price),
    college: r.college,
    city: r.city,
    pickup: r.pickup,
    instructions: r.instructions,
    image_url: r.image_url,
    status: r.status,
    owner_id: Number(r.owner_id),
    owner_name: r.owner_name,
    created_at: r.created_at
  };
}

function formatRequest(r) {
  return {
    id: Number(r.id),
    item_id: Number(r.item_id),
    item_title: r.item_title,
    item_type: r.item_type,
    requester_id: Number(r.requester_id),
    requester_name: r.requester_name,
    owner_id: Number(r.owner_id),
    owner_name: r.owner_name,
    start_date: r.start_date,
    end_date: r.end_date,
    message: r.message,
    total_price: Number(r.total_price),
    status: r.status,
    created_at: r.created_at
  };
}

// --- Middleware ---
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const loginAttempts = new Map();

function authenticate(req, res, next) {
  req.uid = 0;
  req.token = '';
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (/^[0-9a-fA-F]{64}$/.test(token)) {
      const now = Math.floor(Date.now() / 1000);
      const row = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?').get(sha256Hex(token));
      if (row) {
        if (row.expires_at > now) {
          req.uid = Number(row.user_id);
          req.token = token;
        } else {
          db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(token));
        }
      }
    }
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.uid) return next(new ApiError(401, 'unauthorized', 'Please log in'));
  next();
}

app.use('/api', authenticate);

// --- Health & Categories ---
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/categories', (req, res) => {
  res.json({ categories: CATEGORIES, conditions: CONDITIONS, types: ['borrow', 'rent', 'free'] });
});

// --- Auth & Users ---
app.post('/api/auth/register', (req, res, next) => {
  try {
    const name = reqStr(req.body, 'name', 2, 60);
    const email = reqStr(req.body, 'email', 3, 254).toLowerCase();
    if (!validEmail(email)) throw new ApiError(400, 'validation', 'email is not valid');
    const password = req.body.password;
    if (typeof password !== 'string') throw new ApiError(400, 'validation', 'password is required');
    if (password.length < 8 || password.length > 128) throw new ApiError(400, 'validation', 'password must be 8 to 128 characters');
    const college = reqStr(req.body, 'college', 2, 100);
    const course = reqStr(req.body, 'course', 2, 80);
    const year = reqInt(req.body, 'year', 1, 8);
    const city = reqStr(req.body, 'city', 2, 60);

    const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
    if (exists) throw new ApiError(409, 'email_taken', 'An account with this email already exists');

    const salt = crypto.randomBytes(16).toString('hex');
    const iter = 10000;
    const hash = crypto.pbkdf2Sync(password, salt, iter, 32, 'sha256').toString('hex');
    const info = db.prepare(
      'INSERT INTO users (name, email, pass_salt, pass_hash, pass_iter, college, course, year, city) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(name, email, salt, hash, iter, college, course, year, city);

    const u = db.prepare('SELECT id, name, email, college, course, year, city, created_at FROM users WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ user: formatUser(u, true) });
  } catch (e) { next(e); }
});

app.post('/api/auth/login', (req, res, next) => {
  try {
    const email = reqStr(req.body, 'email', 1, 254).toLowerCase();
    const password = req.body.password;
    if (typeof password !== 'string') throw new ApiError(400, 'validation', 'password is required');
    if (password.length > 128) throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');

    const now = Math.floor(Date.now() / 1000);
    let att = loginAttempts.get(email);
    if (att && now - att.start > 300) { loginAttempts.delete(email); att = null; }
    if (att && att.fails >= 10) throw new ApiError(429, 'too_many_attempts', 'Too many failed attempts. Try again in a few minutes.');

    const row = db.prepare('SELECT id, pass_salt, pass_hash, pass_iter FROM users WHERE email = ?').get(email);
    const salt = row ? row.pass_salt : '00000000000000000000000000000000';
    const iter = row ? row.pass_iter : 10000;
    const computed = crypto.pbkdf2Sync(password, salt, iter, 32, 'sha256').toString('hex');

    if (!row || !crypto.timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(row.pass_hash, 'hex'))) {
      if (!att) {
        if (loginAttempts.size > 10000) loginAttempts.clear();
        att = { fails: 0, start: now };
        loginAttempts.set(email, att);
      }
      att.fails++;
      throw new ApiError(401, 'invalid_credentials', 'Invalid email or password');
    }
    loginAttempts.delete(email);

    const token = crypto.randomBytes(32).toString('hex');
    const expires = now + 30 * 86400;
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha256Hex(token), row.id, expires);

    const u = db.prepare('SELECT id, name, email, college, course, year, city, created_at FROM users WHERE id = ?').get(row.id);
    res.json({ token, user: formatUser(u, true) });
  } catch (e) { next(e); }
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(req.token));
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res, next) => {
  try {
    const u = db.prepare('SELECT id, name, email, college, course, year, city, created_at FROM users WHERE id = ?').get(req.uid);
    if (!u) throw new ApiError(404, 'not_found', 'User not found');
    res.json({ user: formatUser(u, true) });
  } catch (e) { next(e); }
});

app.put('/api/me', requireAuth, (req, res, next) => {
  try {
    const name = reqStr(req.body, 'name', 2, 60);
    const college = reqStr(req.body, 'college', 2, 100);
    const course = reqStr(req.body, 'course', 2, 80);
    const year = reqInt(req.body, 'year', 1, 8);
    const city = reqStr(req.body, 'city', 2, 60);
    db.prepare('UPDATE users SET name=?, college=?, course=?, year=?, city=? WHERE id=?').run(name, college, course, year, city, req.uid);
    const u = db.prepare('SELECT id, name, email, college, course, year, city, created_at FROM users WHERE id = ?').get(req.uid);
    res.json({ user: formatUser(u, true) });
  } catch (e) { next(e); }
});

app.get('/api/users/:id', (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const u = db.prepare('SELECT id, name, college, course, year, city, created_at FROM users WHERE id = ?').get(id);
    if (!u) throw new ApiError(404, 'not_found', 'User not found');
    const st = db.prepare('SELECT COUNT(*) AS cnt, COALESCE(AVG(rating), 0) AS avg FROM reviews WHERE reviewee_id = ?').get(id);
    res.json({ ...formatUser(u, false), rating: Math.round(st.avg * 100) / 100, review_count: Number(st.cnt) });
  } catch (e) { next(e); }
});

app.get('/api/users/:id/reviews', (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const u = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
    if (!u) throw new ApiError(404, 'not_found', 'User not found');
    const reviews = db.prepare(`
      SELECT v.id, v.request_id, v.reviewer_id, u.name AS reviewer_name, v.reviewee_id, v.rating, v.comment, v.created_at
      FROM reviews v JOIN users u ON u.id = v.reviewer_id
      WHERE v.reviewee_id = ? ORDER BY v.id DESC LIMIT 100
    `).all(id).map(r => ({
      id: Number(r.id), request_id: Number(r.request_id), reviewer_id: Number(r.reviewer_id),
      reviewer_name: r.reviewer_name, reviewee_id: Number(r.reviewee_id), rating: Number(r.rating),
      comment: r.comment, created_at: r.created_at
    }));
    const st = db.prepare('SELECT COUNT(*) AS cnt, COALESCE(AVG(rating), 0) AS avg FROM reviews WHERE reviewee_id = ?').get(id);
    res.json({ reviews, rating: Math.round(st.avg * 100) / 100, review_count: Number(st.cnt) });
  } catch (e) { next(e); }
});

// --- Items ---
function searchItems(query, ownerId = null) {
  const q = (query.q || '').trim();
  const type = (query.type || '').trim().toLowerCase();
  const category = (query.category || '').trim();
  const college = (query.college || '').trim();
  const city = (query.city || '').trim();
  if (q.length > 100 || college.length > 100 || city.length > 60 || category.length > 40) {
    throw new ApiError(400, 'validation', 'A filter value is too long');
  }
  if (type && !['borrow', 'rent', 'free'].includes(type)) {
    throw new ApiError(400, 'validation', 'type must be borrow, rent or free');
  }
  const where = [];
  const params = [];
  if (ownerId !== null) { where.push('i.owner_id = ?'); params.push(ownerId); }
  if (type) { where.push('i.type = ?'); params.push(type); }
  if (category) { where.push('LOWER(i.category) = LOWER(?)'); params.push(category); }
  if (college) { where.push('LOWER(i.college) LIKE LOWER(?)'); params.push(`%${college}%`); }
  if (city) { where.push('LOWER(i.city) LIKE LOWER(?)'); params.push(`%${city}%`); }
  if (query.available === '1' || query.available === 'true') { where.push("i.status = 'available'"); }
  if (query.min_price !== undefined && query.min_price !== '') {
    const mn = Number(query.min_price);
    if (!Number.isFinite(mn) || mn < 0) throw new ApiError(400, 'validation', 'min_price must be a non negative number');
    where.push('i.price >= ?'); params.push(mn);
  }
  if (query.max_price !== undefined && query.max_price !== '') {
    const mx = Number(query.max_price);
    if (!Number.isFinite(mx) || mx < 0) throw new ApiError(400, 'validation', 'max_price must be a non negative number');
    where.push('i.price <= ?'); params.push(mx);
  }
  if (q) {
    where.push('(LOWER(i.title) LIKE LOWER(?) OR LOWER(i.description) LIKE LOWER(?) OR LOWER(i.category) LIKE LOWER(?) OR LOWER(i.college) LIKE LOWER(?) OR LOWER(i.city) LIKE LOWER(?))');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }

  let orderBy = 'i.id DESC';
  if (query.sort) {
    if (!['newest', 'price_asc', 'price_desc', 'title'].includes(query.sort)) throw new ApiError(400, 'validation', 'unknown sort');
    if (query.sort === 'price_asc') orderBy = 'i.price ASC, i.id DESC';
    else if (query.sort === 'price_desc') orderBy = 'i.price DESC, i.id DESC';
    else if (query.sort === 'title') orderBy = 'LOWER(i.title) ASC, i.id DESC';
  }

  let page = 1, perPage = 20;
  if (query.page !== undefined && query.page !== '') {
    page = Number(query.page);
    if (!Number.isInteger(page) || page < 1 || page > 100000) throw new ApiError(400, 'validation', 'page must be a whole number');
  }
  if (query.per_page !== undefined && query.per_page !== '') {
    perPage = Number(query.per_page);
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50) throw new ApiError(400, 'validation', 'per_page must be 1 to 50');
  }

  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM items i ${clause}`).get(...params).c);
  const offset = (page - 1) * perPage;
  const rows = db.prepare(`
    SELECT i.*, u.name AS owner_name
    FROM items i JOIN users u ON u.id = i.owner_id
    ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?
  `).all(...params, perPage, offset);

  return { items: rows.map(formatItem), total, page, per_page: perPage };
}

function readItemFields(body) {
  const title = reqStr(body, 'title', 3, 100);
  const description = reqStr(body, 'description', 0, 1000, true);
  const rawCat = reqStr(body, 'category', 1, 40);
  const category = CATEGORIES.find(c => c.toLowerCase() === rawCat.toLowerCase());
  if (!category) throw new ApiError(400, 'validation', 'category is not one of the allowed values');
  const rawCond = reqStr(body, 'condition', 1, 20);
  const condition = CONDITIONS.find(c => c.toLowerCase() === rawCond.toLowerCase());
  if (!condition) throw new ApiError(400, 'validation', 'condition is not one of the allowed values');
  const type = reqStr(body, 'type', 1, 10).toLowerCase();
  if (!['borrow', 'rent', 'free'].includes(type)) throw new ApiError(400, 'validation', 'type must be borrow, rent or free');
  let price = 0;
  if (type === 'rent') {
    const p = optNum(body, 'price', 0, 100000, 0);
    if (p <= 0) throw new ApiError(400, 'validation', 'price must be greater than 0 for rentals');
    price = Math.round(p * 100) / 100;
  }
  const college = reqStr(body, 'college', 2, 100);
  const city = reqStr(body, 'city', 2, 60);
  const pickup = reqStr(body, 'pickup', 0, 200);
  const instructions = reqStr(body, 'instructions', 0, 300, true);
  const image_url = reqStr(body, 'image_url', 0, 500);
  if (image_url && !/^https:\/\/[^\s"'<>\\]+$/.test(image_url)) {
    throw new ApiError(400, 'validation', 'image_url must be a plain https link');
  }
  return { title, description, category, condition, type, price, college, city, pickup, instructions, image_url };
}

app.get('/api/items', (req, res, next) => {
  try { res.json(searchItems(req.query)); } catch (e) { next(e); }
});

app.post('/api/items', requireAuth, (req, res, next) => {
  try {
    const f = readItemFields(req.body);
    const info = db.prepare(`
      INSERT INTO items (owner_id, title, description, category, item_condition, type, price, college, city, pickup, instructions, image_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(req.uid, f.title, f.description, f.category, f.condition, f.type, f.price, f.college, f.city, f.pickup, f.instructions, f.image_url);
    const row = db.prepare('SELECT i.*, u.name AS owner_name FROM items i JOIN users u ON u.id = i.owner_id WHERE i.id = ?').get(info.lastInsertRowid);
    res.status(201).json({ item: formatItem(row) });
  } catch (e) { next(e); }
});

app.get('/api/items/:id', (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const row = db.prepare('SELECT i.*, u.name AS owner_name FROM items i JOIN users u ON u.id = i.owner_id WHERE i.id = ?').get(id);
    if (!row) throw new ApiError(404, 'not_found', 'Item not found');
    const st = db.prepare('SELECT COUNT(*) AS cnt, COALESCE(AVG(rating), 0) AS avg FROM reviews WHERE reviewee_id = ?').get(row.owner_id);
    const wish = req.uid ? !!db.prepare('SELECT 1 FROM wishlist WHERE user_id = ? AND item_id = ?').get(req.uid, id) : false;
    res.json({
      item: {
        ...formatItem(row),
        owner_rating: Math.round(st.avg * 100) / 100,
        owner_review_count: Number(st.cnt),
        wishlisted: wish
      }
    });
  } catch (e) { next(e); }
});

app.put('/api/items/:id', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const cur = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!cur) throw new ApiError(404, 'not_found', 'Item not found');
    if (Number(cur.owner_id) !== req.uid) throw new ApiError(403, 'forbidden', 'Only the owner can change this item');
    if (cur.status !== 'available') throw new ApiError(409, 'item_in_use', 'This item is reserved or given away and cannot be edited');
    const f = readItemFields(req.body);
    db.prepare(`
      UPDATE items SET title=?, description=?, category=?, item_condition=?, type=?, price=?, college=?, city=?, pickup=?, instructions=?, image_url=?
      WHERE id=?
    `).run(f.title, f.description, f.category, f.condition, f.type, f.price, f.college, f.city, f.pickup, f.instructions, f.image_url, id);
    const row = db.prepare('SELECT i.*, u.name AS owner_name FROM items i JOIN users u ON u.id = i.owner_id WHERE i.id = ?').get(id);
    res.json({ item: formatItem(row) });
  } catch (e) { next(e); }
});

app.delete('/api/items/:id', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const cur = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!cur) throw new ApiError(404, 'not_found', 'Item not found');
    if (Number(cur.owner_id) !== req.uid) throw new ApiError(403, 'forbidden', 'Only the owner can delete this item');
    const active = db.prepare("SELECT 1 FROM requests WHERE item_id = ? AND status IN ('accepted','handed_over')").get(id);
    if (active) throw new ApiError(409, 'item_in_use', 'This item has an active exchange and cannot be deleted');
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get('/api/me/items', requireAuth, (req, res, next) => {
  try { res.json(searchItems(req.query, req.uid)); } catch (e) { next(e); }
});

// --- Requests & Messages ---
const REQ_SELECT = `
  SELECT r.*, i.title AS item_title, i.type AS item_type, ru.name AS requester_name, ou.name AS owner_name
  FROM requests r
  JOIN items i ON i.id = r.item_id
  JOIN users ru ON ru.id = r.requester_id
  JOIN users ou ON ou.id = r.owner_id
`;

function loadRequestForParticipant(uid, id) {
  const r = db.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(id);
  if (!r || (Number(r.requester_id) !== uid && Number(r.owner_id) !== uid)) {
    throw new ApiError(404, 'not_found', 'Request not found');
  }
  return r;
}

app.post('/api/items/:id/requests', requireAuth, (req, res, next) => {
  try {
    const itemId = parseId(req.params.id);
    const it = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
    if (!it) throw new ApiError(404, 'not_found', 'Item not found');
    if (Number(it.owner_id) === req.uid) throw new ApiError(400, 'own_item', 'You cannot request your own item');
    if (it.status !== 'available') throw new ApiError(409, 'item_unavailable', 'This item is not available right now');

    const message = reqStr(req.body, 'message', 0, 500, true);
    let start = '', end = '', total = 0;
    if (it.type !== 'free') {
      start = reqStr(req.body, 'start_date', 1, 10);
      end = reqStr(req.body, 'end_date', 1, 10);
      if (!validDate(start) || !validDate(end)) throw new ApiError(400, 'validation', 'dates must look like YYYY-MM-DD');
      const s = dateToDays(start), e = dateToDays(end);
      if (s < todayDays()) throw new ApiError(400, 'validation', 'start_date cannot be in the past');
      if (e < s) throw new ApiError(400, 'validation', 'end_date cannot be before start_date');
      const days = e - s + 1;
      if (days > 60) throw new ApiError(400, 'validation', 'A request can cover at most 60 days');
      if (it.type === 'rent') total = Math.round(Number(it.price) * days * 100) / 100;
    }

    const dup = db.prepare("SELECT 1 FROM requests WHERE item_id = ? AND requester_id = ? AND status IN ('pending','accepted','handed_over')").get(itemId, req.uid);
    if (dup) throw new ApiError(409, 'duplicate_request', 'You already have an open request for this item');

    const info = db.prepare(`
      INSERT INTO requests (item_id, requester_id, owner_id, start_date, end_date, message, total_price)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(itemId, req.uid, it.owner_id, start, end, message, total);

    const r = db.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(info.lastInsertRowid);
    notify(r.owner_id, 'request_received', `${r.requester_name} asked for your "${r.item_title}"`, r.id);
    res.status(201).json({ request: formatRequest(r) });
  } catch (e) { next(e); }
});

app.get('/api/me/requests/sent', requireAuth, (req, res) => {
  const rows = db.prepare(`${REQ_SELECT} WHERE r.requester_id = ? ORDER BY r.id DESC LIMIT 200`).all(req.uid);
  res.json({ requests: rows.map(formatRequest) });
});

app.get('/api/me/requests/received', requireAuth, (req, res) => {
  const rows = db.prepare(`${REQ_SELECT} WHERE r.owner_id = ? ORDER BY r.id DESC LIMIT 200`).all(req.uid);
  res.json({ requests: rows.map(formatRequest) });
});

app.get('/api/requests/:id', requireAuth, (req, res, next) => {
  try {
    const r = loadRequestForParticipant(req.uid, parseId(req.params.id));
    res.json({ request: formatRequest(r) });
  } catch (e) { next(e); }
});

for (const action of ['accept', 'reject', 'cancel', 'handover', 'return']) {
  app.post(`/api/requests/:id/${action}`, requireAuth, (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const r = loadRequestForParticipant(req.uid, id);
      const isOwner = Number(r.owner_id) === req.uid;
      const needOwner = () => { if (!isOwner) throw new ApiError(403, 'forbidden', 'Only the owner can do this'); };
      const needState = (s) => { if (r.status !== s) throw new ApiError(409, 'wrong_state', `This request is ${r.status}, so that action is not possible`); };

      if (action === 'accept') {
        needOwner(); needState('pending');
        const it = db.prepare('SELECT status FROM items WHERE id = ?').get(r.item_id);
        if (!it || it.status !== 'available') throw new ApiError(409, 'item_unavailable', 'This item is not available right now');
        db.exec('BEGIN');
        try {
          if (db.prepare("UPDATE requests SET status='accepted', updated_at=datetime('now') WHERE id=? AND status='pending'").run(id).changes !== 1)
            throw new ApiError(409, 'conflict', 'The request changed while you were working. Reload and try again.');
          if (db.prepare("UPDATE items SET status='reserved' WHERE id=? AND status='available'").run(r.item_id).changes !== 1)
            throw new ApiError(409, 'conflict', 'The item changed while you were working. Reload and try again.');
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        notify(r.requester_id, 'request_accepted', `${r.owner_name} accepted your request for "${r.item_title}"`, id);
      } else if (action === 'reject') {
        needOwner(); needState('pending');
        db.prepare("UPDATE requests SET status='rejected', updated_at=datetime('now') WHERE id=? AND status='pending'").run(id);
        notify(r.requester_id, 'request_rejected', `${r.owner_name} declined your request for "${r.item_title}"`, id);
      } else if (action === 'cancel') {
        if (isOwner) throw new ApiError(403, 'forbidden', 'Only the requester can cancel');
        if (r.status !== 'pending' && r.status !== 'accepted') needState('pending');
        const wasAccepted = r.status === 'accepted';
        db.exec('BEGIN');
        try {
          db.prepare("UPDATE requests SET status='cancelled', updated_at=datetime('now') WHERE id=? AND status=?").run(id, r.status);
          if (wasAccepted) db.prepare("UPDATE items SET status='available' WHERE id=? AND status='reserved'").run(r.item_id);
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        notify(r.owner_id, 'request_cancelled', `${r.requester_name} cancelled the request for "${r.item_title}"`, id);
      } else if (action === 'handover') {
        needOwner(); needState('accepted');
        db.exec('BEGIN');
        try {
          db.prepare("UPDATE requests SET status='handed_over', updated_at=datetime('now') WHERE id=? AND status='accepted'").run(id);
          if (r.item_type === 'free') db.prepare("UPDATE items SET status='given' WHERE id=? AND status='reserved'").run(r.item_id);
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        notify(r.requester_id, 'handed_over', `"${r.item_title}" was marked as handed over`, id);
      } else if (action === 'return') {
        needOwner(); needState('handed_over');
        if (r.item_type === 'free') throw new ApiError(409, 'wrong_state', 'Giveaways are not returned');
        db.exec('BEGIN');
        try {
          db.prepare("UPDATE requests SET status='returned', updated_at=datetime('now') WHERE id=? AND status='handed_over'").run(id);
          db.prepare("UPDATE items SET status='available' WHERE id=? AND status='reserved'").run(r.item_id);
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        notify(r.requester_id, 'returned', `"${r.item_title}" was marked as returned`, id);
      }

      const updated = db.prepare(`${REQ_SELECT} WHERE r.id = ?`).get(id);
      res.json({ request: formatRequest(updated) });
    } catch (e) { next(e); }
  });
}

app.get('/api/requests/:id/messages', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    loadRequestForParticipant(req.uid, id);
    const after = req.query.after ? Number(req.query.after) : 0;
    if (!Number.isFinite(after) || after < 0) throw new ApiError(400, 'validation', 'after must be a non negative number');
    const msgs = db.prepare(`
      SELECT m.id, m.request_id, m.sender_id, u.name AS sender_name, m.body, m.created_at
      FROM messages m JOIN users u ON u.id = m.sender_id
      WHERE m.request_id = ? AND m.id > ? ORDER BY m.id LIMIT 200
    `).all(id, after).map(m => ({
      id: Number(m.id), request_id: Number(m.request_id), sender_id: Number(m.sender_id),
      sender_name: m.sender_name, body: m.body, created_at: m.created_at
    }));
    res.json({ messages: msgs });
  } catch (e) { next(e); }
});

app.post('/api/requests/:id/messages', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const r = loadRequestForParticipant(req.uid, id);
    if (r.status === 'rejected' || r.status === 'cancelled') {
      throw new ApiError(409, 'conversation_closed', 'This request is closed, so messages are disabled');
    }
    const body = reqStr(req.body, 'body', 1, 1000, true);
    const info = db.prepare('INSERT INTO messages (request_id, sender_id, body) VALUES (?, ?, ?)').run(id, req.uid, body);
    const m = db.prepare(`
      SELECT m.id, m.request_id, m.sender_id, u.name AS sender_name, m.body, m.created_at
      FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?
    `).get(info.lastInsertRowid);
    const other = req.uid === Number(r.owner_id) ? r.requester_id : r.owner_id;
    notify(other, 'message', `${m.sender_name} sent a message about "${r.item_title}"`, id);
    res.status(201).json({
      message: {
        id: Number(m.id), request_id: Number(m.request_id), sender_id: Number(m.sender_id),
        sender_name: m.sender_name, body: m.body, created_at: m.created_at
      }
    });
  } catch (e) { next(e); }
});

app.post('/api/requests/:id/reviews', requireAuth, (req, res, next) => {
  try {
    const requestId = parseId(req.params.id);
    const rating = reqInt(req.body, 'rating', 1, 5);
    const comment = reqStr(req.body, 'comment', 0, 500, true);
    const r = db.prepare(`
      SELECT r.requester_id, r.owner_id, r.status, i.type
      FROM requests r JOIN items i ON i.id = r.item_id WHERE r.id = ?
    `).get(requestId);
    if (!r || (req.uid !== Number(r.requester_id) && req.uid !== Number(r.owner_id))) {
      throw new ApiError(404, 'not_found', 'Request not found');
    }
    const done = r.status === 'returned' || (r.type === 'free' && r.status === 'handed_over');
    if (!done) throw new ApiError(409, 'wrong_state', 'You can review once the exchange is finished');
    const reviewee = req.uid === Number(r.owner_id) ? r.requester_id : r.owner_id;
    const dup = db.prepare('SELECT 1 FROM reviews WHERE request_id = ? AND reviewer_id = ?').get(requestId, req.uid);
    if (dup) throw new ApiError(409, 'duplicate_review', 'You already reviewed this exchange');

    const info = db.prepare('INSERT INTO reviews (request_id, reviewer_id, reviewee_id, rating, comment) VALUES (?, ?, ?, ?, ?)').run(requestId, req.uid, reviewee, rating, comment);
    const v = db.prepare(`
      SELECT v.id, v.request_id, v.reviewer_id, u.name AS reviewer_name, v.reviewee_id, v.rating, v.comment, v.created_at
      FROM reviews v JOIN users u ON u.id = v.reviewer_id WHERE v.id = ?
    `).get(info.lastInsertRowid);
    res.status(201).json({
      review: {
        id: Number(v.id), request_id: Number(v.request_id), reviewer_id: Number(v.reviewer_id),
        reviewer_name: v.reviewer_name, reviewee_id: Number(v.reviewee_id), rating: Number(v.rating),
        comment: v.comment, created_at: v.created_at
      }
    });
  } catch (e) { next(e); }
});

// --- Wishlist, Notifications, Reports ---
app.get('/api/me/wishlist', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT i.*, u.name AS owner_name
    FROM wishlist w
    JOIN items i ON i.id = w.item_id
    JOIN users u ON u.id = i.owner_id
    WHERE w.user_id = ? ORDER BY w.created_at DESC, w.rowid DESC
  `).all(req.uid);
  res.json({ items: rows.map(formatItem) });
});

app.post('/api/wishlist/:id', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(id)) throw new ApiError(404, 'not_found', 'Item not found');
    db.prepare('INSERT OR IGNORE INTO wishlist (user_id, item_id) VALUES (?, ?)').run(req.uid, id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.delete('/api/wishlist/:id', requireAuth, (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    db.prepare('DELETE FROM wishlist WHERE user_id = ? AND item_id = ?').run(req.uid, id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get('/api/me/notifications', requireAuth, (req, res) => {
  const notifications = db.prepare(`
    SELECT id, user_id, kind, text, COALESCE(request_id, 0) AS request_id, is_read, created_at
    FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50
  `).all(req.uid).map(n => ({
    id: Number(n.id), kind: n.kind, text: n.text, request_id: Number(n.request_id),
    read: n.is_read !== 0, created_at: n.created_at
  }));
  const unread = Number(db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0').get(req.uid).c);
  res.json({ notifications, unread });
});

app.post('/api/me/notifications/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.uid);
  res.json({ ok: true });
});

app.post('/api/reports', requireAuth, (req, res, next) => {
  try {
    const type = reqStr(req.body, 'target_type', 1, 10).toLowerCase();
    const target = reqInt(req.body, 'target_id', 1, 1000000000000);
    const reason = reqStr(req.body, 'reason', 3, 500, true);
    if (type === 'item') {
      const it = db.prepare('SELECT owner_id FROM items WHERE id = ?').get(target);
      if (!it) throw new ApiError(404, 'not_found', 'Item not found');
      if (Number(it.owner_id) === req.uid) throw new ApiError(400, 'validation', 'You cannot report your own item');
    } else if (type === 'user') {
      if (target === req.uid) throw new ApiError(400, 'validation', 'You cannot report yourself');
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(target)) throw new ApiError(404, 'not_found', 'User not found');
    } else {
      throw new ApiError(400, 'validation', 'target_type must be item or user');
    }
    const info = db.prepare('INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?)').run(req.uid, type, target, reason);
    res.status(201).json({ report_id: Number(info.lastInsertRowid) });
  } catch (e) { next(e); }
});

// SPA fallback
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Global error handler
app.use((err, req, res, next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'invalid_json', message: 'Invalid JSON' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on the server' } });
});

app.listen(PORT, () => {
  console.log(`Borrow & Give running at http://localhost:${PORT}`);
});
