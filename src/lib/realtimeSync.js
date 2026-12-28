/**
 * Mesin Sinkronisasi Realtime Terpadu & Siaran Instruksi Pusat (Broadcast)
 * Menghubungkan Frontend React dengan Backend SQLite WAL (/api/v1/*),
 * Server-Sent Events (SSE /api/v1/realtime/stream), BroadcastChannel lintas tab,
 * serta Notifikasi Sistem Layar Kunci (OS Push Notification).
 */
import {
  dispatchOsNotification,
  checkForAppUpdate,
  handleRemoteBuildId,
} from './pwaNotifications.js';
import {
  readTabSessionUser,
  readTabAccessToken,
  writeTabAccessToken,
  emitConcurrentSessionAlert,
  clearConcurrentSessionAlert,
  reconcileConcurrentSessionsWithServer,
  emitSessionRevoked,
  summarizeUserAgent,
} from './sessionIsolation.js';
import { apiUrl } from './apiConfig.js';
import {
  clearAllTabScopedStores,
  readScopedRaw,
  removeScopedRaw,
  writeScopedRaw,
} from './scopedStorage.js';

const BROADCAST_STORAGE_KEY = 'prp_broadcasts_v1';
const BROADCAST_EVENT = 'prp-broadcasts-updated';
const REALTIME_STATUS_EVENT = 'prp-realtime-status';
const CHANNEL_NAME = 'performa_realtime_bus_v1';
const BOOTSTRAP_DONE_KEY = 'performa_bootstrap_done_v1';
const MAX_PUSH_RETRIES = 5;
const lastConfirmedStoreSerialized = new Map();

