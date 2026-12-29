import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_JSON_BODY_BYTES,
  ACCESS_TOKEN_TTL_SECONDS,
  signAccessToken,
  verifyAccessToken,
  computeSha256,
  needsSpreadsheetEscape,
  sanitizePayload,
  applySecurityHeaders,
  isTrustedOrigin,
  isCookieAuthenticatedRequest,
  extractTokenFromRequest,
  getClientIp,
} from '../config/security.js';
import {
  RATE_LIMIT_CONFIG,
  acquireRequestSlot,
  checkLoginLockout,
  recordLoginFailure,
  clearLoginFailures,
  getRateLimiterTelemetry,
} from '../middleware/rateLimiter.js';
import {
  getDatabase,
  findUserByEmail,
  listAllUsers,
  verifyUserCredentials,
  verifyUserCredentialsAsync,
  rehashUserPasswordByEmail,
  syncUsersListFromAdmin,
  deleteUserByEmail,
  updateUserProfileByEmail,
  changeUserPasswordByEmail,
  changeUserPasswordByEmailAsync,
  recordUserLoginTimestamp,
  createSessionRecord,
  touchSessionActivity,
  markSessionInactive,
  LIVE_SESSION_TTL_SECONDS,
  revokeSessionRecord,
  revokeNonAdminSessions,
  listActiveSessionsForEmail,
  listAllActiveSessions,
  revokeOtherSessionsForEmail,
  getSessionRecordStatus,
  isSessionActive,
  readKvStore,
  readAllKvStores,
  writeKvStore,
  readSpiAuditRecords,
  upsertSpiAuditRecord,
  deleteSpiAuditRecordForForm,
  hasRecentDuplicateAudit,
  appendAuditLog,
  listAuditLogs,
  queryAuditLogs,
  listDistinctAuditActions,
  listDistinctAuditActors,
  listUserLoginSummaries,
  verifyAuditChain,
  createBroadcast,
  listBroadcastsForUser,
  acknowledgeBroadcast,
  deleteBroadcast,
  deactivateAllBroadcasts,
  getRealtimeDigest,
  getDatabaseTelemetry,
  runDatabaseCheckpoint,
  getPublicPortalMetadata,
  getEvidenceFileById,
  deleteEvidenceFileRecordById,
  listEvidenceFiles,
  deleteEvidenceFilesForPeriod,
  getBroadcastById,
  doesBroadcastMatchUser,
  INTERNAL_KV_KEYS,
} from '../services/database.js';
import {
  isRemotePersistenceEnabled,
  syncFromRemoteIfNeeded,
  flushDatabaseToRemote,
  acquireRemoteWriteLock,
  invalidateRemoteSyncCache,
  markLocalStateDirty,
  touchRemoteSessionHeartbeat,
  isRemoteSessionHeartbeatAlive,
  checkRemoteSessionHeartbeatsBatch,
  deleteRemoteSessionHeartbeat,
  deleteRemoteSessionHeartbeatsBatch,
  markRemoteSessionRevoked,
  markRemoteSessionsRevokedBatch,
  isRemoteSessionRevoked,
  deleteEvidenceBlobsFromRemote,
  storeRemoteSseTicket,
  consumeRemoteSseTicket,
} from '../services/remotePersistence.js';
import {
  saveEvidenceBinaryToDisk,
  syncEvidenceFileToRemote,
  readEvidenceBinaryWithRemoteFallback,
  deleteEvidenceFilesFromDisk,
  resolvePublicOrigin,
  buildSignedEvidenceUrl,
  verifySignedEvidenceQuery,
  getUploadsRootDir,
  sanitizeFolderSegment,
} from '../services/evidenceStorage.js';
import {
  registerSseClient,
  publishRealtimeEvent,
  publishTargetedBroadcastEvent,
  publishBroadcastListSync,
  publishAuditLogEvent,
  notifyConcurrentLoginByEmail,
  notifyRevokedSessions,
  notifyRevokedNonAdminSessions,
  disconnectSseClientByJti,
  notifySessionCountUpdated,
  getActiveSseJtisForEmail,
  getRealtimeStats,
} from '../services/realtimeHub.js';
import { getAppVersionInfo } from '../services/appVersion.js';
import {
  validateAndMergeKpiWorkflowForUnit,
  syncActiveFormWithPublishedSections,
  ensureKpiFormsForActivePeriods,
  pruneDeletedPeriodFormsFromWorkflow,
  doesServerFormMatchPeriodObj,
  evaluateRenbangValidationForForm,
  filterKpiWorkflowForCaller,
  canCallerEditKpiRow,
  sanitizeAuditLogsForCaller,
} from '../modules/kpi/kpiAccessPolicy.js';
import { buildZipBytes, sanitizeZipEntryPath } from '../../../src/lib/zipArchive.js';
import {
  generateKpiPdfBuffer,
  classifyEvidenceLink,
} from '../modules/reports/pdfReportGenerator.js';
import { generateKpiXlsxBuffer } from '../modules/reports/xlsxReportGenerator.js';
import {
  computeKpiItem,
  computeKpiExcelRowMap,
  computeKpiMaxPositiveScore,
  clampInstitutionTotalScore,
  normalizeKpiSections,
  resolveItemPicRoles,
  formatIndonesianNumber,
} from '../../../src/features/kpi/kpiSchema.js';
import { KPI_SECTIONS_CONFIG } from '../../../src/features/kpi/kpiTemplateConfig.js';
import {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
  removePushSubscriptionsByEmail,
  dispatchWebPushToTargets,
} from '../services/webPushService.js';

const SUPERADMIN_ONLY_KEYS = new Set([
  'prp_kpi_config',
  'prp_kpi_validation_rules',
  'prp_periods',
  'prp_system_config',
  'prp_organization',
  'prp_users',
]);

const ALLOWED_SYNC_KEYS = new Set([
  ...SUPERADMIN_ONLY_KEYS,
  'prp_kpi_distribution_v1',
  'prp_notifications_v1',
  'prp_email_outbox_v1',
  'prp_spi_audit_v1',
]);

function filterAuditLogsForCaller(auditList, caller) {
  if (!Array.isArray(auditList) || !caller) return [];
  const wf = caller.role === 'spi'
    ? readKvStore('prp_kpi_distribution_v1', null).value
    : null;
  return sanitizeAuditLogsForCaller(auditList, caller, wf);
}

function dedupeNotificationsList(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  const sorted = [...rawList]
    .filter((item) => item && item.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const result = [];
  for (const item of sorted) {
    const itemMs = Date.parse(item.createdAt || '') || 0;
    const itemActor = String(item.actorEmail || '').trim().toLowerCase();
    const itemTitle = String(item.title || '').trim().toLowerCase();
    const itemKind = String(item.kind || '').toUpperCase();
    const itemDedupeKey = String(item.dedupeKey || '').trim();
    const itemSubmittedAt = String(item.meta?.submittedAt || '').trim();
    const isSubmitNotif = (itemKind === 'SUBMISSION_STATUS' || itemKind === 'WORKFLOW')
      && itemTitle.startsWith('pengajuan kpi');
    const isPeriodStatus = itemKind === 'PERIOD_STATUS';
    const isStructureSync = itemKind === 'STRUCTURE_SYNC' || itemKind === 'TABLE_SYNC';
    const itemPeriodNorm = String(item.meta?.period || item.meta?.periodLabel || '').trim().toLowerCase();

    const dupIdx = result.findIndex((kept) => {
      if (kept.id === item.id) return true;
      const keptDedupeKey = String(kept.dedupeKey || kept.meta?.dedupeKey || '').trim();
      const curDedupeKey = String(itemDedupeKey || item.meta?.dedupeKey || '').trim();
      if (curDedupeKey && keptDedupeKey && keptDedupeKey === curDedupeKey) {
        return true;
      }
      const keptSubmittedAt = String(kept.meta?.submittedAt || '').trim();
      const keptMs = Date.parse(kept.createdAt || '') || 0;
      const deltaMs = Math.abs(keptMs - itemMs);
      const keptActor = String(kept.actorEmail || '').trim().toLowerCase();
      const keptTitle = String(kept.title || '').trim().toLowerCase();
      const keptKind = String(kept.kind || '').toUpperCase();
      if (isSubmitNotif) {
        const keptIsSubmit = (keptKind === 'SUBMISSION_STATUS' || keptKind === 'WORKFLOW')
          && keptTitle.startsWith('pengajuan kpi');
        if (keptIsSubmit && keptActor && keptActor === itemActor) {
          // Bila keduanya punya cap waktu pengajuan (submittedAt), hanya gabung jika berasal dari siklus pengajuan yang sama persis
          if (itemSubmittedAt && keptSubmittedAt) {
            return itemSubmittedAt === keptSubmittedAt;
          }
          // Fallback hanya untuk duplikat client+server dari event yang sama dalam jendela <= 5 detik (bukan submit ulang berbeda)
          if ((!itemSubmittedAt || !keptSubmittedAt) && deltaMs <= 5000) {
            return true;
          }
        }
      }
      if (isPeriodStatus && keptKind === 'PERIOD_STATUS' && keptTitle === itemTitle && deltaMs <= 10000) {
        return true;
      }
      if (isStructureSync && (keptKind === 'STRUCTURE_SYNC' || keptKind === 'TABLE_SYNC')) {
        const keptPeriodNorm = String(kept.meta?.period || kept.meta?.periodLabel || '').trim().toLowerCase();
        const samePeriodOrTitle = (itemPeriodNorm && keptPeriodNorm && itemPeriodNorm === keptPeriodNorm)
          || keptTitle === itemTitle;
        if (samePeriodOrTitle && deltaMs <= 180000) {
          return true;
        }
      }
      return false;
    });
    if (dupIdx >= 0) {
      const kept = result[dupIdx];
      const sameIdentity = kept.id === item.id
        || (itemDedupeKey && String(kept.dedupeKey || '').trim() === itemDedupeKey)
        || (itemSubmittedAt && String(kept.meta?.submittedAt || '').trim() === itemSubmittedAt);
      if (sameIdentity) {
        const mergedReadBy = Array.from(new Set([
          ...(Array.isArray(kept.readBy) ? kept.readBy : []),
          ...(Array.isArray(item.readBy) ? item.readBy : []),
        ]));
        result[dupIdx] = { ...kept, readBy: mergedReadBy };
      }
      continue;
    }
    result.push(item);
  }
  return result.slice(0, 250);
}

function doesNotificationMatchCaller(notif, caller) {
  if (!notif || !caller?.email) return false;
  if (caller.role === 'superadmin_prp') return true;
  const emailLower = String(caller.email || '').trim().toLowerCase();
  if (String(notif.actorEmail || '').trim().toLowerCase() === emailLower) return true;
  const targetType = String(notif.targetType || 'ALL').toUpperCase();
  const targetValue = String(notif.targetValue || '').trim();
  if (caller.createdAt && notif.createdAt && targetType !== 'USER') {
    const userCreatedMs = Date.parse(caller.createdAt);
    const notifCreatedMs = Date.parse(notif.createdAt);
    if (Number.isFinite(userCreatedMs) && Number.isFinite(notifCreatedMs) && notifCreatedMs < userCreatedMs - 5000) {
      return false;
    }
  }
  if (targetType === 'ALL') return true;
  if (targetType === 'ROLE') {
    if (targetValue === 'kpi_only') return caller.role === 'kpi_only' || caller.role === 'dual';
    return caller.role === targetValue;
  }
  if (targetType === 'USER') {
    const targets = targetValue.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    return targets.includes(emailLower);
  }
  if (targetType === 'PIC') {
    const targetPics = targetValue.split(/[,;/+&]|\bdan\b/i).map((s) => s.trim().toUpperCase()).filter(Boolean);
    const userPics = (caller.picCodes || []).map((c) => String(c || '').trim().toUpperCase());
    return targetPics.some((p) => userPics.includes(p));
  }
  return false;
}

function sanitizeStoresAndMetaForCaller(rawStores = {}, rawMeta = {}, caller = null) {
  const safeStores = {};
  const safeMeta = {};
  for (const [k, v] of Object.entries(rawStores || {})) {
    if (INTERNAL_KV_KEYS.has(k) || k === 'prp_iku_submissions_v1') continue;
    safeStores[k] = v;
  }
  for (const [k, v] of Object.entries(rawMeta || {})) {
    if (INTERNAL_KV_KEYS.has(k) || k === 'prp_iku_submissions_v1') continue;
    safeMeta[k] = v;
  }
  if (safeStores.prp_kpi_distribution_v1) {
    safeStores.prp_kpi_distribution_v1 = filterKpiWorkflowForCaller(
      safeStores.prp_kpi_distribution_v1,
      caller,
      rawStores?.prp_periods,
    );
  }
  if (Array.isArray(safeStores.prp_notifications_v1)) {
    safeStores.prp_notifications_v1 = dedupeNotificationsList(safeStores.prp_notifications_v1);
  }
  if (caller?.role !== 'superadmin_prp') {
    if (Array.isArray(safeStores.prp_notifications_v1)) {
      safeStores.prp_notifications_v1 = safeStores.prp_notifications_v1.filter((n) => doesNotificationMatchCaller(n, caller));
    }
    if (Array.isArray(safeStores.prp_email_outbox_v1)) {
      const emailLower = String(caller?.email || '').trim().toLowerCase();
      safeStores.prp_email_outbox_v1 = safeStores.prp_email_outbox_v1.filter((m) => {
        const actor = String(m?.actorEmail || '').trim().toLowerCase();
        const toList = Array.isArray(m?.toEmails) ? m.toEmails.map((e) => String(e || '').trim().toLowerCase()) : [];
        return actor === emailLower || toList.includes(emailLower);
      });
    }
  }
  if (caller?.role === 'pimpinan') {
    if (Array.isArray(safeStores.prp_periods)) {
      safeStores.prp_periods = safeStores.prp_periods.filter(
        (p) => p && String(p.status || '').trim().toLowerCase() !== 'draft',
      );
    }
    delete safeStores.prp_users;
    delete safeMeta.prp_users;
    delete safeStores.prp_notifications_v1;
    delete safeMeta.prp_notifications_v1;
    delete safeStores.prp_email_outbox_v1;
    delete safeMeta.prp_email_outbox_v1;
    delete safeStores.prp_spi_audit_v1;
    delete safeMeta.prp_spi_audit_v1;
    delete safeStores.prp_kpi_config;
    delete safeMeta.prp_kpi_config;
    return { stores: safeStores, meta: safeMeta };
  }
  if (caller && ['superadmin_prp', 'spi'].includes(caller.role)) {
    safeStores.prp_spi_audit_v1 = readSpiAuditRecords();
  } else {
    delete safeStores.prp_spi_audit_v1;
    delete safeMeta.prp_spi_audit_v1;
  }
  return { stores: safeStores, meta: safeMeta };
}

const EXPORT_READ_PATHS = new Set([
  '/api/v1/evidence/archive',
  '/api/v1/reports/kpi/pdf',
  '/api/v1/reports/kpi/excel',
]);

const FORCE_FRESH_READ_PATHS = new Set([
  '/api/v1/bootstrap',
  '/api/v1/public/meta',
  '/api/v1/broadcasts',
  '/api/v1/realtime/digest',
  '/api/v1/audit',
  '/api/v1/system/status',
  ...EXPORT_READ_PATHS,
]);

const AUDIT_READ_PATHS = new Set([
  '/api/v1/audit',
  '/api/v1/bootstrap',
  '/api/v1/health',
  '/api/v1/system/status',
]);

const SNAPSHOT_MUTATION_EXACT_POST_PATHS = new Set([
  '/api/v1/system/checkpoint',
  '/api/v1/auth/sessions/revoke-others',
  '/api/v1/auth/sessions/revoke-all',
  '/api/v1/auth/profile',
  '/api/v1/auth/password',
  '/api/v1/evidence/upload',
  '/api/v1/spi/inspection',
  '/api/v1/kpi/periods/reset',
  '/api/v1/sync/push',
  '/api/v1/broadcasts',
  '/api/v1/broadcasts/deactivate-all',
  '/api/v1/users',
  '/api/v1/push/subscribe',
  '/api/v1/push/unsubscribe',
]);

export function normalizeApiPathname(rawUrl = '/') {
  const pathOnly = String(rawUrl || '/').split('?')[0];
  const collapsed = pathOnly.replace(/\/{2,}/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed || '/';
}

export function isExportReadPath(pathname = '') {
  return EXPORT_READ_PATHS.has(normalizeApiPathname(pathname));
}

export function isForceFreshReadPath(pathname = '') {
  return FORCE_FRESH_READ_PATHS.has(normalizeApiPathname(pathname));
}

export function isAuditReadPath(pathname = '') {
  return AUDIT_READ_PATHS.has(normalizeApiPathname(pathname));
}

function isSnapshotMutatingRoute(method = 'GET', pathname = '') {
  const normMethod = String(method || 'GET').toUpperCase();
  const normPath = normalizeApiPathname(pathname);
  if (normMethod === 'POST') {
    if (SNAPSHOT_MUTATION_EXACT_POST_PATHS.has(normPath)) return true;
    if (/^\/api\/v1\/broadcasts\/[^/]+\/ack$/.test(normPath)) return true;
    return false;
  }
  if (normMethod === 'DELETE') {
    if (/^\/api\/v1\/broadcasts\/[^/]+$/.test(normPath)) return true;
    if (/^\/api\/v1\/users\/[^/]+$/.test(normPath)) return true;
    return false;
  }
  return false;
}

function stripPeriodDisplayPrefix(raw = '') {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^(tahun akademik|periode)\s+/i, '')
    .trim();
}

function checkPeriodClosedForUnitWrite(periodCandidates = '') {
  const rawTokens = Array.isArray(periodCandidates) ? periodCandidates : [periodCandidates];
  const tokens = [...new Set(rawTokens.map((v) => String(v || '').trim()).filter(Boolean))];
  const periodsRaw = readKvStore('prp_periods', []).value;
  const sysCfg = readKvStore('prp_system_config', {}).value || {};
  const periods = Array.isArray(periodsRaw) ? periodsRaw : [];

  const findExactOrSingleYearPeriod = () => periods.find((p) => {
    const pId = String(p?.id || '').trim().toLowerCase();
    const pLabel = String(p?.label || '').trim().toLowerCase();
    const pLabelCore = stripPeriodDisplayPrefix(pLabel);
    if (!pId && !pLabel) return false;
    const pIdYear = pId.match(/^per-(20\d{2})$/i)?.[1] || '';
    return tokens.some((tok) => {
      const tokLower = tok.toLowerCase();
      const tokCore = stripPeriodDisplayPrefix(tokLower);
      const tokPerYear = tokLower.match(/^per-(20\d{2})$/i)?.[1] || '';
      if (pId === tokLower || pLabel === tokLower) return true;
      if (tokCore && pLabelCore && tokCore === pLabelCore) return true;
      if (pIdYear && (tokLower === pIdYear || tokPerYear === pIdYear)) return true;
      if (tokPerYear && pId === tokPerYear) return true;
      const tokYears = tokLower.match(/\b(20\d{2})\b/g) || [];
      if (tokYears.length === 1 && (pId === tokYears[0] || pIdYear === tokYears[0])) return true;
      return false;
    });
  });

  const matched = findExactOrSingleYearPeriod()
    || periods.find((p) => {
      const pId = String(p?.id || '').trim().toLowerCase();
      const pIdYear = pId.match(/^per-(20\d{2})$/i)?.[1] || (/^20\d{2}$/.test(pId) ? pId : '');
      if (!pIdYear) return false;
      return tokens.some((tok) => {
        const tokYears = tok.toLowerCase().match(/\b(20\d{2})\b/g) || [];
        return tokYears.includes(pIdYear);
      });
    });

  if (matched) {
    if (matched.status !== 'Active' || matched.inputOpen === false) {
      const statusText = matched.status === 'Draft' ? 'Draft / Belum Aktif' : 'Arsip / Terkunci';
      return { closed: true, reason: `Periode ${matched.label || matched.id} berstatus ${statusText} sehingga tidak dapat diubah.` };
    }
    const deadline = matched.submissionDeadline || sysCfg.submissionDeadline || '';
    if (deadline) {
      const dlMs = Date.parse(deadline);
      if (Number.isFinite(dlMs) && Date.now() > dlMs) {
        return { closed: true, reason: `Tenggat pengisian periode ${matched.label || matched.id} telah berakhir.` };
      }
    }
    return { closed: false };
  }

  if (periods.length > 0) {
    return { closed: true, reason: 'Periode KPI tidak terdaftar atau belum diaktifkan untuk pengisian unit.' };
  }

  if (sysCfg.submissionDeadline) {
    const dlMs = Date.parse(sysCfg.submissionDeadline);
    if (Number.isFinite(dlMs) && Date.now() > dlMs) {
      return { closed: true, reason: 'Tenggat pengisian global telah berakhir.' };
    }
  }
  return { closed: false };
}

function checkPeriodArchivedForSpi(periodCandidates = '') {
  const rawTokens = Array.isArray(periodCandidates) ? periodCandidates : [periodCandidates];
  const tokens = [...new Set(rawTokens.map((v) => String(v || '').trim()).filter(Boolean))];
  if (tokens.length === 0) return { archived: false };
  const periodsRaw = readKvStore('prp_periods', []).value;
  const periods = Array.isArray(periodsRaw) ? periodsRaw : [];
  const matched = periods.find((p) => {
    const pId = String(p?.id || '').trim().toLowerCase();
    const pLabel = String(p?.label || '').trim().toLowerCase();
    if (!pId && !pLabel) return false;
    const pIdYear = pId.match(/^per-(20\d{2})$/i)?.[1] || '';
    return tokens.some((tok) => {
      const tokLower = tok.toLowerCase();
      if (pId === tokLower || pLabel === tokLower) return true;
      if (pIdYear && tokLower === pIdYear) return true;
      const tokYears = tokLower.match(/\b(20\d{2})\b/g) || [];
      if (tokYears.length === 1 && (pId === tokYears[0] || pIdYear === tokYears[0])) return true;
      return false;
    });
  });
  if (matched && (matched.status !== 'Active' || matched.inputOpen === false)) {
    return {
      archived: true,
      reason: `Periode ${matched.label || matched.id} berstatus ${matched.status === 'Draft' ? 'Draft / Belum Aktif' : 'Arsip / Terkunci'} sehingga status pemeriksaan SPI tidak dapat diubah.`,
    };
  }
  return { archived: false };
}

function isRequestHttps(req) {
  return Boolean(
    req?.socket?.encrypted
    || String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase().includes('https')
    || process.env.VERCEL,
  );
}

function getRecordTimestamp(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  const candidates = [
    entry.lockedAt,
    entry.approvedAt,
    entry.reviewedAt,
    entry.updatedAt,
    entry.submittedAt,
    entry.createdAt,
  ]
    .map((ts) => Date.parse(ts || ''))
    .filter((ms) => Number.isFinite(ms) && ms > 0);
  return candidates.length > 0 ? Math.max(...candidates) : 0;
}

function mergeUnitRecordMapsByRecency(existingMap = {}, incomingMap = {}) {
  const out = { ...(existingMap || {}) };
  for (const [key, incVal] of Object.entries(incomingMap || {})) {
    const existVal = existingMap?.[key];
    if (!existVal) {
      out[key] = incVal;
      continue;
    }
    if (incVal === null || incVal === undefined) {
      delete out[key];
      continue;
    }
    const existTs = getRecordTimestamp(existVal);
    const incTs = getRecordTimestamp(incVal);
    out[key] = existTs > incTs ? existVal : incVal;
  }
  return out;
}

function getEvidenceItemTimestamp(item) {
  if (!item || typeof item !== 'object') return 0;
  const candidates = [
    item.reviewedAt,
    item.verifiedAt,
    item.updatedAt,
    item.uploadedAt,
    item.createdAt,
  ]
    .map((ts) => Date.parse(ts || ''))
    .filter((ms) => Number.isFinite(ms) && ms > 0);
  return candidates.length > 0 ? Math.max(...candidates) : 0;
}

function mergeEvidenceMapsByRecency(existingMap = {}, incomingMap = {}) {
  const out = { ...(existingMap || {}) };
  for (const [key, incArr] of Object.entries(incomingMap || {})) {
    const existArr = existingMap?.[key];
    if (!Array.isArray(existArr) || existArr.length === 0) {
      out[key] = Array.isArray(incArr) ? incArr : [];
      continue;
    }
    if (!Array.isArray(incArr) || incArr.length === 0) {
      out[key] = existArr;
      continue;
    }
    // Gabungkan per evidence id berdasarkan cap waktu terbaru (termasuk reviewedAt)
    // agar verifikasi Admin tidak pernah terbuang pada stale-version merge.
    const mergedById = new Map();
    const fallbackItems = [];
    for (const item of existArr) {
      if (item?.id) mergedById.set(String(item.id), item);
      else fallbackItems.push(item);
    }
    for (const incItem of incArr) {
      if (!incItem?.id) {
        fallbackItems.push(incItem);
        continue;
      }
      const id = String(incItem.id);
      const existItem = mergedById.get(id);
      if (!existItem) {
        mergedById.set(id, incItem);
        continue;
      }
      const existTs = getEvidenceItemTimestamp(existItem);
      const incTs = getEvidenceItemTimestamp(incItem);
      mergedById.set(id, existTs > incTs ? existItem : incItem);
    }
    out[key] = [...mergedById.values(), ...fallbackItems];
  }
  return out;
}

function shortenSubrowLabel(label = '', maxLen = 22) {
  const clean = String(label || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 2).trimEnd()}..`;
}

function resolveUnitCodeForEmail(email, fallback = 'UNIT') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const account = cleanEmail ? findUserByEmail(cleanEmail) : null;
  const rawCode = account?.picCodes?.[0]
    || account?.code
    || account?.shortName
    || account?.unit
    || (cleanEmail ? cleanEmail.split('@')[0] : fallback);
  return sanitizeFolderSegment(rawCode, fallback, { uppercase: true, maxLen: 24 });
}

function extractEvidenceFileIdFromUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  const m = rawUrl.match(/\b(evf_[a-f0-9]{16,64})\b/i);
  return m ? m[1] : '';
}

function findAttachedEvidenceByFileId(evList, targetFileId) {
  if (!Array.isArray(evList) || !targetFileId) return null;
  const needle = String(targetFileId).trim().toLowerCase();
  for (const ev of evList) {
    if (!ev || typeof ev !== 'object') continue;
    if (String(ev.fileId || '').trim().toLowerCase() === needle) return ev;
    const fromFileUrl = extractEvidenceFileIdFromUrl(ev.fileUrl);
    if (fromFileUrl && fromFileUrl.toLowerCase() === needle) return ev;
    const fromUrl = extractEvidenceFileIdFromUrl(ev.url);
    if (fromUrl && fromUrl.toLowerCase() === needle) return ev;
  }
  return null;
}

function isEvidenceOwnerApprovedForSpi(record) {
  if (!record?.ownerEmail || !record?.fileId) return false;
  const ownerLower = String(record.ownerEmail).trim().toLowerCase();
  const wf = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {}, evidence: {} }).value || {};
  const forms = Array.isArray(wf.forms) ? wf.forms : [];
  const subs = wf.submissions || {};
  for (const [entryKey, subVal] of Object.entries(subs)) {
    if (!subVal || !['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
    const idx = entryKey.lastIndexOf(':');
    if (idx === -1) continue;
    const formId = entryKey.slice(0, idx);
    const keyEmail = entryKey.slice(idx + 1).trim().toLowerCase();
    if (keyEmail !== ownerLower) continue;
    const matchedForm = forms.find((f) => String(f?.id) === formId);
    if (!matchedForm || matchedForm.renbangExplicitlyLocked) continue;
    if (findAttachedEvidenceByFileId(wf.evidence?.[entryKey], record.fileId)) {
      return true;
    }
  }
  return false;
}

function isEvidenceReadableByCoPic(record, caller) {
  if (!record?.ownerEmail || !record?.fileId || !caller?.email) return false;
  const callerPics = new Set(
    (Array.isArray(caller.picCodes) ? caller.picCodes : [])
      .map((c) => String(c || '').trim().toUpperCase())
      .filter(Boolean),
  );
  if (callerPics.size === 0) return false;
  const ownerLower = String(record.ownerEmail).trim().toLowerCase();
  const wf = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {}, evidence: {} }).value || {};
  const forms = Array.isArray(wf.forms) ? wf.forms : [];
  const subs = wf.submissions || {};
  for (const [entryKey, subVal] of Object.entries(subs)) {
    if (!subVal || !['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
    const idx = entryKey.lastIndexOf(':');
    if (idx === -1) continue;
    const formId = entryKey.slice(0, idx);
    const keyEmail = entryKey.slice(idx + 1).trim().toLowerCase();
    if (keyEmail !== ownerLower) continue;
    const matchedForm = forms.find((f) => String(f?.id) === formId);
    if (!matchedForm || matchedForm.renbangExplicitlyLocked) continue;
    const attachedEv = findAttachedEvidenceByFileId(wf.evidence?.[entryKey], record.fileId);
    if (!attachedEv) continue;
    const targetIndId = String(attachedEv.indicatorId || attachedEv.itemId || record.indicatorId || '');
    if (!targetIndId) continue;
    const allItems = (matchedForm.sections || []).flatMap((sec) => sec.items || []);
    const targetItem = allItems.find((it) => String(it?.id || '') === targetIndId);
    if (!targetItem) continue;
    const primaryPic = String(targetItem.primaryPic || (Array.isArray(targetItem.pics) ? targetItem.pics[0] : '') || '').trim().toUpperCase();
    const coPicsList = Array.isArray(targetItem.coPics) && targetItem.coPics.length > 0
      ? targetItem.coPics
      : (Array.isArray(targetItem.pics) ? targetItem.pics.slice(1) : []);
    if (coPicsList.some((p) => {
      const code = String(p || '').trim().toUpperCase();
      return code && code !== primaryPic && callerPics.has(code);
    })) {
      return true;
    }
  }
  return false;
}

function enforceAndMigrateEvidenceFilesInWorkflow(workflow, caller, ip) {
  if (!workflow || typeof workflow !== 'object' || !workflow.evidence || typeof workflow.evidence !== 'object') {
    return workflow;
  }
  const forms = Array.isArray(workflow.forms) ? workflow.forms : [];
  const formPeriodById = new Map(forms.map((f) => [String(f?.id || ''), String(f?.period || '2026')]));
  const callerLower = String(caller?.email || '').trim().toLowerCase();
  const isSuperadmin = caller?.role === 'superadmin_prp';

  let mutated = false;
  const nextEvidence = {};

  for (const [entryKey, rawList] of Object.entries(workflow.evidence)) {
    if (!Array.isArray(rawList)) {
      nextEvidence[entryKey] = rawList;
      continue;
    }
    const colonIdx = entryKey.lastIndexOf(':');
    const formId = colonIdx === -1 ? '' : entryKey.slice(0, colonIdx);
    const ownerEmail = (colonIdx === -1 ? callerLower : entryKey.slice(colonIdx + 1)).trim().toLowerCase();

    // Non-superadmin hanya diperiksa & dimigrasi pada entri bukti miliknya sendiri;
    // entri milik unit lain sudah dipastikan tidak berubah oleh validateAndMergeKpiWorkflowForUnit.
    if (!isSuperadmin && ownerEmail !== callerLower) {
      nextEvidence[entryKey] = rawList;
      continue;
    }

    const period = formPeriodById.get(formId) || forms[forms.length - 1]?.period || '2026';
    const unitCode = resolveUnitCodeForEmail(ownerEmail, 'UNIT');

    const processedList = rawList.map((ev) => {
      if (!ev || typeof ev !== 'object') return ev;

      // Cegah pencurian/penautan fileId atau fileUrl milik unit lain oleh non-superadmin
      const embeddedFileId = extractEvidenceFileIdFromUrl(ev.fileUrl) || extractEvidenceFileIdFromUrl(ev.url);
      const referencedFileIds = [...new Set([String(ev.fileId || '').trim(), embeddedFileId].filter(Boolean))];
      if (referencedFileIds.length > 0 && !isSuperadmin) {
        for (const refId of referencedFileIds) {
          const rec = getEvidenceFileById(refId);
          if (!rec || rec.deletedAt || String(rec.ownerEmail || '').toLowerCase() !== callerLower) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan penautan berkas bukti lintas unit (${refId.slice(0, 48)}) oleh ${callerLower} ditolak.`,
              callerLower,
              ip,
            );
            throw Object.assign(
              new Error('Pelanggaran keamanan: Berkas bukti yang ditautkan bukan milik akun unit Anda.'),
              { status: 403 },
            );
          }
        }
      }

      // Tolak payload fileDataUrl inline & dataUrl selain dokumen PDF/PNG/JPEG/WEBP yang sah
      if (typeof ev.fileDataUrl === 'string' && ev.fileDataUrl.trim()) {
        throw Object.assign(
          new Error('Format unggahan berkas inline (fileDataUrl) tidak diizinkan.'),
          { status: 400 },
        );
      }

      if (ev.fileId) {
        if ((typeof ev.dataUrl === 'string' && ev.dataUrl.trim()) || Object.prototype.hasOwnProperty.call(ev, 'fileDataUrl')) {
          const { fileDataUrl: _dropLegacy, ...cleanLinked } = ev;
          mutated = true;
          return { ...cleanLinked, dataUrl: '' };
        }
        return ev;
      }

      if (typeof ev.dataUrl === 'string' && ev.dataUrl.trim()) {
        const trimmedDataUrl = ev.dataUrl.trim();
        if (!/^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(trimmedDataUrl)) {
          throw Object.assign(
            new Error('Format dataUrl berkas bukti tidak valid. Hanya dokumen PDF, PNG, JPG, atau WEBP yang diizinkan.'),
            { status: 400 },
          );
        }
        const saved = saveEvidenceBinaryToDisk({
          dataUrl: trimmedDataUrl,
          fileName: ev.fileName || `${ev.indicatorId || 'bukti'}.bin`,
          period,
          unitCode,
          ownerEmail: ownerEmail || callerLower,
          indicatorId: ev.indicatorId || 'UMUM',
          uploadedBy: callerLower,
          ip,
        });
        // Sinkronkan berkas hasil migrasi base64 ke penyimpanan blob remote agar instansi serverless lain dapat membacanya
        syncEvidenceFileToRemote(saved).catch(() => undefined);
        mutated = true;
        const { fileDataUrl: _dropLegacy, ...cleanEv } = ev;
        return {
          ...cleanEv,
          kind: 'file',
          fileId: saved.fileId,
          fileUrl: saved.fileUrl,
          folderPath: saved.folderPath,
          sha256: saved.sha256Hash,
          mimeType: saved.mimeType,
          fileSize: saved.fileSize,
          storageMode: 'server-file',
          dataUrl: '',
        };
      }

      return ev;
    });

    nextEvidence[entryKey] = processedList;
  }

  return mutated ? { ...workflow, evidence: nextEvidence } : workflow;
}

