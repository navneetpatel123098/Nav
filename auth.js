import crypto from 'node:crypto';

const SESSION_COOKIE_NAME = 'nav_admin_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const PRIVATE_UNLOCK_TTL_MS = 1000 * 60 * 60 * 2; // 2 hours

/**
 * Hash a plaintext password with a random 16-byte salt using scrypt.
 * Stored format: `<saltHex>:<hashHex>`
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored `<saltHex>:<hashHex>` string.
 */
export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Parse Cookie header into a key-value map.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function signPayload(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySignedPayload(token, secret) {
  if (!token || typeof token !== 'string' || !secret) {
    return null;
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payloadB64 || !sig) {
    return null;
  }
  try {
    const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (typeof payload?.exp !== 'number' || payload.exp <= Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function createAdminToken(secret) {
  const now = Date.now();
  return signPayload({ role: 'admin', iat: now, exp: now + SESSION_TTL_MS }, secret);
}

export function verifyAdminToken(token, secret) {
  const payload = verifySignedPayload(token, secret);
  return Boolean(payload && payload.role === 'admin');
}

export function createPrivateUnlockToken(itemId, secret) {
  const now = Date.now();
  return signPayload(
    { scope: 'private_unlock', itemId: String(itemId), iat: now, exp: now + PRIVATE_UNLOCK_TTL_MS },
    secret
  );
}

export function verifyPrivateUnlockToken(token, expectedItemId, secret) {
  const payload = verifySignedPayload(token, secret);
  return Boolean(
    payload &&
      payload.scope === 'private_unlock' &&
      payload.itemId === String(expectedItemId)
  );
}

export function isAdminRequest(req, secret) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return verifyAdminToken(token, secret);
}

export function setAdminCookie(req, res, secret) {
  const token = createAdminToken(secret);
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isSecure),
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearAdminCookie(req, res) {
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(isSecure),
    path: '/',
  });
}
