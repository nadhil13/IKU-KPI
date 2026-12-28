import crypto from 'node:crypto';
import { readKvStore, writeKvStore } from './database.js';

const VAPID_STORE_KEY = 'prp_vapid_keys_v1';
const PUSH_SUBS_STORE_KEY = 'prp_web_push_subscriptions_v1';
const DEFAULT_VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:prp@itpln.ac.id';

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const normalized = String(str || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

let cachedVapidKeys = null;

export function getOrCreateVapidKeys() {
  if (cachedVapidKeys) return cachedVapidKeys;

  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const envJwk = String(process.env.VAPID_PRIVATE_JWK || '').trim();

  if (envPub && envPriv && envJwk) {
    try {
      cachedVapidKeys = {
        publicKey: envPub,
        privateKey: envPriv,
        privateJwk: JSON.parse(envJwk),
      };
      return cachedVapidKeys;
    } catch {
      // Fallback to stored or freshly generated keys
    }
  }

  const stored = readKvStore(VAPID_STORE_KEY, null)?.value;
  if (stored?.publicKey && stored?.privateKey && stored?.privateJwk) {
    cachedVapidKeys = stored;
    return cachedVapidKeys;
  }

  const { privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const privateJwk = privateKey.export({ format: 'jwk' });
  const xBuf = fromBase64Url(privateJwk.x);
  const yBuf = fromBase64Url(privateJwk.y);
  const dBuf = fromBase64Url(privateJwk.d);

  const uncompressedPub = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]);
  const generated = {
    publicKey: toBase64Url(uncompressedPub),
    privateKey: toBase64Url(dBuf),
    privateJwk,
    createdAt: new Date().toISOString(),
  };

  writeKvStore(VAPID_STORE_KEY, generated, 'system_vapid');
  cachedVapidKeys = generated;
  return cachedVapidKeys;
}

export function getVapidPublicKey() {
  return getOrCreateVapidKeys().publicKey;
}

export function createVapidAuthHeader(endpoint, subject = DEFAULT_VAPID_SUBJECT) {
  const keys = getOrCreateVapidKeys();
  const url = new URL(endpoint);
  const aud = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerPart = toBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payloadPart = toBase64Url(JSON.stringify({ aud, exp, sub: subject }));
  const signingInput = `${headerPart}.${payloadPart}`;

  const privateKeyObj = crypto.createPrivateKey({
    key: keys.privateJwk,
    format: 'jwk',
  });

  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });

  const jwt = `${signingInput}.${toBase64Url(signature)}`;
  return {
    authorization: `vapid t=${jwt}, k=${keys.publicKey}`,
    cryptoKey: `p256ecdsa=${keys.publicKey}`,
  };
}

function hkdfSha256(ikm, salt, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length));
}

export function encryptWebPushPayload(payload, subscriptionKeys) {
  const p256dhB64 = subscriptionKeys?.p256dh;
  const authB64 = subscriptionKeys?.auth;
  if (!p256dhB64 || !authB64) {
    throw new Error('Subscription keys (p256dh & auth) wajib disertakan untuk enkripsi Web Push.');
  }

  const uaPublic = fromBase64Url(p256dhB64);
  const authSecret = fromBase64Url(authB64);

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(uaPublic);

  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublic,
    asPublic,
  ]);
  const ikm = hkdfSha256(sharedSecret, authSecret, keyInfo, 32);

  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8');
  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'utf8');
  const cek = hkdfSha256(ikm, salt, cekInfo, 16);
  const nonce = hkdfSha256(ikm, salt, nonceInfo, 12);

  const rawPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const paddedPlaintext = Buffer.concat([
    Buffer.from(rawPayload, 'utf8'),
    Buffer.from([0x02]),
  ]);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const recordSizeBuf = Buffer.alloc(4);
  recordSizeBuf.writeUInt32BE(4096, 0);
  const idLenBuf = Buffer.from([asPublic.length]);

  const body = Buffer.concat([
    salt,
    recordSizeBuf,
    idLenBuf,
    asPublic,
    encrypted,
    authTag,
  ]);

  return {
    body,
    salt: toBase64Url(salt),
    localPublicKey: toBase64Url(asPublic),
  };
}

export function listPushSubscriptions() {
  const existing = readKvStore(PUSH_SUBS_STORE_KEY, [])?.value;
  return Array.isArray(existing) ? existing : [];
}

