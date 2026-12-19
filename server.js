import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import {
  clearAdminCookie,
  createPrivateUnlockToken,
  hashPassword,
  isAdminRequest,
  setAdminCookie,
  verifyPassword,
  verifyPrivateUnlockToken,
} from './auth.js';
import {
  createItem,
  deleteItemById,
  getCategoryCounts,
  getRawItemById,
  getSetting,
  initDb,
  listItems,
  serializeItem,
  setSetting,
} from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_FILE_SIZE_MB = Math.max(1, Number(process.env.MAX_FILE_SIZE_MB) || 500);
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
const MAX_TEXT_FIELD_BYTES = 100 * 1024 * 1024; // 100MB (~15M+ words)

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

initDb({
  dataDir: DATA_DIR,
  defaultAdminPassword: process.env.ADMIN_PASSWORD || '',
  envSessionSecret: process.env.SESSION_SECRET || '',
});

const getSessionSecret = () => getSetting('session_secret');

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const extRaw = path.extname(file.originalname || '');
    const safeExt = /^\.[a-zA-Z0-9]{1,12}$/.test(extRaw) ? extRaw.toLowerCase() : '';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  defParamCharset: 'utf8',
  defCharset: 'utf8',
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    fieldSize: MAX_TEXT_FIELD_BYTES,
  },
});

function maybeMultipartUpload(req, res, next) {
  if (req.is('multipart/form-data')) {
    return upload.single('file')(req, res, next);
  }
  return next();
}

function removeFileQuietly(diskName) {
  if (!diskName) return;
  const resolved = path.resolve(UPLOADS_DIR, path.basename(diskName));
  if (!resolved.startsWith(path.resolve(UPLOADS_DIR))) return;
  fs.promises.unlink(resolved).catch(() => {});
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'download')).replace(/[\r\n\0]/g, '_').trim();
  return base || 'download';
}

function normalizeLink(rawLink) {
  const trimmed = String(rawLink || '').trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (!/\s/.test(candidate) && candidate.includes('.')) {
      candidate = `https://${candidate}`;
    } else {
      throw new Error('Link must start with http:// or https://');
    }
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Please enter a valid URL (e.g. https://example.com)');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// links are allowed');
  }
  return parsed.toString();
}

function countWords(text) {
  if (!text || typeof text !== 'string') return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const isWhitespace =
      code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
    if (isWhitespace) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count += 1;
    }
  }
  return count;
}

// SSE connected clients for live board updates
const sseClients = new Set();

