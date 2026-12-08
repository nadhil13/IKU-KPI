/**
 * Pembatas Laju Permintaan (Fixed-Window Rate Limiter per IP),
 * Pembatas Konkurensi In-Flight, dan Perlindungan Brute-Force Login.
 */

import {
  getRemoteLoginLockout,
  recordRemoteLoginFailure,
  clearRemoteLoginFailures,
} from '../services/remotePersistence.js';

const ipBuckets = new Map();
const loginAttemptBuckets = new Map();
const emailLoginAttemptBuckets = new Map();
const inFlightByIp = new Map();
let totalInFlight = 0;

export const RATE_LIMIT_CONFIG = Object.freeze({
  windowMs: 60 * 1000,
  maxReadPerMinute: 1800,
  maxWritePerMinute: 180,
  maxGlobalInFlight: 250,
  maxPerIpInFlight: 60,
  maxLoginFailures: 5,
  loginLockoutMs: 5 * 60 * 1000,
});

function pruneExpired(now = Date.now()) {
  if (ipBuckets.size > 2000) {
    for (const [key, entry] of ipBuckets.entries()) {
      if (now > entry.resetAt) ipBuckets.delete(key);
    }
  }
  if (loginAttemptBuckets.size > 2000) {
    for (const [key, entry] of loginAttemptBuckets.entries()) {
      if (now > entry.resetAt && (!entry.lockedUntil || now > entry.lockedUntil)) {
        loginAttemptBuckets.delete(key);
      }
    }
  }
  if (emailLoginAttemptBuckets.size > 2000) {
    for (const [key, entry] of emailLoginAttemptBuckets.entries()) {
      if (now > entry.resetAt && (!entry.lockedUntil || now > entry.lockedUntil)) {
        emailLoginAttemptBuckets.delete(key);
      }
    }
  }
}

export function acquireRequestSlot(ip, isMutation = false) {
  const now = Date.now();
  pruneExpired(now);

  const currentIpInFlight = inFlightByIp.get(ip) || 0;
  if (totalInFlight >= RATE_LIMIT_CONFIG.maxGlobalInFlight || currentIpInFlight >= RATE_LIMIT_CONFIG.maxPerIpInFlight) {
    return {
      allowed: false,
      status: 503,
      retryAfterSec: 3,
      reason: 'Server sedang menahan lonjakan beban trafik (Anti-Overload Shield aktif). Coba lagi dalam beberapa detik.',
      limit: RATE_LIMIT_CONFIG.maxPerIpInFlight,
      remaining: 0,
      resetSec: 3,
    };
  }

  const bucketKey = `${ip}:${isMutation ? 'write' : 'read'}`;
  const maxAllowed = isMutation ? RATE_LIMIT_CONFIG.maxWritePerMinute : RATE_LIMIT_CONFIG.maxReadPerMinute;
  let bucket = ipBuckets.get(bucketKey);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_CONFIG.windowMs };
    ipBuckets.set(bucketKey, bucket);
  }

  bucket.count += 1;
  const remaining = Math.max(0, maxAllowed - bucket.count);
  const resetSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

  if (bucket.count > maxAllowed) {
    return {
      allowed: false,
      status: 429,
      retryAfterSec: resetSec,
      reason: 'Batas laju permintaan (rate limit) terlampaui. Tunggu sebentar sebelum mengirim permintaan baru.',
      limit: maxAllowed,
      remaining: 0,
      resetSec,
    };
  }

  totalInFlight += 1;
  inFlightByIp.set(ip, currentIpInFlight + 1);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    totalInFlight = Math.max(0, totalInFlight - 1);
    const cur = inFlightByIp.get(ip) || 1;
    if (cur <= 1) inFlightByIp.delete(ip);
    else inFlightByIp.set(ip, cur - 1);
  };

  return {
    allowed: true,
    status: 200,
    limit: maxAllowed,
    remaining,
    resetSec,
    release,
  };
}

function evaluateLockBucket(mapObj, bucketKey, now) {
  if (!bucketKey) {
    return { locked: false, retryAfterSec: 0, remainingAttempts: RATE_LIMIT_CONFIG.maxLoginFailures };
  }
  const record = mapObj.get(bucketKey);
  if (!record) {
    return { locked: false, retryAfterSec: 0, remainingAttempts: RATE_LIMIT_CONFIG.maxLoginFailures };
  }
  if (record.lockedUntil) {
    if (now < record.lockedUntil) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((record.lockedUntil - now) / 1000)),
        remainingAttempts: 0,
      };
    }
    mapObj.delete(bucketKey);
    return { locked: false, retryAfterSec: 0, remainingAttempts: RATE_LIMIT_CONFIG.maxLoginFailures };
  }
  if (now > record.resetAt) {
    mapObj.delete(bucketKey);
    return { locked: false, retryAfterSec: 0, remainingAttempts: RATE_LIMIT_CONFIG.maxLoginFailures };
  }
  return {
    locked: false,
    retryAfterSec: 0,
    remainingAttempts: Math.max(0, RATE_LIMIT_CONFIG.maxLoginFailures - record.failures),
  };
}

