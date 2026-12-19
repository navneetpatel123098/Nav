import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.js';

let mode = 'sqlite'; // 'sqlite' | 'postgres'
let sqliteDb = null;
let pgPool = null;

function isLocalDbHost(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export async function initDb({
  dataDir,
  databaseUrl = '',
  defaultAdminPassword = '',
  envSessionSecret = '',
}) {
  const cleanUrl = String(databaseUrl || '').trim();

  if (cleanUrl) {
    mode = 'postgres';
    const pgMod = await import('pg');
    const Pool = pgMod.default?.Pool || pgMod.Pool;
    pgPool = new Pool({
      connectionString: cleanUrl,
      ssl: isLocalDbHost(cleanUrl) ? false : { rejectUnauthorized: false },
      max: 10,
    });

    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        sender TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL CHECK(category IN ('public', 'private', 'protected')),
        primary_link TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        word_count INTEGER NOT NULL DEFAULT 0,
        file_disk_name TEXT NOT NULL DEFAULT '',
        file_original_name TEXT NOT NULL DEFAULT '',
        file_size BIGINT NOT NULL DEFAULT 0,
        file_mime TEXT NOT NULL DEFAULT '',
        delete_password_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_created_at ON items(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
    `);
  } else {
    if (process.env.VERCEL) {
      throw new Error(
        'Database not configured on Vercel. Connect Neon/Supabase Postgres (DATABASE_URL) in Vercel Storage and Redeploy.'
      );
    }
    mode = 'sqlite';
    const { DatabaseSync } = await import('node:sqlite');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'dropboard.db');
    sqliteDb = new DatabaseSync(dbPath);

    sqliteDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        sender TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL CHECK(category IN ('public', 'private', 'protected')),
        primary_link TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        word_count INTEGER NOT NULL DEFAULT 0,
        file_disk_name TEXT NOT NULL DEFAULT '',
        file_original_name TEXT NOT NULL DEFAULT '',
        file_size INTEGER NOT NULL DEFAULT 0,
        file_mime TEXT NOT NULL DEFAULT '',
        delete_password_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_items_created_at ON items(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
    `);
  }

  const existingAdminHash = await getSetting('admin_password_hash');
  if (!existingAdminHash) {
    const initialPwd = defaultAdminPassword || 'admin123';
    await setSetting('admin_password_hash', hashPassword(initialPwd));
    await setSetting('is_default_admin_password', defaultAdminPassword ? '0' : '1');
  }

  if (envSessionSecret) {
    await setSetting('session_secret', envSessionSecret);
  } else if (!(await getSetting('session_secret'))) {
    await setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
  }

  return mode;
}

export function getDbMode() {
  return mode;
}

export async function getSetting(key) {
  if (mode === 'postgres') {
    const res = await pgPool.query('SELECT value FROM settings WHERE key = $1', [key]);
    return res.rows[0]?.value ?? null;
  }
  const row = sqliteDb.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

export async function setSetting(key, value) {
  if (mode === 'postgres') {
    await pgPool.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, String(value)]
    );
    return;
  }
  sqliteDb
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, String(value));
}