function broadcastItemCreated(rawRow) {
  const counts = getCategoryCounts();
  for (const client of sseClients) {
    try {
      const payload = JSON.stringify({
        item: serializeItem(rawRow, { isAdmin: client.isAdmin, unlockedPrivate: false }),
        counts,
      });
      client.res.write(`event: item_created\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

function broadcastItemDeleted(id) {
  const counts = getCategoryCounts();
  const payload = JSON.stringify({ id, counts });
  for (const client of sseClients) {
    try {
      client.res.write(`event: item_deleted\ndata: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

// Simple rate limiting for admin login & private unlock attempts
const rateBuckets = new Map();
const MAX_FAILURES = 15;
const RATE_WINDOW_MS = 60 * 1000;

function checkRateLimit(key) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry) return true;
  if (now - entry.firstAt > RATE_WINDOW_MS) {
    rateBuckets.delete(key);
    return true;
  }
  return entry.count < MAX_FAILURES;
}

function recordFailure(key) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now - entry.firstAt > RATE_WINDOW_MS) {
    rateBuckets.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

function clearFailures(key) {
  rateBuckets.delete(key);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function escapeAttr(val) {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getBaseOrigin(req) {
  const configured = (process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // fallback to request host
    }
  }
  const proto = req.headers['x-forwarded-proto']?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.get('host') || `localhost:${PORT}`).replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

const INDEX_HTML_TEMPLATE = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

app.get('/', (_req, res) => {
  const gscCode = (process.env.GOOGLE_SITE_VERIFICATION || '').trim();
  const metaTag = gscCode
    ? `<meta name="google-site-verification" content="${escapeAttr(gscCode)}" />`
    : '';
  const html = INDEX_HTML_TEMPLATE.replace('<!-- GOOGLE_SITE_VERIFICATION -->', metaTag);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.get(['/admin', '/admin/'], (_req, res) => {
  const html = INDEX_HTML_TEMPLATE.replace(
    '<!-- GOOGLE_SITE_VERIFICATION -->',
    '<meta name="robots" content="noindex, nofollow" />'
  );
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.get('/robots.txt', (req, res) => {
  const origin = getBaseOrigin(req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(
    `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\n\nSitemap: ${origin}/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (req, res) => {
  const origin = getBaseOrigin(req);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.send(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <url>\n` +
      `    <loc>${escapeAttr(origin)}/</loc>\n` +
      `    <changefreq>daily</changefreq>\n` +
      `    <priority>1.0</priority>\n` +
      `  </url>\n` +
      `</urlset>\n`
  );
});

app.use(express.static(PUBLIC_DIR));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, maxFileSizeMb: MAX_FILE_SIZE_MB, time: new Date().toISOString() });
});

app.get('/api/events', (req, res) => {
  const isAdmin = isAdminRequest(req, getSessionSecret());
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const client = { res, isAdmin };
  sseClients.add(client);

  res.write(`event: connected\ndata: ${JSON.stringify({ isAdmin })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(client);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(client);
  });
});

// Admin auth endpoints (Admin can delete anything; Admin CANNOT view Private items without item password)
app.get('/api/admin/status', (req, res) => {
  const isAdmin = isAdminRequest(req, getSessionSecret());
  res.json({
    isAdmin,
    usingDefaultPassword: isAdmin ? getSetting('is_default_admin_password') === '1' : false,
  });
});

app.post('/api/admin/login', (req, res) => {
  const ip = `admin:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ip)) {
    return res.status(429).json({
      error: 'Too many failed login attempts. Please wait 1 minute and try again.',
    });
  }

  const password = String(req.body?.password || '');
  const storedHash = getSetting('admin_password_hash');

  if (!password || !verifyPassword(password, storedHash)) {
    recordFailure(ip);
    return res.status(401).json({ error: 'Invalid admin password.' });
  }

  clearFailures(ip);
  setAdminCookie(req, res, getSessionSecret());
  return res.json({
    ok: true,
    isAdmin: true,
    usingDefaultPassword: getSetting('is_default_admin_password') === '1',
  });
});

app.post('/api/admin/logout', (req, res) => {
  clearAdminCookie(req, res);
  res.json({ ok: true, isAdmin: false });
});

app.post('/api/admin/password', (req, res) => {
  if (!isAdminRequest(req, getSessionSecret())) {
    return res.status(403).json({ error: 'Admin login required.' });
  }

  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const storedHash = getSetting('admin_password_hash');

  if (!verifyPassword(currentPassword, storedHash)) {
    return res.status(401).json({ error: 'Current admin password is incorrect.' });
  }
  if (newPassword.trim().length < 4) {
    return res.status(400).json({ error: 'New password must be at least 4 characters.' });
  }

  setSetting('admin_password_hash', hashPassword(newPassword));
  setSetting('is_default_admin_password', '0');
  return res.json({ ok: true, usingDefaultPassword: false });
});

// List items
app.get('/api/items', (req, res) => {
  const isAdmin = isAdminRequest(req, getSessionSecret());
  const category = String(req.query.category || 'all').toLowerCase();
  const search = String(req.query.search || '');

  const items = listItems({ category, search, isAdmin });
  const counts = getCategoryCounts();

  res.json({
    items,
    counts,
    isAdmin,
    maxFileSizeMb: MAX_FILE_SIZE_MB,
  });
});

// Unlock a Private item using its password (works for anyone with password; Admin cannot bypass)
app.post('/api/items/:id/unlock', (req, res) => {
  const row = getRawItemById(req.params.id);
  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  const isAdmin = isAdminRequest(req, getSessionSecret());
  if (row.category !== 'private') {
    return res.json({
      ok: true,
      item: serializeItem(row, { isAdmin, unlockedPrivate: true }),
      unlockToken: '',
    });
  }

  const rateKey = `unlock:${req.ip || 'unknown'}:${row.id}`;
  if (!checkRateLimit(rateKey)) {
    return res.status(429).json({
      error: 'Too many wrong password attempts. Please wait a minute and try again.',
    });
  }

  const password = String(req.body?.password || '');
  if (!password) {
    return res.status(401).json({ error: 'Please enter the password to unlock this Private drop.' });
  }

  if (!verifyPassword(password, row.delete_password_hash)) {
    recordFailure(rateKey);
    return res.status(403).json({ error: 'Incorrect password.' });
  }

  clearFailures(rateKey);
  const unlockToken = createPrivateUnlockToken(row.id, getSessionSecret());

  return res.json({
    ok: true,
    item: serializeItem(row, { isAdmin, unlockedPrivate: true }),
    unlockToken,
  });
});

// Get single item (accepts unlock token for Private items)
app.get('/api/items/:id', (req, res) => {
  const isAdmin = isAdminRequest(req, getSessionSecret());
  const row = getRawItemById(req.params.id);

  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  if (row.category === 'private') {
    const token = String(req.query.token || req.headers['x-unlock-token'] || '');
    const unlocked = verifyPrivateUnlockToken(token, row.id, getSessionSecret());
    if (!unlocked) {
      return res.status(403).json({
        error: 'This drop is Private. Enter its password to view.',
      });
    }
    return res.json({ item: serializeItem(row, { isAdmin, unlockedPrivate: true }) });
  }

  return res.json({ item: serializeItem(row, { isAdmin, unlockedPrivate: false }) });
});

// Download or safely preview attached file
app.get('/api/items/:id/download', (req, res) => {
  const row = getRawItemById(req.params.id);

  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  if (row.category === 'private') {
    const token = String(req.query.token || req.headers['x-unlock-token'] || '');
    const unlocked = verifyPrivateUnlockToken(token, row.id, getSessionSecret());
    if (!unlocked) {
      return res.status(403).json({
        error: 'This file is Private. Unlock it with the password first.',
      });
    }
  }

  if (!row.file_disk_name) {
    return res.status(404).json({ error: 'No file attached to this item.' });
  }

  const filePath = path.resolve(UPLOADS_DIR, path.basename(row.file_disk_name));
  if (!filePath.startsWith(path.resolve(UPLOADS_DIR)) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File no longer exists on disk.' });
  }

  const originalName = sanitizeFileName(row.file_original_name);
  const inlineRequested = req.query.inline === '1';
  const canServeInline = inlineRequested && SAFE_INLINE_IMAGE_MIMES.has(row.file_mime);

  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (canServeInline) {
    res.setHeader('Content-Type', row.file_mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(originalName)}`);
    return res.sendFile(filePath);
  }

  return res.download(filePath, originalName);
});

// Create item (Link, Unlimited-word Text/SMS, and/or File)
app.post('/api/items', maybeMultipartUpload, (req, res) => {
  const uploadedFile = req.file || null;
  const cleanupUploadedOnError = () => {
    if (uploadedFile?.filename) {
      removeFileQuietly(uploadedFile.filename);
    }
  };

  try {
    const title = String(req.body?.title || '').trim();
    const sender = String(req.body?.sender || '').trim();
    const category = String(req.body?.category || 'public').trim().toLowerCase();
    const rawLink = String(req.body?.primaryLink || '').trim();
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const itemPassword = String(req.body?.password ?? req.body?.deletePassword ?? '');

    if (!title) {
      cleanupUploadedOnError();
      return res.status(400).json({ error: 'Title is required so everyone knows what this drop is about.' });
    }
    if (title.length > 200) {
      cleanupUploadedOnError();
      return res.status(400).json({ error: 'Title must be 200 characters or fewer.' });
    }
    if (sender.length > 100) {
      cleanupUploadedOnError();
      return res.status(400).json({ error: 'Sender name must be 100 characters or fewer.' });
    }
    if (!['public', 'protected', 'private'].includes(category)) {
      cleanupUploadedOnError();
      return res.status(400).json({ error: 'Category must be public, protected, or private.' });
    }
    if ((category === 'protected' || category === 'private') && !itemPassword) {
      cleanupUploadedOnError();
      return res.status(400).json({
        error: `A password is required for ${category === 'private' ? 'Private' : 'Protected'} drops.`,
      });
    }

    let primaryLink = '';
    if (rawLink) {
      primaryLink = normalizeLink(rawLink);
    }

    const hasTextContent = content.trim().length > 0;
    const hasFile = Boolean(uploadedFile);

    if (!primaryLink && !hasTextContent && !hasFile) {
      cleanupUploadedOnError();
      return res.status(400).json({
        error: 'Please provide at least a Link, Text/Message, or File to send.',
      });
    }

    const wordCount = countWords(content);
    const createdRow = createItem({
      id: crypto.randomUUID(),
      title,
      sender,
      category,
      primaryLink,
      content,
      wordCount,
      fileDiskName: uploadedFile ? uploadedFile.filename : '',
      fileOriginalName: uploadedFile ? sanitizeFileName(uploadedFile.originalname) : '',
      fileSize: uploadedFile ? uploadedFile.size : 0,
      fileMime: uploadedFile ? uploadedFile.mimetype : '',
      deletePasswordHash:
        category === 'protected' || category === 'private' ? hashPassword(itemPassword) : '',
      createdAt: new Date().toISOString(),
    });

    broadcastItemCreated(createdRow);

    const isAdmin = isAdminRequest(req, getSessionSecret());
    return res.status(201).json({
      ok: true,
      item: serializeItem(createdRow, { isAdmin, unlockedPrivate: false }),
      counts: getCategoryCounts(),
    });
  } catch (err) {
    cleanupUploadedOnError();
    return res.status(400).json({ error: err.message || 'Could not save item.' });
  }
});

// Delete item
// - public: anyone
// - protected / private: item password OR Admin
app.delete('/api/items/:id', (req, res) => {
  const isAdmin = isAdminRequest(req, getSessionSecret());
  const row = getRawItemById(req.params.id);

  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  if ((row.category === 'protected' || row.category === 'private') && !isAdmin) {
    const providedPassword = String(
      req.body?.password ?? req.headers['x-delete-password'] ?? ''
    );
    if (!providedPassword) {
      return res.status(401).json({
        error: `Password is required to delete this ${row.category === 'private' ? 'Private' : 'Protected'} drop.`,
      });
    }
    if (!verifyPassword(providedPassword, row.delete_password_hash)) {
      return res.status(403).json({ error: 'Incorrect password.' });
    }
  }

  if (row.file_disk_name) {
    removeFileQuietly(row.file_disk_name);
  }
  deleteItemById(row.id);
  broadcastItemDeleted(row.id);

  return res.json({
    ok: true,
    id: row.id,
    counts: getCategoryCounts(),
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `File exceeds maximum allowed size of ${MAX_FILE_SIZE_MB} MB.`,
      });
    }
    if (err.code === 'LIMIT_FIELD_VALUE') {
      return res.status(413).json({ error: 'Text content exceeded server buffer limit.' });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large.' });
  }
  return res.status(500).json({ error: err?.message || 'Internal server error.' });
});

function getLocalLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Nav server running on http://localhost:${PORT}`);
  const lanUrls = getLocalLanUrls(PORT);
  if (lanUrls.length > 0) {
    console.log(`Share on local Wi-Fi / devices: ${lanUrls.join(', ')}`);
  }
});

export { app, server };