const clientId = `client_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
let isApplyingRemote = false;
let sseSource = null;
let broadcastChannel = null;
let pushDebounceTimer = null;
let pushRetryTimer = null;
let pushRetryAttempts = 0;
let pushInFlightPromise = null;
let activePushAbortController = null;
let activePushWasCancelled = false;
let bootstrapInFlightPromise = null;
let bootstrapInFlightToken = '';
let bootstrapDirty = false;
let pushGeneration = 0;
let lastFlushedGeneration = 0;
let bootstrappedToken = '';
const pendingStoreKeys = new Set();
const inFlightPushKeys = new Set();
const knownRemoteNotifIds = new Set();
const knownRemoteOutboxIds = new Set();
const recentPushedUnitEvidence = new Map();
const recentClearedUnitDrafts = new Map();
const recentClearedUnitEvidence = new Map();
const lastSeenFormResetAt = new Map();
let lastRemoteMeta = {};
let lastDigestHash = '';
const RECENT_EVIDENCE_GRACE_MS = 20000;
const RECENT_CLEARED_DRAFT_GRACE_MS = 25000;
const LOCAL_KPI_ENTRY_CACHE_PREFIXES = [
  'performa_kpi_bagian_abcd_v5:',
  'performa_kpi_notes_v1:',
  'performa_kpi_local_evidence_v1:',
  'performa_kpi_workflow_v1:',
];

export function clearLocalKpiEntryCachesForForm(formId = '') {
  if (typeof localStorage === 'undefined') return;
  const cleanFormId = String(formId || '').trim();
  try {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (!k) continue;
      const matchesPrefix = LOCAL_KPI_ENTRY_CACHE_PREFIXES.some((prefix) => (
        cleanFormId ? k.startsWith(`${prefix}${cleanFormId}`) : k.startsWith(prefix)
      ));
      if (matchesPrefix) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // Abaikan batas akses storage
  }
}

function recordClearedUnitDraftSnapshot(kpiStore, user) {
  if (!kpiStore || typeof kpiStore !== 'object' || !user || user.role === 'superadmin_prp') return;
  const userEmail = String(user.email || '').trim().toLowerCase();
  if (!userEmail) return;
  const suffix = `:${userEmail}`;
  const now = Date.now();
  const expiresAt = now + RECENT_CLEARED_DRAFT_GRACE_MS;
  const clearedKeys = Array.isArray(kpiStore._clearedDraftKeys) ? kpiStore._clearedDraftKeys : [];
  clearedKeys.forEach((k) => {
    const keyStr = String(k || '');
    if (!keyStr.toLowerCase().endsWith(suffix)) return;
    recentClearedUnitDrafts.set(keyStr, { clearedAt: now, expiresAt });
  });
  for (const [k, d] of Object.entries(kpiStore.drafts || {})) {
    if (!k.toLowerCase().endsWith(suffix)) continue;
    if (d && !d.clearedExplicitly) {
      recentClearedUnitDrafts.delete(k);
    }
  }
}

function purgeExpiredRecentClearedDrafts() {
  const now = Date.now();
  for (const [k, entry] of recentClearedUnitDrafts.entries()) {
    if (!entry || entry.expiresAt <= now) {
      recentClearedUnitDrafts.delete(k);
    }
  }
}

function recordClearedUnitEvidenceSnapshot(kpiStore, user) {
  if (!kpiStore || typeof kpiStore !== 'object' || !user || user.role === 'superadmin_prp') return;
  const userEmail = String(user.email || '').trim().toLowerCase();
  if (!userEmail) return;
  const suffix = `:${userEmail}`;
  const now = Date.now();
  const expiresAt = now + RECENT_CLEARED_DRAFT_GRACE_MS;
  const clearedEvKeys = Array.isArray(kpiStore._clearedEvidenceKeys) ? kpiStore._clearedEvidenceKeys : [];
  clearedEvKeys.forEach((k) => {
    const keyStr = String(k || '');
    if (!keyStr.toLowerCase().endsWith(suffix)) return;
    recentClearedUnitEvidence.set(keyStr, { clearedAt: now, expiresAt });
    recentPushedUnitEvidence.delete(keyStr);
  });
  for (const [k, evList] of Object.entries(kpiStore.evidence || {})) {
    if (!k.toLowerCase().endsWith(suffix)) continue;
    if (Array.isArray(evList) && evList.length > 0) {
      recentClearedUnitEvidence.delete(k);
    }
  }
}

function purgeExpiredRecentClearedEvidence() {
  const now = Date.now();
  for (const [k, entry] of recentClearedUnitEvidence.entries()) {
    if (!entry || entry.expiresAt <= now) {
      recentClearedUnitEvidence.delete(k);
    }
  }
}

function recordPushedUnitEvidenceSnapshot(kpiStore, user) {
  if (!kpiStore || typeof kpiStore !== 'object' || !user || user.role === 'superadmin_prp') return;
  const userEmail = String(user.email || '').trim().toLowerCase();
  if (!userEmail) return;
  const suffix = `:${userEmail}`;
  const now = Date.now();
  const expiresAt = now + RECENT_EVIDENCE_GRACE_MS;
  for (const [k, evList] of Object.entries(kpiStore.evidence || {})) {
    if (!k.toLowerCase().endsWith(suffix)) continue;
    if (!Array.isArray(evList) || evList.length === 0) {
      recentPushedUnitEvidence.delete(k);
      continue;
    }
    recentPushedUnitEvidence.set(k, {
      pushedAt: now,
      expiresAt,
      items: evList.map((ev) => ({ ...ev })),
    });
  }
}

function purgeExpiredRecentEvidence(now = Date.now()) {
  for (const [k, entry] of recentPushedUnitEvidence.entries()) {
    if (!entry || entry.expiresAt <= now) {
      recentPushedUnitEvidence.delete(k);
    }
  }
}
let realtimeStatus = {
  connected: false,
  mode: 'local-bus',
  lastSyncAt: null,
  serverAuditValid: true,
  syncPending: false,
  lastSyncError: '',
};
let serverClockOffsetMs = 0;

function updateServerClockOffset(serverTimeIso) {
  if (!serverTimeIso) return;
  const srvMs = Date.parse(serverTimeIso);
  if (Number.isFinite(srvMs)) {
    serverClockOffsetMs = srvMs - Date.now();
  }
}

export function getEstimatedServerNowMs() {
  return Date.now() + serverClockOffsetMs;
}

function notifyRealtimeStatus(patch) {
  realtimeStatus = { ...realtimeStatus, ...patch };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(REALTIME_STATUS_EVENT, { detail: realtimeStatus }));
  }
}

export function getRealtimeStatus() {
  const hasToken = Boolean(readTabAccessToken());
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (hasToken && isOnline && (!realtimeStatus.connected || realtimeStatus.mode === 'local-bus')) {
    return {
      ...realtimeStatus,
      connected: true,
      mode: sseSource && sseSource.readyState === 1 ? 'server-sse' : 'server-digest',
    };
  }
  return realtimeStatus;
}

export function subscribeRealtimeStatus(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback(getRealtimeStatus());
  window.addEventListener(REALTIME_STATUS_EVENT, handler);
  return () => window.removeEventListener(REALTIME_STATUS_EVENT, handler);
}

export function getAccessToken() {
  return readTabAccessToken();
}

export function setAccessToken(token) {
  writeTabAccessToken(token);
  if (token) {
    notifyRealtimeStatus({
      connected: true,
      mode: sseSource && sseSource.readyState === 1 ? 'server-sse' : 'server-digest',
      lastSyncAt: realtimeStatus.lastSyncAt || new Date().toISOString(),
    });
  } else {
    notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
  }
}

function getCurrentUserFromStorage() {
  return readTabSessionUser();
}

function readStoreRaw(key) {
  return readScopedRaw(key);
}

function writeStoreRaw(key, serialized) {
  writeScopedRaw(key, serialized);
}

function removeStoreRaw(key) {
  removeScopedRaw(key);
}

export function isBootstrapHydratedForCurrentTab() {
  const token = getAccessToken();
  if (!token) return true;
  if (bootstrappedToken === token) return true;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(BOOTSTRAP_DONE_KEY) === token) {
      return true;
    }
  } catch {
    // Abaikan
  }
  return false;
}

export function resetRealtimeSessionState() {
  clearTimeout(pushDebounceTimer);
  pushDebounceTimer = null;
  clearTimeout(pushRetryTimer);
  pushRetryTimer = null;
  pushRetryAttempts = 0;
  pendingStoreKeys.clear();
  inFlightPushKeys.clear();
  knownRemoteNotifIds.clear();
  knownRemoteOutboxIds.clear();
  recentPushedUnitEvidence.clear();
  recentClearedUnitDrafts.clear();
  recentClearedUnitEvidence.clear();
  lastSeenFormResetAt.clear();
  if (activePushAbortController) {
    activePushWasCancelled = true;
    try {
      activePushAbortController.abort();
    } catch {
      // Abaikan
    }
    activePushAbortController = null;
  }
  lastRemoteMeta = {};
  lastConfirmedStoreSerialized.clear();
  lastDigestHash = '';
  bootstrappedToken = '';
  bootstrapInFlightPromise = null;
  bootstrapInFlightToken = '';
  pushGeneration += 1;
  clearAllTabScopedStores();
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(BOOTSTRAP_DONE_KEY);
    }
  } catch {
    // Abaikan kesalahan pembersihan sessionStorage
  }
}

function broadcastStateUpdatedToTabs(storesPayload = {}, sender = null) {
  if (!broadcastChannel || !storesPayload || Object.keys(storesPayload).length === 0) return;
  const resolvedSender = sender || getCurrentUserFromStorage();
  try {
    broadcastChannel.postMessage({
      type: 'state:updated',
      originClientId: clientId,
      senderEmail: String(resolvedSender?.email || '').toLowerCase(),
      senderRole: String(resolvedSender?.role || ''),
      stores: storesPayload,
      at: new Date().toISOString(),
    });
  } catch {
    // Abaikan kegagalan BroadcastChannel
  }
}

function dispatchStoreRefreshEvents(changedKeys = []) {
  if (typeof window === 'undefined') return;
  const set = new Set(changedKeys);
  if (set.has('prp_kpi_distribution_v1')) {
    window.dispatchEvent(new Event('prp-kpi-workflow-updated'));
  }
  if (set.has('prp_kpi_config') || set.has('prp_kpi_validation_rules')) {
    window.dispatchEvent(new Event('prp-kpi-config-updated'));
  }
  if (set.has('prp_notifications_v1') || set.has('prp_email_outbox_v1')) {
    window.dispatchEvent(new Event('prp-notifications-updated'));
  }
  if (set.has('prp_spi_audit_v1')) {
    window.dispatchEvent(new Event('prp-spi-audit-updated'));
    window.dispatchEvent(new Event('prp-kpi-workflow-updated'));
  }
  window.dispatchEvent(new Event('prp-admin-updated'));
}

function mergeRemoteUsersPreservingLocalSecrets(incomingUsers = []) {
  let existing = [];
  try {
    const raw = JSON.parse(readStoreRaw('prp_users') || '[]');
    existing = Array.isArray(raw) ? raw : [];
  } catch {
    existing = [];
  }
  const existingByEmail = new Map(
    existing
      .filter((u) => typeof u?.email === 'string')
      .map((u) => [u.email.toLowerCase(), u])
  );
  const hasPendingUsersPush = pendingStoreKeys.has('prp_users') || inFlightPushKeys.has('prp_users');
  const seenEmails = new Set();
  const merged = incomingUsers.map((user) => {
    const email = String(user?.email || '').toLowerCase();
    if (email) seenEmails.add(email);
    const prev = email ? existingByEmail.get(email) : null;
    const cleaned = { ...user, hasServerPassword: true };
    delete cleaned.password;
    delete cleaned.passwordUpdatedByAdmin;
    if (prev?.passwordUpdatedByAdmin === true && prev?.password && hasPendingUsersPush) {
      return { ...cleaned, password: prev.password, passwordUpdatedByAdmin: true };
    }
    return cleaned;
  });
  if (hasPendingUsersPush) {
    existing.forEach((localUser) => {
      const email = String(localUser?.email || '').toLowerCase();
      if (email && !seenEmails.has(email)) {
        merged.push(localUser);
        seenEmails.add(email);
      }
    });
  }
  return merged;
}

function scopeKpiDistributionForUser(workflow, user, { forPush = false } = {}) {
  if (!workflow || typeof workflow !== 'object') return workflow;
  if (!user?.email) {
    return {
      ...workflow,
      drafts: {},
      submissions: {},
      evidence: {},
      adminOverrides: {},
      revisions: {},
    };
  }
  if (user.role === 'superadmin_prp') {
    return workflow;
  }
  if (user.role === 'pimpinan') {
    if (forPush) {
      return { forms: [], drafts: {}, submissions: {}, evidence: {}, revisions: {} };
    }
    return {
      ...workflow,
      drafts: {},
      submissions: {},
      evidence: {},
      adminOverrides: {},
      revisions: {},
    };
  }

  const emailLower = String(user.email || '').trim().toLowerCase();
  const suffix = `:${emailLower}`;
  const isSpiReadRekap = user.role === 'spi' && !forPush;

  const scopedDrafts = {};
  for (const [k, val] of Object.entries(workflow.drafts || {})) {
    if (k.toLowerCase().endsWith(suffix)) {
      scopedDrafts[k] = val;
    }
  }

  const scopedSubmissions = {};
  for (const [k, subVal] of Object.entries(workflow.submissions || {})) {
    if (k.toLowerCase().endsWith(suffix)) {
      scopedSubmissions[k] = subVal;
    } else if (isSpiReadRekap && subVal && ['APPROVED', 'LOCKED'].includes(subVal.status)) {
      scopedSubmissions[k] = subVal;
    }
  }

  const scopedEvidence = {};
  for (const [k, evVal] of Object.entries(workflow.evidence || {})) {
    if (k.toLowerCase().endsWith(suffix)) {
      scopedEvidence[k] = evVal;
    } else if (isSpiReadRekap) {
      const subVal = workflow.submissions?.[k];
      if (subVal && ['APPROVED', 'LOCKED'].includes(subVal.status)) {
        scopedEvidence[k] = evVal;
      }
    }
  }

  const next = {
    ...workflow,
    drafts: scopedDrafts,
    submissions: scopedSubmissions,
    evidence: scopedEvidence,
  };
  if (forPush) {
    delete next.adminOverrides;
  }
  return next;
}

const RECENT_REMOTE_NOTIF_WINDOW_MS = 15 * 60 * 1000;

export function doesSyncNotificationMatchUser(notif, user) {
  if (!notif || !user || !user.email) return false;
  const email = String(user.email || '').toLowerCase();
  if (user.role === 'superadmin_prp' && notif.includeSuperadmin) return true;

  const targetType = String(notif.targetType || 'ALL').toUpperCase();
  const targetValue = String(notif.targetValue || '').trim();

  if (targetType === 'ALL') return true;
  if (targetType === 'ROLE') {
    if (targetValue === 'kpi_only') return user.role === 'kpi_only' || user.role === 'dual';
    if (targetValue === 'iku_only') return user.role === 'iku_only' || user.role === 'dual';
    return user.role === targetValue;
  }
  if (targetType === 'PIC') {
    const targetPics = new Set(
      targetValue
        .split(/[,;\s]+/)
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    );
    const userPics = Array.isArray(user.picCodes)
      ? user.picCodes.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
      : [];
    return userPics.some((code) => targetPics.has(code));
  }
  if (targetType === 'USER') {
    const allowedEmails = targetValue
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    return allowedEmails.includes(email);
  }
  return false;
}

export function notifyMatchingRemoteNotifications(incomingList = [], priorSerialized = null, userOverride = null) {
  if (!Array.isArray(incomingList) || incomingList.length === 0) return [];
  const user = userOverride || getCurrentUserFromStorage();
  if (!user?.email) return [];
  const email = String(user.email || '').toLowerCase();

  let prevIds = null;
  if (typeof priorSerialized === 'string' && priorSerialized.trim()) {
    try {
      const parsed = JSON.parse(priorSerialized);
      if (Array.isArray(parsed)) {
        prevIds = new Set(parsed.map((n) => n?.id).filter(Boolean));
      }
    } catch {
      prevIds = null;
    }
  }

  const dispatched = [];
  const nowMs = Date.now();
  for (const notif of incomingList) {
    if (!notif?.id || !notif?.title) continue;
    if (prevIds && prevIds.has(notif.id)) continue;
    if (notif.actorEmail && String(notif.actorEmail).toLowerCase() === email) continue;
    const isAlreadyRead = Array.isArray(notif.readBy)
      && notif.readBy.some((r) => String(r || '').toLowerCase() === email);
    if (isAlreadyRead) continue;
    if (!doesSyncNotificationMatchUser(notif, user)) continue;

    // Pada sinkronisasi pertama tanpa riwayat lokal, hanya tampilkan notifikasi yang masih baru (< 15 menit)
    if (!prevIds && notif.createdAt) {
      const ageMs = nowMs - Date.parse(notif.createdAt);
      if (Number.isFinite(ageMs) && ageMs > RECENT_REMOTE_NOTIF_WINDOW_MS) continue;
    }

    const kindLabel = notif.kind ? `[${notif.kind}] ` : '';
    const priority = String(
      notif.priority || (notif.kind === 'REVISION' ? 'URGENT' : 'IMPORTANT'),
    ).toUpperCase();
    dispatched.push(notif.id);
    dispatchOsNotification({
      id: notif.id,
      title: `${kindLabel}${notif.title}`,
      body: notif.message || notif.title,
      priority,
      url: notif.actionUrl || '/internal',
      actionLabel: notif.actionLabel || 'Buka Portal Kinerja',
    });
  }
  return dispatched;
}

function mergeRemoteStoreWithLocal(key, remoteVal, { sourceRole = '' } = {}) {
  if (!remoteVal || typeof remoteVal !== 'object') return remoteVal;
  try {
    const rawLocal = readStoreRaw(key);
    if (!rawLocal) return remoteVal;
    const localVal = JSON.parse(rawLocal);
    if (!localVal || typeof localVal !== 'object') return remoteVal;

    if (key === 'prp_spi_audit_v1') {
      // prp_spi_audit_v1 tidak pernah didorong lewat /sync/push (hanya mutasi langsung via /api/v1/spi/inspection
      // dan /api/v1/kpi/periods/reset), sehingga snapshot server selalu menjadi sumber kebenaran otoritatif.
      const remoteRecords = (remoteVal.records && typeof remoteVal.records === 'object')
        ? remoteVal.records
        : (remoteVal.byForm && typeof remoteVal.byForm === 'object' ? remoteVal.byForm : {});
      return {
        ...remoteVal,
        records: remoteRecords,
        byForm: remoteRecords,
        updatedAt: remoteVal.updatedAt || null,
      };
    }

    if (key === 'prp_kpi_distribution_v1') {
      const activeUser = getCurrentUserFromStorage();
      if ((!Array.isArray(remoteVal.forms) || remoteVal.forms.length === 0) && Array.isArray(localVal.forms) && localVal.forms.length > 0) {
        return scopeKpiDistributionForUser(localVal, activeUser, { forPush: false });
      }
      const userEmail = String(activeUser?.email || '').trim().toLowerCase();
      if (!userEmail) return scopeKpiDistributionForUser(remoteVal, null);

      const isCallerAdmin = activeUser?.role === 'superadmin_prp';
      if (isCallerAdmin) {
        // Jangan pernah biarkan paket scoped non-admin menimpa cache penuh Admin
        if (sourceRole && sourceRole !== 'superadmin_prp') {
          return localVal;
        }
        // Pertahankan mutasi lokal Admin hanya saat push benar-benar aktif mengantre/mengirim (bukan saat retry backoff pasca-gagal)
        if (
          (pendingStoreKeys.has('prp_kpi_distribution_v1') || inFlightPushKeys.has('prp_kpi_distribution_v1'))
          && pushRetryAttempts === 0
        ) {
          // Kosongkan lastDigestHash agar polling digest berikutnya segera menarik kiriman unit lain setelah push Admin selesai
          lastDigestHash = '';
          return localVal;
        }
        return remoteVal;
      }

      if (activeUser?.role === 'pimpinan') {
        return scopeKpiDistributionForUser(remoteVal, activeUser, { forPush: false });
      }

      const suffix = `:${userEmail}`;
      const scopedRemote = scopeKpiDistributionForUser(remoteVal, activeUser, { forPush: false });
      const nextDrafts = { ...(scopedRemote.drafts || {}) };
      const nextSubmissions = { ...(scopedRemote.submissions || {}) };
      const nextEvidence = { ...(scopedRemote.evidence || {}) };
      const remoteFormResetMsById = new Map();
      (scopedRemote.forms || []).forEach((f) => {
        if (f?.id && f.resetAt) {
          const ms = Date.parse(f.resetAt);
          if (Number.isFinite(ms)) remoteFormResetMsById.set(String(f.id), ms);
        }
      });
      const getEntryFormResetMs = (entryKey) => {
        const sep = String(entryKey).lastIndexOf(':');
        const fId = sep > 0 ? String(entryKey).slice(0, sep) : '';
        return remoteFormResetMsById.get(fId) || 0;
      };

      const hasPendingOrInFlightKpi = pendingStoreKeys.has('prp_kpi_distribution_v1') || inFlightPushKeys.has('prp_kpi_distribution_v1');
      const localClearedKeys = Array.isArray(localVal._clearedDraftKeys)
        ? localVal._clearedDraftKeys.filter((k) => String(k || '').toLowerCase().endsWith(suffix))
        : [];
      const localClearedSet = new Set(localClearedKeys.map((k) => String(k).toLowerCase()));
      const localClearedEvKeys = Array.isArray(localVal._clearedEvidenceKeys)
        ? localVal._clearedEvidenceKeys.filter((k) => String(k || '').toLowerCase().endsWith(suffix))
        : [];
      const localClearedEvSet = new Set(localClearedEvKeys.map((k) => String(k).toLowerCase()));
      const localClearedTs = (localVal._clearedDraftTimestamps && typeof localVal._clearedDraftTimestamps === 'object')
        ? localVal._clearedDraftTimestamps
        : {};
      if (hasPendingOrInFlightKpi) {
        for (const [k, locSub] of Object.entries(localVal.submissions || {})) {
          if (!k.toLowerCase().endsWith(suffix) || !locSub) continue;
          const resetMs = getEntryFormResetMs(k);
          const locTime = Date.parse(locSub.reviewedAt || locSub.updatedAt || locSub.submittedAt || '') || 0;
          if (resetMs > 0 && locTime <= resetMs) continue;
          const remSub = nextSubmissions[k];
          const remTime = Date.parse(remSub?.reviewedAt || remSub?.updatedAt || remSub?.submittedAt || '') || 0;
          if (!remSub || locTime >= remTime) {
            nextSubmissions[k] = locSub;
          }
        }

        // Hapus draf remote yang sudah dikosongkan di lokal selama push belum selesai
        for (const remKey of Object.keys(nextDrafts)) {
          if (!localClearedSet.has(remKey.toLowerCase())) continue;
          const remDraftTime = Date.parse(nextDrafts[remKey]?.updatedAt || '') || 0;
          const clearedAt = Number(localClearedTs[remKey]) || Date.now();
          if (clearedAt >= remDraftTime) {
            delete nextDrafts[remKey];
          }
        }

        for (const [k, locDraft] of Object.entries(localVal.drafts || {})) {
          if (!k.toLowerCase().endsWith(suffix) || !locDraft) continue;
          if (localClearedSet.has(k.toLowerCase())) continue;
          const resetMs = getEntryFormResetMs(k);
          const locTime = Date.parse(locDraft.updatedAt || '') || 0;
          if (resetMs > 0 && locTime <= resetMs) continue;
          const remDraft = nextDrafts[k];
          const remSub = nextSubmissions[k];
          const remDraftTime = Date.parse(remDraft?.updatedAt || '') || 0;
          const remSubTime = Date.parse(remSub?.reviewedAt || remSub?.updatedAt || remSub?.submittedAt || '') || 0;
          if ((!remDraft || locTime >= remDraftTime) && (!remSub || remSub.status === 'NEEDS_REVISION' || locTime > remSubTime)) {
            nextDrafts[k] = locDraft;
          }
        }

        for (const remEvKey of Object.keys(nextEvidence)) {
          if (localClearedEvSet.has(remEvKey.toLowerCase())) {
            nextEvidence[remEvKey] = [];
          }
        }

        for (const [k, locEvList] of Object.entries(localVal.evidence || {})) {
          if (!k.toLowerCase().endsWith(suffix) || !Array.isArray(locEvList)) continue;
          const resetMs = getEntryFormResetMs(k);
          const validLocEv = resetMs > 0
            ? locEvList.filter((ev) => (Date.parse(ev?.uploadedAt || ev?.createdAt || '') || 0) > resetMs)
            : locEvList;
          // Saat mutasi unit lokal sedang mengantre/mengirim, pertahankan daftar bukti lokal secara penuh (termasuk penghapusan)
          nextEvidence[k] = validLocEv;
        }
      } else {
        // Jendela pelindung pasca-pengosongan bukti: cegah SSE/bootstrap basi membangkitkan kembali bukti belum terverifikasi yang baru dihapus
        purgeExpiredRecentClearedEvidence();
        for (const [k, entry] of recentClearedUnitEvidence.entries()) {
          if (!k.toLowerCase().endsWith(suffix)) continue;
          const remEvList = Array.isArray(nextEvidence[k]) ? nextEvidence[k] : [];
          if (remEvList.length === 0) {
            recentClearedUnitEvidence.delete(k);
          } else {
            nextEvidence[k] = remEvList.filter((ev) => {
              if (ev?.status === 'VERIFIED') return true;
              const evTs = Date.parse(ev?.uploadedAt || ev?.createdAt || '') || 0;
              return evTs > entry.clearedAt;
            });
          }
        }
        // Jendela pelindung pasca-pengosongan draf: cegah SSE/bootstrap basi membangkitkan kembali draf yang baru dikosongkan
        purgeExpiredRecentClearedDrafts();
        for (const [k, entry] of recentClearedUnitDrafts.entries()) {
          if (!k.toLowerCase().endsWith(suffix)) continue;
          const remDraft = nextDrafts[k];
          if (!remDraft) {
            recentClearedUnitDrafts.delete(k);
          } else {
            const remDraftTime = Date.parse(remDraft.updatedAt || '') || 0;
            if (entry.clearedAt >= remDraftTime) {
              delete nextDrafts[k];
            } else {
              recentClearedUnitDrafts.delete(k);
            }
          }
        }
        // Jendela pelindung pasca-push bukti: cegah SSE/bootstrap lama dari /evidence/upload menimpa kartu bukti yang baru saja didorong
        purgeExpiredRecentEvidence();
        for (const [k, entry] of recentPushedUnitEvidence.entries()) {
          if (!k.toLowerCase().endsWith(suffix) || !Array.isArray(entry?.items) || entry.items.length === 0) continue;
          const resetMs = getEntryFormResetMs(k);
          if (resetMs > 0 && entry.pushedAt <= resetMs) {
            recentPushedUnitEvidence.delete(k);
            continue;
          }
          const remEvList = Array.isArray(nextEvidence[k]) ? nextEvidence[k] : [];
          const remIds = new Set(remEvList.map((ev) => String(ev?.id || '')).filter(Boolean));
          const missingFromRemote = entry.items.filter((ev) => ev?.id && !remIds.has(String(ev.id)));
          if (missingFromRemote.length === 0) {
            // Server sudah terkonvergensi dengan seluruh bukti yang baru didorong
            recentPushedUnitEvidence.delete(k);
          } else {
            nextEvidence[k] = [...remEvList, ...missingFromRemote];
          }
        }
      }

      return {
        ...scopedRemote,
        drafts: nextDrafts,
        submissions: nextSubmissions,
        evidence: nextEvidence,
        ...(hasPendingOrInFlightKpi && localClearedKeys.length > 0
          ? { _clearedDraftKeys: localClearedKeys, _clearedDraftTimestamps: localClearedTs }
          : {}),
        ...(hasPendingOrInFlightKpi && localClearedEvKeys.length > 0
          ? { _clearedEvidenceKeys: localClearedEvKeys }
          : {}),
      };
    }
  } catch {
    return remoteVal;
  }
  return remoteVal;
}

function applyRemoteStoresToLocal(
  storesMap = {},
  remoteUsers = null,
  remoteAudit = null,
  { isFullBootstrap = false, sourceRole = '', remoteMeta = null } = {},
) {
  if (typeof localStorage === 'undefined') return;
  isApplyingRemote = true;
  const changedKeys = [];
  const priorNotifRaw = readStoreRaw('prp_notifications_v1');
  const activeUser = getCurrentUserFromStorage();
  const canReadSpiAudit = Boolean(activeUser && ['superadmin_prp', 'spi'].includes(activeUser.role));
  try {
    if (!canReadSpiAudit && readStoreRaw('prp_spi_audit_v1') !== null) {
      removeStoreRaw('prp_spi_audit_v1');
    } else if (isFullBootstrap && !Object.prototype.hasOwnProperty.call(storesMap || {}, 'prp_spi_audit_v1') && !canReadSpiAudit) {
      removeStoreRaw('prp_spi_audit_v1');
    }

    for (const [key, val] of Object.entries(storesMap || {})) {
      if (val === undefined || val === null) continue;
      if (key === 'prp_spi_audit_v1' && !canReadSpiAudit) continue;
      // Tolak paket SSE/bootstrap yang versinya lebih lama daripada versi terakhir yang sudah dikonfirmasi server
      const incomingVersion = Number(remoteMeta?.[key]?.version);
      const knownVersion = Number(lastRemoteMeta?.[key]?.version);
      if (
        Number.isFinite(incomingVersion)
        && incomingVersion > 0
        && Number.isFinite(knownVersion)
        && knownVersion > 0
        && incomingVersion < knownVersion
      ) {
        continue;
      }
      const isPendingOrInFlight = pendingStoreKeys.has(key) || inFlightPushKeys.has(key);
      const adminWillSkipRemoteKpi = Boolean(
        key === 'prp_kpi_distribution_v1'
        && activeUser?.role === 'superadmin_prp'
        && isPendingOrInFlight
        && pushRetryAttempts === 0,
      );
      if (
        !adminWillSkipRemoteKpi
        && Number.isFinite(incomingVersion)
        && incomingVersion > 0
        && (!Number.isFinite(knownVersion) || incomingVersion >= knownVersion)
      ) {
        lastRemoteMeta = { ...lastRemoteMeta, [key]: remoteMeta[key] };
      }
      if (key === 'prp_kpi_distribution_v1' && Array.isArray(val?.forms)) {
        val.forms.forEach((f) => {
          if (!f?.id || !f.resetAt) return;
          const prevResetAt = lastSeenFormResetAt.get(String(f.id)) || '';
          const userEmailLower = String(activeUser?.email || '').trim().toLowerCase();
          const unitKey = userEmailLower ? `${f.id}:${userEmailLower}` : '';
          const hasOwnServerState = Boolean(
            unitKey && (val.submissions?.[unitKey] || val.drafts?.[unitKey]),
          );
          if (f.resetAt !== prevResetAt || (activeUser?.role !== 'superadmin_prp' && !hasOwnServerState)) {
            lastSeenFormResetAt.set(String(f.id), String(f.resetAt));
            clearLocalKpiEntryCachesForForm(f.id);
          }
        });
      }
      if (
        isPendingOrInFlight
        && key !== 'prp_kpi_distribution_v1'
        && key !== 'prp_spi_audit_v1'
        && key !== 'prp_users'
        && key !== 'prp_notifications_v1'
      ) {
        continue;
      }
      if (key === 'prp_notifications_v1' && Array.isArray(val)) {
        if (!sourceRole || isFullBootstrap) knownRemoteNotifIds.clear();
        val.forEach((n) => { if (n?.id) knownRemoteNotifIds.add(n.id); });
      }
      if (key === 'prp_email_outbox_v1' && Array.isArray(val)) {
        if (!sourceRole || isFullBootstrap) knownRemoteOutboxIds.clear();
        val.forEach((m) => { if (m?.id) knownRemoteOutboxIds.add(m.id); });
      }
      let nextVal = key === 'prp_users' && Array.isArray(val)
        ? mergeRemoteUsersPreservingLocalSecrets(val)
        : val;
      if (key === 'prp_notifications_v1' && Array.isArray(val) && isPendingOrInFlight) {
        // Pertahankan status baca (readBy) lokal yang sedang mengantre push agar bootstrap/SSE tidak mengembalikan badge belum dibaca
        let localNotifs = [];
        try {
          const parsedLocal = priorNotifRaw ? JSON.parse(priorNotifRaw) : [];
          localNotifs = Array.isArray(parsedLocal) ? parsedLocal : [];
        } catch {
          localNotifs = [];
        }
        const localById = new Map(localNotifs.filter((item) => item?.id).map((item) => [item.id, item]));
        nextVal = val.map((remoteItem) => {
          const localItem = remoteItem?.id ? localById.get(remoteItem.id) : null;
          if (!localItem) return remoteItem;
          const mergedReadBy = Array.from(new Set([
            ...(Array.isArray(remoteItem.readBy) ? remoteItem.readBy : []),
            ...(Array.isArray(localItem.readBy) ? localItem.readBy : []),
          ]));
          return { ...remoteItem, readBy: mergedReadBy };
        });
      }
      if (key === 'prp_kpi_distribution_v1' || key === 'prp_spi_audit_v1') {
        nextVal = mergeRemoteStoreWithLocal(key, nextVal, { sourceRole });
      }
      const serialized = JSON.stringify(nextVal);
      if (!isPendingOrInFlight) {
        lastConfirmedStoreSerialized.set(key, serialized);
      }
      if (readStoreRaw(key) !== serialized) {
        writeStoreRaw(key, serialized);
        changedKeys.push(key);
        if (key === 'prp_notifications_v1' && Array.isArray(nextVal)) {
          notifyMatchingRemoteNotifications(nextVal, priorNotifRaw);
        }
      }
    }
    if (Array.isArray(remoteUsers) && remoteUsers.length > 0) {
      const mergedRemote = mergeRemoteUsersPreservingLocalSecrets(remoteUsers);
      const serializedUsers = JSON.stringify(mergedRemote);
      if (!pendingStoreKeys.has('prp_users') && !inFlightPushKeys.has('prp_users')) {
        lastConfirmedStoreSerialized.set('prp_users', serializedUsers);
      }
      if (readStoreRaw('prp_users') !== serializedUsers) {
        writeStoreRaw('prp_users', serializedUsers);
        changedKeys.push('prp_users');
      }
    }
    if (Array.isArray(remoteAudit)) {
      const prevAuditRaw = readStoreRaw('prp_audit');
      if (canReadSpiAudit) {
        let nextAuditList = [];
        if (isFullBootstrap) {
          // Pada bootstrap penuh dari server, gunakan daftar audit otoritatif server (buang entri lokal semu hasil simpan gagal)
          nextAuditList = remoteAudit
            .filter((entry) => entry?.id)
            .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
            .slice(0, 500);
        } else {
          let existingAudit = [];
          try {
            existingAudit = JSON.parse(prevAuditRaw || '[]');
            if (!Array.isArray(existingAudit)) existingAudit = [];
          } catch {
            existingAudit = [];
          }
          const byId = new Map();
          [...remoteAudit, ...existingAudit].forEach((entry) => {
            if (entry?.id && !byId.has(entry.id)) byId.set(entry.id, entry);
          });
          nextAuditList = [...byId.values()]
            .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
            .slice(0, 500);
        }
        const serializedAudit = JSON.stringify(nextAuditList);
        if (prevAuditRaw !== serializedAudit) {
          writeStoreRaw('prp_audit', serializedAudit);
          changedKeys.push('prp_audit');
        }
      } else {
        const ownEmail = String(activeUser?.email || '').trim().toLowerCase();
        const ownAudit = remoteAudit
          .filter((entry) => ownEmail && String(entry?.actor || '').trim().toLowerCase() === ownEmail)
          .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
          .slice(0, 500);
        const serializedAudit = JSON.stringify(ownAudit);
        if (prevAuditRaw !== serializedAudit) {
          writeStoreRaw('prp_audit', serializedAudit);
          changedKeys.push('prp_audit');
        }
      }
    }
    if (changedKeys.length > 0) {
      dispatchStoreRefreshEvents(changedKeys);
    }
    notifyRealtimeStatus({ lastSyncAt: new Date().toISOString() });
  } finally {
    isApplyingRemote = false;
  }
}

export async function fetchPublicPortalMeta() {
  if (typeof fetch !== 'function') return { ok: false, connected: false };
  try {
    const res = await fetch(apiUrl('/api/v1/public/meta'), {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { ok: false, connected: false };
    }
    const data = await res.json();
    if (!data?.ok) return { ok: false, connected: false };
    if (data.appVersion?.buildId) {
      handleRemoteBuildId(data.appVersion.buildId, data.appVersion.builtAt, 'public-meta');
    }
    if (typeof localStorage !== 'undefined') {
      try {
        if (Array.isArray(data.units) && data.units.length > 0) {
          // Gunakan daftar unit otoritatif dari server secara penuh agar akun yang sudah dihapus Admin
          // langsung hilang dari dropdown halaman Login dan tidak muncul kembali dari cache lokal basi.
          const authoritativePublicUnits = data.units.map((u) => {
            const cleaned = { ...u, hasServerPassword: true };
            delete cleaned.password;
            delete cleaned.passwordUpdatedByAdmin;
            return cleaned;
          });
          localStorage.setItem('prp_users', JSON.stringify(authoritativePublicUnits));
        }
        const prevCfgRaw = localStorage.getItem('prp_system_config');
        const prevCfg = prevCfgRaw ? JSON.parse(prevCfgRaw) : {};
        localStorage.setItem(
          'prp_system_config',
          JSON.stringify({
            ...(prevCfg && typeof prevCfg === 'object' ? prevCfg : {}),
            institutionName: data.institutionName || prevCfg?.institutionName || 'Institut Teknologi PLN',
            maintenanceMode: Boolean(data.maintenanceMode),
            maintenanceMessage: data.maintenanceMode
              ? (data.maintenanceMessage || prevCfg?.maintenanceMessage || '')
              : (data.maintenanceMessage || ''),
          }),
        );
        if (!getAccessToken() && typeof window !== 'undefined') {
          window.dispatchEvent(new Event('prp-admin-updated'));
        }
      } catch {
        // Abaikan jika penyimpanan peramban terbatas
      }
    }
    return { ok: true, connected: true, ...data };
  } catch {
    return { ok: false, connected: false };
  }
}

export async function fetchAuditFromBackend({ action = '', actor = '', q = '', from = '', to = '', limit = 500 } = {}) {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') {
    return { ok: false, connected: false };
  }
  const params = new URLSearchParams();
  if (action) params.set('action', action);
  if (actor) params.set('actor', actor);
  if (q) params.set('q', q);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (from || to) params.set('tzOffset', String(new Date().getTimezoneOffset()));
  if (limit) params.set('limit', String(limit));
  try {
    const res = await fetch(apiUrl(`/api/v1/audit?${params.toString()}`), {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { ok: false, connected: true, status: res.status };
    }
    const data = await res.json();
    if (data?.ok && Array.isArray(data.entries) && !action && !actor && !q && !from && !to) {
      // Sinkronkan cache lokal prp_audit secara senyap agar tidak memicu loop fetch ulang di PRPGovernance
      const serialized = JSON.stringify(data.entries.slice(0, 500));
      if (readStoreRaw('prp_audit') !== serialized) {
        writeStoreRaw('prp_audit', serialized);
      }
    }
    return { ok: Boolean(data?.ok), connected: true, ...data };
  } catch {
    return { ok: false, connected: false };
  }
}

export async function fetchSystemDatabaseStatus() {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') {
    return { ok: false, connected: false, error: 'Sesi backend belum aktif.' };
  }
  try {
    const res = await fetch(apiUrl('/api/v1/system/status'), {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, connected: false, error: 'Respons server bukan JSON.' };
    }
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, connected: true, status: res.status, error: data?.error || 'Gagal memuat status basis data.' };
    }
    return { ok: true, connected: true, ...data };
  } catch {
    return { ok: false, connected: false, error: 'Server backend tidak dapat dijangkau.' };
  }
}

export async function triggerDatabaseCheckpoint() {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') {
    return { ok: false, error: 'Autentikasi Admin diperlukan.' };
  }
  try {
    const res = await fetch(apiUrl('/api/v1/system/checkpoint'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Tab-Isolated': '1',
      },
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: 'Respons server tidak valid.' };
    }
    const data = await res.json();
    return { ok: Boolean(res.ok && data?.ok), ...data };
  } catch {
    return { ok: false, error: 'Gagal menghubungi server untuk checkpoint basis data.' };
  }
}

export async function loginViaBackend(email, password, { onStatus } = {}) {
  const maxAttempts = 3;
  const retryDelaysMs = [500, 1100];
  let timeoutRetries = 0;
  try {
    const priorAccessToken = readTabAccessToken();
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(18000)
        : undefined;
      let res;
      try {
        res = await fetch(apiUrl('/api/v1/auth/login'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tab-Isolated': '1',
            ...(priorAccessToken ? { 'X-Prior-Session-Token': priorAccessToken } : {}),
          },
          body: JSON.stringify({
            email,
            password,
            ...(priorAccessToken ? { priorAccessToken } : {}),
          }),
          ...(signal ? { signal } : {}),
        });
      } catch (fetchErr) {
        const isTimeout = fetchErr?.name === 'TimeoutError' || fetchErr?.name === 'AbortError';
        if (isTimeout) {
          timeoutRetries += 1;
          if (timeoutRetries <= 1 && attempt < maxAttempts - 1) {
            onStatus?.('Menghubungkan ulang server autentikasi...');
            await new Promise((resolve) => setTimeout(resolve, 600));
            continue;
          }
          return {
            handledByBackend: true,
            success: false,
            status: 504,
            code: 'LOGIN_TIMEOUT',
            message: 'Waktu tunggu server autentikasi habis. Silakan tekan tombol masuk kembali.',
          };
        }
        if (attempt < maxAttempts - 1) {
          onStatus?.(`Menghubungkan ulang server autentikasi (percobaan ${attempt + 2}/${maxAttempts})...`);
          await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt] || 900));
          continue;
        }
        return { handledByBackend: false };
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return { handledByBackend: false };
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const isExplicitMaintenance = Boolean(data.maintenanceMode || data.code === 'MAINTENANCE_MODE');
        const isFatalStorage = data.code === 'REMOTE_STORAGE_ERROR';
        const isTransientBusy = res.status === 503 && !isExplicitMaintenance && !isFatalStorage;
        if (isTransientBusy && attempt < maxAttempts - 1) {
          onStatus?.(`Menunggu sinkronisasi server pusat (percobaan ${attempt + 2}/${maxAttempts})...`);
          await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt] || 1100));
          continue;
        }
        return {
          handledByBackend: true,
          success: false,
          status: res.status,
          code: String(data.code || ''),
          message: data.error || 'Autentikasi gagal.',
          maintenanceMode: isExplicitMaintenance,
          maintenanceMessage: typeof data.maintenanceMessage === 'string' ? data.maintenanceMessage : '',
          remainingAttempts: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : null,
          retryAfterSec: Number(data.retryAfterSec) || 0,
        };
      }
      if (data.accessToken) {
        setAccessToken(data.accessToken);
      }
      return {
        handledByBackend: true,
        success: true,
        user: data.user,
        accessToken: data.accessToken,
        concurrentSessions: data.concurrentSessions || null,
      };
    }
    return { handledByBackend: false };
  } catch {
    return { handledByBackend: false };
  }
}

export async function logoutViaBackend(tokenOverride = '') {
  const token = tokenOverride || getAccessToken();
  if (sseSource) {
    try {
      sseSource.close();
    } catch {
      // Abaikan
    }
    sseSource = null;
  }
  setAccessToken('');
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(3000)
      : undefined;
    await fetch(apiUrl('/api/v1/auth/logout'), {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      keepalive: true,
      ...(signal ? { signal } : {}),
    });
  } catch {
    // Abaikan jika sedang offline atau melampaui batas waktu
  }
}

export async function updateOwnProfileViaBackend(changes) {
  const token = getAccessToken();
  if (!token) return { handled: false };
  try {
    const res = await fetch(apiUrl('/api/v1/auth/profile'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(changes || {}),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return { handled: false };
    const data = await res.json();
    if (res.ok && data?.ok && data.accessToken) {
      setAccessToken(data.accessToken);
    }
    return { handled: true, ok: res.ok && data.ok, user: data.user, error: data.error };
  } catch {
    return { handled: false };
  }
}

export async function changeOwnPasswordViaBackend(currentPassword, newPassword) {
  const token = getAccessToken();
  if (!token) return { handled: false };
  try {
    const res = await fetch(apiUrl('/api/v1/auth/password'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return { handled: false };
    const data = await res.json();
    if (res.ok && data?.ok && data.accessToken) {
      setAccessToken(data.accessToken);
    }
    return { handled: true, ok: res.ok && data.ok, user: data.user, error: data.error };
  } catch {
    return { handled: false };
  }
}

export async function saveUserViaBackend(userPayload) {
  const token = getAccessToken();
  if (!token || !userPayload?.email) return { handled: false };
  const attemptSave = async () => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(15000)
      : undefined;
    const res = await fetch(apiUrl('/api/v1/users'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Id': clientId,
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(userPayload),
      ...(signal ? { signal } : {}),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { handled: false, status: res.status, error: `Respons server tidak valid (HTTP ${res.status}).` };
    }
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      return {
        handled: true,
        ok: false,
        status: res.status,
        code: String(data?.code || ''),
        error: data?.error || 'Gagal menyimpan akun pengguna ke server.',
      };
    }
    if (data.meta && typeof data.meta === 'object') {
      lastRemoteMeta = { ...lastRemoteMeta, ...data.meta };
    }
    if (Array.isArray(data.users) && data.users.length > 0) {
      const merged = mergeRemoteUsersPreservingLocalSecrets(data.users);
      const serialized = JSON.stringify(merged);
      lastConfirmedStoreSerialized.set('prp_users', serialized);
      isApplyingRemote = true;
      try {
        writeStoreRaw('prp_users', serialized);
      } finally {
        isApplyingRemote = false;
      }
      broadcastStateUpdatedToTabs({ prp_users: merged });
    }
    return {
      handled: true,
      ok: true,
      created: Boolean(data.created),
      user: data.user || null,
      users: Array.isArray(data.users) ? data.users : null,
    };
  };
  const retryDelays = [450, 950];
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    try {
      const res = await attemptSave();
      const shouldRetryBusy = res.status === 503 && res.code !== 'MAINTENANCE_MODE' && res.code !== 'REMOTE_STORAGE_ERROR';
      if ((!res.handled || shouldRetryBusy) && attempt < retryDelays.length) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        continue;
      }
      return res;
    } catch {
      if (attempt < retryDelays.length) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        continue;
      }
      return { handled: false, error: 'Gagal menghubungi server untuk menyimpan akun pengguna. Silakan coba kembali.' };
    }
  }
  return { handled: false, error: 'Gagal menyimpan akun pengguna ke server.' };
}

export async function deleteUserViaBackend(email) {
  const token = getAccessToken();
  if (!token || !email) return { handled: false };
  const retryDelays = [450, 950];
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15000)
        : undefined;
      const res = await fetch(apiUrl(`/api/v1/users/${encodeURIComponent(String(email).toLowerCase())}`), {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Client-Id': clientId,
          'X-Tab-Isolated': '1',
        },
        ...(signal ? { signal } : {}),
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        if (attempt < retryDelays.length) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          continue;
        }
        return { handled: false };
      }
      const data = await res.json();
      if (res.status === 503 && data?.code !== 'MAINTENANCE_MODE' && attempt < retryDelays.length) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        continue;
      }
      if (res.ok && data?.ok) {
        const deletedLower = String(email || '').trim().toLowerCase();
        if (deletedLower && typeof localStorage !== 'undefined') {
          try {
            const rawLocalUsers = localStorage.getItem('prp_users');
            if (rawLocalUsers) {
              const parsed = JSON.parse(rawLocalUsers);
              if (Array.isArray(parsed)) {
                const pruned = parsed.filter((u) => String(u?.email || '').trim().toLowerCase() !== deletedLower);
                localStorage.setItem('prp_users', JSON.stringify(pruned));
              }
            }
          } catch {
            // Abaikan kegagalan akses localStorage
          }
        }
        await bootstrapFromBackend({ force: true }).catch(() => undefined);
      }
      return { handled: true, ok: res.ok && data.ok, error: data.error };
    } catch {
      if (attempt < retryDelays.length) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
        continue;
      }
      return { handled: false };
    }
  }
  return { handled: false };
}

function handleMaintenanceEviction(maintenanceMessage = '', fallbackError = '') {
  const user = getCurrentUserFromStorage();
  if (!user || user.role === 'superadmin_prp') return;
  const msg = String(
    maintenanceMessage
    || 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.',
  );
  try {
    if (typeof localStorage !== 'undefined') {
      const rawCfg = localStorage.getItem('prp_system_config');
      const prevCfg = rawCfg ? JSON.parse(rawCfg) : {};
      localStorage.setItem(
        'prp_system_config',
        JSON.stringify({
          ...(prevCfg && typeof prevCfg === 'object' ? prevCfg : {}),
          maintenanceMode: true,
          maintenanceMessage: msg,
        }),
      );
    }
  } catch {
    // Abaikan kuota penyimpanan
  }
  emitSessionRevoked(
    fallbackError || `Mode Pemeliharaan sedang aktif. Sesi Anda diakhiri sementara: ${msg}`,
  );
}

export async function bootstrapFromBackend({ force = false, timeoutMs = 10000 } = {}) {
  const token = getAccessToken();
  if (!force && bootstrapInFlightPromise && bootstrapInFlightToken === token) {
    bootstrapDirty = true;
    return bootstrapInFlightPromise;
  }
  bootstrapDirty = false;
  const run = async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
      const res = await fetch(apiUrl('/api/v1/bootstrap'), {
        headers: token ? { Authorization: `Bearer ${token}`, 'X-Tab-Isolated': '1' } : {},
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      if (res.status === 503) {
        const ct503 = res.headers.get('content-type') || '';
        if (ct503.includes('application/json')) {
          const data503 = await res.json().catch(() => null);
          if (data503?.code === 'MAINTENANCE_MODE' || data503?.maintenanceMode) {
            handleMaintenanceEviction(data503.maintenanceMessage, data503.error);
            return false;
          }
        }
        return false;
      }
      if (res.status === 401) {
        setAccessToken('');
        notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
        return false;
      }
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) return false;
      const data = await res.json();
      if (!data.ok) return false;
      updateServerClockOffset(data.serverTime);
      const incomingMeta = data.meta && typeof data.meta === 'object' ? data.meta : null;
      if (incomingMeta) {
        const mergedMeta = { ...lastRemoteMeta };
        const adminDeferringKpi = Boolean(
          getCurrentUserFromStorage()?.role === 'superadmin_prp'
          && (pendingStoreKeys.has('prp_kpi_distribution_v1') || inFlightPushKeys.has('prp_kpi_distribution_v1'))
          && pushRetryAttempts === 0,
        );
        for (const [mk, mv] of Object.entries(incomingMeta)) {
          if (mk === 'prp_kpi_distribution_v1' && adminDeferringKpi) continue;
          if (pendingStoreKeys.has(mk) || inFlightPushKeys.has(mk)) continue;
          const prevV = Number(mergedMeta[mk]?.version) || 0;
          const nextV = Number(mv?.version) || 0;
          if (nextV >= prevV) {
            mergedMeta[mk] = mv;
          }
        }
        lastRemoteMeta = mergedMeta;
      }
      if (token) {
        bootstrappedToken = token;
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(BOOTSTRAP_DONE_KEY, token);
          }
        } catch {
          // Abaikan kegagalan sessionStorage
        }
      }

      const serverHasWorkflow = Boolean(data.stores?.prp_kpi_distribution_v1?.forms?.length);
      const currentUser = getCurrentUserFromStorage();
      const rawLocalWorkflow = readStoreRaw('prp_kpi_distribution_v1');
      let localHasSubstantiveWorkflow = false;
      if (rawLocalWorkflow) {
        try {
          const parsedLocal = JSON.parse(rawLocalWorkflow);
          localHasSubstantiveWorkflow = Boolean(
            parsedLocal?.forms?.length
            && (
              Object.keys(parsedLocal.submissions || {}).length > 0
              || Object.keys(parsedLocal.drafts || {}).length > 0
              || Object.keys(parsedLocal.evidence || {}).length > 0
            ),
          );
        } catch {
          localHasSubstantiveWorkflow = false;
        }
      }
      const authRole = data.authenticatedAs?.role || currentUser?.role || '';
      if (!serverHasWorkflow && localHasSubstantiveWorkflow && token && currentUser?.role === 'superadmin_prp') {
        queueStorePush(['prp_kpi_distribution_v1']);
        applyRemoteStoresToLocal(data.stores || {}, data.users, data.audit, { isFullBootstrap: true, sourceRole: authRole, remoteMeta: incomingMeta });
      } else if (data.stores && Object.keys(data.stores).length > 0) {
        applyRemoteStoresToLocal(data.stores, data.users, data.audit, { isFullBootstrap: true, sourceRole: authRole, remoteMeta: incomingMeta });
      } else {
        applyRemoteStoresToLocal({}, data.users, data.audit, { isFullBootstrap: true, sourceRole: authRole, remoteMeta: incomingMeta });
      }

      if (Array.isArray(data.broadcasts)) {
        const prevIds = new Set(readLocalBroadcastsCache().map((b) => b?.id).filter(Boolean));
        saveLocalBroadcastsCache(data.broadcasts, false);
        const user = getCurrentUserFromStorage();
        const userEmailLower = String(user?.email || '').trim().toLowerCase();
        const estNowMs = getEstimatedServerNowMs();
        const freshUnseenList = data.broadcasts.filter((b) => {
          if (!b?.id || prevIds.has(b.id) || !user) return false;
          if (!doesBroadcastTargetUserClient(b, user)) return false;
          if (String(b.senderEmail || '').trim().toLowerCase() === userEmailLower) return false;
          const acks = Array.isArray(b.acknowledgements) ? b.acknowledgements : [];
          if (acks.some((a) => String(a?.email || '').trim().toLowerCase() === userEmailLower)) return false;
          const createdMs = Date.parse(b.createdAt || '');
          if (Number.isFinite(createdMs) && estNowMs - createdMs > 180000) return false;
          return true;
        });
        freshUnseenList.slice(0, 3).forEach((newestUnseen) => {
          window.dispatchEvent(new CustomEvent('prp-broadcast-incoming-toast', { detail: newestUnseen }));
          dispatchOsNotification({
            id: newestUnseen.id,
            title: `Siaran Admin: ${newestUnseen.title}`,
            body: newestUnseen.message,
            priority: newestUnseen.priority || 'IMPORTANT',
            url: newestUnseen.actionUrl || '/internal',
            actionLabel: newestUnseen.actionLabel || 'Buka Lembar Kerja',
          });
        });
      }
      notifyRealtimeStatus({
        connected: true,
        mode: realtimeStatus.mode === 'server-sse' ? 'server-sse' : 'server-digest',
        lastSyncAt: data.serverTime || new Date().toISOString(),
      });
      return true;
    } catch {
      return false;
    } finally {
      if (bootstrapInFlightPromise === promise) {
        bootstrapInFlightPromise = null;
        bootstrapInFlightToken = '';
      }
      if (bootstrapDirty && getAccessToken() === token) {
        bootstrapDirty = false;
        setTimeout(() => {
          bootstrapFromBackend().catch(() => undefined);
        }, 60);
      }
    }
  };
  const promise = run();
  bootstrapInFlightPromise = promise;
  bootstrapInFlightToken = token;
  return promise;
}

export function queueStorePush(keys = []) {
  if (isApplyingRemote || typeof window === 'undefined') return;
  const activeToken = getAccessToken();
  // Jangan kirim push apa pun sebelum bootstrap awal token sesi selesai agar state pusat tidak tertimpa cache kosong
  if (activeToken && !isBootstrapHydratedForCurrentTab()) {
    return;
  }
  keys.forEach((k) => pendingStoreKeys.add(k));
  pushGeneration += 1;

  // Mode offline tanpa server: siarkan langsung via BroadcastChannel agar tab akun sama tetap sinkron
  if (!activeToken && broadcastChannel && keys.length > 0) {
    const payload = {};
    keys.forEach((k) => {
      try {
        const raw = readStoreRaw(k);
        if (raw) payload[k] = JSON.parse(raw);
      } catch {
        // Abaikan
      }
    });
    broadcastStateUpdatedToTabs(payload);
  }

  notifyRealtimeStatus({ syncPending: true });
  clearTimeout(pushDebounceTimer);
  clearTimeout(pushRetryTimer);
  pushRetryTimer = null;
  pushDebounceTimer = setTimeout(() => {
    flushPendingStorePush();
  }, 140);
}

export function flushPendingStorePushNow({ keepalive = false } = {}) {
  clearTimeout(pushDebounceTimer);
  clearTimeout(pushRetryTimer);
  pushRetryTimer = null;
  return flushPendingStorePush({ keepalive });
}

export function cancelPendingStorePush(keys = []) {
  clearTimeout(pushDebounceTimer);
  pushDebounceTimer = null;
  clearTimeout(pushRetryTimer);
  pushRetryTimer = null;
  pushRetryAttempts = 0;
  if (Array.isArray(keys) && keys.length > 0) {
    keys.forEach((k) => {
      pendingStoreKeys.delete(k);
      inFlightPushKeys.delete(k);
    });
  } else {
    pendingStoreKeys.clear();
    inFlightPushKeys.clear();
  }
  if (activePushAbortController && (!Array.isArray(keys) || keys.length === 0 || keys.includes('prp_kpi_distribution_v1'))) {
    activePushWasCancelled = true;
    try {
      activePushAbortController.abort();
    } catch {
      // Abaikan
    }
    activePushAbortController = null;
  }
  notifyRealtimeStatus({ syncPending: pendingStoreKeys.size > 0 });
}

export async function dispatchEmailAuditViaBackend(emailRecord) {
  const token = getAccessToken();
  if (!token || !emailRecord || typeof fetch !== 'function') {
    return { ok: true, skipped: true };
  }
  try {
    const res = await fetch(apiUrl('/api/v1/notifications/email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Id': clientId,
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(emailRecord),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, status: res.status, error: `Respons audit email tidak valid (HTTP ${res.status}).` };
    }
    const data = await res.json();
    return { ok: Boolean(res.ok && data?.ok), status: res.status, ...data };
  } catch (err) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server untuk log email.' };
  }
}

export async function saveSpiInspectionViaBackend({
  formId,
  period = '2026',
  indicatorId,
  verificationStatus,
  auditNote = '',
} = {}) {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') {
    return { handled: false, ok: false, error: 'Sesi backend tidak aktif.' };
  }
  try {
    const res = await fetch(apiUrl('/api/v1/spi/inspection'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Id': clientId,
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify({
        formId,
        period,
        indicatorId,
        verificationStatus,
        auditNote,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { handled: true, ok: false, status: res.status, error: `Respons server tidak valid (HTTP ${res.status}).` };
    }
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      return { handled: true, ok: false, status: res.status, error: data?.error || 'Gagal menyimpan status pemeriksaan SPI.' };
    }
    if (data.spiAudit && typeof data.spiAudit === 'object') {
      applyRemoteStoresToLocal({ prp_spi_audit_v1: data.spiAudit }, null, data.audit || null, { sourceRole: 'spi' });
      broadcastStateUpdatedToTabs({ prp_spi_audit_v1: data.spiAudit });
    }
    return { handled: true, ok: true, spiAudit: data.spiAudit, record: data.record };
  } catch (err) {
    return { handled: true, ok: false, error: err?.message || 'Gagal menghubungi server untuk menyimpan status pemeriksaan SPI.' };
  }
}

export async function resetPeriodDataViaBackend({
  formId = '',
  period = '',
  confirmText = 'RESET',
} = {}) {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') {
    return { handled: false, ok: false, error: 'Sesi backend tidak aktif.' };
  }
  try {
    cancelPendingStorePush();
    const res = await fetch(apiUrl('/api/v1/kpi/periods/reset'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Id': clientId,
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify({
        formId: String(formId || '').trim(),
        period: String(period || '').trim(),
        confirmText: String(confirmText || '').trim(),
        clientId,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { handled: true, ok: false, status: res.status, error: `Respons server tidak valid (HTTP ${res.status}).` };
    }
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      return { handled: true, ok: false, status: res.status, error: data?.error || 'Gagal mereset data periode di server.' };
    }
    // Bersihkan seluruh cache isian lokal browser untuk formulir target agar tidak tersisa nilai lama
    const resetTargetFormId = String(data.formId || formId || '').trim();
    if (resetTargetFormId) {
      clearLocalKpiEntryCachesForForm(resetTargetFormId);
    }
    recentPushedUnitEvidence.clear();
    if (data.stores && typeof data.stores === 'object') {
      applyRemoteStoresToLocal(data.stores, null, data.audit || null, { sourceRole: 'superadmin_prp' });
      broadcastStateUpdatedToTabs(data.stores);
    }
    lastDigestHash = '';
    return {
      handled: true,
      ok: true,
      formId: data.formId || formId,
      period: data.period || period,
      periodLabel: data.periodLabel || period,
      summary: data.summary || null,
    };
  } catch (err) {
    return { handled: true, ok: false, error: err?.message || 'Gagal menghubungi server untuk mereset data periode.' };
  }
}

export async function pingSessionHeartbeatViaBackend() {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') return false;
  try {
    const res = await fetch(apiUrl('/api/v1/auth/sessions/heartbeat'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
    });
    if (res.status === 503) {
      const ct503 = res.headers.get('content-type') || '';
      if (ct503.includes('application/json')) {
        const data503 = await res.json().catch(() => null);
        if (data503?.code === 'MAINTENANCE_MODE' || data503?.maintenanceMode) {
          handleMaintenanceEviction(data503.maintenanceMessage, data503.error);
          return false;
        }
      }
    }
    return res.ok;
  } catch {
    return false;
  }
}

function sanitizeUnitNotificationsForPush(list, user) {
  if (!Array.isArray(list) || !user || user.role === 'superadmin_prp') return list;
  const emailLower = String(user.email || '').trim().toLowerCase();
  return list.filter((n) => {
    if (!n?.id) return false;
    if (knownRemoteNotifIds.has(n.id)) {
      const readBy = Array.isArray(n.readBy) ? n.readBy : [];
      return readBy.some((r) => String(r || '').trim().toLowerCase() === emailLower);
    }
    const rawActor = String(n.actorEmail || '').trim().toLowerCase();
    const actorOk = !rawActor || rawActor === emailLower;
    const tType = String(n.targetType || '').toUpperCase();
    const tVal = String(n.targetValue || '').trim().toLowerCase();
    const targetOk =
      (tType === 'ROLE' && tVal === 'superadmin_prp')
      || (tType === 'USER' && tVal === 'admin@itpln.ac.id')
      || (Boolean(n.includeSuperadmin) && tType !== 'ALL' && tType !== 'PIC');
    const kindOk = n.kind !== 'BROADCAST' && n.kind !== 'REVISION';
    if (user.role === 'spi') {
      return actorOk && n.kind === 'SUBMISSION_STATUS' && targetOk;
    }
    return actorOk && targetOk && kindOk;
  }).slice(0, 250);
}

function sanitizeUnitOutboxForPush(list, user) {
  if (!Array.isArray(list) || !user || user.role === 'superadmin_prp') return list;
  const emailLower = String(user.email || '').trim().toLowerCase();
  return list.filter((m) => {
    if (!m?.id || knownRemoteOutboxIds.has(m.id)) return false;
    return !m.actorEmail || String(m.actorEmail).trim().toLowerCase() === emailLower;
  }).slice(0, 250);
}

async function runSingleFlush({ keepalive = false } = {}) {
  if (pendingStoreKeys.size === 0) {
    notifyRealtimeStatus({ syncPending: false });
    return { outcome: 'noop', ok: true, updatedKeys: [] };
  }
  const user = getCurrentUserFromStorage();
  const token = getAccessToken();
  if (!user || !token) {
    pendingStoreKeys.clear();
    notifyRealtimeStatus({ syncPending: false });
    return { outcome: 'noop', ok: true, offline: true, updatedKeys: [] };
  }

  const startedGen = pushGeneration;
  const keysToPush = [...pendingStoreKeys];
  pendingStoreKeys.clear();
  keysToPush.forEach((k) => inFlightPushKeys.add(k));

  const storesPayload = {};
  const expectedVersions = {};
  for (const key of keysToPush) {
    if (user.role === 'pimpinan') continue;
    if (key === 'prp_spi_audit_v1') continue;
    if (user.role === 'spi' && key !== 'prp_kpi_distribution_v1' && key !== 'prp_notifications_v1') continue;
    if (SUPERADMIN_ONLY_SET.has(key) && user.role !== 'superadmin_prp') continue;
    try {
      const raw = readStoreRaw(key);
      if (raw !== null) {
        // Lewati store yang isinya identik dengan snapshot terakhir yang sudah dikonfirmasi server agar tidak memicu transaksi lock sia-sia
        if (lastConfirmedStoreSerialized.has(key) && lastConfirmedStoreSerialized.get(key) === raw) {
          continue;
        }
        const parsed = JSON.parse(raw);
        if (key === 'prp_kpi_distribution_v1' && user.role !== 'superadmin_prp') {
          storesPayload[key] = scopeKpiDistributionForUser(parsed, user, { forPush: true });
        } else if (key === 'prp_notifications_v1' && user.role !== 'superadmin_prp') {
          storesPayload[key] = sanitizeUnitNotificationsForPush(parsed, user);
        } else if (key === 'prp_email_outbox_v1' && user.role !== 'superadmin_prp') {
          storesPayload[key] = sanitizeUnitOutboxForPush(parsed, user);
        } else {
          storesPayload[key] = parsed;
        }
        if (lastRemoteMeta[key]?.version) {
          expectedVersions[key] = lastRemoteMeta[key].version;
        }
      }
    } catch {
      // Abaikan JSON tidak valid
    }
  }

  if (Object.keys(storesPayload).length === 0) {
    keysToPush.forEach((k) => inFlightPushKeys.delete(k));
    notifyRealtimeStatus({ syncPending: false });
    return { outcome: 'noop', ok: true, updatedKeys: [] };
  }

  let localAbortController = null;
  let localTimeoutId = null;
  let timedOut = false;
  try {
    const serializedBody = JSON.stringify({ clientId, stores: storesPayload, expectedVersions });
    const allowKeepalive = Boolean(keepalive && serializedBody.length < 58000);
    if (!allowKeepalive && typeof AbortController !== 'undefined') {
      localAbortController = new AbortController();
      activePushAbortController = localAbortController;
      activePushWasCancelled = false;
        localTimeoutId = setTimeout(() => {
          timedOut = true;
          try {
            localAbortController.abort();
          } catch {
            // Abaikan
          }
        }, 14000);
    }
    const res = await fetch(apiUrl('/api/v1/sync/push'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Id': clientId,
      },
      body: serializedBody,
      ...(allowKeepalive ? { keepalive: true } : {}),
      ...(localAbortController ? { signal: localAbortController.signal } : {}),
    });
    if (res.status === 401) {
      setAccessToken('');
      notifyRealtimeStatus({ connected: false, mode: 'local-bus', syncPending: false });
      return { outcome: 'unauthorized', ok: false, status: 401, error: 'Sesi login telah berakhir. Silakan masuk kembali.' };
    }
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json();
      if (!data?.ok) {
        const errMsg = data?.error || 'Server gagal mengonfirmasi penyimpanan data.';
        notifyRealtimeStatus({ syncPending: true, lastSyncError: errMsg });
        return { outcome: 'rejected', ok: false, status: res.status, error: errMsg };
      }
      pushRetryAttempts = 0;
      clearTimeout(pushRetryTimer);
      pushRetryTimer = null;
      if (startedGen > lastFlushedGeneration) {
        lastFlushedGeneration = startedGen;
      }
      if (storesPayload.prp_kpi_distribution_v1 && user.role !== 'superadmin_prp') {
        recordPushedUnitEvidenceSnapshot(storesPayload.prp_kpi_distribution_v1, user);
        recordClearedUnitDraftSnapshot(storesPayload.prp_kpi_distribution_v1, user);
        recordClearedUnitEvidenceSnapshot(storesPayload.prp_kpi_distribution_v1, user);
      }
      if (typeof data.digestHash === 'string' && data.digestHash.trim()) {
        lastDigestHash = data.digestHash.trim();
      }
      if (data.meta && typeof data.meta === 'object') {
        const mergedAfterPush = { ...lastRemoteMeta };
        for (const [mk, mv] of Object.entries(data.meta)) {
          const prevV = Number(mergedAfterPush[mk]?.version) || 0;
          const nextV = Number(mv?.version) || 0;
          if (nextV >= prevV) mergedAfterPush[mk] = mv;
        }
        lastRemoteMeta = mergedAfterPush;
      }
      for (const pushedKey of Object.keys(storesPayload)) {
        const curRaw = readStoreRaw(pushedKey);
        if (curRaw !== null && !pendingStoreKeys.has(pushedKey)) {
          lastConfirmedStoreSerialized.set(pushedKey, curRaw);
        }
      }
      // Hanya timpa cache lokal apabila tidak ada mutasi lokal yang lebih baru saat request berjalan
      if (data.ok && data.stores && pushGeneration === startedGen && pendingStoreKeys.size === 0) {
        applyRemoteStoresToLocal(data.stores, null, data.audit, {
          sourceRole: user.role,
          remoteMeta: data.meta || null,
        });
      }
      // Siarkan ke tab lain hanya SETELAH server mengonfirmasi simpan (200 OK) agar tidak terjadi race overwrite
      broadcastStateUpdatedToTabs(data.stores || storesPayload, user);
      if (user.role === 'superadmin_prp' && storesPayload.prp_system_config) {
        const committedCfg = data.stores?.prp_system_config || storesPayload.prp_system_config;
        // Cerminkan status pemeliharaan terbaru ke localStorage agar tab /login langsung membersihkan banner maintenance basi
        if (typeof localStorage !== 'undefined') {
          try {
            const prevLocalCfgRaw = localStorage.getItem('prp_system_config');
            const prevLocalCfg = prevLocalCfgRaw ? JSON.parse(prevLocalCfgRaw) : {};
            localStorage.setItem(
              'prp_system_config',
              JSON.stringify({
                ...(prevLocalCfg && typeof prevLocalCfg === 'object' ? prevLocalCfg : {}),
                institutionName: committedCfg.institutionName || prevLocalCfg?.institutionName || 'Institut Teknologi PLN',
                maintenanceMode: Boolean(committedCfg.maintenanceMode),
                maintenanceMessage: String(committedCfg.maintenanceMessage || ''),
              }),
            );
          } catch {
            // Abaikan batas storage
          }
        }
        if (broadcastChannel && committedCfg.maintenanceMode === true) {
          try {
            broadcastChannel.postMessage({
              type: 'maintenance:enabled',
              originClientId: clientId,
              maintenanceMessage: String(committedCfg.maintenanceMessage || ''),
              at: new Date().toISOString(),
            });
          } catch {
            // Abaikan kegagalan BroadcastChannel
          }
        }
      }
      notifyRealtimeStatus({
        connected: true,
        mode: sseSource && sseSource.readyState === 1 ? 'server-sse' : 'server-digest',
        syncPending: pendingStoreKeys.size > 0,
        lastSyncError: '',
        lastSyncAt: data.at || data.serverTime || new Date().toISOString(),
      });
      return {
        outcome: 'ok',
        ok: true,
        status: res.status,
        updatedKeys: Array.isArray(data.updatedKeys) ? data.updatedKeys : Object.keys(storesPayload),
      };
    }
    let errMsg = `Server merespons HTTP ${res.status}.`;
    let errJson = null;
    if (contentType.includes('application/json')) {
      try {
        errJson = await res.json();
        if (errJson?.error) errMsg = errJson.error;
      } catch {
        // Abaikan
      }
    }
    if (res.status === 503 && (errJson?.code === 'MAINTENANCE_MODE' || errJson?.maintenanceMode)) {
      Object.keys(storesPayload).forEach((k) => {
        pendingStoreKeys.delete(k);
        inFlightPushKeys.delete(k);
      });
      handleMaintenanceEviction(errJson.maintenanceMessage, errJson.error);
      return { outcome: 'rejected', ok: false, status: 503, code: 'MAINTENANCE_MODE', error: errMsg };
    }
    if (res.status === 409 && errJson?.code === 'VERSION_CONFLICT') {
      // Penulisan basi ditolak server (optimistic locking): segera serap state terbaru dari server agar tidak terjadi rollback
      Object.keys(storesPayload).forEach((k) => {
        pendingStoreKeys.delete(k);
        inFlightPushKeys.delete(k);
      });
      if (errJson.meta && typeof errJson.meta === 'object') {
        lastRemoteMeta = { ...lastRemoteMeta, ...errJson.meta };
      }
      if (errJson.stores && typeof errJson.stores === 'object') {
        applyRemoteStoresToLocal(errJson.stores, null, errJson.audit || null, {
          sourceRole: user.role,
          remoteMeta: errJson.meta || null,
        });
      }
      notifyRealtimeStatus({ syncPending: pendingStoreKeys.size > 0, lastSyncError: errMsg });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('prp-sync-error', { detail: { status: 409, code: 'VERSION_CONFLICT', message: errMsg, keys: Object.keys(storesPayload) } }));
      }
      return { outcome: 'conflict', ok: false, status: 409, code: 'VERSION_CONFLICT', error: errMsg };
    }
    if (res.status >= 500 || res.status === 429) {
      if (!activePushWasCancelled) {
        Object.keys(storesPayload).forEach((k) => pendingStoreKeys.add(k));
      }
      notifyRealtimeStatus({ syncPending: pendingStoreKeys.size > 0, lastSyncError: errMsg });
      return { outcome: 'retry', ok: false, status: res.status, code: String(errJson?.code || ''), error: errMsg };
    }
    notifyRealtimeStatus({ syncPending: pendingStoreKeys.size > 0, lastSyncError: errMsg });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('prp-sync-error', { detail: { status: res.status, message: errMsg, keys: Object.keys(storesPayload) } }));
    }
    return { outcome: 'rejected', ok: false, status: res.status, error: errMsg };
  } catch (err) {
    if (activePushWasCancelled) {
      notifyRealtimeStatus({ syncPending: pendingStoreKeys.size > 0 });
      return { outcome: 'cancelled', ok: false, status: 0, error: 'Permintaan sinkronisasi dibatalkan.' };
    }
    const isTimeoutErr = timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError';
    Object.keys(storesPayload).forEach((k) => pendingStoreKeys.add(k));
    const netErr = isTimeoutErr
      ? 'Waktu tunggu respons server pusat habis saat menyimpan perubahan.'
      : 'Koneksi ke server pusat terputus saat menyimpan perubahan.';
    notifyRealtimeStatus({ syncPending: true, lastSyncError: netErr });
    return { outcome: isTimeoutErr ? 'timeout' : 'retry', ok: false, status: 0, error: netErr };
  } finally {
    if (localTimeoutId) clearTimeout(localTimeoutId);
    if (activePushAbortController === localAbortController) {
      activePushAbortController = null;
      activePushWasCancelled = false;
    }
    keysToPush.forEach((k) => inFlightPushKeys.delete(k));
  }
}

function scheduleBackedOffPushRetry() {
  if (pushRetryTimer || pendingStoreKeys.size === 0 || !getAccessToken()) return;
  if (pushRetryAttempts >= MAX_PUSH_RETRIES) return;
  const delayMs = Math.min(30000, 2000 * (2 ** pushRetryAttempts));
  pushRetryAttempts += 1;
  pushRetryTimer = setTimeout(() => {
    pushRetryTimer = null;
    if (pendingStoreKeys.size > 0 && getAccessToken()) {
      flushPendingStorePush().catch(() => undefined);
    }
  }, delayMs);
}

async function flushPendingStorePush({ keepalive = false, targetGen = pushGeneration, depth = 0 } = {}) {
  const MAX_CHAIN_PASSES = 3;
  if (pushInFlightPromise) {
    let prevResult = { outcome: 'noop', ok: true };
    try {
      prevResult = await pushInFlightPromise;
    } catch {
      prevResult = { outcome: 'retry', ok: false, error: 'Gagal menyelesaikan sinkronisasi sebelumnya.' };
    }
    if (prevResult?.outcome === 'retry' || prevResult?.outcome === 'timeout') {
      // Jika pemanggil saat ini punya mutasi baru yang belum terkirim, tetap lanjutkan mengirim generasi target
      if (pendingStoreKeys.size > 0 && depth < MAX_CHAIN_PASSES && lastFlushedGeneration < targetGen) {
        return flushPendingStorePush({ keepalive, targetGen, depth: depth + 1 });
      }
      if (prevResult.outcome === 'retry') scheduleBackedOffPushRetry();
      return prevResult;
    }
    // Selesaikan pemanggil segera bila generasi mutasi miliknya sudah terkirim, tanpa mengantre mutasi baru baris lain
    if (lastFlushedGeneration >= targetGen && pendingStoreKeys.size === 0) {
      return prevResult || { outcome: 'noop', ok: true };
    }
    if (pendingStoreKeys.size > 0 && depth < MAX_CHAIN_PASSES && lastFlushedGeneration < targetGen) {
      return flushPendingStorePush({ keepalive, targetGen, depth: depth + 1 });
    }
    return prevResult || { outcome: 'noop', ok: true };
  }
  pushInFlightPromise = runSingleFlush({ keepalive });
  let result = { outcome: 'noop', ok: true };
  try {
    result = await pushInFlightPromise;
  } finally {
    pushInFlightPromise = null;
  }
  if (result?.outcome === 'retry' || result?.outcome === 'timeout') {
    // Jika terjadi antrean lock sesaat (503 STORAGE_LOCK_BUSY), coba ulang otomatis 1x cepat agar aksi pengguna langsung tersimpan
    if (
      result.outcome === 'retry'
      && result.status === 503
      && result.code !== 'MAINTENANCE_MODE'
      && result.code !== 'REMOTE_STORAGE_ERROR'
      && depth === 0
      && pendingStoreKeys.size > 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 450));
      return flushPendingStorePush({ keepalive, targetGen, depth: depth + 1 });
    }
    if (result.outcome === 'retry' && result.code !== 'REMOTE_STORAGE_ERROR') scheduleBackedOffPushRetry();
    return result;
  }
  if (pendingStoreKeys.size > 0 && depth < MAX_CHAIN_PASSES) {
    if (lastFlushedGeneration >= targetGen) {
      // Mutasi milik pemanggil sudah tersimpan; biarkan antrean mutasi baru berjalan di latar belakang
      setTimeout(() => {
        if (pendingStoreKeys.size > 0 && !pushInFlightPromise && getAccessToken()) {
          flushPendingStorePush().catch(() => undefined);
        }
      }, 40);
      return result;
    }
    return flushPendingStorePush({ keepalive, targetGen, depth: depth + 1 });
  }
  return result;
}

const SUPERADMIN_ONLY_SET = new Set([
  'prp_kpi_config',
  'prp_kpi_validation_rules',
  'prp_periods',
  'prp_system_config',
  'prp_organization',
  'prp_users',
]);

// API siaran instruksi pusat (Broadcast) dan cadangan penyimpanan lokal.

export const STOPPED_BROADCAST_STORAGE_KEY = 'prp_stopped_broadcast_ids_v1';
const STOPPED_BROADCAST_TTL_MS = 15 * 60 * 1000;
const stoppedBroadcastMap = new Map();

let broadcastFetchSeq = 0;

function loadStoppedBroadcastMap() {
  const now = Date.now();
  const sources = [];
  try {
    if (typeof sessionStorage !== 'undefined') {
      const sRaw = sessionStorage.getItem(STOPPED_BROADCAST_STORAGE_KEY);
      if (sRaw) sources.push(sRaw);
    }
  } catch {
    // Abaikan sessionStorage tidak tersedia
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const lRaw = localStorage.getItem(STOPPED_BROADCAST_STORAGE_KEY);
      if (lRaw) sources.push(lRaw);
    }
  } catch {
    // Abaikan localStorage tidak tersedia
  }
  for (const raw of sources) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [id, expAt] of Object.entries(parsed)) {
          if (Number(expAt) > now) {
            stoppedBroadcastMap.set(id, Math.max(Number(stoppedBroadcastMap.get(id) || 0), Number(expAt)));
          }
        }
      }
    } catch {
      // Abaikan JSON tidak valid
    }
  }
  for (const [id, expAt] of stoppedBroadcastMap.entries()) {
    if (expAt <= now) stoppedBroadcastMap.delete(id);
  }
  return stoppedBroadcastMap;
}

function recordStoppedBroadcastId(broadcastId) {
  if (!broadcastId) return;
  const map = loadStoppedBroadcastMap();
  map.set(String(broadcastId), Date.now() + STOPPED_BROADCAST_TTL_MS);
  const serialized = JSON.stringify(Object.fromEntries(map.entries()));
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STOPPED_BROADCAST_STORAGE_KEY, serialized);
  } catch {
    // Abaikan kuota
  }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STOPPED_BROADCAST_STORAGE_KEY, serialized);
  } catch {
    // Abaikan kuota
  }
}

function filterOutStoppedBroadcasts(list) {
  if (!Array.isArray(list)) return [];
  const stopped = loadStoppedBroadcastMap();
  return list.filter((b) => b && b.id && b.active !== false && !stopped.has(String(b.id)));
}

function readLocalBroadcastsCache() {
  try {
    const raw = readStoreRaw(BROADCAST_STORAGE_KEY);
    const parsed = JSON.parse(raw || '[]');
    return filterOutStoppedBroadcasts(Array.isArray(parsed) ? parsed : []);
  } catch {
    return [];
  }
}

function saveLocalBroadcastsCache(list, broadcastOverChannel = true, { channelType = 'broadcast:sync', stoppedBroadcastId = '' } = {}) {
  const cleanList = filterOutStoppedBroadcasts(Array.isArray(list) ? list : []);
  writeStoreRaw(BROADCAST_STORAGE_KEY, JSON.stringify(cleanList));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BROADCAST_EVENT, { detail: cleanList }));
  }
  if (broadcastOverChannel && broadcastChannel) {
    const sender = getCurrentUserFromStorage();
    try {
      if (channelType === 'broadcast:deleted' && stoppedBroadcastId) {
        broadcastChannel.postMessage({
          type: 'broadcast:deleted',
          originClientId: clientId,
          broadcastId: stoppedBroadcastId,
          stoppedIds: [...loadStoppedBroadcastMap().keys()],
          at: new Date().toISOString(),
        });
      } else {
        broadcastChannel.postMessage({
          type: 'broadcast:sync',
          originClientId: clientId,
          senderEmail: String(sender?.email || '').toLowerCase(),
          senderRole: String(sender?.role || ''),
          broadcasts: cleanList,
          stoppedIds: [...loadStoppedBroadcastMap().keys()],
          at: new Date().toISOString(),
        });
      }
    } catch {
      // Abaikan
    }
  }
}

const DEFAULT_BROADCAST_TTL_MS = 72 * 60 * 60 * 1000;

function isClientBroadcastExpired(broadcast) {
  if (!broadcast) return true;
  if (broadcast.expiresAt) {
    const expMs = Date.parse(broadcast.expiresAt);
    if (Number.isFinite(expMs) && expMs < getEstimatedServerNowMs()) return true;
    return false;
  }
  if (broadcast.createdAt) {
    const createdMs = Date.parse(broadcast.createdAt);
    if (Number.isFinite(createdMs) && getEstimatedServerNowMs() - createdMs > DEFAULT_BROADCAST_TTL_MS) return true;
  }
  return false;
}

export function doesBroadcastTargetUserClient(broadcast, user) {
  if (!broadcast || broadcast.active === false) return false;
  if (isClientBroadcastExpired(broadcast)) return false;
  if (!user) return false;
  const userEmail = String(user.email || '').trim().toLowerCase();
  const senderEmail = String(broadcast.senderEmail || '').trim().toLowerCase();
  if (broadcast.targetType === 'ALL') {
    // Banner siaran "Semua Akun" ditujukan untuk penerima (Unit Kerja & SPI),
    // bukan menampilkan banner peringatan kepada Admin pengirim atau Pimpinan view-only.
    return user.role !== 'superadmin_prp' && user.role !== 'pimpinan' && (!senderEmail || userEmail !== senderEmail);
  }
  if (broadcast.targetType === 'ROLE') {
    const tRole = String(broadcast.targetValue || '').trim().toLowerCase();
    const uRole = String(user.role || '').trim().toLowerCase();
    if (uRole === tRole) {
      return !senderEmail || userEmail !== senderEmail || tRole === 'superadmin_prp';
    }
    if (uRole === 'dual' && (tRole === 'kpi_only' || tRole === 'iku_only')) return true;
    return false;
  }
  if (broadcast.targetType === 'USER') {
    const targets = String(broadcast.targetValue || '')
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return Boolean(userEmail && targets.includes(userEmail));
  }
  if (broadcast.targetType === 'PIC') {
    const targetPics = String(broadcast.targetValue || '')
      .split(/[,;/+&]|\bdan\b/i)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const userPics = (user.picCodes || []).map((c) => String(c).trim().toUpperCase());
    return targetPics.some((code) => userPics.includes(code));
  }
  return false;
}

export function getActiveBroadcastsForUser(user) {
  const all = readLocalBroadcastsCache();
  return all.filter((b) => doesBroadcastTargetUserClient(b, user));
}

export function getManageableBroadcasts(user) {
  const all = readLocalBroadcastsCache();
  if (!user) return [];
  if (user.role === 'superadmin_prp') {
    return all.filter((b) => {
      if (!b || b.active === false) return false;
      if (isClientBroadcastExpired(b)) return false;
      return true;
    });
  }
  return all.filter((b) => doesBroadcastTargetUserClient(b, user));
}

export async function sendRealtimeBroadcast(payload, senderUser) {
  if (!senderUser || senderUser.role !== 'superadmin_prp') {
    throw new Error('Hanya Admin yang berwenang mengirim siaran instruksi.');
  }
  const token = getAccessToken();
  const cleanPayload = {
    title: String(payload.title || '').trim(),
    message: String(payload.message || '').trim(),
    priority: ['INFO', 'IMPORTANT', 'URGENT'].includes(payload.priority) ? payload.priority : 'IMPORTANT',
    targetType: ['ALL', 'ROLE', 'PIC', 'USER'].includes(payload.targetType) ? payload.targetType : 'ALL',
    targetValue: payload.targetType === 'ALL' ? '' : String(payload.targetValue || '').trim(),
    actionUrl: String(payload.actionUrl || '/internal').trim(),
    actionLabel: String(payload.actionLabel || 'Buka Lembar Kerja').trim(),
  };

  if (!cleanPayload.title || !cleanPayload.message) {
    throw new Error('Judul dan isi pesan instruksi wajib diisi.');
  }

  if (token && typeof fetch === 'function') {
    broadcastFetchSeq += 1;
    const retryDelays = [450, 950];
    let lastError = 'Gagal mengirim siaran ke server pusat.';
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(15000)
          : undefined;
        const res = await fetch(apiUrl('/api/v1/broadcasts'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Client-Id': clientId,
            'X-Tab-Isolated': '1',
          },
          body: JSON.stringify({ ...cleanPayload, recordNotification: true }),
          ...(signal ? { signal } : {}),
        });
        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
        if (!res.ok || !data?.ok || !data?.broadcast) {
          lastError = data?.error || `Gagal mengirim siaran ke server pusat (HTTP ${res.status}).`;
          const isTransientBusy = res.status === 503 && data?.code !== 'MAINTENANCE_MODE' && data?.code !== 'REMOTE_STORAGE_ERROR';
          if (isTransientBusy && attempt < retryDelays.length) {
            await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            continue;
          }
          throw new Error(lastError);
        }
        if (data.stores && typeof data.stores === 'object') {
          applyRemoteStoresToLocal(data.stores, null, data.audit || null, {
            sourceRole: senderUser.role,
            remoteMeta: data.meta || null,
          });
          broadcastStateUpdatedToTabs(data.stores, senderUser);
        } else if (Array.isArray(data.audit) && data.audit.length > 0) {
          applyRemoteStoresToLocal({}, null, data.audit);
        }
        const authoritativeList = Array.isArray(data.broadcasts)
          ? data.broadcasts
          : [data.broadcast, ...readLocalBroadcastsCache().filter((b) => b.id !== data.broadcast.id)];
        saveLocalBroadcastsCache(authoritativeList, true);
        if (broadcastChannel) {
          try {
            broadcastChannel.postMessage({
              type: 'broadcast:published',
              originClientId: clientId,
              broadcast: data.broadcast,
              at: new Date().toISOString(),
            });
          } catch {
            // Abaikan
          }
        }
        return data.broadcast;
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        lastError = isTimeout
          ? 'Waktu tunggu pengiriman siaran habis. Silakan coba kembali.'
          : (err?.message || lastError);
        if (isTimeout && attempt < retryDelays.length) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          continue;
        }
        if (attempt >= retryDelays.length || !isTimeout) {
          throw new Error(lastError);
        }
      }
    }
    throw new Error(lastError);
  }

  const fallbackBroadcast = {
    id: `bc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    ...cleanPayload,
    senderEmail: senderUser.email,
    senderName: senderUser.name || 'Admin',
    active: true,
    createdAt: new Date().toISOString(),
    expiresAt: null,
    acknowledgements: [],
  };
  const existing = readLocalBroadcastsCache();
  saveLocalBroadcastsCache([fallbackBroadcast, ...existing], true);
  return fallbackBroadcast;
}