export async function createItem(item) {
  const values = [
    item.id,
    item.title,
    item.sender || '',
    item.category,
    item.primaryLink || '',
    item.content || '',
    Number(item.wordCount) || 0,
    item.fileDiskName || '',
    item.fileOriginalName || '',
    Number(item.fileSize) || 0,
    item.fileMime || '',
    item.deletePasswordHash || '',
    item.createdAt,
  ];

  if (mode === 'postgres') {
    await pgPool.query(
      `INSERT INTO items (
        id, title, sender, category, primary_link, content, word_count,
        file_disk_name, file_original_name, file_size, file_mime,
        delete_password_hash, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      values
    );
    return getRawItemById(item.id);
  }

  sqliteDb
    .prepare(
      `INSERT INTO items (
        id, title, sender, category, primary_link, content, word_count,
        file_disk_name, file_original_name, file_size, file_mime,
        delete_password_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(...values);

  return getRawItemById(item.id);
}

export async function getRawItemById(id) {
  if (mode === 'postgres') {
    const res = await pgPool.query('SELECT * FROM items WHERE id = $1', [id]);
    return res.rows[0] || null;
  }
  return sqliteDb.prepare('SELECT * FROM items WHERE id = ?').get(id) || null;
}

/**
 * Convert a raw DB row into an API-safe object.
 * Rules:
 * - public: anyone can view & delete.
 * - protected: anyone can view; item password (or Admin) required to delete.
 * - private: NOBODY (not even Admin!) can view without unlocking with item password;
 *   item password or Admin can delete.
 */
export function serializeItem(row, { isAdmin = false, unlockedPrivate = false } = {}) {
  const isPrivateLocked = row.category === 'private' && !unlockedPrivate;

  if (isPrivateLocked) {
    return {
      id: row.id,
      title: row.title,
      sender: row.sender,
      category: row.category,
      primaryLink: '',
      content: '',
      wordCount: 0,
      hasFile: Boolean(row.file_disk_name),
      fileName: '',
      fileSize: 0,
      fileMime: '',
      createdAt: row.created_at,
      locked: true,
      canView: false,
      canDelete: true,
      requiresDeletePassword: !isAdmin,
    };
  }

  return {
    id: row.id,
    title: row.title,
    sender: row.sender,
    category: row.category,
    primaryLink: row.primary_link,
    content: row.content,
    wordCount: Number(row.word_count) || 0,
    hasFile: Boolean(row.file_disk_name),
    fileName: row.file_original_name,
    fileSize: Number(row.file_size) || 0,
    fileMime: row.file_mime,
    createdAt: row.created_at,
    locked: false,
    canView: true,
    canDelete: true,
    requiresDeletePassword: (row.category === 'protected' || row.category === 'private') && !isAdmin,
  };
}

export async function getCategoryCounts() {
  const rows =
    mode === 'postgres'
      ? (await pgPool.query('SELECT category, COUNT(*)::int AS count FROM items GROUP BY category')).rows
      : sqliteDb.prepare('SELECT category, COUNT(*) AS count FROM items GROUP BY category').all();

  const counts = { all: 0, public: 0, protected: 0, private: 0 };
  for (const r of rows) {
    if (r.category in counts) {
      counts[r.category] = Number(r.count);
      counts.all += Number(r.count);
    }
  }
  return counts;
}

export async function listItems({ category = 'all', search = '', isAdmin = false }) {
  const trimmedSearch = search.trim();
  const hasCategory =
    category && category !== 'all' && ['public', 'protected', 'private'].includes(category);

  if (mode === 'postgres') {
    const conditions = [];
    const params = [];

    if (hasCategory) {
      params.push(category);
      conditions.push(`category = $${params.length}`);
    }
    if (trimmedSearch) {
      params.push(`%${trimmedSearch}%`);
      const p = `$${params.length}`;
      // Never search inside `private` content/link/filename (even for Admin!)
      conditions.push(`(
        title ILIKE ${p}
        OR sender ILIKE ${p}
        OR (
          category != 'private'
          AND (
            primary_link ILIKE ${p}
            OR content ILIKE ${p}
            OR file_original_name ILIKE ${p}
          )
        )
      )`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await pgPool.query(
      `SELECT * FROM items ${whereClause} ORDER BY created_at DESC`,
      params
    );
    return res.rows.map((row) => serializeItem(row, { isAdmin, unlockedPrivate: false }));
  }

  const conditions = [];
  const params = [];

  if (hasCategory) {
    conditions.push('category = ?');
    params.push(category);
  }
  if (trimmedSearch) {
    const likePattern = `%${trimmedSearch}%`;
    conditions.push(`(
      title LIKE ? COLLATE NOCASE
      OR sender LIKE ? COLLATE NOCASE
      OR (
        category != 'private'
        AND (
          primary_link LIKE ? COLLATE NOCASE
          OR content LIKE ? COLLATE NOCASE
          OR file_original_name LIKE ? COLLATE NOCASE
        )
      )
    )`);
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = sqliteDb
    .prepare(`SELECT * FROM items ${whereClause} ORDER BY created_at DESC`)
    .all(...params);

  return rows.map((row) => serializeItem(row, { isAdmin, unlockedPrivate: false }));
}

export async function deleteItemById(id) {
  if (mode === 'postgres') {
    const res = await pgPool.query('DELETE FROM items WHERE id = $1', [id]);
    return res.rowCount > 0;
  }
  const result = sqliteDb.prepare('DELETE FROM items WHERE id = ?').run(id);
  return result.changes > 0;
}
