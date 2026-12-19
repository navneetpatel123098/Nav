import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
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
  getDbMode,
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

const IS_VERCEL = Boolean(process.env.VERCEL);
const PORT = Number(process.env.PORT) || 3000;
const DATABASE_URL =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  '';
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';
const USE_BLOB = Boolean(BLOB_TOKEN);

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

if (!USE_BLOB && !IS_VERCEL) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

let initPromise = null;
function ensureInitialized() {
  if (!initPromise) {
    initPromise = initDb({
      dataDir: DATA_DIR,
      databaseUrl: DATABASE_URL,
      defaultAdminPassword: process.env.ADMIN_PASSWORD || '',
      envSessionSecret: process.env.SESSION_SECRET || '',
    }).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

const getSessionSecret = () => getSetting('session_secret');

const SAFE_INLINE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
]);

function isBlobUrl(value) {
  return typeof value === 'string' && value.startsWith('https://');
}

const storage = USE_BLOB
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (_req, _file, cb) => {
        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        cb(null, UPLOADS_DIR);
      },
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
    fileSize: USE_BLOB ? 4 * 1024 * 1024 : MAX_FILE_SIZE_BYTES,
    fieldSize: MAX_TEXT_FIELD_BYTES,
  },
});

function maybeMultipartUpload(req, res, next) {
  if (req.is('multipart/form-data')) {
    return upload.single('file')(req, res, next);
  }
  return next();
}

function removeLocalFileQuietly(diskName) {
  if (!diskName || isBlobUrl(diskName)) return;
  const resolved = path.resolve(UPLOADS_DIR, path.basename(diskName));
  if (!resolved.startsWith(path.resolve(UPLOADS_DIR))) return;
  fs.promises.unlink(resolved).catch(() => {});
}

async function removeStoredFileQuietly(diskName) {
  if (!diskName) return;
  if (isBlobUrl(diskName)) {
    if (!BLOB_TOKEN) return;
    try {
      const { del } = await import('@vercel/blob');
      await del(diskName, { token: BLOB_TOKEN });
    } catch {
      // ignore cleanup failures
    }
    return;
  }
  removeLocalFileQuietly(diskName);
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

// SSE connected clients for live board updates (active on persistent servers)
const sseClients = new Set();

async function broadcastItemCreated(rawRow) {
  if (sseClients.size === 0) return;
  const counts = await getCategoryCounts();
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

async function broadcastItemDeleted(id) {
  if (sseClients.size === 0) return;
  const counts = await getCategoryCounts();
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

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    isVercel: IS_VERCEL,
    dbConfigured: Boolean(DATABASE_URL) || !IS_VERCEL,
    dbMode: DATABASE_URL ? 'postgres' : IS_VERCEL ? 'missing' : 'sqlite',
    storageMode: USE_BLOB ? 'blob' : IS_VERCEL ? 'missing' : 'local',
    maxFileSizeMb: USE_BLOB ? 4 : MAX_FILE_SIZE_MB,
    time: new Date().toISOString(),
  });
});

// Ensure DB is ready before any data-dependent /api route runs
app.use('/api', async (_req, _res, next) => {
  try {
    await ensureInitialized();
    next();
  } catch (err) {
    next(err);
  }
});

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