function validatePushEndpointUrl(endpoint) {
  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw Object.assign(new Error('Endpoint Web Push harus berupa URL yang valid.'), { status: 400 });
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw Object.assign(new Error('Endpoint Web Push tidak boleh menyertakan kredensial pada URL.'), { status: 400 });
  }

  const rawHost = parsedUrl.hostname.toLowerCase();
  if (!rawHost || rawHost.endsWith('.')) {
    throw Object.assign(new Error('Hostname endpoint Web Push tidak valid (trailing dot tidak diizinkan).'), { status: 400 });
  }
  const host = rawHost;
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const isLocalDevHost = !isProd && (host === 'localhost' || host === '127.0.0.1');

  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLocalDevHost)) {
    throw Object.assign(new Error('Endpoint Web Push wajib menggunakan protokol HTTPS.'), { status: 400 });
  }

  if (isLocalDevHost) {
    return parsedUrl;
  }

  if (parsedUrl.port && parsedUrl.port !== '443') {
    throw Object.assign(new Error('Endpoint Web Push hanya mengizinkan port standar HTTPS (443).'), { status: 400 });
  }

  const isAllowedVendor =
    host === 'fcm.googleapis.com'
    || host === 'updates.push.services.mozilla.com'
    || host === 'push.apple.com'
    || host.endsWith('.push.apple.com')
    || host === 'notify.windows.com'
    || host.endsWith('.notify.windows.com');

  if (!isAllowedVendor) {
    throw Object.assign(
      new Error('Endpoint Web Push hanya diizinkan ke layanan push publik resmi (FCM, Mozilla, Apple, Windows) melalui HTTPS port 443.'),
      { status: 400 },
    );
  }

  return parsedUrl;
}

const MAX_PUSH_SUBS_PER_EMAIL = 5;
const MAX_PUSH_SUBS_GLOBAL = 500;

export function savePushSubscription(subscription, caller = null) {
  const endpoint = String(subscription?.endpoint || '').trim();
  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();

  if (!endpoint || !p256dh || !auth) {
    throw Object.assign(
      new Error('Format langganan Web Push tidak lengkap (endpoint, keys.p256dh, keys.auth wajib ada).'),
      { status: 400 },
    );
  }

  validatePushEndpointUrl(endpoint);

  const list = listPushSubscriptions();
  const now = new Date().toISOString();
  const entry = {
    endpoint,
    expirationTime: subscription?.expirationTime || null,
    keys: { p256dh, auth },
    email: String(caller?.email || subscription?.email || '').trim().toLowerCase(),
    role: String(caller?.role || subscription?.role || '').trim(),
    unit: String(caller?.unit || subscription?.unit || '').trim(),
    picCodes: Array.isArray(caller?.picCodes)
      ? caller.picCodes
      : Array.isArray(subscription?.picCodes)
        ? subscription.picCodes
        : [],
    userAgent: String(subscription?.userAgent || '').slice(0, 240),
    updatedAt: now,
  };

  const withoutSameEndpoint = list.filter((item) => item?.endpoint && item.endpoint !== endpoint);
  const ownSubs = entry.email
    ? withoutSameEndpoint
        .filter((item) => String(item.email || '').trim().toLowerCase() === entry.email)
        .slice(0, MAX_PUSH_SUBS_PER_EMAIL - 1)
    : [];
  const otherSubs = entry.email
    ? withoutSameEndpoint.filter((item) => String(item.email || '').trim().toLowerCase() !== entry.email)
    : withoutSameEndpoint;
  const nextList = [entry, ...ownSubs, ...otherSubs].slice(0, MAX_PUSH_SUBS_GLOBAL);
  writeKvStore(PUSH_SUBS_STORE_KEY, nextList, entry.email || 'system_push');
  return entry;
}

export function removePushSubscription(endpoint, actorEmail = 'system_push', options = {}) {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint) return false;
  const list = listPushSubscriptions();
  const target = list.find((item) => item?.endpoint === cleanEndpoint);
  if (!target) return false;
  const allowAnyOwner = Boolean(options?.allowAnyOwner);
  const actorLower = String(actorEmail || '').trim().toLowerCase();
  const ownerLower = String(target.email || '').trim().toLowerCase();
  if (!allowAnyOwner && ownerLower && ownerLower !== actorLower) {
    throw Object.assign(
      new Error('Akses ditolak: Anda hanya dapat membatalkan langganan Web Push milik akun sendiri.'),
      { status: 403 },
    );
  }
  const nextList = list.filter((item) => item?.endpoint !== cleanEndpoint);
  writeKvStore(PUSH_SUBS_STORE_KEY, nextList, actorEmail);
  return true;
}

