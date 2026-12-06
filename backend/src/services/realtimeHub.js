/**
 * Hub Realtime Server-Sent Events (SSE) untuk sinkronisasi instan lintas akun,
 * unit kerja KPI, Satuan Pengawasan Internal (SPI), dan Admin.
 */
import crypto from 'node:crypto';
import { doesBroadcastMatchUser } from './database.js';
import { getAppVersionInfo } from './appVersion.js';
import { filterKpiWorkflowForCaller } from '../modules/kpi/kpiAccessPolicy.js';

const clients = new Map();
const MAX_CLIENTS_PER_IP = 100;

let heartbeatInterval = null;
let lastKnownBuildId = getAppVersionInfo().buildId;

function ensureHeartbeat() {
  if (heartbeatInterval) return;
  heartbeatInterval = setInterval(() => {
    const now = Date.now();
    const currentVersion = getAppVersionInfo();
    const versionChanged = Boolean(
      currentVersion?.buildId
      && lastKnownBuildId
      && currentVersion.buildId !== lastKnownBuildId,
    );
    if (versionChanged) {
      lastKnownBuildId = currentVersion.buildId;
    }

    for (const [clientId, client] of clients.entries()) {
      try {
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
  const ipCount = [...clients.values()].filter((c) => c.ip === ip).length;
  if (ipCount >= MAX_CLIENTS_PER_IP) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Batas koneksi realtime per IP tercapai.' }));
    return null;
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
  ensureHeartbeat();

  const appVersion = getAppVersionInfo();
  if (appVersion?.buildId) {
    lastKnownBuildId = appVersion.buildId;
  }

  sendSseEvent(client, 'connected', {
    clientId,
    user: user ? { email: user.email, role: user.role, picCodes: user.picCodes || [], jti: user.jti || null } : null,
    appVersion,
    connectedAt: client.connectedAt,
  });

  if (user?.email) {
    const targetEmail = user.email.toLowerCase();
    const sameAccountClients = [...clients.values()].filter(
      (c) => c.user?.email && c.user.email.toLowerCase() === targetEmail,
    );
    const distinctSessions = new Set(sameAccountClients.map((c) => c.jti || c.id));
    if (distinctSessions.size > 1) {
      for (const sibling of sameAccountClients) {
        const other = sameAccountClients.find((c) => (c.jti || c.id) !== (sibling.jti || sibling.id)) || client;
        sendSseEvent(sibling, 'session:concurrent', {
          email: targetEmail,
          activeCount: distinctSessions.size,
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
  req.on('close', cleanup);
  req.on('error', cleanup);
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

export function publishRealtimeEvent(eventName, payload, filterFn = null) {
  let delivered = 0;
  for (const client of clients.values()) {
    if (eventName === 'state:updated' && !client.user) {
      continue;
    }
    if (typeof filterFn === 'function' && !filterFn(client)) {
      continue;
    }
    let clientPayload = payload;
    if (payload && typeof payload === 'object' && client.user?.role !== 'superadmin_prp') {
      const nextPayload = { ...payload };
      if (payload.stores && typeof payload.stores === 'object') {
        const nextStores = { ...payload.stores };
        if (nextStores.prp_kpi_distribution_v1) {
          nextStores.prp_kpi_distribution_v1 = filterKpiWorkflowForCaller(nextStores.prp_kpi_distribution_v1, client.user);
        }
        if (client.user?.role !== 'spi') {
          delete nextStores.prp_spi_audit_v1;
          if (Array.isArray(nextPayload.updatedKeys)) {
            nextPayload.updatedKeys = nextPayload.updatedKeys.filter((k) => k !== 'prp_spi_audit_v1');
          }
        }
        nextPayload.stores = nextStores;
      }
      if (Array.isArray(payload.audit) && client.user?.role !== 'spi') {
        const clientEmail = String(client.user?.email || '').toLowerCase();
        nextPayload.audit = payload.audit.filter(
          (entry) => String(entry?.actor || '').toLowerCase() === clientEmail,
        );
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
      ip: sessionInfo.ip || '',
      userAgent: sessionInfo.userAgent || '',
      jti: sessionInfo.jti || '',
      at: sessionInfo.at || new Date().toISOString(),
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

export function publishTargetedBroadcastEvent(eventName, broadcast) {
  return publishRealtimeEvent(eventName, { broadcast, at: new Date().toISOString() }, (client) => {
    if (!client.user) return broadcast.targetType === 'ALL';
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
  for (const client of clients.values()) {
    try {
      client.res.end();
    } catch {
      // Koneksi sudah ditutup
    }
  }
  clients.clear();
}
