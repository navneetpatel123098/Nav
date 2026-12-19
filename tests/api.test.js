import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3499;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const ADMIN_PASS = 'SuperSecretAdmin99!';

let tempRoot;
let serverProc;

async function waitForHealth() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server failed to start in time');
}

before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-test-'));
  const dataDir = path.join(tempRoot, 'data');
  const uploadsDir = path.join(tempRoot, 'uploads');

  serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      DATA_DIR: dataDir,
      UPLOADS_DIR: uploadsDir,
      ADMIN_PASSWORD: ADMIN_PASS,
      SESSION_SECRET: 'test-session-secret-123',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await waitForHealth();
});

after(async () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill();
    await new Promise((r) => setTimeout(r, 200));
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Rejects drops without mandatory title or without content', async () => {
  const noTitleRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '   ',
      category: 'public',
      primaryLink: 'https://example.com',
    }),
  });
  assert.equal(noTitleRes.status, 400);

  const noPayloadRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Empty drop',
      category: 'public',
    }),
  });
  assert.equal(noPayloadRes.status, 400);
});

test('Rejects dangerous javascript: URLs and normalizes valid domains', async () => {
  const badUrlRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'XSS test',
      category: 'public',
      primaryLink: 'javascript:alert(1)',
    }),
  });
  assert.equal(badUrlRes.status, 400);

  const goodUrlRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Navin - Quick Docs',
      category: 'public',
      primaryLink: 'example.com/docs',
    }),
  });
  assert.equal(goodUrlRes.status, 201);
  const body = await goodUrlRes.json();
  assert.equal(body.item.primaryLink, 'https://example.com/docs');

  const delRes = await fetch(`${BASE_URL}/api/items/${body.item.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});

test('Supports unlimited words (25,000+ words) and file upload + download', async () => {
  const hugeWords = Array.from({ length: 25000 }, (_, i) => `word${i}`).join(' ');
  const fd = new FormData();
  fd.append('title', 'Navin - Massive Notes + Attachment');
  fd.append('sender', 'Navin');
  fd.append('category', 'public');
  fd.append('content', hugeWords);
  fd.append('file', new Blob(['Hello Nav file content!'], { type: 'text/plain' }), 'notes.txt');

  const createRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    body: fd,
  });
  assert.equal(createRes.status, 201);
  const { item } = await createRes.json();
  assert.equal(item.wordCount, 25000);
  assert.equal(item.hasFile, true);
  assert.equal(item.fileName, 'notes.txt');

  const dlRes = await fetch(`${BASE_URL}/api/items/${item.id}/download`);
  assert.equal(dlRes.status, 200);
  assert.equal(await dlRes.text(), 'Hello Nav file content!');

  const delRes = await fetch(`${BASE_URL}/api/items/${item.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});

test('Protected items: password required to create, anyone can view, password required to delete', async () => {
  const missingPwdRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Protected Without Pwd',
      category: 'protected',
      primaryLink: 'https://example.org',
    }),
  });
  assert.equal(missingPwdRes.status, 400);

  const createRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Rahul - Protected Link',
      category: 'protected',
      primaryLink: 'https://example.org/shared-room',
      content: 'Open note readable by everyone',
      password: 'prot-pass',
    }),
  });
  assert.equal(createRes.status, 201);
  const { item } = await createRes.json();

  // Anyone can view without login or password
  const listRes = await fetch(`${BASE_URL}/api/items`);
  const listData = await listRes.json();
  const found = listData.items.find((x) => x.id === item.id);
  assert.ok(found);
  assert.equal(found.locked, false);
  assert.equal(found.primaryLink, 'https://example.org/shared-room');
  assert.equal(found.content, 'Open note readable by everyone');
  assert.equal(found.requiresDeletePassword, true);

  // Delete without password fails (401), wrong fails (403), right succeeds (200)
  assert.equal((await fetch(`${BASE_URL}/api/items/${item.id}`, { method: 'DELETE' })).status, 401);
  const wrongPwdDel = await fetch(`${BASE_URL}/api/items/${item.id}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
  });
  assert.equal(wrongPwdDel.status, 403);

  const rightPwdDel = await fetch(`${BASE_URL}/api/items/${item.id}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'prot-pass' }),
  });
  assert.equal(rightPwdDel.status, 200);
});

