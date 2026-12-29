/**
 * Hub Realtime Server-Sent Events (SSE) untuk sinkronisasi instan lintas akun,
 * unit kerja KPI, Satuan Pengawasan Internal (SPI), dan Admin.
 */
import crypto from 'node:crypto';
import {
  doesBroadcastMatchUser,
  getDatabase,
  INTERNAL_KV_KEYS,
  isSessionActive,
  LIVE_SESSION_TTL_SECONDS,
  listAuditLogs,
  listBroadcastsForUser,
  readAllKvStores,
  readKvStore,
  touchSessionActivity,
} from './database.js';
import {
  getRemotePersistenceStatus,
  getRemoteRevision,
  isRemotePersistenceEnabled,
  syncFromRemoteIfNeeded,
  touchRemoteSessionHeartbeat,
} from './remotePersistence.js';
import { getAppVersionInfo } from './appVersion.js';
import {
  filterKpiWorkflowForCaller,
  sanitizeAuditLogsForCaller,
} from '../modules/kpi/kpiAccessPolicy.js';

const clients = new Map();
const MAX_CLIENTS_PER_IP = 100;
const MAX_CLIENTS_PER_USER = 5;
const MAX_GLOBAL_CLIENTS = 500;

let heartbeatInterval = null;
let remoteWatchInterval = null;
let remoteWatchBusy = false;
let lastObservedRemoteRev = '';
let lastKnownBuildId = getAppVersionInfo().buildId;

function ensureRemoteRevWatcher() {
  if (remoteWatchInterval || !isRemotePersistenceEnabled()) return;
  lastObservedRemoteRev = String(getRemotePersistenceStatus().syncedRev || '');
  remoteWatchInterval = setInterval(async () => {
    if (clients.size === 0) {
      clearInterval(remoteWatchInterval);
      remoteWatchInterval = null;
      return;
    }
    if (remoteWatchBusy) return;
    remoteWatchBusy = true;
    try {
      const remoteRev = await getRemoteRevision();
      if (remoteRev && remoteRev !== lastObservedRemoteRev) {
        const synced = await syncFromRemoteIfNeeded(getDatabase(), { force: true });
        if (synced?.synced) {
          lastObservedRemoteRev = remoteRev;
          const { stores, meta } = readAllKvStores();
          const updatedKeys = Object.keys(stores || {}).filter((k) => !INTERNAL_KV_KEYS.has(k));
          publishRealtimeEvent('state:updated', {
            updatedKeys,
            originClientId: '',
            stores,
            meta,
            audit: listAuditLogs(80),
            at: new Date().toISOString(),
          });
          publishBroadcastListSync();
        }
      }
    } catch {
      // Abaikan kesalahan sementara saat polling revisi remote
    } finally {
      remoteWatchBusy = false;
    }
  }, 3500);
  if (typeof remoteWatchInterval.unref === 'function') {
    remoteWatchInterval.unref();
  }
}