function incrementFailureBucket(mapObj, bucketKey, now) {
  if (!bucketKey) {
    return { failures: 0, lockedUntil: null };
  }
  const existing = mapObj.get(bucketKey);
  const previousActive = existing
    && now <= existing.resetAt
    && (!existing.lockedUntil || now < existing.lockedUntil);
  const failures = (previousActive ? existing.failures : 0) + 1;
  const lockedUntil = failures >= RATE_LIMIT_CONFIG.maxLoginFailures ? now + RATE_LIMIT_CONFIG.loginLockoutMs : null;
  mapObj.set(bucketKey, {
    failures,
    resetAt: lockedUntil || (now + 10 * 60 * 1000),
    lockedUntil,
  });
  return { failures, lockedUntil };
}

export async function checkLoginLockout(ip, email) {
  const now = Date.now();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const ipKey = `${ip}:${cleanEmail}`;

  // Gunakan counter Redis lintas kontainer sebagai sumber kebenaran utama di deployment serverless
  if (cleanEmail) {
    const remoteState = await getRemoteLoginLockout(cleanEmail, RATE_LIMIT_CONFIG.maxLoginFailures);
    if (remoteState) {
      if (remoteState.locked) {
        const retryAfterSec = Math.max(1, Number(remoteState.retryAfterSec) || 1);
        return {
          locked: true,
          retryAfterSec,
          remainingAttempts: 0,
          message: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${retryAfterSec} detik demi keamanan.`,
        };
      }
      return {
        locked: false,
        remainingAttempts: Math.max(0, Number(remoteState.remainingAttempts) || 0),
      };
    }
  }

  const ipCheck = evaluateLockBucket(loginAttemptBuckets, ipKey, now);
  const emailCheck = cleanEmail
    ? evaluateLockBucket(emailLoginAttemptBuckets, cleanEmail, now)
    : { locked: false, retryAfterSec: 0, remainingAttempts: RATE_LIMIT_CONFIG.maxLoginFailures };

  if (ipCheck.locked || emailCheck.locked) {
    const retryAfterSec = Math.max(ipCheck.retryAfterSec, emailCheck.retryAfterSec, 1);
    return {
      locked: true,
      retryAfterSec,
      remainingAttempts: 0,
      message: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${retryAfterSec} detik demi keamanan.`,
    };
  }
  return {
    locked: false,
    remainingAttempts: Math.min(ipCheck.remainingAttempts, emailCheck.remainingAttempts),
  };
}

export async function recordLoginFailure(ip, email) {
  const now = Date.now();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const ipKey = `${ip}:${cleanEmail}`;

  if (cleanEmail) {
    const remoteRes = await recordRemoteLoginFailure(
      cleanEmail,
      RATE_LIMIT_CONFIG.maxLoginFailures,
      RATE_LIMIT_CONFIG.loginLockoutMs,
    );
    if (remoteRes) {
      return {
        failures: remoteRes.failures,
        locked: Boolean(remoteRes.locked),
        retryAfterSec: Number(remoteRes.retryAfterSec) || 0,
        remainingAttempts: Math.max(0, Number(remoteRes.remainingAttempts) || 0),
      };
    }
  }

  const ipRes = incrementFailureBucket(loginAttemptBuckets, ipKey, now);
  const emailRes = cleanEmail
    ? incrementFailureBucket(emailLoginAttemptBuckets, cleanEmail, now)
    : { failures: 0, lockedUntil: null };
  const failures = Math.max(ipRes.failures, emailRes.failures);
  const lockedUntil = ipRes.lockedUntil || emailRes.lockedUntil || null;
  return {
    failures,
    locked: Boolean(lockedUntil),
    retryAfterSec: lockedUntil ? Math.ceil(RATE_LIMIT_CONFIG.loginLockoutMs / 1000) : 0,
    remainingAttempts: lockedUntil ? 0 : Math.max(0, RATE_LIMIT_CONFIG.maxLoginFailures - failures),
  };
}

export async function clearLoginFailures(ip, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  loginAttemptBuckets.delete(`${ip}:${cleanEmail}`);
  if (cleanEmail) {
    emailLoginAttemptBuckets.delete(cleanEmail);
    await clearRemoteLoginFailures(cleanEmail).catch(() => false);
  }
}

export function getRateLimiterTelemetry() {
  const now = Date.now();
  const ipLocks = [...loginAttemptBuckets.values()].filter((v) => v.lockedUntil && v.lockedUntil > now).length;
  const emailLocks = [...emailLoginAttemptBuckets.values()].filter((v) => v.lockedUntil && v.lockedUntil > now).length;
  return {
    totalInFlight,
    activeIpBuckets: ipBuckets.size,
    activeLoginLocks: Math.max(ipLocks, emailLocks),
  };
}

export function resetRateLimiterForTests() {
  ipBuckets.clear();
  loginAttemptBuckets.clear();
  emailLoginAttemptBuckets.clear();
  inFlightByIp.clear();
  totalInFlight = 0;
}