test('Private items: locked for everyone (including Admin), password unlocks view, Admin can only delete', async () => {
  // Password mandatory on private creation
  const missingPwdRes = await fetch(`${BASE_URL}/api/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Private Without Pwd',
      category: 'private',
      content: 'Should fail',
    }),
  });
  assert.equal(missingPwdRes.status, 400);

  const fd = new FormData();
  fd.append('title', 'Secret Drop');
  fd.append('category', 'private');
  fd.append('primaryLink', 'https://private.example.com/vault');
  fd.append('content', 'TopSecretKeyword999');
  fd.append('password', 'vault-key');
  fd.append('file', new Blob(['PRIVATE FILE DATA'], { type: 'text/plain' }), 'vault.txt');

  const createRes = await fetch(`${BASE_URL}/api/items`, { method: 'POST', body: fd });
  assert.equal(createRes.status, 201);
  const { item } = await createRes.json();

  // Public list hides private content
  const listRes = await fetch(`${BASE_URL}/api/items`);
  const listData = await listRes.json();
  const redacted = listData.items.find((x) => x.id === item.id);
  assert.ok(redacted);
  assert.equal(redacted.title, 'Secret Drop');
  assert.equal(redacted.locked, true);
  assert.equal(redacted.primaryLink, '');
  assert.equal(redacted.content, '');
  assert.equal(redacted.fileName, '');

  // Single-item view & download blocked without unlock token
  assert.equal((await fetch(`${BASE_URL}/api/items/${item.id}`)).status, 403);
  assert.equal((await fetch(`${BASE_URL}/api/items/${item.id}/download`)).status, 403);

  // Admin login
  const loginRes = await fetch(`${BASE_URL}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];

  // Admin STILL CANNOT view private item content, file, or search inside private content!
  const adminListRes = await fetch(`${BASE_URL}/api/items`, {
    headers: { Cookie: cookieHeader },
  });
  const adminListData = await adminListRes.json();
  assert.equal(adminListData.isAdmin, true);
  const adminViewOfPrivate = adminListData.items.find((x) => x.id === item.id);
  assert.equal(adminViewOfPrivate.locked, true);
  assert.equal(adminViewOfPrivate.primaryLink, '');
  assert.equal(adminViewOfPrivate.content, '');
  assert.equal(adminViewOfPrivate.fileName, '');

  assert.equal(
    (await fetch(`${BASE_URL}/api/items/${item.id}`, { headers: { Cookie: cookieHeader } })).status,
    403
  );
  assert.equal(
    (await fetch(`${BASE_URL}/api/items/${item.id}/download`, { headers: { Cookie: cookieHeader } }))
      .status,
    403
  );

  // Searching for private content must NOT return the item even to Admin
  const searchLeakRes = await fetch(
    `${BASE_URL}/api/items?search=${encodeURIComponent('TopSecretKeyword999')}`,
    { headers: { Cookie: cookieHeader } }
  );
  const searchLeakData = await searchLeakRes.json();
  assert.equal(searchLeakData.items.some((x) => x.id === item.id), false);

  // Anyone with the item's password CAN unlock & download
  const badUnlock = await fetch(`${BASE_URL}/api/items/${item.id}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
  });
  assert.equal(badUnlock.status, 403);

  const goodUnlock = await fetch(`${BASE_URL}/api/items/${item.id}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'vault-key' }),
  });
  assert.equal(goodUnlock.status, 200);
  const unlockedData = await goodUnlock.json();
  assert.equal(unlockedData.item.locked, false);
  assert.equal(unlockedData.item.primaryLink, 'https://private.example.com/vault');
  assert.equal(unlockedData.item.content, 'TopSecretKeyword999');
  assert.equal(unlockedData.item.fileName, 'vault.txt');
  assert.ok(unlockedData.unlockToken);

  const dlWithToken = await fetch(
    `${BASE_URL}/api/items/${item.id}/download?token=${encodeURIComponent(unlockedData.unlockToken)}`
  );
  assert.equal(dlWithToken.status, 200);
  assert.equal(await dlWithToken.text(), 'PRIVATE FILE DATA');

  // Admin CAN delete private item directly without needing item password
  const adminDelRes = await fetch(`${BASE_URL}/api/items/${item.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookieHeader },
  });
  assert.equal(adminDelRes.status, 200);
});

test('Serves frontend assets and supports admin password change & logout', async () => {
  const htmlRes = await fetch(`${BASE_URL}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(html.includes('<span class="brand-name">Nav</span>'));
  assert.equal(html.includes('id="adminBtn"'), false);

  const adminPageRes = await fetch(`${BASE_URL}/admin`);
  assert.equal(adminPageRes.status, 200);
  assert.equal(adminPageRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  const adminHtml = await adminPageRes.text();
  assert.ok(adminHtml.includes('<meta name="robots" content="noindex, nofollow" />'));

  const cssRes = await fetch(`${BASE_URL}/styles.css`);
  assert.equal(cssRes.status, 200);

  const jsRes = await fetch(`${BASE_URL}/app.js`);
  assert.equal(jsRes.status, 200);

  const logoRes = await fetch(`${BASE_URL}/logo.svg`);
  assert.equal(logoRes.status, 200);
  assert.ok((await logoRes.text()).includes('#EA580C'));

  const favRes = await fetch(`${BASE_URL}/favicon.svg`);
  assert.equal(favRes.status, 200);

  const robotsRes = await fetch(`${BASE_URL}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const robotsTxt = await robotsRes.text();
  assert.ok(robotsTxt.includes('sitemap.xml'));
  assert.ok(robotsTxt.includes('Disallow: /admin'));

  const sitemapRes = await fetch(`${BASE_URL}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  assert.ok((await sitemapRes.text()).includes('<urlset'));

  const loginRes = await fetch(`${BASE_URL}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASS }),
  });
  assert.equal(loginRes.status, 200);
  const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];

  const NEW_PASS = 'UpdatedAdminPass456!';
  const changeRes = await fetch(`${BASE_URL}/api/admin/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
    body: JSON.stringify({ currentPassword: ADMIN_PASS, newPassword: NEW_PASS }),
  });
  assert.equal(changeRes.status, 200);

  const logoutRes = await fetch(`${BASE_URL}/api/admin/logout`, {
    method: 'POST',
    headers: { Cookie: cookieHeader },
  });
  assert.equal(logoutRes.status, 200);

  const reloginRes = await fetch(`${BASE_URL}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: NEW_PASS }),
  });
  assert.equal(reloginRes.status, 200);
});