function ensureHeartbeat() {
  if (heartbeatInterval) return;
  heartbeatInterval = setInterval(() => {
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    const currentVersion = getAppVersionInfo();
    const versionChanged = Boolean(
      currentVersion?.buildId
      && lastKnownBuildId
      && currentVersion.buildId !== lastKnownBuildId,
    );
    if (versionChanged) {
      lastKnownBuildId = currentVersion.buildId;
    }
    const sysCfg = readKvStore('prp_system_config', {}).value || {};
    const maintenanceActive = Boolean(sysCfg.maintenanceMode);

    for (const [clientId, client] of clients.entries()) {
      try {
        const expSec = Number(client.user?.exp || 0);
        const isExpired = expSec > 0 && nowSec >= expSec;
        const isRevoked = Boolean(client.jti && !isSessionActive(client.jti));
        const isBlockedByMaintenance = maintenanceActive && client.user?.role !== 'superadmin_prp';
        if (isExpired || isRevoked || isBlockedByMaintenance) {
          sendSseEvent(client, 'session:revoked', {
            email: String(client.user?.email || '').trim().toLowerCase(),
            ...(isBlockedByMaintenance ? { code: 'MAINTENANCE_MODE', maintenanceMode: true } : {}),
            reason: isBlockedByMaintenance
              ? 'Sistem sedang dalam Mode Pemeliharaan. Sesi Anda diakhiri sementara.'
              : 'Sesi Anda telah berakhir atau dicabut. Silakan masuk kembali.',
            at: new Date(now).toISOString(),
          });
          try {
            client.res.end();
          } catch {
            // Stream already closed
          }
          clients.delete(clientId);
          continue;
        }
        if (client.jti) {
          touchSessionActivity(client.jti);
          touchRemoteSessionHeartbeat(client.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
        }
        if (versionChanged) {
          sendSseEvent(client, 'app:version', {
            ...currentVersion,
            at: new Date(now).toISOString(),
          });
        }
        client.res.write(`: heartbeat ${now}\n\n`);
      } catch {
        clients.delete(clientId);
      }
    }
    if (clients.size === 0 && heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }, 15000);
  if (typeof heartbeatInterval.unref === 'function') {
    heartbeatInterval.unref();
  }
}

export function registerSseClient(req, res, user, ip) {
  if (clients.size >= MAX_GLOBAL_CLIENTS) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Kapasitas koneksi realtime server penuh.' }));
    return null;
  }
  const ipCount = [...clients.values()].filter((c) => c.ip === ip).length;
  if (ipCount >= MAX_CLIENTS_PER_IP) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Batas koneksi realtime per IP tercapai.' }));
    return null;
  }
  const userEmailLower = String(user?.email || '').trim().toLowerCase();
  if (userEmailLower) {
    const userCount = [...clients.values()].filter(
      (c) => String(c.user?.email || '').trim().toLowerCase() === userEmailLower,
    ).length;
    if (userCount >= MAX_CLIENTS_PER_USER) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Batas koneksi realtime per akun tercapai (maksimal 5 tab aktif).' }));
      return null;
    }
  }

  const clientId = `sse_${crypto.randomUUID()}`;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const userAgent = String(req.headers?.['user-agent'] || '');
  const client = {
    id: clientId,
    res,
    user: user || null,
    jti: user?.jti || null,
    ip,
    userAgent,
    connectedAt: new Date().toISOString(),
  };
  clients.set(clientId, client);
  try {
    res.write('retry: 2000\n\n');
  } catch {
    clients.delete(clientId);
    return null;
  }
  if (client.jti) {
    touchSessionActivity(client.jti);
    touchRemoteSessionHeartbeat(client.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
  }
  ensureHeartbeat();
  ensureRemoteRevWatcher();

  const appVersion = getAppVersionInfo();
  if (appVersion?.buildId) {
    lastKnownBuildId = appVersion.buildId;
  }

  const isVercelServerless = Boolean(process.env.VERCEL);
  sendSseEvent(client, 'connected', {
    clientId,
    user: user ? { email: user.email, role: user.role, picCodes: user.picCodes || [], jti: user.jti || null } : null,
    appVersion,
    connectedAt: client.connectedAt,
    serverlessDigestMode: isVercelServerless,
    recommendedPollMs: isVercelServerless ? 5000 : 12000,
  });

  // Kirim daftar siaran aktif per-pengguna segera saat SSE tersambung/tersambung ulang
  // agar penghentian siaran yang terjadi selama recycle koneksi tetap menarik banner secara otomatis.
  if (user?.email) {
    try {
      sendSseEvent(client, 'broadcast:sync', {
        broadcasts: listBroadcastsForUser(user),
        at: new Date().toISOString(),
      });
    } catch {
      // Abaikan jika gagal memuat daftar siaran awal
    }
  }

  // Pada Vercel Serverless, jangan menahan fungsi Lambda tetap hidup 46 detik secara terus-menerus
  // (memboroskan kuota Fluid Compute & bandwidth Upstash). Kirim handshake awal + broadcast:sync lalu
  // tutup bersih agar klien memakai polling digest ringan berbasis revisi (<30ms per cek, 0 download bila tetap).
  if (isVercelServerless) {
    clients.delete(clientId);
    try {
      res.write(': serverless-digest-handoff\n\n');
      res.end();
    } catch {
      // Abaikan jika stream sudah ditutup
    }
    return client;
  }

  if (user?.email) {
    const targetEmail = user.email.toLowerCase();
    const sameAccountClients = [...clients.values()].filter(
      (c) => c.user?.email && c.user.email.toLowerCase() === targetEmail,
    );
    const distinctSessions = new Set(sameAccountClients.map((c) => c.jti || c.id));
    if (distinctSessions.size > 1) {
      const sessionJtis = [...distinctSessions];
      for (const sibling of sameAccountClients) {
        const other = sameAccountClients.find((c) => (c.jti || c.id) !== (sibling.jti || sibling.id)) || client;
        sendSseEvent(sibling, 'session:concurrent', {
          email: targetEmail,
          activeCount: distinctSessions.size,
          sessionJtis,
          ip: other.ip || ip,
          userAgent: other.userAgent || userAgent,
          at: new Date().toISOString(),
        });
      }
    }
  }

  const cleanup = () => {
    clients.delete(clientId);
  };
  if (typeof req?.on === 'function') {
    req.on('close', cleanup);
    req.on('error', cleanup);
  }
  if (typeof res?.on === 'function') {
    res.on('close', cleanup);
    res.on('error', cleanup);
  }
  return client;
}

