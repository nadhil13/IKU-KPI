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
const ipSprayAttemptBuckets = new Map();
const inFlightByIp = new Map();
let totalInFlight = 0;
let lastPruneAt = 0;

export const MAX_BUCKET_ENTRIES = 10000;
const PRUNE_THROTTLE_MS = 5000;

export const RATE_LIMIT_CONFIG = Object.freeze({
  windowMs: 60 * 1000,
  maxReadPerMinute: 1800,
  maxWritePerMinute: 180,
  maxGlobalInFlight: 250,
  maxPerIpInFlight: 60,
  maxLoginFailures: 5,
  loginLockoutMs: 5 * 60 * 1000,
  maxIpSprayFailures: 20,
  ipSprayLockoutMs: 5 * 60 * 1000,
});

function setBoundedMapEntry(mapObj, key, value) {
  if (!mapObj.has(key) && mapObj.size >= MAX_BUCKET_ENTRIES) {
    const oldestKey = mapObj.keys().next().value;
    if (oldestKey !== undefined) mapObj.delete(oldestKey);
  }
  mapObj.set(key, value);
}

function pruneExpired(now = Date.now(), force = false) {
  const overCap = ipBuckets.size >= MAX_BUCKET_ENTRIES
    || loginAttemptBuckets.size >= MAX_BUCKET_ENTRIES
    || ipSprayAttemptBuckets.size >= MAX_BUCKET_ENTRIES;
  if (!force && !overCap && now - lastPruneAt < PRUNE_THROTTLE_MS) {
    return;
  }
  lastPruneAt = now;
  if (ipBuckets.size > 0) {
    for (const [key, entry] of ipBuckets.entries()) {
      if (now > entry.resetAt) ipBuckets.delete(key);
    }
  }
  if (loginAttemptBuckets.size > 0) {
    for (const [key, entry] of loginAttemptBuckets.entries()) {
      if (now > entry.resetAt && (!entry.lockedUntil || now > entry.lockedUntil)) {
        loginAttemptBuckets.delete(key);
      }
    }
  }
  if (ipSprayAttemptBuckets.size > 0) {
    for (const [key, entry] of ipSprayAttemptBuckets.entries()) {
      if (now > entry.resetAt && (!entry.lockedUntil || now > entry.lockedUntil)) {
        ipSprayAttemptBuckets.delete(key);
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
    setBoundedMapEntry(ipBuckets, bucketKey, bucket);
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

function evaluateLockBucket(mapObj, bucketKey, now, maxAllowed = RATE_LIMIT_CONFIG.maxLoginFailures) {
  if (!bucketKey) {
    return { locked: false, retryAfterSec: 0, remainingAttempts: maxAllowed };
  }
  const record = mapObj.get(bucketKey);
  if (!record) {
    return { locked: false, retryAfterSec: 0, remainingAttempts: maxAllowed };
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
    return { locked: false, retryAfterSec: 0, remainingAttempts: maxAllowed };
  }
  if (now > record.resetAt) {
    mapObj.delete(bucketKey);
    return { locked: false, retryAfterSec: 0, remainingAttempts: maxAllowed };
  }
  return {
    locked: false,
    retryAfterSec: 0,
    remainingAttempts: Math.max(0, maxAllowed - record.failures),
  };
}

function incrementFailureBucket(
  mapObj,
  bucketKey,
  now,
  maxAllowed = RATE_LIMIT_CONFIG.maxLoginFailures,
  lockoutMs = RATE_LIMIT_CONFIG.loginLockoutMs,
) {
  if (!bucketKey) {
    return { failures: 0, lockedUntil: null };
  }
  const existing = mapObj.get(bucketKey);
  const previousActive = existing
    && now <= existing.resetAt
    && (!existing.lockedUntil || now < existing.lockedUntil);
  const failures = (previousActive ? existing.failures : 0) + 1;
  const lockedUntil = failures >= maxAllowed ? now + lockoutMs : null;
  setBoundedMapEntry(mapObj, bucketKey, {
    failures,
    resetAt: lockedUntil || (now + 10 * 60 * 1000),
    lockedUntil,
  });
  return { failures, lockedUntil };
}

export async function checkLoginLockout(ip, email) {
  const now = Date.now();
  pruneExpired(now);
  const cleanIp = String(ip || '127.0.0.1').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const ipEmailKey = cleanEmail ? `${cleanIp}:${cleanEmail}` : '';
  const sprayKey = `spray:${cleanIp}`;

  const [remotePairState, remoteSprayState] = await Promise.all([
    ipEmailKey ? getRemoteLoginLockout(ipEmailKey, RATE_LIMIT_CONFIG.maxLoginFailures) : Promise.resolve(null),
    getRemoteLoginLockout(sprayKey, RATE_LIMIT_CONFIG.maxIpSprayFailures),
  ]);

  if (remoteSprayState?.locked) {
    const retryAfterSec = Math.max(1, Number(remoteSprayState.retryAfterSec) || 1);
    return {
      locked: true,
      retryAfterSec,
      remainingAttempts: 0,
      message: `Terlalu banyak percobaan login gagal dari alamat jaringan ini. Coba lagi dalam ${retryAfterSec} detik.`,
    };
  }
  if (remotePairState) {
    if (remotePairState.locked) {
      const retryAfterSec = Math.max(1, Number(remotePairState.retryAfterSec) || 1);
      return {
        locked: true,
        retryAfterSec,
        remainingAttempts: 0,
        message: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${retryAfterSec} detik demi keamanan.`,
      };
    }
    return {
      locked: false,
      remainingAttempts: Math.max(0, Number(remotePairState.remainingAttempts) || 0),
    };
  }

  const pairCheck = evaluateLockBucket(loginAttemptBuckets, ipEmailKey, now, RATE_LIMIT_CONFIG.maxLoginFailures);
  const sprayCheck = evaluateLockBucket(ipSprayAttemptBuckets, sprayKey, now, RATE_LIMIT_CONFIG.maxIpSprayFailures);

  if (pairCheck.locked || sprayCheck.locked) {
    const retryAfterSec = Math.max(pairCheck.retryAfterSec, sprayCheck.retryAfterSec, 1);
    return {
      locked: true,
      retryAfterSec,
      remainingAttempts: 0,
      message: sprayCheck.locked && !pairCheck.locked
        ? `Terlalu banyak percobaan login gagal dari alamat jaringan ini. Coba lagi dalam ${retryAfterSec} detik.`
        : `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${retryAfterSec} detik demi keamanan.`,
    };
  }
  return {
    locked: false,
    remainingAttempts: pairCheck.remainingAttempts,
  };
}

export async function recordLoginFailure(ip, email) {
  const now = Date.now();
  pruneExpired(now);
  const cleanIp = String(ip || '127.0.0.1').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const ipEmailKey = cleanEmail ? `${cleanIp}:${cleanEmail}` : '';
  const sprayKey = `spray:${cleanIp}`;

  const [remotePairRes, remoteSprayRes] = await Promise.all([
    ipEmailKey
      ? recordRemoteLoginFailure(ipEmailKey, RATE_LIMIT_CONFIG.maxLoginFailures, RATE_LIMIT_CONFIG.loginLockoutMs)
      : Promise.resolve(null),
    recordRemoteLoginFailure(sprayKey, RATE_LIMIT_CONFIG.maxIpSprayFailures, RATE_LIMIT_CONFIG.ipSprayLockoutMs),
  ]);

  if (remotePairRes || remoteSprayRes) {
    const sprayLocked = Boolean(remoteSprayRes?.locked);
    const pairLocked = Boolean(remotePairRes?.locked);
    const locked = pairLocked || sprayLocked;
    const retryAfterSec = Math.max(
      Number(remotePairRes?.retryAfterSec) || 0,
      Number(remoteSprayRes?.retryAfterSec) || 0,
    );
    const failures = Number(remotePairRes?.failures ?? remoteSprayRes?.failures ?? 1);
    const remainingAttempts = locked
      ? 0
      : Math.max(0, Number(remotePairRes?.remainingAttempts ?? (RATE_LIMIT_CONFIG.maxLoginFailures - failures)));
    return {
      failures,
      locked,
      retryAfterSec,
      remainingAttempts,
    };
  }

  const pairRes = incrementFailureBucket(
    loginAttemptBuckets,
    ipEmailKey,
    now,
    RATE_LIMIT_CONFIG.maxLoginFailures,
    RATE_LIMIT_CONFIG.loginLockoutMs,
  );
  const sprayRes = incrementFailureBucket(
    ipSprayAttemptBuckets,
    sprayKey,
    now,
    RATE_LIMIT_CONFIG.maxIpSprayFailures,
    RATE_LIMIT_CONFIG.ipSprayLockoutMs,
  );
  const lockedUntil = pairRes.lockedUntil || sprayRes.lockedUntil || null;
  const failures = pairRes.failures || sprayRes.failures;
  return {
    failures,
    locked: Boolean(lockedUntil),
    retryAfterSec: lockedUntil ? Math.max(1, Math.ceil((lockedUntil - now) / 1000)) : 0,
    remainingAttempts: lockedUntil ? 0 : Math.max(0, RATE_LIMIT_CONFIG.maxLoginFailures - pairRes.failures),
  };
}

export async function clearLoginFailures(ip, email) {
  const cleanIp = String(ip || '127.0.0.1').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const ipEmailKey = cleanEmail ? `${cleanIp}:${cleanEmail}` : '';
  if (ipEmailKey) {
    loginAttemptBuckets.delete(ipEmailKey);
    await clearRemoteLoginFailures(ipEmailKey).catch(() => false);
  }
}

export function getRateLimiterTelemetry() {
  const now = Date.now();
  const ipLocks = [...loginAttemptBuckets.values()].filter((v) => v.lockedUntil && v.lockedUntil > now).length;
  const sprayLocks = [...ipSprayAttemptBuckets.values()].filter((v) => v.lockedUntil && v.lockedUntil > now).length;
  return {
    totalInFlight,
    activeIpBuckets: ipBuckets.size,
    activeLoginLocks: ipLocks + sprayLocks,
  };
}

export function resetRateLimiterForTests() {
  ipBuckets.clear();
  loginAttemptBuckets.clear();
  ipSprayAttemptBuckets.clear();
  inFlightByIp.clear();
  totalInFlight = 0;
  lastPruneAt = 0;
}