function enrichSingleEvidenceWithSignedUrl(ev, { reqOrigin = '', caller = null, period = '2026', ownerEmail = '', indicatorId = 'UMUM', ip = '127.0.0.1' } = {}) {
  if (!ev || typeof ev !== 'object') return ev;
  const scopeRole = caller?.role || 'report';

  if (ev.fileId) {
    const rec = getEvidenceFileById(String(ev.fileId));
    if (rec && !rec.deletedAt) {
      const canSign = caller?.role === 'superadmin_prp'
        || String(rec.ownerEmail || '').toLowerCase() === String(caller?.email || '').toLowerCase()
        || (caller?.role === 'spi' && isEvidenceOwnerApprovedForSpi(rec));
      const folderPath = rec.relativePath.split('/').slice(0, -1).join('/');
      const signedUrl = canSign && reqOrigin
        ? buildSignedEvidenceUrl(reqOrigin, rec, scopeRole)
        : '';
      return {
        ...ev,
        fileName: ev.fileName || rec.originalName,
        mimeType: ev.mimeType || rec.mimeType,
        fileSize: ev.fileSize || rec.fileSize,
        fileUrl: `/api/v1/evidence/file/${rec.fileId}`,
        folderPath,
        sha256: rec.sha256Hash,
        signedUrl,
        dataUrl: '',
      };
    }
  }

  // Migrasi fallback otomatis bila ada bukti legacy Base64 yang belum pernah disimpan ke disk
  if (!ev.fileId && typeof ev.dataUrl === 'string' && /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(ev.dataUrl.trim())) {
    try {
      const resolvedOwner = String(ownerEmail || ev.owner || caller?.email || '').trim().toLowerCase();
      const saved = saveEvidenceBinaryToDisk({
        dataUrl: ev.dataUrl,
        fileName: ev.fileName || `${indicatorId || 'bukti'}.bin`,
        period,
        unitCode: resolveUnitCodeForEmail(resolvedOwner, 'UNIT'),
        ownerEmail: resolvedOwner,
        indicatorId: ev.indicatorId || indicatorId || 'UMUM',
        uploadedBy: caller?.email || 'system',
        ip,
      });
      const signedUrl = reqOrigin ? buildSignedEvidenceUrl(reqOrigin, saved, scopeRole) : '';
      return {
        ...ev,
        fileId: saved.fileId,
        fileUrl: saved.fileUrl,
        folderPath: saved.folderPath,
        sha256: saved.sha256Hash,
        mimeType: saved.mimeType,
        fileSize: saved.fileSize,
        signedUrl,
        dataUrl: '',
      };
    } catch {
      return { ...ev, dataUrl: '' };
    }
  }

  const { dataUrl: _omitDataUrl, ...rest } = ev;
  return rest;
}

function enrichReportRowsWithServerEvidence(customRows, serverRows, ctx) {
  const serverByCode = new Map();
  const serverByCoord = new Map();
  (Array.isArray(serverRows) ? serverRows : []).forEach((sRow) => {
    if (sRow?.code) serverByCode.set(String(sRow.code), sRow);
    if (sRow?.excelCoord) serverByCoord.set(String(sRow.excelCoord), sRow);
  });

  return (Array.isArray(customRows) ? customRows : []).map((row) => {
    const matchedServer = serverByCode.get(String(row?.code || ''))
      || serverByCoord.get(String(row?.excelCoord || ''))
      || null;
    const rawEvidences = Array.isArray(row?.evidences) ? row.evidences : [];
    const serverEvs = Array.isArray(matchedServer?.evidences) ? matchedServer.evidences : [];
    const serverEvById = new Map(serverEvs.filter((e) => e?.id).map((e) => [String(e.id), e]));

    const sourceList = rawEvidences.length > 0 ? rawEvidences : serverEvs;
    const enriched = sourceList.map((ev) => {
      const serverMatch = ev?.id ? serverEvById.get(String(ev.id)) : null;
      const mergedEv = serverMatch
        ? {
            ...ev,
            fileId: ev.fileId || serverMatch.fileId,
            fileUrl: ev.fileUrl || serverMatch.fileUrl,
            folderPath: ev.folderPath || serverMatch.folderPath,
            signedUrl: ev.signedUrl || serverMatch.signedUrl,
            mimeType: ev.mimeType || serverMatch.mimeType,
          }
        : ev;
      if (mergedEv.signedUrl) return mergedEv;
      return enrichSingleEvidenceWithSignedUrl(mergedEv, {
        ...ctx,
        ownerEmail: mergedEv.owner || '',
        indicatorId: mergedEv.indicatorId || row?.code || 'UMUM',
      });
    });

    return {
      ...row,
      ...(matchedServer ? {
        adminValidated: Boolean(matchedServer.adminValidated),
        spiStatusCode: matchedServer.spiStatusCode || row.spiStatusCode,
        spiStatusLabel: matchedServer.spiStatusLabel || row.spiStatusLabel,
        spiAuditNote: matchedServer.spiAuditNote ?? row.spiAuditNote ?? '',
      } : {}),
      evidences: enriched,
    };
  });
}

export function resolveKpiFormForRequest(
  forms = [],
  { formId = '', period = '', activeFormId = '', periodsList = [], allowEmptyFormsFallback = false } = {},
) {
  const list = Array.isArray(forms) ? forms.filter(Boolean) : [];
  const reqFormId = String(formId || '').trim();
  const reqPeriod = String(period || '').trim();
  const reqPeriodLower = reqPeriod.toLowerCase();
  const reqPeriodCore = stripPeriodDisplayPrefix(reqPeriodLower);
  const periods = Array.isArray(periodsList) ? periodsList.filter(Boolean) : [];

  const matchedPeriodEntries = reqPeriod
    ? periods.filter((p) => {
        const pId = String(p?.id || '').trim().toLowerCase();
        const pLabel = String(p?.label || '').trim().toLowerCase();
        const pCore = stripPeriodDisplayPrefix(pLabel);
        return (pId && pId === reqPeriodLower)
          || (pLabel && pLabel === reqPeriodLower)
          || (reqPeriodCore && pCore && pCore === reqPeriodCore);
      })
    : [];

  const formMatchesExactToken = (f, tokenLower) => [f?.id, f?.periodId, f?.period, f?.periodLabel]
    .some((v) => String(v || '').trim().toLowerCase() === tokenLower);

  const formMatchesPeriod = (f) => {
    if (!reqPeriod) return true;
    if (formMatchesExactToken(f, reqPeriodLower)) return true;
    if (reqPeriodCore) {
      const formCoreMatch = [f?.periodLabel, f?.period]
        .some((v) => stripPeriodDisplayPrefix(v) === reqPeriodCore);
      if (formCoreMatch) return true;
    }
    if (doesServerFormMatchPeriodObj(f, { id: reqPeriod, label: reqPeriod })) return true;
    if (matchedPeriodEntries.some((p) => doesServerFormMatchPeriodObj(f, p))) return true;
    return false;
  };

  if (list.length === 0) {
    if (allowEmptyFormsFallback && !reqFormId && !reqPeriod) return null;
    if (allowEmptyFormsFallback && !reqFormId && matchedPeriodEntries.length > 0) return null;
    throw Object.assign(
      new Error(reqPeriod ? `Formulir KPI untuk periode "${reqPeriod}" tidak ditemukan.` : 'Formulir periode KPI tidak ditemukan.'),
      { status: 404 },
    );
  }

  if (!reqFormId && !reqPeriod) {
    if (activeFormId) {
      const activeMatch = list.find((f) => String(f.id) === String(activeFormId));
      if (activeMatch) return activeMatch;
    }
    const activePeriod = periods.find((p) => String(p?.status || '') === 'Active');
    if (activePeriod) {
      const activePeriodForm = list.find((f) => doesServerFormMatchPeriodObj(f, activePeriod));
      if (activePeriodForm) return activePeriodForm;
    }
    return list[list.length - 1];
  }

  if (reqFormId) {
    const byId = list.find((f) => String(f.id) === reqFormId);
    if (!byId) {
      throw Object.assign(new Error(`Formulir KPI "${reqFormId}" tidak ditemukan.`), { status: 404 });
    }
    if (reqPeriod && !formMatchesPeriod(byId)) {
      throw Object.assign(
        new Error(`Kombinasi formId "${reqFormId}" dan periode "${reqPeriod}" tidak konsisten.`),
        { status: 404 },
      );
    }
    return byId;
  }

  const matches = list.filter(formMatchesPeriod);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const exactMatches = matches.filter((f) => formMatchesExactToken(f, reqPeriodLower));
    if (exactMatches.length === 1) return exactMatches[0];
    if (activeFormId) {
      const activeAmongMatches = matches.find((f) => String(f.id) === String(activeFormId));
      if (activeAmongMatches) return activeAmongMatches;
    }
    throw Object.assign(
      new Error(`Periode "${reqPeriod}" cocok dengan lebih dari satu formulir KPI (${matches.length}). Sertakan formId secara eksplisit.`),
      { status: 409 },
    );
  }
  throw Object.assign(
    new Error(`Formulir KPI untuk periode "${reqPeriod}" tidak ditemukan.`),
    { status: 404 },
  );
}