export function removePushSubscriptionsByEmail(email, actorEmail = 'system_push') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;
  const list = listPushSubscriptions();
  const nextList = list.filter((item) => String(item?.email || '').trim().toLowerCase() !== cleanEmail);
  const removed = list.length - nextList.length;
  if (removed > 0) {
    writeKvStore(PUSH_SUBS_STORE_KEY, nextList, actorEmail);
  }
  return removed;
}

export async function sendWebPushNotification(subscription, payloadObj) {
  const endpoint = String(subscription?.endpoint || '').trim();
  if (!endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return { ok: false, status: 400, reason: 'INVALID_SUBSCRIPTION' };
  }

  try {
    validatePushEndpointUrl(endpoint);
    const { body } = encryptWebPushPayload(payloadObj, subscription.keys);
    const { authorization } = createVapidAuthHeader(endpoint);

    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
        TTL: '86400',
        Urgency: 'high',
      },
      body,
      signal: AbortSignal.timeout(8000),
    });

    if (response.status === 404 || response.status === 410) {
      removePushSubscription(endpoint, 'vapid_cleanup', { allowAnyOwner: true });
      return { ok: false, status: response.status, expired: true };
    }

    return {
      ok: response.ok,
      status: response.status,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'WEB_PUSH_NETWORK_ERROR',
    };
  }
}

function subscriptionMatchesTarget(sub, filter = {}) {
  const subRole = String(sub?.role || '').trim();
  const subRoleLower = subRole.toLowerCase();
  if (!filter || filter.broadcastAll || filter.targetType === 'ALL') {
    return subRoleLower !== 'pimpinan';
  }

  const subEmail = String(sub?.email || '').trim().toLowerCase();
  const subUnit = String(sub?.unit || '').trim().toLowerCase();
  const subPicCodes = Array.isArray(sub?.picCodes)
    ? sub.picCodes.map((c) => String(c || '').trim().toUpperCase())
    : [];

  const emailCandidates = [
    ...(Array.isArray(filter.targetEmails) ? filter.targetEmails : []),
    ...(Array.isArray(filter.emailRecipients) ? filter.emailRecipients : []),
  ];
  if (emailCandidates.length > 0) {
    const normalizedEmails = emailCandidates.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    if (subEmail && normalizedEmails.includes(subEmail)) return true;
  }

  if (Array.isArray(filter.targetRoles) && filter.targetRoles.length > 0) {
    if (subRole && filter.targetRoles.includes(subRole)) return true;
  }

  if (Array.isArray(filter.targetPicCodes) && filter.targetPicCodes.length > 0) {
    const normalizedPics = filter.targetPicCodes.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
    if (subPicCodes.some((code) => normalizedPics.includes(code))) return true;
  }

  if (filter.targetType) {
    const tType = String(filter.targetType).toUpperCase();
    const tVal = String(filter.targetValue || '').trim();
    if (tType === 'ROLE') {
      const lowerVal = tVal.toLowerCase();
      const lowerRole = subRole.toLowerCase();
      if (tVal.toUpperCase() === 'ALL_UNITS') return lowerRole !== 'superadmin_prp' && lowerRole !== 'spi' && lowerRole !== 'pimpinan';
      return (
        lowerRole === lowerVal
        || (lowerVal === 'kpi_only' && lowerRole === 'dual')
        || (lowerVal === 'iku_only' && lowerRole === 'dual')
      );
    }
    if (tType === 'PIC' || tType === 'UNIT') {
      const targetTokens = tVal
        .split(/[,;/+&]|\bdan\b/i)
        .map((s) => s.trim())
        .filter(Boolean);
      const upperTokens = targetTokens.map((s) => s.toUpperCase());
      if (subPicCodes.some((code) => upperTokens.includes(code))) return true;
      if (tVal && subUnit && targetTokens.some((tok) => subUnit.includes(tok.toLowerCase()))) return true;
      return false;
    }
    if (tType === 'USER') {
      const targetUsers = tVal
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      return Boolean(subEmail && targetUsers.includes(subEmail));
    }
  }

  return false;
}

export async function dispatchWebPushToTargets(payloadObj, filter = {}) {
  const subs = listPushSubscriptions();
  const matched = subs.filter((sub) => subscriptionMatchesTarget(sub, filter));
  if (matched.length === 0) {
    return { attempted: 0, delivered: 0 };
  }

  const results = await Promise.allSettled(
    matched.map((sub) => sendWebPushNotification(sub, payloadObj)),
  );

  const delivered = results.filter(
    (r) => r.status === 'fulfilled' && r.value?.ok,
  ).length;

  return {
    attempted: matched.length,
    delivered,
  };
}