function sendSseEvent(client, eventName, data) {
  try {
    const payload = JSON.stringify(data);
    client.res.write(`event: ${eventName}\ndata: ${payload}\n\n`);
  } catch {
    clients.delete(client.id);
  }
}

function doesNotificationTargetClient(notif, user) {
  if (!notif || !user?.email) return false;
  if (user.role === 'superadmin_prp') return true;
  const emailLower = String(user.email || '').trim().toLowerCase();
  if (String(notif.actorEmail || '').trim().toLowerCase() === emailLower) return true;
  const targetType = String(notif.targetType || 'ALL').toUpperCase();
  const targetValue = String(notif.targetValue || '').trim();
  if (user.createdAt && notif.createdAt && targetType !== 'USER') {
    const userCreatedMs = Date.parse(user.createdAt);
    const notifCreatedMs = Date.parse(notif.createdAt);
    if (Number.isFinite(userCreatedMs) && Number.isFinite(notifCreatedMs) && notifCreatedMs < userCreatedMs - 5000) {
      return false;
    }
  }
  if (targetType === 'ALL') return true;
  if (targetType === 'ROLE') {
    if (targetValue === 'kpi_only') return user.role === 'kpi_only' || user.role === 'dual';
    return user.role === targetValue;
  }
  if (targetType === 'USER') {
    const targets = targetValue.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    return targets.includes(emailLower);
  }
  if (targetType === 'PIC') {
    const targetPics = targetValue.split(/[,;/+&]|\bdan\b/i).map((s) => s.trim().toUpperCase()).filter(Boolean);
    const userPics = (user.picCodes || []).map((c) => String(c || '').trim().toUpperCase());
    return targetPics.some((p) => userPics.includes(p));
  }
  return false;
}