function buildServerKpiReportPayload(caller, params = {}, reqOrigin = '', ip = '127.0.0.1') {
  const rawWorkflow = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {}, evidence: {}, drafts: {} }).value || {};
  const allRegisteredPeriods = readKvStore('prp_periods', []).value;
  const filteredWorkflow = filterKpiWorkflowForCaller(rawWorkflow, caller, allRegisteredPeriods);
  const forms = Array.isArray(filteredWorkflow?.forms) ? filteredWorkflow.forms : [];
  const requestedFormId = String(params.formId || '').trim();
  const requestedPeriod = String(params.period || '').trim();
  const targetForm = resolveKpiFormForRequest(forms, {
    formId: requestedFormId,
    period: requestedPeriod,
    activeFormId: filteredWorkflow?.activeFormId || '',
    periodsList: allRegisteredPeriods,
    allowEmptyFormsFallback: true,
  });

  const publishedCfg = readKvStore('prp_kpi_config', null).value;
  const sections = normalizeKpiSections(
    targetForm?.sections?.length
      ? targetForm.sections
      : (publishedCfg?.sections?.length ? publishedCfg.sections : KPI_SECTIONS_CONFIG),
  );
  const rowMap = computeKpiExcelRowMap(sections);

  const requestedUnitEmail = params.unitEmail ? String(params.unitEmail).trim().toLowerCase() : '';
  const isOwnSpiScope = caller.role === 'spi' && String(params.scope || '').toLowerCase() === 'own';
  const confirmedOnly = Boolean(params.confirmedOnly);
  const targetUnitAccount = caller.role === 'superadmin_prp' && requestedUnitEmail
    ? findUserByEmail(requestedUnitEmail)
    : null;

  // Gabungkan nilai, catatan, dan bukti sesuai hak akses pemanggil
  const mergedValues = { ...(targetForm?.sharedValues || {}) };
  const mergedNotes = {};
  const evidenceByItem = {};
  let approvalStatus = 'Rekapitulasi Sistem';

  if (targetForm) {
    const prefix = `${targetForm.id}:`;
    if (caller.role === 'kpi_only' || caller.role === 'dual' || isOwnSpiScope) {
      const ownKey = `${prefix}${caller.email.toLowerCase()}`;
      const sub = filteredWorkflow.submissions?.[ownKey];
      const draft = filteredWorkflow.drafts?.[ownKey];
      const isApproved = Boolean(sub && ['APPROVED', 'LOCKED'].includes(sub.status));
      const isEditableRevisionOrDraft = !sub || ['DRAFT', 'NEEDS_REVISION', 'REJECTED'].includes(sub.status);
      const hasDraftValues = Boolean(draft?.values && Object.keys(draft.values).length > 0);
      const hasDraftNotes = Boolean(draft?.notes && Object.keys(draft.notes).length > 0);

      if (!confirmedOnly || isApproved) {
        const srcVals = (!confirmedOnly && isEditableRevisionOrDraft && hasDraftValues)
          ? { ...(sub?.values || {}), ...(draft?.values || {}) }
          : (sub?.values || draft?.values || {});
        const srcNotes = (!confirmedOnly && isEditableRevisionOrDraft && hasDraftNotes)
          ? { ...(sub?.notes || {}), ...(draft?.notes || {}) }
          : (sub?.notes || draft?.notes || {});
        Object.assign(mergedValues, srcVals);
        Object.assign(mergedNotes, srcNotes);
        (filteredWorkflow.evidence?.[ownKey] || []).forEach((ev) => {
          const iId = ev.indicatorId || ev.itemId;
          if (!iId) return;
          if (!evidenceByItem[iId]) evidenceByItem[iId] = [];
          evidenceByItem[iId].push(ev);
        });
      }
      const hasAnyDraftOrEv = hasDraftValues || hasDraftNotes || ((filteredWorkflow.evidence?.[ownKey] || []).length > 0);
      const callerHasPrimaryIndicators = (targetForm.sections || []).some((sec) => (
        (sec.items || []).some((item) => canCallerEditKpiRow(item, caller))
      ));
      approvalStatus = sub?.status === 'LOCKED'
        ? 'Dikunci Final'
        : isApproved
          ? 'Disahkan Admin'
          : confirmedOnly
            ? 'Hanya Data Disahkan Admin'
            : sub?.status === 'SUBMITTED'
              ? 'Menunggu Pengesahan Admin'
              : sub?.status === 'NEEDS_REVISION' || sub?.status === 'REJECTED'
                ? 'Perlu Revisi'
                : hasAnyDraftOrEv
                  ? 'Belum Mengirim (Draft)'
                  : !callerHasPrimaryIndicators
                    ? 'Unit Co-PIC (Kolaborasi)'
                    : 'Belum Mengirim';
    } else if (caller.role === 'superadmin_prp' && requestedUnitEmail) {
      // Ekspor satu unit oleh Admin (menyertakan nilai disahkan lintas-unit untuk rumus Co-PIC, lalu draf/submission unit terkait)
      for (const [entryKey, subVal] of Object.entries(filteredWorkflow.submissions || {})) {
        if (!entryKey.startsWith(prefix) || !subVal) continue;
        if (['APPROVED', 'LOCKED'].includes(subVal.status)) {
          Object.assign(mergedValues, subVal.values || {});
        }
      }
      const unitKey = `${prefix}${requestedUnitEmail}`;
      const sub = filteredWorkflow.submissions?.[unitKey];
      const draft = filteredWorkflow.drafts?.[unitKey];
      const isApproved = Boolean(sub && ['APPROVED', 'LOCKED'].includes(sub.status));
      const isEditableRevisionOrDraft = !sub || ['DRAFT', 'NEEDS_REVISION', 'REJECTED'].includes(sub.status);
      const hasDraftValues = Boolean(draft?.values && Object.keys(draft.values).length > 0);
      const hasDraftNotes = Boolean(draft?.notes && Object.keys(draft.notes).length > 0);

      if (!confirmedOnly || isApproved) {
        const unitVals = sub
          ? ((!confirmedOnly && isEditableRevisionOrDraft && hasDraftValues)
              ? { ...(sub.values || {}), ...(draft?.values || {}) }
              : (sub.values || {}))
          : (draft?.values || {});
        const unitNotes = sub
          ? ((!confirmedOnly && isEditableRevisionOrDraft && hasDraftNotes)
              ? { ...(sub.notes || {}), ...(draft?.notes || {}) }
              : (sub.notes || {}))
          : (draft?.notes || {});
        Object.assign(mergedValues, unitVals);
        Object.assign(mergedNotes, unitNotes);
        (filteredWorkflow.evidence?.[unitKey] || []).forEach((ev) => {
          const iId = ev.indicatorId || ev.itemId;
          if (!iId) return;
          if (!evidenceByItem[iId]) evidenceByItem[iId] = [];
          evidenceByItem[iId].push(ev);
        });
      }
      const hasAnyUnitDraft = hasDraftValues || hasDraftNotes || ((filteredWorkflow.evidence?.[unitKey] || []).length > 0);
      const unitHasPrimaryIndicators = targetUnitAccount
        ? (targetForm.sections || []).some((sec) => (sec.items || []).some((item) => canCallerEditKpiRow(item, targetUnitAccount)))
        : true;
      approvalStatus = sub?.status === 'LOCKED'
        ? 'Dikunci Final'
        : isApproved
          ? 'Disahkan Admin'
          : sub?.status === 'SUBMITTED'
            ? 'Menunggu Pengesahan Admin'
            : sub?.status === 'NEEDS_REVISION' || sub?.status === 'REJECTED'
              ? 'Perlu Revisi'
              : hasAnyUnitDraft
                ? 'Belum Mengirim (Draft)'
                : !unitHasPrimaryIndicators
                  ? 'Unit Co-PIC (Kolaborasi)'
                  : 'Belum Mengirim';
    } else {
      // Rekapitulasi penuh Admin atau Rekapitulasi SPI (termasuk baris KPI SPI yang telah APPROVED/LOCKED)
      const requireApprovedOnly = caller.role === 'spi' || confirmedOnly;
      const formUnitsMap = new Map(
        (targetForm.units || []).map((u) => [String(u?.email || '').trim().toLowerCase(), u]),
      );
      for (const [entryKey, subVal] of Object.entries(filteredWorkflow.submissions || {})) {
        if (!entryKey.startsWith(prefix) || !subVal) continue;
        if (requireApprovedOnly && !['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
        const subEmail = entryKey.slice(prefix.length).trim().toLowerCase();
        const subAccount = findUserByEmail(subEmail);
        const subUnitMeta = formUnitsMap.get(subEmail);
        const subPics = Array.isArray(subAccount?.picCodes) && subAccount.picCodes.length > 0
          ? subAccount.picCodes
          : (Array.isArray(subUnitMeta?.picCodes) && subUnitMeta.picCodes.length > 0
            ? subUnitMeta.picCodes
            : (Array.isArray(subVal.picCodes) ? subVal.picCodes : []));
        const subRole = subAccount?.role || (subEmail === 'spi@itpln.ac.id' ? 'spi' : 'kpi_only');
        const enforcePicScope = subPics.length > 0 && subRole !== 'superadmin_prp';
        const ownerEditableSubKeys = new Set();
        const ownerEditableItemIds = new Set();
        if (enforcePicScope) {
          const ownerCandidate = { email: subEmail, role: subRole, status: 'Aktif', picCodes: subPics };
          (targetForm.sections || []).forEach((sec) => {
            (sec.items || []).forEach((item) => {
              if (canCallerEditKpiRow(item, ownerCandidate)) {
                ownerEditableItemIds.add(item.id);
                (item.subrows || []).forEach((sr) => ownerEditableSubKeys.add(sr.key));
              }
            });
          });
        }
        for (const [k, v] of Object.entries(subVal.values || {})) {
          if (String(v ?? '').trim() === '') continue;
          if (enforcePicScope && !ownerEditableSubKeys.has(k)) continue;
          mergedValues[k] = v;
        }
        for (const [itemId, noteText] of Object.entries(subVal.notes || {})) {
          if (String(noteText ?? '').trim() === '') continue;
          if (enforcePicScope && !ownerEditableItemIds.has(itemId)) continue;
          mergedNotes[itemId] = noteText;
        }
      }
      if (caller.role === 'superadmin_prp' && !requestedUnitEmail && filteredWorkflow.adminOverrides?.[targetForm.id]?.values) {
        Object.assign(mergedValues, filteredWorkflow.adminOverrides[targetForm.id].values);
      }
      for (const [entryKey, evArr] of Object.entries(filteredWorkflow.evidence || {})) {
        if (!entryKey.startsWith(prefix) || !Array.isArray(evArr)) continue;
        const subVal = filteredWorkflow.submissions?.[entryKey];
        if (requireApprovedOnly && (!subVal || !['APPROVED', 'LOCKED'].includes(subVal.status))) continue;
        evArr.forEach((ev) => {
          const iId = ev.indicatorId || ev.itemId;
          if (!iId) return;
          if (!evidenceByItem[iId]) evidenceByItem[iId] = [];
          evidenceByItem[iId].push(ev);
        });
      }
      approvalStatus = caller.role === 'spi' || confirmedOnly
        ? 'Hanya Data Unit Disahkan Admin'
        : 'Konsolidasi Admin';
    }
  }

  let positiveScore = 0;
  let penaltyScore = 0;
  let filledIndicatorCount = 0;
  let ratioSum = 0;
  const reportRows = [];
  const filterPicsSet = (caller.role === 'kpi_only' || caller.role === 'dual' || isOwnSpiScope)
    ? new Set((caller.picCodes || []).map((c) => String(c).toUpperCase()))
    : (targetUnitAccount?.picCodes?.length
        ? new Set(targetUnitAccount.picCodes.map((c) => String(c).toUpperCase()))
        : null);

  const canIncludeSpiStatus = ['superadmin_prp', 'spi'].includes(caller.role);
  const approvedPicCodesSet = new Set();
  if (targetForm?.id) {
    const formPrefix = `${targetForm.id}:`;
    for (const [entryKey, subVal] of Object.entries(filteredWorkflow.submissions || {})) {
      if (!entryKey.startsWith(formPrefix) || !subVal) continue;
      if (!['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
      const subEmail = entryKey.slice(formPrefix.length).trim().toLowerCase();
      const subAccount = findUserByEmail(subEmail);
      const authoritativePics = Array.isArray(subAccount?.picCodes) && subAccount.picCodes.length > 0
        ? subAccount.picCodes
        : (Array.isArray(subVal.picCodes) ? subVal.picCodes : []);
      authoritativePics.forEach((code) => {
        if (code) approvedPicCodesSet.add(String(code).trim().toUpperCase());
      });
    }
  }
  const spiAuditStore = canIncludeSpiStatus ? readSpiAuditRecords() : { byForm: {} };
  const spiItemsMap = {};
  if (canIncludeSpiStatus) {
    const allSpiFormRecs = Object.values(spiAuditStore?.byForm || {});
    const targetPeriodTokens = new Set(
      [
        targetForm?.period,
        targetForm?.periodId,
        targetForm?.periodLabel,
        requestedPeriod,
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const matchingPeriodRecs = allSpiFormRecs
      .filter((r) => {
        if (!r || typeof r !== 'object') return false;
        if (targetForm?.id && String(r.formId || '') === String(targetForm.id)) return false;
        const rPeriod = String(r.period || '').trim().toLowerCase();
        return Boolean(rPeriod && targetPeriodTokens.has(rPeriod));
      })
      .sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')));
    matchingPeriodRecs.forEach((rec) => {
      if (rec?.items && typeof rec.items === 'object') {
        Object.assign(spiItemsMap, rec.items);
      }
    });
    const directRec = targetForm?.id ? spiAuditStore?.byForm?.[targetForm.id] : null;
    if (directRec?.items && typeof directRec.items === 'object') {
      Object.assign(spiItemsMap, directRec.items);
    }
  }
  const SPI_STATUS_LABELS = {
    BELUM_DIPERIKSA: 'Belum Diperiksa',
    SESUAI_BUKTI: 'Sesuai Bukti',
    PERLU_KLARIFIKASI: 'Perlu Klarifikasi',
    TEMUAN_AUDIT: 'Temuan Audit',
    MENUNGGU_ADMIN: 'Menunggu Admin',
  };

  sections.forEach((sec) => {
    (sec.items || []).forEach((item) => {
      if (filterPicsSet && filterPicsSet.size > 0) {
        const { primaryPic, coPics } = resolveItemPicRoles(item);
        const isAssigned = filterPicsSet.has(String(primaryPic || '').toUpperCase())
          || coPics.some((cp) => filterPicsSet.has(String(cp || '').toUpperCase()));
        if (!isAssigned) return;
      }
      const computed = computeKpiItem(item, mergedValues, Boolean(sec.isPenaltySection), sections);
      const { primaryPic, displayLabel } = resolveItemPicRoles(item);
      const rowInfo = rowMap.itemRowInfo.get(item.id);
      const startRow = rowInfo?.startRow || 3;
      const parsedSubs = computed.parsedSubs || [];
      const hasFilled = parsedSubs.some((sr) => sr.isFilled) && computed.ratioPercent !== null && Number.isFinite(computed.ratioPercent);
      const labelCap = parsedSubs.length > 1 ? 16 : 24;
      const realisasiSummary = parsedSubs
        .map((sr, idx) => {
          const rCoord = `E${(rowInfo?.subRows?.[idx] ?? (startRow + idx))}`;
          const vTxt = !sr.isFilled ? '-' : (sr.isTextInput ? String(sr.raw) : fmtOrRaw(sr));
          const shortLbl = shortenSubrowLabel(sr.label || sr.key, labelCap);
          return shortLbl ? `[${rCoord}] ${vTxt} (${shortLbl})` : `[${rCoord}] ${vTxt}`;
        })
        .join(' | ');
      const unitSuffix = item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : '';
      const score = hasFilled ? (computed.weightedScore || 0) : 0;
      if (hasFilled) {
        filledIndicatorCount += 1;
        ratioSum += Number(computed.ratioPercent) || 0;
      }
      if (sec.isPenaltySection) penaltyScore += score;
      else positiveScore += score;

      const enrichedEvidences = (evidenceByItem[item.id] || []).map((ev) => enrichSingleEvidenceWithSignedUrl(ev, {
        reqOrigin,
        caller,
        period: targetForm?.period || requestedPeriod,
        ownerEmail: ev.owner || requestedUnitEmail || caller.email,
        indicatorId: item.id,
        ip,
      }));

      const spiItemAudit = canIncludeSpiStatus ? (spiItemsMap[item.id] || null) : null;
      const rawSpiCode = String(spiItemAudit?.verificationStatus || '').trim().toUpperCase();
      const adminValidated = Boolean(
        hasFilled
        && (confirmedOnly || caller.role === 'spi' || (primaryPic && approvedPicCodesSet.has(String(primaryPic).trim().toUpperCase()))),
      );
      const spiStatusCode = rawSpiCode && SPI_STATUS_LABELS[rawSpiCode]
        ? rawSpiCode
        : (hasFilled ? 'BELUM_DIPERIKSA' : 'MENUNGGU_ADMIN');
      const spiStatusLabel = SPI_STATUS_LABELS[spiStatusCode] || 'Belum Diperiksa';

      reportRows.push({
        excelCoord: `E${startRow}`,
        sectionCode: sec.code,
        sectionTitle: sec.title,
        code: `${sec.code}.${item.no}`,
        indikator: item.indikator,
        primaryPic,
        picLabel: displayLabel,
        bobot: item.bobot,
        targetNum: item.targetNum,
        targetLabel: `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${unitSuffix}`,
        realisasiSummary,
        ratioPercent: hasFilled ? computed.ratioPercent : null,
        weightedScore: score,
        note: mergedNotes[item.id] || '',
        adminValidated,
        spiStatusCode,
        spiStatusLabel,
        spiAuditNote: String(spiItemAudit?.auditNote || '').trim(),
        hideExcelNo: Boolean(item.hideExcelNo),
        hideIndikatorCell: Boolean(item.hideIndikatorCell),
        mergedUpCols: Array.isArray(item.mergedUpCols) ? item.mergedUpCols : [],
        evidences: enrichedEvidences,
      });
    });
  });

  const institutionMaxScore = computeKpiMaxPositiveScore(sections);
  const scopePositiveWeight = Number(
    reportRows
      .reduce((acc, r) => acc + (Number(r.bobot) > 0 ? Number(r.bobot) : 0), 0)
      .toFixed(2),
  );
  const maxPositiveScore = filterPicsSet && filterPicsSet.size > 0 && scopePositiveWeight > 0
    ? scopePositiveWeight
    : institutionMaxScore;
  const totalScore = Number(clampInstitutionTotalScore(positiveScore + penaltyScore, Math.max(institutionMaxScore, maxPositiveScore)).toFixed(2));
  const totalIndicatorCount = reportRows.length;
  const avgRatioPercent = filledIndicatorCount > 0 ? Number((ratioSum / filledIndicatorCount).toFixed(2)) : null;
  const defaultScopeLabel = isOwnSpiScope
    ? 'KPI Mandiri Unit SPI'
    : caller.role === 'spi'
      ? 'Seluruh Unit Disahkan Admin'
      : caller.role === 'superadmin_prp'
        ? (targetUnitAccount?.unit || targetUnitAccount?.name || requestedUnitEmail || 'Seluruh Unit Kerja ITPLN')
        : (caller.unit || caller.name || caller.email);

  const sysCfgForReport = readKvStore('prp_system_config', {}).value || {};
  const institutionName = String(sysCfgForReport.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN';
  const printNow = new Date();
  const printedDate = printNow.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
  const printedTime = `${printNow.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jakarta',
  }).replace(/:/g, '.')} WIB`;
  const callerRoleTag = caller.role === 'superadmin_prp'
    ? 'Admin'
    : caller.role === 'spi'
      ? 'SPI'
      : caller.role === 'pimpinan'
        ? (caller.shortName || 'Pimpinan')
        : (caller.shortName || caller.picCodes?.[0] || caller.role.toUpperCase());
  const printedBy = `${caller.name || caller.email} (${callerRoleTag})`;

  const matchedPeriodEntry = Array.isArray(allRegisteredPeriods)
    ? allRegisteredPeriods.find((p) => (
      (targetForm && doesServerFormMatchPeriodObj(targetForm, p))
      || (requestedPeriod && String(p?.id || '').trim().toLowerCase() === requestedPeriod.toLowerCase())
      || (requestedPeriod && String(p?.label || '').trim().toLowerCase() === requestedPeriod.toLowerCase())
    ))
    : null;
  const isInternalPeriodToken = (v) => /^PER-[A-Z0-9]{5,}$/i.test(String(v || '').trim());
  const resolvedPeriodDisplay = (() => {
    const candidates = [
      matchedPeriodEntry?.label,
      targetForm?.periodLabel,
      targetForm?.period,
      matchedPeriodEntry?.id,
      requestedPeriod,
      '2026',
    ];
    for (const cand of candidates) {
      const clean = String(cand || '').trim();
      if (clean && !isInternalPeriodToken(clean)) {
        // Hindari ID numerik aneh (mis. 2092) bila label tahun akademik atau tahun form tersedia
        if (/^\d{4}$/.test(clean) && matchedPeriodEntry?.label && matchedPeriodEntry.label !== clean) {
          continue;
        }
        return clean;
      }
    }
    return String(targetForm?.period || requestedPeriod || '2026').trim();
  })();

  const sanitizeReportTitle = (rawTitle) => {
    const text = String(rawTitle || '').trim().slice(0, 160);
    if (!text) return '';
    // Jika judul menyisipkan ID internal periode (mis. "Periode 2092" atau "Periode PER-XXXX") yang tidak sesuai label aktif, luruskan ke label kanonis
    const rawIdsToReplace = new Set(
      [requestedPeriod, matchedPeriodEntry?.id, targetForm?.periodId]
        .map((v) => String(v || '').trim())
        .filter((v) => v && v.toLowerCase() !== resolvedPeriodDisplay.toLowerCase()),
    );
    let cleaned = text;
    for (const rawId of rawIdsToReplace) {
      const escaped = rawId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reWithPrefix = new RegExp(`Periode\\s+${escaped}\\b`, 'gi');
      if (reWithPrefix.test(cleaned)) {
        cleaned = cleaned.replace(
          reWithPrefix,
          /^periode\b/i.test(resolvedPeriodDisplay) ? resolvedPeriodDisplay : `Periode ${resolvedPeriodDisplay}`,
        );
      } else if (isInternalPeriodToken(rawId)) {
        cleaned = cleaned.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), resolvedPeriodDisplay);
      }
    }
    return cleaned.slice(0, 160);
  };

  return {
    institution: `${institutionName.toUpperCase()} - PERFORMA ITPLN`,
    title: (caller.role === 'superadmin_prp' && params.title)
      ? sanitizeReportTitle(params.title)
      : (caller.role === 'spi' && !isOwnSpiScope
          ? 'REKAPITULASI VERIFIKASI SPI - CAPAIAN KPI & EVIDEN DISAHKAN'
          : 'LAPORAN CAPAIAN KEY PERFORMANCE INDICATOR (KPI)'),
    period: resolvedPeriodDisplay,
    scopeLabel: (caller.role === 'superadmin_prp' && params.scopeLabel)
      ? String(params.scopeLabel).slice(0, 120)
      : defaultScopeLabel,
    generatedBy: printedBy,
    generatedAt: `${printedDate}, ${printedTime}`,
    printedBy,
    printedDate,
    printedTime,
    approvalStatus,
    totalScore,
    maxPositiveScore,
    institutionMaxScore,
    filledIndicatorCount,
    totalIndicatorCount,
    avgRatioPercent,
    columnHeaders: targetForm?.tableConfig?.columnHeaders || null,
    customMerges: targetForm?.tableConfig?.customMerges || [],
    rows: reportRows,
  };
}

function fmtOrRaw(sr) {
  return sr.num !== null && sr.num !== undefined ? formatIndonesianNumber(sr.num, 2) : String(sr.raw ?? '-');
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function safeDecodeURIComponent(raw) {
  try {
    return decodeURIComponent(String(raw ?? ''));
  } catch {
    throw Object.assign(new Error('Parameter URL tidak valid.'), { status: 400 });
  }
}

function readJsonBody(req, { timeoutMs = 15000 } = {}) {
  if (Object.prototype.hasOwnProperty.call(req, '_parsedJsonBody')) {
    return Promise.resolve(req._parsedJsonBody);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(Object.assign(new Error('Waktu tunggu pembacaan payload permintaan habis.'), { status: 408 }));
    }, Math.max(1000, Number(timeoutMs) || 15000));
    if (typeof timer.unref === 'function') timer.unref();
    const cleanup = () => clearTimeout(timer);

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        settled = true;
        cleanup();
        chunks.length = 0;
        reject(Object.assign(new Error('Ukuran payload melebihi batas maksimum keamanan (8 MB).'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (chunks.length === 0) {
        req._parsedJsonBody = {};
        resolve(req._parsedJsonBody);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        req._parsedJsonBody = sanitizePayload(parsed);
        resolve(req._parsedJsonBody);
      } catch {
        reject(Object.assign(new Error('Format JSON tidak valid.'), { status: 400 }));
      }
    });
    req.on('aborted', () => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      reject(Object.assign(new Error('Koneksi klien terputus sebelum payload selesai dikirim.'), { status: 400 }));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

function computeRemainingSessionTtlSec(expSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expNum = Number(expSec);
  if (Number.isFinite(expNum) && expNum > nowSec) {
    return Math.max(60, Math.min(172800, Math.ceil(expNum - nowSec) + 60));
  }
  return ACCESS_TOKEN_TTL_SECONDS;
}

async function hydrateRemoteSessionStatusForRequest(req, urlObj) {
  if (!isRemotePersistenceEnabled()) return;
  const token = extractTokenFromRequest(req, urlObj);
  if (!token) return;
  const claims = verifyAccessToken(token);
  if (!claims?.jti) return;
  const remoteRevoked = await isRemoteSessionRevoked(claims.jti);
  if (remoteRevoked === true) {
    req._remoteSessionRevokedJti = claims.jti;
    revokeSessionRecord(claims.jti, {
      email: claims.sub,
      role: claims.role,
      expiresAt: claims.exp,
    });
    return;
  }
  const localStatus = getSessionRecordStatus(claims.jti);
  if (localStatus === 'missing') {
    const hbAlive = await isRemoteSessionHeartbeatAlive(claims.jti);
    if (hbAlive === true) {
      req._remoteSessionHeartbeatVerifiedJti = claims.jti;
    }
  }
}

function resolveAuthenticatedUser(req, urlObj, { allowQueryToken = false } = {}) {
  const token = extractTokenFromRequest(req, urlObj, { allowQueryToken });
  if (!token) return null;
  const claims = verifyAccessToken(token);
  if (!claims) return null;
  if (req?._remoteSessionRevokedJti && req._remoteSessionRevokedJti === claims.jti) {
    return null;
  }
  const sessStatus = getSessionRecordStatus(claims.jti);
  if (sessStatus !== 'active') {
    const allowHeartbeatFallback = sessStatus === 'missing'
      && req?._remoteSessionHeartbeatVerifiedJti === claims.jti;
    if (!allowHeartbeatFallback) return null;
  }
  const dbUser = findUserByEmail(claims.sub);
  if (!dbUser || dbUser.status === 'Nonaktif') return null;
  if (dbUser.passwordUpdatedAt > 0 && Number(claims.iat || 0) < dbUser.passwordUpdatedAt) {
    // Jika kata sandi telah diubah/direset, hanya izinkan jti yang secara eksplisit tercatat masih aktif
    // (sesi pembuat perubahan sandi sendiri); tolak seluruh token lama/tidak tercatat.
    const activeSessions = listActiveSessionsForEmail(dbUser.email);
    const jtiStillRecordedActive = activeSessions.some((s) => s.jti === claims.jti);
    if (!jtiStillRecordedActive) return null;
  }
  const { passwordHash: _ignored, ...safeUser } = dbUser;
  const resolved = {
    ...safeUser,
    jti: claims.jti,
    tokenIat: Number(claims.iat || 0),
    exp: Number(claims.exp || 0),
  };
  req._authenticatedCaller = resolved;
  return resolved;
}

function sanitizeRelativeActionUrl(rawUrl, fallback = '/internal') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return fallback;
  return /^\/(?!\/)[^\r\n]*$/.test(clean) ? clean : fallback;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(ip.slice('::ffff:'.length));
  }
  const ipVer = net.isIP(ip);
  if (ipVer === 4) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ipVer === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (/^(fc|fd|fe[89ab]|ff)/i.test(ip)) return true;
    return false;
  }
  return true;
}

async function isSafeExternalWebhookUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      !host
      || !host.includes('.')
      || host === 'localhost'
      || host.endsWith('.local')
      || host.endsWith('.internal')
      || host.endsWith('.localhost')
      || host.endsWith('.lan')
      || host.endsWith('.home.arpa')
    ) {
      return false;
    }
    if (net.isIP(host)) {
      return !isPrivateOrReservedIp(host);
    }
    const resolved = await dns.lookup(host, { all: true });
    if (!Array.isArray(resolved) || resolved.length === 0) return false;
    return resolved.every((rec) => !isPrivateOrReservedIp(rec?.address));
  } catch {
    return false;
  }
}

async function bestEffortPersistGetSecurityAudit(action, detail, actorEmail, ip) {
  if (!isRemotePersistenceEnabled()) {
    appendAuditLog(action, detail, actorEmail, ip);
    publishAuditLogEvent(listAuditLogs(25));
    return;
  }
  const lock = await acquireRemoteWriteLock({ ttlMs: 8000, waitTimeoutMs: 1800 });
  if (!lock.acquired) {
    appendAuditLog(action, detail, actorEmail, ip);
    return;
  }
  try {
    const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
    if (preSync?.synced) {
      appendAuditLog(action, detail, actorEmail, ip);
      await flushDatabaseToRemote(getDatabase(), {
        expectedRev: String(preSync.rev || ''),
        lockToken: lock.token || '',
        onLockReleasedAtomically: () => lock.markReleased?.(),
      });
      publishAuditLogEvent(listAuditLogs(25));
      return;
    }
    appendAuditLog(action, detail, actorEmail, ip);
  } catch {
    appendAuditLog(action, detail, actorEmail, ip);
  } finally {
    await lock.release();
  }
}

const MAINTENANCE_EXEMPT_PATHS = new Set([
  '/api/v1/health',
  '/api/v1/public/meta',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
  '/api/v1/auth/sessions/sleep',
  '/api/v1/push/vapid-public-key',
]);

const MUTATION_EMPTY_BODY_OK_PATHS = new Set([
  '/api/v1/auth/logout',
  '/api/v1/auth/sessions/sleep',
  '/api/v1/auth/sessions/heartbeat',
  '/api/v1/auth/sessions/revoke-others',
  '/api/v1/auth/sessions/revoke-all',
  '/api/v1/system/checkpoint',
  '/api/v1/realtime/ticket',
  '/api/v1/broadcasts/deactivate-all',
]);

function isEmptyBodyMutationAllowed(method, pathname) {
  if (method === 'DELETE') return true;
  if (MUTATION_EMPTY_BODY_OK_PATHS.has(pathname)) return true;
  if (/^\/api\/v1\/broadcasts\/[^/]+\/ack$/.test(pathname)) return true;
  return false;
}

const SSE_TICKET_TTL_MS = 30 * 1000;
const MAX_SSE_TICKETS = 5000;
const sseTickets = new Map();

function pruneExpiredSseTickets(now = Date.now()) {
  if (sseTickets.size === 0) return;
  for (const [k, entry] of sseTickets.entries()) {
    if (!entry || entry.expiresAt <= now) {
      sseTickets.delete(k);
    }
  }
}

async function issueSseTicket(caller) {
  const now = Date.now();
  pruneExpiredSseTickets(now);
  if (sseTickets.size >= MAX_SSE_TICKETS) {
    const oldestKey = sseTickets.keys().next().value;
    if (oldestKey !== undefined) sseTickets.delete(oldestKey);
  }
  const rawTicket = crypto.randomBytes(24).toString('base64url');
  const ticketHash = computeSha256(rawTicket);
  const record = {
    email: String(caller.email || '').trim().toLowerCase(),
    role: caller.role,
    jti: caller.jti,
    exp: Number(caller.exp || 0),
    createdAt: now,
    expiresAt: now + SSE_TICKET_TTL_MS,
  };
  sseTickets.set(ticketHash, record);
  if (isRemotePersistenceEnabled()) {
    await storeRemoteSseTicket(ticketHash, record, Math.ceil(SSE_TICKET_TTL_MS / 1000)).catch(() => false);
  }
  return rawTicket;
}

async function consumeSseTicket(rawTicket) {
  const clean = String(rawTicket || '').trim();
  if (!clean || clean.length < 16 || clean.length > 128) return null;
  const ticketHash = computeSha256(clean);
  const now = Date.now();
  let entry = sseTickets.get(ticketHash) || null;
  if (entry) {
    sseTickets.delete(ticketHash);
  }
  if (isRemotePersistenceEnabled()) {
    const remoteEntry = await consumeRemoteSseTicket(ticketHash);
    if (!entry && remoteEntry) {
      entry = remoteEntry;
    }
  }
  if (!entry || !entry.email || !entry.jti || entry.expiresAt <= now) {
    return null;
  }
  return entry;
}

function rejectIfMaintenanceModeForNonAdmin(req, res, urlObj, { allowQueryToken = false } = {}) {
  const sysCfg = readKvStore('prp_system_config', {}).value || {};
  if (!sysCfg.maintenanceMode) return false;
  const token = extractTokenFromRequest(req, urlObj, { allowQueryToken });
  if (!token) return false;
  const claims = verifyAccessToken(token);
  if (!claims) return false;
  const dbUser = findUserByEmail(claims.sub);
  const effectiveRole = String(dbUser?.role || claims.role || '').trim().toLowerCase();
  if (effectiveRole === 'superadmin_prp') return false;
  const maintenanceMessage = String(
    sysCfg.maintenanceMessage
    || 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.',
  );
  sendJson(res, 503, {
    ok: false,
    code: 'MAINTENANCE_MODE',
    maintenanceMode: true,
    maintenanceMessage,
    error: `Mode Pemeliharaan sedang aktif. Sesi Anda diakhiri sementara: ${maintenanceMessage}`,
  });
  return true;
}

const recentRemoteHeartbeatTouchByJti = new Map();

async function touchRemoteHeartbeatThrottled(jti, minIntervalMs = 18000) {
  if (!jti || !isRemotePersistenceEnabled()) return;
  const now = Date.now();
  const prev = recentRemoteHeartbeatTouchByJti.get(jti) || 0;
  if (now - prev < minIntervalMs) return;
  recentRemoteHeartbeatTouchByJti.set(jti, now);
  if (recentRemoteHeartbeatTouchByJti.size > 400) {
    const cutoff = now - 120000;
    for (const [k, ts] of recentRemoteHeartbeatTouchByJti.entries()) {
      if (ts < cutoff) recentRemoteHeartbeatTouchByJti.delete(k);
    }
  }
  await touchRemoteSessionHeartbeat(jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
}

async function listLiveConcurrentSessionsForEmail(email, excludeJti = null) {
  const activeSseJtis = getActiveSseJtisForEmail(email);
  const allUnrevoked = listActiveSessionsForEmail(email, excludeJti, { liveOnly: false });
  if (allUnrevoked.length === 0) return [];
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffSec = nowSec - LIVE_SESSION_TTL_SECONDS;
  const remoteEnabled = isRemotePersistenceEnabled();

  // Periksa seluruh heartbeat sesi dalam SATU permintaan batch MGET Redis (bukan N panggilan berurutan)
  let remoteHbMap = null;
  if (remoteEnabled) {
    const jtisToCheck = allUnrevoked
      .filter((s) => s?.jti && !activeSseJtis.has(s.jti))
      .map((s) => s.jti);
    if (jtisToCheck.length > 0) {
      remoteHbMap = await checkRemoteSessionHeartbeatsBatch(jtisToCheck);
    }
  }

  const live = [];
  for (const sess of allUnrevoked) {
    if (activeSseJtis.has(sess.jti)) {
      live.push(sess);
      continue;
    }
    if (remoteEnabled) {
      let hbAlive = remoteHbMap ? (remoteHbMap.has(sess.jti) ? remoteHbMap.get(sess.jti) : null) : null;
      if (hbAlive === null && !remoteHbMap) {
        hbAlive = await isRemoteSessionHeartbeatAlive(sess.jti);
      }
      if (hbAlive === true) {
        live.push(sess);
        continue;
      }
      if (hbAlive === false) {
        continue;
      }
    }
    if (Number(sess.lastSeenAt) === -1) {
      continue;
    }
    const lastSeen = Number(sess.lastSeenAt) > 0
      ? Number(sess.lastSeenAt)
      : Math.floor(Date.parse(String(sess.createdAt || '')) / 1000);
    if (Number.isFinite(lastSeen) && lastSeen >= cutoffSec) {
      live.push(sess);
    }
  }
  return live;
}

export async function handleApiRequest(req, res) {
  applySecurityHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }

  let urlObj;
  try {
    urlObj = new URL(req.url || '/', `http://${req.headers?.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Format URL permintaan tidak valid.' });
    return true;
  }
  const pathname = normalizeApiPathname(urlObj.pathname);
  if (!pathname.startsWith('/api/v1')) {
    return false;
  }

  const ip = getClientIp(req);
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || 'GET');
  const requiresRemoteWriteTx = isSnapshotMutatingRoute(req.method, pathname) && isRemotePersistenceEnabled();
  const postCommitCallbacks = [];
  const schedulePostCommit = (fn) => {
    if (typeof fn !== 'function') return;
    if (requiresRemoteWriteTx) {
      postCommitCallbacks.push(fn);
    } else {
      try {
        fn();
      } catch {
        // Abaikan kegagalan callback siaran pasca-commit
      }
    }
  };

  // Proteksi CSRF jalur cookie & Content-Type ketat pada seluruh mutasi HTTP
  if (isMutation) {
    const hasContentType = typeof req.headers?.['content-type'] === 'string' && req.headers['content-type'].trim().length > 0;
    const contentTypeLower = String(req.headers?.['content-type'] || '').trim().toLowerCase();
    const contentLength = Number(req.headers?.['content-length'] || 0);
    const hasBodyIndicator = contentLength > 0 || Boolean(req.headers?.['transfer-encoding']);
    if (!isEmptyBodyMutationAllowed(req.method, pathname)) {
      if (hasContentType && !contentTypeLower.startsWith('application/json')) {
        sendJson(res, 415, {
          ok: false,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: 'Permintaan mutasi wajib menggunakan header Content-Type: application/json.',
        });
        return true;
      }
      if (!hasContentType && hasBodyIndicator) {
        sendJson(res, 415, {
          ok: false,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: 'Permintaan mutasi wajib menyertakan header Content-Type: application/json.',
        });
        return true;
      }
    } else if (hasContentType && hasBodyIndicator && !contentTypeLower.startsWith('application/json')) {
      sendJson(res, 415, {
        ok: false,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        error: 'Format body tidak didukung; gunakan application/json.',
      });
      return true;
    }

    if (isCookieAuthenticatedRequest(req)) {
      const originHeader = String(req.headers?.origin || '').trim();
      if (!originHeader || !isTrustedOrigin(req, originHeader)) {
        sendJson(res, 403, {
          ok: false,
          code: 'CSRF_ORIGIN_REJECTED',
          error: 'Permintaan mutasi berbasis cookie ditolak: header Origin tidak valid atau tidak dipercaya.',
        });
        return true;
      }
    }
  }

  // Endpoint SSE Stream: jalankan rate limit & terima tiket sekali pakai (?ticket=), tolak ?token= JWT 12 jam
  if (pathname === '/api/v1/realtime/stream' && req.method === 'GET') {
    const sseSlot = acquireRequestSlot(ip, false);
    res.setHeader('X-RateLimit-Limit', String(sseSlot.limit));
    res.setHeader('X-RateLimit-Remaining', String(sseSlot.remaining));
    res.setHeader('X-RateLimit-Reset', String(sseSlot.resetSec));
    if (!sseSlot.allowed) {
      res.setHeader('Retry-After', String(sseSlot.retryAfterSec));
      sendJson(res, sseSlot.status, {
        ok: false,
        error: sseSlot.reason,
        retryAfterSec: sseSlot.retryAfterSec,
      });
      return true;
    }
    try {
      if (urlObj.searchParams.has('token')) {
        sendJson(res, 401, {
          ok: false,
          code: 'SSE_QUERY_TOKEN_FORBIDDEN',
          error: 'Token JWT pada query string (?token=) tidak diizinkan. Gunakan tiket SSE sekali pakai dari POST /api/v1/realtime/ticket.',
        });
        return true;
      }
      if (isRemotePersistenceEnabled() && !req._remotePreSynced) {
        await syncFromRemoteIfNeeded(getDatabase());
        req._remotePreSynced = true;
      }

      let caller = null;
      const ticketParam = urlObj.searchParams.get('ticket');
      if (ticketParam) {
        const ticketData = await consumeSseTicket(ticketParam);
        if (!ticketData) {
          sendJson(res, 401, {
            ok: false,
            code: 'SSE_TICKET_INVALID',
            error: 'Tiket aliran realtime tidak valid, kedaluwarsa, atau sudah digunakan.',
          });
          return true;
        }
        const dbUser = findUserByEmail(ticketData.email);
        const ticketRemoteRevoked = isRemotePersistenceEnabled()
          ? (await isRemoteSessionRevoked(ticketData.jti)) === true
          : false;
        const ticketSessStatus = ticketRemoteRevoked ? 'revoked' : getSessionRecordStatus(ticketData.jti);
        let ticketSessionOk = ticketSessStatus === 'active';
        if (!ticketSessionOk && !ticketRemoteRevoked && ticketSessStatus === 'missing' && isRemotePersistenceEnabled()) {
          ticketSessionOk = (await isRemoteSessionHeartbeatAlive(ticketData.jti)) === true;
        }
        if (!dbUser || dbUser.status === 'Nonaktif' || !ticketSessionOk) {
          sendJson(res, 401, { ok: false, error: 'Sesi untuk tiket realtime sudah tidak aktif.' });
          return true;
        }
        const sysCfgSse = readKvStore('prp_system_config', {}).value || {};
        if (sysCfgSse.maintenanceMode && dbUser.role !== 'superadmin_prp') {
          sendJson(res, 503, {
            ok: false,
            code: 'MAINTENANCE_MODE',
            maintenanceMode: true,
            maintenanceMessage: String(sysCfgSse.maintenanceMessage || ''),
            error: 'Mode Pemeliharaan sedang aktif.',
          });
          return true;
        }
        const { passwordHash: _ignoredHash, ...safeTicketUser } = dbUser;
        caller = { ...safeTicketUser, jti: ticketData.jti, exp: Number(ticketData.exp || 0) };
      } else {
        await hydrateRemoteSessionStatusForRequest(req, urlObj);
        if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) {
          return true;
        }
        caller = resolveAuthenticatedUser(req, urlObj);
      }

      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi atau tiket realtime diperlukan untuk membuka aliran SSE.' });
        return true;
      }
      registerSseClient(req, res, caller, ip);
      return true;
    } finally {
      sseSlot.release?.();
    }
  }

  const slot = acquireRequestSlot(ip, isMutation);
  res.setHeader('X-RateLimit-Limit', String(slot.limit));
  res.setHeader('X-RateLimit-Remaining', String(slot.remaining));
  res.setHeader('X-RateLimit-Reset', String(slot.resetSec));

  if (!slot.allowed) {
    res.setHeader('Retry-After', String(slot.retryAfterSec));
    sendJson(res, slot.status, {
      ok: false,
      error: slot.reason,
      retryAfterSec: slot.retryAfterSec,
    });
    return true;
  }

  let remoteWriteLock = null;
  let remotePreSyncRev = '';
  let deferredResponse = null;
  const origWriteHead = res.writeHead.bind(res);
  const origEnd = res.end.bind(res);

  if (requiresRemoteWriteTx) {
    // Tolak permintaan mutasi tanpa JWT valid sebelum mengambil kunci tulis global atau membaca remote snapshot.
    const preAuthToken = extractTokenFromRequest(req, urlObj);
    const preAuthClaims = preAuthToken ? verifyAccessToken(preAuthToken) : null;
    if (!preAuthClaims) {
      slot.release?.();
      sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk melakukan perubahan data.' });
      return true;
    }
    if (preAuthClaims.jti && (await isRemoteSessionRevoked(preAuthClaims.jti)) === true) {
      slot.release?.();
      sendJson(res, 401, { ok: false, error: 'Sesi autentikasi telah berakhir atau dicabut. Silakan masuk kembali.' });
      return true;
    }

    // Baca dan validasi JSON body sebelum mengunci transaksi agar payload lambat tidak menahan write_lock.
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      try {
        await readJsonBody(req);
      } catch (bodyErr) {
        slot.release?.();
        const errStatus = Number.isInteger(bodyErr?.status) ? bodyErr.status : 400;
        sendJson(res, errStatus, { ok: false, error: bodyErr?.message || 'Format JSON tidak valid.' });
        return true;
      }
    }

    remoteWriteLock = await acquireRemoteWriteLock();
    if (!remoteWriteLock.acquired) {
      slot.release?.();
      res.setHeader('Retry-After', '2');
      const isFatalStorage = Boolean(remoteWriteLock.fatalStorageError);
      const errorId = `err_${crypto.randomBytes(6).toString('hex')}`;
      if (isFatalStorage && process.env.PERFORMA_SILENT_LOGS !== '1') {
        console.error(`[API-STORAGE-503] ${errorId} ${req.method} ${pathname}: ${remoteWriteLock.error || 'remote lock fatal error'}`);
      }
      sendJson(res, 503, {
        ok: false,
        errorId,
        code: isFatalStorage ? 'REMOTE_STORAGE_ERROR' : 'STORAGE_LOCK_BUSY',
        maintenanceMode: false,
        retryAfterSec: isFatalStorage ? 5 : 2,
        error: isFatalStorage
          ? 'Penyimpanan cloud pusat sementara tidak dapat menerima transaksi. Periksa status konfigurasi penyimpanan server.'
          : 'Penyimpanan pusat sedang sibuk menyinkronkan transaksi lain. Silakan coba kembali beberapa detik lagi.',
      });
      return true;
    }
    const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
    if (!preSync.synced) {
      await remoteWriteLock.release();
      slot.release?.();
      res.setHeader('Retry-After', '2');
      sendJson(res, 503, {
        ok: false,
        code: 'REMOTE_SYNC_UNAVAILABLE',
        maintenanceMode: false,
        retryAfterSec: 2,
        error: 'Gagal memuat state terbaru dari penyimpanan pusat. Perubahan belum disimpan agar integritas data terjaga.',
      });
      return true;
    }
    remotePreSyncRev = String(preSync.rev || '');
    req._remotePreSynced = true;

    // Tahan penyelesaian res.end() untuk operasi mutasi hingga snapshot SQLite selesai di-commit ke remote.
    // Bila commit remote gagal, tolak dengan HTTP 503 (bukan 200 OK semu).
    let bufferedStatus = 200;
    let bufferedHeaders = undefined;
    res.writeHead = (statusCode, statusMessageOrHeaders, maybeHeaders) => {
      bufferedStatus = statusCode;
      bufferedHeaders = typeof statusMessageOrHeaders === 'object' ? statusMessageOrHeaders : maybeHeaders;
      return res;
    };
    res.end = (chunk, encoding) => {
      deferredResponse = { status: bufferedStatus, headers: bufferedHeaders, chunk, encoding };
      return res;
    };
  } else if (isRemotePersistenceEnabled() && !req._remotePreSynced) {
    const needsAuditRead = isAuditReadPath(pathname);
    const needsFreshRead = isForceFreshReadPath(pathname);
    await syncFromRemoteIfNeeded(getDatabase(), { force: needsFreshRead || needsAuditRead, includeAudit: needsAuditRead });
    req._remotePreSynced = true;
  }

  await hydrateRemoteSessionStatusForRequest(req, urlObj);

  let remoteLockReleased = false;
  const releaseRemoteWriteLockOnce = async () => {
    if (remoteLockReleased || !remoteWriteLock) return;
    remoteLockReleased = true;
    await remoteWriteLock.release().catch(() => undefined);
  };

  const finalizeDeferredResponse = async () => {
    if (!deferredResponse) return;
    let payloadToSend = deferredResponse;
    let committedOk = false;
    try {
      if (deferredResponse.status >= 200 && deferredResponse.status < 300) {
        if (req._skipRemoteFlush) {
          committedOk = true;
        } else {
          const flushRes = await flushDatabaseToRemote(getDatabase(), {
            expectedRev: remotePreSyncRev,
            lockToken: remoteWriteLock?.token || '',
            onLockReleasedAtomically: () => remoteWriteLock?.markReleased?.(),
          });
          if (!flushRes.flushed) {
            markLocalStateDirty();
            invalidateRemoteSyncCache();
            await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true }).catch(() => undefined);
            const isConflict = Boolean(flushRes.conflict);
            const isFatalStorage = Boolean(flushRes.fatalStorageError);
            const errorId = `err_${crypto.randomBytes(6).toString('hex')}`;
            if (process.env.PERFORMA_SILENT_LOGS !== '1') {
              console.error(`[API-FLUSH-503] ${errorId} ${req.method} ${pathname}: ${flushRes.error || 'flush failed'}`);
            }
            const errBody = JSON.stringify({
              ok: false,
              errorId,
              code: isFatalStorage
                ? 'REMOTE_STORAGE_ERROR'
                : (isConflict ? 'STORAGE_LOCK_BUSY' : 'REMOTE_SYNC_UNAVAILABLE'),
              maintenanceMode: false,
              retryAfterSec: isFatalStorage ? 5 : 1,
              error: isFatalStorage
                ? 'Penyimpanan cloud pusat gagal menyimpan transaksi. Status belum berubah; periksa konfigurasi penyimpanan server.'
                : (isConflict
                    ? 'Penyimpanan pusat baru saja menerima transaksi lain. Sistem akan memuat state terbaru agar tidak ada data tertimpa.'
                    : 'Gagal menyimpan perubahan secara persisten ke penyimpanan pusat. Status belum berubah; silakan coba ulang.'),
            });
            payloadToSend = {
              status: 503,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              },
              chunk: errBody,
              encoding: 'utf8',
            };
          } else {
            committedOk = true;
          }
        }
      } else if (
        (req._authenticatedCaller && [403, 429].includes(deferredResponse.status))
        || (deferredResponse.status === 503 && pathname === '/api/v1/auth/login')
      ) {
        // Best-effort simpan log keamanan (SECURITY_VIOLATION terautentikasi / maintenance login) tanpa mem-flush noise anonim
        await flushDatabaseToRemote(getDatabase(), {
          expectedRev: remotePreSyncRev,
          lockToken: remoteWriteLock?.token || '',
          onLockReleasedAtomically: () => remoteWriteLock?.markReleased?.(),
        }).catch(() => undefined);
      }
    } finally {
      // KRITIS: Selalu lepaskan remoteWriteLock SEBELUM mengirim res.end() agar Vercel Serverless tidak membekukan
      // Lambda sebelum kunci Redis dilepaskan (mencegah kebocoran write_lock 10-15 detik lintas permintaan!).
      await releaseRemoteWriteLockOnce();
    }
    res.writeHead = origWriteHead;
    res.end = origEnd;
    if (payloadToSend.headers) {
      origWriteHead(payloadToSend.status, payloadToSend.headers);
    } else {
      origWriteHead(payloadToSend.status);
    }
    origEnd(payloadToSend.chunk, payloadToSend.encoding);
    deferredResponse = null;
    if (committedOk && postCommitCallbacks.length > 0) {
      const callbacks = postCommitCallbacks.splice(0);
      for (const cb of callbacks) {
        try {
          cb();
        } catch {
          // Abaikan kegagalan siaran pasca-commit
        }
      }
    }
  };

  try {
    if (!MAINTENANCE_EXEMPT_PATHS.has(pathname) && rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) {
      return true;
    }

    if (pathname === '/api/v1/health' && req.method === 'GET') {
      const chain = verifyAuditChain();
      const dbTelemetry = getDatabaseTelemetry();
      sendJson(
        res,
        200,
        {
          ok: Boolean(dbTelemetry.integrityOk),
          service: 'performa-itpln-backend',
          version: '1.0.0',
          appVersion: getAppVersionInfo(),
          database: {
            engine: dbTelemetry.engine,
            mode: dbTelemetry.mode,
            persistent: dbTelemetry.persistent,
            integrityOk: dbTelemetry.integrityOk,
            tables: {
              users: dbTelemetry.tables?.users ?? 0,
            },
          },
          auditChain: { valid: Boolean(chain.valid) },
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/public/meta' && req.method === 'GET') {
      const meta = getPublicPortalMetadata();
      sendJson(
        res,
        200,
        {
          ok: true,
          ...meta,
          appVersion: getAppVersionInfo(),
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    const buildCrossInstanceRealtimeStats = async (callerJti = '') => {
      const sseStats = getRealtimeStats();
      const remoteEnabled = isRemotePersistenceEnabled();
      const candidateSessions = listAllActiveSessions({
        liveTtlSec: LIVE_SESSION_TTL_SECONDS,
        includeAllUnexpired: remoteEnabled,
      });
      const liveJtis = new Set();
      if (callerJti) liveJtis.add(callerJti);
      if (remoteEnabled && candidateSessions.length > 0) {
        const hbMap = await checkRemoteSessionHeartbeatsBatch(candidateSessions.map((s) => s.jti));
        if (hbMap instanceof Map) {
          candidateSessions.forEach((s) => {
            if (hbMap.get(s.jti) === true) {
              liveJtis.add(s.jti);
            }
          });
        } else {
          const nowSec = Math.floor(Date.now() / 1000);
          const cutoffSec = nowSec - LIVE_SESSION_TTL_SECONDS;
          candidateSessions.forEach((s) => {
            const seen = Number(s.lastSeenAt) > 0 ? Number(s.lastSeenAt) : Math.floor(Date.parse(String(s.createdAt || '')) / 1000);
            if (Number.isFinite(seen) && seen >= cutoffSec) liveJtis.add(s.jti);
          });
        }
      } else {
        candidateSessions.forEach((s) => {
          if (s?.jti) liveJtis.add(s.jti);
        });
      }
      const activeCount = Math.max(sseStats.authenticatedClients, liveJtis.size, callerJti ? 1 : 0);
      const isVercel = Boolean(process.env.VERCEL);
      return {
        connectedClients: Math.max(sseStats.connectedClients, activeCount),
        authenticatedClients: activeCount,
        liveSessionCount: activeCount,
        sseLocalClients: sseStats.authenticatedClients,
        transportMode: isVercel ? 'serverless-digest' : 'server-sse',
        transportLabel: isVercel ? 'Serverless Digest Live' : 'SSE Realtime',
      };
    };

    if (pathname === '/api/v1/system/status' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memeriksa status sistem.' });
        return true;
      }
      if (caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Admin yang dapat melihat diagnostik penuh basis data.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      if (caller.jti) {
        await touchRemoteSessionHeartbeat(caller.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      }
      if (!caller.lastLoginAt) {
        const inferredIso = caller.tokenIat > 0 ? new Date(caller.tokenIat * 1000).toISOString() : new Date().toISOString();
        recordUserLoginTimestamp(caller.email, inferredIso);
      }
      const dbTelemetry = getDatabaseTelemetry();
      const chain = verifyAuditChain();
      const realtimeStats = await buildCrossInstanceRealtimeStats(caller.jti);
      const reconciledDbTelemetry = {
        ...dbTelemetry,
        tables: {
          ...(dbTelemetry.tables || {}),
          activeSessions: isRemotePersistenceEnabled()
            ? realtimeStats.authenticatedClients
            : Math.max(Number(dbTelemetry.tables?.activeSessions || 0), realtimeStats.authenticatedClients),
        },
      };
      sendJson(
        res,
        200,
        {
          ok: Boolean(reconciledDbTelemetry.integrityOk),
          service: 'performa-itpln-backend',
          nodeVersion: process.version,
          uptimeSec: Math.floor(process.uptime()),
          appVersion: getAppVersionInfo(),
          database: reconciledDbTelemetry,
          storage: {
            uploadsDir: getUploadsRootDir(),
            totalEvidenceFiles: dbTelemetry.tables?.evidenceFiles ?? 0,
          },
          auditChain: chain,
          realtime: realtimeStats,
          rateLimiter: getRateLimiterTelemetry(),
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/system/checkpoint' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk menjalankan checkpoint basis data.' });
        return true;
      }
      if (caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Admin yang dapat menjalankan verifikasi & checkpoint basis data.' });
        return true;
      }
      const result = runDatabaseCheckpoint(caller.email, ip);
      const chain = verifyAuditChain();
      const realtimeStats = await buildCrossInstanceRealtimeStats(caller.jti);
      sendJson(
        res,
        result.ok ? 200 : 500,
        {
          ...result,
          auditChain: chain,
          realtime: realtimeStats,
          appVersion: getAppVersionInfo(),
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/openapi.json' && req.method === 'GET') {
      const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
      if (isProd) {
        const caller = resolveAuthenticatedUser(req, urlObj);
        if (!caller) {
          sendJson(res, 401, { ok: false, error: 'Autentikasi Superadmin diperlukan untuk mengakses spesifikasi OpenAPI di produksi.' });
          return true;
        }
        if (caller.role !== 'superadmin_prp') {
          sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang dapat mengakses spesifikasi OpenAPI di produksi.' });
          return true;
        }
      }
      const specPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../openapi.json');
      const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
      sendJson(res, 200, spec);
      return true;
    }

    if (pathname === '/api/v1/realtime/ticket' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk menerbitkan tiket realtime.' });
        return true;
      }
      const ticket = await issueSseTicket(caller);
      sendJson(
        res,
        200,
        { ok: true, ticket, expiresInSec: Math.ceil(SSE_TICKET_TTL_MS / 1000) },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/auth/login' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        sendJson(res, 400, { ok: false, error: 'Email dan kata sandi wajib diisi.' });
        return true;
      }
      if (password.length > 256) {
        sendJson(res, 400, { ok: false, error: 'Kata sandi melebihi batas panjang maksimum (256 karakter).' });
        return true;
      }

      // Tarik state terbaru dari penyimpanan cloud TANPA mengunci transaksi global terlebih dahulu
      // agar proses login (termasuk Admin) tidak pernah macet oleh transaksi latar belakang.
      if (isRemotePersistenceEnabled()) {
        let freshRead = await syncFromRemoteIfNeeded(getDatabase(), { force: true, includeAudit: false });
        if (!freshRead?.synced) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          freshRead = await syncFromRemoteIfNeeded(getDatabase(), { force: true, includeAudit: false });
        }
        req._remotePreSynced = true;
      }

      const bestEffortPersistSecurityAudit = async (action, detail, actorEmail) => {
        if (!isRemotePersistenceEnabled()) {
          appendAuditLog(action, detail, actorEmail, ip);
          publishAuditLogEvent(listAuditLogs(25));
          return;
        }
        const retryDelaysMs = [0, 180];
        let persisted = false;
        for (let attempt = 0; attempt < retryDelaysMs.length && !persisted; attempt += 1) {
          if (retryDelaysMs[attempt] > 0) {
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
          }
          const lock = await acquireRemoteWriteLock({ ttlMs: 10000, waitTimeoutMs: 3000 });
          if (!lock.acquired) continue;
          try {
            const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
            if (preSync?.synced) {
              appendAuditLog(action, detail, actorEmail, ip);
              const flushRes = await flushDatabaseToRemote(getDatabase(), {
                expectedRev: String(preSync.rev || ''),
                lockToken: lock.token || '',
                onLockReleasedAtomically: () => lock.markReleased?.(),
              });
              if (flushRes?.flushed) {
                persisted = true;
                publishAuditLogEvent(listAuditLogs(25));
              } else if (flushRes?.fatalStorageError) {
                break;
              }
            }
          } catch {
            // Coba ulang pada iterasi berikutnya agar LOGIN_GAGAL / LOGIN_TERKUNCI tetap tercatat persisten
          } finally {
            await lock.release();
          }
        }
        if (!persisted) {
          appendAuditLog(action, detail, actorEmail, ip);
        }
      };

      const lockStatus = await checkLoginLockout(ip, email);
      if (lockStatus.locked) {
        res.setHeader('Retry-After', String(lockStatus.retryAfterSec));
        await bestEffortPersistSecurityAudit('LOGIN_TERKUNCI', `Brute-force shield menahan login ${email}`, email);
        sendJson(res, 429, {
          ok: false,
          error: lockStatus.message,
          retryAfterSec: lockStatus.retryAfterSec,
          remainingAttempts: 0,
          locked: true,
        });
        return true;
      }

      const sysCfgOnLogin = readKvStore('prp_system_config', {}).value || {};
      const authResult = await verifyUserCredentialsAsync(email, password);
      if (sysCfgOnLogin.maintenanceMode) {
        const isAuthenticatedAdmin = authResult.ok && authResult.user?.role === 'superadmin_prp';
        const isAdminWrongPassword = !authResult.ok
          && authResult.reason === 'INVALID_PASSWORD'
          && findUserByEmail(email)?.role === 'superadmin_prp';
        if (!isAuthenticatedAdmin && !isAdminWrongPassword) {
          await bestEffortPersistSecurityAudit('LOGIN_GAGAL', `Login ditolak karena Mode Pemeliharaan aktif (${email})`, email);
          sendJson(res, 503, {
            ok: false,
            code: 'MAINTENANCE_MODE',
            maintenanceMode: true,
            maintenanceMessage: String(sysCfgOnLogin.maintenanceMessage || ''),
            error: 'Sistem sedang dalam Mode Pemeliharaan. Akses masuk sementara dibatasi hanya untuk Administrator Sistem.',
          });
          return true;
        }
      }

      if (!authResult.ok) {
        if (authResult.reason === 'USER_INACTIVE') {
          await bestEffortPersistSecurityAudit('LOGIN_GAGAL', `Login ditolak (akun nonaktif): ${email}`, email);
          sendJson(res, 403, {
            ok: false,
            error: 'Akun ini sedang dinonaktifkan oleh Administrator Sistem. Hubungi Administrator untuk pengaktifan kembali.',
          });
          return true;
        }
        const failInfo = await recordLoginFailure(ip, email);
        if (failInfo.locked) {
          const retrySec = Math.max(1, Number(failInfo.retryAfterSec) || Math.ceil(RATE_LIMIT_CONFIG.loginLockoutMs / 1000));
          res.setHeader('Retry-After', String(retrySec));
          await bestEffortPersistSecurityAudit('LOGIN_TERKUNCI', `Brute-force shield mengunci akun ${email} setelah ${failInfo.failures} percobaan gagal`, email);
          sendJson(res, 429, {
            ok: false,
            error: `Terlalu banyak percobaan login gagal (${failInfo.failures}x). Akun dikunci sementara selama ${retrySec} detik demi keamanan.`,
            retryAfterSec: retrySec,
            remainingAttempts: 0,
            locked: true,
          });
          return true;
        }
        await bestEffortPersistSecurityAudit('LOGIN_GAGAL', `Login gagal (${authResult.reason}) percobaan ke-${failInfo.failures}`, email);
        sendJson(res, 401, {
          ok: false,
          error: 'Kredensial tidak valid. Periksa kembali email kerja dan kata sandi Anda.',
          remainingAttempts: Math.max(0, Number(failInfo.remainingAttempts ?? (RATE_LIMIT_CONFIG.maxLoginFailures - failInfo.failures))),
        });
        return true;
      }

      await clearLoginFailures(ip, email);
      if (authResult.needsRehash) {
        await rehashUserPasswordByEmail(authResult.user.email, password).catch(() => false);
      }

      // Jika tab yang sama melakukan login ulang tanpa klik Keluar, tutup sesi lama tab tersebut agar tidak memicu positif palsu sesi ganda
      const priorToken = String(body.priorAccessToken || req.headers?.['x-prior-session-token'] || '').trim();
      const priorClaims = priorToken ? verifyAccessToken(priorToken) : null;
      if (priorClaims?.jti) {
        revokeSessionRecord(priorClaims.jti);
        disconnectSseClientByJti(priorClaims.email || priorClaims.sub || email, priorClaims.jti);
        await markRemoteSessionRevoked(priorClaims.jti, computeRemainingSessionTtlSec(priorClaims.exp)).catch(() => undefined);
        await deleteRemoteSessionHeartbeat(priorClaims.jti).catch(() => undefined);
      }

      const loginIso = new Date().toISOString();
      const userAgentStr = req.headers?.['user-agent'] || '';
      const roleAuditLabel = authResult.user.role === 'superadmin_prp'
        ? 'Admin'
        : `${authResult.user.role} (${authResult.user.unit || authResult.user.name})`;

      let refreshedUser = {
        ...authResult.user,
        lastLoginAt: loginIso,
      };
      let priorActiveSessions = [];
      const { token, payload } = signAccessToken(refreshedUser);
      const hbSaved = await touchRemoteSessionHeartbeat(payload.jti, LIVE_SESSION_TTL_SECONDS).catch(() => false);

      let localLoginApplied = false;
      const applyLocalLoginState = () => {
        if (localLoginApplied) return;
        localLoginApplied = true;
        if (priorClaims?.jti) {
          revokeSessionRecord(priorClaims.jti, {
            email: priorClaims.email || priorClaims.sub || email,
            role: priorClaims.role || '',
            expiresAt: priorClaims.exp,
          });
        }
        refreshedUser = recordUserLoginTimestamp(authResult.user.email, loginIso) || refreshedUser;
        createSessionRecord({
          jti: payload.jti,
          email: refreshedUser.email,
          role: refreshedUser.role,
          ip,
          userAgent: userAgentStr,
          expiresAt: payload.exp,
        });
        // Idempotensi login: cegah duplikasi LOGIN_BERHASIL apabila percobaan ulang klien terjadi dalam 4 detik
        if (!hasRecentDuplicateAudit('LOGIN_BERHASIL', refreshedUser.email, 4000)) {
          appendAuditLog('LOGIN_BERHASIL', `${roleAuditLabel} berhasil masuk pada ${loginIso}`, refreshedUser.email, ip);
        }
      };

      // Persistensi sesi & audit login ke cloud dengan CAS revision guard + retry ringan agar tidak pernah
      // kehilangan catatan last_login_at dan LOGIN_BERHASIL saat ada transaksi paralel di kontainer lain.
      let persistedLoginInLock = false;
      let fatalRemoteSessionError = false;
      if (isRemotePersistenceEnabled()) {
        const retryDelaysMs = [0, 180, 420];
        for (let attempt = 0; attempt < retryDelaysMs.length && !persistedLoginInLock; attempt += 1) {
          if (retryDelaysMs[attempt] > 0) {
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
          }
          const lock = await acquireRemoteWriteLock({ ttlMs: 10000, waitTimeoutMs: 4500 });
          if (!lock.acquired) {
            if (lock.fatalStorageError) {
              fatalRemoteSessionError = true;
              break;
            }
            continue;
          }
          try {
            const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
            if (preSync?.synced) {
              localLoginApplied = false;
              priorActiveSessions = await listLiveConcurrentSessionsForEmail(refreshedUser.email, payload.jti);
              applyLocalLoginState();
              const flushRes = await flushDatabaseToRemote(getDatabase(), {
                expectedRev: String(preSync.rev || ''),
                lockToken: lock.token || '',
                onLockReleasedAtomically: () => lock.markReleased?.(),
              });
              if (flushRes?.flushed) {
                persistedLoginInLock = true;
              } else if (flushRes?.fatalStorageError) {
                fatalRemoteSessionError = true;
                break;
              }
            }
          } catch {
            // Coba ulang pada iterasi berikutnya
          } finally {
            await lock.release();
          }
        }
        if (!persistedLoginInLock && (!hbSaved || fatalRemoteSessionError)) {
          sendJson(res, 503, {
            ok: false,
            code: 'REMOTE_SESSION_PERSISTENCE_FAILED',
            maintenanceMode: false,
            error: 'Gagal menyimpan sesi autentikasi ke penyimpanan pusat. Silakan coba masuk kembali beberapa saat lagi.',
          });
          return true;
        }
      }
      if (!persistedLoginInLock && !localLoginApplied) {
        priorActiveSessions = await listLiveConcurrentSessionsForEmail(refreshedUser.email, payload.jti);
        applyLocalLoginState();
      }

      publishAuditLogEvent(listAuditLogs(25));

      const allLiveJtis = [payload.jti, ...priorActiveSessions.map((s) => s.jti)];
      if (priorActiveSessions.length > 0) {
        notifyConcurrentLoginByEmail(refreshedUser.email, {
          activeCount: priorActiveSessions.length + 1,
          sessionJtis: allLiveJtis,
          ip,
          userAgent: userAgentStr,
          jti: payload.jti,
          at: loginIso,
        });
      }

      const isTabIsolated = String(req.headers?.['x-tab-isolated'] || '') === '1';
      const secureFlag = isRequestHttps(req) ? '; Secure' : '';
      const cookieHeaders = isTabIsolated
        ? {}
        : {
            'Set-Cookie': `performa_access_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secureFlag}; Max-Age=${ACCESS_TOKEN_TTL_SECONDS}`,
          };
      sendJson(
        res,
        200,
        {
          ok: true,
          accessToken: token,
          expiresAt: payload.exp * 1000,
          user: refreshedUser,
          concurrentSessions: {
            detected: priorActiveSessions.length > 0,
            count: priorActiveSessions.length + 1,
            sessionJtis: allLiveJtis,
            otherSessions: priorActiveSessions,
          },
        },
        cookieHeaders,
      );
      return true;
    }

    if (pathname === '/api/v1/auth/logout' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (caller?.jti) {
        const revokeMeta = {
          email: caller.email,
          role: caller.role,
          ip,
          userAgent: req.headers?.['user-agent'] || '',
          expiresAt: caller.exp,
        };
        revokeSessionRecord(caller.jti, revokeMeta);
        disconnectSseClientByJti(caller.email, caller.jti);
        await markRemoteSessionRevoked(caller.jti, computeRemainingSessionTtlSec(caller.exp)).catch(() => undefined);
        await deleteRemoteSessionHeartbeat(caller.jti).catch(() => undefined);
        if (isRemotePersistenceEnabled()) {
          const lock = await acquireRemoteWriteLock({ ttlMs: 10000, waitTimeoutMs: 2500 });
          let loggedLogout = false;
          if (lock.acquired) {
            try {
              const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
              // Hanya tulis snapshot ke remote apabila pull awal berhasil agar kontainer hangat basi
              // tidak pernah menimpa perubahan terbaru (misal siaran yang sudah dihentikan).
              if (preSync?.synced) {
                revokeSessionRecord(caller.jti, revokeMeta);
                appendAuditLog('LOGOUT_SESI', `Sesi ditutup oleh ${caller.email}`, caller.email, ip);
                loggedLogout = true;
                await flushDatabaseToRemote(getDatabase(), {
                  expectedRev: String(preSync.rev || ''),
                  lockToken: lock.token || '',
                  onLockReleasedAtomically: () => lock.markReleased?.(),
                });
              }
            } catch {
              // Heartbeat Redis sudah dihapus seketika sehingga sesi tidak lagi terhitung aktif
            } finally {
              await lock.release();
            }
          }
          if (!loggedLogout) {
            appendAuditLog('LOGOUT_SESI', `Sesi ditutup oleh ${caller.email}`, caller.email, ip);
          }
        } else {
          appendAuditLog('LOGOUT_SESI', `Sesi ditutup oleh ${caller.email}`, caller.email, ip);
        }
        const remainingLive = await listLiveConcurrentSessionsForEmail(caller.email, caller.jti);
        notifySessionCountUpdated(
          caller.email,
          remainingLive.length,
          remainingLive.map((s) => s.jti),
        );
      }
      const isTabIsolated = String(req.headers?.['x-tab-isolated'] || '') === '1';
      const secureFlag = isRequestHttps(req) ? '; Secure' : '';
      sendJson(
        res,
        200,
        { ok: true },
        isTabIsolated
          ? {}
          : { 'Set-Cookie': `performa_access_token=; Path=/; HttpOnly; SameSite=Strict${secureFlag}; Max-Age=0` },
      );
      return true;
    }

    if (pathname === '/api/v1/auth/sessions/sleep' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller?.jti) {
        sendJson(res, 200, { ok: true, ignored: true });
        return true;
      }
      markSessionInactive(caller.jti);
      disconnectSseClientByJti(caller.email, caller.jti);
      // Pada mode remote persistence, penghapusan heartbeat Redis bersifat atomik & instan tanpa menulis ulang snapshot 8 tabel pada setiap reload tab
      await deleteRemoteSessionHeartbeat(caller.jti).catch(() => undefined);
      const remainingLive = await listLiveConcurrentSessionsForEmail(caller.email, caller.jti);
      notifySessionCountUpdated(
        caller.email,
        remainingLive.length,
        remainingLive.map((s) => s.jti),
      );
      sendJson(res, 200, { ok: true, jti: caller.jti, remainingLiveCount: remainingLive.length });
      return true;
    }

    if (pathname === '/api/v1/auth/sessions/heartbeat' && req.method === 'POST') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      await touchRemoteSessionHeartbeat(caller.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      sendJson(res, 200, { ok: true, jti: caller.jti, at: new Date().toISOString() });
      return true;
    }

    if (pathname === '/api/v1/auth/sessions' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      await touchRemoteSessionHeartbeat(caller.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      const sessions = await listLiveConcurrentSessionsForEmail(caller.email);
      sendJson(res, 200, {
        ok: true,
        currentJti: caller.jti,
        count: sessions.length,
        sessionJtis: sessions.map((s) => s.jti),
        sessions,
      });
      return true;
    }

    if (pathname === '/api/v1/auth/sessions/revoke-others' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      const liveOtherSessions = await listLiveConcurrentSessionsForEmail(caller.email, caller.jti);
      const allOtherSessions = listActiveSessionsForEmail(caller.email, caller.jti);
      const revokedTotalCount = revokeOtherSessionsForEmail(caller.email, caller.jti);
      const revokedLiveCount = liveOtherSessions.length;
      await markRemoteSessionsRevokedBatch(allOtherSessions).catch(() => undefined);
      await deleteRemoteSessionHeartbeatsBatch(allOtherSessions.map((s) => s.jti));
      await touchRemoteSessionHeartbeat(caller.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      const sseDisconnected = notifyRevokedSessions(caller.email, caller.jti);
      notifySessionCountUpdated(caller.email, 1, [caller.jti]);
      appendAuditLog(
        'SESI_LAIN_DIPUTUS',
        `Memutus ${revokedLiveCount} sesi aktif lain (total ${revokedTotalCount} token sesi) untuk akun ${caller.email}`,
        caller.email,
        ip,
      );
      sendJson(res, 200, {
        ok: true,
        revokedCount: revokedLiveCount,
        revokedLiveCount,
        revokedTotalCount,
        sseDisconnected,
        liveCount: 1,
      });
      return true;
    }

    if (pathname === '/api/v1/auth/sessions/revoke-all' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      const allLiveSessions = await listLiveConcurrentSessionsForEmail(caller.email);
      const allActiveSessions = listActiveSessionsForEmail(caller.email, null);
      const revokedTotalCount = revokeOtherSessionsForEmail(caller.email, null);
      const sessionsToRevokeRemote = [
        ...allActiveSessions,
        ...(caller.jti ? [{ jti: caller.jti, expiresAt: caller.exp }] : []),
      ];
      await markRemoteSessionsRevokedBatch(sessionsToRevokeRemote).catch(() => undefined);
      await deleteRemoteSessionHeartbeatsBatch(sessionsToRevokeRemote.map((s) => s.jti));
      const sseDisconnected = notifyRevokedSessions(caller.email, null);
      appendAuditLog(
        'LOGOUT_SEMUA_SESI',
        `Keluar dari seluruh ${allLiveSessions.length} sesi aktif (total ${revokedTotalCount} token sesi) oleh ${caller.email}`,
        caller.email,
        ip,
      );
      const isTabIsolatedRevokeAll = String(req.headers?.['x-tab-isolated'] || '') === '1';
      const secureFlagRevokeAll = isRequestHttps(req) ? '; Secure' : '';
      sendJson(
        res,
        200,
        {
          ok: true,
          revokedCount: allLiveSessions.length,
          revokedLiveCount: allLiveSessions.length,
          revokedTotalCount,
          sseDisconnected,
          liveCount: 0,
        },
        isTabIsolatedRevokeAll
          ? {}
          : { 'Set-Cookie': `performa_access_token=; Path=/; HttpOnly; SameSite=Strict${secureFlagRevokeAll}; Max-Age=0` },
      );
      return true;
    }

    if (pathname === '/api/v1/auth/me' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Sesi belum terautentikasi.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      await touchRemoteSessionHeartbeat(caller.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      const activeSessionsCount = (await listLiveConcurrentSessionsForEmail(caller.email)).length;
      sendJson(res, 200, { ok: true, user: caller, activeSessionsCount });
      return true;
    }

    if (pathname === '/api/v1/auth/profile' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memperbarui profil.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan bersifat hanya lihat (view-only) dan tidak dapat mengubah profil.' });
        return true;
      }
      const body = await readJsonBody(req);
      const updatedUser = updateUserProfileByEmail(caller.email, body || {});
      if (!updatedUser) {
        sendJson(res, 404, { ok: false, error: 'Akun pengguna tidak ditemukan.' });
        return true;
      }
      const syncedUsers = listAllUsers();
      writeKvStore('prp_users', syncedUsers, caller.email);
      publishRealtimeEvent('state:updated', {
        updatedKeys: ['prp_users'],
        actor: { email: caller.email, name: updatedUser.name, role: updatedUser.role, picCodes: updatedUser.picCodes },
        stores: { prp_users: syncedUsers },
        users: syncedUsers,
        audit: listAuditLogs(40),
        at: new Date().toISOString(),
      });
      sendJson(res, 200, { ok: true, user: updatedUser });
      return true;
    }

    if (pathname === '/api/v1/auth/password' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengubah kata sandi.' });
        return true;
      }
      const body = await readJsonBody(req);
      const newPassword = String(body?.newPassword || '');
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      if (newPassword.length > 256 || currentPassword.length > 256) {
        sendJson(res, 400, { ok: false, error: 'Kata sandi melebihi batas panjang maksimum (256 karakter).' });
        return true;
      }
      if (!newPassword.trim()) {
        sendJson(res, 400, { ok: false, error: 'Kata sandi baru tidak boleh kosong atau hanya berisi spasi.' });
        return true;
      }
      const sysConfig = readKvStore('prp_system_config', {}).value || {};
      const minLen = Number(sysConfig.minimumPasswordLength ?? sysConfig.passwordMinLength) || 8;
      if (newPassword.length < minLen) {
        sendJson(res, 400, { ok: false, error: `Kata sandi baru minimal ${minLen} karakter.` });
        return true;
      }
      if (!currentPassword && !caller.mustChangePassword) {
        sendJson(res, 400, { ok: false, error: 'Kata sandi saat ini wajib diisi.' });
        return true;
      }
      if (currentPassword) {
        const pwLockStatus = await checkLoginLockout(ip, caller.email);
        if (pwLockStatus.locked) {
          res.setHeader('Retry-After', String(pwLockStatus.retryAfterSec));
          sendJson(res, 429, {
            ok: false,
            error: pwLockStatus.message,
            retryAfterSec: pwLockStatus.retryAfterSec,
            locked: true,
          });
          return true;
        }
        const verified = await verifyUserCredentialsAsync(caller.email, currentPassword);
        if (!verified.ok) {
          const failInfo = await recordLoginFailure(ip, caller.email);
          if (failInfo.locked) {
            const retrySec = Math.max(1, Number(failInfo.retryAfterSec) || Math.ceil(RATE_LIMIT_CONFIG.loginLockoutMs / 1000));
            res.setHeader('Retry-After', String(retrySec));
            sendJson(res, 429, {
              ok: false,
              error: `Terlalu banyak percobaan kata sandi salah. Dikunci sementara selama ${retrySec} detik.`,
              retryAfterSec: retrySec,
              locked: true,
            });
            return true;
          }
          sendJson(res, 403, { ok: false, error: 'Kata sandi saat ini tidak sesuai.' });
          return true;
        }
        await clearLoginFailures(ip, caller.email);
      }
      const priorSessions = listActiveSessionsForEmail(caller.email, null);
      const updatedUser = await changeUserPasswordByEmailAsync(caller.email, newPassword, null);
      const { token: rotatedToken, payload: rotatedPayload } = signAccessToken(updatedUser);
      createSessionRecord({
        jti: rotatedPayload.jti,
        email: updatedUser.email,
        role: updatedUser.role,
        ip,
        userAgent: req.headers?.['user-agent'] || '',
        expiresAt: rotatedPayload.exp,
      });
      const priorRevokeBatch = [
        ...priorSessions,
        ...(caller.jti ? [{ jti: caller.jti, expiresAt: caller.exp }] : []),
      ];
      if (priorRevokeBatch.length > 0) {
        await markRemoteSessionsRevokedBatch(priorRevokeBatch).catch(() => undefined);
        await deleteRemoteSessionHeartbeatsBatch(priorRevokeBatch.map((s) => s.jti));
      }
      await touchRemoteSessionHeartbeat(rotatedPayload.jti, LIVE_SESSION_TTL_SECONDS).catch(() => undefined);
      notifyRevokedSessions(caller.email, rotatedPayload.jti, 'Kata sandi akun telah diperbarui pada sesi lain.');
      const syncedUsers = listAllUsers();
      writeKvStore('prp_users', syncedUsers, caller.email);
      const isTabIsolatedPw = String(req.headers?.['x-tab-isolated'] || '') === '1';
      const secureFlagPw = isRequestHttps(req) ? '; Secure' : '';
      sendJson(
        res,
        200,
        {
          ok: true,
          user: updatedUser,
          accessToken: rotatedToken,
          expiresAt: rotatedPayload.exp * 1000,
        },
        isTabIsolatedPw
          ? {}
          : {
              'Set-Cookie': `performa_access_token=${encodeURIComponent(rotatedToken)}; Path=/; HttpOnly; SameSite=Strict${secureFlagPw}; Max-Age=${ACCESS_TOKEN_TTL_SECONDS}`,
            },
      );
      return true;
    }

    if (pathname === '/api/v1/bootstrap' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memuat data sistem.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      await touchRemoteHeartbeatThrottled(caller.jti);
      if (!caller.lastLoginAt) {
        const inferredIso = caller.tokenIat > 0 ? new Date(caller.tokenIat * 1000).toISOString() : new Date().toISOString();
        recordUserLoginTimestamp(caller.email, inferredIso);
      }
      const { stores: rawStores, meta: rawMeta } = readAllKvStores();
      const users = listAllUsers();
      const { stores: safeStores, meta: safeMeta } = sanitizeStoresAndMetaForCaller(rawStores, rawMeta, caller);
      if (Array.isArray(safeStores.prp_users)) {
        safeStores.prp_users = users;
      }
      const broadcasts = listBroadcastsForUser(caller);
      const rawAudit = listAuditLogs(500);
      const audit = filterAuditLogsForCaller(rawAudit, caller);
      const safeUsersList = caller.role === 'pimpinan'
        ? users.filter((u) => String(u.email || '').toLowerCase() === caller.email.toLowerCase())
        : users;
      sendJson(res, 200, {
        ok: true,
        authenticatedAs: { email: caller.email, role: caller.role, picCodes: caller.picCodes },
        stores: safeStores,
        meta: safeMeta,
        users: safeUsersList,
        broadcasts,
        audit,
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/audit' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk membaca jejak audit sistem.' });
        return true;
      }
      if (!['superadmin_prp', 'spi'].includes(caller.role)) {
        sendJson(res, 403, { ok: false, error: 'Hanya Admin dan Auditor SPI yang berwenang membaca jejak audit penuh.' });
        return true;
      }
      const action = urlObj.searchParams.get('action') || '';
      const actor = urlObj.searchParams.get('actor') || '';
      const q = urlObj.searchParams.get('q') || '';
      const from = urlObj.searchParams.get('from') || '';
      const to = urlObj.searchParams.get('to') || '';
      const tzOffset = Number(urlObj.searchParams.get('tzOffset') || 0);
      const limit = Number(urlObj.searchParams.get('limit') || 500);
      const result = queryAuditLogs({ action, actor, q: caller.role === 'spi' ? '' : q, from, to, tzOffset, limit: caller.role === 'spi' && q ? 2000 : limit });
      let scopedEntries = filterAuditLogsForCaller(result.entries, caller);
      let scopedTotalCount = result.totalCount;
      if (caller.role === 'spi' && q.trim()) {
        const needle = q.trim().toLowerCase();
        scopedEntries = scopedEntries.filter((e) => (
          String(e?.action || '').toLowerCase().includes(needle)
          || String(e?.detail || '').toLowerCase().includes(needle)
          || String(e?.actor || '').toLowerCase().includes(needle)
        ));
        scopedTotalCount = scopedEntries.length;
        scopedEntries = scopedEntries.slice(0, Math.max(1, Math.min(2000, Number(limit) || 500)));
      }
      const availableActions = listDistinctAuditActions();
      const availableActors = listDistinctAuditActors();
      const loginSummary = listUserLoginSummaries();
      sendJson(
        res,
        200,
        {
          ok: true,
          totalCount: scopedTotalCount,
          entries: scopedEntries,
          availableActions,
          availableActors,
          loginSummary,
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/realtime/digest' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memeriksa digest realtime.' });
        return true;
      }
      touchSessionActivity(caller.jti);
      await touchRemoteHeartbeatThrottled(caller.jti);
      const digest = getRealtimeDigest(caller);
      sendJson(
        res,
        200,
        {
          ok: true,
          authenticatedAs: { email: caller.email, role: caller.role, picCodes: caller.picCodes },
          appVersion: getAppVersionInfo(),
          ...digest,
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/notifications/email' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mencatat pengiriman email.' });
        return true;
      }
      if (caller.role === 'spi' || caller.role === 'pimpinan') {
        sendJson(res, 403, {
          ok: false,
          error: caller.role === 'pimpinan'
            ? 'Akun Pimpinan bersifat Hanya Lihat (View-Only) pada Dashboard Eksekutif.'
            : 'Akun Auditor SPI bersifat Hanya Lihat (Read-Only).',
        });
        return true;
      }
      const body = (await readJsonBody(req)) || {};
      const rawRecipients = Array.isArray(body.toEmails)
        ? body.toEmails
        : (Array.isArray(body.recipients) ? body.recipients : []);
      const recipients = rawRecipients.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean).slice(0, 30);
      if (caller.role !== 'superadmin_prp' && recipients.length > 0) {
        const adminEmails = new Set(
          listAllUsers()
            .filter((u) => u.status !== 'Nonaktif' && u.role === 'superadmin_prp')
            .map((u) => String(u.email || '').trim().toLowerCase()),
        );
        adminEmails.add('admin@itpln.ac.id');
        const hasDisallowedRecipient = recipients.some((addr) => !adminEmails.has(addr));
        if (hasDisallowedRecipient) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan pengiriman email lintas unit atau ke alamat tidak berwenang oleh ${caller.email}`,
            caller.email,
            ip,
          );
          sendJson(res, 403, {
            ok: false,
            error: 'Akses ditolak: Akun unit hanya dapat mengirim notifikasi email kepada Administrator Sistem.',
          });
          return true;
        }
      }
      const subject = String(body.subject || '[PERFORMA ITPLN] Pemberitahuan Sistem Kinerja')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 200) || '[PERFORMA ITPLN] Pemberitahuan Sistem Kinerja';
      const textBody = String(body.body || '').slice(0, 4000);
      const mailId = String(body.id || `mail_${Date.now()}`);
      const recordedAt = new Date().toISOString();

      let deliveryStatus = 'QUEUED_OUTBOX_LOCAL';
      const resendKey = String(process.env.RESEND_API_KEY || '').trim();
      const webhookUrl = String(process.env.SMTP_WEBHOOK_URL || '').trim();
      const fromAddress = String(process.env.SMTP_FROM_EMAIL || 'performa-prp@itpln.ac.id').replace(/[\r\n]+/g, '').trim();

      // Panggil gateway email eksternal DI LUAR remoteWriteLock agar timeout jaringan tidak pernah memblokir transaksi KPI/broadcast
      if (recipients.length > 0 && typeof fetch === 'function') {
        if (resendKey) {
          try {
            const gwRes = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              redirect: 'error',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${resendKey}`,
              },
              body: JSON.stringify({
                from: fromAddress,
                to: recipients,
                subject,
                text: textBody || subject,
              }),
              signal: AbortSignal.timeout(3500),
            });
            deliveryStatus = gwRes.ok ? 'SENT_GATEWAY' : 'FAILED_GATEWAY';
          } catch {
            deliveryStatus = 'FAILED_GATEWAY';
          }
        } else if (webhookUrl) {
          try {
            const hookSafe = await isSafeExternalWebhookUrl(webhookUrl);
            if (!hookSafe) {
              deliveryStatus = 'FAILED_GATEWAY';
            } else {
              const gwRes = await fetch(webhookUrl, {
                method: 'POST',
                redirect: 'error',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: mailId, from: fromAddress, to: recipients, subject, body: textBody, recordedAt }),
                signal: AbortSignal.timeout(3500),
              });
              deliveryStatus = gwRes.ok ? 'SENT_GATEWAY' : 'FAILED_GATEWAY';
            }
          } catch {
            deliveryStatus = 'FAILED_GATEWAY';
          }
        }
      }

      const outboxStatus = deliveryStatus === 'SENT_GATEWAY'
        ? 'TERKIRIM_GATEWAY'
        : (deliveryStatus === 'FAILED_GATEWAY' ? 'GAGAL_GATEWAY' : 'TERCATAT_OUTBOX_AUDIT');
      const outboxEntry = {
        id: mailId,
        kind: String(body.kind || 'SYSTEM'),
        toEmails: recipients,
        recipientLabel: String(body.recipientLabel || recipients.join(', ') || 'Unit Terkait'),
        subject,
        body: textBody,
        actionUrl: sanitizeRelativeActionUrl(body.actionUrl, '/internal'),
        actorEmail: caller.email,
        status: outboxStatus,
        deliveryStatus,
        sentAt: recordedAt,
      };

      const writeEmailAudit = () => {
        const existingOutbox = readKvStore('prp_email_outbox_v1', []).value;
        const nextOutbox = [
          outboxEntry,
          ...(Array.isArray(existingOutbox) ? existingOutbox.filter((item) => item?.id !== mailId) : []),
        ].slice(0, 250);
        writeKvStore('prp_email_outbox_v1', nextOutbox, caller.email);
        appendAuditLog(
          'EMAIL_AUDIT_DISPATCH',
          `Email "${subject}" (${deliveryStatus}) untuk ${recipients.join(', ') || body.recipientLabel || 'unit terkait'}`,
          caller.email,
          ip,
        );
      };

      if (isRemotePersistenceEnabled()) {
        const emailLock = await acquireRemoteWriteLock();
        if (!emailLock.acquired) {
          sendJson(res, 503, {
            ok: false,
            error: 'Penyimpanan pusat sedang sibuk menyinkronkan transaksi lain. Silakan coba kembali beberapa detik lagi.',
          });
          return true;
        }
        try {
          const preSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, insideWriteLock: true, includeAudit: true });
          if (!preSync.synced) {
            sendJson(res, 503, { ok: false, error: 'Gagal menyinkronkan outbox email dari penyimpanan pusat.' });
            return true;
          }
          writeEmailAudit();
          const flushRes = await flushDatabaseToRemote(getDatabase(), {
            expectedRev: String(preSync.rev || ''),
            lockToken: emailLock.token || '',
            onLockReleasedAtomically: () => emailLock.markReleased?.(),
          });
          if (!flushRes.flushed) {
            invalidateRemoteSyncCache();
            sendJson(res, 503, { ok: false, error: 'Gagal menyimpan audit email ke penyimpanan pusat.' });
            return true;
          }
        } finally {
          await emailLock.release();
        }
      } else {
        writeEmailAudit();
      }
      if (deliveryStatus === 'FAILED_GATEWAY') {
        sendJson(res, 502, {
          ok: false,
          error: 'Gagal mengirim email melalui gateway eksternal, namun pesan telah dicatat pada outbox audit.',
          id: mailId,
          recipients,
          deliveryStatus,
          recordedAt,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        id: mailId,
        recipients,
        deliveryStatus,
        recordedAt,
      });
      return true;
    }

    if (pathname === '/api/v1/evidence/verify-link' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memverifikasi tautan bukti.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan hanya mengakses ringkasan Dashboard Eksekutif tanpa pemeriksaan berkas eviden.' });
        return true;
      }
      const body = await readJsonBody(req);
      const rawRef = body?.fileUrl || body?.url || body?.dataUrl || '';
      const rawKind = body?.kind || (body?.fileId || body?.fileUrl || body?.dataUrl ? 'file' : 'link');
      const check = classifyEvidenceLink(rawRef, rawKind, body?.fileName || '');
      let finalCheck = check;
      if (
        check.valid
        && rawKind !== 'file'
        && check.driveIdValid
        && check.normalizedUrl
        && typeof fetch === 'function'
        && ['drive.google.com', 'docs.google.com', 'sheets.google.com', 'slides.google.com'].includes(String(check.domain || '').toLowerCase())
      ) {
        const probeCtrl = new AbortController();
        const probeTimer = setTimeout(() => probeCtrl.abort(), 2500);
        try {
          const probeRes = await fetch(check.normalizedUrl, {
            method: 'HEAD',
            redirect: 'manual',
            signal: probeCtrl.signal,
            headers: { 'User-Agent': 'PERFORMA-ITPLN-LinkVerifier/1.0' },
          });
          const loc = String(probeRes.headers.get('location') || '').toLowerCase();
          if (probeRes.status === 404) {
            finalCheck = {
              ...check,
              valid: false,
              reachable: false,
              statusLabel: 'Dokumen Tidak Ditemukan (404)',
              reason: 'Tautan Google Drive mengembalikan 404 (berkas tidak ditemukan atau ID tidak valid). Periksa ulang tautan berbagi Anda.',
              probeNote: 'Server Google Drive melaporkan berkas tidak ditemukan (HTTP 404).',
            };
          } else if (probeRes.status === 401 || probeRes.status === 403 || loc.includes('accounts.google.com')) {
            finalCheck = {
              ...check,
              valid: true,
              reachable: false,
              warning: true,
              statusLabel: 'Format Valid · Akses Berkas Terbatas',
              probeNote: 'Format ID Google Drive valid, namun berkas tampak memerlukan login Google. Ubah izin berbagi menjadi "Siapa saja yang memiliki link dapat melihat".',
            };
          } else if (probeRes.status >= 200 && probeRes.status < 400) {
            finalCheck = {
              ...check,
              valid: true,
              reachable: true,
              statusLabel: 'Tautan Google Drive Aktif & Dapat Diakses',
              probeNote: 'Tautan Google Drive terverifikasi aktif dan dapat dijangkau oleh peninjau Admin/SPI.',
            };
          }
        } catch {
          finalCheck = {
            ...check,
            reachable: null,
            statusLabel: 'Format ID Valid (Probe Jaringan Dilewati)',
            probeNote: 'Format ID Google Drive valid. Pastikan izin berbagi publik ("Siapa saja yang memiliki link") sudah aktif.',
          };
        } finally {
          clearTimeout(probeTimer);
        }
      }
      sendJson(res, finalCheck.valid ? 200 : 400, {
        ok: finalCheck.valid,
        ...finalCheck,
        verifiedAt: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/evidence/upload' && req.method === 'POST') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengunggah berkas bukti.' });
        return true;
      }
      const sysCfgOnUpload = readKvStore('prp_system_config', {}).value || {};
      if (sysCfgOnUpload.maintenanceMode && caller.role !== 'superadmin_prp') {
        sendJson(res, 503, { ok: false, error: 'Sistem sedang dalam pemeliharaan; unggah berkas bukti dinonaktifkan sementara.' });
        return true;
      }
      if (!['superadmin_prp', 'kpi_only', 'dual', 'spi'].includes(caller.role)) {
        appendAuditLog('SECURITY_VIOLATION', `Percobaan unggah berkas oleh peran tidak berwenang (${caller.role})`, caller.email, ip);
        sendJson(res, 403, { ok: false, error: 'Akun Anda tidak memiliki wewenang mengunggah berkas bukti KPI.' });
        return true;
      }

      const body = await readJsonBody(req);
      const dataUrl = String(body?.dataUrl || '').trim();
      const fileName = String(body?.fileName || 'dokumen-bukti').trim();
      const indicatorId = String(body?.indicatorId || 'UMUM').trim();
      const requestedPeriod = String(body?.period || '').trim();
      const callerLower = caller.email.toLowerCase();

      const wf = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {} }).value || {};
      const forms = Array.isArray(wf.forms) ? wf.forms : [];
      const registeredPeriods = readKvStore('prp_periods', []).value;
      const requestedFormId = String(body?.formId || '').trim();
      let targetForm = null;
      if (forms.length > 0) {
        try {
          targetForm = resolveKpiFormForRequest(forms, {
            formId: requestedFormId,
            period: requestedPeriod,
            activeFormId: wf.activeFormId || '',
            periodsList: registeredPeriods,
          });
        } catch {
          targetForm = null;
        }
      }
      const effectivePeriod = targetForm?.period || targetForm?.periodLabel || requestedPeriod || '2026';

      let targetOwnerEmail = callerLower;
      let targetUnitCode = resolveUnitCodeForEmail(callerLower, caller.role === 'spi' ? 'SPI' : 'UNIT');

      if (caller.role === 'superadmin_prp') {
        const reqOwner = String(body?.ownerEmail || '').trim().toLowerCase();
        targetOwnerEmail = reqOwner || callerLower;
        targetUnitCode = body?.unitCode
          ? sanitizeFolderSegment(body.unitCode, 'PRP', { uppercase: true, maxLen: 24 })
          : resolveUnitCodeForEmail(targetOwnerEmail, 'PRP');
      } else {
        const reqOwner = String(body?.ownerEmail || '').trim().toLowerCase();
        if (reqOwner && reqOwner !== callerLower) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan unggah berkas mengatasnamakan unit lain (${reqOwner}) oleh ${callerLower}`,
            callerLower,
            ip,
          );
          sendJson(res, 403, { ok: false, error: 'Akses ditolak: Unit hanya dapat mengunggah berkas bukti atas nama unitnya sendiri.' });
          return true;
        }
        if (forms.length > 0 && !targetForm) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan unggah berkas dengan periode/formulir tidak dikenali (${requestedPeriod || requestedFormId || 'kosong'}) oleh ${callerLower}`,
            callerLower,
            ip,
          );
          sendJson(res, 403, { ok: false, error: 'Formulir periode KPI aktif tidak ditemukan untuk unggahan ini.' });
          return true;
        }
        const periodCandidates = targetForm
          ? [targetForm.periodId, targetForm.period, targetForm.periodLabel]
          : [requestedPeriod];
        const periodCheck = checkPeriodClosedForUnitWrite(periodCandidates);
        if (periodCheck.closed) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan unggah berkas pada periode terkunci/lampau (${targetForm?.periodLabel || targetForm?.period || requestedPeriod}) oleh ${callerLower}`,
            callerLower,
            ip,
          );
          sendJson(res, 403, { ok: false, error: periodCheck.reason });
          return true;
        }
        if (targetForm) {
          const unitSub = wf.submissions?.[`${targetForm.id}:${callerLower}`];
          if (unitSub && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(unitSub.status)) {
            sendJson(res, 403, { ok: false, error: 'Pengajuan KPI unit sudah diajukan atau disahkan sehingga berkas bukti tidak dapat diubah.' });
            return true;
          }
          const matchedItem = (targetForm.sections || [])
            .flatMap((sec) => sec.items || [])
            .find((it) => String(it?.id || '') === indicatorId);
          if (!matchedItem || !canCallerEditKpiRow(matchedItem, caller)) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan unggah berkas pada indikator ${indicatorId} di luar otoritas PIC oleh ${callerLower}`,
              callerLower,
              ip,
            );
            sendJson(res, 403, {
              ok: false,
              error: caller.role === 'spi'
                ? 'Akun SPI hanya dapat mengunggah bukti untuk indikator KPI mandiri SPI.'
                : `Akses ditolak: Indikator ${indicatorId} tidak valid atau bukan tanggung jawab PIC akun Anda.`,
            });
            return true;
          }
        }
        const MAX_EVIDENCE_FILES_PER_UNIT_PERIOD = 100;
        const cleanEffectivePeriod = sanitizeFolderSegment(effectivePeriod, '2026', { uppercase: false, maxLen: 24 });
        const existingUnitPeriodFiles = listEvidenceFiles({
          period: cleanEffectivePeriod,
          ownerEmail: targetOwnerEmail,
        });
        if (existingUnitPeriodFiles.length >= MAX_EVIDENCE_FILES_PER_UNIT_PERIOD) {
          sendJson(res, 429, {
            ok: false,
            code: 'EVIDENCE_QUOTA_EXCEEDED',
            error: `Kuota unggah berkas bukti per unit per periode (${MAX_EVIDENCE_FILES_PER_UNIT_PERIOD} berkas) telah tercapai.`,
          });
          return true;
        }
      }

      const saved = saveEvidenceBinaryToDisk({
        dataUrl,
        fileName,
        period: effectivePeriod,
        unitCode: targetUnitCode,
        ownerEmail: targetOwnerEmail,
        indicatorId,
        uploadedBy: callerLower,
        ip,
      });
      if (isRemotePersistenceEnabled() || Boolean(process.env.BLOB_READ_WRITE_TOKEN)) {
        const remoteUploaded = await syncEvidenceFileToRemote(saved);
        if (!remoteUploaded) {
          deleteEvidenceFilesFromDisk([saved]);
          deleteEvidenceFileRecordById(saved.fileId);
          req._skipRemoteFlush = true;
          sendJson(res, 503, {
            ok: false,
            code: 'REMOTE_EVIDENCE_UPLOAD_FAILED',
            error: 'Gagal menyinkronkan berkas bukti ke penyimpanan cloud pusat. Silakan coba unggah kembali.',
          });
          return true;
        }
      }

      sendJson(res, 201, {
        ok: true,
        file: {
          fileId: saved.fileId,
          fileName: saved.originalName,
          safeName: saved.safeName,
          mimeType: saved.mimeType,
          fileSize: saved.fileSize,
          sha256: saved.sha256Hash,
          period: saved.period,
          unitCode: saved.unitCode,
          indicatorId: saved.indicatorId,
          folderPath: saved.folderPath,
          fileUrl: saved.fileUrl,
          uploadedAt: saved.uploadedAt,
        },
      });
      return true;
    }

    if (pathname === '/api/v1/evidence/files' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk melihat indeks folder bukti.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan hanya memantau ringkasan Dashboard Eksekutif tanpa akses berkas eviden.' });
        return true;
      }
      const periodFilter = urlObj.searchParams.get('period') || '';
      const unitFilter = urlObj.searchParams.get('unitCode') || '';
      const indicatorFilter = urlObj.searchParams.get('indicatorId') || '';

      let rows = [];
      if (caller.role === 'superadmin_prp') {
        rows = listEvidenceFiles({ period: periodFilter, unitCode: unitFilter, indicatorId: indicatorFilter });
      } else if (caller.role === 'spi') {
        const all = listEvidenceFiles({ period: periodFilter, unitCode: unitFilter, indicatorId: indicatorFilter });
        const spiEmail = caller.email.toLowerCase();
        rows = all.filter((rec) => rec.ownerEmail.toLowerCase() === spiEmail || isEvidenceOwnerApprovedForSpi(rec));
      } else {
        rows = listEvidenceFiles({
          period: periodFilter,
          ownerEmail: caller.email.toLowerCase(),
          indicatorId: indicatorFilter,
        });
      }

      const folderSummary = {};
      const files = rows.map((rec) => {
        const folderPath = rec.relativePath.split('/').slice(0, -1).join('/');
        if (!folderSummary[rec.period]) folderSummary[rec.period] = {};
        if (!folderSummary[rec.period][rec.unitCode]) folderSummary[rec.period][rec.unitCode] = 0;
        folderSummary[rec.period][rec.unitCode] += 1;
        return {
          fileId: rec.fileId,
          period: rec.period,
          unitCode: rec.unitCode,
          ownerEmail: rec.ownerEmail,
          indicatorId: rec.indicatorId,
          fileName: rec.originalName,
          safeName: rec.safeName,
          folderPath,
          mimeType: rec.mimeType,
          fileSize: rec.fileSize,
          sha256: rec.sha256Hash,
          uploadedBy: rec.uploadedBy,
          uploadedAt: rec.uploadedAt,
          fileUrl: `/api/v1/evidence/file/${rec.fileId}`,
        };
      });

      sendJson(res, 200, {
        ok: true,
        total: files.length,
        folderSummary,
        files,
      });
      return true;
    }

    const evidenceFileMatch = pathname.match(/^\/api\/v1\/evidence\/file\/([^/]+)$/);
    if (evidenceFileMatch && req.method === 'GET') {
      const fileId = safeDecodeURIComponent(evidenceFileMatch[1]).trim();
      if (!/^evf_[a-f0-9]{16,64}$/i.test(fileId)) {
        sendJson(res, 400, { ok: false, error: 'Format identitas berkas bukti tidak valid.' });
        return true;
      }
      const record = getEvidenceFileById(fileId);
      if (!record || record.deletedAt) {
        sendJson(res, 404, { ok: false, error: 'Berkas bukti tidak ditemukan pada penyimpanan server.' });
        return true;
      }

      const hasSignedParams = urlObj.searchParams.has('sig') || urlObj.searchParams.has('exp');
      let authorized = false;

      if (hasSignedParams) {
        const sysCfgEv = readKvStore('prp_system_config', {}).value || {};
        if (sysCfgEv.maintenanceMode) {
          sendJson(res, 503, {
            ok: false,
            code: 'MAINTENANCE_MODE',
            maintenanceMode: true,
            maintenanceMessage: String(sysCfgEv.maintenanceMessage || ''),
            error: 'Mode Pemeliharaan sedang aktif. Akses tautan berkas bukti sementara ditangguhkan.',
          });
          return true;
        }
        const sigCheck = verifySignedEvidenceQuery(record, urlObj);
        if (!sigCheck.valid) {
          await bestEffortPersistGetSecurityAudit(
            'SECURITY_VIOLATION',
            `Akses tautan bukti bertanda tangan ditolak (${sigCheck.reason}) untuk ${fileId}`,
            'signed-link',
            ip,
          );
          sendJson(res, 403, {
            ok: false,
            error: sigCheck.reason === 'expired'
              ? 'Tautan aman berkas bukti telah kedaluwarsa. Unduh ulang laporan terbaru dari PERFORMA ITPLN.'
              : 'Akses ditolak: Tanda tangan kriptografi tautan bukti tidak sah atau telah dimodifikasi.',
          });
          return true;
        }
        appendAuditLog(
          'EVIDENCE_SIGNED_DOWNLOAD',
          `Unduhan/pratinjau berkas bukti bertanda tangan ${fileId} (scope ${sigCheck.scope})`,
          'signed-link',
          ip,
        );
        authorized = true;
      } else {
        const caller = resolveAuthenticatedUser(req, urlObj);
        if (!caller) {
          sendJson(res, 401, { ok: false, error: 'Autentikasi atau tautan bertanda tangan resmi diperlukan untuk membuka berkas bukti.' });
          return true;
        }
        if (caller.role === 'superadmin_prp') {
          authorized = true;
        } else if (caller.role === 'kpi_only' || caller.role === 'dual') {
          authorized = record.ownerEmail.toLowerCase() === caller.email.toLowerCase()
            || isEvidenceReadableByCoPic(record, caller);
        } else if (caller.role === 'spi') {
          authorized = record.ownerEmail.toLowerCase() === caller.email.toLowerCase() || isEvidenceOwnerApprovedForSpi(record);
        }
        if (!authorized) {
          await bestEffortPersistGetSecurityAudit(
            'SECURITY_VIOLATION',
            `Percobaan unduh berkas bukti lintas unit (${fileId}, pemilik ${record.ownerEmail}) oleh ${caller.email} ditolak.`,
            caller.email,
            ip,
          );
          sendJson(res, 403, { ok: false, error: 'Akses ditolak: Anda tidak berwenang membuka berkas bukti milik unit lain.' });
          return true;
        }
      }

      let fileData;
      try {
        fileData = await readEvidenceBinaryWithRemoteFallback(fileId);
      } catch (integrityErr) {
        if (integrityErr?.integrityMismatch) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Integritas SHA-256 berkas ${fileId} (${record.relativePath}) tidak cocok saat pembacaan disk.`,
            'system-integrity',
            ip,
          );
        }
        throw integrityErr;
      }

      if (!fileData) {
        sendJson(res, 404, { ok: false, error: 'Berkas fisik tidak ditemukan di penyimpanan privat server.' });
        return true;
      }

      const isDownload = urlObj.searchParams.get('download') === '1' || urlObj.searchParams.get('download') === 'true';
      const safeHeaderName = String(record.safeName || 'dokumen-bukti').replace(/[^a-zA-Z0-9._-]+/g, '_');
      const folderPath = record.relativePath.split('/').slice(0, -1).join('/');
      const cspPolicy = isDownload
        ? "default-src 'none'; sandbox"
        : "default-src 'none'; img-src 'self'; object-src 'self'; script-src 'none'; style-src 'none'; frame-ancestors 'self'";

      if (!isDownload && typeof res.removeHeader === 'function') {
        res.removeHeader('X-Frame-Options');
      }
      res.writeHead(200, {
        'Content-Type': record.mimeType,
        'Content-Length': String(fileData.buffer.length),
        'Content-Disposition': `${isDownload ? 'attachment' : 'inline'}; filename="${safeHeaderName}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': isDownload ? 'DENY' : 'SAMEORIGIN',
        'Content-Security-Policy': cspPolicy,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Evidence-Folder': folderPath,
        'X-Evidence-SHA256': record.sha256Hash,
      });
      res.end(fileData.buffer);
      return true;
    }

    if (pathname === '/api/v1/evidence/archive' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengunduh arsip ZIP eviden.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan hanya memantau ringkasan Dashboard Eksekutif tanpa unduhan berkas eviden.' });
        return true;
      }
      const reqFormId = String(urlObj.searchParams.get('formId') || '').trim();
      const reqPeriod = String(urlObj.searchParams.get('period') || '').trim();
      const reqUnitEmail = String(urlObj.searchParams.get('unitEmail') || '').trim().toLowerCase();
      const reqPicCode = String(urlObj.searchParams.get('picCode') || '').trim().toUpperCase();
      const reqStatus = String(urlObj.searchParams.get('status') || '').trim().toUpperCase();
      const reqIndicatorIdsRaw = String(urlObj.searchParams.get('indicatorIds') || '').trim();
      const reqIndicatorIdSet = reqIndicatorIdsRaw
        ? new Set(reqIndicatorIdsRaw.split(',').map((s) => s.trim()).filter(Boolean))
        : null;
      const rawWorkflow = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {}, evidence: {} }).value || {};
      const registeredPeriodsForArchive = readKvStore('prp_periods', []).value;
      const scopedWorkflow = filterKpiWorkflowForCaller(rawWorkflow, caller, registeredPeriodsForArchive);
      const forms = Array.isArray(scopedWorkflow.forms) ? scopedWorkflow.forms : [];

      const targetForm = resolveKpiFormForRequest(forms, {
        formId: reqFormId,
        period: reqPeriod,
        activeFormId: scopedWorkflow.activeFormId || '',
        periodsList: registeredPeriodsForArchive,
      });

      const formPrefix = `${targetForm.id}:`;
      const unitByEmail = new Map(
        (targetForm.units || []).map((u) => [String(u?.email || '').trim().toLowerCase(), u]),
      );
      const indicatorMetaById = new Map();
      (targetForm.sections || []).forEach((sec) => {
        (sec.items || []).forEach((item) => {
          const primaryPic = String(item?.primaryPic || (Array.isArray(item?.pics) ? item.pics[0] : '') || '').trim().toUpperCase();
          const allItemPics = [
            primaryPic,
            ...(Array.isArray(item?.coPics) ? item.coPics : []),
            ...(Array.isArray(item?.pics) ? item.pics : []),
          ].map((p) => String(p || '').trim().toUpperCase()).filter(Boolean);
          indicatorMetaById.set(String(item.id), {
            item,
            code: `${sec.code}.${item.no}`,
            indikator: item.indikator || item.id,
            primaryPic,
            allPics: [...new Set(allItemPics)],
          });
        });
      });

      const spiAuditState = readSpiAuditRecords();
      const spiItemsMap = spiAuditState?.byForm?.[targetForm.id]?.items || {};
      const hasBinaryMeta = (ev) => Boolean(
        ev?.fileId
        || ev?.dataUrl
        || ev?.fileDataUrl
        || (typeof ev?.fileUrl === 'string' && ev.fileUrl.includes('/api/v1/evidence/file/')),
      );
      const allActiveEvidences = [];
      for (const [entryKey, evArr] of Object.entries(scopedWorkflow.evidence || {})) {
        if (!entryKey.startsWith(formPrefix) || !Array.isArray(evArr)) continue;
        const ownerEmail = entryKey.slice(formPrefix.length).trim().toLowerCase();
        const subRec = scopedWorkflow.submissions?.[entryKey];
        if (caller.role === 'spi') {
          // Samakan persis dengan papan SPI (confirmedOnly: true): hanya bukti dari unit berstatus APPROVED/LOCKED
          // ketika rekapitulasi tidak sedang dibuka kembali oleh Admin.
          if (!subRec || !['APPROVED', 'LOCKED'].includes(subRec.status) || targetForm.renbangExplicitlyLocked) {
            continue;
          }
        }
        if (reqUnitEmail && reqUnitEmail !== 'all' && ownerEmail !== reqUnitEmail) continue;
        const unitInfo = unitByEmail.get(ownerEmail);
        const ownerAccount = findUserByEmail(ownerEmail);
        const ownerPicCodes = (Array.isArray(subRec?.picCodes) && subRec.picCodes.length > 0)
          ? subRec.picCodes
          : ((Array.isArray(unitInfo?.picCodes) && unitInfo.picCodes.length > 0) ? unitInfo.picCodes : (ownerAccount?.picCodes || []));
        const ownerCandidate = {
          role: ownerEmail === 'spi@itpln.ac.id' ? 'spi' : (ownerAccount?.role || 'kpi_only'),
          status: 'Aktif',
          email: ownerEmail,
          unit: subRec?.unit || unitInfo?.name || ownerAccount?.unit || '',
          picCodes: ownerPicCodes,
        };
        const unitCode = sanitizeFolderSegment(
          (Array.isArray(ownerPicCodes) && ownerPicCodes[0])
            || unitInfo?.unit
            || unitInfo?.name
            || ownerEmail.split('@')[0]
            || 'UNIT',
        );

        for (const ev of evArr) {
          if (!ev) continue;
          const evIndicatorId = String(ev.indicatorId || ev.itemId || '');
          const indMeta = indicatorMetaById.get(evIndicatorId) || null;
          if (caller.role === 'spi') {
            if (!indMeta || !canCallerEditKpiRow(indMeta.item, ownerCandidate)) continue;
          }
          if (reqIndicatorIdSet && !reqIndicatorIdSet.has(evIndicatorId)) continue;
          const resolvedIndMeta = indMeta || {
            code: evIndicatorId || 'KPI',
            indikator: evIndicatorId || '',
            primaryPic: '',
            allPics: [],
          };
          if (reqPicCode && reqPicCode !== 'ALL') {
            const evPics = new Set([
              ...(Array.isArray(ownerPicCodes) ? ownerPicCodes : []),
              ...(Array.isArray(ev.picCodes) ? ev.picCodes : []),
              ...resolvedIndMeta.allPics,
            ].map((p) => String(p || '').trim().toUpperCase()).filter(Boolean));
            if (!evPics.has(reqPicCode)) continue;
          }
          if (reqStatus && reqStatus !== 'ALL') {
            const evStatus = String(ev.status || 'PENDING').toUpperCase();
            if (evStatus !== reqStatus) continue;
          }
          allActiveEvidences.push({
            ev,
            ownerEmail,
            unitCode,
            unitLabel: subRec?.unit || unitInfo?.name || unitInfo?.unit || ev.ownerUnit || ownerEmail,
            indicatorCode: resolvedIndMeta.code,
            indicatorName: resolvedIndMeta.indikator,
            spiStatus: spiItemsMap[evIndicatorId]?.verificationStatus || 'BELUM_DIPERIKSA',
          });
        }
      }

      const downloadableItems = allActiveEvidences.filter(({ ev }) => hasBinaryMeta(ev));
      if (downloadableItems.length === 0) {
        sendJson(res, 404, {
          ok: false,
          error: 'Tidak ada berkas fisik (PDF/gambar) yang memenuhi cakupan unduhan arsip ZIP.',
        });
        return true;
      }

      // Periksa batas payload arsip ZIP sebelum merakit di memori server
      const SERVERLESS_ZIP_BYTE_CAP = 3.8 * 1024 * 1024;
      const MAX_ARCHIVE_BYTES = process.env.VERCEL ? SERVERLESS_ZIP_BYTE_CAP : 64 * 1024 * 1024;
      let totalEstimatedBytes = 0;
      for (const { ev } of downloadableItems) {
        if (ev.fileId) {
          const rec = getEvidenceFileById(ev.fileId);
          totalEstimatedBytes += Number(rec?.fileSize || ev.fileSize || 0);
        } else if (typeof ev.dataUrl === 'string') {
          totalEstimatedBytes += Math.floor((ev.dataUrl.length * 3) / 4);
        }
      }
      if (totalEstimatedBytes > MAX_ARCHIVE_BYTES) {
        sendJson(res, 413, {
          ok: false,
          code: process.env.VERCEL ? 'ARCHIVE_TOO_LARGE_FOR_SERVERLESS' : 'ARCHIVE_TOO_LARGE',
          fallbackClientZip: Boolean(process.env.VERCEL),
          totalEstimatedBytes,
          fileCount: downloadableItems.length,
          error: process.env.VERCEL
            ? 'Ukuran gabungan berkas melampaui batas respons fungsi serverless; pengemasan ZIP dialihkan ke browser.'
            : 'Ukuran gabungan berkas eviden melebihi batas arsip ZIP server (64 MB). Saring unduhan per unit atau indikator.',
        });
        return true;
      }

      const storedPeriodsForZip = readKvStore('prp_periods', []).value;
      const matchedLivePeriodForZip = Array.isArray(storedPeriodsForZip)
        ? storedPeriodsForZip.find((p) => doesServerFormMatchPeriodObj(targetForm, p))
        : null;
      const resolvedZipPeriodLabel = String(
        matchedLivePeriodForZip?.label
        || targetForm.periodLabel
        || targetForm.period
        || reqPeriod
        || '2026',
      ).trim();
      const periodFolder = sanitizeFolderSegment(resolvedZipPeriodLabel || '2026');
      const zipEntries = [];
      const manifestStatusByIdx = new Array(allActiveEvidences.length).fill('');
      const CONCURRENCY = 4;
      let cursorIdx = 0;

      const loadWorker = async () => {
        while (cursorIdx < allActiveEvidences.length) {
          const idx = cursorIdx;
          cursorIdx += 1;
          const item = allActiveEvidences[idx];
          const { ev, unitCode, indicatorCode } = item;
          if (!hasBinaryMeta(ev)) {
            manifestStatusByIdx[idx] = 'TAUTAN_EKSTERNAL';
            continue;
          }
          try {
            let binBuf = null;
            let fileName = String(ev.fileName || ev.label || 'dokumen-bukti').trim();
            const extractedFileId = ev.fileId || (typeof ev.fileUrl === 'string' ? (ev.fileUrl.match(/\/api\/v1\/evidence\/file\/(evf_[a-f0-9]+)/i)?.[1] || '') : '');
            const inlineDataUrl = ev.dataUrl || ev.fileDataUrl || '';
            if (extractedFileId) {
              const loaded = await readEvidenceBinaryWithRemoteFallback(extractedFileId);
              if (loaded?.buffer) {
                const recordOwner = String(loaded.record?.ownerEmail || '').trim().toLowerCase();
                const expectedOwner = String(item.ownerEmail || '').trim().toLowerCase();
                if (!recordOwner || (expectedOwner && recordOwner !== expectedOwner)) {
                  manifestStatusByIdx[idx] = 'BERKAS_TIDAK_SAH';
                  continue;
                }
                binBuf = loaded.buffer;
                fileName = String(loaded.record?.originalName || loaded.record?.safeName || fileName);
              }
            } else if (typeof inlineDataUrl === 'string' && inlineDataUrl.includes(',')) {
              const b64Part = inlineDataUrl.slice(inlineDataUrl.indexOf(',') + 1);
              binBuf = Buffer.from(b64Part, 'base64');
            }
            if (!binBuf || binBuf.length === 0) {
              manifestStatusByIdx[idx] = 'BERKAS_TIDAK_DITEMUKAN';
              continue;
            }
            const cleanInd = sanitizeFolderSegment(indicatorCode.replace(/\./g, '_'));
            const safeBase = sanitizeZipEntryPath(fileName, 'bukti')
              .replace(/\//g, '_')
              .replace(/\s+/g, '_')
              .slice(0, 110) || 'bukti';
            const entryPath = sanitizeZipEntryPath(`${periodFolder}/${unitCode}/${cleanInd}_${safeBase}`);
            zipEntries.push({
              name: entryPath,
              data: binBuf,
              compress: false,
            });
            manifestStatusByIdx[idx] = entryPath;
          } catch {
            manifestStatusByIdx[idx] = 'GAGAL_MUAT_BERKAS';
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, allActiveEvidences.length) }, () => loadWorker()));
      if (zipEntries.length === 0) {
        sendJson(res, 404, {
          ok: false,
          error: 'Berkas fisik eviden tidak tersedia untuk dikemas ke arsip ZIP.',
        });
        return true;
      }

      const csvEsc = (val) => {
        const s = String(val ?? '');
        const safe = needsSpreadsheetEscape(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const manifestRows = allActiveEvidences.map((item, idx) => [
        idx + 1,
        item.indicatorCode,
        item.indicatorName,
        item.unitLabel,
        item.ownerEmail,
        item.ev.label || item.ev.fileName || '-',
        item.ev.fileId || item.ev.dataUrl ? 'Berkas' : 'Tautan',
        item.ev.status || 'PENDING',
        item.spiStatus,
        item.ev.sha256 || '-',
        item.ev.fileId || item.ev.dataUrl ? (manifestStatusByIdx[idx] || '-') : (item.ev.url || '-'),
      ]);
      // Untuk manifest SPI, pastikan indikator tervalidasi/diperiksa SPI tanpa lampiran berkas tetap tercantum agar baris audit tidak hilang.
      if (
        caller.role === 'spi'
        && !targetForm.renbangExplicitlyLocked
        && (!reqStatus || reqStatus === 'ALL')
        && (!reqUnitEmail || reqUnitEmail === 'all')
      ) {
        const coveredIndicatorIds = new Set(
          allActiveEvidences.map((item) => String(item.ev?.indicatorId || item.ev?.itemId || '')).filter(Boolean),
        );
        for (const [indId, indMeta] of indicatorMetaById.entries()) {
          if (coveredIndicatorIds.has(indId)) continue;
          if (reqIndicatorIdSet && !reqIndicatorIdSet.has(indId)) continue;
          if (reqPicCode && reqPicCode !== 'ALL' && !indMeta.allPics.includes(reqPicCode)) continue;
          const spiRec = spiItemsMap[indId] || null;
          const spiCode = String(spiRec?.verificationStatus || 'BELUM_DIPERIKSA');
          let approvedOwner = null;
          for (const [entryKey, subRec] of Object.entries(scopedWorkflow.submissions || {})) {
            if (!entryKey.startsWith(formPrefix) || !subRec || !['APPROVED', 'LOCKED'].includes(subRec.status)) continue;
            const ownerEmail = entryKey.slice(formPrefix.length).trim().toLowerCase();
            const unitInfo = unitByEmail.get(ownerEmail);
            const ownerAccount = findUserByEmail(ownerEmail);
            const ownerPicCodes = (Array.isArray(subRec?.picCodes) && subRec.picCodes.length > 0)
              ? subRec.picCodes
              : ((Array.isArray(unitInfo?.picCodes) && unitInfo.picCodes.length > 0) ? unitInfo.picCodes : (ownerAccount?.picCodes || []));
            const ownerCand = {
              role: ownerEmail === 'spi@itpln.ac.id' ? 'spi' : (ownerAccount?.role || 'kpi_only'),
              status: 'Aktif',
              email: ownerEmail,
              unit: subRec?.unit || unitInfo?.name || ownerAccount?.unit || '',
              picCodes: ownerPicCodes,
            };
            if (!canCallerEditKpiRow(indMeta.item, ownerCand)) continue;
            const subKeys = (indMeta.item?.subrows || []).map((sr) => sr.key);
            const hasFilledVal = subKeys.some((sk) => String(subRec?.values?.[sk] ?? '').trim() !== '');
            if (hasFilledVal || spiCode !== 'BELUM_DIPERIKSA') {
              approvedOwner = {
                unitLabel: ownerCand.unit || indMeta.primaryPic || '-',
                ownerEmail,
              };
              break;
            }
          }
          if (!approvedOwner && spiCode === 'BELUM_DIPERIKSA') continue;
          manifestRows.push([
            manifestRows.length + 1,
            indMeta.code,
            indMeta.indikator,
            approvedOwner?.unitLabel || indMeta.primaryPic || '-',
            approvedOwner?.ownerEmail || '-',
            'Tanpa lampiran bukti (disahkan Admin)',
            'Tanpa Bukti',
            '-',
            spiCode,
            '-',
            '-',
          ]);
        }
      }
      const manifestLines = [
        ['No', 'Kode Indikator', 'Indikator Kinerja', 'Unit Kerja', 'Email Pengunggah', 'Nama Bukti', 'Jenis', 'Status Admin', 'Status Pemeriksaan SPI', 'SHA-256', 'Lokasi di ZIP / Tautan'].map(csvEsc).join(','),
        ...manifestRows.map((cols) => cols.map(csvEsc).join(',')),
      ];
      zipEntries.unshift({
        name: sanitizeZipEntryPath(`${periodFolder}/MANIFEST_EVIDEN.csv`),
        data: Buffer.from(`\ufeff${manifestLines.join('\r\n')}`, 'utf8'),
        compress: false,
      });

      const zipBytes = buildZipBytes(zipEntries, { defaultCompress: false });
      const zipBuffer = Buffer.from(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
      const stamp = new Date().toISOString().slice(0, 10);
      const archiveFilename = `Eviden-KPI-ITPLN-${periodFolder}-${stamp}.zip`;
      appendAuditLog(
        'EVIDENCE_ZIP_DIUNDUH',
        `Mengunduh arsip ZIP eviden (${zipEntries.length - 1} berkas + manifest, periode ${resolvedZipPeriodLabel})`,
        caller.email,
        ip,
      );
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(zipBuffer.length),
        'Content-Disposition': `attachment; filename="${archiveFilename}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Archive-File-Count': String(zipEntries.length - 1),
      });
      res.end(zipBuffer);
      return true;
    }

    if (pathname === '/api/v1/reports/kpi/pdf' && (req.method === 'GET' || req.method === 'POST')) {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengunduh laporan PDF.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan dibatasi pada pemantauan Dashboard Eksekutif tanpa rincian isian maupun berkas eviden.' });
        return true;
      }
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const rawConfirmed = body?.confirmedOnly ?? urlObj.searchParams.get('confirmedOnly');
      const confirmedOnly = rawConfirmed === true || rawConfirmed === 'true' || rawConfirmed === '1';
      const params = {
        formId: body?.formId || urlObj.searchParams.get('formId') || '',
        period: body?.period || urlObj.searchParams.get('period') || '',
        unitEmail: body?.unitEmail || urlObj.searchParams.get('unitEmail') || '',
        scope: body?.scope || urlObj.searchParams.get('scope') || '',
        confirmedOnly,
        title: body?.title || '',
        scopeLabel: body?.scopeLabel || body?.unitLabel || '',
      };
      const reqOrigin = resolvePublicOrigin(req);
      const serverBuilt = buildServerKpiReportPayload(caller, params, reqOrigin, ip);
      const finalPayload = Array.isArray(body?.rows) && body.rows.length > 0 && caller.role === 'superadmin_prp'
        ? {
            ...serverBuilt,
            title: body.title || serverBuilt.title,
            period: body.period || serverBuilt.period,
            scopeLabel: body.scopeLabel || body.unitLabel || serverBuilt.scopeLabel,
            approvalStatus: body.approvalStatus || serverBuilt.approvalStatus,
            totalScore: body.totalScore ?? serverBuilt.totalScore,
            ...(body.columnHeaders ? { columnHeaders: body.columnHeaders } : {}),
            rows: enrichReportRowsWithServerEvidence(body.rows, serverBuilt.rows, {
              reqOrigin,
              caller,
              period: body.period || serverBuilt.period,
              ip,
            }),
          }
        : serverBuilt;

      const pdfBuffer = generateKpiPdfBuffer(finalPayload);
      const safeSlug = String(finalPayload.period || '2026').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const safeScope = String(finalPayload.scopeLabel || '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 42);
      const pdfFileName = safeScope
        ? `Laporan-KPI-ITPLN-${safeScope}-${safeSlug}.pdf`
        : `Laporan-KPI-ITPLN-${safeSlug}.pdf`;
      appendAuditLog('LAPORAN_PDF_DIUNDUH', `Ekspor PDF KPI periode ${finalPayload.period} (${finalPayload.scopeLabel})`, caller.email, ip);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${pdfFileName}"`,
        'Content-Length': String(pdfBuffer.length),
        'Cache-Control': 'no-store',
      });
      res.end(pdfBuffer);
      return true;
    }

    if (pathname === '/api/v1/reports/kpi/excel' && (req.method === 'GET' || req.method === 'POST')) {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengunduh laporan Excel.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan dibatasi pada pemantauan Dashboard Eksekutif tanpa rincian isian maupun berkas eviden.' });
        return true;
      }
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const rawConfirmed = body?.confirmedOnly ?? urlObj.searchParams.get('confirmedOnly');
      const confirmedOnly = rawConfirmed === true || rawConfirmed === 'true' || rawConfirmed === '1';
      const params = {
        formId: body?.formId || urlObj.searchParams.get('formId') || '',
        period: body?.period || urlObj.searchParams.get('period') || '',
        unitEmail: body?.unitEmail || urlObj.searchParams.get('unitEmail') || '',
        scope: body?.scope || urlObj.searchParams.get('scope') || '',
        confirmedOnly,
        title: body?.title || '',
        scopeLabel: body?.scopeLabel || body?.unitLabel || '',
      };
      const reqOrigin = resolvePublicOrigin(req);
      const serverBuilt = buildServerKpiReportPayload(caller, params, reqOrigin, ip);
      const finalPayload = Array.isArray(body?.rows) && body.rows.length > 0 && caller.role === 'superadmin_prp'
        ? {
            ...serverBuilt,
            title: body.title || serverBuilt.title,
            period: body.period || serverBuilt.period,
            scopeLabel: body.scopeLabel || body.unitLabel || serverBuilt.scopeLabel,
            approvalStatus: body.approvalStatus || serverBuilt.approvalStatus,
            totalScore: body.totalScore ?? serverBuilt.totalScore,
            ...(body.columnHeaders ? { columnHeaders: body.columnHeaders } : {}),
            rows: enrichReportRowsWithServerEvidence(body.rows, serverBuilt.rows, {
              reqOrigin,
              caller,
              period: body.period || serverBuilt.period,
              ip,
            }),
          }
        : serverBuilt;

      const excelBuffer = generateKpiXlsxBuffer(finalPayload);
      const safeSlug = String(finalPayload.period || '2026').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const safeScope = String(finalPayload.scopeLabel || '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 42);
      const xlsxFileName = safeScope
        ? `Rekap-KPI-ITPLN-${safeScope}-${safeSlug}.xlsx`
        : `Rekap-KPI-ITPLN-${safeSlug}.xlsx`;
      appendAuditLog('LAPORAN_EXCEL_DIUNDUH', `Ekspor Excel (.xlsx) KPI periode ${finalPayload.period} (${finalPayload.scopeLabel})`, caller.email, ip);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${xlsxFileName}"`,
        'Content-Length': String(excelBuffer.length),
        'Cache-Control': 'no-store',
      });
      res.end(excelBuffer);
      return true;
    }

    if (pathname === '/api/v1/spi/audit' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memuat data audit SPI.' });
        return true;
      }
      if (!['spi', 'superadmin_prp'].includes(caller.role)) {
        sendJson(res, 403, { ok: false, error: 'Akses ditolak: Hanya SPI dan Admin yang dapat membaca catatan audit SPI.' });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        spiAudit: readSpiAuditRecords(),
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/spi/audit' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      appendAuditLog(
        'SECURITY_VIOLATION',
        `Percobaan penulisan evaluasi/umpan balik SPI oleh ${caller.email} (${caller.role}) ditolak karena kebijakan Read-Only SPI.`,
        caller.email,
        ip,
      );
      sendJson(res, 403, {
        ok: false,
        error: 'Akses ditolak: Akun Verifikasi SPI bersifat ketat Hanya Lihat (Read-Only) tanpa wewenang mengedit data, mengubah status, maupun mengisi umpan balik.',
      });
      return true;
    }

    if (pathname === '/api/v1/spi/inspection' && req.method === 'POST') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memperbarui status pemeriksaan SPI.' });
        return true;
      }
      if (caller.role !== 'spi') {
        appendAuditLog(
          'SECURITY_VIOLATION',
          `Percobaan ubah status pemeriksaan SPI oleh peran non-SPI (${caller.email}, ${caller.role}) ditolak.`,
          caller.email,
          ip,
        );
        sendJson(res, 403, {
          ok: false,
          error: 'Akses ditolak: Hanya akun Auditor SPI yang berwenang menetapkan Status Pemeriksaan SPI.',
        });
        return true;
      }
      const sysCfgOnSpi = readKvStore('prp_system_config', {}).value || {};
      if (sysCfgOnSpi.maintenanceMode) {
        sendJson(res, 503, {
          ok: false,
          error: 'Sistem sedang dalam pemeliharaan; pembaruan status pemeriksaan SPI sementara dinonaktifkan.',
        });
        return true;
      }
      const body = (await readJsonBody(req)) || {};
      const ALLOWED_SPI_INSPECTION_STATUSES = new Set([
        'BELUM_DIPERIKSA',
        'SESUAI_BUKTI',
        'PERLU_KLARIFIKASI',
        'TEMUAN_AUDIT',
      ]);
      const rawStatusInput = String(body.verificationStatus ?? '').trim().toUpperCase();
      const indicatorId = String(body.indicatorId || '').trim().slice(0, 64);
      if (!indicatorId) {
        sendJson(res, 400, { ok: false, error: 'Identitas indikator wajib diisi.' });
        return true;
      }
      const hasAuditNoteField = Object.prototype.hasOwnProperty.call(body, 'auditNote');
      const rawAuditNoteInput = hasAuditNoteField ? String(body.auditNote ?? '').trim().slice(0, 500) : null;

      const wf = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {} }).value || {};
      const forms = Array.isArray(wf.forms) ? wf.forms : [];
      const reqFormId = String(body.formId || '').trim();
      const reqPeriod = String(body.period || '').trim();
      const targetForm = reqFormId
        ? (forms.find((f) => String(f?.id || '') === reqFormId) || null)
        : (reqPeriod
          ? (forms.find((f) => (
            String(f?.periodId || '').trim().toLowerCase() === reqPeriod.toLowerCase()
            || String(f?.period || '').trim().toLowerCase() === reqPeriod.toLowerCase()
            || String(f?.periodLabel || '').trim().toLowerCase() === reqPeriod.toLowerCase()
          )) || null)
          : (forms[forms.length - 1] || null));
      if (!targetForm) {
        sendJson(res, 404, { ok: false, error: 'Formulir evaluasi KPI periode target tidak ditemukan.' });
        return true;
      }

      const archivedCheck = checkPeriodArchivedForSpi([
        targetForm.periodId,
        targetForm.period,
        targetForm.periodLabel,
        reqPeriod,
      ]);
      if (archivedCheck.archived) {
        sendJson(res, 403, {
          ok: false,
          error: archivedCheck.reason,
        });
        return true;
      }

      // Bila hanya menyimpan catatan tanpa mengirim status baru, pertahankan status pemeriksaan SPI saat ini (default BELUM_DIPERIKSA)
      // dan bila auditNote tidak disertakan pada payload, pertahankan catatan SPI yang sudah tersimpan.
      const existingSpiItems = readSpiAuditRecords()?.byForm?.[targetForm.id]?.items || {};
      const existingStatus = String(existingSpiItems[indicatorId]?.verificationStatus || 'BELUM_DIPERIKSA').trim().toUpperCase();
      const auditNote = hasAuditNoteField
        ? rawAuditNoteInput
        : String(existingSpiItems[indicatorId]?.auditNote ?? '').trim().slice(0, 500);
      const verificationStatus = rawStatusInput || (ALLOWED_SPI_INSPECTION_STATUSES.has(existingStatus) ? existingStatus : 'BELUM_DIPERIKSA');
      if (!ALLOWED_SPI_INSPECTION_STATUSES.has(verificationStatus)) {
        sendJson(res, 400, {
          ok: false,
          error: 'Status pemeriksaan SPI tidak valid. Gunakan: BELUM_DIPERIKSA, SESUAI_BUKTI, PERLU_KLARIFIKASI, atau TEMUAN_AUDIT.',
        });
        return true;
      }

      const targetItem = (targetForm.sections || [])
        .flatMap((sec) => sec.items || [])
        .find((it) => String(it?.id || '') === indicatorId);
      if (!targetItem) {
        sendJson(res, 404, { ok: false, error: `Indikator ${indicatorId} tidak ditemukan pada formulir periode ${targetForm.period}.` });
        return true;
      }

      if (targetForm.renbangExplicitlyLocked) {
        sendJson(res, 403, {
          ok: false,
          error: 'Status pemeriksaan SPI tidak dapat diubah karena pengesahan rekapitulasi periode sedang dibuka kembali oleh Admin.',
        });
        return true;
      }

      // Pastikan indikator memiliki data disahkan Admin dari PIC yang berwenang,
      // serta tolak mutasi jika unit pemilik indikator telah dikunci final (LOCKED).
      const formPrefix = `${targetForm.id}:`;
      const subKeysForItem = new Set((targetItem.subrows || []).map((sr) => sr.key).filter(Boolean));
      const formUnits = Array.isArray(targetForm.units) ? targetForm.units : [];
      const resolveCandidateForEntryKey = (entryKey, subVal) => {
        const emailPart = entryKey.slice(formPrefix.length).trim().toLowerCase();
        const unitMeta = formUnits.find((u) => String(u?.email || '').trim().toLowerCase() === emailPart);
        const account = emailPart ? findUserByEmail(emailPart) : null;
        return {
          role: emailPart === 'spi@itpln.ac.id' ? 'spi' : (account?.role || 'kpi_only'),
          status: 'Aktif',
          email: emailPart,
          unit: subVal?.unit || unitMeta?.name || account?.unit || '',
          picCodes: (Array.isArray(subVal?.picCodes) && subVal.picCodes.length > 0)
            ? subVal.picCodes
            : (Array.isArray(unitMeta?.picCodes) && unitMeta.picCodes.length > 0 ? unitMeta.picCodes : (account?.picCodes || [])),
        };
      };

      let hasApprovedDataForIndicator = false;
      let hasLockedContributor = false;

      for (const [entryKey, subVal] of Object.entries(wf.submissions || {})) {
        if (!entryKey.startsWith(formPrefix) || !subVal) continue;
        if (!['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
        const cand = resolveCandidateForEntryKey(entryKey, subVal);
        if (!canCallerEditKpiRow(targetItem, cand)) continue;
        // Jika unit PIC utama pemilik indikator telah dikunci final (LOCKED), indikator wajib terkunci bahkan bila nilainya diisi lewat override Admin
        if (subVal.status === 'LOCKED') {
          hasLockedContributor = true;
        }
        const vals = subVal.values || {};
        const hasVal = [...subKeysForItem].some((sk) => vals[sk] !== undefined && vals[sk] !== null && String(vals[sk]).trim() !== '');
        const evList = Array.isArray(wf.evidence?.[entryKey]) ? wf.evidence[entryKey] : [];
        const hasEv = evList.some((ev) => String(ev?.indicatorId || '') === indicatorId);
        if (!hasVal && !hasEv) continue;

        hasApprovedDataForIndicator = true;
      }

      const formValidationSummary = evaluateRenbangValidationForForm(targetForm, wf);
      const canUseAdminOverridesForSpi = Boolean(
        (targetForm.renbangValidatedFinal || formValidationSummary.isValidated100) && !targetForm.renbangExplicitlyLocked,
      );
      const adminOvrVals = wf.adminOverrides?.[targetForm.id]?.values || {};
      const hasAdminOverrideData = canUseAdminOverridesForSpi && [...subKeysForItem].some(
        (sk) => adminOvrVals[sk] !== undefined && adminOvrVals[sk] !== null && String(adminOvrVals[sk]).trim() !== '',
      );
      if (hasAdminOverrideData) {
        hasApprovedDataForIndicator = true;
      }

      if (hasLockedContributor) {
        sendJson(res, 403, {
          ok: false,
          error: 'Status pemeriksaan SPI tidak dapat diubah karena unit pemilik indikator telah dikunci final (LOCKED) oleh Admin.',
        });
        return true;
      }

      if (!hasApprovedDataForIndicator) {
        sendJson(res, 403, {
          ok: false,
          error: 'Status pemeriksaan SPI hanya dapat ditetapkan pada indikator yang sudah disahkan Admin.',
        });
        return true;
      }

      const savedRecord = upsertSpiAuditRecord(
        targetForm.id,
        {
          period: targetForm.period || reqPeriod || '2026',
          items: {
            [indicatorId]: {
              verificationStatus,
              auditNote,
              evidenceChecked: verificationStatus !== 'BELUM_DIPERIKSA',
            },
          },
        },
        caller.email,
        ip,
        { skipAuditLog: true },
      );
      appendAuditLog(
        'SPI_INSPECTION_UPDATED',
        `Status pemeriksaan SPI indikator ${indicatorId} (${targetForm.periodLabel || targetForm.period}) -> ${verificationStatus}${auditNote ? ` (${auditNote})` : ''}`,
        caller.email,
        ip,
      );
      const fullSpiAudit = readSpiAuditRecords();
      const recentAudit = listAuditLogs(80);
      schedulePostCommit(() => {
        publishRealtimeEvent('state:updated', {
          updatedKeys: ['prp_spi_audit_v1'],
          actor: { email: caller.email, name: caller.name, role: caller.role },
          originClientId: String(req.headers?.['x-client-id'] || body.clientId || ''),
          stores: { prp_spi_audit_v1: fullSpiAudit },
          audit: recentAudit,
          at: new Date().toISOString(),
        });
      });
      sendJson(res, 200, {
        ok: true,
        formId: targetForm.id,
        period: targetForm.period,
        indicatorId,
        record: savedRecord,
        spiAudit: fullSpiAudit,
        audit: recentAudit,
        serverTime: new Date().toISOString(),
      });
      return true;
    }

      if (pathname === '/api/v1/kpi/periods/reset' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mereset data periode.' });
        return true;
      }
      if (caller.role !== 'superadmin_prp') {
        appendAuditLog(
          'SECURITY_VIOLATION',
          `Percobaan Reset Data Periode tanpa otoritas Admin oleh ${caller.email} (${caller.role})`,
          caller.email,
          ip,
        );
        sendJson(res, 403, { ok: false, error: 'Akses ditolak: Hanya Superadmin PRP (Admin) yang berwenang mereset data periode.' });
        return true;
      }
      const body = (await readJsonBody(req)) || {};
      const reqFormId = String(body.formId || '').trim();
      const reqPeriod = String(body.period || '').trim();
      const confirmText = String(body.confirmText || '').trim();
      if (!confirmText || (confirmText.toUpperCase() !== 'RESET' && (!reqPeriod || confirmText.toLowerCase() !== reqPeriod.toLowerCase()))) {
        sendJson(res, 400, {
          ok: false,
          error: 'Konfirmasi tidak valid. Ketik "RESET" untuk mengonfirmasi pembersihan data periode.',
        });
        return true;
      }

      const existingWfRecord = readKvStore('prp_kpi_distribution_v1', {
        forms: [],
        submissions: {},
        drafts: {},
        evidence: {},
        adminOverrides: {},
        revisions: {},
      });
      const wf = existingWfRecord.value || {};
      const forms = Array.isArray(wf.forms) ? wf.forms : [];
      const targetForm = (reqFormId && forms.find((f) => String(f?.id || '') === reqFormId))
        || forms.find((f) => reqPeriod && (
          String(f?.periodId || '').trim().toLowerCase() === reqPeriod.toLowerCase()
          || String(f?.period || '').trim().toLowerCase() === reqPeriod.toLowerCase()
          || String(f?.periodLabel || '').trim().toLowerCase() === reqPeriod.toLowerCase()
        ))
        || null;

      if (!targetForm) {
        sendJson(res, 404, { ok: false, error: 'Formulir periode evaluasi target tidak ditemukan pada server.' });
        return true;
      }

      const targetFormId = String(targetForm.id);
      const targetPrefix = `${targetFormId}:`;
      const nowIso = new Date().toISOString();

      // Kumpulkan fileId milik periode target sekaligus fileId yang masih dipakai periode lain
      const targetFileIds = new Set();
      const keepFileIds = new Set();
      for (const [k, evArr] of Object.entries(wf.evidence || {})) {
        if (!Array.isArray(evArr)) continue;
        const belongsToTarget = k.startsWith(targetPrefix);
        for (const ev of evArr) {
          const fid = String(ev?.fileId || '').trim();
          if (!fid) continue;
          if (belongsToTarget) targetFileIds.add(fid);
          else keepFileIds.add(fid);
        }
      }

      const removedSubmissionsCount = Object.keys(wf.submissions || {}).filter((k) => k.startsWith(targetPrefix)).length;
      const removedDraftsCount = Object.keys(wf.drafts || {}).filter((k) => k.startsWith(targetPrefix)).length;
      const removedEvidenceCount = Object.entries(wf.evidence || {})
        .filter(([k]) => k.startsWith(targetPrefix))
        .reduce((sum, [, arr]) => sum + (Array.isArray(arr) ? arr.length : 0), 0);

      const nextForms = forms.map((f) => {
        if (String(f?.id || '') !== targetFormId) return f;
        const cleaned = {
          ...f,
          resetAt: nowIso,
          sharedValues: {},
          renbangValidatedFinal: false,
          renbangExplicitlyLocked: false,
          renbangValidatedAt: null,
          renbangValidatedBy: null,
          renbangValidatedByName: null,
          renbangValidationNote: '',
        };
        delete cleaned.renbangValidationSummary;
        return cleaned;
      });
      const nextSubmissions = Object.fromEntries(
        Object.entries(wf.submissions || {}).filter(([k]) => !k.startsWith(targetPrefix)),
      );
      const nextDrafts = Object.fromEntries(
        Object.entries(wf.drafts || {}).filter(([k]) => !k.startsWith(targetPrefix)),
      );
      const nextEvidence = Object.fromEntries(
        Object.entries(wf.evidence || {}).filter(([k]) => !k.startsWith(targetPrefix)),
      );
      const nextOverrides = { ...(wf.adminOverrides || {}) };
      delete nextOverrides[targetFormId];
      const nextRevisions = { ...(wf.revisions || {}) };
      delete nextRevisions[targetFormId];
      const nextWorkflowRev = (Number(wf.workflowRevision) || 0) + 1;

      const nextWorkflow = {
        ...wf,
        forms: nextForms,
        submissions: nextSubmissions,
        drafts: nextDrafts,
        evidence: nextEvidence,
        adminOverrides: nextOverrides,
        revisions: nextRevisions,
        workflowRevision: Math.max(1, nextWorkflowRev),
      };

      const sanitizedPeriodFolder = sanitizeFolderSegment(targetForm.period || targetForm.periodId || reqPeriod || '2026');
      const otherFormsShareSamePeriodFolder = forms.some(
        (f) => String(f?.id || '') !== targetFormId
          && sanitizeFolderSegment(f?.period || f?.periodId || '') === sanitizedPeriodFolder,
      );

      let deletedSpiCount = 0;
      let deletedFileRecords = [];
      const db = getDatabase();
      db.exec('SAVEPOINT sp_period_reset');
      try {
        writeKvStore('prp_kpi_distribution_v1', nextWorkflow, caller.email);
        const spiResetRes = deleteSpiAuditRecordForForm(targetFormId, caller.email);
        deletedSpiCount = spiResetRes.deletedCount;

        const evDeleteRes = deleteEvidenceFilesForPeriod({
          period: otherFormsShareSamePeriodFolder ? '' : sanitizedPeriodFolder,
          fileIds: [...targetFileIds],
          keepFileIds,
        });
        deletedFileRecords = evDeleteRes.records || [];

        // Bersihkan notifikasi & siaran aktif terkait periode yang direset secara konsisten untuk seluruh peran (Admin, SPI, Unit PIC)
        const existingNotifs = readKvStore('prp_notifications_v1', []).value;
        if (Array.isArray(existingNotifs) && existingNotifs.length > 0) {
          const targetPeriodTokens = new Set(
            [targetForm.period, targetForm.periodId, targetForm.periodLabel]
              .map((v) => String(v || '').trim().toLowerCase())
              .filter(Boolean),
          );
          const targetYears = new Set(
            [targetForm.period, targetForm.periodId, targetForm.periodLabel]
              .flatMap((v) => String(v || '').match(/\b(20\d{2})\b/g) || []),
          );
          const cleanedNotifs = existingNotifs.filter((n) => {
            if (!n || typeof n !== 'object') return false;
            if (n.meta?.formId && String(n.meta.formId) === targetFormId) return false;
            const notifPeriod = String(n.period || n.meta?.period || '').trim().toLowerCase();
            // Pertahankan hanya notifikasi yang secara eksplisit ditandai milik periode LAIN
            if (notifPeriod) {
              const matchesExact = targetPeriodTokens.has(notifPeriod);
              const notifYears = notifPeriod.match(/\b(20\d{2})\b/g) || [];
              const matchesYear = notifYears.length > 0 && notifYears.some((y) => targetYears.has(y));
              return !(matchesExact || matchesYear);
            }
            // Notifikasi periode/siaran/sistem tanpa tag periode eksplisit dibersihkan agar bel Admin, SPI, dan PIC kembali 0 seragam
            return false;
          });
          if (cleanedNotifs.length !== existingNotifs.length) {
            writeKvStore('prp_notifications_v1', cleanedNotifs, caller.email);
          }
        }
        // Nonaktifkan seluruh siaran aktif pada siklus yang direset agar keadaan bersih seragam lintas peran
        db.prepare('UPDATE broadcasts SET active = 0 WHERE active = 1').run();

        appendAuditLog(
          'KPI_PERIOD_RESET',
          `Reset Data Periode ${targetForm.periodLabel || targetForm.period} (${targetFormId}) oleh Admin: ${removedSubmissionsCount} pengajuan, ${removedDraftsCount} draf, ${removedEvidenceCount} bukti (${deletedFileRecords.length} berkas server), dan ${deletedSpiCount} catatan audit SPI dibersihkan.`,
          caller.email,
          ip,
        );
        db.exec('RELEASE SAVEPOINT sp_period_reset');
      } catch (err) {
        try {
          db.exec('ROLLBACK TO SAVEPOINT sp_period_reset');
          db.exec('RELEASE SAVEPOINT sp_period_reset');
        } catch {
          // Abaikan bila savepoint sudah dilepas
        }
        throw err;
      }

      const { stores: allStoresAfterReset, meta: allMetaAfterReset } = readAllKvStores();
      const recentAuditAfterReset = listAuditLogs(80);
      const updatedResetKeys = ['prp_kpi_distribution_v1', 'prp_spi_audit_v1', 'prp_notifications_v1'];
      const resetSnapshotStores = Object.fromEntries(updatedResetKeys.map((k) => [k, allStoresAfterReset[k]]));
      const resetSnapshotMeta = Object.fromEntries(updatedResetKeys.map((k) => [k, allMetaAfterReset[k]]));
      const deletedFileIds = deletedFileRecords.map((r) => r.fileId).filter(Boolean);

      schedulePostCommit(() => {
        deleteEvidenceFilesFromDisk(deletedFileRecords);
        if (deletedFileIds.length > 0) {
          deleteEvidenceBlobsFromRemote(deletedFileIds).catch(() => undefined);
        }
        publishRealtimeEvent('state:updated', {
          updatedKeys: updatedResetKeys,
          actor: { email: caller.email, name: caller.name, role: caller.role },
          originClientId: String(req.headers?.['x-client-id'] || body.clientId || ''),
          stores: resetSnapshotStores,
          meta: resetSnapshotMeta,
          audit: recentAuditAfterReset,
          at: new Date().toISOString(),
        });
        publishBroadcastListSync();
        publishAuditLogEvent(recentAuditAfterReset.slice(0, 25));
      });

      const { stores: responseStores, meta: responseMeta } = sanitizeStoresAndMetaForCaller(
        allStoresAfterReset,
        allMetaAfterReset,
        caller,
      );

      sendJson(res, 200, {
        ok: true,
        formId: targetFormId,
        period: targetForm.period,
        periodLabel: targetForm.periodLabel || targetForm.period,
        summary: {
          removedSubmissions: removedSubmissionsCount,
          removedDrafts: removedDraftsCount,
          removedEvidences: removedEvidenceCount,
          removedServerFiles: deletedFileRecords.length,
          removedSpiRecords: deletedSpiCount,
        },
        stores: responseStores,
        meta: responseMeta,
        audit: recentAuditAfterReset,
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/sync/push' && req.method === 'POST') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk menyinkronkan data ke server pusat.' });
        return true;
      }

      const sysCfgOnPush = readKvStore('prp_system_config', {}).value || {};
      if (sysCfgOnPush.maintenanceMode && caller.role !== 'superadmin_prp') {
        sendJson(res, 503, {
          ok: false,
          error: 'Sistem sedang dalam pemeliharaan; penyimpanan perubahan sementara dinonaktifkan.',
        });
        return true;
      }

      const body = await readJsonBody(req);
      const incomingStores = body.stores && typeof body.stores === 'object' ? body.stores : {};

      if (caller.role === 'pimpinan') {
        appendAuditLog(
          'SECURITY_VIOLATION',
          `Percobaan tulis data melalui sync/push oleh akun Pimpinan (${caller.email}) ditolak (Hanya Lihat).`,
          caller.email,
          ip,
        );
        sendJson(res, 403, {
          ok: false,
          error: 'Akun Pimpinan / Rektorat bersifat ketat Hanya Lihat (View-Only) tanpa hak input atau ubah data.',
        });
        return true;
      }

      // Akun SPI hanya diizinkan menyinkronkan input KPI mandiri milik spi@itpln.ac.id (bila memiliki picCodes SPI);
      // segala upaya mutasi notifikasi umum, email outbox, konfigurasi, atau data unit lain diblokir ketat (403 Read-Only).
      if (caller.role === 'spi') {
        const hasSpiPic = Array.isArray(caller.picCodes) && caller.picCodes.some((c) => String(c).toUpperCase() === 'SPI');
        const storeKeys = Object.keys(incomingStores);
        const hasDisallowedStoreKey = storeKeys.some(
          (k) => k !== 'prp_kpi_distribution_v1' && k !== 'prp_notifications_v1',
        );
        if (!hasSpiPic || hasDisallowedStoreKey) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan mutasi data oleh akun SPI (${caller.email}) ditolak (Read-Only terhadap unit lain).`,
            caller.email,
            ip,
          );
          sendJson(res, 403, {
            ok: false,
            error: 'Akun SPI bersifat ketat Hanya Lihat (Read-Only) terhadap data unit lain dan konfigurasi sistem.',
          });
          return true;
        }
        if (Array.isArray(incomingStores.prp_notifications_v1)) {
          const existingIds = new Set(
            (readKvStore('prp_notifications_v1', []).value || []).map((n) => n?.id).filter(Boolean),
          );
          const newItems = incomingStores.prp_notifications_v1.filter((n) => n?.id && !existingIds.has(n.id));
          const illegalNotif = newItems.some(
            (n) => String(n.actorEmail || '').toLowerCase() !== caller.email.toLowerCase() || n.kind !== 'SUBMISSION_STATUS',
          );
          if (illegalNotif) {
            appendAuditLog(
              'SECURITY_VIOLATION',
              `Percobaan tulis notifikasi tidak sah oleh akun SPI (${caller.email}) ditolak.`,
              caller.email,
              ip,
            );
            sendJson(res, 403, {
              ok: false,
              error: 'Akses ditolak: Akun SPI tidak berwenang menerbitkan notifikasi sistem umum.',
            });
            return true;
          }
        }
      }

      const expectedVersions = body.expectedVersions && typeof body.expectedVersions === 'object' ? body.expectedVersions : {};
      const clientId = String(req.headers?.['x-client-id'] || body.clientId || '');
      const updatedKeys = [];
      const pendingPushNotifications = [];

      const db = getDatabase();
      db.exec('SAVEPOINT sp_sync_push');
      try {
        for (const [storeKey, incomingVal] of Object.entries(incomingStores)) {
          if (!ALLOWED_SYNC_KEYS.has(storeKey)) continue;

          if (storeKey === 'prp_spi_audit_v1') {
            db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
            db.exec('RELEASE SAVEPOINT sp_sync_push');
            sendJson(res, 403, {
              ok: false,
              error: 'Akses ditolak: Catatan audit SPI bersifat Hanya Lihat (Read-Only).',
            });
            return true;
          }

          if (storeKey === 'prp_notifications_v1' || storeKey === 'prp_email_outbox_v1') {
            if (Array.isArray(incomingVal)) {
              const existingList = readKvStore(storeKey, []).value;
              const mergedMap = new Map();
              (Array.isArray(existingList) ? existingList : []).forEach((item) => {
                if (item?.id) mergedMap.set(item.id, item);
              });
              const callerEmailLower = caller.email.toLowerCase();
              if (caller.role !== 'superadmin_prp') {
                const newIncoming = incomingVal.filter((item) => item?.id && !mergedMap.has(item.id));
                if (storeKey === 'prp_notifications_v1' && newIncoming.length > 0) {
                  const hasIllegalUnitNotif = newIncoming.some((n) => {
                    const rawActor = String(n.actorEmail || '').trim().toLowerCase();
                    const actorOk = !rawActor || rawActor === callerEmailLower;
                    const tType = String(n.targetType || '').toUpperCase();
                    const tVal = String(n.targetValue || '').trim().toLowerCase();
                    const targetOk =
                      (tType === 'ROLE' && tVal === 'superadmin_prp')
                      || (tType === 'USER' && tVal === 'admin@itpln.ac.id');
                    const kindOk = n.kind !== 'BROADCAST' && n.kind !== 'REVISION';
                    const rawActionUrl = typeof n.actionUrl === 'string' ? n.actionUrl.trim() : '';
                    const actionUrlOk = !rawActionUrl || /^\/(?!\/)[^\r\n]*$/.test(rawActionUrl);
                    return !actorOk || !targetOk || !kindOk || !actionUrlOk;
                  });
                  if (hasIllegalUnitNotif) {
                    db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
                    db.exec('RELEASE SAVEPOINT sp_sync_push');
                    appendAuditLog(
                      'SECURITY_VIOLATION',
                      `Percobaan penerbitan notifikasi lintas unit tidak sah oleh ${caller.email}`,
                      caller.email,
                      ip,
                    );
                    sendJson(res, 403, {
                      ok: false,
                      error: 'Akses ditolak: Akun unit hanya diizinkan mengirim notifikasi pengajuan kepada Admin.',
                    });
                    return true;
                  }
                }
                if (storeKey === 'prp_email_outbox_v1' && newIncoming.length > 0) {
                  const registeredEmails = new Set(
                    listAllUsers()
                      .filter((u) => u.status !== 'Nonaktif')
                      .map((u) => String(u.email || '').trim().toLowerCase()),
                  );
                  const hasIllegalOutbox = newIncoming.some((m) => {
                    const actorOk = !m.actorEmail || String(m.actorEmail).trim().toLowerCase() === callerEmailLower;
                    const toList = Array.isArray(m.toEmails) ? m.toEmails : [];
                    const recipientsOk = toList.every((addr) => registeredEmails.has(String(addr || '').trim().toLowerCase()));
                    return !actorOk || !recipientsOk;
                  });
                  if (hasIllegalOutbox) {
                    db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
                    db.exec('RELEASE SAVEPOINT sp_sync_push');
                    appendAuditLog(
                      'SECURITY_VIOLATION',
                      `Percobaan pencatatan outbox email tidak sah oleh ${caller.email}`,
                      caller.email,
                      ip,
                    );
                    sendJson(res, 403, {
                      ok: false,
                      error: 'Akses ditolak: Entri outbox email tidak valid untuk otoritas unit.',
                    });
                    return true;
                  }
                }
              }

              const newNotificationItems = [];
              incomingVal.forEach((item) => {
                if (!item?.id) return;
                const prev = mergedMap.get(item.id);
                if (!prev) {
                  const baseNew = caller.role === 'superadmin_prp'
                    ? {
                        ...item,
                        ...(item.actionUrl !== undefined ? { actionUrl: sanitizeRelativeActionUrl(item.actionUrl, '/internal') } : {}),
                      }
                    : {
                        ...item,
                        actorEmail: caller.email,
                        actionUrl: sanitizeRelativeActionUrl(item.actionUrl, '/internal'),
                        targetEmails: [],
                        emailRecipients: [],
                        targetRoles: [],
                        targetPicCodes: [],
                      };
                  const actorLower = String(baseNew.actorEmail || '').trim().toLowerCase();
                  const initialReadBy = storeKey === 'prp_notifications_v1'
                    ? Array.from(new Set([
                        ...(Array.isArray(baseNew.readBy) ? baseNew.readBy.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean) : []),
                        ...(actorLower ? [actorLower] : []),
                      ]))
                    : baseNew.readBy;
                  const normalizedNew = storeKey === 'prp_notifications_v1'
                    ? { ...baseNew, readBy: initialReadBy }
                    : baseNew;
                  mergedMap.set(item.id, normalizedNew);
                  if (storeKey === 'prp_notifications_v1') {
                    newNotificationItems.push(normalizedNew);
                  }
                } else if (storeKey === 'prp_email_outbox_v1') {
                  const preserveGatewayStatus = ['TERKIRIM_GATEWAY', 'GAGAL_GATEWAY', 'TERCATAT_OUTBOX_AUDIT'].includes(prev.status)
                    && (!item.status || item.status === 'TERCATAT_AUDIT_EMAIL' || item.status === 'TERCATAT_OUTBOX_AUDIT');
                  if (caller.role === 'superadmin_prp') {
                    mergedMap.set(item.id, {
                      ...prev,
                      ...item,
                      status: preserveGatewayStatus ? prev.status : (item.status || prev.status),
                      deliveryStatus: preserveGatewayStatus ? (prev.deliveryStatus || item.deliveryStatus) : (item.deliveryStatus || prev.deliveryStatus),
                    });
                  } else {
                    mergedMap.set(item.id, prev);
                  }
                } else if (caller.role === 'superadmin_prp') {
                  const readBy = Array.from(new Set([
                    ...(Array.isArray(prev.readBy) ? prev.readBy : []),
                    ...(Array.isArray(item.readBy) ? item.readBy : []),
                  ]));
                  mergedMap.set(item.id, { ...prev, ...item, readBy });
                } else {
                  const prevReadBy = Array.isArray(prev.readBy) ? prev.readBy : [];
                  const wantsSelfRead = Array.isArray(item.readBy)
                    && item.readBy.some((r) => String(r || '').trim().toLowerCase() === callerEmailLower);
                  const alreadyRead = prevReadBy.some((r) => String(r || '').trim().toLowerCase() === callerEmailLower);
                  const readBy = wantsSelfRead && !alreadyRead ? [...prevReadBy, callerEmailLower] : prevReadBy;
                  mergedMap.set(item.id, { ...prev, readBy });
                }
              });
              const rawMergedList = Array.from(mergedMap.values())
                .sort((a, b) => String(b.createdAt || b.sentAt || '').localeCompare(String(a.createdAt || a.sentAt || '')))
                .slice(0, 250);
              const mergedList = storeKey === 'prp_notifications_v1'
                ? dedupeNotificationsList(rawMergedList)
                : rawMergedList;
              const result = writeKvStore(storeKey, mergedList, caller.email);
              if (result.changed) {
                updatedKeys.push(storeKey);
              }
              if (newNotificationItems.length > 0) {
                pendingPushNotifications.push(...newNotificationItems.slice(0, 5));
              }
            }
            continue;
          }

          if (SUPERADMIN_ONLY_KEYS.has(storeKey)) {
            if (caller.role !== 'superadmin_prp') {
              db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
              db.exec('RELEASE SAVEPOINT sp_sync_push');
              appendAuditLog(
                'SECURITY_VIOLATION',
                `Percobaan tulis store ${storeKey} oleh non-superadmin (${caller.email})`,
                caller.email,
                ip,
              );
              sendJson(res, 403, {
                ok: false,
                error: `Akses ditolak: Hanya Admin yang berwenang mengubah konfigurasi ${storeKey}.`,
              });
              return true;
            }
            const existingConfigRec = readKvStore(storeKey, null);
            const expectedConfigVer = Number(expectedVersions[storeKey]);
            if (
              Number.isFinite(expectedConfigVer)
              && expectedConfigVer > 0
              && Number(existingConfigRec?.version || 0) > expectedConfigVer
            ) {
              const incomingSerializedCheck = JSON.stringify(incomingVal ?? null);
              const existingSerializedCheck = JSON.stringify(existingConfigRec?.value ?? null);
              if (incomingSerializedCheck === existingSerializedCheck) {
                continue;
              }
              db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
              db.exec('RELEASE SAVEPOINT sp_sync_push');
              const { stores: freshStores, meta: freshMeta } = readAllKvStores();
              const { stores: safeFreshStores, meta: safeFreshMeta } = sanitizeStoresAndMetaForCaller(freshStores, freshMeta, caller);
              sendJson(res, 409, {
                ok: false,
                code: 'VERSION_CONFLICT',
                conflictKey: storeKey,
                expectedVersion: expectedConfigVer,
                serverVersion: existingConfigRec.version,
                error: `Konflik versi pada ${storeKey}: data di server sudah diperbarui (v${existingConfigRec.version} > v${expectedConfigVer}). Memuat state terbaru agar tidak ada data tertimpa.`,
                stores: safeFreshStores,
                meta: safeFreshMeta,
                audit: filterAuditLogsForCaller(listAuditLogs(80), caller),
                serverTime: new Date().toISOString(),
              });
              return true;
            }
            let valueToPersist = incomingVal;
            if (storeKey === 'prp_users' && Array.isArray(incomingVal)) {
              const priorUsersByEmail = new Map(
                listAllUsers().map((u) => [String(u.email || '').toLowerCase(), u]),
              );
              const revokedTargetJtis = [];
              const changedUserInfo = [];
              const normalizePicSetJson = (list) => JSON.stringify(
                (Array.isArray(list) ? list : []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean).sort(),
              );
              incomingVal.forEach((u) => {
                const em = String(u?.email || '').trim().toLowerCase();
                if (!em || em === caller.email.toLowerCase()) return;
                const prior = priorUsersByEmail.get(em);
                const rawPw = typeof u.password === 'string' ? u.password : '';
                const pwReset = Boolean(
                  prior
                  && rawPw
                  && rawPw !== '********'
                  && (u.passwordUpdatedByAdmin === true || (u.mustChangePassword === true && !prior.mustChangePassword)),
                );
                const nextRoleSync = ['superadmin_prp', 'pimpinan', 'kpi_only', 'dual', 'spi'].includes(u.role)
                  ? u.role
                  : (prior?.role || 'kpi_only');
                const roleOrPicChanged = Boolean(
                  prior && (
                    prior.role !== nextRoleSync
                    || normalizePicSetJson(prior.picCodes) !== normalizePicSetJson(nextRoleSync === 'superadmin_prp' || nextRoleSync === 'pimpinan' ? [] : u.picCodes)
                  ),
                );
                const isDeleted = u._deleted === true || u.deleted === true;
                const isDeactivated = u.status === 'Nonaktif';
                if (isDeleted || isDeactivated || pwReset || roleOrPicChanged) {
                  listActiveSessionsForEmail(em).forEach((s) => revokedTargetJtis.push(s.jti));
                  changedUserInfo.push({ email: em, isDeleted, isDeactivated, pwReset, roleOrPicChanged });
                }
              });
              valueToPersist = syncUsersListFromAdmin(incomingVal, caller.email);
              if (revokedTargetJtis.length > 0) {
                await markRemoteSessionsRevokedBatch(revokedTargetJtis).catch(() => undefined);
                await deleteRemoteSessionHeartbeatsBatch(revokedTargetJtis);
              }
              changedUserInfo.forEach(({ email, isDeleted, isDeactivated, pwReset, roleOrPicChanged }) => {
                if (isDeleted || isDeactivated || roleOrPicChanged) {
                  removePushSubscriptionsByEmail(email, caller.email);
                }
                if (isDeleted) {
                  notifyRevokedSessions(email, null, 'Akun pengguna telah dihapus oleh Administrator.');
                } else if (isDeactivated) {
                  notifyRevokedSessions(email, null, 'Akun ini telah dinonaktifkan oleh Administrator.');
                } else if (pwReset) {
                  notifyRevokedSessions(email, null, 'Kata sandi akun telah direset oleh Administrator. Silakan masuk kembali.');
                } else if (roleOrPicChanged) {
                  notifyRevokedSessions(email, null, 'Peran atau penugasan unit akun Anda telah diperbarui oleh Administrator. Silakan masuk kembali.');
                }
              });
            }
            const previousPeriodsForSync = storeKey === 'prp_periods'
              ? readKvStore('prp_periods', []).value
              : null;
            const previousSystemConfigForSync = storeKey === 'prp_system_config'
              ? readKvStore('prp_system_config', {}).value
              : null;
            const result = writeKvStore(storeKey, valueToPersist, caller.email);
            if (result.changed) {
              updatedKeys.push(storeKey);
              if (storeKey === 'prp_system_config') {
                const prevMaint = Boolean(previousSystemConfigForSync?.maintenanceMode);
                const nextMaint = Boolean(valueToPersist?.maintenanceMode);
                if (prevMaint !== nextMaint) {
                  let evictedSummary = '';
                  if (nextMaint) {
                    const evicted = revokeNonAdminSessions();
                    const maintMsg = String(
                      valueToPersist?.maintenanceMessage
                      || 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Sesi Anda diakhiri sementara.',
                    );
                    if (evicted.count > 0) {
                      evictedSummary = ` (${evicted.count} sesi non-Admin diakhiri)`;
                    }
                    schedulePostCommit(() => {
                      if (evicted.jtis.length > 0) {
                        markRemoteSessionsRevokedBatch(evicted.jtis).catch(() => undefined);
                        deleteRemoteSessionHeartbeatsBatch(evicted.jtis).catch(() => undefined);
                      }
                      notifyRevokedNonAdminSessions(
                        `Mode Pemeliharaan diaktifkan oleh Admin. Sesi Anda diakhiri sementara: ${maintMsg}`,
                      );
                    });
                  }
                  appendAuditLog(
                    'MAINTENANCE_MODE_DIPERBARUI',
                    `Mode pemeliharaan diubah menjadi ${nextMaint ? 'AKTIF' : 'NONAKTIF'} oleh ${caller.email}${evictedSummary}`,
                    caller.email,
                    ip,
                  );
                } else {
                  appendAuditLog(
                    'KONFIGURASI_SISTEM',
                    `Konfigurasi kebijakan sistem diperbarui (v${result.version})`,
                    caller.email,
                    ip,
                  );
                }
              } else if (storeKey === 'prp_periods' && Array.isArray(valueToPersist)) {
                const prevArr = Array.isArray(previousPeriodsForSync) ? previousPeriodsForSync : [];
                const prevById = new Map(prevArr.map((p) => [String(p?.id || ''), p]));
                const nextById = new Map(valueToPersist.map((p) => [String(p?.id || ''), p]));
                const added = valueToPersist.filter((p) => p?.id && !prevById.has(String(p.id)));
                const removed = prevArr.filter((p) => p?.id && !nextById.has(String(p.id)));
                const modified = valueToPersist.filter((p) => {
                  const prevP = prevById.get(String(p?.id || ''));
                  return prevP && JSON.stringify(prevP) !== JSON.stringify(p);
                });
                const summaryParts = [];
                if (added.length > 0) {
                  summaryParts.push(`Tambah: ${added.map((p) => `${p.label || p.id} (${p.status})`).join(', ')}`);
                }
                if (modified.length > 0) {
                  summaryParts.push(`Ubah: ${modified.map((p) => `${p.label || p.id} (${p.status}, Input: ${p.inputOpen ? 'Dibuka' : 'Ditutup'})`).join(', ')}`);
                }
                if (removed.length > 0) {
                  summaryParts.push(`Hapus: ${removed.map((p) => p.label || p.id).join(', ')}`);
                }
                appendAuditLog(
                  'PERIODE_EVALUASI',
                  summaryParts.length > 0
                    ? `${summaryParts.join(' | ')} (v${result.version})`
                    : `Pembaruan daftar periode evaluasi (v${result.version})`,
                  caller.email,
                  ip,
                );
              } else {
                appendAuditLog('SYNC_CONFIG_PRP', `Pembaruan ${storeKey} (v${result.version})`, caller.email, ip);
              }
            }
            // Sinkronkan juga sections di prp_kpi_distribution_v1 apabila prp_kpi_config diperbarui dan tidak disertakan di request yang sama
            if (storeKey === 'prp_kpi_config' && Array.isArray(incomingVal?.sections) && !incomingStores.prp_kpi_distribution_v1) {
              const existingWorkflow = readKvStore('prp_kpi_distribution_v1', null).value;
              const syncedWorkflow = syncActiveFormWithPublishedSections(
                existingWorkflow,
                incomingVal.sections,
                caller.email,
                {
                  period: incomingVal.period || '',
                  tableConfig: incomingVal.tableConfig || null,
                },
              );
              if (syncedWorkflow) {
                const wfRes = writeKvStore('prp_kpi_distribution_v1', syncedWorkflow, caller.email);
                if (wfRes.changed && !updatedKeys.includes('prp_kpi_distribution_v1')) {
                  updatedKeys.push('prp_kpi_distribution_v1');
                }
              }
            }
            // Pastikan periode terhapus dibersihkan dari prp_kpi_distribution_v1 DAN periode Active memiliki formulir aktif
            if (storeKey === 'prp_periods' && Array.isArray(valueToPersist)) {
              let workingWorkflow = readKvStore('prp_kpi_distribution_v1', null).value;
              let workflowMutatedByPeriods = false;
              const prunedWorkflow = pruneDeletedPeriodFormsFromWorkflow(
                workingWorkflow,
                Array.isArray(previousPeriodsForSync) ? previousPeriodsForSync : [],
                valueToPersist,
              );
              if (prunedWorkflow) {
                workingWorkflow = prunedWorkflow;
                workflowMutatedByPeriods = true;
              }
              if (!incomingStores.prp_kpi_distribution_v1) {
                const currentKpiConfig = readKvStore('prp_kpi_config', null).value;
                const provisionedWorkflow = ensureKpiFormsForActivePeriods(
                  workingWorkflow,
                  valueToPersist,
                  currentKpiConfig,
                  listAllUsers(),
                  caller.email,
                );
                if (provisionedWorkflow) {
                  workingWorkflow = provisionedWorkflow;
                  workflowMutatedByPeriods = true;
                }
              }
              if (workflowMutatedByPeriods && workingWorkflow) {
                const wfRes = writeKvStore('prp_kpi_distribution_v1', workingWorkflow, caller.email);
                if (wfRes.changed && !updatedKeys.includes('prp_kpi_distribution_v1')) {
                  updatedKeys.push('prp_kpi_distribution_v1');
                }
              }
            }
            continue;
          }

          if (storeKey === 'prp_kpi_distribution_v1') {
            if (caller.role === 'superadmin_prp') {
              let valueToWrite = incomingVal;
              const existingRecord = readKvStore(storeKey, null);
              const expectedVer = Number(expectedVersions[storeKey]);
              if (
                existingRecord?.value
                && typeof existingRecord.value === 'object'
                && incomingVal
                && typeof incomingVal === 'object'
              ) {
                const deletedKeys = new Set(
                  Array.isArray(incomingVal._deletedUnitKeys) ? incomingVal._deletedUnitKeys.map((k) => String(k)) : [],
                );
                const fullResetFormIds = new Set(
                  Array.isArray(incomingVal._fullFormResetIds) ? incomingVal._fullFormResetIds.map((id) => String(id)) : [],
                );
                const isExplicitlyClearedKey = (entryKey) => {
                  if (deletedKeys.has(entryKey)) return true;
                  const fId = entryKey.includes(':') ? entryKey.slice(0, entryKey.lastIndexOf(':')) : '';
                  return fullResetFormIds.has(fId);
                };

                const isStaleVersion = Number.isFinite(expectedVer) && expectedVer > 0 && existingRecord.version > expectedVer;
                const preserveMissing = (existMap = {}, incMap = {}, mergeRecency = false) => {
                  const out = mergeRecency ? mergeUnitRecordMapsByRecency(existMap, incMap) : { ...(incMap || {}) };
                  for (const [k, exVal] of Object.entries(existMap || {})) {
                    if (exVal && !Object.prototype.hasOwnProperty.call(incMap || {}, k) && !isExplicitlyClearedKey(k)) {
                      out[k] = exVal;
                    }
                  }
                  return out;
                };
                const preserveMissingEvidence = (existMap = {}, incMap = {}, mergeRecency = false) => {
                  const out = mergeRecency ? mergeEvidenceMapsByRecency(existMap, incMap) : { ...(incMap || {}) };
                  for (const [k, exArr] of Object.entries(existMap || {})) {
                    if (Array.isArray(exArr) && exArr.length > 0 && !Object.prototype.hasOwnProperty.call(incMap || {}, k) && !isExplicitlyClearedKey(k)) {
                      out[k] = exArr;
                    }
                  }
                  return out;
                };

                const preserveMissingDrafts = (existMap = {}, incMap = {}, incSubs = {}, mergeRecency = false) => {
                  const out = mergeRecency ? mergeUnitRecordMapsByRecency(existMap, incMap) : { ...(incMap || {}) };
                  for (const [k, exVal] of Object.entries(existMap || {})) {
                    const subStatus = incSubs?.[k]?.status;
                    const clearedBySubmission = ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(subStatus);
                    if (exVal && !Object.prototype.hasOwnProperty.call(incMap || {}, k) && !isExplicitlyClearedKey(k) && !clearedBySubmission) {
                      out[k] = exVal;
                    }
                  }
                  return out;
                };

                const { _deletedUnitKeys: _omitDeleted, _fullFormResetIds: _omitFullReset, ...cleanIncoming } = incomingVal;

                // Lindungi form.id kanonis di server agar cold-start seed lokal (mis. form_kpi_2026) tidak meng-orphan data pada form lama
                const existingForms = Array.isArray(existingRecord.value.forms) ? existingRecord.value.forms : [];
                const incomingFormsRaw = Array.isArray(cleanIncoming.forms) ? cleanIncoming.forms : [];
                const formIdRemap = new Map();
                const samePeriodForm = (formA, formB) => {
                  const idA = String(formA?.periodId || '').trim().toLowerCase();
                  const idB = String(formB?.periodId || '').trim().toLowerCase();
                  if (idA && idB) return idA === idB;
                  const pA = String(formA?.period || '').trim().toLowerCase();
                  const pB = String(formB?.period || '').trim().toLowerCase();
                  if (!pA || !pB) return false;
                  if (pA === pB) return true;
                  // Kompatibilitas form lama tanpa periodId (hanya bila keduanya murni angka tahun / rentang tahun seperti '2026' & '2025/2026')
                  const isPureYearLike = (s) => /^(20\d{2})(\s*\/\s*20\d{2})?$/.test(s);
                  if (!idA && !idB && isPureYearLike(pA) && isPureYearLike(pB)) {
                    const tA = pA.match(/\b(20\d{2})\b/g) || [];
                    const tB = pB.match(/\b(20\d{2})\b/g) || [];
                    return tA.some((y) => tB.includes(y));
                  }
                  return false;
                };
                const existingHasDataForForm = (fId) => {
                  const pref = `${fId}:`;
                  return Object.keys(existingRecord.value.submissions || {}).some((k) => k.startsWith(pref))
                    || Object.keys(existingRecord.value.evidence || {}).some((k) => k.startsWith(pref))
                    || Object.keys(existingRecord.value.drafts || {}).some((k) => k.startsWith(pref))
                    || Boolean(existingRecord.value.adminOverrides?.[fId])
                    || Boolean(existingRecord.value.revisions?.[fId]);
                };

                let reconciledForms = existingForms;
                if (incomingFormsRaw.length > 0) {
                  // Lindungi struktur form terbaru di server dari penulisan basi (optimistic locking struktur)
                  if (isStaleVersion) {
                    const downgradedForm = incomingFormsRaw.find((incForm) => {
                      if (!incForm?.id) return false;
                      const srvForm = existingForms.find((ef) => String(ef.id) === String(incForm.id) || samePeriodForm(ef, incForm));
                      if (!srvForm) return false;
                      const srvStructRev = Number(srvForm.structureRevision || 0);
                      const incStructRev = Number(incForm.structureRevision || 0);
                      return srvStructRev > 0 && incStructRev > 0 && incStructRev < srvStructRev;
                    });
                    if (downgradedForm) {
                      db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
                      db.exec('RELEASE SAVEPOINT sp_sync_push');
                      const { stores: freshStores, meta: freshMeta } = readAllKvStores();
                      const { stores: safeFreshStores, meta: safeFreshMeta } = sanitizeStoresAndMetaForCaller(freshStores, freshMeta, caller);
                      sendJson(res, 409, {
                        ok: false,
                        code: 'VERSION_CONFLICT',
                        conflictKey: storeKey,
                        expectedVersion: expectedVer,
                        serverVersion: existingRecord.version,
                        error: `Konflik versi struktur tabel KPI: server sudah memiliki revisi lebih baru (v${existingRecord.version} > v${expectedVer}). Memuat state terbaru agar desain tidak tertimpa.`,
                        stores: safeFreshStores,
                        meta: safeFreshMeta,
                        audit: filterAuditLogsForCaller(listAuditLogs(80), caller),
                        serverTime: new Date().toISOString(),
                      });
                      return true;
                    }
                  }
                  reconciledForms = incomingFormsRaw.map((incForm) => {
                    if (!incForm?.id) return incForm;
                    const exactExist = existingForms.find((ef) => String(ef.id) === String(incForm.id));
                    if (exactExist) return incForm;
                    const periodExist = existingForms.find(
                      (ef) => samePeriodForm(ef, incForm) && !fullResetFormIds.has(String(ef.id)),
                    );
                    if (periodExist && existingHasDataForForm(periodExist.id) && String(incForm.id).startsWith('form_kpi_')) {
                      formIdRemap.set(String(incForm.id), String(periodExist.id));
                      return { ...incForm, id: periodExist.id };
                    }
                    return incForm;
                  });
                  // Pertahankan form historis periode lain di server yang masih terdaftar di prp_periods (tidak menghidupkan kembali periode terhapus)
                  const activePeriodsList = readKvStore('prp_periods', []).value;
                  const hasPeriodRegistry = Array.isArray(activePeriodsList) && activePeriodsList.length > 0;
                  const preservedHistorical = existingForms.filter(
                    (ef) => ef?.id
                      && !fullResetFormIds.has(String(ef.id))
                      && !reconciledForms.some((rf) => String(rf?.id) === String(ef.id) || samePeriodForm(rf, ef))
                      && (!hasPeriodRegistry || !ef.periodId || activePeriodsList.some((p) => doesServerFormMatchPeriodObj(ef, p))),
                  );
                  reconciledForms = [...preservedHistorical, ...reconciledForms];
                }

                const remapUnitMapKeys = (mapObj = {}) => {
                  if (formIdRemap.size === 0 || !mapObj || typeof mapObj !== 'object') return mapObj || {};
                  const out = {};
                  for (const [k, v] of Object.entries(mapObj)) {
                    const sep = k.lastIndexOf(':');
                    if (sep > 0) {
                      const oldFId = k.slice(0, sep);
                      const mappedFId = formIdRemap.get(oldFId);
                      if (mappedFId) {
                        const newKey = `${mappedFId}${k.slice(sep)}`;
                        out[newKey] = v && typeof v === 'object' && !Array.isArray(v) ? { ...v, formId: mappedFId } : v;
                        continue;
                      }
                    }
                    out[k] = v;
                  }
                  return out;
                };
                const remapFormKeyedMap = (mapObj = {}) => {
                  if (formIdRemap.size === 0 || !mapObj || typeof mapObj !== 'object') return mapObj || {};
                  const out = {};
                  for (const [fId, v] of Object.entries(mapObj)) {
                    out[formIdRemap.get(fId) || fId] = v;
                  }
                  return out;
                };

                const remappedSubs = remapUnitMapKeys(incomingVal.submissions);
                const remappedEv = remapUnitMapKeys(incomingVal.evidence);
                const remappedDrafts = remapUnitMapKeys(incomingVal.drafts);
                const remappedOverrides = remapFormKeyedMap(incomingVal.adminOverrides);
                const remappedRevisions = remapFormKeyedMap(incomingVal.revisions);

                const mergedOverrides = { ...(existingRecord.value.adminOverrides || {}) };
                for (const resetFormId of fullResetFormIds) {
                  delete mergedOverrides[resetFormId];
                }
                for (const [fId, ovr] of Object.entries(remappedOverrides || {})) {
                  if (fullResetFormIds.has(fId)) {
                    delete mergedOverrides[fId];
                  } else if (ovr && typeof ovr === 'object') {
                    const hasContent = Object.keys(ovr.values || {}).length > 0 || Object.keys(ovr.notes || {}).length > 0;
                    if (hasContent || !mergedOverrides[fId]) {
                      mergedOverrides[fId] = ovr;
                    }
                  }
                }
                const mergedRevisions = { ...(existingRecord.value.revisions || {}) };
                for (const resetFormId of fullResetFormIds) {
                  delete mergedRevisions[resetFormId];
                }
                for (const [fId, rev] of Object.entries(remappedRevisions || {})) {
                  if (fullResetFormIds.has(fId)) {
                    delete mergedRevisions[fId];
                  } else if (rev && typeof rev === 'object') {
                    const hasContent = Object.keys(rev.items || {}).length > 0 || Object.keys(rev.sections || {}).length > 0;
                    if (hasContent || !mergedRevisions[fId]) {
                      mergedRevisions[fId] = rev;
                    }
                  }
                }

                const mergedSubmissions = preserveMissing(existingRecord.value.submissions, remappedSubs, isStaleVersion);
                valueToWrite = {
                  ...existingRecord.value,
                  ...cleanIncoming,
                  forms: reconciledForms,
                  submissions: mergedSubmissions,
                  evidence: preserveMissingEvidence(existingRecord.value.evidence, remappedEv, isStaleVersion),
                  drafts: preserveMissingDrafts(existingRecord.value.drafts, remappedDrafts, mergedSubmissions, isStaleVersion),
                  adminOverrides: mergedOverrides,
                  revisions: mergedRevisions,
                };
              }
              const prevWorkflowRev = Number(existingRecord?.value?.workflowRevision) || 0;
              const preparedAdminWorkflowRaw = enforceAndMigrateEvidenceFilesInWorkflow(valueToWrite, caller, ip);
              const comparablePrev = existingRecord?.value
                ? JSON.stringify({ ...existingRecord.value, workflowRevision: undefined })
                : '';
              const comparableNext = JSON.stringify({ ...preparedAdminWorkflowRaw, workflowRevision: undefined });
              const nextWorkflowRev = comparablePrev !== comparableNext ? prevWorkflowRev + 1 : prevWorkflowRev;
              const preparedAdminWorkflow = {
                ...preparedAdminWorkflowRaw,
                workflowRevision: Math.max(1, nextWorkflowRev),
              };
              const result = writeKvStore(storeKey, preparedAdminWorkflow, caller.email);
              if (result.changed) {
                updatedKeys.push(storeKey);
                appendAuditLog('KPI_WORKFLOW_PRP', `Sinkronisasi workflow KPI oleh Admin (v${preparedAdminWorkflow.workflowRevision})`, caller.email, ip);
              }
            } else if (caller.role === 'kpi_only' || caller.role === 'dual' || caller.role === 'spi') {
              const existing = readKvStore(storeKey, null).value;
              const callerEmailLower = caller.email.toLowerCase();
              const mergedRaw = validateAndMergeKpiWorkflowForUnit(existing, incomingVal, caller, ip, {
                checkPeriodClosed: (frm) => checkPeriodClosedForUnitWrite([frm.periodId, frm.period, frm.periodLabel]),
              });
              const merged = enforceAndMigrateEvidenceFilesInWorkflow(mergedRaw, caller, ip);
              const result = writeKvStore(storeKey, merged, caller.email);
              if (result.changed) {
                updatedKeys.push(storeKey);
                const prevSubs = existing?.submissions || {};
                const nextSubs = merged?.submissions || {};
                const prevEv = existing?.evidence || {};
                const nextEv = merged?.evidence || {};
                const unitSuffix = `:${callerEmailLower}`;
                const unitKeysChanged = new Set([
                  ...Object.keys(prevSubs),
                  ...Object.keys(nextSubs),
                  ...Object.keys(prevEv),
                  ...Object.keys(nextEv),
                ].filter((k) => k.toLowerCase().endsWith(unitSuffix)));
                let submissionChanged = false;
                let evidenceChanged = false;
                const removedCandidateFileIds = new Set();
                for (const uk of unitKeysChanged) {
                  if (JSON.stringify(prevSubs[uk] || null) !== JSON.stringify(nextSubs[uk] || null)) {
                    submissionChanged = true;
                  }
                  if (JSON.stringify(prevEv[uk] || []) !== JSON.stringify(nextEv[uk] || [])) {
                    evidenceChanged = true;
                    const nextIdsForUnit = new Set((Array.isArray(nextEv[uk]) ? nextEv[uk] : []).map((e) => String(e?.fileId || '')).filter(Boolean));
                    (Array.isArray(prevEv[uk]) ? prevEv[uk] : []).forEach((e) => {
                      const fid = String(e?.fileId || '').trim();
                      if (fid && !nextIdsForUnit.has(fid)) removedCandidateFileIds.add(fid);
                    });
                  }
                }
                if (removedCandidateFileIds.size > 0) {
                  const stillReferencedFileIds = new Set();
                  Object.values(nextEv).forEach((evList) => {
                    if (!Array.isArray(evList)) return;
                    evList.forEach((e) => {
                      const fid = String(e?.fileId || '').trim();
                      if (fid) stillReferencedFileIds.add(fid);
                    });
                  });
                  const orphanFileIds = [...removedCandidateFileIds].filter((fid) => !stillReferencedFileIds.has(fid));
                  if (orphanFileIds.length > 0) {
                    const { records: deletedEvRecords } = deleteEvidenceFilesForPeriod({
                      fileIds: orphanFileIds,
                      keepFileIds: stillReferencedFileIds,
                    });
                    if (deletedEvRecords.length > 0) {
                      schedulePostCommit(() => {
                        deleteEvidenceFilesFromDisk(deletedEvRecords);
                        deleteEvidenceBlobsFromRemote(deletedEvRecords.map((r) => r.fileId)).catch(() => undefined);
                      });
                    }
                  }
                }
                // Hanya catat audit KPI_UNIT_SYNC untuk aksi bermakna (pengajuan / perubahan bukti), bukan setiap ketikan autosave draf
                if (submissionChanged || evidenceChanged) {
                  const reasonLabel = submissionChanged && evidenceChanged
                    ? 'pengajuan & bukti'
                    : submissionChanged
                      ? 'pengajuan capaian'
                      : 'bukti capaian';
                  appendAuditLog(
                    'KPI_UNIT_SYNC',
                    `Sinkronisasi ${reasonLabel} KPI unit ${caller.unit || caller.email} (PIC: ${(caller.picCodes || []).join(', ') || caller.role.toUpperCase()})`,
                    caller.email,
                    ip,
                  );
                }
                // Pastikan notifikasi submit unit tercatat otomatis ke panel Admin HANYA bila belum ada di payload masuk atau store
                const incomingNotifs = Array.isArray(incomingStores.prp_notifications_v1)
                  ? incomingStores.prp_notifications_v1
                  : [];
                for (const [subKey, nextSubVal] of Object.entries(nextSubs)) {
                  if (
                    subKey.toLowerCase().endsWith(unitSuffix)
                    && nextSubVal?.status === 'SUBMITTED'
                    && prevSubs[subKey]?.status !== 'SUBMITTED'
                  ) {
                    const formIdPart = subKey.slice(0, subKey.lastIndexOf(':'));
                    const matchedForm = (merged.forms || []).find((f) => String(f.id) === formIdPart);
                    const periodLabel = matchedForm?.periodLabel || matchedForm?.period || '2025/2026';
                    const submittedAt = String(nextSubVal?.submittedAt || '').trim() || new Date().toISOString();
                    const submitDedupeKey = `submit:${formIdPart}:${callerEmailLower}:${submittedAt}`;
                    const prevReviewedMs = Date.parse(prevSubs[subKey]?.reviewedAt || '') || 0;
                    const existingNotifs = readKvStore('prp_notifications_v1', []).value || [];
                    const combinedNotifs = [...incomingNotifs, ...existingNotifs];
                    const recentSame = combinedNotifs.some((n) => {
                      if (!n) return false;
                      if (String(n.dedupeKey || '').trim() === submitDedupeKey) return true;
                      if (submittedAt && String(n.meta?.submittedAt || '').trim() === submittedAt) return true;
                      const nKind = String(n.kind || '').toUpperCase();
                      const nTitle = String(n.title || '').trim().toLowerCase();
                      const isSubLike = (nKind === 'SUBMISSION_STATUS' || nKind === 'WORKFLOW')
                        && nTitle.startsWith('pengajuan kpi');
                      const nActor = String(n.actorEmail || '').trim().toLowerCase();
                      const nCreatedMs = Date.parse(n.createdAt || '') || 0;
                      const delta = Math.abs(Date.now() - nCreatedMs);
                      const afterLastReview = !prevReviewedMs || nCreatedMs >= prevReviewedMs;
                      return isSubLike && nActor === callerEmailLower && afterLastReview && delta < 5000;
                    });
                    if (!recentSame) {
                      const isResubmit = Boolean(prevSubs[subKey]);
                      const autoNotif = {
                        id: `notif-sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        dedupeKey: submitDedupeKey,
                        kind: 'SUBMISSION_STATUS',
                        priority: 'IMPORTANT',
                        title: isResubmit
                          ? `Pengajuan KPI Ulang: ${caller.unit || caller.name || caller.email}`
                          : `Pengajuan KPI Masuk: ${caller.unit || caller.name || caller.email}`,
                        message: isResubmit
                          ? `${caller.unit || caller.name || caller.email} telah mengirim ulang perbaikan capaian & eviden KPI periode ${periodLabel} untuk ditinjau Admin.`
                          : `${caller.unit || caller.name || caller.email} telah mengirimkan data capaian dan berkas eviden KPI periode ${periodLabel} untuk ditinjau Admin.`,
                        targetType: 'ROLE',
                        targetValue: 'superadmin_prp',
                        includeSuperadmin: true,
                        actionUrl: `/internal/admin/governance?tab=submissions&period=${encodeURIComponent(periodLabel)}`,
                        actionLabel: 'Tinjau Pengajuan Unit',
                        actorEmail: caller.email,
                        actorName: caller.unit || caller.name || caller.email,
                        period: periodLabel,
                        meta: {
                          formId: formIdPart,
                          unitEmail: callerEmailLower,
                          submittedAt,
                          isResubmit,
                        },
                        readBy: [callerEmailLower],
                        createdAt: new Date().toISOString(),
                      };
                      writeKvStore('prp_notifications_v1', dedupeNotificationsList([autoNotif, ...existingNotifs]), caller.email);
                      if (!updatedKeys.includes('prp_notifications_v1')) {
                        updatedKeys.push('prp_notifications_v1');
                      }
                      pendingPushNotifications.push(autoNotif);
                    }
                  }
                }
              }
            } else {
              db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
              db.exec('RELEASE SAVEPOINT sp_sync_push');
              sendJson(res, 403, { ok: false, error: 'Akun ini tidak memiliki akses tulis pada lembar kerja KPI.' });
              return true;
            }
            continue;
          }
        }
        db.exec('RELEASE SAVEPOINT sp_sync_push');
      } catch (err) {
        try {
          db.exec('ROLLBACK TO SAVEPOINT sp_sync_push');
          db.exec('RELEASE SAVEPOINT sp_sync_push');
        } catch {
          // Abaikan bila savepoint sudah ditutup
        }
        if (err?.securityViolationDetail) {
          appendAuditLog('SECURITY_VIOLATION', err.securityViolationDetail, caller.email, ip);
        }
        throw err;
      }

      if (pendingPushNotifications.length > 0) {
        const queuedPushList = pendingPushNotifications.slice();
        schedulePostCommit(() => {
          void Promise.allSettled(
            queuedPushList.map((notif) => dispatchWebPushToTargets(
              {
                id: notif.id,
                title: notif.title || 'Notifikasi PERFORMA ITPLN',
                body: notif.message || 'Terdapat pembaruan status pada portal kinerja.',
                actionUrl: notif.actionUrl || '/internal',
                actionLabel: 'Buka Portal',
                tag: `prp-notif-${notif.id}`,
              },
              {
                targetType: notif.targetType || '',
                targetValue: notif.targetValue || '',
                emailRecipients: Array.isArray(notif.emailRecipients) ? notif.emailRecipients : [],
                targetEmails: Array.isArray(notif.targetEmails) ? notif.targetEmails : [],
                targetRoles: Array.isArray(notif.targetRoles) ? notif.targetRoles : [],
                targetPicCodes: Array.isArray(notif.targetPicCodes) ? notif.targetPicCodes : [],
              },
            )),
          );
        });
      }

      const { stores: rawStoresAfterPush, meta: rawMetaAfterPush } = readAllKvStores();
      if (updatedKeys.length > 0) {
        const pushSnapshotStores = Object.fromEntries(updatedKeys.map((k) => [k, rawStoresAfterPush[k]]));
        const pushSnapshotMeta = Object.fromEntries(updatedKeys.map((k) => [k, rawMetaAfterPush[k]]));
        const pushUsersSnapshot = updatedKeys.includes('prp_users') ? listAllUsers() : undefined;
        const pushAuditSnapshot = listAuditLogs(80);
        schedulePostCommit(() => {
          publishRealtimeEvent('state:updated', {
            updatedKeys,
            actor: { email: caller.email, name: caller.name, role: caller.role, picCodes: caller.picCodes },
            originClientId: clientId,
            stores: pushSnapshotStores,
            meta: pushSnapshotMeta,
            users: pushUsersSnapshot,
            audit: pushAuditSnapshot,
            at: new Date().toISOString(),
          });
        });
      }

      if (updatedKeys.length === 0) {
        req._skipRemoteFlush = true;
      }

      const { stores: responseStores, meta: responseMeta } = sanitizeStoresAndMetaForCaller(
        rawStoresAfterPush,
        rawMetaAfterPush,
        caller,
      );

      const postPushDigest = getRealtimeDigest(caller);
      sendJson(res, 200, {
        ok: true,
        updatedKeys,
        stores: responseStores,
        meta: responseMeta,
        digestHash: postPushDigest?.digestHash || '',
        audit: filterAuditLogsForCaller(listAuditLogs(80), caller),
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/broadcasts' && req.method === 'GET') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memuat daftar siaran.' });
        return true;
      }
      const list = listBroadcastsForUser(caller);
      sendJson(res, 200, { ok: true, broadcasts: list, serverTime: new Date().toISOString() });
      return true;
    }

    if (pathname === '/api/v1/broadcasts' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengirim siaran instruksi terpusat.' });
        return true;
      }
      if (caller.role !== 'superadmin_prp') {
        appendAuditLog('SECURITY_VIOLATION', `Percobaan kirim broadcast tanpa otoritas Superadmin oleh ${caller.email}`, caller.email, ip);
        sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang berwenang mengirim siaran instruksi terpusat.' });
        return true;
      }

      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const message = String(body.message || '').trim();
      if (!title || !message) {
        sendJson(res, 400, { ok: false, error: 'Judul dan isi pesan instruksi wajib diisi.' });
        return true;
      }

      const created = createBroadcast({
        title,
        message,
        priority: body.priority || 'IMPORTANT',
        targetType: body.targetType || 'ALL',
        targetValue: body.targetValue || '',
        actionUrl: sanitizeRelativeActionUrl(body.actionUrl, '/internal'),
        actionLabel: body.actionLabel || 'Buka Lembar Kerja',
        senderEmail: caller.email,
        senderName: caller.name || 'Superadmin PRP',
        expiresAt: body.expiresAt || null,
      });

      // Catat notifikasi siaran dalam transaksi yang SAMA agar klien tidak memicu 2 transaksi paralel yang berebut lock
      let updatedNotifsOnCreate = null;
      let updatedNotifMetaOnCreate = null;
      if (body.recordNotification !== false) {
        const senderLower = String(caller.email || '').trim().toLowerCase();
        const bcNotif = {
          id: `notif_bc_${created.id}`,
          dedupeKey: `broadcast:${created.id}`,
          kind: 'BROADCAST',
          priority: created.priority === 'URGENT' ? 'URGENT' : 'INFO',
          title: created.title,
          message: created.message,
          targetType: created.targetType || 'ALL',
          targetValue: created.targetValue || '',
          includeSuperadmin: false,
          actionUrl: created.actionUrl || '/internal',
          actionLabel: created.actionLabel || 'Buka Lembar Kerja',
          actorName: caller.name || 'Admin Sistem KPI',
          actorEmail: senderLower,
          createdAt: created.createdAt || new Date().toISOString(),
          readBy: [senderLower],
          meta: { broadcastId: created.id },
        };
        const existingNotifs = readKvStore('prp_notifications_v1', []).value;
        const mergedNotifs = dedupeNotificationsList([
          bcNotif,
          ...(Array.isArray(existingNotifs) ? existingNotifs : []),
        ]);
        const nRes = writeKvStore('prp_notifications_v1', mergedNotifs, caller.email);
        updatedNotifsOnCreate = mergedNotifs;
        updatedNotifMetaOnCreate = {
          prp_notifications_v1: {
            version: nRes.version,
            updatedAt: nRes.updatedAt,
            updatedBy: caller.email,
          },
        };
      }

      const recentAuditOnCreate = listAuditLogs(25);
      schedulePostCommit(() => {
        publishTargetedBroadcastEvent('broadcast:published', created);
        publishBroadcastListSync();
        if (updatedNotifsOnCreate) {
          publishRealtimeEvent('state:updated', {
            updatedKeys: ['prp_notifications_v1'],
            actor: { email: caller.email, name: caller.name, role: caller.role },
            originClientId: String(req.headers?.['x-client-id'] || ''),
            stores: { prp_notifications_v1: updatedNotifsOnCreate },
            meta: updatedNotifMetaOnCreate,
            audit: recentAuditOnCreate,
            at: new Date().toISOString(),
          });
        }
        publishAuditLogEvent(recentAuditOnCreate);
        void dispatchWebPushToTargets(
          {
            id: created.id,
            title: `[${created.priority || 'INFO'}] ${created.title}`,
            body: created.message,
            priority: created.priority,
            actionUrl: created.actionUrl || '/internal',
            actionLabel: created.actionLabel || 'Buka Lembar Kerja',
            tag: `prp-broadcast-${created.id}`,
          },
          {
            targetType: created.targetType || 'ALL',
            targetValue: created.targetValue || '',
          },
        ).catch(() => {});
      });

      sendJson(res, 201, {
        ok: true,
        broadcast: created,
        broadcasts: listBroadcastsForUser(caller),
        ...(updatedNotifsOnCreate ? { stores: { prp_notifications_v1: updatedNotifsOnCreate }, meta: updatedNotifMetaOnCreate } : {}),
        audit: recentAuditOnCreate,
      });
      return true;
    }

    const ackMatch = pathname.match(/^\/api\/v1\/broadcasts\/([^/]+)\/ack$/);
    if (ackMatch && req.method === 'POST') {
      if (rejectIfMaintenanceModeForNonAdmin(req, res, urlObj)) return true;
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengonfirmasi siaran.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan bersifat hanya lihat (view-only) dan tidak dapat mengonfirmasi siaran.' });
        return true;
      }
      const broadcastId = safeDecodeURIComponent(ackMatch[1]);
      const targetBroadcast = getBroadcastById(broadcastId);
      if (!targetBroadcast || !targetBroadcast.active) {
        sendJson(res, 404, { ok: false, error: 'Siaran tidak ditemukan atau sudah dihentikan.' });
        return true;
      }
      if (!doesBroadcastMatchUser(targetBroadcast, caller)) {
        appendAuditLog(
          'SECURITY_VIOLATION',
          `Percobaan konfirmasi siaran di luar target (${broadcastId}) oleh ${caller.email}`,
          caller.email,
          ip,
        );
        sendJson(res, 403, { ok: false, error: 'Akses ditolak: Siaran ini bukan ditujukan kepada akun Anda.' });
        return true;
      }
      const ackResult = acknowledgeBroadcast(broadcastId, caller, ip);
      if (!ackResult) {
        sendJson(res, 404, { ok: false, error: 'Siaran tidak ditemukan.' });
        return true;
      }
      const { alreadyAcknowledged, ...cleanBroadcast } = ackResult;
      let updatedNotifsForGlobal = null;
      let updatedNotifMeta = null;
      if (!alreadyAcknowledged) {
        const callerEmailLower = String(caller.email || '').trim().toLowerCase();
        const actorDisplay = caller.name && caller.unit && String(caller.name).trim() !== String(caller.unit).trim()
          ? `${caller.name} (${caller.unit})`
          : (caller.unit || caller.name || callerEmailLower);
        const adminEmails = listAllUsers()
          .filter((u) => u && u.role === 'superadmin_prp' && u.email)
          .map((u) => String(u.email).trim().toLowerCase());
        const preReadBy = Array.from(new Set(['admin@itpln.ac.id', ...adminEmails, callerEmailLower].filter(Boolean)));
        const ackNotif = {
          id: `notif_bcast_ack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          dedupeKey: `broadcast_ack:${broadcastId}:${callerEmailLower}`,
          kind: 'BROADCAST_ACK',
          priority: 'NORMAL',
          title: `Konfirmasi Baca Siaran: ${cleanBroadcast.title}`,
          message: `${actorDisplay} telah mengonfirmasi penerimaan siaran "${cleanBroadcast.title}".`,
          targetType: 'ADMIN_LOG',
          targetValue: 'Admin',
          includeSuperadmin: false,
          actionUrl: '/internal/admin/governance?tab=audit',
          actionLabel: 'Lihat Audit Trail',
          actorName: actorDisplay,
          actorEmail: callerEmailLower,
          createdAt: new Date().toISOString(),
          readBy: preReadBy,
          meta: {
            broadcastId,
            broadcastAck: true,
            broadcastTitle: cleanBroadcast.title,
            ackedBy: callerEmailLower,
          },
        };
        const existingNotifs = readKvStore('prp_notifications_v1', []).value;
        const mergedNotifs = dedupeNotificationsList([
          ackNotif,
          ...(Array.isArray(existingNotifs) ? existingNotifs : []),
        ]);
        const notifWriteRes = writeKvStore('prp_notifications_v1', mergedNotifs, caller.email);
        updatedNotifsForGlobal = mergedNotifs;
        updatedNotifMeta = {
          prp_notifications_v1: {
            version: notifWriteRes.version,
            updatedAt: new Date().toISOString(),
            updatedBy: caller.email,
          },
        };
      }
      const recentAuditOnAck = listAuditLogs(25);
      schedulePostCommit(() => {
        const ackEmailLower = String(caller.email || '').trim().toLowerCase();
        publishRealtimeEvent(
          'broadcast:acknowledged',
          {
            broadcast: cleanBroadcast,
            acknowledgedBy: { email: caller.email, name: caller.name, unit: caller.unit },
            at: new Date().toISOString(),
          },
          (client) => client.user?.role === 'superadmin_prp' || String(client.user?.email || '').trim().toLowerCase() === ackEmailLower,
        );
        if (!alreadyAcknowledged) {
          publishAuditLogEvent(recentAuditOnAck);
          if (updatedNotifsForGlobal) {
            publishRealtimeEvent('state:updated', {
              updatedKeys: ['prp_notifications_v1'],
              actor: { email: caller.email, name: caller.name, role: caller.role },
              originClientId: String(req.headers?.['x-client-id'] || ''),
              stores: { prp_notifications_v1: updatedNotifsForGlobal },
              meta: updatedNotifMeta,
              audit: recentAuditOnAck,
              at: new Date().toISOString(),
            });
          }
        }
      });
      const scopedBroadcastForCaller = caller.role === 'superadmin_prp'
        ? cleanBroadcast
        : {
            ...cleanBroadcast,
            acknowledgements: (Array.isArray(cleanBroadcast.acknowledgements) ? cleanBroadcast.acknowledgements : []).filter(
              (a) => String(a?.email || '').trim().toLowerCase() === String(caller.email || '').trim().toLowerCase(),
            ),
          };
      sendJson(res, 200, {
        ok: true,
        broadcast: scopedBroadcastForCaller,
        alreadyAcknowledged: Boolean(alreadyAcknowledged),
        audit: filterAuditLogsForCaller(recentAuditOnAck, caller),
      });
      return true;
    }

    if (pathname === '/api/v1/broadcasts/deactivate-all' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller || caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang dapat menghentikan semua siaran aktif.' });
        return true;
      }
      const { count, ids } = deactivateAllBroadcasts(caller.email, ip);
      const recentAuditOnBulkStop = listAuditLogs(25);
      schedulePostCommit(() => {
        ids.forEach((bId) => {
          publishRealtimeEvent('broadcast:deleted', {
            broadcastId: bId,
            at: new Date().toISOString(),
          });
        });
        publishBroadcastListSync();
        publishAuditLogEvent(recentAuditOnBulkStop);
      });
      sendJson(res, 200, {
        ok: true,
        stoppedCount: count,
        stoppedIds: ids,
        broadcasts: [],
        audit: recentAuditOnBulkStop,
      });
      return true;
    }

    const delMatch = pathname.match(/^\/api\/v1\/broadcasts\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller || caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang dapat menghentikan siaran.' });
        return true;
      }
      const broadcastId = safeDecodeURIComponent(delMatch[1]);
      const deleted = deleteBroadcast(broadcastId, caller.email, ip);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: 'Siaran tidak ditemukan.' });
        return true;
      }
      const remainingBroadcasts = listBroadcastsForUser(caller);
      const recentAuditOnDelete = listAuditLogs(25);
      schedulePostCommit(() => {
        // Jangan pernah kirim daftar siaran Admin (unfiltered) ke klien non-admin; cukup broadcastId + sinkronisasi per-klien
        publishRealtimeEvent('broadcast:deleted', {
          broadcastId,
          at: new Date().toISOString(),
        });
        publishBroadcastListSync();
        publishAuditLogEvent(recentAuditOnDelete);
      });
      sendJson(res, 200, {
        ok: true,
        broadcastId,
        broadcasts: remainingBroadcasts,
        audit: recentAuditOnDelete,
      });
      return true;
    }

    if (pathname === '/api/v1/users' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller || caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang berwenang mengelola akun pengguna.' });
        return true;
      }
      const body = (await readJsonBody(req)) || {};
      const userPayload = body.user && typeof body.user === 'object' ? body.user : body;
      const targetEmail = String(userPayload?.email || '').trim().toLowerCase();
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        sendJson(res, 400, { ok: false, error: 'Alamat email pengguna tidak valid.' });
        return true;
      }
      const priorUser = findUserByEmail(targetEmail);
      const rawPw = typeof userPayload.password === 'string' ? userPayload.password : '';
      const sysCfgForUsers = readKvStore('prp_system_config', {}).value || {};
      const minPwLen = Math.max(8, Math.min(64, Number(sysCfgForUsers.minimumPasswordLength) || 8));
      const nextRole = ['superadmin_prp', 'pimpinan', 'kpi_only', 'dual', 'spi'].includes(userPayload.role) ? userPayload.role : (priorUser?.role || 'kpi_only');
      if (nextRole === 'dual' && (!priorUser || priorUser.role !== 'dual')) {
        sendJson(res, 400, {
          ok: false,
          error: 'Peran dual tidak didukung untuk akun baru. Gunakan peran kpi_only, spi, pimpinan, atau superadmin_prp.',
        });
        return true;
      }
      const nextStatus = userPayload.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif';

      if (targetEmail === caller.email.toLowerCase() && (nextRole !== 'superadmin_prp' || nextStatus !== 'Aktif')) {
        sendJson(res, 400, { ok: false, error: 'Peran atau status akun Superadmin sesi aktif sendiri tidak dapat diturunkan.' });
        return true;
      }
      // Aturan Tata Kelola Superadmin Tunggal: dilarang membuat atau mempromosikan akun Superadmin kedua
      if (nextRole === 'superadmin_prp') {
        const otherSuperadmins = listAllUsers().filter(
          (u) => u.email.toLowerCase() !== targetEmail && u.role === 'superadmin_prp',
        );
        if (otherSuperadmins.length > 0) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan penambahan/promosi Superadmin ganda (${targetEmail}) ditolak sesuai aturan Superadmin tunggal.`,
            caller.email,
            ip,
          );
          sendJson(res, 409, {
            ok: false,
            code: 'SINGLE_SUPERADMIN_ONLY',
            error: 'Aturan Tata Kelola: Akun Superadmin hanya boleh dimiliki satu pihak tunggal agar tidak terjadi bentrok data dan konfigurasi.',
          });
          return true;
        }
      }
      if (priorUser?.role === 'superadmin_prp' && priorUser.status === 'Aktif' && (nextRole !== 'superadmin_prp' || nextStatus !== 'Aktif')) {
        const otherActiveAdmins = listAllUsers().filter(
          (u) => u.email.toLowerCase() !== targetEmail && u.role === 'superadmin_prp' && u.status === 'Aktif',
        );
        if (otherActiveAdmins.length === 0) {
          sendJson(res, 400, { ok: false, error: 'Minimal satu akun Superadmin aktif harus tetap tersedia.' });
          return true;
        }
      }
      if (rawPw && rawPw !== '********') {
        if (!rawPw.trim()) {
          sendJson(res, 400, { ok: false, error: 'Kata sandi tidak boleh hanya berisi spasi.' });
          return true;
        }
        if (rawPw.length < minPwLen || rawPw.length > 256) {
          sendJson(res, 400, { ok: false, error: `Kata sandi harus terdiri dari ${minPwLen} hingga 256 karakter.` });
          return true;
        }
      }
      const pwResetByAdmin = Boolean(
        priorUser
        && rawPw
        && rawPw !== '********'
        && (userPayload.passwordUpdatedByAdmin === true || (userPayload.mustChangePassword === true && !priorUser.mustChangePassword)),
      );

      const normalizePicListJson = (list) => JSON.stringify(
        (Array.isArray(list) ? list : []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean).sort(),
      );
      const nextPicCodesNormalized = nextRole === 'superadmin_prp' || nextRole === 'pimpinan'
        ? []
        : (Array.isArray(userPayload.picCodes) ? userPayload.picCodes : (priorUser?.picCodes || []));
      const roleOrPicChanged = Boolean(
        priorUser && (
          priorUser.role !== nextRole
          || normalizePicListJson(priorUser.picCodes) !== normalizePicListJson(nextPicCodesNormalized)
        ),
      );
      const targetSessionsBeforeSave = (nextStatus === 'Nonaktif' || pwResetByAdmin || roleOrPicChanged)
        ? listActiveSessionsForEmail(targetEmail)
        : [];
      const syncedUsers = syncUsersListFromAdmin([userPayload], caller.email);
      if (targetSessionsBeforeSave.length > 0) {
        await markRemoteSessionsRevokedBatch(targetSessionsBeforeSave).catch(() => undefined);
        await deleteRemoteSessionHeartbeatsBatch(targetSessionsBeforeSave.map((s) => s.jti));
      }
      if (nextStatus === 'Nonaktif' || roleOrPicChanged) {
        removePushSubscriptionsByEmail(targetEmail, caller.email);
      }
      const usersKvRes = writeKvStore('prp_users', syncedUsers, caller.email);
      const savedUser = syncedUsers.find((u) => u.email.toLowerCase() === targetEmail) || null;

      // Sinkronkan juga daftar form.units aktif di prp_kpi_distribution_v1 agar akun baru langsung muncul dan akun nonaktif terpangkas jika belum punya data
      const updatedKeys = ['prp_users'];
      const responseMetaOnUserSave = {
        prp_users: {
          version: usersKvRes.version,
          checksum: usersKvRes.checksum,
          updatedAt: usersKvRes.updatedAt,
          updatedBy: caller.email,
        },
      };
      const wfStore = readKvStore('prp_kpi_distribution_v1', null).value;
      if (wfStore && Array.isArray(wfStore.forms) && wfStore.forms.length > 0) {
        const activeKpiUnits = syncedUsers
          .filter((u) => u.status === 'Aktif' && ['kpi_only', 'dual', 'spi'].includes(u.role))
          .map((u) => ({ email: u.email.toLowerCase(), name: u.unit || u.name || u.email, picCodes: u.picCodes || [], role: u.role }));
        const activeEmailSet = new Set(activeKpiUnits.map((u) => u.email));
        const nextForms = wfStore.forms.map((form, idx) => {
          if (idx !== wfStore.forms.length - 1) return form;
          const kept = (form.units || []).filter((u) => {
            const em = String(u?.email || '').toLowerCase();
            if (activeEmailSet.has(em)) return true;
            const k = `${form.id}:${em}`;
            return Boolean(wfStore.submissions?.[k] || wfStore.drafts?.[k] || (wfStore.evidence?.[k]?.length > 0));
          });
          const byEmail = new Map(kept.map((u) => [u.email.toLowerCase(), u]));
          activeKpiUnits.forEach((au) => byEmail.set(au.email, au));
          return { ...form, units: [...byEmail.values()] };
        });
        const nextWf = { ...wfStore, forms: nextForms };
        const wfRes = writeKvStore('prp_kpi_distribution_v1', nextWf, caller.email);
        if (wfRes.changed) {
          updatedKeys.push('prp_kpi_distribution_v1');
          responseMetaOnUserSave.prp_kpi_distribution_v1 = {
            version: wfRes.version,
            checksum: wfRes.checksum,
            updatedAt: wfRes.updatedAt,
            updatedBy: caller.email,
          };
        }
      }

      if (targetEmail !== caller.email.toLowerCase()) {
        if (nextStatus === 'Nonaktif') {
          notifyRevokedSessions(targetEmail, null, 'Akun ini telah dinonaktifkan oleh Administrator.');
        } else if (pwResetByAdmin) {
          notifyRevokedSessions(targetEmail, null, 'Kata sandi akun telah direset oleh Administrator. Silakan masuk kembali.');
        } else if (roleOrPicChanged) {
          notifyRevokedSessions(targetEmail, null, 'Peran atau penugasan unit akun Anda telah diperbarui oleh Administrator. Silakan masuk kembali.');
        }
      }

      const freshWf = readKvStore('prp_kpi_distribution_v1', null).value;
      const auditSnapshotOnUserSave = listAuditLogs(80);
      schedulePostCommit(() => {
        publishRealtimeEvent('state:updated', {
          updatedKeys,
          actor: { email: caller.email, name: caller.name, role: caller.role },
          originClientId: String(req.headers?.['x-client-id'] || ''),
          stores: {
            prp_users: syncedUsers,
            ...(updatedKeys.includes('prp_kpi_distribution_v1') && freshWf ? { prp_kpi_distribution_v1: freshWf } : {}),
          },
          meta: responseMetaOnUserSave,
          users: syncedUsers,
          audit: auditSnapshotOnUserSave,
          at: new Date().toISOString(),
        });
      });

      sendJson(res, priorUser ? 200 : 201, {
        ok: true,
        created: !priorUser,
        user: savedUser,
        users: syncedUsers,
        meta: responseMetaOnUserSave,
      });
      return true;
    }

    const delUserMatch = pathname.match(/^\/api\/v1\/users\/([^/]+)$/);
    if (delUserMatch && req.method === 'DELETE') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller || caller.role !== 'superadmin_prp') {
        sendJson(res, 403, { ok: false, error: 'Hanya Superadmin PRP yang berwenang menghapus akun pengguna.' });
        return true;
      }
      const targetEmail = safeDecodeURIComponent(delUserMatch[1]).toLowerCase();
      if (targetEmail === caller.email.toLowerCase()) {
        sendJson(res, 400, { ok: false, error: 'Akun sendiri tidak dapat dihapus.' });
        return true;
      }
      const targetUser = findUserByEmail(targetEmail);
      if (targetUser?.role === 'superadmin_prp' && targetUser.status === 'Aktif') {
        const otherActiveAdmins = listAllUsers().filter(
          (u) => u.email.toLowerCase() !== targetEmail && u.role === 'superadmin_prp' && u.status === 'Aktif',
        );
        if (otherActiveAdmins.length === 0) {
          sendJson(res, 400, { ok: false, error: 'Superadmin aktif terakhir tidak dapat dihapus.' });
          return true;
        }
      }
      const targetSessionsBeforeDelete = listActiveSessionsForEmail(targetEmail);
      const removed = deleteUserByEmail(targetEmail, caller.email);
      if (removed) {
        if (targetSessionsBeforeDelete.length > 0) {
          await markRemoteSessionsRevokedBatch(targetSessionsBeforeDelete).catch(() => undefined);
          await deleteRemoteSessionHeartbeatsBatch(targetSessionsBeforeDelete.map((s) => s.jti));
        }
        removePushSubscriptionsByEmail(targetEmail, caller.email);
        notifyRevokedSessions(targetEmail, null, 'Akun pengguna telah dihapus oleh Administrator.');
        const syncedUsers = listAllUsers();
        writeKvStore('prp_users', syncedUsers, caller.email);
        const updatedKeys = ['prp_users'];
        const wfStore = readKvStore('prp_kpi_distribution_v1', null).value;
        if (wfStore && Array.isArray(wfStore.forms) && wfStore.forms.length > 0) {
          const nextDrafts = { ...(wfStore.drafts || {}) };
          const nextEvidence = { ...(wfStore.evidence || {}) };
          const nextForms = wfStore.forms.map((form) => {
            const k = `${form.id}:${targetEmail}`;
            const sub = wfStore.submissions?.[k];
            const hasOfficialSub = Boolean(sub && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(sub.status));
            // Selalu bersihkan draf yatim dari akun yang dihapus agar tidak muncul sebagai "1 Draft" hantu di Pusat Review
            delete nextDrafts[k];
            if (!hasOfficialSub) {
              delete nextEvidence[k];
            }
            return {
              ...form,
              units: (form.units || []).filter((u) => {
                const em = String(u?.email || '').toLowerCase();
                if (em !== targetEmail) return true;
                return hasOfficialSub;
              }),
            };
          });
          const wfRes = writeKvStore(
            'prp_kpi_distribution_v1',
            { ...wfStore, forms: nextForms, drafts: nextDrafts, evidence: nextEvidence },
            caller.email,
          );
          if (wfRes.changed) updatedKeys.push('prp_kpi_distribution_v1');
        }
        const freshWf = readKvStore('prp_kpi_distribution_v1', null).value;
        const auditAfterDelete = listAuditLogs(80);
        schedulePostCommit(() => {
          publishRealtimeEvent('state:updated', {
            updatedKeys,
            actor: { email: caller.email, name: caller.name, role: caller.role },
            stores: {
              prp_users: syncedUsers,
              ...(updatedKeys.includes('prp_kpi_distribution_v1') && freshWf ? { prp_kpi_distribution_v1: freshWf } : {}),
            },
            users: syncedUsers,
            audit: auditAfterDelete,
            at: new Date().toISOString(),
          });
        });
      }
      sendJson(res, 200, { ok: true, removed });
      return true;
    }

    if (pathname === '/api/v1/push/vapid-public-key' && req.method === 'GET') {
      const publicKey = getVapidPublicKey();
      sendJson(res, 200, { ok: true, publicKey });
      return true;
    }

    if (pathname === '/api/v1/push/subscribe' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mendaftarkan langganan Web Push.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan bersifat hanya lihat (view-only) dan tidak menggunakan langganan Web Push.' });
        return true;
      }
      const body = await readJsonBody(req);
      const subPayload = body?.subscription || body;
      const saved = savePushSubscription(
        {
          ...subPayload,
          userAgent: req.headers['user-agent'] || '',
        },
        caller,
      );
      sendJson(res, 201, {
        ok: true,
        subscription: {
          endpoint: saved.endpoint,
          email: saved.email,
          updatedAt: saved.updatedAt,
        },
      });
      return true;
    }

    if (pathname === '/api/v1/push/unsubscribe' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk membatalkan langganan Web Push.' });
        return true;
      }
      if (caller.role === 'pimpinan') {
        sendJson(res, 403, { ok: false, error: 'Akun Pimpinan bersifat hanya lihat (view-only) dan tidak menggunakan langganan Web Push.' });
        return true;
      }
      const body = await readJsonBody(req);
      const endpoint = String(body?.endpoint || body?.subscription?.endpoint || '').trim();
      const removed = removePushSubscription(endpoint, caller.email, {
        allowAnyOwner: caller.role === 'superadmin_prp',
      });
      sendJson(res, 200, { ok: true, removed });
      return true;
    }

    sendJson(res, 404, { ok: false, error: `Endpoint API ${pathname} tidak ditemukan.` });
    return true;
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    if (status === 403 || status === 409) {
      try {
        publishAuditLogEvent(listAuditLogs(25));
      } catch {
        // Abaikan kegagalan siaran SSE audit
      }
    }
    if (status >= 500) {
      const errorId = `err_${crypto.randomBytes(6).toString('hex')}`;
      if (process.env.PERFORMA_SILENT_LOGS !== '1') {
        console.error(`[API-5XX] ${errorId} ${req.method} ${pathname}:`, err?.stack || err?.message || err);
      }
      sendJson(res, status, {
        ok: false,
        errorId,
        error: 'Terjadi kesalahan internal pada server. Silakan coba kembali beberapa saat lagi.',
      });
      return true;
    }
    sendJson(res, status, {
      ok: false,
      error: err?.message || 'Permintaan tidak dapat diproses.',
    });
    return true;
  } finally {
    try {
      await finalizeDeferredResponse();
    } finally {
      await releaseRemoteWriteLockOnce();
      slot.release?.();
    }
  }
}