app.get('/api/events', async (req, res) => {
  if (IS_VERCEL) {
    // Serverless environments do not keep SSE connections alive indefinitely
    return res.status(204).end();
  }
  const secret = await getSessionSecret();
  const isAdmin = isAdminRequest(req, secret);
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

// Client-side direct upload handler for Vercel Blob (bypasses 4.5 MB serverless body limit)
app.post('/api/blob/upload', async (req, res) => {
  if (!USE_BLOB) {
    return res.status(400).json({ error: 'Blob storage is not configured.' });
  }
  try {
    const { handleUpload } = await import('@vercel/blob/client');
    const jsonResponse = await handleUpload({
      body: req.body,
      request: req,
      token: BLOB_TOKEN,
      onBeforeGenerateToken: async () => ({
        addRandomSuffix: true,
        maximumSizeInBytes: MAX_FILE_SIZE_BYTES,
      }),
      onUploadCompleted: async () => {},
    });
    return res.json(jsonResponse);
  } catch (err) {
    return res.status(400).json({ error: err?.message || 'Blob upload authorization failed.' });
  }
});

// Admin auth endpoints
app.get('/api/admin/status', async (req, res) => {
  const secret = await getSessionSecret();
  const isAdmin = isAdminRequest(req, secret);
  res.json({
    isAdmin,
    usingDefaultPassword: isAdmin ? (await getSetting('is_default_admin_password')) === '1' : false,
  });
});

app.post('/api/admin/login', async (req, res) => {
  const ip = `admin:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ip)) {
    return res.status(429).json({
      error: 'Too many failed login attempts. Please wait 1 minute and try again.',
    });
  }

  const password = String(req.body?.password || '');
  const storedHash = await getSetting('admin_password_hash');

  if (!password || !verifyPassword(password, storedHash)) {
    recordFailure(ip);
    return res.status(401).json({ error: 'Invalid admin password.' });
  }

  clearFailures(ip);
  setAdminCookie(req, res, await getSessionSecret());
  return res.json({
    ok: true,
    isAdmin: true,
    usingDefaultPassword: (await getSetting('is_default_admin_password')) === '1',
  });
});

app.post('/api/admin/logout', (req, res) => {
  clearAdminCookie(req, res);
  res.json({ ok: true, isAdmin: false });
});

app.post('/api/admin/password', async (req, res) => {
  if (!isAdminRequest(req, await getSessionSecret())) {
    return res.status(403).json({ error: 'Admin login required.' });
  }

  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const storedHash = await getSetting('admin_password_hash');

  if (!verifyPassword(currentPassword, storedHash)) {
    return res.status(401).json({ error: 'Current admin password is incorrect.' });
  }
  if (newPassword.trim().length < 4) {
    return res.status(400).json({ error: 'New password must be at least 4 characters.' });
  }

  await setSetting('admin_password_hash', hashPassword(newPassword));
  await setSetting('is_default_admin_password', '0');
  return res.json({ ok: true, usingDefaultPassword: false });
});

// List items
app.get('/api/items', async (req, res) => {
  const isAdmin = isAdminRequest(req, await getSessionSecret());
  const category = String(req.query.category || 'all').toLowerCase();
  const search = String(req.query.search || '');

  const [items, counts] = await Promise.all([
    listItems({ category, search, isAdmin }),
    getCategoryCounts(),
  ]);

  res.json({
    items,
    counts,
    isAdmin,
    maxFileSizeMb: USE_BLOB ? 4 : MAX_FILE_SIZE_MB,
    storageMode: USE_BLOB ? 'blob' : 'local',
    liveEventsEnabled: !IS_VERCEL,
  });
});

// Unlock a Private item using its password (works for anyone with password; Admin cannot bypass)
app.post('/api/items/:id/unlock', async (req, res) => {
  const row = await getRawItemById(req.params.id);
  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  const secret = await getSessionSecret();
  const isAdmin = isAdminRequest(req, secret);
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
  const unlockToken = createPrivateUnlockToken(row.id, secret);

  return res.json({
    ok: true,
    item: serializeItem(row, { isAdmin, unlockedPrivate: true }),
    unlockToken,
  });
});

// Get single item
app.get('/api/items/:id', async (req, res) => {
  const secret = await getSessionSecret();
  const isAdmin = isAdminRequest(req, secret);
  const row = await getRawItemById(req.params.id);

  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  if (row.category === 'private') {
    const token = String(req.query.token || req.headers['x-unlock-token'] || '');
    const unlocked = verifyPrivateUnlockToken(token, row.id, secret);
    if (!unlocked) {
      return res.status(403).json({
        error: 'This drop is Private. Enter its password to view.',
      });
    }
    return res.json({ item: serializeItem(row, { isAdmin, unlockedPrivate: true }) });
  }

  return res.json({ item: serializeItem(row, { isAdmin, unlockedPrivate: false }) });
});

// Download or safely preview attached file (supports both local disk & Vercel Blob proxy)
app.get('/api/items/:id/download', async (req, res) => {
  const secret = await getSessionSecret();
  const row = await getRawItemById(req.params.id);

  if (!row) {
    return res.status(404).json({ error: 'Item not found.' });
  }

  if (row.category === 'private') {
    const token = String(req.query.token || req.headers['x-unlock-token'] || '');
    const unlocked = verifyPrivateUnlockToken(token, row.id, secret);
    if (!unlocked) {
      return res.status(403).json({
        error: 'This file is Private. Unlock it with the password first.',
      });
    }
  }

  if (!row.file_disk_name) {
    return res.status(404).json({ error: 'No file attached to this item.' });
  }

  const originalName = sanitizeFileName(row.file_original_name);
  const inlineRequested = req.query.inline === '1';
  const canServeInline = inlineRequested && SAFE_INLINE_IMAGE_MIMES.has(row.file_mime);

  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (isBlobUrl(row.file_disk_name)) {
    const upstream = await fetch(row.file_disk_name);
    if (!upstream.ok || !upstream.body) {
      return res.status(404).json({ error: 'File no longer exists in storage.' });
    }
    res.setHeader('Content-Type', row.file_mime || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${canServeInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(originalName)}`
    );
    Readable.fromWeb(upstream.body).pipe(res);
    return;
  }

  const filePath = path.resolve(UPLOADS_DIR, path.basename(row.file_disk_name));
  if (!filePath.startsWith(path.resolve(UPLOADS_DIR)) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'File no longer exists on disk.' });
  }

  if (canServeInline) {
    res.setHeader('Content-Type', row.file_mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(originalName)}`);
    return res.sendFile(filePath);
  }

  return res.download(filePath, originalName);
});

// Create item (Link, Unlimited-word Text/SMS, and/or File)
app.post('/api/items', maybeMultipartUpload, async (req, res) => {
  const uploadedFile = req.file || null;
  let storedBlobUrl = '';

  const cleanupUploadedOnError = async () => {
    if (uploadedFile?.filename) {
      removeLocalFileQuietly(uploadedFile.filename);
    }
    if (storedBlobUrl) {
      await removeStoredFileQuietly(storedBlobUrl);
    }
  };

  try {
    const title = String(req.body?.title || '').trim();
    const sender = String(req.body?.sender || '').trim();
    const category = String(req.body?.category || 'public').trim().toLowerCase();
    const rawLink = String(req.body?.primaryLink || '').trim();
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const itemPassword = String(req.body?.password ?? req.body?.deletePassword ?? '');

    // Optional metadata when client uploaded directly to Vercel Blob
    const directBlobUrl = String(req.body?.blobUrl || '').trim();
    const directFileName = String(req.body?.blobFileName || '').trim();
    const directFileSize = Number(req.body?.blobFileSize) || 0;
    const directFileMime = String(req.body?.blobFileMime || '').trim();

    if (!title) {
      await cleanupUploadedOnError();
      return res.status(400).json({ error: 'Title is required so everyone knows what this drop is about.' });
    }
    if (title.length > 200) {
      await cleanupUploadedOnError();
      return res.status(400).json({ error: 'Title must be 200 characters or fewer.' });
    }
    if (sender.length > 100) {
      await cleanupUploadedOnError();
      return res.status(400).json({ error: 'Sender name must be 100 characters or fewer.' });
    }
    if (!['public', 'protected', 'private'].includes(category)) {
      await cleanupUploadedOnError();
      return res.status(400).json({ error: 'Category must be public, protected, or private.' });
    }
    if ((category === 'protected' || category === 'private') && !itemPassword) {
      await cleanupUploadedOnError();
      return res.status(400).json({
        error: `A password is required for ${category === 'private' ? 'Private' : 'Protected'} drops.`,
      });
    }

    let primaryLink = '';
    if (rawLink) {
      primaryLink = normalizeLink(rawLink);
    }

    let fileDiskName = '';
    let fileOriginalName = '';
    let fileSize = 0;
    let fileMime = '';

    if (uploadedFile) {
      if (USE_BLOB && uploadedFile.buffer) {
        const { put } = await import('@vercel/blob');
        const safeName = sanitizeFileName(uploadedFile.originalname);
        const blob = await put(`nav/${crypto.randomUUID()}-${safeName}`, uploadedFile.buffer, {
          access: 'public',
          contentType: uploadedFile.mimetype || 'application/octet-stream',
          token: BLOB_TOKEN,
        });
        storedBlobUrl = blob.url;
        fileDiskName = blob.url;
        fileOriginalName = safeName;
        fileSize = uploadedFile.size;
        fileMime = uploadedFile.mimetype || '';
      } else {
        fileDiskName = uploadedFile.filename;
        fileOriginalName = sanitizeFileName(uploadedFile.originalname);
        fileSize = uploadedFile.size;
        fileMime = uploadedFile.mimetype || '';
      }
    } else if (directBlobUrl && USE_BLOB && isBlobUrl(directBlobUrl)) {
      const parsedBlob = new URL(directBlobUrl);
      if (!parsedBlob.hostname.endsWith('.blob.vercel-storage.com')) {
        return res.status(400).json({ error: 'Invalid blob storage URL.' });
      }
      fileDiskName = parsedBlob.toString();
      fileOriginalName = sanitizeFileName(directFileName || 'download');
      fileSize = Math.max(0, directFileSize);
      fileMime = directFileMime || 'application/octet-stream';
    }

    const hasTextContent = content.trim().length > 0;
    const hasFile = Boolean(fileDiskName);

    if (!primaryLink && !hasTextContent && !hasFile) {
      await cleanupUploadedOnError();
      return res.status(400).json({
        error: 'Please provide at least a Link, Text/Message, or File to send.',
      });
    }

    if (IS_VERCEL && !USE_BLOB && !hasFile && !DATABASE_URL) {
      return res.status(503).json({
        error: 'Database is not configured on Vercel. Add DATABASE_URL in Vercel Environment Variables.',
      });
    }

    const wordCount = countWords(content);
    const createdRow = await createItem({
      id: crypto.randomUUID(),
      title,
      sender,
      category,
      primaryLink,
      content,
      wordCount,
      fileDiskName,
      fileOriginalName,
      fileSize,
      fileMime,
      deletePasswordHash:
        category === 'protected' || category === 'private' ? hashPassword(itemPassword) : '',
      createdAt: new Date().toISOString(),
    });

    await broadcastItemCreated(createdRow);

    const isAdmin = isAdminRequest(req, await getSessionSecret());
    const counts = await getCategoryCounts();
    return res.status(201).json({
      ok: true,
      item: serializeItem(createdRow, { isAdmin, unlockedPrivate: false }),
      counts,
    });
  } catch (err) {
    await cleanupUploadedOnError();
    return res.status(400).json({ error: err.message || 'Could not save item.' });
  }
});

// Delete item
app.delete('/api/items/:id', async (req, res) => {
  const isAdmin = isAdminRequest(req, await getSessionSecret());
  const row = await getRawItemById(req.params.id);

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
    await removeStoredFileQuietly(row.file_disk_name);
  }
  await deleteItemById(row.id);
  await broadcastItemDeleted(row.id);

  const counts = await getCategoryCounts();
  return res.json({
    ok: true,
    id: row.id,
    counts,
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: USE_BLOB
          ? 'File is larger than 4 MB direct API limit.'
          : `File exceeds maximum allowed size of ${MAX_FILE_SIZE_MB} MB.`,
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

let server = null;
if (!IS_VERCEL) {
  await ensureInitialized();
  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nav server running on http://localhost:${PORT}`);
    const lanUrls = getLocalLanUrls(PORT);
    if (lanUrls.length > 0) {
      console.log(`Share on local Wi-Fi / devices: ${lanUrls.join(', ')}`);
    }
  });
}

export { app, server };
export default app;