export async function acknowledgeRealtimeBroadcast(broadcastId, user) {
  if (!broadcastId || !user?.email) return null;
  const token = getAccessToken();
  if (token && typeof fetch === 'function') {
    try {
      const res = await fetch(apiUrl(`/api/v1/broadcasts/${encodeURIComponent(broadcastId)}/ack`), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        if (Array.isArray(data?.audit) && data.audit.length > 0) {
          applyRemoteStoresToLocal({}, null, data.audit);
        }
        if (data.ok && data.broadcast) {
          const updatedList = readLocalBroadcastsCache().map((b) => (b.id === broadcastId ? data.broadcast : b));
          saveLocalBroadcastsCache(updatedList, true);
          return data.broadcast;
        }
      }
      if (res.status === 404) {
        // Siaran sudah dihentikan di server: bersihkan dari cache lokal dan jangan bangkitkan ulang
        recordStoppedBroadcastId(broadcastId);
        const remaining = readLocalBroadcastsCache().filter((b) => b.id !== broadcastId);
        saveLocalBroadcastsCache(remaining, true);
        return null;
      }
      if (res.status === 403 || res.status === 401) {
        return null;
      }
    } catch {
      // Fallback lokal hanya ketika jaringan benar-benar terputus
    }
  }

  const list = readLocalBroadcastsCache().map((b) => {
    if (b.id !== broadcastId) return b;
    const acks = Array.isArray(b.acknowledgements) ? [...b.acknowledgements] : [];
    if (!acks.some((a) => a.email?.toLowerCase() === user.email.toLowerCase())) {
      acks.unshift({
        email: user.email.toLowerCase(),
        name: user.name || user.email,
        unit: user.unit || '',
        ackedAt: new Date().toISOString(),
      });
    }
    return { ...b, acknowledgements: acks };
  });
  saveLocalBroadcastsCache(list, true);
  return list.find((b) => b.id === broadcastId) || null;
}

