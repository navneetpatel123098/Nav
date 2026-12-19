import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.js';

let db;

export function initDb({ dataDir, defaultAdminPassword, envSessionSecret }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'dropboard.db');
  db = new DatabaseSync(dbPath);

  db.exec(`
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

  const existingAdminHash = getSetting('admin_password_hash');
  if (!existingAdminHash) {
    const initialPwd = defaultAdminPassword || 'admin123';
    setSetting('admin_password_hash', hashPassword(initialPwd));
    setSetting('is_default_admin_password', defaultAdminPassword ? '0' : '1');
  }

  if (envSessionSecret) {
    setSetting('session_secret', envSessionSecret);
  } else if (!getSetting('session_secret')) {
    setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
  }

  return db;
}

export function getSetting(key) {
  const stmt = db.prepare('SELECT value FROM settings WHERE key = ?');
  const row = stmt.get(key);
  return row ? row.value : null;
}

export function setSetting(key, value) {
  const stmt = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  stmt.run(key, String(value));
}

export function createItem(item) {
  const stmt = db.prepare(`
    INSERT INTO items (
      id, title, sender, category, primary_link, content, word_count,
      file_disk_name, file_original_name, file_size, file_mime,
      delete_password_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    item.id,
    item.title,
    item.sender || '',
    item.category,
    item.primaryLink || '',
    item.content || '',
    item.wordCount || 0,
    item.fileDiskName || '',
    item.fileOriginalName || '',
    item.fileSize || 0,
    item.fileMime || '',
    item.deletePasswordHash || '',
    item.createdAt
  );

  return getRawItemById(item.id);
}

export function getRawItemById(id) {
  const stmt = db.prepare('SELECT * FROM items WHERE id = ?');
  return stmt.get(id) || null;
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
    wordCount: row.word_count,
    hasFile: Boolean(row.file_disk_name),
    fileName: row.file_original_name,
    fileSize: row.file_size,
    fileMime: row.file_mime,
    createdAt: row.created_at,
    locked: false,
    canView: true,
    canDelete: true,
    requiresDeletePassword: (row.category === 'protected' || row.category === 'private') && !isAdmin,
  };
}

export function getCategoryCounts() {
  const rows = db
    .prepare('SELECT category, COUNT(*) AS count FROM items GROUP BY category')
    .all();

  const counts = { all: 0, public: 0, protected: 0, private: 0 };
  for (const r of rows) {
    if (r.category in counts) {
      counts[r.category] = Number(r.count);
      counts.all += Number(r.count);
    }
  }
  return counts;
}

export function listItems({ category = 'all', search = '', isAdmin = false }) {
  const conditions = [];
  const params = [];

  if (category && category !== 'all' && ['public', 'protected', 'private'].includes(category)) {
    conditions.push('category = ?');
    params.push(category);
  }

  const trimmedSearch = search.trim();
  if (trimmedSearch) {
    const likePattern = `%${trimmedSearch}%`;
    // NEVER search inside `private` content/link/filename (even for Admin!)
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
  const stmt = db.prepare(`SELECT * FROM items ${whereClause} ORDER BY created_at DESC`);
  const rows = stmt.all(...params);

  return rows.map((row) => serializeItem(row, { isAdmin, unlockedPrivate: false }));
}

export function deleteItemById(id) {
  const stmt = db.prepare('DELETE FROM items WHERE id = ?');
  const result = stmt.run(id);
  return result.changes > 0;
}
