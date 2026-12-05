import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_JSON_BODY_BYTES,
  ACCESS_TOKEN_TTL_SECONDS,
  signAccessToken,
  verifyAccessToken,
  sanitizePayload,
  applySecurityHeaders,
  extractTokenFromRequest,
  getClientIp,
} from '../config/security.js';
import {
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
  syncUsersListFromAdmin,
  deleteUserByEmail,
  updateUserProfileByEmail,
  changeUserPasswordByEmail,
  recordUserLoginTimestamp,
  createSessionRecord,
  revokeSessionRecord,
  listActiveSessionsForEmail,
  revokeOtherSessionsForEmail,
  isSessionActive,
  readKvStore,
  readAllKvStores,
  writeKvStore,
  readSpiAuditRecords,
  appendAuditLog,
  listAuditLogs,
  verifyAuditChain,
  createBroadcast,
  listBroadcastsForUser,
  acknowledgeBroadcast,
  deleteBroadcast,
  getRealtimeDigest,
  getDatabaseTelemetry,
  runDatabaseCheckpoint,
  getPublicPortalMetadata,
} from '../services/database.js';
import {
  registerSseClient,
  publishRealtimeEvent,
  publishTargetedBroadcastEvent,
  notifyConcurrentLoginByEmail,
  notifyRevokedSessions,
  getRealtimeStats,
} from '../services/realtimeHub.js';
import { getAppVersionInfo } from '../services/appVersion.js';
import {
  validateAndMergeKpiWorkflowForUnit,
  syncActiveFormWithPublishedSections,
  filterKpiWorkflowForCaller,
} from '../modules/kpi/kpiAccessPolicy.js';
import {
  generateKpiPdfBuffer,
  generateKpiExcelBuffer,
  classifyEvidenceLink,
} from '../modules/reports/pdfReportGenerator.js';
import {
  computeKpiItem,
  computeKpiExcelRowMap,
  normalizeKpiSections,
  resolveItemPicRoles,
  formatIndonesianNumber,
} from '../../../src/features/kpi/kpiSchema.js';
import { KPI_SECTIONS_CONFIG } from '../../../src/features/kpi/kpiTemplateConfig.js';
import {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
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
  if (['superadmin_prp', 'spi'].includes(caller.role)) return auditList;
  const email = String(caller.email || '').toLowerCase();
  return auditList.filter((entry) => String(entry?.actor || '').toLowerCase() === email);
}

function getRecordTimestamp(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  return (
    Date.parse(entry.reviewedAt || '')
    || Date.parse(entry.updatedAt || '')
    || Date.parse(entry.submittedAt || '')
    || Date.parse(entry.createdAt || '')
    || 0
  );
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

function mergeEvidenceMapsByRecency(existingMap = {}, incomingMap = {}) {
  const out = { ...(existingMap || {}) };
  const maxEvTs = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return 0;
    return arr.reduce((mx, item) => {
      const ts = Date.parse(item?.verifiedAt || item?.updatedAt || item?.uploadedAt || item?.createdAt || '') || 0;
      return ts > mx ? ts : mx;
    }, 0);
  };
  for (const [key, incArr] of Object.entries(incomingMap || {})) {
    const existArr = existingMap?.[key];
    if (!existArr) {
      out[key] = incArr;
      continue;
    }
    const existTs = maxEvTs(existArr);
    const incTs = maxEvTs(incArr);
    out[key] = existTs > incTs ? existArr : incArr;
  }
  return out;
}