export async function fetchActiveBroadcastsViaBackend() {
  const token = getAccessToken();
  if (!token || typeof fetch !== 'function') return readLocalBroadcastsCache();
  const reqSeq = ++broadcastFetchSeq;
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8000)
      : undefined;
    const res = await fetch(apiUrl('/api/v1/broadcasts'), {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
    if (res.status === 503) {
      const ct503 = res.headers.get('content-type') || '';
      if (ct503.includes('application/json')) {
        const data503 = await res.json().catch(() => null);
        if (data503?.code === 'MAINTENANCE_MODE' || data503?.maintenanceMode) {
          handleMaintenanceEviction(data503.maintenanceMessage, data503.error);
          return [];
        }
      }
    }
    if (!res.ok) return readLocalBroadcastsCache();
    const data = await res.json();
    if (reqSeq !== broadcastFetchSeq) {
      // Permintaan lebih baru (mis. Stop/Send) sudah berjalan; abaikan respons lama
      return readLocalBroadcastsCache();
    }
    if (data?.ok && Array.isArray(data.broadcasts)) {
      if (data.serverTime) updateServerClockOffset(data.serverTime);
      const prevIds = new Set(readLocalBroadcastsCache().map((b) => b?.id).filter(Boolean));
      saveLocalBroadcastsCache(data.broadcasts, false);
      if (isBootstrapHydratedForCurrentTab()) {
        const user = getCurrentUserFromStorage();
        const userEmailLower = String(user?.email || '').trim().toLowerCase();
        const estNowMs = getEstimatedServerNowMs();
        const freshUnseenList = data.broadcasts.filter((b) => {
          if (!b?.id || prevIds.has(b.id) || !user) return false;
          if (!doesBroadcastTargetUserClient(b, user)) return false;
          if (String(b.senderEmail || '').trim().toLowerCase() === userEmailLower) return false;
          const acks = Array.isArray(b.acknowledgements) ? b.acknowledgements : [];
          if (acks.some((a) => String(a?.email || '').trim().toLowerCase() === userEmailLower)) return false;
          const createdMs = Date.parse(b.createdAt || '');
          if (Number.isFinite(createdMs) && estNowMs - createdMs > 180000) return false;
          return true;
        });
        freshUnseenList.slice(0, 3).forEach((newestUnseen) => {
          window.dispatchEvent(new CustomEvent('prp-broadcast-incoming-toast', { detail: newestUnseen }));
        });
      }
      return filterOutStoppedBroadcasts(data.broadcasts);
    }
  } catch {
    // Fallback cache lokal
  }
  return readLocalBroadcastsCache();
}