export function publishRealtimeEvent(eventName, payload, filterFn = null) {
  let delivered = 0;
  const cachedPeriods = (payload && typeof payload === 'object' && Array.isArray(payload.stores?.prp_periods))
    ? payload.stores.prp_periods
    : readKvStore('prp_periods', []).value;
  const rawWorkflowForAudit = (payload && typeof payload === 'object' && payload.stores?.prp_kpi_distribution_v1)
    ? payload.stores.prp_kpi_distribution_v1
    : readKvStore('prp_kpi_distribution_v1', null).value;
  for (const client of clients.values()) {
    if (eventName === 'state:updated' && !client.user) {
      continue;
    }
    if (typeof filterFn === 'function' && !filterFn(client)) {
      continue;
    }
    let clientPayload = payload;
    if (payload && typeof payload === 'object') {
      const nextPayload = { ...payload };
      const isSuperadmin = client.user?.role === 'superadmin_prp';
      if (payload.stores && typeof payload.stores === 'object') {
        const nextStores = { ...payload.stores };
        for (const internalKey of INTERNAL_KV_KEYS) {
          delete nextStores[internalKey];
        }
        if (!isSuperadmin) {
          if (nextStores.prp_kpi_distribution_v1) {
            nextStores.prp_kpi_distribution_v1 = filterKpiWorkflowForCaller(
              nextStores.prp_kpi_distribution_v1,
              client.user,
              cachedPeriods,
            );
          }
          if (Array.isArray(nextStores.prp_notifications_v1)) {
            nextStores.prp_notifications_v1 = nextStores.prp_notifications_v1.filter((n) => doesNotificationTargetClient(n, client.user));
          }
          if (Array.isArray(nextStores.prp_email_outbox_v1)) {
            const clientEmail = String(client.user?.email || '').toLowerCase();
            nextStores.prp_email_outbox_v1 = nextStores.prp_email_outbox_v1.filter((m) => {
              const actor = String(m?.actorEmail || '').toLowerCase();
              const toList = Array.isArray(m?.toEmails) ? m.toEmails.map((e) => String(e || '').toLowerCase()) : [];
              return actor === clientEmail || toList.includes(clientEmail);
            });
          }
          if (client.user?.role === 'pimpinan') {
            if (Array.isArray(nextStores.prp_periods)) {
              nextStores.prp_periods = nextStores.prp_periods.filter(
                (p) => p && String(p.status || '').trim().toLowerCase() !== 'draft',
              );
            }
            delete nextStores.prp_users;
            delete nextStores.prp_notifications_v1;
            delete nextStores.prp_email_outbox_v1;
            delete nextStores.prp_kpi_config;
            delete nextStores.prp_spi_audit_v1;
            delete nextPayload.users;
            nextPayload.audit = [];
            if (Array.isArray(nextPayload.updatedKeys)) {
              nextPayload.updatedKeys = nextPayload.updatedKeys.filter(
                (k) => !['prp_users', 'prp_notifications_v1', 'prp_email_outbox_v1', 'prp_kpi_config', 'prp_spi_audit_v1'].includes(k),
              );
            }
          } else if (client.user?.role !== 'spi') {
            delete nextStores.prp_spi_audit_v1;
            if (Array.isArray(nextPayload.updatedKeys)) {
              nextPayload.updatedKeys = nextPayload.updatedKeys.filter((k) => k !== 'prp_spi_audit_v1');
            }
          }
        }
        nextPayload.stores = nextStores;
      }
      if (!isSuperadmin) {
        if (nextPayload.meta && typeof nextPayload.meta === 'object') {
          const filteredMeta = {};
          const blockedKeysForPimpinan = new Set([
            'prp_users',
            'prp_notifications_v1',
            'prp_email_outbox_v1',
            'prp_kpi_config',
            'prp_spi_audit_v1',
          ]);
          for (const [mk, mv] of Object.entries(nextPayload.meta)) {
            if (INTERNAL_KV_KEYS.has(mk) || mk === 'prp_iku_submissions_v1') continue;
            if (client.user?.role === 'pimpinan' && blockedKeysForPimpinan.has(mk)) continue;
            if (client.user?.role !== 'spi' && mk === 'prp_spi_audit_v1') continue;
            if (mv && typeof mv === 'object') {
              const { updatedBy: _dropUpdatedBy, ...safeMetaEntry } = mv;
              filteredMeta[mk] = safeMetaEntry;
            } else {
              filteredMeta[mk] = mv;
            }
          }
          nextPayload.meta = filteredMeta;
        }
        if (nextPayload.actor && typeof nextPayload.actor === 'object') {
          const clientEmail = String(client.user?.email || '').toLowerCase();
          const actorEmail = String(nextPayload.actor.email || '').toLowerCase();
          if (actorEmail !== clientEmail) {
            nextPayload.actor = { role: nextPayload.actor.role || '' };
          }
        }
        if (nextPayload.broadcast && Array.isArray(nextPayload.broadcast.acknowledgements)) {
          const clientEmail = String(client.user?.email || '').toLowerCase();
          nextPayload.broadcast = {
            ...nextPayload.broadcast,
            acknowledgements: nextPayload.broadcast.acknowledgements.filter(
              (a) => String(a?.email || '').trim().toLowerCase() === clientEmail,
            ),
          };
        }
      }
      if (!isSuperadmin && Array.isArray(nextPayload.audit)) {
        nextPayload.audit = sanitizeAuditLogsForCaller(nextPayload.audit, client.user, rawWorkflowForAudit);
      }
      clientPayload = nextPayload;
    }
    sendSseEvent(client, eventName, clientPayload);
    delivered += 1;
  }
  return delivered;
}

export function notifyConcurrentLoginByEmail(email, sessionInfo = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;
  return publishRealtimeEvent(
    'session:concurrent',
    {
      email: cleanEmail,
      activeCount: Math.max(2, Number(sessionInfo.activeCount) || 2),
      sessionJtis: Array.isArray(sessionInfo.sessionJtis) ? sessionInfo.sessionJtis : [],
      ip: sessionInfo.ip || '',
      userAgent: sessionInfo.userAgent || '',
      jti: sessionInfo.jti || '',
      at: sessionInfo.at || new Date().toISOString(),
    },
    (client) => String(client.user?.email || '').toLowerCase() === cleanEmail,
  );
}