function shortenSubrowLabel(label = '', maxLen = 22) {
  const clean = String(label || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 2).trimEnd()}..`;
}

function buildServerKpiReportPayload(caller, params = {}) {
  const rawWorkflow = readKvStore('prp_kpi_distribution_v1', { forms: [], submissions: {}, evidence: {}, drafts: {} }).value || {};
  const filteredWorkflow = filterKpiWorkflowForCaller(rawWorkflow, caller);
  const forms = Array.isArray(filteredWorkflow?.forms) ? filteredWorkflow.forms : [];
  const requestedPeriod = String(params.period || '2026').trim();
  const targetForm = forms.find((f) => String(f?.period || '').trim() === requestedPeriod || String(f?.id || '') === requestedPeriod)
    || forms[forms.length - 1]
    || null;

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
      approvalStatus = isApproved
        ? 'Disahkan Admin'
        : confirmedOnly
          ? 'Hanya Data Disahkan Admin'
          : sub?.status === 'SUBMITTED'
            ? 'Menunggu Pengesahan Admin'
            : sub?.status === 'NEEDS_REVISION' || sub?.status === 'REJECTED'
              ? 'Perlu Revisi'
              : 'Draft Unit';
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
      approvalStatus = isApproved
        ? 'Disahkan Admin'
        : sub?.status === 'SUBMITTED'
          ? 'Menunggu Pengesahan Admin'
          : sub?.status === 'NEEDS_REVISION' || sub?.status === 'REJECTED'
            ? 'Perlu Revisi'
            : draft
              ? 'Draft Unit'
              : `Unit ${requestedUnitEmail}`;
    } else {
      // Rekapitulasi penuh Admin atau Rekapitulasi SPI (termasuk baris KPI SPI yang telah APPROVED/LOCKED)
      const requireApprovedOnly = caller.role === 'spi' || confirmedOnly;
      for (const [entryKey, subVal] of Object.entries(filteredWorkflow.submissions || {})) {
        if (!entryKey.startsWith(prefix) || !subVal) continue;
        if (requireApprovedOnly && !['APPROVED', 'LOCKED'].includes(subVal.status)) continue;
        Object.assign(mergedValues, subVal.values || {});
        Object.assign(mergedNotes, subVal.notes || {});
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
  const reportRows = [];
  const filterPicsSet = (caller.role === 'kpi_only' || caller.role === 'dual' || isOwnSpiScope)
    ? new Set((caller.picCodes || []).map((c) => String(c).toUpperCase()))
    : (targetUnitAccount?.picCodes?.length
        ? new Set(targetUnitAccount.picCodes.map((c) => String(c).toUpperCase()))
        : null);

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
      if (sec.isPenaltySection) penaltyScore += score;
      else positiveScore += score;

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
        evidences: evidenceByItem[item.id] || [],
      });
    });
  });

  const totalScore = Math.min(100, Math.max(-25, Number((positiveScore + penaltyScore).toFixed(2))));
  const defaultScopeLabel = isOwnSpiScope
    ? 'KPI Mandiri Unit SPI'
    : caller.role === 'spi'
      ? 'Seluruh Unit Disahkan Admin'
      : caller.role === 'superadmin_prp'
        ? (targetUnitAccount?.unit || targetUnitAccount?.name || requestedUnitEmail || 'Seluruh Unit Kerja ITPLN')
        : (caller.unit || caller.name || caller.email);

  return {
    title: (caller.role === 'superadmin_prp' && params.title)
      ? String(params.title).slice(0, 160)
      : (caller.role === 'spi' && !isOwnSpiScope
          ? 'REKAPITULASI VERIFIKASI SPI - CAPAIAN KPI & EVIDEN DISAHKAN'
          : 'LAPORAN CAPAIAN KEY PERFORMANCE INDICATOR (KPI)'),
    period: targetForm?.period || requestedPeriod,
    scopeLabel: (caller.role === 'superadmin_prp' && params.scopeLabel)
      ? String(params.scopeLabel).slice(0, 120)
      : defaultScopeLabel,
    generatedBy: `${caller.name || caller.email} (${caller.role === 'superadmin_prp' ? 'Admin' : caller.role.toUpperCase()})`,
    generatedAt: new Date().toLocaleString('id-ID'),
    approvalStatus,
    totalScore,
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('Ukuran payload melebihi batas maksimum keamanan (6 MB).'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        resolve(sanitizePayload(parsed));
      } catch {
        reject(Object.assign(new Error('Format JSON tidak valid.'), { status: 400 }));
      }
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

function resolveAuthenticatedUser(req, urlObj) {
  const token = extractTokenFromRequest(req, urlObj);
  if (!token) return null;
  const claims = verifyAccessToken(token);
  if (!claims || !isSessionActive(claims.jti)) return null;
  const dbUser = findUserByEmail(claims.sub);
  if (!dbUser || dbUser.status === 'Nonaktif') return null;
  const { passwordHash: _ignored, ...safeUser } = dbUser;
  return { ...safeUser, jti: claims.jti };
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
  const pathname = urlObj.pathname;
  if (!pathname.startsWith('/api/v1')) {
    return false;
  }

  const ip = getClientIp(req);
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || 'GET');

  // Endpoint SSE Stream ditangani dengan batas koneksi per IP sendiri
  if (pathname === '/api/v1/realtime/stream' && req.method === 'GET') {
    const caller = resolveAuthenticatedUser(req, urlObj);
    if (!caller) {
      sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk membuka aliran realtime.' });
      return true;
    }
    registerSseClient(req, res, caller, ip);
    return true;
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

  try {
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
          database: dbTelemetry,
          auditChain: chain,
          realtime: getRealtimeStats(),
          rateLimiter: getRateLimiterTelemetry(),
          uptimeSec: Math.floor(process.uptime()),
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
      const dbTelemetry = getDatabaseTelemetry();
      const chain = verifyAuditChain();
      sendJson(
        res,
        200,
        {
          ok: Boolean(dbTelemetry.integrityOk),
          service: 'performa-itpln-backend',
          nodeVersion: process.version,
          uptimeSec: Math.floor(process.uptime()),
          appVersion: getAppVersionInfo(),
          database: dbTelemetry,
          auditChain: chain,
          realtime: getRealtimeStats(),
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
      sendJson(
        res,
        result.ok ? 200 : 500,
        {
          ...result,
          auditChain: chain,
          realtime: getRealtimeStats(),
          appVersion: getAppVersionInfo(),
          serverTime: new Date().toISOString(),
        },
        { 'Cache-Control': 'no-store, max-age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/openapi.json' && req.method === 'GET') {
      const specPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../openapi.json');
      const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
      sendJson(res, 200, spec);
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

      const lockStatus = checkLoginLockout(ip, email);
      if (lockStatus.locked) {
        res.setHeader('Retry-After', String(lockStatus.retryAfterSec));
        appendAuditLog('LOGIN_TERKUNCI', `Brute-force shield menahan login ${email}`, email, ip);
        sendJson(res, 429, {
          ok: false,
          error: lockStatus.message,
          retryAfterSec: lockStatus.retryAfterSec,
        });
        return true;
      }

      const authResult = verifyUserCredentials(email, password);
      if (!authResult.ok) {
        const failInfo = recordLoginFailure(ip, email);
        appendAuditLog('LOGIN_GAGAL', `Login gagal (${authResult.reason}) percobaan ke-${failInfo.failures}`, email, ip);
        const status = authResult.reason === 'USER_INACTIVE' ? 403 : 401;
        sendJson(res, status, {
          ok: false,
          error: authResult.reason === 'USER_INACTIVE'
            ? 'Akun ini sedang dinonaktifkan oleh Administrator PRP.'
            : 'Kredensial tidak valid. Periksa kembali email kerja dan kata sandi Anda.',
          remainingAttempts: Math.max(0, 5 - failInfo.failures),
        });
        return true;
      }

      clearLoginFailures(ip, email);
      const sysCfgOnLogin = readKvStore('prp_system_config', {}).value || {};
      if (sysCfgOnLogin.maintenanceMode && authResult.user.role !== 'superadmin_prp') {
        sendJson(res, 503, {
          ok: false,
          error: 'Sistem sedang dalam pemeliharaan. Hanya Admin yang dapat masuk.',
        });
        return true;
      }
      const loginIso = new Date().toISOString();
      const refreshedUser = recordUserLoginTimestamp(authResult.user.email, loginIso) || {
        ...authResult.user,
        lastLoginAt: loginIso,
      };
      const priorActiveSessions = listActiveSessionsForEmail(refreshedUser.email);
      const { token, payload } = signAccessToken(refreshedUser);
      createSessionRecord({
        jti: payload.jti,
        email: refreshedUser.email,
        role: refreshedUser.role,
        ip,
        userAgent: req.headers?.['user-agent'] || '',
        expiresAt: payload.exp,
      });

      const roleAuditLabel = refreshedUser.role === 'superadmin_prp'
        ? 'Admin'
        : `${refreshedUser.role} (${refreshedUser.unit || refreshedUser.name})`;
      appendAuditLog('LOGIN_BERHASIL', `${roleAuditLabel} berhasil masuk pada ${loginIso}`, refreshedUser.email, ip);

      if (priorActiveSessions.length > 0) {
        notifyConcurrentLoginByEmail(refreshedUser.email, {
          activeCount: priorActiveSessions.length + 1,
          ip,
          userAgent: req.headers?.['user-agent'] || '',
          jti: payload.jti,
          at: loginIso,
        });
      }

      const isTabIsolated = String(req.headers?.['x-tab-isolated'] || '') === '1';
      const cookieHeaders = isTabIsolated
        ? {}
        : {
            'Set-Cookie': `performa_access_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ACCESS_TOKEN_TTL_SECONDS}`,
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
        revokeSessionRecord(caller.jti);
        appendAuditLog('LOGOUT_SESI', `Sesi ditutup oleh ${caller.email}`, caller.email, ip);
      }
      const isTabIsolated = String(req.headers?.['x-tab-isolated'] || '') === '1';
      sendJson(
        res,
        200,
        { ok: true },
        isTabIsolated
          ? {}
          : { 'Set-Cookie': 'performa_access_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' },
      );
      return true;
    }

    if (pathname === '/api/v1/auth/sessions' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan.' });
        return true;
      }
      const sessions = listActiveSessionsForEmail(caller.email);
      sendJson(res, 200, {
        ok: true,
        currentJti: caller.jti,
        count: sessions.length,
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
      const revokedCount = revokeOtherSessionsForEmail(caller.email, caller.jti);
      const sseDisconnected = notifyRevokedSessions(caller.email, caller.jti);
      appendAuditLog('SESI_LAIN_DIPUTUS', `Memutus ${revokedCount} sesi lain untuk akun ${caller.email}`, caller.email, ip);
      sendJson(res, 200, { ok: true, revokedCount, sseDisconnected });
      return true;
    }

    if (pathname === '/api/v1/auth/me' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Sesi belum terautentikasi.' });
        return true;
      }
      const activeSessionsCount = listActiveSessionsForEmail(caller.email).length;
      sendJson(res, 200, { ok: true, user: caller, activeSessionsCount });
      return true;
    }

    if (pathname === '/api/v1/auth/profile' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memperbarui profil.' });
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
        const verified = verifyUserCredentials(caller.email, currentPassword);
        if (!verified.ok) {
          sendJson(res, 403, { ok: false, error: 'Kata sandi saat ini tidak sesuai.' });
          return true;
        }
      }
      const updatedUser = changeUserPasswordByEmail(caller.email, newPassword, caller.jti);
      notifyRevokedSessions(caller.email, caller.jti, 'Kata sandi akun telah diperbarui pada sesi lain.');
      const syncedUsers = listAllUsers();
      writeKvStore('prp_users', syncedUsers, caller.email);
      sendJson(res, 200, { ok: true, user: updatedUser });
      return true;
    }

    if (pathname === '/api/v1/bootstrap' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memuat data sistem.' });
        return true;
      }
      const { stores, meta } = readAllKvStores();
      const users = listAllUsers();
      const safeStores = { ...stores };
      if (Array.isArray(safeStores.prp_users)) {
        safeStores.prp_users = users;
      }
      if (safeStores.prp_kpi_distribution_v1) {
        safeStores.prp_kpi_distribution_v1 = filterKpiWorkflowForCaller(safeStores.prp_kpi_distribution_v1, caller);
      }
      delete safeStores.prp_iku_submissions_v1;
      if (['superadmin_prp', 'spi'].includes(caller.role)) {
        safeStores.prp_spi_audit_v1 = readSpiAuditRecords();
      } else {
        delete safeStores.prp_spi_audit_v1;
      }
      const broadcasts = listBroadcastsForUser(caller);
      const rawAudit = listAuditLogs(200);
      const audit = ['superadmin_prp', 'spi'].includes(caller.role)
        ? rawAudit
        : rawAudit.filter((entry) => String(entry.actor || '').toLowerCase() === caller.email.toLowerCase());
      sendJson(res, 200, {
        ok: true,
        authenticatedAs: { email: caller.email, role: caller.role, picCodes: caller.picCodes },
        stores: safeStores,
        meta,
        users,
        broadcasts,
        audit,
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/realtime/digest' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memeriksa digest realtime.' });
        return true;
      }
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
      if (caller.role === 'spi') {
        sendJson(res, 403, { ok: false, error: 'Akun Auditor SPI bersifat Hanya Lihat (Read-Only).' });
        return true;
      }
      const body = (await readJsonBody(req)) || {};
      const rawRecipients = Array.isArray(body.toEmails)
        ? body.toEmails
        : (Array.isArray(body.recipients) ? body.recipients : []);
      const recipients = rawRecipients.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean).slice(0, 30);
      if (caller.role !== 'superadmin_prp' && recipients.length > 0) {
        const registeredEmails = new Set(
          listAllUsers()
            .filter((u) => u.status !== 'Nonaktif')
            .map((u) => String(u.email || '').trim().toLowerCase()),
        );
        const hasUnregisteredRecipient = recipients.some((addr) => !registeredEmails.has(addr));
        if (hasUnregisteredRecipient) {
          appendAuditLog(
            'SECURITY_VIOLATION',
            `Percobaan pengiriman email ke alamat luar direktori resmi oleh ${caller.email}`,
            caller.email,
            ip,
          );
          sendJson(res, 403, {
            ok: false,
            error: 'Akses ditolak: Akun unit hanya dapat mengirim notifikasi ke alamat email akun resmi terdaftar ITPLN.',
          });
          return true;
        }
      }
      const subject = String(body.subject || '[PERFORMA ITPLN] Pemberitahuan Sistem Kinerja').slice(0, 200);
      const textBody = String(body.body || '').slice(0, 4000);
      const mailId = String(body.id || `mail_${Date.now()}`);
      const recordedAt = new Date().toISOString();

      let deliveryStatus = 'QUEUED_OUTBOX_LOCAL';
      const resendKey = String(process.env.RESEND_API_KEY || '').trim();
      const webhookUrl = String(process.env.SMTP_WEBHOOK_URL || '').trim();
      const fromAddress = String(process.env.SMTP_FROM_EMAIL || 'performa-prp@itpln.ac.id').trim();

      if (recipients.length > 0 && typeof fetch === 'function') {
        if (resendKey) {
          try {
            const gwRes = await fetch('https://api.resend.com/emails', {
              method: 'POST',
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
              signal: AbortSignal.timeout(8000),
            });
            deliveryStatus = gwRes.ok ? 'SENT_GATEWAY' : 'FAILED_GATEWAY';
          } catch {
            deliveryStatus = 'FAILED_GATEWAY';
          }
        } else if (webhookUrl) {
          try {
            const gwRes = await fetch(webhookUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: mailId, from: fromAddress, to: recipients, subject, body: textBody, recordedAt }),
              signal: AbortSignal.timeout(8000),
            });
            deliveryStatus = gwRes.ok ? 'SENT_GATEWAY' : 'FAILED_GATEWAY';
          } catch {
            deliveryStatus = 'FAILED_GATEWAY';
          }
        }
      }

      const existingOutbox = readKvStore('prp_email_outbox_v1', []).value;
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
        actionUrl: String(body.actionUrl || '/internal'),
        actorEmail: caller.email,
        status: outboxStatus,
        deliveryStatus,
        sentAt: recordedAt,
      };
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
      const body = await readJsonBody(req);
      const rawRef = body?.url || body?.dataUrl || '';
      const rawKind = body?.kind || (body?.dataUrl ? 'file' : 'link');
      const check = classifyEvidenceLink(rawRef, rawKind, body?.fileName || '');
      sendJson(res, check.valid ? 200 : 400, {
        ok: check.valid,
        ...check,
        verifiedAt: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/reports/kpi/pdf' && (req.method === 'GET' || req.method === 'POST')) {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengunduh laporan PDF.' });
        return true;
      }
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const rawConfirmed = body?.confirmedOnly ?? urlObj.searchParams.get('confirmedOnly');
      const confirmedOnly = rawConfirmed === true || rawConfirmed === 'true' || rawConfirmed === '1';
      const params = {
        period: body?.period || urlObj.searchParams.get('period') || '2026',
        unitEmail: body?.unitEmail || urlObj.searchParams.get('unitEmail') || '',
        scope: body?.scope || urlObj.searchParams.get('scope') || '',
        confirmedOnly,
        title: body?.title || '',
        scopeLabel: body?.scopeLabel || body?.unitLabel || '',
      };
      const serverBuilt = buildServerKpiReportPayload(caller, params);
      const finalPayload = Array.isArray(body?.rows) && body.rows.length > 0 && caller.role === 'superadmin_prp'
        ? {
            ...serverBuilt,
            title: body.title || serverBuilt.title,
            period: body.period || serverBuilt.period,
            scopeLabel: body.scopeLabel || body.unitLabel || serverBuilt.scopeLabel,
            approvalStatus: body.approvalStatus || serverBuilt.approvalStatus,
            totalScore: body.totalScore ?? serverBuilt.totalScore,
            rows: body.rows,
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
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const rawConfirmed = body?.confirmedOnly ?? urlObj.searchParams.get('confirmedOnly');
      const confirmedOnly = rawConfirmed === true || rawConfirmed === 'true' || rawConfirmed === '1';
      const params = {
        period: body?.period || urlObj.searchParams.get('period') || '2026',
        unitEmail: body?.unitEmail || urlObj.searchParams.get('unitEmail') || '',
        scope: body?.scope || urlObj.searchParams.get('scope') || '',
        confirmedOnly,
        title: body?.title || '',
        scopeLabel: body?.scopeLabel || body?.unitLabel || '',
      };
      const serverBuilt = buildServerKpiReportPayload(caller, params);
      const finalPayload = Array.isArray(body?.rows) && body.rows.length > 0 && caller.role === 'superadmin_prp'
        ? {
            ...serverBuilt,
            title: body.title || serverBuilt.title,
            period: body.period || serverBuilt.period,
            scopeLabel: body.scopeLabel || body.unitLabel || serverBuilt.scopeLabel,
            approvalStatus: body.approvalStatus || serverBuilt.approvalStatus,
            totalScore: body.totalScore ?? serverBuilt.totalScore,
            rows: body.rows,
          }
        : serverBuilt;

      const excelBuffer = generateKpiExcelBuffer(finalPayload);
      const safeSlug = String(finalPayload.period || '2026').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const safeScope = String(finalPayload.scopeLabel || '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 42);
      const xlsFileName = safeScope
        ? `Rekap-KPI-ITPLN-${safeScope}-${safeSlug}.xls`
        : `Rekap-KPI-ITPLN-${safeSlug}.xls`;
      appendAuditLog('LAPORAN_EXCEL_DIUNDUH', `Ekspor Excel KPI periode ${finalPayload.period} (${finalPayload.scopeLabel})`, caller.email, ip);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
        'Content-Disposition': `attachment; filename="${xlsFileName}"`,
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
        sendJson(res, 403, { ok: false, error: 'Akses ditolak: Hanya SPI dan Renbang (PRP) yang dapat membaca catatan audit SPI.' });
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

    if (pathname === '/api/v1/sync/push' && req.method === 'POST') {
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
                      || (tType === 'USER' && tVal === 'admin@itpln.ac.id')
                      || (Boolean(n.includeSuperadmin) && tType !== 'ALL' && tType !== 'PIC');
                    const kindOk = n.kind !== 'BROADCAST' && n.kind !== 'REVISION';
                    return !actorOk || !targetOk || !kindOk;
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
                  const normalizedNew = caller.role === 'superadmin_prp'
                    ? item
                    : { ...item, actorEmail: caller.email };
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
              const mergedList = Array.from(mergedMap.values())
                .sort((a, b) => String(b.createdAt || b.sentAt || '').localeCompare(String(a.createdAt || a.sentAt || '')))
                .slice(0, 250);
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
                error: `Akses ditolak: Hanya Superadmin PRP yang berwenang mengubah konfigurasi ${storeKey}.`,
              });
              return true;
            }
            let valueToPersist = incomingVal;
            if (storeKey === 'prp_users' && Array.isArray(incomingVal)) {
              const priorUsersByEmail = new Map(
                listAllUsers().map((u) => [String(u.email || '').toLowerCase(), u]),
              );
              valueToPersist = syncUsersListFromAdmin(incomingVal, caller.email);
              incomingVal.forEach((u) => {
                const email = String(u?.email || '').trim().toLowerCase();
                if (!email || email === caller.email.toLowerCase()) return;
                const prior = priorUsersByEmail.get(email);
                const rawPw = typeof u.password === 'string' ? u.password : '';
                const pwResetByAdmin = Boolean(
                  prior
                  && rawPw
                  && rawPw !== '********'
                  && (u.passwordUpdatedByAdmin === true || rawPw !== 'password' || (u.mustChangePassword === true && !prior.mustChangePassword)),
                );
                if (u._deleted === true || u.deleted === true) {
                  notifyRevokedSessions(email, null, 'Akun pengguna telah dihapus oleh Administrator.');
                } else if (u.status === 'Nonaktif') {
                  notifyRevokedSessions(email, null, 'Akun ini telah dinonaktifkan oleh Administrator.');
                } else if (pwResetByAdmin) {
                  notifyRevokedSessions(email, null, 'Kata sandi akun telah direset oleh Administrator. Silakan masuk kembali.');
                }
              });
            }
            const result = writeKvStore(storeKey, valueToPersist, caller.email);
            if (result.changed) {
              updatedKeys.push(storeKey);
              appendAuditLog('SYNC_CONFIG_PRP', `Pembaruan ${storeKey} (v${result.version})`, caller.email, ip);
            }
            // Sinkronkan juga sections di prp_kpi_distribution_v1 apabila prp_kpi_config diperbarui dan tidak disertakan di request yang sama
            if (storeKey === 'prp_kpi_config' && Array.isArray(incomingVal?.sections) && !incomingStores.prp_kpi_distribution_v1) {
              const existingWorkflow = readKvStore('prp_kpi_distribution_v1', null).value;
              const syncedWorkflow = syncActiveFormWithPublishedSections(existingWorkflow, incomingVal.sections, caller.email);
              if (syncedWorkflow) {
                const wfRes = writeKvStore('prp_kpi_distribution_v1', syncedWorkflow, caller.email);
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
                && Number.isFinite(expectedVer)
                && expectedVer > 0
                && existingRecord.version > expectedVer
              ) {
                valueToWrite = {
                  ...existingRecord.value,
                  ...incomingVal,
                  submissions: mergeUnitRecordMapsByRecency(existingRecord.value.submissions, incomingVal.submissions),
                  evidence: mergeEvidenceMapsByRecency(existingRecord.value.evidence, incomingVal.evidence),
                  drafts: mergeUnitRecordMapsByRecency(existingRecord.value.drafts, incomingVal.drafts),
                };
              }
              const result = writeKvStore(storeKey, valueToWrite, caller.email);
              if (result.changed) {
                updatedKeys.push(storeKey);
                appendAuditLog('KPI_WORKFLOW_PRP', `Sinkronisasi workflow KPI oleh Superadmin PRP (v${result.version})`, caller.email, ip);
              }
            } else if (caller.role === 'kpi_only' || caller.role === 'dual' || caller.role === 'spi') {
              const existing = readKvStore(storeKey, null).value;
              const merged = validateAndMergeKpiWorkflowForUnit(existing, incomingVal, caller, ip);
              const result = writeKvStore(storeKey, merged, caller.email);
              if (result.changed) {
                updatedKeys.push(storeKey);
                appendAuditLog(
                  'KPI_UNIT_SYNC',
                  `Sinkronisasi capaian/bukti KPI unit ${caller.unit || caller.email} (PIC: ${(caller.picCodes || []).join(', ') || caller.role.toUpperCase()})`,
                  caller.email,
                  ip,
                );
                // Pastikan notifikasi submit unit tercatat otomatis ke panel Admin apabila status berubah menjadi SUBMITTED
                const prevSubs = existing?.submissions || {};
                const nextSubs = merged?.submissions || {};
                for (const [subKey, nextSubVal] of Object.entries(nextSubs)) {
                  if (
                    subKey.toLowerCase().endsWith(`:${caller.email.toLowerCase()}`)
                    && nextSubVal?.status === 'SUBMITTED'
                    && prevSubs[subKey]?.status !== 'SUBMITTED'
                  ) {
                    const formIdPart = subKey.slice(0, subKey.lastIndexOf(':'));
                    const matchedForm = (merged.forms || []).find((f) => String(f.id) === formIdPart);
                    const periodLabel = matchedForm?.period || '2025/2026';
                    const existingNotifs = readKvStore('prp_notifications_v1', []).value || [];
                    const recentSame = existingNotifs.some(
                      (n) => n?.kind === 'SUBMISSION_STATUS'
                        && String(n.actorEmail || '').toLowerCase() === caller.email.toLowerCase()
                        && Date.now() - (Date.parse(n.createdAt || '') || 0) < 15000,
                    );
                    if (!recentSame) {
                      const autoNotif = {
                        id: `notif-sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        kind: 'SUBMISSION_STATUS',
                        priority: 'IMPORTANT',
                        title: `Pengajuan KPI Unit: ${caller.unit || caller.name || caller.email}`,
                        message: `${caller.unit || caller.name || caller.email} telah mengirimkan data capaian dan berkas eviden KPI periode ${periodLabel} untuk ditinjau Admin.`,
                        targetType: 'ROLE',
                        targetValue: 'superadmin_prp',
                        includeSuperadmin: true,
                        actionUrl: `/internal/admin/governance?tab=submissions&period=${encodeURIComponent(periodLabel)}`,
                        actionLabel: 'Tinjau Pengajuan Unit',
                        actorEmail: caller.email,
                        actorName: caller.unit || caller.name || caller.email,
                        period: periodLabel,
                        readBy: [],
                        createdAt: new Date().toISOString(),
                      };
                      writeKvStore('prp_notifications_v1', [autoNotif, ...existingNotifs].slice(0, 250), caller.email);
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
        throw err;
      }

      if (pendingPushNotifications.length > 0) {
        pendingPushNotifications.forEach((notif) => {
          dispatchWebPushToTargets(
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
          ).catch(() => {});
        });
      }

      const { stores, meta } = readAllKvStores();
      if (updatedKeys.length > 0) {
        publishRealtimeEvent('state:updated', {
          updatedKeys,
          actor: { email: caller.email, name: caller.name, role: caller.role, picCodes: caller.picCodes },
          originClientId: clientId,
          stores: Object.fromEntries(updatedKeys.map((k) => [k, stores[k]])),
          users: updatedKeys.includes('prp_users') ? listAllUsers() : undefined,
          audit: listAuditLogs(80),
          at: new Date().toISOString(),
        });
      }

      const responseStores = { ...stores };
      if (responseStores.prp_kpi_distribution_v1) {
        responseStores.prp_kpi_distribution_v1 = filterKpiWorkflowForCaller(responseStores.prp_kpi_distribution_v1, caller);
      }
      if (['superadmin_prp', 'spi'].includes(caller.role)) {
        responseStores.prp_spi_audit_v1 = readSpiAuditRecords();
      } else {
        delete responseStores.prp_spi_audit_v1;
      }

      sendJson(res, 200, {
        ok: true,
        updatedKeys,
        stores: responseStores,
        meta,
        audit: filterAuditLogsForCaller(listAuditLogs(80), caller),
        serverTime: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === '/api/v1/broadcasts' && req.method === 'GET') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk memuat daftar siaran.' });
        return true;
      }
      const list = listBroadcastsForUser(caller);
      sendJson(res, 200, { ok: true, broadcasts: list });
      return true;
    }

    if (pathname === '/api/v1/broadcasts' && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller || caller.role !== 'superadmin_prp') {
        appendAuditLog('SECURITY_VIOLATION', `Percobaan kirim broadcast tanpa otoritas Superadmin oleh ${caller?.email || 'anonim'}`, caller?.email || 'anonim', ip);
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
        actionUrl: body.actionUrl || '/internal',
        actionLabel: body.actionLabel || 'Buka Lembar Kerja',
        senderEmail: caller.email,
        senderName: caller.name || 'Superadmin PRP',
        expiresAt: body.expiresAt || null,
      });

      const deliveredCount = publishTargetedBroadcastEvent('broadcast:published', created);
      dispatchWebPushToTargets(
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

      sendJson(res, 201, {
        ok: true,
        broadcast: created,
        deliveredRealtimeClients: deliveredCount,
      });
      return true;
    }

    const ackMatch = pathname.match(/^\/api\/v1\/broadcasts\/([^/]+)\/ack$/);
    if (ackMatch && req.method === 'POST') {
      const caller = resolveAuthenticatedUser(req, urlObj);
      if (!caller) {
        sendJson(res, 401, { ok: false, error: 'Autentikasi diperlukan untuk mengonfirmasi siaran.' });
        return true;
      }
      const broadcastId = safeDecodeURIComponent(ackMatch[1]);
      const updated = acknowledgeBroadcast(broadcastId, caller);
      if (!updated) {
        sendJson(res, 404, { ok: false, error: 'Siaran tidak ditemukan.' });
        return true;
      }
      publishRealtimeEvent('broadcast:acknowledged', {
        broadcast: updated,
        acknowledgedBy: { email: caller.email, name: caller.name, unit: caller.unit },
        at: new Date().toISOString(),
      });
      sendJson(res, 200, { ok: true, broadcast: updated });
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
      const deleted = deleteBroadcast(broadcastId, caller.email);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: 'Siaran tidak ditemukan.' });
        return true;
      }
      publishRealtimeEvent('broadcast:deleted', { broadcastId, at: new Date().toISOString() });
      sendJson(res, 200, { ok: true, broadcastId });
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
      const removed = deleteUserByEmail(targetEmail, caller.email);
      if (removed) {
        notifyRevokedSessions(targetEmail, null, 'Akun pengguna telah dihapus oleh Administrator.');
        const syncedUsers = listAllUsers();
        writeKvStore('prp_users', syncedUsers, caller.email);
        publishRealtimeEvent('state:updated', {
          updatedKeys: ['prp_users'],
          actor: { email: caller.email, name: caller.name, role: caller.role },
          stores: { prp_users: syncedUsers },
          users: syncedUsers,
          audit: listAuditLogs(40),
          at: new Date().toISOString(),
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
      const body = await readJsonBody(req);
      const endpoint = String(body?.endpoint || body?.subscription?.endpoint || '').trim();
      const removed = removePushSubscription(endpoint, caller.email);
      sendJson(res, 200, { ok: true, removed });
      return true;
    }

    sendJson(res, 404, { ok: false, error: `Endpoint API ${pathname} tidak ditemukan.` });
    return true;
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    sendJson(res, status, {
      ok: false,
      error: err?.message || 'Terjadi kesalahan internal pada server.',
    });
    return true;
  } finally {
    slot.release?.();
  }
}