export async function stopAllRealtimeBroadcasts(user) {
  if (!user || user.role !== 'superadmin_prp') {
    throw new Error('Hanya Admin yang dapat menghentikan semua siaran aktif.');
  }
  broadcastFetchSeq += 1;
  const token = getAccessToken();
  const currentLocal = readLocalBroadcastsCache();
  if (token && typeof fetch === 'function') {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(15000)
      : undefined;
    const res = await fetch(apiUrl('/api/v1/broadcasts/deactivate-all'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      ...(signal ? { signal } : {}),
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `Gagal menghentikan semua siaran di server pusat (HTTP ${res.status}).`);
    }
    const stoppedIds = Array.isArray(data.stoppedIds) ? data.stoppedIds : [];
    stoppedIds.forEach((id) => recordStoppedBroadcastId(id));
    if (Array.isArray(data.audit) && data.audit.length > 0) {
      applyRemoteStoresToLocal({}, null, data.audit);
    }
    saveLocalBroadcastsCache([], true);
    return { count: Number(data.stoppedCount || stoppedIds.length) };
  }
  currentLocal.forEach((b) => { if (b?.id) recordStoppedBroadcastId(b.id); });
  saveLocalBroadcastsCache([], true);
  return { count: currentLocal.length };
}

export async function stopRealtimeBroadcast(broadcastId, user) {
  if (!user || user.role !== 'superadmin_prp') {
    throw new Error('Hanya Admin yang dapat menghentikan siaran.');
  }
  broadcastFetchSeq += 1;
  const token = getAccessToken();
  let serverRemaining = null;
  if (token && typeof fetch === 'function') {
    const retryDelays = [450, 900];
    let stoppedOnServer = false;
    let stopError = 'Koneksi ke server terganggu saat menghentikan siaran. Silakan coba lagi.';
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(15000)
          : undefined;
        const res = await fetch(apiUrl(`/api/v1/broadcasts/${encodeURIComponent(broadcastId)}`), {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Tab-Isolated': '1',
          },
          ...(signal ? { signal } : {}),
        });
        const ct = res.headers.get('content-type') || '';
        const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
        if (!res.ok && res.status !== 404) {
          stopError = data?.error || `Gagal menghentikan siaran di server (HTTP ${res.status}).`;
          if (res.status === 503 && data?.code !== 'MAINTENANCE_MODE' && attempt < retryDelays.length) {
            await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            continue;
          }
          return { ok: false, error: stopError };
        }
        if (Array.isArray(data?.audit) && data.audit.length > 0) {
          applyRemoteStoresToLocal({}, null, data.audit);
        }
        if (Array.isArray(data?.broadcasts)) {
          serverRemaining = data.broadcasts;
        }
        stoppedOnServer = true;
        break;
      } catch {
        if (attempt < retryDelays.length) {
          await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          continue;
        }
        return { ok: false, error: stopError };
      }
    }
    if (!stoppedOnServer) {
      return { ok: false, error: stopError };
    }
  }
  recordStoppedBroadcastId(broadcastId);
  const baseList = Array.isArray(serverRemaining) ? serverRemaining : readLocalBroadcastsCache();
  const remaining = baseList.filter((b) => b && b.id !== broadcastId);
  saveLocalBroadcastsCache(remaining, true, { channelType: 'broadcast:deleted', stoppedBroadcastId: broadcastId });
  lastDigestHash = '';
  return { ok: true, remaining };
}