export function disconnectSseClientByJti(email, jti) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanJti = String(jti || '').trim();
  if (!cleanJti) return 0;
  let removed = 0;
  for (const [id, client] of clients.entries()) {
    if (client.jti !== cleanJti) continue;
    if (cleanEmail && String(client.user?.email || '').toLowerCase() !== cleanEmail) continue;
    try {
      client.res.end();
    } catch {
      // Abaikan
    }
    clients.delete(id);
    removed += 1;
  }
  return removed;
}

export function notifySessionCountUpdated(email, activeCount = 1, sessionJtis = []) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;
  return publishRealtimeEvent(
    'session:updated',
    {
      email: cleanEmail,
      activeCount: Math.max(0, Number(activeCount) || 0),
      sessionJtis: Array.isArray(sessionJtis) ? sessionJtis : [],
      at: new Date().toISOString(),
    },
    (client) => String(client.user?.email || '').toLowerCase() === cleanEmail,
  );
}

export function notifyRevokedSessions(
  email,
  keepJti = null,
  reason = 'Sesi ini diakhiri dari sesi aktif lain pada akun yang sama.',
) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;
  let notified = 0;
  for (const [id, client] of clients.entries()) {
    if (String(client.user?.email || '').toLowerCase() !== cleanEmail) continue;
    if (keepJti && client.jti === keepJti) continue;
    sendSseEvent(client, 'session:revoked', {
      email: cleanEmail,
      reason,
      at: new Date().toISOString(),
    });
    try {
      client.res.end();
    } catch {
      // Abaikan
    }
    clients.delete(id);
    notified += 1;
  }
  return notified;
}

export function notifyRevokedNonAdminSessions(
  reason = 'Sistem sedang dalam Mode Pemeliharaan. Sesi Anda diakhiri sementara hingga pemeliharaan selesai.',
) {
  let notified = 0;
  for (const [id, client] of clients.entries()) {
    if (!client.user || client.user.role === 'superadmin_prp') continue;
    sendSseEvent(client, 'session:revoked', {
      email: String(client.user.email || '').trim().toLowerCase(),
      code: 'MAINTENANCE_MODE',
      maintenanceMode: true,
      reason,
      at: new Date().toISOString(),
    });
    try {
      client.res.end();
    } catch {
      // Abaikan
    }
    clients.delete(id);
    notified += 1;
  }
  return notified;
}

export function publishBroadcastListSync() {
  let delivered = 0;
  const now = new Date().toISOString();
  for (const client of clients.values()) {
    if (!client.user) continue;
    sendSseEvent(client, 'broadcast:sync', {
      broadcasts: listBroadcastsForUser(client.user),
      at: now,
    });
    delivered += 1;
  }
  return delivered;
}

export function publishTargetedBroadcastEvent(eventName, broadcast) {
  return publishRealtimeEvent(eventName, { broadcast, at: new Date().toISOString() }, (client) => {
    if (!client.user) return broadcast.targetType === 'ALL';
    if (client.user.role === 'superadmin_prp') return true;
    return doesBroadcastMatchUser(broadcast, client.user);
  });
}

export function publishAuditLogEvent(auditEntries = []) {
  if (!Array.isArray(auditEntries) || auditEntries.length === 0) return 0;
  return publishRealtimeEvent(
    'audit:updated',
    { audit: auditEntries, at: new Date().toISOString() },
    (client) => Boolean(client.user && ['superadmin_prp', 'spi'].includes(client.user.role)),
  );
}

export function getActiveSseJtisForEmail(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const active = new Set();
  if (!cleanEmail) return active;
  for (const client of clients.values()) {
    if (String(client.user?.email || '').trim().toLowerCase() === cleanEmail && client.jti) {
      active.add(client.jti);
    }
  }
  return active;
}

export function getRealtimeStats() {
  return {
    connectedClients: clients.size,
    authenticatedClients: [...clients.values()].filter((c) => Boolean(c.user)).length,
  };
}

export function closeAllSseClients() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (remoteWatchInterval) {
    clearInterval(remoteWatchInterval);
    remoteWatchInterval = null;
  }
  for (const client of clients.values()) {
    try {
      client.res.end();
    } catch {
      // Koneksi sudah ditutup
    }
  }
  clients.clear();
}