export function subscribeBroadcasts(callback) {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback(readLocalBroadcastsCache());
  const storageHandler = (e) => {
    if (!e.key || e.key === BROADCAST_STORAGE_KEY) handler();
  };
  window.addEventListener(BROADCAST_EVENT, handler);
  window.addEventListener('storage', storageHandler);
  return () => {
    window.removeEventListener(BROADCAST_EVENT, handler);
    window.removeEventListener('storage', storageHandler);
  };
}

let listenersMounted = false;
let activeEngineCleanup = null;

export function connectRealtimeEngine() {
  if (typeof window === 'undefined') return () => {};
  if (typeof activeEngineCleanup === 'function') {
    activeEngineCleanup();
    activeEngineCleanup = null;
  }

  if (!broadcastChannel && typeof BroadcastChannel !== 'undefined') {
    try {
      broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
      broadcastChannel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.originClientId === clientId) return;
        if (msg.type === 'state:updated' && msg.stores) {
          const cur = getCurrentUserFromStorage();
          const curEmail = String(cur?.email || '').toLowerCase();
          const curRole = String(cur?.role || '');
          const sameAccount = Boolean(curEmail && msg.senderEmail && curEmail === String(msg.senderEmail).toLowerCase() && curRole === String(msg.senderRole || ''));
          if (sameAccount) {
            applyRemoteStoresToLocal(msg.stores, null, null, { sourceRole: curRole });
          } else if (cur && getAccessToken()) {
            // Tab akun/peran berbeda tidak boleh menimpa localStorage dengan potongan data unit lain; tarik ulang dari server
            bootstrapFromBackend().catch(() => undefined);
          }
        } else if (msg.type === 'broadcast:deleted' && msg.broadcastId) {
          recordStoppedBroadcastId(msg.broadcastId);
          if (Array.isArray(msg.stoppedIds)) {
            msg.stoppedIds.forEach((sid) => recordStoppedBroadcastId(sid));
          }
          const filtered = readLocalBroadcastsCache().filter((b) => b && b.id !== msg.broadcastId);
          saveLocalBroadcastsCache(filtered, false);
        } else if (msg.type === 'maintenance:enabled') {
          handleMaintenanceEviction(msg.maintenanceMessage || '');
        } else if (msg.type === 'broadcast:published' && msg.broadcast) {
          const user = getCurrentUserFromStorage();
          const isTarget = Boolean(user && doesBroadcastTargetUserClient(msg.broadcast, user));
          const isAdminManager = Boolean(user && user.role === 'superadmin_prp');
          if (isTarget || isAdminManager) {
            const current = readLocalBroadcastsCache().filter((b) => b.id !== msg.broadcast.id);
            saveLocalBroadcastsCache([msg.broadcast, ...current], false);
          }
          if (isTarget && String(msg.broadcast.senderEmail || '').toLowerCase() !== String(user.email || '').toLowerCase()) {
            window.dispatchEvent(new CustomEvent('prp-broadcast-incoming-toast', { detail: msg.broadcast }));
          }
        } else if (msg.type === 'broadcast:sync' && Array.isArray(msg.broadcasts)) {
          if (Array.isArray(msg.stoppedIds)) {
            msg.stoppedIds.forEach((sid) => recordStoppedBroadcastId(sid));
          }
          const cur = getCurrentUserFromStorage();
          const curEmail = String(cur?.email || '').toLowerCase();
          const curRole = String(cur?.role || '');
          const sameAccount = Boolean(curEmail && msg.senderEmail && curEmail === String(msg.senderEmail).toLowerCase() && curRole === String(msg.senderRole || ''));
          // Hanya terapkan daftar penuh dari tab dengan akun & peran yang sama agar tab unit tidak pernah menimpa daftar Admin
          if (sameAccount) {
            const cleanIncoming = filterOutStoppedBroadcasts(msg.broadcasts);
            saveLocalBroadcastsCache(cleanIncoming, false);
          } else if (cur && getAccessToken()) {
            fetchActiveBroadcastsViaBackend().catch(() => undefined);
          }
        }
      };
    } catch {
      broadcastChannel = null;
    }
  }

  if (!listenersMounted) {
    listenersMounted = true;
    window.addEventListener('prp-kpi-workflow-updated', (event) => {
      if (!isApplyingRemote && !event?.detail?.localOnly) queueStorePush(['prp_kpi_distribution_v1']);
    });
    window.addEventListener('prp-kpi-config-updated', () => {
      if (!isApplyingRemote) queueStorePush(['prp_kpi_config', 'prp_kpi_validation_rules']);
    });
    window.addEventListener('prp-notifications-updated', () => {
      if (!isApplyingRemote) queueStorePush(['prp_notifications_v1', 'prp_email_outbox_v1']);
    });
    window.addEventListener('prp-spi-audit-updated', () => {
      if (!isApplyingRemote) queueStorePush(['prp_spi_audit_v1']);
    });
    window.addEventListener('prp-admin-updated', (event) => {
      if (!isApplyingRemote && !event?.detail?.localOnly) {
        const defaultAdminKeys = ['prp_periods', 'prp_system_config', 'prp_organization', 'prp_users'];
        const requestedKeys = Array.isArray(event?.detail?.keys) && event.detail.keys.length > 0
          ? event.detail.keys.filter((k) => defaultAdminKeys.includes(k))
          : defaultAdminKeys;
        if (requestedKeys.length > 0) {
          queueStorePush(requestedKeys);
        }
      }
    });
  }

  let disposed = false;
  lastDigestHash = '';
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let digestInFlight = false;
  let lastVersionCheckAt = 0;
  let serverlessDigestOnly = false;

  const closeSse = () => {
    if (sseSource) {
      try {
        sseSource.close();
      } catch {
        // Abaikan
      }
      sseSource = null;
    }
  };

  const syncFromDigest = async ({ forceVersionCheck = false } = {}) => {
    if (disposed) return;
    if (forceVersionCheck || Date.now() - lastVersionCheckAt >= 45000) {
      lastVersionCheckAt = Date.now();
      checkForAppUpdate().catch(() => undefined);
    }
    const token = getAccessToken();
    if (!token || digestInFlight) return;
    digestInFlight = true;
    try {
      const res = await fetch(apiUrl('/api/v1/realtime/digest'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (res.status === 503) {
        const ct503 = res.headers.get('content-type') || '';
        if (ct503.includes('application/json')) {
          const data503 = await res.json().catch(() => null);
          if (data503?.code === 'MAINTENANCE_MODE' || data503?.maintenanceMode) {
            closeSse();
            handleMaintenanceEviction(data503.maintenanceMessage, data503.error);
            return;
          }
        }
        return;
      }
      if (res.status === 401) {
        setAccessToken('');
        closeSse();
        notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
        return;
      }
      if (!res.ok) return;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) return;
      const data = await res.json();
      if (!data?.ok) return;
      updateServerClockOffset(data.serverTime);

      if (data.appVersion?.buildId) {
        handleRemoteBuildId(data.appVersion.buildId, data.appVersion.builtAt, 'realtime-digest');
      }

      if (data.digestHash && data.digestHash !== lastDigestHash) {
        const applied = await bootstrapFromBackend({ force: true });
        const adminDeferringKpi = Boolean(
          getCurrentUserFromStorage()?.role === 'superadmin_prp'
          && (pendingStoreKeys.has('prp_kpi_distribution_v1') || inFlightPushKeys.has('prp_kpi_distribution_v1'))
          && pushRetryAttempts === 0,
        );
        if (applied && !adminDeferringKpi) {
          lastDigestHash = data.digestHash;
        }
      } else {
        notifyRealtimeStatus({
          connected: true,
          mode: sseSource && sseSource.readyState === 1 ? 'server-sse' : 'server-digest',
          lastSyncAt: data.serverTime || new Date().toISOString(),
        });
      }
      if (pendingStoreKeys.size > 0) {
        flushPendingStorePush().catch(() => undefined);
      }
    } catch {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
      }
    } finally {
      digestInFlight = false;
    }
  };

  let sseConnectSeq = 0;
  const openSseStream = async () => {
    if (disposed || serverlessDigestOnly || typeof EventSource === 'undefined') return;
    closeSse();

    const token = getAccessToken();
    if (!token) {
      notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
      return;
    }
    const mySeq = ++sseConnectSeq;
    let ticket = '';
    try {
      const ticketRes = await fetch(apiUrl('/api/v1/realtime/ticket'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        credentials: 'same-origin',
      });
      if (!ticketRes.ok) {
        if (ticketRes.status === 401 || ticketRes.status === 503) {
          notifyRealtimeStatus({ connected: false, mode: 'server-digest' });
        }
        return;
      }
      const ticketData = await ticketRes.json();
      ticket = String(ticketData?.ticket || '').trim();
    } catch {
      return;
    }
    if (!ticket || disposed || serverlessDigestOnly || mySeq !== sseConnectSeq) return;
    const url = apiUrl(`/api/v1/realtime/stream?ticket=${encodeURIComponent(ticket)}`);
    const es = new EventSource(url);
    sseSource = es;

    es.addEventListener('connected', (event) => {
      const wasReconnect = reconnectAttempts > 0;
      reconnectAttempts = 0;
      let handoffToDigest = false;
      try {
        const data = event?.data ? JSON.parse(event.data) : null;
        if (data?.appVersion?.buildId) {
          handleRemoteBuildId(data.appVersion.buildId, data.appVersion.builtAt, 'sse-connected');
        }
        if (data?.serverlessDigestMode) {
          handoffToDigest = true;
          serverlessDigestOnly = true;
        }
      } catch {
        // Abaikan jika payload connected kosong
      }
      if (handoffToDigest) {
        // Mode Vercel Serverless: tutup EventSource agar tidak menahan fungsi Lambda 46 detik berulang-ulang;
        // sinkronisasi live dijalankan lewat polling digest ringan berbasis revisi setiap 5 detik.
        closeSse();
        notifyRealtimeStatus({ connected: true, mode: 'server-digest', lastSyncAt: new Date().toISOString() });
        return;
      }
      notifyRealtimeStatus({ connected: true, mode: 'server-sse', lastSyncAt: new Date().toISOString() });
      // Setelah reconnect (mis. recycle koneksi), sinkronkan digest & siaran agar kiriman unit / penghentian siaran tidak pernah terlewat
      if (wasReconnect) {
        syncFromDigest().catch(() => undefined);
        fetchActiveBroadcastsViaBackend().catch(() => undefined);
      }
    });

    es.addEventListener('app:version', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data?.buildId) {
          handleRemoteBuildId(data.buildId, data.builtAt, 'sse-app-version');
        }
      } catch {
        // Abaikan paket versi tidak valid
      }
    });

    es.addEventListener('state:updated', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.originClientId === clientId) return;
        const cur = getCurrentUserFromStorage();
        applyRemoteStoresToLocal(data.stores, data.users, data.audit, {
          sourceRole: cur?.role || '',
          remoteMeta: data.meta || null,
        });
      } catch {
        // Abaikan paket tidak valid
      }
    });

    es.addEventListener('audit:updated', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (Array.isArray(data?.audit) && data.audit.length > 0) {
          applyRemoteStoresToLocal({}, null, data.audit);
        }
      } catch {
        // Abaikan paket audit tidak valid
      }
    });

    es.addEventListener('broadcast:published', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!data.broadcast) return;
        const user = getCurrentUserFromStorage();
        const isTarget = Boolean(user && doesBroadcastTargetUserClient(data.broadcast, user));
        const isAdminManager = Boolean(user && user.role === 'superadmin_prp');
        if (!isTarget && !isAdminManager) {
          return;
        }
        const current = readLocalBroadcastsCache().filter((b) => b.id !== data.broadcast.id);
        saveLocalBroadcastsCache([data.broadcast, ...current], false);
        if (isTarget && String(data.broadcast.senderEmail || '').toLowerCase() !== String(user.email || '').toLowerCase()) {
          window.dispatchEvent(new CustomEvent('prp-broadcast-incoming-toast', { detail: data.broadcast }));
          dispatchOsNotification({
            id: data.broadcast.id,
            title: `Siaran Admin: ${data.broadcast.title}`,
            body: data.broadcast.message,
            priority: data.broadcast.priority || 'IMPORTANT',
            url: data.broadcast.actionUrl || '/internal',
            actionLabel: data.broadcast.actionLabel || 'Buka Lembar Kerja',
          });
        }
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('broadcast:acknowledged', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!data.broadcast) return;
        const updated = readLocalBroadcastsCache().map((b) => (b.id === data.broadcast.id ? data.broadcast : b));
        saveLocalBroadcastsCache(updated, false);
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('broadcast:deleted', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!data.broadcastId) return;
        recordStoppedBroadcastId(data.broadcastId);
        // Selalu saring daftar cache milik tab ini sendiri (jangan timpa dengan array global peran lain)
        const filtered = readLocalBroadcastsCache().filter((b) => b && b.id !== data.broadcastId);
        saveLocalBroadcastsCache(filtered, false);
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('broadcast:sync', (event) => {
      try {
        const data = JSON.parse(event.data);
        if (Array.isArray(data?.broadcasts)) {
          const prevIds = new Set(readLocalBroadcastsCache().map((b) => b?.id).filter(Boolean));
          saveLocalBroadcastsCache(data.broadcasts, false);
          const user = getCurrentUserFromStorage();
          const newestUnseen = data.broadcasts.find(
            (b) => b?.id && !prevIds.has(b.id) && user && doesBroadcastTargetUserClient(b, user),
          );
          if (newestUnseen && String(newestUnseen.senderEmail || '').toLowerCase() !== String(user.email || '').toLowerCase()) {
            window.dispatchEvent(new CustomEvent('prp-broadcast-incoming-toast', { detail: newestUnseen }));
            dispatchOsNotification({
              id: newestUnseen.id,
              title: `Siaran Admin: ${newestUnseen.title}`,
              body: newestUnseen.message,
              priority: newestUnseen.priority || 'IMPORTANT',
              url: newestUnseen.actionUrl || '/internal',
              actionLabel: newestUnseen.actionLabel || 'Buka Lembar Kerja',
            });
          }
        }
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('session:concurrent', (event) => {
      try {
        const data = JSON.parse(event.data);
        const user = getCurrentUserFromStorage();
        if (!user?.email || String(data.email || '').toLowerCase() !== user.email.toLowerCase()) return;
        const deviceInfo = summarizeUserAgent(data.userAgent || '');
        emitConcurrentSessionAlert({
          email: user.email,
          activeCount: data.activeCount || 2,
          sessionJtis: Array.isArray(data.sessionJtis) ? data.sessionJtis : [],
          otherDevice: data.ip ? `${deviceInfo} · IP ${data.ip}` : deviceInfo,
          otherIp: data.ip || '',
          detectedAt: data.at || new Date().toISOString(),
          reason: `Akun ${user.email} baru saja digunakan login pada sesi lain secara bersamaan.`,
        });
        reconcileConcurrentSessionsWithServer({ force: true }).catch(() => undefined);
        dispatchOsNotification({
          id: `conc_${user.email}_${Math.floor(Date.now() / 5000)}`,
          title: 'Peringatan Keamanan: Login Sesi Lain Terdeteksi',
          body: `Akun ${user.email} aktif bersamaan pada ${data.activeCount || 2} sesi (${deviceInfo}).`,
          priority: 'URGENT',
          url: '/internal/profile',
          actionLabel: 'Periksa Sesi Aktif',
        });
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('session:updated', (event) => {
      try {
        const data = JSON.parse(event.data);
        const user = getCurrentUserFromStorage();
        if (!user?.email || String(data.email || '').toLowerCase() !== user.email.toLowerCase()) return;
        const count = Number(data.activeCount) || 0;
        if (count <= 1) {
          clearConcurrentSessionAlert({ persistDismiss: false });
        } else {
          reconcileConcurrentSessionsWithServer({ force: true }).catch(() => undefined);
        }
      } catch {
        // Abaikan
      }
    });

    es.addEventListener('session:revoked', (event) => {
      try {
        const data = JSON.parse(event.data);
        emitSessionRevoked(data?.reason || 'Sesi ini telah diakhiri dari sesi atau perangkat lain.');
      } catch {
        emitSessionRevoked('Sesi ini telah diakhiri dari sesi atau perangkat lain.');
      }
    });

    es.onerror = () => {
      closeSse();
      if (serverlessDigestOnly) {
        notifyRealtimeStatus({ connected: true, mode: 'server-digest' });
        return;
      }
      const currentToken = getAccessToken();
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!currentToken || !isOnline) {
        notifyRealtimeStatus({ connected: false, mode: 'local-bus' });
      } else {
        // Saat SSE terputus sementara (mis. recycle serverless 45-60 detik), pertahankan mode Sync Server alih-alih Mode Lokal
        notifyRealtimeStatus({
          connected: true,
          mode: 'server-digest',
        });
        syncFromDigest();
      }
      if (disposed || reconnectTimer || !currentToken) return;
      const delayMs = Math.min(12000, 1500 * (2 ** Math.min(reconnectAttempts, 3)));
      reconnectAttempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed && getAccessToken() && navigator.onLine !== false) {
          openSseStream();
        }
      }, delayMs);
    };
  };

  let lastResumeAt = 0;
  const handleResume = (event) => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const nowMs = Date.now();
    const isOnlineEvent = event?.type === 'online';
    const isVisibilityEvent = event?.type === 'visibilitychange';
    if (!isOnlineEvent && !isVisibilityEvent && nowMs - lastResumeAt < 1800) return;
    lastResumeAt = nowMs;
    if (isOnlineEvent) {
      pushRetryAttempts = 0;
    }
    syncFromDigest({ forceVersionCheck: isOnlineEvent });
    if (getAccessToken()) {
      pingSessionHeartbeatViaBackend().catch(() => undefined);
      reconcileConcurrentSessionsWithServer().catch(() => undefined);
    }
    if (!serverlessDigestOnly && (!sseSource || sseSource.readyState === 2)) {
      openSseStream();
    }
  };

  const handlePageHide = () => {
    if (pendingStoreKeys.size > 0) {
      flushPendingStorePushNow({ keepalive: true }).catch(() => undefined);
    }
  };

  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      handlePageHide();
      return;
    }
    handleResume({ type: 'visibilitychange' });
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('performa-before-auto-update', handlePageHide);
  window.addEventListener('focus', handleResume);
  window.addEventListener('pageshow', handleResume);
  window.addEventListener('online', handleResume);

  const digestTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    // Periksa digest ringan berbasis revisi setiap 5 detik agar distribusi, broadcast, & maintenance tiba live lintas kontainer
    syncFromDigest();
  }, 5000);

  const sessionHeartbeatTimer = setInterval(() => {
    if (!getAccessToken()) return;
    // Tetap kirim heartbeat ringan meski tab berada di latar belakang agar sesi aktif sejati tidak kedaluwarsa saat pengguna membuka tab ke-2
    pingSessionHeartbeatViaBackend().catch(() => undefined);
  }, 25000);

  bootstrapFromBackend().then((backendActive) => {
    if (disposed) return;
    checkForAppUpdate().catch(() => undefined);
    const hasToken = Boolean(getAccessToken());
    if (!hasToken || typeof EventSource === 'undefined') {
      notifyRealtimeStatus({ connected: Boolean(backendActive), mode: backendActive ? 'server-digest' : 'local-bus' });
      return;
    }
    if (!backendActive) {
      notifyRealtimeStatus({ connected: true, mode: 'server-digest' });
      setTimeout(() => {
        if (!disposed && getAccessToken()) {
          bootstrapFromBackend().catch(() => undefined);
        }
      }, 2500);
    }
    pingSessionHeartbeatViaBackend().catch(() => undefined);
    reconcileConcurrentSessionsWithServer({ force: true }).catch(() => undefined);
    syncFromDigest();
    openSseStream();
  });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (activeEngineCleanup === cleanup) {
      activeEngineCleanup = null;
    }
    clearInterval(digestTimer);
    clearInterval(sessionHeartbeatTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pagehide', handlePageHide);
    window.removeEventListener('performa-before-auto-update', handlePageHide);
    window.removeEventListener('focus', handleResume);
    window.removeEventListener('pageshow', handleResume);
    window.removeEventListener('online', handleResume);
    closeSse();
  };
  activeEngineCleanup = cleanup;
  return cleanup;
}
