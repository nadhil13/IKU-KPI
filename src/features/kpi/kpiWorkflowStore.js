/** Snapshot formulir KPI terdistribusi, pembatasan hak input PIC, bukti per baris, dan papan integrasi terpusat. */
import { MOCK_ACCOUNTS } from '../auth/authAccounts';
import { apiUrl } from '../../lib/apiConfig';
import { verifyEvidenceLinkLocally } from '../../lib/reportClient';
import {
  readScopedJson,
  readScopedRaw,
  removeScopedRaw,
  writeScopedJson,
  writeScopedRaw,
} from '../../lib/scopedStorage.js';
import {
  buildBlankKpiTableStructure,
  createId,
  normalizeKpiSections,
  normalizeKpiTableConfig,
  validateKpiSections,
  computeKpiItem,
  computeKpiMaxPositiveScore,
  clampInstitutionTotalScore,
  publishKpiSections,
  canUserEditKpiItem,
  isUserCoPicOnKpiItem,
  getUserPicCodes,
  normalizePicCodes,
  resolveItemPicRoles,
  readKpiValidationRules,
} from './kpiSchema';

const KEY = 'prp_kpi_distribution_v1';
const EVENT = 'prp-kpi-workflow-updated';
export const SPI_AUDIT_KEY = 'prp_spi_audit_v1';
export const SPI_AUDIT_EVENT = 'prp-spi-audit-updated';
export const SPI_VERIFICATION_STATUSES = Object.freeze([
  'BELUM_DIPERIKSA',
  'SESUAI_BUKTI',
  'PERLU_KLARIFIKASI',
  'TEMUAN_AUDIT',
]);
export const SPI_FOLLOWUP_STATUSES = Object.freeze([
  'OPEN',
  'ON_PROGRESS',
  'CLOSED',
]);
export const MAX_EVIDENCE_FILE_BYTES = 2 * 1024 * 1024;
export const ALLOWED_EVIDENCE_MIME_TYPES = Object.freeze([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const read = (key, fallback) => readScopedJson(key, fallback);

const SCOPED_SESSION_PREFIX = 'performa_scoped_';
const BOOTSTRAP_DONE_KEY = 'performa_bootstrap_done_v1';

function readActiveAccessToken() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const tabToken = sessionStorage.getItem('performa_tab_token_v1')
        || sessionStorage.getItem('performa_tab_access_token');
      if (tabToken) return tabToken;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('performa_access_token') || '';
    }
  } catch {
    // Ignore storage access errors
  }
  return '';
}

function shouldUseTabScopedStorage() {
  try {
    return typeof sessionStorage !== 'undefined' && Boolean(readActiveAccessToken());
  } catch {
    return false;
  }
}

function isTabBootstrappedForToken() {
  try {
    const token = readActiveAccessToken();
    if (!token || typeof sessionStorage === 'undefined') return true;
    return sessionStorage.getItem(BOOTSTRAP_DONE_KEY) === token;
  } catch {
    return true;
  }
}

function readScopedStore(key, fallback) {
  try {
    if (shouldUseTabScopedStorage()) {
      const raw = sessionStorage.getItem(`${SCOPED_SESSION_PREFIX}${key}`);
      if (raw !== null) return JSON.parse(raw) ?? fallback;
      return fallback;
    }
    if (typeof localStorage === 'undefined') return fallback;
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeScopedStore(key, serialized) {
  if (shouldUseTabScopedStorage()) {
    sessionStorage.setItem(`${SCOPED_SESSION_PREFIX}${key}`, serialized);
    return;
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(key, serialized);
  }
}

function escapePdfText(text) {
  return String(text || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function encodeAsciiBase64(ascii) {
  if (typeof btoa === 'function') return btoa(ascii);
  if (typeof Buffer !== 'undefined') return Buffer.from(ascii, 'latin1').toString('base64');
  return '';
}

function decodeBase64Ascii(b64) {
  try {
    if (typeof atob === 'function') return atob(b64);
    if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('latin1');
  } catch {
    return '';
  }
  return '';
}

export function buildValidKpiPdfDataUrl(
  heading = 'DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN',
  detail = '',
) {
  const safeHeading = escapePdfText(heading || 'DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN');
  const safeDetail = escapePdfText(detail || 'Lampiran Bukti Capaian Kinerja Unit Kerja Terverifikasi');
  const streamBody = [
    'BT',
    '/F1 14 Tf',
    '50 770 Td',
    `(${safeHeading}) Tj`,
    '/F1 11 Tf',
    '0 -24 Td',
    `(${safeDetail}) Tj`,
    '0 -20 Td',
    '(Institut Teknologi Perusahaan Listrik Negara - Portal Tata Kelola KPI) Tj',
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return `data:application/pdf;base64,${encodeAsciiBase64(pdf)}`;
}

export const VALID_KPI_SAMPLE_PDF_DATA_URL = buildValidKpiPdfDataUrl('DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN');

export function ensureValidPdfDataUrl(dataUrl, detailLabel = '') {
  const raw = String(dataUrl || '');
  if (!/^data:application\/pdf;base64,/i.test(raw)) return raw;
  const b64 = raw.replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!b64) {
    return buildValidKpiPdfDataUrl('DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN', detailLabel);
  }
  if (b64.length < 520) {
    const decoded = decodeBase64Ascii(b64);
    if (!decoded.includes('/Type /Page') || !decoded.includes('xref') || !decoded.includes('startxref')) {
      return buildValidKpiPdfDataUrl('DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN', detailLabel);
    }
  }
  return raw;
}

function normalizeEvidenceRecord(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  // Jika berkas sudah tersimpan di server (fileId/fileUrl), buang dataUrl base64 agar storage dan render tetap ringan.
  if ((ev.fileId || (typeof ev.fileUrl === 'string' && ev.fileUrl.startsWith('/api/v1/evidence/file/'))) && ev.dataUrl) {
    return { ...ev, storageMode: 'server-file', dataUrl: '' };
  }
  if (typeof ev.dataUrl === 'string' && /^data:application\/pdf;base64,/i.test(ev.dataUrl)) {
    const detail = [ev.label, ev.fileName ? `(${ev.fileName})` : ''].filter(Boolean).join(' ');
    const fixedUrl = ensureValidPdfDataUrl(ev.dataUrl, detail);
    if (fixedUrl !== ev.dataUrl) {
      const b64Len = fixedUrl.replace(/^data:application\/pdf;base64,/i, '').length;
      const computedBytes = Math.floor((b64Len * 3) / 4);
      return {
        ...ev,
        dataUrl: fixedUrl,
        fileSize: Math.max(Number(ev.fileSize) || 0, computedBytes),
      };
    }
  }
  return ev;
}

export const readKpiWorkflow = () => {
  const raw = {
    forms: [],
    submissions: {},
    evidence: {},
    drafts: {},
    adminOverrides: {},
    revisions: {},
    ...readScopedStore(KEY, { forms: [], submissions: {}, evidence: {}, drafts: {}, adminOverrides: {}, revisions: {} }),
  };
  if (raw.evidence && typeof raw.evidence === 'object') {
    const upgradedEvidence = {};
    for (const [k, list] of Object.entries(raw.evidence)) {
      upgradedEvidence[k] = Array.isArray(list) ? list.map(normalizeEvidenceRecord) : [];
    }
    raw.evidence = upgradedEvidence;
  }
  return raw;
};

const NOTIF_KEY = 'prp_notifications_v1';
const EMAIL_OUTBOX_KEY = 'prp_email_outbox_v1';
const deferredEmailQueue = [];

export function takePendingDeferredEmails() {
  return deferredEmailQueue.splice(0, deferredEmailQueue.length);
}

export function clearPendingDeferredEmails() {
  deferredEmailQueue.length = 0;
}

const readNotifScopedJson = (key, fallback) => readScopedStore(key, fallback);

const writeNotifScopedJson = (key, value) => {
  try {
    writeScopedStore(key, JSON.stringify(value));
  } catch {
    // Abaikan kuota penyimpanan penuh
  }
};

export function captureWorkflowMutationSnapshot() {
  try {
    return {
      workflowRaw: readScopedRaw(KEY, { fallbackLocal: false }),
      notifRaw: readScopedRaw(NOTIF_KEY, { fallbackLocal: false }),
      outboxRaw: readScopedRaw(EMAIL_OUTBOX_KEY, { fallbackLocal: false }),
      auditRaw: readScopedRaw('prp_audit', { fallbackLocal: false }),
      periodsRaw: readScopedRaw('prp_periods'),
      kpiConfigRaw: readScopedRaw('prp_kpi_config'),
    };
  } catch {
    return null;
  }
}

export function restoreWorkflowMutationSnapshot(snapshot) {
  if (!snapshot) return;
  try {
    const restoreOne = (key, raw) => {
      if (raw === null || raw === undefined) removeScopedRaw(key);
      else writeScopedRaw(key, raw);
    };
    restoreOne(KEY, snapshot.workflowRaw);
    restoreOne(NOTIF_KEY, snapshot.notifRaw);
    restoreOne(EMAIL_OUTBOX_KEY, snapshot.outboxRaw);
    restoreOne('prp_audit', snapshot.auditRaw);
    if (Object.prototype.hasOwnProperty.call(snapshot, 'periodsRaw')) {
      restoreOne('prp_periods', snapshot.periodsRaw);
    }
    if (Object.prototype.hasOwnProperty.call(snapshot, 'kpiConfigRaw')) {
      restoreOne('prp_kpi_config', snapshot.kpiConfigRaw);
    }
    if (typeof window !== 'undefined') {
      // Beri tahu seluruh komponen (termasuk Daftar Pertama / AllSubmissionsTable) agar serentak kembali ke snapshot tanpa memicu push ulang
      window.dispatchEvent(new CustomEvent('prp-kpi-workflow-updated', { detail: { localOnly: true } }));
      window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: true } }));
    }
  } catch {
    // Abaikan kesalahan pemulihan storage
  }
}

function resolveUnitKpiEntryPath(email, period, extraQuery = '') {
  const isSpi = String(email || '').trim().toLowerCase() === 'spi@itpln.ac.id';
  const basePath = isSpi ? '/internal/spi-kpi' : '/internal/kpi';
  const periodParam = `period=${encodeURIComponent(period || '2026')}`;
  return `${basePath}?${periodParam}${extraQuery}`;
}

function dispatchWorkflowNotification({
  kind = 'SYSTEM',
  priority = 'NORMAL',
  title = 'Pembaruan Sistem KPI',
  message = '',
  targetType = 'ALL',
  targetEmails = [],
  targetRoles = [],
  targetPicCodes = [],
  includeSuperadmin = true,
  actionUrl = '/internal/kpi',
  actionLabel = 'Buka Tabel KPI',
  meta = {},
  actor = null,
  sendEmail = false,
  deferEmailDispatch = false,
  emailRecipients = [],
  emailSubject = '',
  emailBody = '',
  supersedePredicate = null,
} = {}) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const now = new Date().toISOString();
    const cleanEmails = (targetEmails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    const cleanRoles = (targetRoles || []).map((r) => String(r || '').trim()).filter(Boolean);
    const cleanPics = (targetPicCodes || []).map((p) => String(p || '').trim().toUpperCase()).filter(Boolean);
    const recipients = (emailRecipients.length ? emailRecipients : cleanEmails)
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean);
    let emailRecord = null;
    if (sendEmail && recipients.length > 0) {
      const outbox = readNotifScopedJson(EMAIL_OUTBOX_KEY, []);
      emailRecord = {
        id: createId('email'),
        messageId: `<${String(kind || 'system').toLowerCase()}-${Date.now()}@performa.itpln.ac.id>`,
        subject: String(emailSubject || `[PORTAL KPI ITPLN] ${title}`).trim(),
        body: String(emailBody || message || title).trim(),
        toEmails: recipients,
        recipients,
        recipientLabel: recipients.join(', '),
        kind,
        actionUrl,
        indicatorCode: meta?.targetId || meta?.indicatorId || '',
        period: meta?.period || '',
        meta,
        actorEmail: actor?.email || 'admin@itpln.ac.id',
        actorName: actor?.name || 'Admin',
        status: 'TERKIRIM_TERCATAT',
        transport: 'SMTP_GATEWAY_READY',
        sentAt: now,
      };
      writeNotifScopedJson(EMAIL_OUTBOX_KEY, [emailRecord, ...(Array.isArray(outbox) ? outbox : [])].slice(0, 250));
      if (deferEmailDispatch) {
        deferredEmailQueue.push(emailRecord);
      } else if (typeof fetch === 'function') {
        const token = readActiveAccessToken();
        if (token) {
          fetch(apiUrl('/api/v1/notifications/email'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(emailRecord),
          }).catch(() => {});
        }
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('prp-email-outbox-updated'));
      }
    }
    let resolvedTargetValue = '';
    if (targetType === 'USER') resolvedTargetValue = cleanEmails.join(', ');
    else if (targetType === 'PIC') resolvedTargetValue = cleanPics.join(', ');
    else if (targetType === 'ROLE') resolvedTargetValue = cleanRoles.join(', ');

    const actorEmailLower = String(actor?.email || 'admin@itpln.ac.id').trim().toLowerCase();
    const actorIsAdmin = (actor?.role || 'superadmin_prp') === 'superadmin_prp';
    const effectiveIncludeSuperadmin = actorIsAdmin ? false : Boolean(includeSuperadmin);

    const existing = readNotifScopedJson(NOTIF_KEY, []);
    const baseExisting = Array.isArray(existing) ? existing : [];
    const keptExisting = typeof supersedePredicate === 'function'
      ? baseExisting.filter((item) => !supersedePredicate(item))
      : baseExisting;
    const entry = {
      id: createId('notif'),
      ...(meta?.dedupeKey ? { dedupeKey: String(meta.dedupeKey) } : {}),
      kind,
      priority: kind === 'REVISION' && priority === 'NORMAL' ? 'URGENT' : priority,
      title: String(title || '').trim(),
      message: String(message || '').trim(),
      targetType,
      targetValue: resolvedTargetValue,
      targetEmails: cleanEmails,
      targetRoles: cleanRoles,
      targetPicCodes: cleanPics,
      includeSuperadmin: effectiveIncludeSuperadmin,
      actionUrl: String(actionUrl || '/internal/kpi'),
      actionLabel: String(actionLabel || 'Buka Halaman Terkait'),
      indicatorCode: meta?.targetId || meta?.indicatorId || '',
      period: meta?.period || '',
      meta: meta && typeof meta === 'object' ? meta : {},
      actorEmail: actorEmailLower,
      actorName: actor?.name || 'Admin',
      actorRole: actor?.role || 'superadmin_prp',
      createdAt: now,
      readBy: actorEmailLower ? [actorEmailLower] : [],
      emailSent: Boolean(emailRecord),
      emailAuditId: emailRecord?.id || null,
      emailRecordId: emailRecord?.id || null,
      emailRecipients: recipients,
    };
    writeNotifScopedJson(NOTIF_KEY, [entry, ...keptExisting].slice(0, 250));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('prp-notifications-updated'));
    }
    return entry;
  } catch {
    return null;
  }
}

const config = () => read('prp_system_config', {});
const clone = (value) => JSON.parse(JSON.stringify(value));

const reviewer = (actor) => {
  if (actor && (actor.role !== 'superadmin_prp' || actor.status === 'Nonaktif')) {
    throw new Error('Hanya Admin aktif dapat meninjau.');
  }
};

const maintenance = () => {
  if (config().maintenanceMode) throw new Error('Sistem sedang dalam pemeliharaan.');
};

function inputAllowed(form) {
  maintenance();
  const periods = read('prp_periods', []);
  const text = String(form.period);
  const yearPrefix = text.match(/^\d{4}/)?.[0] || '';
  const matchesYear = (p) => Boolean(yearPrefix) && (
    p.start?.startsWith(yearPrefix)
    || p.end?.startsWith(yearPrefix)
    || p.label?.includes(yearPrefix)
    || p.id?.includes(yearPrefix)
  );
  const period = periods.find((p) => p.id === text || p.label === text)
    || periods.find((p) => p.status === 'Active' && matchesYear(p))
    || periods.find((p) => matchesYear(p));
  const now = new Date();
  const effectiveEnd = period?.end;
  const startOk = Boolean(period?.syncedAt && period?.inputOpen === true)
    || !period?.start
    || now >= new Date(`${period.start}T00:00:00`);
  if (period && (period.status !== 'Active' || period.inputOpen === false || !startOk || (effectiveEnd && now > new Date(`${effectiveEnd}T23:59:59.999`)))) {
    throw new Error('Periode pengisian ditutup.');
  }
  const deadline = period?.submissionDeadline || config().submissionDeadline;
  if (deadline && now > new Date(deadline)) throw new Error('Tenggat pengiriman telah lewat.');
}

function owner(form, user) {
  const normalizedEmail = user?.email?.toLowerCase();
  if (user?.role === 'spi' || normalizedEmail === 'spi@itpln.ac.id') {
    const spiPicCodes = getUserPicCodes(user);
    const spiEditable = form ? getEditableItemsForUser(form, user) : [];
    if (!spiPicCodes.includes('SPI') || spiEditable.length === 0) {
      throw new Error('Akun Verifikasi SPI bersifat ketat Hanya Lihat (Read-Only) pada indikator unit kerja lain tanpa wewenang mengedit data.');
    }
    if (!normalizedEmail || user.status === 'Nonaktif' || !form) {
      throw new Error('Formulir tidak ditujukan ke akun ini.');
    }
    inputAllowed(form);
    return;
  }
  const isRegisteredUnit = Boolean(normalizedEmail) && (
    form?.units?.some((unit) => unit.email === normalizedEmail)
    || getKpiUnits().some((unit) => unit.email === normalizedEmail)
  );
  if (!normalizedEmail || user.status === 'Nonaktif' || (user.role && user.role !== 'kpi_only' && user.role !== 'dual') || !form || !isRegisteredUnit) {
    throw new Error('Formulir tidak ditujukan ke akun ini.');
  }
  inputAllowed(form);
}

export const KPI_TRANSITIONS = Object.freeze({
  SUBMITTED: ['APPROVED', 'NEEDS_REVISION', 'REJECTED'],
  NEEDS_REVISION: ['SUBMITTED'],
  APPROVED: ['LOCKED', 'NEEDS_REVISION'],
  REJECTED: ['SUBMITTED', 'NEEDS_REVISION'],
  LOCKED: ['NEEDS_REVISION'],
});

function stripEvidenceDataUrl(evidenceList) {
  if (!Array.isArray(evidenceList)) return [];
  return evidenceList.map((ev) => {
    if (!ev || typeof ev !== 'object') return ev;
    const { dataUrl, ...meta } = ev;
    return {
      ...meta,
      ...(dataUrl ? { hasBinaryData: true } : {}),
    };
  });
}

function isSubmissionLockedForActor(record, user) {
  if (!record) return false;
  if (user?.role === 'spi' && !getUserPicCodes(user).includes('SPI')) {
    return ['APPROVED', 'LOCKED'].includes(record.status);
  }
  return !['DRAFT', 'NEEDS_REVISION', 'REJECTED'].includes(record.status);
}

function history(record, status, note, actor, evidence) {
  return [
    ...(record?.history || []),
    {
      status,
      from: record?.status || 'DRAFT',
      at: new Date().toISOString(),
      note,
      actor: actor ? { email: actor.email, name: actor.name, role: actor.role } : null,
      snapshot: clone({
        values: record?.values || {},
        notes: record?.notes || {},
        sectionScores: record?.sectionScores || [],
        totalScore: record?.totalScore ?? null,
        evidence: stripEvidenceDataUrl(evidence),
      }),
    },
  ];
}

export const submissionKey = (formId, email) => `${formId}:${email?.toLowerCase()}`;

export const readUnitEvidence = (formId, email, state = readKpiWorkflow()) => state.evidence?.[submissionKey(formId, email)] || [];

export const readUnitDraft = (formId, email, state = readKpiWorkflow()) => state.drafts?.[submissionKey(formId, email)] || null;

export function getEditableItemsForUser(form, user) {
  if (!form?.sections || !user) return [];
  const entries = [];
  form.sections.forEach((section) => {
    (section.items || []).forEach((item) => {
      if (canUserEditKpiItem(item, user)) {
        entries.push({ section, item });
      }
    });
  });
  return entries;
}

function buildValidatedEvidenceEntry(form, ownerUser, metadata, { bypassPicCheck = false } = {}) {
  const targetItem = (form.sections || []).flatMap((s) => s.items || []).find((i) => i.id === metadata?.indicatorId);
  if (!metadata?.label?.trim() || !targetItem) {
    throw new Error('Label dan indikator bukti wajib valid.');
  }
  if (!bypassPicCheck && !canUserEditKpiItem(targetItem, ownerUser)) {
    if (ownerUser?.role === 'spi') {
      throw new Error('Akses ditolak (Read-Only): Akun SPI tidak memiliki hak input bukti pada indikator milik unit lain.');
    }
    throw new Error('Akun ini tidak memiliki hak input bukti pada indikator milik PIC lain.');
  }

  const ownerEmail = String(ownerUser?.email || '').trim().toLowerCase();
  const hasServerFile = Boolean(metadata.fileId || metadata.fileUrl);
  const isFileUpload = metadata.kind === 'file' || Boolean(metadata.dataUrl) || hasServerFile;

  if (isFileUpload) {
    const fileName = String(metadata.fileName || '').trim();
    const rawMime = String(metadata.mimeType || '').trim().toLowerCase();
    const lowerName = fileName.toLowerCase();
    const mimeType = ALLOWED_EVIDENCE_MIME_TYPES.includes(rawMime)
      ? (rawMime === 'image/jpg' ? 'image/jpeg' : rawMime)
      : (lowerName.endsWith('.pdf') && (!rawMime || rawMime === 'application/octet-stream' || rawMime === 'application/x-pdf' || rawMime === 'application/acrobat')
          ? 'application/pdf'
          : (lowerName.endsWith('.png') && (!rawMime || rawMime === 'application/octet-stream')
              ? 'image/png'
              : ((lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) && (!rawMime || rawMime === 'application/octet-stream')
                  ? 'image/jpeg'
                  : (lowerName.endsWith('.webp') && (!rawMime || rawMime === 'application/octet-stream') ? 'image/webp' : rawMime))));

    if (hasServerFile) {
      const fileId = String(metadata.fileId || '').trim();
      const fileUrl = String(metadata.fileUrl || (fileId ? `/api/v1/evidence/file/${fileId}` : '')).trim();
      const fileSize = Number(metadata.fileSize) || 1;
      if (!fileName || (!fileId && !fileUrl)) {
        throw new Error('Berkas bukti server tidak valid.');
      }
      if (!ALLOWED_EVIDENCE_MIME_TYPES.includes(mimeType)) {
        throw new Error('Format berkas wajib berupa PDF atau gambar (PNG, JPG, WEBP).');
      }
      if (fileSize <= 0 || fileSize > MAX_EVIDENCE_FILE_BYTES) {
        throw new Error('Ukuran berkas melebihi kapasitas maksimal 2 MB. Gunakan opsi Tautan (Link) Dokumen untuk berkas berukuran besar.');
      }
      return {
        id: createId('evidence'),
        indicatorId: targetItem.id,
        kind: 'file',
        label: metadata.label.trim(),
        url: '',
        fileName,
        mimeType,
        fileSize,
        dataUrl: '',
        fileId,
        fileUrl,
        folderPath: String(metadata.folderPath || '').trim(),
        sha256: String(metadata.sha256 || '').trim(),
        storageMode: 'server-file',
        description: String(metadata.description || '').trim(),
        status: 'PENDING',
        owner: ownerEmail,
        ownerUnit: ownerUser.unit || ownerUser.name || ownerEmail,
        picCodes: getUserPicCodes(ownerUser),
        createdAt: new Date().toISOString(),
      };
    }

    const rawDataUrl = String(metadata.dataUrl || '').replace(/^data:[^;,\s]*;base64,/i, `data:${mimeType};base64,`);
    const dataUrl = mimeType === 'application/pdf'
      ? ensureValidPdfDataUrl(rawDataUrl, [metadata.label, fileName ? `(${fileName})` : ''].filter(Boolean).join(' '))
      : rawDataUrl;
    const fileSize = Number(metadata.fileSize) || Math.round((dataUrl.length * 3) / 4);

    if (!fileName || !dataUrl) {
      throw new Error('Berkas bukti wajib dipilih.');
    }
    if (!ALLOWED_EVIDENCE_MIME_TYPES.includes(mimeType) || !/^data:(application\/pdf|image\/(png|jpe?g|webp));base64,/i.test(dataUrl)) {
      throw new Error('Format berkas wajib berupa PDF atau gambar (PNG, JPG, WEBP).');
    }
    if (fileSize <= 0 || fileSize > MAX_EVIDENCE_FILE_BYTES) {
      throw new Error('Ukuran berkas melebihi kapasitas maksimal 2 MB. Gunakan opsi Tautan (Link) Dokumen untuk berkas berukuran besar.');
    }

    return {
      id: createId('evidence'),
      indicatorId: targetItem.id,
      kind: 'file',
      label: metadata.label.trim(),
      url: '',
      fileName,
      mimeType,
      fileSize,
      dataUrl,
      fileId: '',
      fileUrl: '',
      folderPath: '',
      sha256: '',
      storageMode: 'local-inline',
      description: String(metadata.description || '').trim(),
      status: 'PENDING',
      owner: ownerEmail,
      ownerUnit: ownerUser.unit || ownerUser.name || ownerEmail,
      picCodes: getUserPicCodes(ownerUser),
      createdAt: new Date().toISOString(),
    };
  }

  const linkValidation = verifyEvidenceLinkLocally(metadata.url, 'link');
  if (!linkValidation.valid) {
    throw new Error(linkValidation.reason || 'URL bukti tidak valid. Gunakan tautan HTTPS resmi yang lengkap.');
  }
  const url = new URL(linkValidation.normalizedUrl || metadata.url);

  return {
    id: createId('evidence'),
    indicatorId: targetItem.id,
    kind: 'link',
    label: metadata.label.trim(),
    url: url.href,
    fileName: '',
    mimeType: '',
    fileSize: 0,
    dataUrl: '',
    description: String(metadata.description || '').trim(),
    status: 'PENDING',
    owner: ownerEmail,
    ownerUnit: ownerUser.unit || ownerUser.name || ownerEmail,
    picCodes: getUserPicCodes(ownerUser),
    createdAt: new Date().toISOString(),
  };
}

export function addUnitEvidence(formId, user, metadata) {
  const state = readKpiWorkflow();
  const form = state.forms.find((f) => f.id === formId);
  owner(form, user);
  const key = submissionKey(formId, user.email);
  if (isSubmissionLockedForActor(state.submissions[key], user)) {
    throw new Error('Bukti terkunci.');
  }
  const entry = buildValidatedEvidenceEntry(form, user, metadata);
  const nextClearedEvidence = (state._clearedEvidenceKeys || []).filter((k) => k !== key);
  write(
    {
      ...state,
      evidence: {
        ...state.evidence,
        [key]: [...readUnitEvidence(formId, user.email, state), entry],
      },
      _clearedEvidenceKeys: nextClearedEvidence,
    },
    {
      throwOnQuota: true,
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Bukti "${entry.label}" (${entry.indicatorId}) dilampirkan oleh unit`,
        actor: user.email,
      },
    },
  );
  return entry;
}

export function addUnitEvidenceByAdmin(formId, targetEmail, actor, metadata) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((f) => f.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');
  const normalizedEmail = String(targetEmail || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Akun unit tujuan tidak valid.');
  const targetUnit = (form.units || []).find((u) => u.email?.toLowerCase() === normalizedEmail)
    || getKpiUnits().find((u) => u.email?.toLowerCase() === normalizedEmail)
    || { email: normalizedEmail, name: normalizedEmail, picCodes: [] };
  const ownerProxy = {
    role: 'kpi_only',
    status: 'Aktif',
    email: normalizedEmail,
    unit: targetUnit.name,
    picCodes: targetUnit.picCodes || [],
  };
  const entry = buildValidatedEvidenceEntry(form, ownerProxy, metadata, { bypassPicCheck: true });
  entry.uploadedByAdmin = actor?.email || 'admin@itpln.ac.id';
  entry.status = 'VERIFIED';
  entry.note = `Diunggah dan terverifikasi langsung oleh Admin (${actor?.name || 'Admin'})`;
  const key = submissionKey(form.id, normalizedEmail);
  write(
    {
      ...state,
      evidence: {
        ...state.evidence,
        [key]: [...readUnitEvidence(form.id, normalizedEmail, state), entry],
      },
    },
    {
      throwOnQuota: true,
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Admin menambahkan bukti "${entry.label}" (${entry.indicatorId}) untuk ${normalizedEmail}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
  return entry;
}

export function updateUnitEvidenceByAdmin(formId, targetEmail, actor, evidenceId, metadata = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((f) => f.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');
  const normalizedEmail = String(targetEmail || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Akun unit tujuan tidak valid.');
  const key = submissionKey(form.id, normalizedEmail);
  const existing = readUnitEvidence(form.id, normalizedEmail, state);
  const targetEv = existing.find((e) => e.id === evidenceId);
  if (!targetEv) throw new Error('Bukti capaian tidak ditemukan.');

  const nextIndicatorId = metadata.indicatorId !== undefined ? String(metadata.indicatorId).trim() : targetEv.indicatorId;
  const targetItem = (form.sections || []).flatMap((s) => s.items || []).find((i) => i.id === nextIndicatorId);
  if (!targetItem) throw new Error('Indikator tujuan tidak ditemukan pada formulir.');

  const nextLabel = metadata.label !== undefined ? String(metadata.label).trim() : targetEv.label;
  if (!nextLabel) throw new Error('Judul dokumen bukti wajib diisi.');

  const nextKind = metadata.kind || targetEv.kind || 'link';
  let fileFields = {
    kind: nextKind,
    url: targetEv.url || '',
    fileName: targetEv.fileName || '',
    mimeType: targetEv.mimeType || '',
    fileSize: targetEv.fileSize || 0,
    dataUrl: targetEv.dataUrl || '',
    fileId: targetEv.fileId || '',
    fileUrl: targetEv.fileUrl || '',
    folderPath: targetEv.folderPath || '',
    sha256: targetEv.sha256 || '',
    storageMode: targetEv.storageMode || (targetEv.fileId ? 'server-file' : 'local-inline'),
  };

  if (nextKind === 'file') {
    if (metadata.dataUrl || metadata.fileId || metadata.fileUrl) {
      const validated = buildValidatedEvidenceEntry(form, {
        role: 'kpi_only',
        status: 'Aktif',
        email: normalizedEmail,
      }, {
        indicatorId: targetItem.id,
        kind: 'file',
        label: nextLabel,
        fileName: metadata.fileName,
        mimeType: metadata.mimeType,
        fileSize: metadata.fileSize,
        dataUrl: metadata.dataUrl,
        fileId: metadata.fileId,
        fileUrl: metadata.fileUrl,
        folderPath: metadata.folderPath,
        sha256: metadata.sha256,
      }, { bypassPicCheck: true });
      fileFields = {
        kind: 'file',
        url: '',
        fileName: validated.fileName,
        mimeType: validated.mimeType,
        fileSize: validated.fileSize,
        dataUrl: validated.dataUrl,
        fileId: validated.fileId || '',
        fileUrl: validated.fileUrl || '',
        folderPath: validated.folderPath || '',
        sha256: validated.sha256 || '',
        storageMode: validated.storageMode || 'local-inline',
      };
    } else if (!targetEv.dataUrl && !targetEv.fileId && !targetEv.fileUrl) {
      throw new Error('Pilih berkas PDF atau gambar terlebih dahulu untuk mengubah ke tipe berkas.');
    }
  } else {
    const nextUrlRaw = metadata.url !== undefined ? String(metadata.url).trim() : targetEv.url;
    const validatedLink = buildValidatedEvidenceEntry(form, {
      role: 'kpi_only',
      status: 'Aktif',
      email: normalizedEmail,
    }, {
      indicatorId: targetItem.id,
      kind: 'link',
      label: nextLabel,
      url: nextUrlRaw,
    }, { bypassPicCheck: true });
    fileFields = {
      kind: 'link',
      url: validatedLink.url,
      fileName: '',
      mimeType: '',
      fileSize: 0,
      dataUrl: '',
      fileId: '',
      fileUrl: '',
      folderPath: '',
      sha256: '',
      storageMode: 'external-link',
    };
  }

  const now = new Date().toISOString();
  const updatedEntry = {
    ...targetEv,
    ...fileFields,
    indicatorId: targetItem.id,
    label: nextLabel,
    description: metadata.description !== undefined ? String(metadata.description).trim() : (targetEv.description || ''),
    status: metadata.status && ['PENDING', 'VERIFIED', 'NEEDS_REVISION', 'REJECTED'].includes(metadata.status)
      ? metadata.status
      : targetEv.status,
    note: metadata.note !== undefined ? String(metadata.note).trim() : (targetEv.note || ''),
    updatedAt: now,
    updatedByAdmin: actor?.email || 'admin@itpln.ac.id',
  };

  const nextList = existing.map((e) => (e.id === evidenceId ? updatedEntry : e));
  const record = state.submissions?.[key] || null;
  const nextSubmissions = { ...(state.submissions || {}) };
  if (record) {
    nextSubmissions[key] = {
      ...record,
      history: history(record, record.status, `Bukti "${updatedEntry.label}" diperbarui oleh Admin.`, actor, nextList),
    };
  }

  write(
    {
      ...state,
      evidence: {
        ...state.evidence,
        [key]: nextList,
      },
      submissions: nextSubmissions,
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Bukti "${updatedEntry.label}" untuk ${normalizedEmail} diperbarui oleh Admin`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  if (normalizedEmail) {
    dispatchWorkflowNotification({
      kind: 'WORKFLOW',
      title: `Bukti Capaian Diedit Admin (${updatedEntry.label})`,
      message: `Admin memperbarui rincian bukti capaian "${updatedEntry.label}".`,
      targetType: 'USER',
      targetEmails: [normalizedEmail],
      actionUrl: resolveUnitKpiEntryPath(normalizedEmail, form.period || '2026', `&focusItem=${encodeURIComponent(updatedEntry.indicatorId)}`),
      actionLabel: 'Lihat Bukti Indikator',
      meta: { formId: form.id, period: form.period, evidenceId, indicatorId: updatedEntry.indicatorId, email: normalizedEmail },
      actor,
      sendEmail: false,
    });
  }

  return updatedEntry;
}

export function removeUnitEvidenceByAdmin(formId, targetEmail, actor, evidenceId) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((f) => f.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');
  const key = submissionKey(form.id, targetEmail);
  const existing = readUnitEvidence(form.id, targetEmail, state);
  const remaining = existing.filter((e) => e.id !== evidenceId);
  write(
    {
      ...state,
      evidence: {
        ...state.evidence,
        [key]: remaining,
      },
      _clearedEvidenceKeys: remaining.length === 0
        ? [...new Set([...(state._clearedEvidenceKeys || []), key])]
        : (state._clearedEvidenceKeys || []).filter((k) => k !== key),
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Admin menghapus bukti (${evidenceId}) milik ${targetEmail}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
}

export function removeUnitEvidence(formId, user, evidenceId) {
  const state = readKpiWorkflow();
  const form = state.forms.find((f) => f.id === formId);
  owner(form, user);
  const key = submissionKey(formId, user.email);
  if (isSubmissionLockedForActor(state.submissions[key], user)) {
    throw new Error('Bukti terkunci.');
  }
  const existing = readUnitEvidence(formId, user.email, state);
  const target = existing.find((e) => e.id === evidenceId);
  if (target) {
    const item = form.sections.flatMap((s) => s.items || []).find((i) => i.id === target.indicatorId);
    if (item && !canUserEditKpiItem(item, user)) {
      throw new Error('Akun ini tidak memiliki hak menghapus bukti pada indikator milik PIC lain.');
    }
  }
  const remaining = existing.filter((e) => e.id !== evidenceId);
  write(
    {
      ...state,
      evidence: {
        ...state.evidence,
        [key]: remaining,
      },
      _clearedEvidenceKeys: remaining.length === 0
        ? [...new Set([...(state._clearedEvidenceKeys || []), key])]
        : (state._clearedEvidenceKeys || []).filter((k) => k !== key),
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Bukti "${target?.label || evidenceId}" dihapus oleh unit`,
        actor: user.email,
      },
    },
  );
}

export function reviewUnitEvidence(formId, email, evidenceId, status, note = '', actor, { deferEmailDispatch = false } = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const key = submissionKey(formId, email);
  if (!['VERIFIED', 'NEEDS_REVISION', 'REJECTED'].includes(status)) {
    throw new Error('Bukti tidak dapat ditinjau.');
  }
  const entries = readUnitEvidence(formId, email, state);
  const reviewedEv = entries.find((e) => e.id === evidenceId);
  if (!reviewedEv) {
    throw new Error('Bukti tidak ditemukan.');
  }
  const trimmedNote = String(note || '').trim();
  if ((status === 'REJECTED' || status === 'NEEDS_REVISION') && !trimmedNote) {
    throw new Error(status === 'NEEDS_REVISION' ? 'Catatan revisi bukti wajib diisi.' : 'Alasan penolakan bukti wajib diisi.');
  }
  const now = new Date().toISOString();
  const next = entries.map((e) => (e.id === evidenceId
    ? {
        ...e,
        status,
        note: trimmedNote,
        reviewedAt: now,
        updatedAt: now,
        verifiedAt: status === 'VERIFIED' ? now : e.verifiedAt,
        reviewedBy: actor?.email || null,
      }
    : e));
  const record = state.submissions[key];
  const form = state.forms.find((f) => f.id === formId);

  const nextSubmissions = { ...(state.submissions || {}) };
  const nextDrafts = { ...(state.drafts || {}) };
  if (record) {
    const requiresUnitFix = status === 'NEEDS_REVISION' || status === 'REJECTED';
    const nextRecordStatus = requiresUnitFix ? 'NEEDS_REVISION' : record.status;
    nextSubmissions[key] = {
      ...record,
      status: nextRecordStatus,
      revisionNote: requiresUnitFix
        ? `[${status === 'REJECTED' ? 'Bukti Ditolak' : 'Revisi Bukti'}: ${reviewedEv.label}] ${trimmedNote}`
        : record.revisionNote,
      reviewedAt: requiresUnitFix ? now : record.reviewedAt,
      history: history(
        record,
        nextRecordStatus,
        `Bukti ${reviewedEv.label} (${evidenceId}): ${status}. ${trimmedNote}`.trim(),
        actor,
        next,
      ),
    };
    if (nextRecordStatus === 'NEEDS_REVISION') {
      nextDrafts[key] = {
        ...(nextDrafts[key] || {}),
        formId: form?.id || formId,
        email: String(email || '').trim().toLowerCase(),
        unit: record.unit,
        picCodes: record.picCodes || [],
        values: record.values || {},
        notes: record.notes || {},
        updatedAt: now,
      };
    }
  }

  const nextRevisions = { ...(state.revisions || {}) };
  if (form) {
    const prevFormRev = nextRevisions[form.id] || { items: {}, sections: {} };
    const nextItemsRev = { ...(prevFormRev.items || {}) };
    if (status === 'NEEDS_REVISION' || status === 'REJECTED') {
      nextItemsRev[reviewedEv.indicatorId] = {
        scope: 'ITEM',
        targetId: reviewedEv.indicatorId,
        targetColumn: 'Bukti / Gambar Capaian',
        targetEmail: String(email || '').trim().toLowerCase(),
        comment: `${status === 'REJECTED' ? 'Bukti ditolak' : 'Revisi bukti'} (${reviewedEv.label}): ${trimmedNote}`,
        status: 'NEEDS_REVISION',
        updatedAt: now,
        authorEmail: actor?.email || 'admin@itpln.ac.id',
        authorName: actor?.name || 'Admin',
      };
    } else if (status === 'VERIFIED' && nextItemsRev[reviewedEv.indicatorId]?.targetColumn === 'Bukti / Gambar Capaian') {
      const stillHasFlagged = next.some((ev) => ev.indicatorId === reviewedEv.indicatorId && ev.status !== 'VERIFIED');
      if (!stillHasFlagged) {
        delete nextItemsRev[reviewedEv.indicatorId];
      }
    }
    nextRevisions[form.id] = {
      ...prevFormRev,
      items: nextItemsRev,
    };
  }

  const nextForms = (status === 'NEEDS_REVISION' || status === 'REJECTED')
    ? (state.forms || []).map((f) => (f.id === formId ? { ...f, renbangValidatedFinal: false } : f))
    : state.forms;

  const matchedIndicator = (form?.sections || [])
    .flatMap((sec) => (sec.items || []).map((it) => ({ sectionCode: sec.code, item: it })))
    .find(({ item }) => item.id === reviewedEv.indicatorId);
  const indicatorTag = matchedIndicator
    ? `${matchedIndicator.sectionCode}.${matchedIndicator.item.no || matchedIndicator.item.id}`
    : (reviewedEv.indicatorId || '');
  const evidenceDisplayTitle = indicatorTag ? `[${indicatorTag}] ${reviewedEv.label}` : reviewedEv.label;

  write(
    {
      ...state,
      forms: nextForms,
      evidence: { ...state.evidence, [key]: next },
      submissions: nextSubmissions,
      drafts: nextDrafts,
      revisions: nextRevisions,
    },
    {
      throwOnQuota: true,
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Bukti "${evidenceDisplayTitle}" (${email}) ditinjau: ${status}${trimmedNote ? ` (${trimmedNote})` : ''}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  if (email) {
    const needsUnitAction = status === 'REJECTED' || status === 'NEEDS_REVISION';
    dispatchWorkflowNotification({
      kind: needsUnitAction ? 'REVISION' : 'SYSTEM',
      priority: needsUnitAction ? 'URGENT' : 'NORMAL',
      title: status === 'NEEDS_REVISION'
        ? `Revisi Bukti / Gambar Capaian (${evidenceDisplayTitle})`
        : status === 'REJECTED'
          ? `Bukti Capaian Ditolak (${evidenceDisplayTitle})`
          : `Bukti Capaian Terverifikasi (${evidenceDisplayTitle})`,
      message: status === 'NEEDS_REVISION'
        ? `Admin meminta revisi pada bukti/gambar "${evidenceDisplayTitle}": ${trimmedNote}`
        : status === 'REJECTED'
          ? `Admin menolak bukti "${evidenceDisplayTitle}" dengan catatan: ${trimmedNote}`
          : `Bukti "${evidenceDisplayTitle}" telah diverifikasi oleh Admin.`,
      targetType: 'USER',
      targetEmails: [email],
      includeSuperadmin: false,
      actionUrl: resolveUnitKpiEntryPath(email, form?.period || '2026', `&focusItem=${encodeURIComponent(reviewedEv.indicatorId || '')}`),
      actionLabel: needsUnitAction ? 'Perbaiki Bukti Indikator' : 'Lihat Lembar KPI',
      meta: { formId, period: form?.period || '2026', email, evidenceId, indicatorId: reviewedEv.indicatorId || null, indicatorTag, status, note: trimmedNote },
      actor,
      sendEmail: needsUnitAction,
      deferEmailDispatch,
      emailRecipients: [email],
      emailSubject: `[PORTAL KPI ITPLN] ${status === 'NEEDS_REVISION' ? 'Permintaan Revisi Bukti / Gambar KPI' : status === 'REJECTED' ? 'Penolakan Bukti Capaian KPI' : 'Verifikasi Bukti Capaian KPI'}`,
      emailBody: needsUnitAction
        ? `Yth. Unit Kerja,\n\nAdmin KPI ITPLN meminta tindak lanjut atas bukti capaian "${evidenceDisplayTitle}":\nCatatan Admin: "${trimmedNote}"\n\nSilakan masuk ke Portal KPI ITPLN untuk mengganti atau merevisi gambar/dokumen bukti tersebut.`
        : undefined,
    });
  }

  return next.find((e) => e.id === evidenceId) || reviewedEv;
}

export function verifyAllPendingUnitEvidence(formId, targetEmail, actor) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const cleanEmail = String(targetEmail || '').trim().toLowerCase();
  const key = submissionKey(formId, cleanEmail);
  const list = state.evidence?.[key] || [];
  const pendingItems = list.filter((ev) => (ev.status || 'PENDING') !== 'VERIFIED');
  if (pendingItems.length === 0) return { verifiedCount: 0, evidence: list };

  const form = state.forms.find((f) => f.id === formId) || null;
  const indicatorTagById = new Map();
  (form?.sections || []).forEach((sec) => {
    (sec.items || []).forEach((it) => {
      indicatorTagById.set(it.id, `${sec.code}.${it.no || it.id}`);
    });
  });

  const reviewedAt = nowIso();
  const reviewedBy = actor?.email || 'admin@itpln.ac.id';
  const nextList = list.map((ev) => (
    (ev.status || 'PENDING') !== 'VERIFIED'
      ? {
          ...ev,
          status: 'VERIFIED',
          note: String(ev.note || '').trim() || 'Terverifikasi massal oleh Admin',
          reviewNote: 'Terverifikasi massal oleh Admin',
          reviewedAt,
          verifiedAt: reviewedAt,
          updatedAt: reviewedAt,
          reviewedBy,
        }
      : ev
  ));

  const nextSubmissions = { ...(state.submissions || {}) };
  if (nextSubmissions[key]) {
    const existingSub = nextSubmissions[key];
    nextSubmissions[key] = {
      ...existingSub,
      history: history(
        existingSub,
        existingSub.status,
        `Admin memverifikasi sekaligus ${pendingItems.length} bukti capaian unit`,
        actor,
        nextList,
      ),
    };
  }

  const nextRevisions = { ...(state.revisions || {}) };
  if (form) {
    const prevFormRev = nextRevisions[form.id] || { items: {}, sections: {} };
    const nextItemsRev = { ...(prevFormRev.items || {}) };
    let revChanged = false;
    pendingItems.forEach((ev) => {
      if (ev?.indicatorId && nextItemsRev[ev.indicatorId]?.targetColumn === 'Bukti / Gambar Capaian') {
        delete nextItemsRev[ev.indicatorId];
        revChanged = true;
      }
    });
    if (revChanged) {
      nextRevisions[form.id] = {
        ...prevFormRev,
        items: nextItemsRev,
      };
    }
  }

  const indicatorTags = [...new Set(
    pendingItems.map((ev) => indicatorTagById.get(ev.indicatorId) || ev.indicatorId || ev.label).filter(Boolean),
  )];
  const summaryTags = indicatorTags.slice(0, 6).join(', ') + (indicatorTags.length > 6 ? ` (+${indicatorTags.length - 6} lainnya)` : '');

  write(
    {
      ...state,
      evidence: { ...(state.evidence || {}), [key]: nextList },
      submissions: nextSubmissions,
      revisions: nextRevisions,
    },
    {
      throwOnQuota: true,
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `${pendingItems.length} bukti capaian (${cleanEmail}) diverifikasi sekaligus: ${summaryTags}`,
        actor: reviewedBy,
      },
    },
  );

  if (cleanEmail) {
    const verifyPeriodLabel = formatPeriodDisplayName(form || '2026');
    dispatchWorkflowNotification({
      kind: 'SYSTEM',
      priority: 'NORMAL',
      title: `Bukti Capaian Terverifikasi (${pendingItems.length} Dokumen)`,
      message: `Admin telah memverifikasi ${pendingItems.length} dokumen bukti capaian (${summaryTags}) pada periode ${verifyPeriodLabel}.`,
      targetType: 'USER',
      targetEmails: [cleanEmail],
      includeSuperadmin: false,
      actionUrl: resolveUnitKpiEntryPath(cleanEmail, form?.period || '2026'),
      actionLabel: 'Lihat Lembar KPI',
      meta: {
        formId,
        period: form?.period || '2026',
        email: cleanEmail,
        verifiedCount: pendingItems.length,
        indicatorTags,
      },
      actor,
      sendEmail: false,
    });
  }

  return { verifiedCount: pendingItems.length, evidence: nextList };
}

const pruneStateHistoryForQuota = (state) => {
  if (!state || typeof state !== 'object') return state;
  const prunedSubmissions = {};
  for (const [k, sub] of Object.entries(state.submissions || {})) {
    if (!sub || typeof sub !== 'object') continue;
    prunedSubmissions[k] = {
      ...sub,
      history: (Array.isArray(sub.history) ? sub.history.slice(-3) : []).map((h) => ({
        ...h,
        snapshot: h?.snapshot
          ? {
              ...h.snapshot,
              evidence: stripEvidenceDataUrl(h.snapshot.evidence),
            }
          : h?.snapshot,
      })),
    };
  }
  return {
    ...state,
    submissions: prunedSubmissions,
  };
};

const write = (state, options = {}) => {
  const serialized = JSON.stringify(state);
  try {
    writeScopedStore(KEY, serialized);
  } catch {
    try {
      const compactState = pruneStateHistoryForQuota(state);
      writeScopedStore(KEY, JSON.stringify(compactState));
    } catch {
      if (options.throwOnQuota) {
        throw new Error('Penyimpanan lokal peramban penuh sehingga berkas tidak dapat disimpan secara lokal. Gunakan tautan Google Drive atau pastikan koneksi server aktif.');
      }
      // Abaikan bila kuota penyimpanan browser tetap penuh pada operasi latar belakang
    }
  }
  if (!options.skipAudit && options.auditEntry) {
    const entries = read('prp_audit', []);
    try {
      writeScopedJson(
        'prp_audit',
        [
          {
            id: createId('audit'),
            action: options.auditEntry.action || 'KPI_WORKFLOW',
            detail: options.auditEntry.detail || 'Workflow KPI diperbarui',
            actor: options.auditEntry.actor || 'Workflow KPI',
            at: options.auditEntry.at || new Date().toISOString(),
          },
          ...(Array.isArray(entries) ? entries : []),
        ].slice(0, 500),
      );
    } catch {
      // Abaikan kegagalan kuota pada log audit lokal
    }
  }
  if (typeof window !== 'undefined') {
    if (!options.skipAdminEvent) {
      window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: true } }));
    }
    if (!options.skipWorkflowEvent) {
      window.dispatchEvent(new Event(EVENT));
    }
  }
};

export function subscribeKpiWorkflow(callback) {
  const storage = (event) => {
    if (
      !event.key
      || event.key === KEY
      || event.key === 'prp_kpi_config'
      || event.key === SPI_AUDIT_KEY
      || event.key === 'prp_periods'
      || event.key === 'prp_system_config'
    ) {
      callback();
    }
  };
  window.addEventListener(EVENT, callback);
  window.addEventListener(SPI_AUDIT_EVENT, callback);
  window.addEventListener('prp-kpi-config-updated', callback);
  window.addEventListener('prp-admin-updated', callback);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener(SPI_AUDIT_EVENT, callback);
    window.removeEventListener('prp-kpi-config-updated', callback);
    window.removeEventListener('prp-admin-updated', callback);
    window.removeEventListener('storage', storage);
  };
}

export function doesFormMatchPeriod(form, period) {
  if (!form || !period) return false;
  const target = String(period).trim();
  const targetLower = target.toLowerCase();
  const formId = String(form.id || '').trim().toLowerCase();
  const formPeriodId = String(form.periodId || '').trim().toLowerCase();
  const formPeriod = String(form.period || '').trim();
  const formPeriodLower = formPeriod.toLowerCase();
  const formLabelLower = String(form.periodLabel || '').trim().toLowerCase();
  if (!target) return false;
  if (
    formId === targetLower
    || (formPeriodId && formPeriodId === targetLower)
    || (formPeriodLower && formPeriodLower === targetLower)
    || (formLabelLower && formLabelLower === targetLower)
  ) {
    return true;
  }
  // Kompatibilitas form lama tanpa periodId untuk kode periode murni tahun (hanya bila minimal salah satunya 4 digit tahun, mis. '2026' <-> '2025/2026')
  if (!formPeriodId) {
    const normalizedTarget = targetLower.replace(/^per-/, '');
    const normalizedForm = formPeriodLower.replace(/^per-/, '');
    const isSingleYear = (s) => /^(20\d{2})$/.test(s);
    const isPureYearOrRange = (s) => /^(20\d{2})(\s*\/\s*20\d{2})?$/.test(s);
    if (
      isPureYearOrRange(normalizedTarget)
      && isPureYearOrRange(normalizedForm)
      && (isSingleYear(normalizedTarget) || isSingleYear(normalizedForm))
    ) {
      const targetYears = normalizedTarget.match(/\b(20\d{2})\b/g) || [];
      const formYears = normalizedForm.match(/\b(20\d{2})\b/g) || [];
      const targetPrimary = targetYears[targetYears.length - 1];
      const formPrimary = formYears[formYears.length - 1];
      if (targetPrimary && targetPrimary === formPrimary) return true;
      if (targetYears.some((y) => formYears.includes(y))) return true;
    }
  }
  return false;
}

export function getFormForPeriod(period, state = readKpiWorkflow(), { fallbackToLatest = true } = {}) {
  if (!state?.forms?.length) return null;
  if (!period) return state.forms[state.forms.length - 1];
  const targetLower = String(period).trim().toLowerCase();
  const exact = [...state.forms].reverse().find((f) => (
    String(f.periodId || '').trim().toLowerCase() === targetLower
    || String(f.period || '').trim().toLowerCase() === targetLower
    || String(f.periodLabel || '').trim().toLowerCase() === targetLower
    || String(f.id || '').trim().toLowerCase() === targetLower
  ));
  if (exact) return exact;
  const matched = [...state.forms].reverse().find((f) => doesFormMatchPeriod(f, period));
  if (matched) return matched;
  return fallbackToLatest ? state.forms[state.forms.length - 1] : null;
}

export function formatPeriodDisplayName(periodOrForm, fallback = '') {
  if (!periodOrForm) return String(fallback || '');
  if (typeof periodOrForm === 'string') {
    const cleanStr = periodOrForm.trim();
    if (!cleanStr) return String(fallback || '');
    return cleanStr;
  }
  const isInternalId = (v) => /^PER-[A-Z0-9]{5,}$/i.test(String(v || '').trim());
  const candidates = [
    periodOrForm.displayName,
    periodOrForm.periodLabel,
    periodOrForm.label,
    periodOrForm.name,
    periodOrForm.period,
    periodOrForm.year,
    periodOrForm.id,
    fallback,
  ];
  for (const cand of candidates) {
    const clean = String(cand ?? '').trim();
    if (clean && !isInternalId(clean)) return clean;
  }
  const startYr = String(periodOrForm.start || '').match(/\b(20\d{2})\b/)?.[1];
  const endYr = String(periodOrForm.end || '').match(/\b(20\d{2})\b/)?.[1];
  if (startYr && endYr && startYr !== endYr) return `Periode ${startYr}/${endYr}`;
  if (endYr || startYr) return `Periode ${endYr || startYr}`;
  return String(periodOrForm.label || periodOrForm.period || periodOrForm.id || fallback || '');
}

export function listKpiPeriodsWithStatus(state = readKpiWorkflow()) {
  const rawPeriods = read('prp_periods', []);
  const sysDeadline = config().submissionDeadline || null;
  const now = new Date();
  const byKey = new Map();

  const evaluateStatus = (periodObj, yearStr) => {
    if (!periodObj) {
      const isCurrentYear = String(yearStr) === String(new Date().getFullYear());
      const deadlinePassed = sysDeadline && now > new Date(sysDeadline);
      const isOpen = isCurrentYear && !deadlinePassed;
      const lockReason = !isOpen ? (deadlinePassed ? 'Melewati Tenggat Waktu' : 'Periode Historis / Terkunci') : 'Terbuka untuk Pengisian';
      return {
        year: String(yearStr),
        id: String(yearStr),
        label: `Periode Evaluasi ${yearStr}`,
        name: `Periode Evaluasi ${yearStr}`,
        status: isOpen ? 'Active' : 'Archived',
        inputOpen: isOpen,
        isOpenForInput: isOpen,
        isLocked: !isOpen,
        lockReason,
        statusLabel: lockReason,
        deadline: sysDeadline,
      };
    }
    const effectiveEnd = periodObj.end;
    const startOk = Boolean(periodObj.syncedAt && periodObj.inputOpen === true)
      || Boolean(periodObj.status === 'Active' && periodObj.inputOpen === true)
      || !periodObj.start
      || now >= new Date(`${periodObj.start}T00:00:00`);
    const endOk = !effectiveEnd || now <= new Date(`${effectiveEnd}T23:59:59.999`);
    const deadline = periodObj.submissionDeadline || sysDeadline || effectiveEnd || null;
    const deadlineOk = !periodObj.submissionDeadline
      ? (!sysDeadline || now <= new Date(sysDeadline))
      : now <= new Date(periodObj.submissionDeadline);
    const isOpen = periodObj.status === 'Active' && periodObj.inputOpen !== false && startOk && endOk && deadlineOk;
    let lockReason = 'Terbuka untuk Pengisian';
    if (!isOpen) {
      if (periodObj.status === 'Draft') lockReason = 'Draft (Belum Diaktifkan)';
      else if (periodObj.status === 'Archived') lockReason = 'Periode Arsip Terkunci';
      else if (periodObj.inputOpen === false) lockReason = 'Dinonaktifkan / Dikunci Admin';
      else if (!deadlineOk || !endOk) lockReason = 'Tenggat Waktu Berakhir';
      else if (!startOk) lockReason = 'Belum Dibuka';
    }
    const resolvedLabel = periodObj.label || periodObj.name || `Periode Evaluasi ${yearStr}`;
    const displayName = formatPeriodDisplayName({ ...periodObj, label: resolvedLabel, year: String(yearStr) }, resolvedLabel);
    return {
      year: String(yearStr),
      id: periodObj.id || String(yearStr),
      label: resolvedLabel,
      name: resolvedLabel,
      displayName,
      status: periodObj.status || (isOpen ? 'Active' : 'Archived'),
      inputOpen: isOpen,
      isOpenForInput: isOpen,
      isLocked: !isOpen,
      lockReason,
      statusLabel: lockReason,
      deadline,
      submissionDeadline: periodObj.submissionDeadline || '',
      start: periodObj.start || null,
      end: periodObj.end || null,
      tableTemplate: periodObj.tableTemplate || '',
    };
  };

  (Array.isArray(rawPeriods) ? rawPeriods : []).forEach((p) => {
    if (!p) return;
    const rawId = String(p.id || '').trim();
    const idYearMatch = rawId.match(/^PER-(20\d{2})$/i);
    const periodKey = idYearMatch ? idYearMatch[1] : (rawId || String(p.label || '2026'));
    const evaluated = evaluateStatus(p, periodKey);
    byKey.set(periodKey, evaluated);
  });

  const hasExplicitPeriods = Array.isArray(rawPeriods) && rawPeriods.length > 0;
  if (!hasExplicitPeriods) {
    (state?.forms || []).forEach((f) => {
      const ym = String(f.period || '').match(/\b(20\d{2})\b/);
      const yearKey = ym ? ym[1] : String(f.period || '2026');
      if (!byKey.has(yearKey)) {
        byKey.set(yearKey, evaluateStatus(null, yearKey));
      }
    });

    ['2026', '2025', '2024'].forEach((yr) => {
      if (!byKey.has(yr)) {
        byKey.set(yr, evaluateStatus(null, yr));
      }
    });
  }

  const statusRank = (s) => (s === 'Active' ? 2 : (s === 'Draft' ? 1 : 0));
  return [...byKey.values()].sort((a, b) => {
    const rankDiff = statusRank(b.status) - statusRank(a.status);
    if (rankDiff !== 0) return rankDiff;
    const aOpen = a.inputOpen ? 1 : 0;
    const bOpen = b.inputOpen ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    return String(b.start || b.year || '').localeCompare(String(a.start || a.year || ''));
  });
}

export function ensureKpiFormForPeriod(periodObj, actor = null, fallbackSections = [], { useBlankTemplate = false } = {}) {
  if (!periodObj || (!periodObj.id && !periodObj.label)) return null;
  const state = readKpiWorkflow();
  const forms = Array.isArray(state.forms) ? [...state.forms] : [];
  const rawId = String(periodObj.id || '').trim();
  const idYearMatch = rawId.match(/^PER-(20\d{2})$/i);
  const periodKey = idYearMatch ? idYearMatch[1] : (rawId || String(periodObj.label || '2026'));
  const existingIdx = forms.findIndex((f) => (
    doesFormMatchPeriod(f, periodObj.id)
    || doesFormMatchPeriod(f, periodKey)
    || (periodObj.label && doesFormMatchPeriod(f, periodObj.label))
  ));
  const nowIso = new Date().toISOString();
  const nextDeadline = periodObj.submissionDeadline || periodObj.end || '';

  if (existingIdx >= 0) {
    const existing = forms[existingIdx];
    const updated = {
      ...existing,
      version: existing.version || existing.structureRevision || 1,
      periodId: existing.periodId || periodObj.id || periodKey,
      periodLabel: periodObj.label || existing.periodLabel || existing.period,
      deadline: nextDeadline || existing.deadline || '',
      updatedAt: nowIso,
    };
    forms[existingIdx] = updated;
    write(
      { ...state, activeFormId: updated.id, forms },
      { skipAudit: true },
    );
    return updated;
  }

  const wantsBlank = Boolean(useBlankTemplate || String(periodObj.tableTemplate || '').toLowerCase() === 'blank');
  const savedCfg = read('prp_kpi_config', null);
  const blankInit = wantsBlank ? buildBlankKpiTableStructure() : null;
  const templateSections = wantsBlank
    ? (Array.isArray(fallbackSections) && fallbackSections.length > 0 && fallbackSections.length <= 3
        ? fallbackSections
        : blankInit.sections)
    : (Array.isArray(savedCfg?.sections) && savedCfg.sections.length > 0
        ? savedCfg.sections
        : (forms[forms.length - 1]?.sections?.length > 0
          ? forms[forms.length - 1].sections
          : (Array.isArray(fallbackSections) ? fallbackSections : [])));
  if (templateSections.length === 0) return null;
  const normalizedSections = normalizeKpiSections(clone(templateSections));
  const units = getKpiUnits();
  const slug = String(periodObj.id || periodObj.label || 'periode')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  let formId = `form_kpi_${slug || Date.now().toString(36)}`;
  while (forms.some((f) => String(f?.id) === formId)) {
    formId = `${formId}_${Math.random().toString(36).slice(2, 5)}`;
  }

  const templateTableConfig = wantsBlank
    ? normalizeKpiTableConfig(blankInit?.tableConfig || null)
    : (savedCfg?.tableConfig
        ? normalizeKpiTableConfig(savedCfg.tableConfig)
        : (forms[forms.length - 1]?.tableConfig ? normalizeKpiTableConfig(forms[forms.length - 1].tableConfig) : normalizeKpiTableConfig(null)));
  const newForm = {
    id: formId,
    version: 1,
    periodId: periodObj.id || periodKey,
    period: periodKey,
    periodLabel: periodObj.label || periodKey,
    title: `Lembar Evaluasi KPI ITPLN - ${periodObj.label || periodKey}`,
    deadline: nextDeadline,
    sections: normalizedSections,
    tableConfig: templateTableConfig,
    units,
    structureRevision: 1,
    publishedBy: actor?.name || actor?.email || 'Admin',
    publishedAt: nowIso,
    updatedAt: nowIso,
    updatedBy: actor?.name || actor?.email || 'Admin',
  };
  forms.push(newForm);
  write(
    { ...state, activeFormId: newForm.id, forms },
    {
      auditEntry: {
        action: 'KPI_DISTRIBUSI_PERIODE',
        detail: `Formulir evaluasi KPI periode "${periodObj.label || periodKey}" otomatis didistribusikan ke ${units.length} unit aktif`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
  return newForm;
}

export function removeKpiFormsForDeletedPeriod(periodLabelOrId, actor = null) {
  const rawTargets = Array.isArray(periodLabelOrId)
    ? periodLabelOrId
    : (periodLabelOrId && typeof periodLabelOrId === 'object'
      ? [periodLabelOrId.id, periodLabelOrId.label, periodLabelOrId.year]
      : [periodLabelOrId]);
  const targets = [...new Set(rawTargets.map((v) => String(v || '').trim()).filter(Boolean))];
  if (targets.length === 0) return false;
  const targetDisplay = targets[targets.length - 1] || targets[0];
  const matchesDeletedPeriod = (f) => targets.some((t) => doesFormMatchPeriod(f, t));

  const state = readKpiWorkflow();
  const forms = Array.isArray(state.forms) ? state.forms : [];
  const remainingForms = forms.filter((f) => !matchesDeletedPeriod(f));
  const removedFormIds = new Set(
    forms.filter((f) => matchesDeletedPeriod(f)).map((f) => String(f.id)),
  );
  if (removedFormIds.size === 0) return false;

  const isRemovedKey = (k) => {
    const sep = String(k).lastIndexOf(':');
    const fId = sep > 0 ? String(k).slice(0, sep) : String(k);
    return removedFormIds.has(fId);
  };
  const nextDrafts = Object.fromEntries(Object.entries(state.drafts || {}).filter(([k]) => !isRemovedKey(k)));
  const nextSubmissions = Object.fromEntries(Object.entries(state.submissions || {}).filter(([k]) => !isRemovedKey(k)));
  const nextEvidence = Object.fromEntries(Object.entries(state.evidence || {}).filter(([k]) => !isRemovedKey(k)));
  const nextOverrides = Object.fromEntries(Object.entries(state.adminOverrides || {}).filter(([fId]) => !removedFormIds.has(fId)));
  const nextRevisions = Object.fromEntries(Object.entries(state.revisions || {}).filter(([fId]) => !removedFormIds.has(fId)));

  write(
    {
      ...state,
      forms: remainingForms,
      drafts: nextDrafts,
      submissions: nextSubmissions,
      evidence: nextEvidence,
      adminOverrides: nextOverrides,
      revisions: nextRevisions,
      _fullFormResetIds: [...new Set([...(state._fullFormResetIds || []), ...removedFormIds])],
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Formulir periode terhapus (${targetDisplay}) dibersihkan dari daftar aktif`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
  return true;
}

export function syncActiveKpiFormSections(sections, options = {}) {
  if (!Array.isArray(sections) || !sections.length) return null;
  const normalized = normalizeKpiSections(sections);
  const state = readKpiWorkflow();
  if (!state.forms.length) return null;
  let targetIdx = -1;
  if (options.period) {
    for (let i = state.forms.length - 1; i >= 0; i -= 1) {
      if (doesFormMatchPeriod(state.forms[i], options.period)) {
        targetIdx = i;
        break;
      }
    }
    // Bila periode ditunjuk eksplisit (mis. draf 2027) namun belum punya form di workflow,
    // JANGAN timpa formulir periode lain (mis. 2026).
    if (targetIdx < 0) return null;
  } else {
    targetIdx = state.forms.length - 1;
  }
  const latestForm = state.forms[targetIdx];
  const nextTableConfig = options.tableConfig
    ? normalizeKpiTableConfig(options.tableConfig)
    : (latestForm.tableConfig ? normalizeKpiTableConfig(latestForm.tableConfig) : undefined);
  const prevJson = JSON.stringify(latestForm.sections || []);
  const nextJson = JSON.stringify(normalized);
  const prevCfgJson = JSON.stringify(latestForm.tableConfig || null);
  const nextCfgJson = JSON.stringify(nextTableConfig || null);
  const units = getKpiUnits();
  const nextUnits = units.length > 0 ? units : latestForm.units || [];
  if (prevJson === nextJson && prevCfgJson === nextCfgJson && JSON.stringify(latestForm.units || []) === JSON.stringify(nextUnits)) {
    return latestForm;
  }
  const updatedForm = {
    ...latestForm,
    sections: normalized,
    ...(nextTableConfig ? { tableConfig: nextTableConfig } : {}),
    units: nextUnits,
    structureRevision: (Number(latestForm.structureRevision) || 1) + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: options.actor || 'Superadmin PRP',
  };
  const nextForms = state.forms.map((f, idx) => (idx === targetIdx ? updatedForm : f));
  write(
    { ...state, forms: nextForms },
    {
      skipWorkflowEvent: Boolean(options.silent),
      skipAdminEvent: Boolean(options.silent),
      skipAudit: Boolean(options.silent),
    },
  );
  return updatedForm;
}

export function syncPeriodMasterTable(sections, {
  period = String(new Date().getFullYear()),
  periodId = '',
  periodLabel = '',
  actor = null,
  openPeriod = true,
  lockPreviousPeriods = false,
  note = '',
  tableConfig = null,
  tableTemplate = '',
  skipNotification = false,
  allowIncompleteDraft = false,
} = {}) {
  maintenance();
  reviewer(actor);
  const normalized = normalizeKpiSections(sections);
  const cleanTableConfig = normalizeKpiTableConfig(tableConfig);
  if ((!allowIncompleteDraft || openPeriod) && validateKpiSections(normalized).issues.some((issue) => issue.level === 'error')) {
    throw new Error('Perbaiki rumus atau pelanggaran aturan struktur wajib sebelum menyinkronkan periode.');
  }
  const state = readKpiWorkflow();
  const units = getKpiUnits();
  if (!units.length) throw new Error('Belum ada akun unit KPI aktif.');

  const targetPeriod = String(period || new Date().getFullYear()).trim();
  const yearMatch = targetPeriod.match(/\b(20\d{2})\b/);
  const targetYear = yearMatch ? yearMatch[1] : targetPeriod;

  let existingIdx = -1;
  for (let i = state.forms.length - 1; i >= 0; i -= 1) {
    if (doesFormMatchPeriod(state.forms[i], targetPeriod) || (periodId && doesFormMatchPeriod(state.forms[i], periodId))) {
      existingIdx = i;
      break;
    }
  }

  let resolvedPeriodId = String(periodId || '').trim() || `PER-${targetYear}`;
  let resolvedPeriodLabel = String(periodLabel || '').trim() || `Periode Evaluasi KPI ${targetPeriod}`;

  if (typeof localStorage !== 'undefined') {
    const rawPeriods = read('prp_periods', []);
    const list = Array.isArray(rawPeriods) ? [...rawPeriods] : [];
    const periodIdx = list.findIndex(
      (p) => (periodId && String(p.id).toLowerCase() === String(periodId).toLowerCase())
        || String(p.id).toLowerCase() === targetPeriod.toLowerCase()
        || String(p.label || '').toLowerCase() === targetPeriod.toLowerCase()
        || (yearMatch && String(p.id).toLowerCase() === `per-${targetYear}`.toLowerCase())
        || (yearMatch && String(p.start || '').startsWith(targetYear) && String(p.end || '').startsWith(targetYear)),
    );
    if (periodIdx >= 0) {
      resolvedPeriodId = list[periodIdx].id || resolvedPeriodId;
      resolvedPeriodLabel = list[periodIdx].label || resolvedPeriodLabel;
    }
  }

  let syncedForm;
  let nextForms;
  if (existingIdx >= 0) {
    const prevForm = state.forms[existingIdx];
    syncedForm = {
      ...prevForm,
      periodId: prevForm.periodId || resolvedPeriodId,
      period: targetPeriod,
      periodLabel: resolvedPeriodLabel || prevForm.periodLabel,
      sections: normalized,
      tableConfig: cleanTableConfig,
      units,
      structureRevision: (Number(prevForm.structureRevision) || 1) + 1,
      syncedAt: new Date().toISOString(),
      syncedBy: actor?.email || 'prp@itpln.ac.id',
    };
    nextForms = state.forms.map((f, idx) => (idx === existingIdx ? syncedForm : f));
  } else {
    syncedForm = {
      id: createId('form'),
      version: state.forms.length + 1,
      periodId: resolvedPeriodId,
      period: targetPeriod,
      periodLabel: resolvedPeriodLabel,
      sections: normalized,
      tableConfig: cleanTableConfig,
      units,
      structureRevision: 1,
      sentAt: new Date().toISOString(),
      syncedAt: new Date().toISOString(),
      syncedBy: actor?.email || 'prp@itpln.ac.id',
    };
    nextForms = [...state.forms, syncedForm];
  }

  let resolvedNextStatus = openPeriod ? 'Active' : 'Draft';
  if (typeof localStorage !== 'undefined' || typeof sessionStorage !== 'undefined') {
    const rawPeriods = read('prp_periods', []);
    const list = Array.isArray(rawPeriods) ? [...rawPeriods] : [];
    const periodIdx = list.findIndex(
      (p) => String(p.id).toLowerCase() === String(resolvedPeriodId).toLowerCase()
        || String(p.id).toLowerCase() === targetPeriod.toLowerCase()
        || String(p.label || '').toLowerCase() === targetPeriod.toLowerCase(),
    );
    // Periode baru buatan Desainer dengan openPeriod=false selalu mulai sebagai Draft (bukan Archived)
    resolvedNextStatus = openPeriod ? 'Active' : (periodIdx >= 0 ? (list[periodIdx].status || 'Draft') : 'Draft');
    const resolvedTemplate = tableTemplate
      || (periodIdx >= 0 ? list[periodIdx]?.tableTemplate : '')
      || '';
    const nextPeriodRecord = {
      id: periodIdx >= 0 ? list[periodIdx].id : resolvedPeriodId,
      label: periodIdx >= 0 ? list[periodIdx].label : resolvedPeriodLabel,
      start: periodIdx >= 0 && list[periodIdx].start ? list[periodIdx].start : `${targetYear}-01-01`,
      end: periodIdx >= 0 && list[periodIdx].end ? list[periodIdx].end : `${targetYear}-12-31`,
      status: resolvedNextStatus,
      inputOpen: Boolean(openPeriod),
      ...(resolvedTemplate ? { tableTemplate: resolvedTemplate } : {}),
      syncedAt: new Date().toISOString(),
      structureRevision: syncedForm.structureRevision,
    };
    const updatedPeriods = list.map((p, idx) => {
      if (idx === periodIdx) return { ...p, ...nextPeriodRecord };
      if (lockPreviousPeriods && openPeriod && p.status === 'Active') {
        return { ...p, status: 'Archived', inputOpen: false };
      }
      return p;
    });
    if (periodIdx < 0) {
      updatedPeriods.unshift(nextPeriodRecord);
    }
    writeScopedJson('prp_periods', updatedPeriods);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: false, keys: ['prp_periods'] } }));
    }
  }

  const syncDisplayLabel = formatPeriodDisplayName({
    id: resolvedPeriodId,
    year: targetPeriod,
    label: resolvedPeriodLabel,
  });

  write(
    { ...state, ...(openPeriod ? { activeFormId: syncedForm.id } : {}), forms: nextForms },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Sinkronisasi Master Tabel KPI periode ${syncDisplayLabel}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
  if (openPeriod) {
    publishKpiSections(normalized, {
      actor: actor?.email || 'Superadmin PRP',
      snapshot: true,
      period: targetPeriod,
      tableConfig: cleanTableConfig,
      note: note || `Sinkronisasi Master Tabel Periode ${syncDisplayLabel} (${syncedForm.id})`,
    });
  }

  if (openPeriod && !skipNotification) {
    const syncPeriodNorm = String(targetPeriod || '').trim().toLowerCase();
    dispatchWorkflowNotification({
      kind: 'STRUCTURE_SYNC',
      title: `Master Tabel KPI Periode ${syncDisplayLabel} Disinkronkan`,
      message: note
        || `Admin PRP telah menyinkronkan struktur Master Tabel KPI untuk periode ${syncDisplayLabel} (Status: AKTIF / Terbuka untuk Diisi). Data historis periode sebelumnya tetap tersimpan utuh.`,
      targetType: 'ALL',
      actionUrl: `/internal/kpi?period=${encodeURIComponent(targetYear)}`,
      actionLabel: `Buka Tabel Periode ${syncDisplayLabel}`,
      meta: {
        formId: syncedForm.id,
        period: targetPeriod,
        periodLabel: syncDisplayLabel,
        openPeriod,
        status: resolvedNextStatus,
        dedupeKey: `structure-sync:${syncPeriodNorm}`,
      },
      supersedePredicate: (existing) => (
        existing?.kind === 'STRUCTURE_SYNC'
        && String(existing?.meta?.period || '').trim().toLowerCase() === syncPeriodNorm
      ),
      actor,
    });
  }

  return syncedForm;
}

export function getKpiUnits() {
  const accounts = new Map();
  [...MOCK_ACCOUNTS, ...read('prp_users', [])].forEach((user) => {
    if (user?.email) accounts.set(user.email.toLowerCase(), user);
  });
  return [...accounts.values()]
    .filter((user) => {
      if (user.status === 'Nonaktif') return false;
      if (user.role === 'kpi_only' || user.role === 'dual') return true;
      if (user.role === 'spi' && getUserPicCodes(user).includes('SPI')) return true;
      return false;
    })
    .map((user) => ({
      email: user.email.toLowerCase(),
      name: user.unit || user.name,
      picCodes: getUserPicCodes(user),
      role: user.role,
    }));
}

export function syncActiveKpiFormUnits(options = {}) {
  const state = readKpiWorkflow();
  if (!state.forms.length) return null;
  const units = getKpiUnits();
  if (!units.length) return state.forms[state.forms.length - 1];
  const lastIdx = state.forms.length - 1;
  const latestForm = state.forms[lastIdx];
  const activeByEmail = new Map(units.map((u) => [u.email.toLowerCase(), u]));
  const nextUnits = [];
  const seenEmails = new Set();

  (latestForm.units || []).forEach((prevUnit) => {
    const email = String(prevUnit?.email || '').trim().toLowerCase();
    if (!email || seenEmails.has(email)) return;
    const activeMatch = activeByEmail.get(email);
    if (activeMatch) {
      nextUnits.push(activeMatch);
      seenEmails.add(email);
      return;
    }
    const key = submissionKey(latestForm.id, email);
    const subRec = state.submissions?.[key];
    // Hanya pertahankan akun terhapus apabila memiliki pengajuan resmi (bukan draf yatim)
    const hasOfficialSubmission = Boolean(
      subRec && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(subRec.status),
    );
    if (hasOfficialSubmission) {
      nextUnits.push(prevUnit);
      seenEmails.add(email);
    }
  });

  units.forEach((unit) => {
    const email = unit.email.toLowerCase();
    if (!seenEmails.has(email)) {
      nextUnits.push(unit);
      seenEmails.add(email);
    }
  });

  if (JSON.stringify(latestForm.units || []) === JSON.stringify(nextUnits)) return latestForm;
  const updatedForm = { ...latestForm, units: nextUnits };
  const nextForms = state.forms.map((f, idx) => (idx === lastIdx ? updatedForm : f));
  write(
    { ...state, forms: nextForms },
    { skipWorkflowEvent: Boolean(options.silent), skipAdminEvent: Boolean(options.silent), skipAudit: true },
  );
  return updatedForm;
}

export function ensureDefaultKpiDistribution(defaultSections, period = String(new Date().getFullYear()), options = {}) {
  const awaitingBootstrap = Boolean(readActiveAccessToken()) && !isTabBootstrappedForToken();
  const effectiveSilent = Boolean(options.silent) || awaitingBootstrap;
  const writeOpts = {
    skipWorkflowEvent: effectiveSilent,
    skipAdminEvent: effectiveSilent,
    skipAudit: true,
  };
  const state = readKpiWorkflow();
  const defaultPicById = new Map(
    (defaultSections || []).flatMap((sec) => (sec.items || []).map((item) => [item.id, item])),
  );
  if (state.forms.length > 0) {
    const synced = syncActiveKpiFormUnits({ ...options, silent: effectiveSilent }) || state.forms[state.forms.length - 1];
    if (!synced || defaultPicById.size === 0) return synced;
    let hydratedAnyPic = false;
    const defaultD6 = defaultPicById.get('D_6');
    const nextSections = (synced.sections || []).map((sec) => {
      const mappedItems = (sec.items || []).map((item) => {
        const ref = defaultPicById.get(item.id);
        const existingPics = normalizePicCodes(item.pics ?? item.picDisplay ?? []);
        if (!ref || existingPics.length > 0 || item.picClearedByAdmin) return item;
        const fallbackPics = normalizePicCodes(ref.pics ?? ref.picDisplay ?? []);
        if (!fallbackPics.length) return item;
        hydratedAnyPic = true;
        return {
          ...item,
          pics: fallbackPics,
          picDisplay: ref.picDisplay || fallbackPics.join(', '),
        };
      });
      if (!synced.structureRevision && sec.code === 'D' && defaultD6 && !mappedItems.some((it) => it.id === 'D_6') && mappedItems.some((it) => it.id === 'D_5')) {
        hydratedAnyPic = true;
        return {
          ...sec,
          totalWeight: sec.totalWeight === -12.5 ? -15 : sec.totalWeight,
          maxPenaltyWeight: sec.maxPenaltyWeight === 12.5 ? 15 : sec.maxPenaltyWeight,
          items: [...mappedItems, clone(defaultD6)],
        };
      }
      return {
        ...sec,
        items: mappedItems,
      };
    });
    if (!hydratedAnyPic) return synced;
    const freshState = readKpiWorkflow();
    const lastIdx = freshState.forms.length - 1;
    const updatedForm = { ...freshState.forms[lastIdx], sections: normalizeKpiSections(nextSections) };
    const nextForms = freshState.forms.map((f, idx) => (idx === lastIdx ? updatedForm : f));
    write({ ...freshState, forms: nextForms }, writeOpts);
    return updatedForm;
  }
  const units = getKpiUnits();
  if (!units.length || !Array.isArray(defaultSections) || !defaultSections.length) return null;
  const published = read('prp_kpi_config', null);
  const canUsePublished = Boolean(
    published?.sections?.length
    && (!published.period || doesFormMatchPeriod({ period: published.period }, period)),
  );
  const rawSections = (canUsePublished ? published.sections : defaultSections).map((sec) => ({
    ...sec,
    items: (sec.items || []).map((item) => {
      const ref = defaultPicById.get(item.id);
      const existingPics = normalizePicCodes(item.pics ?? item.picDisplay ?? []);
      if (!ref || existingPics.length > 0 || item.picClearedByAdmin) return item;
      const fallbackPics = normalizePicCodes(ref.pics ?? ref.picDisplay ?? []);
      return {
        ...item,
        pics: fallbackPics,
        picDisplay: ref.picDisplay || fallbackPics.join(', '),
      };
    }),
  }));
  const normalized = normalizeKpiSections(rawSections);
  const canonicalPeriodSlug = String(period || '2026').replace(/[^a-zA-Z0-9_-]+/g, '_') || '2026';
  const form = {
    id: `form_kpi_${canonicalPeriodSlug}`,
    version: 1,
    period,
    sections: normalized,
    units,
    sentAt: new Date().toISOString(),
  };
  // Saat sesi backend belum selesai bootstrap, jangan tulis/seed storage atau kirim push agar state pusat tidak tertimpa
  if (awaitingBootstrap) {
    return form;
  }
  write({ ...state, forms: [form] }, writeOpts);
  if (!published?.sections?.length && !effectiveSilent) {
    publishKpiSections(normalized, { actor: 'Sistem Inisialisasi PRP', snapshot: true, period, note: `Distribusi awal periode ${period}` });
  }
  return form;
}

export function distributeKpiForm(sections, {
  period = String(new Date().getFullYear()),
  periodId = '',
  periodLabel = '',
  actor,
  tableConfig = null,
  syncPeriodRegistry = false,
  lockPreviousPeriods = true,
} = {}) {
  maintenance();
  reviewer(actor);
  const normalized = normalizeKpiSections(sections);
  const cleanTableConfig = normalizeKpiTableConfig(tableConfig);
  if (validateKpiSections(normalized).issues.some((issue) => issue.level === 'error')) {
    throw new Error('Perbaiki rumus atau pelanggaran aturan struktur wajib sebelum mendistribusikan.');
  }
  const state = readKpiWorkflow();
  const units = getKpiUnits();
  if (!units.length) throw new Error('Belum ada akun unit KPI aktif.');
  const cleanPeriod = String(period || new Date().getFullYear()).trim();
  const yearMatch = cleanPeriod.match(/\b(20\d{2})\b/);
  const targetYear = yearMatch ? yearMatch[1] : cleanPeriod;
  const resolvedPeriodId = String(periodId || '').trim() || `PER-${targetYear}`;
  const resolvedPeriodLabel = String(periodLabel || '').trim() || `Periode Evaluasi KPI ${cleanPeriod}`;

  let existingIdx = -1;
  for (let i = state.forms.length - 1; i >= 0; i -= 1) {
    if (doesFormMatchPeriod(state.forms[i], cleanPeriod) || (periodId && doesFormMatchPeriod(state.forms[i], periodId))) {
      existingIdx = i;
      break;
    }
  }

  let form;
  let nextForms;
  if (existingIdx >= 0) {
    const prevForm = state.forms[existingIdx];
    form = {
      ...prevForm,
      version: (Number(prevForm.version) || state.forms.length) + 1,
      periodId: prevForm.periodId || resolvedPeriodId,
      period: cleanPeriod,
      periodLabel: resolvedPeriodLabel || prevForm.periodLabel,
      sections: normalized,
      tableConfig: cleanTableConfig,
      units,
      structureRevision: (Number(prevForm.structureRevision) || 1) + 1,
      sentAt: new Date().toISOString(),
    };
    nextForms = state.forms.map((f, idx) => (idx === existingIdx ? form : f));
  } else {
    form = {
      id: createId('form'),
      version: state.forms.length + 1,
      periodId: resolvedPeriodId,
      period: cleanPeriod,
      periodLabel: resolvedPeriodLabel,
      sections: normalized,
      tableConfig: cleanTableConfig,
      units,
      structureRevision: 1,
      sentAt: new Date().toISOString(),
    };
    nextForms = [...state.forms, form];
  }

  if (syncPeriodRegistry && (typeof localStorage !== 'undefined' || typeof sessionStorage !== 'undefined')) {
    const rawPeriods = read('prp_periods', []);
    const list = Array.isArray(rawPeriods) ? [...rawPeriods] : [];
    const nowIso = new Date().toISOString();
    const matchedIdx = list.findIndex(
      (p) => String(p?.id || '').toLowerCase() === resolvedPeriodId.toLowerCase()
        || String(p?.id || '').toLowerCase() === cleanPeriod.toLowerCase()
        || String(p?.label || '').toLowerCase() === cleanPeriod.toLowerCase()
        || String(p?.label || '').toLowerCase() === resolvedPeriodLabel.toLowerCase(),
    );
    const updatedPeriods = list.map((p, idx) => {
      if (idx === matchedIdx) {
        return {
          ...p,
          status: 'Active',
          inputOpen: true,
          syncedAt: nowIso,
          structureRevision: form.structureRevision,
        };
      }
      if (lockPreviousPeriods && p?.status === 'Active') {
        return { ...p, status: 'Archived', inputOpen: false };
      }
      return p;
    });
    if (matchedIdx < 0) {
      updatedPeriods.unshift({
        id: resolvedPeriodId,
        label: resolvedPeriodLabel,
        start: `${targetYear}-01-01`,
        end: `${targetYear}-12-31`,
        status: 'Active',
        inputOpen: true,
        syncedAt: nowIso,
        structureRevision: form.structureRevision,
      });
    }
    writeScopedJson('prp_periods', updatedPeriods);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: false, keys: ['prp_periods'] } }));
    }
  }

  const distPeriodDisplay = formatPeriodDisplayName({
    id: resolvedPeriodId,
    year: cleanPeriod,
    label: resolvedPeriodLabel,
  });

  write(
    { ...state, activeFormId: form.id, forms: nextForms },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Formulir Evaluasi KPI periode ${distPeriodDisplay} didistribusikan`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
  publishKpiSections(normalized, {
    actor: actor?.email || 'Superadmin PRP',
    snapshot: true,
    period: cleanPeriod,
    tableConfig: cleanTableConfig,
    note: `Distribusi periode ${distPeriodDisplay} (${form.id})`,
  });
  const distPeriodNorm = String(cleanPeriod || '').trim().toLowerCase();
  dispatchWorkflowNotification({
    kind: 'STRUCTURE_SYNC',
    title: `Formulir Evaluasi KPI Periode ${distPeriodDisplay} Didistribusikan`,
    message: `Admin PRP telah mendistribusikan struktur tabel KPI periode ${distPeriodDisplay} ke seluruh unit kerja PIC. Silakan buka lembar kerja untuk mengisi capaian unit Anda.`,
    targetType: 'ALL',
    actionUrl: `/internal/kpi?period=${encodeURIComponent(cleanPeriod)}`,
    actionLabel: 'Buka Lembar Kerja KPI',
    meta: {
      formId: form.id,
      period: cleanPeriod,
      periodLabel: distPeriodDisplay,
      dedupeKey: `distribute-form:${distPeriodNorm}`,
    },
    supersedePredicate: (existing) => (
      existing?.kind === 'STRUCTURE_SYNC'
      && String(existing?.meta?.period || '').trim().toLowerCase() === distPeriodNorm
    ),
    actor,
  });
  return form;
}

export function getUnitKpiForm(email, state = readKpiWorkflow(), period = null, { fallbackToLatest = true } = {}) {
  const normalizedEmail = email?.toLowerCase();
  if (!normalizedEmail || !state.forms?.length) return null;
  const isSpiAccount = normalizedEmail === 'spi@itpln.ac.id'
    || [...MOCK_ACCOUNTS, ...read('prp_users', [])].some((u) => u?.email?.toLowerCase() === normalizedEmail && u?.role === 'spi');
  if (period) {
    const periodMatch = [...state.forms].reverse().find(
      (form) => doesFormMatchPeriod(form, period) && (isSpiAccount || form.units?.some((unit) => unit.email === normalizedEmail)),
    );
    if (periodMatch) return periodMatch;
    const isActiveKpiUnitForPeriod = isSpiAccount || getKpiUnits().some((unit) => unit.email === normalizedEmail);
    if (isActiveKpiUnitForPeriod) {
      const anyPeriodForm = [...state.forms].reverse().find((form) => doesFormMatchPeriod(form, period));
      if (anyPeriodForm) return anyPeriodForm;
    }
    if (!fallbackToLatest) return null;
  }
  const directMatch = [...state.forms].reverse().find((form) => form.units?.some((unit) => unit.email === normalizedEmail));
  if (directMatch) return directMatch;
  const isActiveKpiUnit = isSpiAccount || getKpiUnits().some((unit) => unit.email === normalizedEmail);
  return isActiveKpiUnit ? state.forms[state.forms.length - 1] : null;
}

export function readUnitSubmission(formId, email, state = readKpiWorkflow()) {
  return state.submissions[submissionKey(formId, email)] || null;
}

export function readAdminKpiOverride(formId, state = readKpiWorkflow()) {
  if (!formId) return { values: {}, notes: {}, updatedAt: null, updatedBy: null };
  return state.adminOverrides?.[formId] || { values: {}, notes: {}, updatedAt: null, updatedBy: null };
}

export function saveAdminKpiOverride(formId, actor, { values = {}, notes = {} } = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');

  const prevOverride = state.adminOverrides?.[form.id] || { values: {}, notes: {} };
  const nextValues = { ...(prevOverride.values || {}) };
  Object.entries(values || {}).forEach(([subKey, rawVal]) => {
    const str = String(rawVal ?? '').trim();
    if (str === '') {
      delete nextValues[subKey];
    } else {
      nextValues[subKey] = rawVal;
    }
  });

  const nextNotes = { ...(prevOverride.notes || {}) };
  Object.entries(notes || {}).forEach(([itemId, rawNote]) => {
    const str = String(rawNote ?? '').trim();
    if (str === '') {
      delete nextNotes[itemId];
    } else {
      nextNotes[itemId] = str;
    }
  });

  const overrideRecord = {
    formId: form.id,
    values: nextValues,
    notes: nextNotes,
    updatedAt: new Date().toISOString(),
    updatedBy: actor?.name || 'Admin PRP',
    updatedByEmail: actor?.email || 'prp@itpln.ac.id',
  };

  write(
    {
      ...state,
      adminOverrides: {
        ...(state.adminOverrides || {}),
        [form.id]: overrideRecord,
      },
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Override nilai/catatan Admin disimpan pada formulir ${form.period || form.id}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  return overrideRecord;
}

/** Simpan edit langsung Admin PRP terhadap isian & status unit tertentu (baik sebelum kirim, draft, dikirim, maupun revisi). */
export function saveUnitKpiByAdmin(formId, targetEmail, actor, {
  values = {},
  notes = {},
  statusTransition = null,
  revisionNote = '',
  deferEmailDispatch = false,
} = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');

  const normalizedEmail = String(targetEmail || '').trim().toLowerCase();
  if (!normalizedEmail) throw new Error('Akun unit target tidak valid.');

  const targetUnit = (form.units || []).find((u) => u.email?.toLowerCase() === normalizedEmail)
    || getKpiUnits().find((u) => u.email?.toLowerCase() === normalizedEmail)
    || { email: normalizedEmail, name: normalizedEmail, picCodes: [] };

  const unitProxy = {
    role: normalizedEmail === 'spi@itpln.ac.id' ? 'spi' : 'kpi_only',
    status: 'Aktif',
    email: normalizedEmail,
    unit: targetUnit.name,
    picCodes: targetUnit.picCodes || [],
  };

  const hasPicScope = Array.isArray(targetUnit.picCodes) && targetUnit.picCodes.length > 0;
  const scopedEntries = hasPicScope
    ? getEditableItemsForUser(form, unitProxy)
    : (form.sections || []).flatMap((section) => (section.items || []).map((item) => ({ section, item })));

  const allowedSubKeys = new Set();
  const allowedItemIds = new Set();
  scopedEntries.forEach(({ item }) => {
    allowedItemIds.add(item.id);
    (item.subrows || []).forEach((sub) => allowedSubKeys.add(sub.key));
  });

  const sKey = submissionKey(form.id, normalizedEmail);
  const existingSub = state.submissions?.[sKey] || null;
  const existingDraft = state.drafts?.[sKey] || null;

  const baseValues = { ...(existingDraft?.values || {}), ...(existingSub?.values || {}) };
  const nextValues = { ...baseValues };
  Object.entries(values || {}).forEach(([subKey, rawVal]) => {
    if (!allowedSubKeys.has(subKey)) return;
    const str = String(rawVal ?? '').trim();
    if (str === '') {
      delete nextValues[subKey];
    } else {
      nextValues[subKey] = rawVal;
    }
  });

  const baseNotes = { ...(existingDraft?.notes || {}), ...(existingSub?.notes || {}) };
  const nextNotes = { ...baseNotes };
  Object.entries(notes || {}).forEach(([itemId, rawNote]) => {
    if (!allowedItemIds.has(itemId)) return;
    const str = String(rawNote ?? '').trim();
    if (str === '') {
      delete nextNotes[itemId];
    } else {
      nextNotes[itemId] = str;
    }
  });

  const integrated = readIntegratedKpiBoard(form.id, state);
  const evalValues = { ...integrated.values, ...nextValues };
  const sectionBuckets = new Map();
  scopedEntries.forEach(({ section, item }) => {
    const computed = computeKpiItem(item, evalValues, section.isPenaltySection, form.sections);
    if (!sectionBuckets.has(section.code)) {
      sectionBuckets.set(section.code, { code: section.code, title: section.title, score: 0 });
    }
    if (computed.ratioPercent !== null) {
      sectionBuckets.get(section.code).score += computed.weightedScore || 0;
    }
  });
  const sectionScores = [...sectionBuckets.values()];
  const maxPositiveScore = computeKpiMaxPositiveScore(form.sections);
  const totalScore = Number(
    clampInstitutionTotalScore(
      sectionScores.reduce((sum, s) => sum + s.score, 0),
      maxPositiveScore,
    ).toFixed(2),
  );

  const now = new Date().toISOString();
  const evList = readUnitEvidence(form.id, normalizedEmail, state);
  const trimmedNote = String(revisionNote || '').trim();
  const nextSubmissions = { ...(state.submissions || {}) };
  const nextDrafts = { ...(state.drafts || {}) };
  const nextAdminOverrides = { ...(state.adminOverrides || {}) };

  // Sinkronkan agar override lama di item unit yang baru diedit tidak menimpa data unit terbaru
  if (nextAdminOverrides[form.id]) {
    const cleanedOverrideVals = { ...(nextAdminOverrides[form.id].values || {}) };
    const cleanedOverrideNotes = { ...(nextAdminOverrides[form.id].notes || {}) };
    allowedSubKeys.forEach((k) => { delete cleanedOverrideVals[k]; });
    allowedItemIds.forEach((id) => { delete cleanedOverrideNotes[id]; });
    nextAdminOverrides[form.id] = {
      ...nextAdminOverrides[form.id],
      values: cleanedOverrideVals,
      notes: cleanedOverrideNotes,
    };
  }

  let resultRecord = existingSub;

  if (statusTransition === 'DRAFT' || (!existingSub && !statusTransition)) {
    nextDrafts[sKey] = {
      formId: form.id,
      email: normalizedEmail,
      unit: targetUnit.name,
      picCodes: targetUnit.picCodes || [],
      values: nextValues,
      notes: nextNotes,
      updatedAt: now,
      updatedByAdmin: actor?.email || 'prp@itpln.ac.id',
    };
    if (statusTransition === 'DRAFT' && existingSub) {
      delete nextSubmissions[sKey];
      resultRecord = null;
    }
  } else {
    const nextStatus = statusTransition || existingSub?.status || 'SUBMITTED';
    const historyNote = trimmedNote || (statusTransition && statusTransition !== existingSub?.status
      ? `Nilai diperbarui dan status ditetapkan ke ${statusTransition} oleh Admin PRP`
      : 'Isian capaian dan keterangan disesuaikan langsung oleh Admin PRP');

    resultRecord = {
      ...(existingSub || {
        formId: form.id,
        email: normalizedEmail,
        unit: targetUnit.name,
        picCodes: targetUnit.picCodes || [],
        assignedIndicatorIds: scopedEntries.map(({ item }) => item.id),
        submittedAt: now,
        submittedBy: actor?.email || normalizedEmail,
      }),
      unit: targetUnit.name,
      picCodes: targetUnit.picCodes || [],
      assignedIndicatorIds: scopedEntries.map(({ item }) => item.id),
      status: nextStatus,
      values: nextValues,
      notes: nextNotes,
      sectionScores,
      totalScore,
      updatedAt: now,
      reviewedAt: now,
      reviewedBy: actor?.email || 'prp@itpln.ac.id',
      revisionNote: trimmedNote || (nextStatus === 'APPROVED' || nextStatus === 'LOCKED' ? '' : (existingSub?.revisionNote || '')),
      history: history(existingSub, nextStatus, historyNote, actor, evList),
    };
    nextSubmissions[sKey] = resultRecord;

    if (nextStatus === 'NEEDS_REVISION') {
      nextDrafts[sKey] = {
        formId: form.id,
        email: normalizedEmail,
        unit: targetUnit.name,
        picCodes: targetUnit.picCodes || [],
        values: nextValues,
        notes: nextNotes,
        updatedAt: now,
        updatedByAdmin: actor?.email || 'prp@itpln.ac.id',
      };
    } else {
      delete nextDrafts[sKey];
    }
  }

  write(
    {
      ...state,
      submissions: nextSubmissions,
      drafts: nextDrafts,
      adminOverrides: nextAdminOverrides,
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Admin memperbarui data unit ${targetUnit.name} (${statusTransition || resultRecord?.status || 'DRAFT'})`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  const actionDesc = trimmedNote
    ? `Admin memperbarui data unit ${targetUnit.name} (${trimmedNote}).`
    : `Admin menyesuaikan isian atau status KPI unit ${targetUnit.name} secara langsung.`;

  dispatchWorkflowNotification({
    kind: statusTransition === 'NEEDS_REVISION' ? 'REVISION' : 'WORKFLOW',
    priority: statusTransition === 'NEEDS_REVISION' ? 'URGENT' : 'NORMAL',
    title: `Pembaruan KPI Unit oleh Admin (${targetUnit.name})`,
    message: actionDesc,
    targetType: 'USER',
    targetEmails: [normalizedEmail],
    includeSuperadmin: true,
    actionUrl: resolveUnitKpiEntryPath(normalizedEmail, form.period || '2026'),
    actionLabel: 'Buka Lembar KPI Unit',
    meta: { formId: form.id, period: form.period, email: normalizedEmail, status: statusTransition || resultRecord?.status || 'DRAFT' },
    actor,
    sendEmail: Boolean(trimmedNote || statusTransition),
    deferEmailDispatch,
    emailRecipients: [normalizedEmail],
    emailSubject: `[PERFORMA KPI - Periode ${form.period}] Pembaruan Data Unit ${targetUnit.name}`,
    emailBody: `Yth. ${targetUnit.name},\n\n${actionDesc}\nPeriode: ${form.period}\n\nSilakan masuk ke Portal KPI ITPLN untuk meninjau pembaruan tersebut.`,
  });

  return {
    record: resultRecord,
    draft: nextDrafts[sKey] || null,
    totalScore,
    sectionScores,
  };
}

export function readKpiRevisions(formId, state = readKpiWorkflow()) {
  if (!formId) return { items: {}, sections: {} };
  const record = state.revisions?.[formId];
  return {
    items: record?.items || {},
    sections: record?.sections || {},
  };
}

export function saveKpiRevisionComment(formId, actor, {
  scope = 'ITEM',
  targetId = '',
  targetColumn = '',
  targetEmail = '',
  comment = '',
  resolved = false,
} = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId) || state.forms[state.forms.length - 1];
  if (!form) throw new Error('Formulir KPI tidak ditemukan.');
  const normalizedTarget = String(targetId || '').trim();
  if (!normalizedTarget) throw new Error('Target item atau bagian revisi wajib dipilih.');

  const normalizedColumn = String(targetColumn || '').trim();
  const scopedTargetEmail = String(targetEmail || '').trim().toLowerCase();
  const trimmedComment = String(comment || '').trim();
  const prevFormRev = state.revisions?.[form.id] || { items: {}, sections: {} };
  const nextItems = { ...(prevFormRev.items || {}) };
  const nextSections = { ...(prevFormRev.sections || {}) };
  const now = new Date().toISOString();

  let targetLabel = normalizedTarget;
  let affectedPics = [];
  let affectedItems = [];

  if (scope === 'SECTION') {
    const sec = (form.sections || []).find((s) => s.code === normalizedTarget);
    targetLabel = sec ? `Bagian ${sec.code} (${sec.title})` : `Bagian ${normalizedTarget}`;
    affectedItems = sec?.items || [];
    affectedPics = normalizePicCodes(affectedItems.flatMap((it) => it.pics || []));
    if (!trimmedComment || resolved) {
      delete nextSections[normalizedTarget];
    } else {
      nextSections[normalizedTarget] = {
        scope: 'SECTION',
        targetId: normalizedTarget,
        targetColumn: normalizedColumn,
        targetEmail: scopedTargetEmail,
        label: targetLabel,
        comment: trimmedComment,
        status: 'NEEDS_REVISION',
        updatedAt: now,
        authorEmail: actor?.email || 'prp@itpln.ac.id',
        authorName: actor?.name || 'Admin PRP',
      };
    }
  } else {
    let foundSec = null;
    let foundItem = null;
    (form.sections || []).forEach((s) => {
      (s.items || []).forEach((it) => {
        if (it.id === normalizedTarget) {
          foundSec = s;
          foundItem = it;
        }
      });
    });
    targetLabel = foundItem
      ? `Indikator ${foundSec.code}.${foundItem.no} (${foundItem.indikator})`
      : `Indikator ${normalizedTarget}`;
    affectedItems = foundItem ? [foundItem] : [];
    affectedPics = foundItem ? normalizePicCodes(foundItem.pics || foundItem.picDisplay || []) : [];

    if (!trimmedComment || resolved) {
      delete nextItems[normalizedTarget];
    } else {
      nextItems[normalizedTarget] = {
        scope: 'ITEM',
        targetId: normalizedTarget,
        targetColumn: normalizedColumn,
        targetEmail: scopedTargetEmail,
        sectionCode: foundSec?.code || '',
        indicatorNo: foundItem?.no || '',
        label: targetLabel,
        comment: trimmedComment,
        picCodes: affectedPics,
        status: 'NEEDS_REVISION',
        updatedAt: now,
        authorEmail: actor?.email || 'prp@itpln.ac.id',
        authorName: actor?.name || 'Admin PRP',
      };
    }
  }

  const columnTag = normalizedColumn && normalizedColumn !== 'Semua Kolom' ? ` [${normalizedColumn}]` : '';
  const nextSubmissions = { ...(state.submissions || {}) };
  const nextDrafts = { ...(state.drafts || {}) };
  const affectedUnitEmails = new Set();

  if (trimmedComment && !resolved && (affectedItems.length > 0 || scopedTargetEmail)) {
    const unitPool = scopedTargetEmail
      ? (form.units || []).filter((unit) => unit.email?.toLowerCase() === scopedTargetEmail)
      : (form.units || []);

    if (scopedTargetEmail && unitPool.length === 0) {
      affectedUnitEmails.add(scopedTargetEmail);
    }

    unitPool.forEach((unit) => {
      const isSpiUnit = unit.email?.toLowerCase() === 'spi@itpln.ac.id';
      const fakeUser = { role: isSpiUnit ? 'spi' : 'kpi_only', status: 'Aktif', email: unit.email, picCodes: unit.picCodes, unit: unit.name };
      const matchesUnit = scopedTargetEmail
        ? unit.email.toLowerCase() === scopedTargetEmail
        : affectedItems.some((it) => canUserEditKpiItem(it, fakeUser));
      if (matchesUnit) {
        affectedUnitEmails.add(unit.email.toLowerCase());
        const sKey = submissionKey(form.id, unit.email);
        const existingSub = nextSubmissions[sKey];
        if (existingSub && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(existingSub.status)) {
          const ev = readUnitEvidence(form.id, unit.email, state);
          nextSubmissions[sKey] = {
            ...existingSub,
            status: 'NEEDS_REVISION',
            revisionNote: `[${targetLabel}${columnTag}] ${trimmedComment}`,
            reviewedAt: now,
            history: history(existingSub, 'NEEDS_REVISION', `Catatan Revisi Admin (${targetLabel}${columnTag}): ${trimmedComment}`, actor, ev),
          };
          nextDrafts[sKey] = {
            ...(nextDrafts[sKey] || {}),
            formId: form.id,
            email: unit.email.toLowerCase(),
            unit: existingSub.unit || unit.name,
            picCodes: existingSub.picCodes || unit.picCodes || [],
            values: { ...(existingSub.values || {}) },
            notes: { ...(existingSub.notes || {}) },
            updatedAt: now,
          };
        }
      }
    });
  }

  const nextForms = (trimmedComment && !resolved)
    ? (state.forms || []).map((f) => (f.id === form.id ? { ...f, renbangValidatedFinal: false } : f))
    : state.forms;

  write(
    {
      ...state,
      forms: nextForms,
      submissions: nextSubmissions,
      drafts: nextDrafts,
      revisions: {
        ...(state.revisions || {}),
        [form.id]: {
          items: nextItems,
          sections: nextSections,
        },
      },
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Catatan revisi Admin (${targetLabel}${columnTag}): ${trimmedComment || 'Diselesaikan'}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  if (trimmedComment && !resolved) {
    const recipientEmails = [...affectedUnitEmails];
    const focusParam = scope === 'ITEM' ? `&focusItem=${encodeURIComponent(normalizedTarget)}` : `&focusSection=${encodeURIComponent(normalizedTarget)}`;
    const primaryRecipient = recipientEmails[0] || '';
    dispatchWorkflowNotification({
      kind: 'REVISION',
      priority: 'URGENT',
      title: `Catatan Revisi Admin: ${targetLabel}${columnTag}`,
      message: `Admin memberikan catatan revisi pada ${targetLabel}${columnTag}: "${trimmedComment}". Silakan perbaiki isian atau bukti pendukung Anda.`,
      targetType: recipientEmails.length > 0 ? 'USER' : (affectedPics.length > 0 ? 'PIC' : 'ALL'),
      targetEmails: recipientEmails,
      targetPicCodes: affectedPics,
      includeSuperadmin: true,
      actionUrl: resolveUnitKpiEntryPath(primaryRecipient, form.period || '2026', focusParam),
      actionLabel: 'Perbaiki Baris Indikator',
      meta: {
        formId: form.id,
        period: form.period,
        scope,
        targetId: normalizedTarget,
        targetColumn: normalizedColumn,
        picCodes: affectedPics,
        comment: trimmedComment,
      },
      actor,
      sendEmail: recipientEmails.length > 0,
      emailRecipients: recipientEmails,
      emailSubject: `[REVISI KPI ITPLN - Periode ${form.period}] ${targetLabel}${columnTag}`,
      emailBody: `Yth. Bapak/Ibu PIC (${affectedPics.join(', ') || 'Unit Kerja'}),\n\nAdmin KPI ITPLN telah mengirimkan catatan revisi evaluasi KPI pada:\nTarget: ${targetLabel}${columnTag ? `\nKolom Spesifik: ${normalizedColumn}` : ''}\nPeriode: ${form.period}\nCatatan Revisi: "${trimmedComment}"\n\nSilakan masuk ke Portal KPI ITPLN untuk menindaklanjuti revisi tersebut.`,
    });
  }

  return {
    items: nextItems,
    sections: nextSections,
    notifiedEmails: [...affectedUnitEmails],
  };
}

export function clearUnitKpiDraft(formId, user, { clearPendingEvidence = false } = {}) {
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId);
  if (!form || !user?.email) return;
  const key = submissionKey(formId, user.email);
  const previous = state.submissions[key];
  if (previous && !['NEEDS_REVISION', 'REJECTED'].includes(previous.status)) return;
  const nextDrafts = { ...(state.drafts || {}) };
  const nextClearedTs = { ...(state._clearedDraftTimestamps || {}) };
  const nowMs = Date.now();
  let nextClearedDraftKeys = [...(state._clearedDraftKeys || [])];

  if (previous && ['NEEDS_REVISION', 'REJECTED'].includes(previous.status)) {
    const emptyEditableValues = {};
    const emptyEditableNotes = {};
    (form.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        if (!canUserEditKpiItem(item, user)) return;
        emptyEditableNotes[item.id] = '';
        (item.subrows || []).forEach((sub) => {
          emptyEditableValues[sub.key] = '';
        });
      });
    });
    nextDrafts[key] = {
      formId,
      email: user.email.toLowerCase(),
      unit: user.unit || user.name || user.email,
      picCodes: getUserPicCodes(user),
      values: emptyEditableValues,
      notes: emptyEditableNotes,
      clearedExplicitly: true,
      updatedAt: new Date(nowMs).toISOString(),
    };
    nextClearedDraftKeys = nextClearedDraftKeys.filter((k) => k !== key);
    delete nextClearedTs[key];
  } else {
    delete nextDrafts[key];
    nextClearedDraftKeys = [...new Set([...nextClearedDraftKeys, key])];
    nextClearedTs[key] = nowMs;
  }

  const nextEvidence = { ...(state.evidence || {}) };
  let clearedEvidenceKeys = [...(state._clearedEvidenceKeys || [])];
  if (clearPendingEvidence) {
    const existingList = Array.isArray(nextEvidence[key]) ? nextEvidence[key] : [];
    const remaining = existingList.filter((ev) => ev?.status === 'VERIFIED');
    if (remaining.length > 0) {
      nextEvidence[key] = remaining;
      clearedEvidenceKeys = clearedEvidenceKeys.filter((k) => k !== key);
    } else {
      nextEvidence[key] = [];
      clearedEvidenceKeys = [...new Set([...clearedEvidenceKeys, key])];
    }
  }
  clearLocalEntryCacheForForm(formId, user.email);
  write(
    {
      ...state,
      drafts: nextDrafts,
      evidence: nextEvidence,
      _clearedDraftKeys: nextClearedDraftKeys,
      _clearedDraftTimestamps: nextClearedTs,
      _clearedEvidenceKeys: clearedEvidenceKeys,
    },
    { skipAudit: true },
  );
}

const nowIso = () => new Date().toISOString();

function clearLocalEntryCacheForForm(formId, targetEmail = null) {
  try {
    if (typeof localStorage === 'undefined' || !formId) return;
    const emailLower = targetEmail ? String(targetEmail).trim().toLowerCase() : null;
    const prefixes = emailLower
      ? [
          `performa_kpi_bagian_abcd_v5:${formId}:${emailLower}`,
          `performa_kpi_notes_v1:${formId}:${emailLower}`,
          `performa_kpi_workflow_v1:${formId}:${emailLower}`,
        ]
      : [
          `performa_kpi_bagian_abcd_v5:${formId}`,
          `performa_kpi_notes_v1:${formId}`,
          `performa_kpi_local_evidence_v1:${formId}`,
          `performa_kpi_workflow_v1:${formId}`,
        ];
    const keysToRemove = new Set();
    if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (!k) continue;
        const kLower = k.toLowerCase();
        if (emailLower) {
          if (prefixes.some((p) => kLower === p.toLowerCase())) keysToRemove.add(k);
        } else if (prefixes.some((p) => k === p || k.startsWith(`${p}:`))) {
          keysToRemove.add(k);
        }
      }
    } else {
      prefixes.forEach((p) => keysToRemove.add(p));
    }
    keysToRemove.forEach((k) => {
      if (typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(k);
      } else if (typeof localStorage.setItem === 'function') {
        localStorage.setItem(k, '');
      }
    });
  } catch {
    // Abaikan kegagalan pembersihan cache lokal
  }
}

function markObsoleteUnitStatusNotifsRead(formId, targetEmail = null) {
  try {
    const all = readNotifScopedJson(NOTIF_KEY, []);
    if (!Array.isArray(all) || all.length === 0) return;
    const cleanTarget = targetEmail ? String(targetEmail).trim().toLowerCase() : '';
    let changed = false;
    const next = all.map((n) => {
      const kind = String(n?.kind || '').toUpperCase();
      const titleLower = String(n?.title || '').trim().toLowerCase();
      const isStatusNotif = kind === 'SUBMISSION_STATUS'
        || kind === 'REVISION'
        || (kind === 'SYSTEM' && (Boolean(n?.meta?.status) || titleLower.startsWith('status pengajuan kpi')));
      if (!isStatusNotif) return n;
      const metaFormId = String(n?.meta?.formId || '');
      if (formId && metaFormId && metaFormId !== String(formId)) return n;
      const metaEmail = String(n?.meta?.email || n?.targetValue || '').trim().toLowerCase();
      if (cleanTarget && metaEmail && !metaEmail.includes(cleanTarget)) return n;
      const targetEmailsToMark = cleanTarget
        ? [cleanTarget]
        : (Array.isArray(n.targetEmails) && n.targetEmails.length > 0
            ? n.targetEmails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
            : (metaEmail ? [metaEmail] : []));
      if (targetEmailsToMark.length === 0) return n;
      const prevReadBy = Array.isArray(n.readBy) ? n.readBy.map((e) => String(e || '').trim().toLowerCase()) : [];
      const mergedReadBy = Array.from(new Set([...prevReadBy, ...targetEmailsToMark]));
      if (mergedReadBy.length !== prevReadBy.length) {
        changed = true;
        return { ...n, readBy: mergedReadBy };
      }
      return n;
    });
    if (changed) {
      writeNotifScopedJson(NOTIF_KEY, next);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('prp-notifications-updated'));
      }
    }
  } catch {
    // Abaikan kegagalan pembersihan notifikasi usang
  }
}

export function resetUnitKpiByAdmin(formId, targetEmail, actor = null) {
  reviewer(actor);
  const state = readKpiWorkflow();
  const normalizedEmail = String(targetEmail || '').trim().toLowerCase();
  const key = submissionKey(formId, normalizedEmail);
  const resetTimestamp = nowIso();

  const targetForm = state.forms.find((f) => f.id === formId) || null;
  const nextForms = (state.forms || []).map((f) => (
    f.id === formId
      ? { ...f, resetAt: resetTimestamp, renbangValidatedFinal: false }
      : f
  ));

  const nextDrafts = { ...(state.drafts || {}) };
  const nextSubmissions = { ...(state.submissions || {}) };
  const nextEvidence = { ...(state.evidence || {}) };
  delete nextDrafts[key];
  delete nextSubmissions[key];
  delete nextEvidence[key];

  const nextRevisions = { ...(state.revisions || {}) };
  const nextOverrides = { ...(state.adminOverrides || {}) };
  if (targetForm) {
    const targetUnit = (targetForm.units || []).find((u) => u.email?.toLowerCase() === normalizedEmail)
      || getKpiUnits().find((u) => u.email?.toLowerCase() === normalizedEmail)
      || { email: normalizedEmail, name: normalizedEmail, picCodes: [] };
    const unitProxy = {
      role: normalizedEmail === 'spi@itpln.ac.id' ? 'spi' : 'kpi_only',
      status: 'Aktif',
      email: normalizedEmail,
      unit: targetUnit.name,
      picCodes: targetUnit.picCodes || [],
    };
    const unitItemIds = new Set(getEditableItemsForUser(targetForm, unitProxy).map(({ item }) => item.id));
    const unitSubKeys = new Set();
    getEditableItemsForUser(targetForm, unitProxy).forEach(({ item }) => {
      (item.subrows || []).forEach((sub) => unitSubKeys.add(sub.key));
    });

    if (nextRevisions[formId]) {
      const cleanedItems = Object.fromEntries(
        Object.entries(nextRevisions[formId].items || {}).filter(([itemId, rev]) => {
          if (rev?.targetEmail && rev.targetEmail.toLowerCase() === normalizedEmail) return false;
          if (!rev?.targetEmail && unitItemIds.has(itemId)) return false;
          return true;
        }),
      );
      const cleanedSections = Object.fromEntries(
        Object.entries(nextRevisions[formId].sections || {}).filter(([, rev]) => (
          !(rev?.targetEmail && rev.targetEmail.toLowerCase() === normalizedEmail)
        )),
      );
      nextRevisions[formId] = { items: cleanedItems, sections: cleanedSections };
    }

    if (nextOverrides[formId]) {
      const cleanedVals = { ...(nextOverrides[formId].values || {}) };
      const cleanedNotes = { ...(nextOverrides[formId].notes || {}) };
      unitSubKeys.forEach((k) => { delete cleanedVals[k]; });
      unitItemIds.forEach((id) => { delete cleanedNotes[id]; });
      nextOverrides[formId] = {
        ...nextOverrides[formId],
        values: cleanedVals,
        notes: cleanedNotes,
      };
    }
  }

  clearLocalEntryCacheForForm(formId, normalizedEmail);
  markObsoleteUnitStatusNotifsRead(formId, normalizedEmail);

  write(
    {
      ...state,
      forms: nextForms,
      drafts: nextDrafts,
      submissions: nextSubmissions,
      evidence: nextEvidence,
      revisions: nextRevisions,
      adminOverrides: nextOverrides,
      _deletedUnitKeys: [...new Set([...(state._deletedUnitKeys || []), key])],
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Data KPI unit ${normalizedEmail} direset oleh Admin`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
}

export function resetAllFormKpiData(formId, actor = null) {
  reviewer(actor);
  const state = readKpiWorkflow();
  const targetId = formId || state.forms[state.forms.length - 1]?.id;
  if (!targetId) return;
  const resetTimestamp = nowIso();
  const prefix = `${targetId}:`;
  const nextForms = (state.forms || []).map((f) => {
    if (f.id !== targetId) return f;
    const cleaned = {
      ...f,
      resetAt: resetTimestamp,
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
  const nextDrafts = Object.fromEntries(Object.entries(state.drafts || {}).filter(([k]) => !k.startsWith(prefix)));
  const nextSubmissions = Object.fromEntries(Object.entries(state.submissions || {}).filter(([k]) => !k.startsWith(prefix)));
  const nextEvidence = Object.fromEntries(Object.entries(state.evidence || {}).filter(([k]) => !k.startsWith(prefix)));
  const nextOverrides = { ...(state.adminOverrides || {}) };
  delete nextOverrides[targetId];
  const nextRevisions = { ...(state.revisions || {}) };
  delete nextRevisions[targetId];

  clearLocalEntryCacheForForm(targetId, null);
  markObsoleteUnitStatusNotifsRead(targetId, null);

  // Bersihkan pula cache lokal catatan/status pemeriksaan SPI periode yang direset
  try {
    const spiStore = readSpiAuditStore();
    if (spiStore?.records && Object.prototype.hasOwnProperty.call(spiStore.records, targetId)) {
      const nextRecords = { ...spiStore.records };
      delete nextRecords[targetId];
      writeScopedStore(
        SPI_AUDIT_KEY,
        JSON.stringify({ records: nextRecords, byForm: nextRecords, updatedAt: resetTimestamp }),
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(SPI_AUDIT_EVENT));
      }
    }
  } catch {
    // Abaikan batas kuota storage lokal
  }

  write(
    {
      ...state,
      forms: nextForms,
      drafts: nextDrafts,
      submissions: nextSubmissions,
      evidence: nextEvidence,
      adminOverrides: nextOverrides,
      revisions: nextRevisions,
      _fullFormResetIds: [...new Set([...(state._fullFormResetIds || []), targetId])],
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `Seluruh data KPI formulir ${targetId} direset oleh Admin`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );
}

export function saveUnitKpiDraft(formId, user, { values = {}, notes = {} } = {}) {
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId);
  owner(form, user);
  const key = submissionKey(formId, user.email);
  const previous = state.submissions[key];
  if (isSubmissionLockedForActor(previous, user)) {
    throw new Error('Submission sudah terkunci.');
  }

  const allSubKeyOwners = new Map();
  const editableSubKeys = new Set();
  const editableItemIds = new Set();
  form.sections.forEach((section) => {
    (section.items || []).forEach((item) => {
      (item.subrows || []).forEach((sub) => allSubKeyOwners.set(sub.key, item));
      if (canUserEditKpiItem(item, user)) {
        editableItemIds.add(item.id);
        (item.subrows || []).forEach((sub) => editableSubKeys.add(sub.key));
      }
    });
  });

  if (user.role === 'spi') {
    Object.entries(values || {}).forEach(([subKey, val]) => {
      if (String(val ?? '').trim() !== '' && allSubKeyOwners.has(subKey) && !editableSubKeys.has(subKey)) {
        throw new Error('Akses ditolak (Read-Only): Akun SPI hanya dapat mengisi indikator milik unit SPI sendiri.');
      }
    });
  }

  const filteredValues = {};
  Object.entries(values || {}).forEach(([subKey, val]) => {
    if (editableSubKeys.has(subKey)) {
      filteredValues[subKey] = val;
    }
  });

  const filteredNotes = {};
  const isRevisionResubmit = Boolean(previous && ['NEEDS_REVISION', 'REJECTED'].includes(previous.status));
  if (isRevisionResubmit) {
    // Pastikan setiap indikator editable menyimpan string kosong eksplisit bila catatan dikosongkan agar tidak bangkit dari submission lama
    editableItemIds.forEach((itemId) => {
      filteredNotes[itemId] = String(notes?.[itemId] ?? '');
    });
  } else {
    Object.entries(notes || {}).forEach(([itemId, text]) => {
      if (editableItemIds.has(itemId)) {
        filteredNotes[itemId] = String(text ?? '');
      }
    });
  }

  const existingDraft = state.drafts?.[key];
  if (
    existingDraft
    && JSON.stringify(existingDraft.values || {}) === JSON.stringify(filteredValues)
    && JSON.stringify(existingDraft.notes || {}) === JSON.stringify(filteredNotes)
  ) {
    return existingDraft;
  }

  const draft = {
    formId,
    email: user.email.toLowerCase(),
    unit: user.unit || user.name || user.email,
    picCodes: getUserPicCodes(user),
    values: filteredValues,
    notes: filteredNotes,
    updatedAt: new Date().toISOString(),
  };

  const nextClearedTs = { ...(state._clearedDraftTimestamps || {}) };
  delete nextClearedTs[key];

  write(
    {
      ...state,
      drafts: {
        ...(state.drafts || {}),
        [key]: draft,
      },
      _clearedDraftKeys: (state._clearedDraftKeys || []).filter((k) => k !== key),
      _clearedDraftTimestamps: nextClearedTs,
    },
    { skipAudit: true, skipAdminEvent: true },
  );

  return draft;
}

const STATUS_PRIORITY = {
  LOCKED: 5,
  APPROVED: 4,
  SUBMITTED: 3,
  NEEDS_REVISION: 2,
  DRAFT: 1,
  REJECTED: 0,
};

export function readIntegratedKpiBoard(formId, state = readKpiWorkflow(), { confirmedOnly = false } = {}) {
  const form = state.forms.find((entry) => entry.id === formId)
    || getFormForPeriod(formId, state, { fallbackToLatest: true })
    || null;
  if (!form) {
    return {
      form: null,
      values: {},
      notes: {},
      evidenceByItem: {},
      contributorsByItem: {},
      sectionScores: [],
      totalScore: 0,
      maxPositiveScore: 100,
      filledIndicatorCount: 0,
      totalIndicatorCount: 0,
      unitStatuses: [],
      revisions: { items: {}, sections: {} },
    };
  }

  const adminOverride = state.adminOverrides?.[form.id] || { values: {}, notes: {} };
  const formRevisions = state.revisions?.[form.id] || { items: {}, sections: {} };

  const candidates = [];
  const rawStoredUsers = read('prp_users', []);
  const activeCatalogEmails = Array.isArray(rawStoredUsers) && rawStoredUsers.length > 0
    ? new Set(rawStoredUsers.filter((u) => u && u.email && !u._deleted && !u.deleted).map((u) => String(u.email).trim().toLowerCase()))
    : null;
  const isEmailEligibleForUnitList = (email, key) => {
    const cleanEm = String(email || '').trim().toLowerCase();
    if (!cleanEm) return false;
    if (!activeCatalogEmails || activeCatalogEmails.has(cleanEm)) return true;
    const subRec = state.submissions?.[key];
    return Boolean(subRec && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(subRec.status));
  };
  const boardUnits = (form.units || []).filter(
    (u) => u?.role !== 'pimpinan' && u?.role !== 'superadmin_prp' && isEmailEligibleForUnitList(u?.email, submissionKey(form.id, u?.email)),
  );
  const boardUnitEmails = new Set(boardUnits.map((u) => String(u.email || '').toLowerCase()).filter(Boolean));
  const formPrefix = `${form.id}:`;
  const appendMissingUnitFromMap = (mapObj, { requireOfficialSub = false } = {}) => {
    for (const [entryKey, entryVal] of Object.entries(mapObj || {})) {
      if (!entryKey.startsWith(formPrefix)) continue;
      const email = entryKey.slice(formPrefix.length).trim().toLowerCase();
      if (!email || boardUnitEmails.has(email)) continue;
      if (!isEmailEligibleForUnitList(email, entryKey)) continue;
      if (requireOfficialSub && !state.submissions?.[entryKey]) continue;
      boardUnitEmails.add(email);
      const isSpiEmail = email === 'spi@itpln.ac.id';
      const fallbackPic = Array.isArray(entryVal?.picCodes) && entryVal.picCodes.length > 0
        ? entryVal.picCodes
        : (isSpiEmail ? ['SPI'] : []);
      boardUnits.push({
        email,
        name: entryVal?.unit || (isSpiEmail ? 'Satuan Pengawasan Internal (SPI)' : email),
        picCodes: fallbackPic,
      });
    }
  };
  appendMissingUnitFromMap(state.submissions);
  appendMissingUnitFromMap(state.drafts);
  appendMissingUnitFromMap(state.evidence);
  boardUnits.forEach((unit) => {
    const key = submissionKey(form.id, unit.email);
    const sub = state.submissions?.[key];
    const draft = state.drafts?.[key];
    const ev = state.evidence?.[key] || [];
    if (confirmedOnly) {
      if (form.renbangExplicitlyLocked) {
        return;
      }
      if (sub && (sub.status === 'APPROVED' || sub.status === 'LOCKED')) {
        candidates.push({
          email: unit.email,
          unit: sub.unit || unit.name,
          picCodes: sub.picCodes || unit.picCodes || [],
          status: sub.status,
          priority: STATUS_PRIORITY[sub.status] ?? 0,
          timestamp: sub.reviewedAt || sub.submittedAt || '',
          values: sub.values || {},
          notes: sub.notes || {},
          evidence: ev,
        });
      }
      return;
    }
    if (sub) {
      const canOverlayDraft = draft && ['NEEDS_REVISION', 'REJECTED'].includes(sub.status);
      const isClearedRevisionDraft = Boolean(canOverlayDraft && draft?.clearedExplicitly);
      candidates.push({
        email: unit.email,
        unit: sub.unit || unit.name,
        picCodes: (Array.isArray(sub.picCodes) && sub.picCodes.length > 0) ? sub.picCodes : (unit.picCodes || []),
        status: sub.status,
        priority: STATUS_PRIORITY[sub.status] ?? 0,
        timestamp: (canOverlayDraft && draft.updatedAt) || sub.reviewedAt || sub.submittedAt || '',
        values: isClearedRevisionDraft
          ? (draft.values || {})
          : (canOverlayDraft ? { ...(sub.values || {}), ...(draft.values || {}) } : (sub.values || {})),
        notes: isClearedRevisionDraft
          ? (draft.notes || {})
          : (canOverlayDraft ? { ...(sub.notes || {}), ...(draft.notes || {}) } : (sub.notes || {})),
        evidence: ev,
      });
    } else if (draft || ev.length > 0) {
      candidates.push({
        email: unit.email,
        unit: draft?.unit || unit.name,
        picCodes: draft?.picCodes || unit.picCodes || [],
        status: 'DRAFT',
        priority: STATUS_PRIORITY.DRAFT,
        timestamp: draft?.updatedAt || '',
        values: draft?.values || {},
        notes: draft?.notes || {},
        evidence: ev,
      });
    }
  });

  candidates.sort((a, b) => (b.priority - a.priority) || String(b.timestamp).localeCompare(String(a.timestamp)));

  const mergedValues = confirmedOnly ? {} : { ...(form.sharedValues || {}) };
  const mergedNotes = confirmedOnly ? {} : { ...(form.sharedNotes || {}) };
  const evidenceByItem = {};
  const contributorsByItem = confirmedOnly ? {} : { ...(form.sharedContributorsByItem || {}) };

  form.sections.forEach((section) => {
    (section.items || []).forEach((item) => {
      const fakeUserForMatch = (cand) => ({
        role: cand.email?.toLowerCase() === 'spi@itpln.ac.id' ? 'spi' : 'kpi_only',
        status: 'Aktif',
        email: cand.email,
        picCodes: cand.picCodes,
        unit: cand.unit,
      });
      const permittedCandidates = candidates.filter((cand) => canUserEditKpiItem(item, fakeUserForMatch(cand)));

      const allItemEvidence = [];
      const seenEvIds = new Set();
      permittedCandidates.forEach((cand) => {
        (cand.evidence || [])
          .filter((ev) => String(ev.indicatorId || ev.itemId || '') === item.id)
          .forEach((ev) => {
            if (ev?.id && seenEvIds.has(ev.id)) return;
            if (ev?.id) seenEvIds.add(ev.id);
            allItemEvidence.push({
              ...ev,
              indicatorId: ev.indicatorId || ev.itemId || item.id,
              submissionStatus: cand.status,
              unitName: cand.unit,
              unitEmail: cand.email,
            });
          });
      });
      if (!confirmedOnly && Array.isArray(form.sharedEvidenceByItem?.[item.id])) {
        form.sharedEvidenceByItem[item.id].forEach((ev) => {
          if (!ev || (ev.id && seenEvIds.has(ev.id))) return;
          if (ev.id) seenEvIds.add(ev.id);
          allItemEvidence.push({
            ...ev,
            indicatorId: ev.indicatorId || ev.itemId || item.id,
          });
        });
      }
      evidenceByItem[item.id] = allItemEvidence;

      const winner = permittedCandidates.find((cand) => (item.subrows || []).some((sub) => String(cand.values?.[sub.key] ?? '').trim() !== ''));
      if (winner) {
        (item.subrows || []).forEach((sub) => {
          mergedValues[sub.key] = winner.values?.[sub.key] ?? '';
        });
        contributorsByItem[item.id] = {
          email: winner.email,
          unit: winner.unit,
          status: winner.status,
          timestamp: winner.timestamp,
          picCodes: winner.picCodes,
        };
      }

      let overriddenAnySub = false;
      (item.subrows || []).forEach((sub) => {
        const overrideVal = adminOverride.values?.[sub.key];
        if (overrideVal !== undefined && String(overrideVal).trim() !== '') {
          mergedValues[sub.key] = overrideVal;
          overriddenAnySub = true;
        }
      });
      if (overriddenAnySub) {
        contributorsByItem[item.id] = {
          email: adminOverride.updatedByEmail || 'prp@itpln.ac.id',
          unit: contributorsByItem[item.id]?.unit ? `${contributorsByItem[item.id].unit} (Override PRP)` : 'Override Admin PRP',
          status: contributorsByItem[item.id]?.status || 'APPROVED',
          timestamp: adminOverride.updatedAt || new Date().toISOString(),
          picCodes: contributorsByItem[item.id]?.picCodes || item.pics || ['PRP'],
          isAdminOverride: true,
        };
      }

      const noteWinner = permittedCandidates.find((cand) => String(cand.notes?.[item.id] ?? '').trim() !== '');
      if (noteWinner) {
        mergedNotes[item.id] = String(noteWinner.notes[item.id]).trim();
      }
      if (adminOverride.notes?.[item.id] && String(adminOverride.notes[item.id]).trim() !== '') {
        mergedNotes[item.id] = String(adminOverride.notes[item.id]).trim();
      }
    });
  });

  let filledIndicatorCount = 0;
  let totalIndicatorCount = 0;
  const sectionScores = form.sections.map((section) => {
    let sectionScore = 0;
    (section.items || []).forEach((item) => {
      totalIndicatorCount += 1;
      const computed = computeKpiItem(item, mergedValues, section.isPenaltySection, form.sections);
      if (computed.ratioPercent !== null) {
        filledIndicatorCount += 1;
        sectionScore += computed.weightedScore || 0;
      }
    });
    return { code: section.code, title: section.title, score: sectionScore, isPenaltySection: Boolean(section.isPenaltySection) };
  });

  const maxPositiveScore = computeKpiMaxPositiveScore(form.sections);
  const totalScore = Number(
    clampInstitutionTotalScore(
      sectionScores.reduce((sum, s) => sum + s.score, 0),
      maxPositiveScore,
    ).toFixed(2),
  );

  const unitStatuses = boardUnits.map((unit) => {
    const key = submissionKey(form.id, unit.email);
    const sub = state.submissions?.[key] || null;
    const draft = state.drafts?.[key] || null;
    const ev = state.evidence?.[key] || [];
    const isSpiUnit = unit.email?.toLowerCase() === 'spi@itpln.ac.id';
    const unitProxy = { role: isSpiUnit ? 'spi' : 'kpi_only', status: 'Aktif', email: unit.email, picCodes: unit.picCodes, unit: unit.name };
    const assignedCount = getEditableItemsForUser(form, unitProxy).length;
    const coPicCount = (form.sections || []).reduce((acc, sec) => (
      acc + (sec.items || []).filter((item) => !canUserEditKpiItem(item, unitProxy) && isUserCoPicOnKpiItem(item, unitProxy)).length
    ), 0);
    const isCoPicOnly = assignedCount === 0 && coPicCount > 0;
    const hasDraftValues = Boolean(
      draft
      && (
        Object.values(draft.values || {}).some((v) => String(v ?? '').trim() !== '')
        || Object.values(draft.notes || {}).some((v) => String(v ?? '').trim() !== '')
      ),
    );
    return {
      email: unit.email,
      name: unit.name,
      picCodes: unit.picCodes || [],
      assignedCount,
      coPicCount,
      status: sub?.status || (hasDraftValues ? 'DRAFT' : (isCoPicOnly ? 'COPIC_ONLY' : 'BELUM_MENGISI')),
      submittedAt: sub?.submittedAt || draft?.updatedAt || null,
      evidenceCount: ev.length,
      verifiedEvidenceCount: ev.filter((e) => e.status === 'VERIFIED').length,
      totalScore: sub?.totalScore ?? null,
    };
  });

  const renbangValidation = evaluateRenbangValidationStatus(form.id, state);
  const spiAudit = readSpiAuditForForm(form.id, state);

  return {
    form,
    values: mergedValues,
    notes: mergedNotes,
    evidenceByItem,
    contributorsByItem,
    sectionScores,
    totalScore,
    maxPositiveScore,
    filledIndicatorCount,
    totalIndicatorCount,
    unitStatuses,
    renbangValidation,
    spiAudit,
    revisions: {
      items: formRevisions.items || {},
      sections: formRevisions.sections || {},
    },
  };
}

export function submitUnitKpi(formId, user, values, options = {}) {
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId);
  owner(form, user);
  const key = submissionKey(formId, user.email);
  const previous = state.submissions[key];
  if (isSubmissionLockedForActor(previous, user)) {
    throw new Error('Submission sudah terkunci.');
  }

  const allItemsBySubKey = new Map();
  const allItemsById = new Map();
  form.sections.forEach((section) => {
    (section.items || []).forEach((item) => {
      allItemsById.set(item.id, { section, item });
      (item.subrows || []).forEach((sub) => {
        allItemsBySubKey.set(sub.key, { section, item, sub });
      });
    });
  });

  const sanitizedValues = {};
  Object.entries(values || {}).forEach(([subKey, rawVal]) => {
    const ref = allItemsBySubKey.get(subKey);
    if (!ref) return;
    if (!canUserEditKpiItem(ref.item, user)) {
      if (String(rawVal ?? '').trim() !== '') {
        if (user.role === 'spi') {
          throw new Error(`Akses ditolak (Read-Only): Akun SPI tidak memiliki hak input pada indikator ${ref.section.code}.${ref.item.no}.`);
        }
        throw new Error(`Akun ini tidak memiliki hak input pada indikator ${ref.section.code}.${ref.item.no} (PIC: ${ref.item.picDisplay || ref.item.pics?.join(', ') || '-'}).`);
      }
      return;
    }
    sanitizedValues[subKey] = rawVal;
  });

  const rawNotes = options?.notes || state.drafts?.[key]?.notes || previous?.notes || {};
  const sanitizedNotes = {};
  Object.entries(rawNotes || {}).forEach(([itemId, rawNote]) => {
    const ref = allItemsById.get(itemId);
    if (!ref) return;
    if (!canUserEditKpiItem(ref.item, user)) {
      if (String(rawNote ?? '').trim() !== '') {
        throw new Error(`Akun ini tidak memiliki hak input keterangan pada indikator ${ref.section.code}.${ref.item.no}.`);
      }
      return;
    }
    if (String(rawNote ?? '').trim() !== '') {
      sanitizedNotes[itemId] = String(rawNote).trim();
    }
  });

  const editableEntries = getEditableItemsForUser(form, user);
  if (editableEntries.length === 0) {
    throw new Error('Tidak ada baris indikator KPI yang ditugaskan ke PIC akun ini.');
  }

  const integrated = readIntegratedKpiBoard(formId, state);
  const evalValues = { ...(form.sharedValues || {}), ...integrated.values, ...sanitizedValues };

  const sectionScores = form.sections.map((section) => {
    const sectionItems = (section.items || []).filter((item) => canUserEditKpiItem(item, user));
    const results = sectionItems.map((item) => computeKpiItem(item, evalValues, section.isPenaltySection, form.sections));
    if (results.some((result) => result.ratioPercent === null || result.parsedSubs.some((sub) => !sub.isFilled || sub.isInvalid))) {
      throw new Error('Lengkapi semua isian pada indikator PIC Anda dan pastikan rumus dapat dihitung (pembagi tidak nol).');
    }
    return {
      code: section.code,
      title: section.title,
      score: results.reduce((sum, result) => sum + (result.weightedScore || 0), 0),
    };
  });

  const unitEvidence = readUnitEvidence(formId, user.email, state);
  const sysConfig = read('prp_system_config', null);
  const valRules = readKpiValidationRules();
  const hasExplicitPics = editableEntries.some(({ item }) => normalizePicCodes(item.pics).length > 0);
  const mustHaveRowEvidence = valRules.requireEvidenceOnSubmit !== false
    && sysConfig?.evidenceRequired !== false
    && (hasExplicitPics || sysConfig?.evidenceRequired === true);

  if (mustHaveRowEvidence) {
    const missing = editableEntries
      .filter(({ item }) => !unitEvidence.some((ev) => ev.indicatorId === item.id))
      .map(({ section, item }) => `${section.code}.${item.no}`);
    if (missing.length > 0) {
      throw new Error(`Bukti capaian (evidence) wajib dilampirkan pada setiap indikator PIC Anda (belum lengkap pada: ${missing.join(', ')}).`);
    }
  }

  const evidence = unitEvidence.map((e) => (
    e.status === 'VERIFIED'
      ? { ...e }
      : {
          ...e,
          status: 'PENDING',
          note: '',
          reviewedAt: null,
          reviewedBy: null,
        }
  ));

  const rawTotalScore = sectionScores.reduce((sum, section) => sum + section.score, 0);
  const record = {
    formId,
    email: user.email.toLowerCase(),
    unit: user.unit || user.name,
    picCodes: getUserPicCodes(user),
    assignedIndicatorIds: editableEntries.map(({ item }) => item.id),
    values: sanitizedValues,
    notes: sanitizedNotes,
    status: 'SUBMITTED',
    submittedAt: new Date().toISOString(),
    revisionNote: '',
    sectionScores,
    totalScore: Math.min(100, Math.max(-25, rawTotalScore)),
  };
  record.history = history(previous, 'SUBMITTED', 'Dikirim unit ke sistem pusat Admin', user, evidence);
  record.history[record.history.length - 1].snapshot = clone({
    values: sanitizedValues,
    notes: sanitizedNotes,
    sectionScores,
    totalScore: record.totalScore,
    evidence: stripEvidenceDataUrl(evidence),
  });

  const nextDrafts = { ...(state.drafts || {}) };
  delete nextDrafts[key];

  write(
    {
      ...state,
      drafts: nextDrafts,
      evidence: { ...state.evidence, [key]: evidence },
      submissions: { ...state.submissions, [key]: record },
      _clearedDraftKeys: (state._clearedDraftKeys || []).filter((k) => k !== key),
      _clearedEvidenceKeys: (state._clearedEvidenceKeys || []).filter((k) => k !== key),
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `${previous?.status || 'DRAFT'} -> SUBMITTED: Dikirim unit ${record.unit || user.email} ke sistem pusat Admin`,
        actor: user.email,
      },
    },
  );

  const isResubmit = Boolean(previous);
  const submitDedupeKey = `submit:${formId}:${String(record.email || '').toLowerCase()}:${record.submittedAt}`;
  dispatchWorkflowNotification({
    kind: 'SUBMISSION_STATUS',
    priority: 'HIGH',
    title: isResubmit
      ? `Pengajuan KPI Ulang: ${record.unit || user.email}`
      : `Pengajuan KPI Masuk: ${record.unit || user.email}`,
    message: isResubmit
      ? `Unit ${record.unit || user.email} (PIC: ${(record.picCodes || []).join(', ') || '-'}) telah mengirim ulang perbaikan capaian KPI Periode ${form.periodLabel || form.period || '2026'} beserta ${evidence.length} dokumen bukti.`
      : `Unit ${record.unit || user.email} (PIC: ${(record.picCodes || []).join(', ') || '-'}) telah mengirimkan data capaian KPI Periode ${form.periodLabel || form.period || '2026'} beserta ${evidence.length} dokumen bukti.`,
    targetType: 'ROLE',
    targetRoles: ['superadmin_prp'],
    includeSuperadmin: true,
    actionUrl: '/internal/admin/governance?tab=submissions',
    actionLabel: 'Tinjau Pengajuan Unit',
    meta: {
      dedupeKey: submitDedupeKey,
      submittedAt: record.submittedAt,
      submissionCycle: Array.isArray(record.history) ? record.history.length : 1,
      isResubmit,
      formId,
      period: form.periodLabel || form.period || '2026',
      email: record.email,
      unit: record.unit,
      picCodes: record.picCodes,
      status: 'SUBMITTED',
      totalScore: record.totalScore,
      evidenceCount: evidence.length,
    },
    actor: user,
    sendEmail: false,
  });

  return record;
}

export function reviewUnitKpi(formId, email, status, note = '', actor, { deferEmailDispatch = false } = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const key = submissionKey(formId, email);
  const record = state.submissions[key];
  if (!record || status === 'SUBMITTED' || !KPI_TRANSITIONS[record.status]?.includes(status)) {
    throw new Error('Transisi status tidak valid.');
  }
  if (['NEEDS_REVISION', 'REJECTED'].includes(status) && !note.trim()) {
    throw new Error('Alasan wajib diisi.');
  }
  const evidence = readUnitEvidence(formId, email, state);
  const form = state.forms.find((f) => f.id === formId);
  const assignedItems = form
    ? form.sections.flatMap((s) => s.items || []).filter((i) => (record.assignedIndicatorIds || []).includes(i.id))
    : [];
  const hasExplicitPics = assignedItems.some((item) => normalizePicCodes(item.pics).length > 0);
  const sysConfig = read('prp_system_config', null);
  const valRules = readKpiValidationRules();
  const requireEvidence = (config().evidenceRequired === true)
    || (hasExplicitPics && valRules.requireEvidenceOnSubmit !== false && sysConfig?.evidenceRequired !== false);

  if (status === 'APPROVED') {
    if ((requireEvidence && !evidence.length) || evidence.some((e) => e.status !== 'VERIFIED')) {
      throw new Error('Persetujuan memerlukan seluruh bukti terverifikasi dan minimal satu bukti bila diwajibkan.');
    }
    if (requireEvidence && assignedItems.length > 0) {
      const unverifiedRows = assignedItems.filter((item) => !evidence.some((e) => e.indicatorId === item.id && e.status === 'VERIFIED'));
      if (unverifiedRows.length > 0) {
        throw new Error('Seluruh baris indikator PIC pada pengajuan ini wajib memiliki bukti berstatus Terverifikasi sebelum disetujui.');
      }
    }
  }

  const reviewedAt = new Date().toISOString();
  const rawTrimmedNote = String(note || '').trim();
  const lastRevisionHistoryNote = [...(Array.isArray(record.history) ? record.history : [])]
    .reverse()
    .find((h) => ['NEEDS_REVISION', 'REJECTED'].includes(h?.status) && String(h?.note || '').trim())
    ?.note || '';
  const staleRevisionNotes = new Set(
    [record.revisionNote, lastRevisionHistoryNote]
      .map((t) => String(t || '').trim())
      .filter(Boolean),
  );
  const isApprovalOrLock = status === 'APPROVED' || status === 'LOCKED';
  const effectiveActionNote = isApprovalOrLock
    ? (
        rawTrimmedNote && !staleRevisionNotes.has(rawTrimmedNote)
          ? rawTrimmedNote
          : (status === 'LOCKED' ? 'Disahkan dan dikunci final oleh Admin' : 'Disahkan dan terverifikasi oleh Admin')
      )
    : rawTrimmedNote;
  const next = {
    ...record,
    status,
    revisionNote: ['NEEDS_REVISION', 'REJECTED'].includes(status) ? effectiveActionNote : '',
    approvalNote: isApprovalOrLock ? effectiveActionNote : (record.approvalNote || ''),
    reviewedAt,
    lockedAt: status === 'LOCKED' ? reviewedAt : (status === 'APPROVED' ? (record.lockedAt || null) : null),
    history: history(record, status, effectiveActionNote, actor, evidence),
  };
  const nextDrafts = { ...(state.drafts || {}) };
  if (['NEEDS_REVISION', 'REJECTED'].includes(status)) {
    nextDrafts[key] = {
      formId,
      email: email.toLowerCase(),
      unit: record.unit,
      picCodes: record.picCodes || [],
      values: { ...(record.values || {}) },
      notes: { ...(record.notes || {}) },
      updatedAt: reviewedAt,
    };
  }
  const nextForms = (state.forms || []).map((f) => {
    if (f.id !== formId) return f;
    if (['NEEDS_REVISION', 'REJECTED'].includes(status)) {
      return { ...f, renbangValidatedFinal: false };
    }
    if (['APPROVED', 'LOCKED'].includes(status)) {
      return { ...f, renbangExplicitlyLocked: false };
    }
    return f;
  });
  write(
    { ...state, drafts: nextDrafts, forms: nextForms, submissions: { ...state.submissions, [key]: next } },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `${record.status} -> ${status}: ${effectiveActionNote || `Status unit ${record.unit || email} diperbarui`}`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  if (email) {
    const isRev = ['NEEDS_REVISION', 'REJECTED'].includes(status);
    const targetEmailLower = String(email || '').trim().toLowerCase();
    const statusLabelMap = {
      APPROVED: 'Disahkan Admin (Approved)',
      NEEDS_REVISION: 'Perlu Revisi (Needs Revision)',
      REJECTED: 'Ditolak (Rejected)',
      LOCKED: 'Dikunci Permanen (Locked)',
    };
    const statusLabel = statusLabelMap[status] || status;
    // Saat pengajuan disahkan (APPROVED), gabungkan notifikasi "Bukti Capaian Terverifikasi" yang masih belum dibaca
    // pada formulir & unit yang sama agar lonceng PIC naik 1 (bukan dobel: verifikasi + persetujuan).
    const supersedeUnreadVerify = status === 'APPROVED'
      ? (existingNotif) => {
          if (!existingNotif || typeof existingNotif !== 'object') return false;
          const nFormId = String(existingNotif.meta?.formId || '');
          const nEmail = String(existingNotif.meta?.email || '').trim().toLowerCase();
          const nTitle = String(existingNotif.title || '');
          if (nFormId !== String(formId) || nEmail !== targetEmailLower) return false;
          if (!/^Bukti Capaian Terverifikasi/i.test(nTitle)) return false;
          const alreadyRead = Array.isArray(existingNotif.readBy)
            && existingNotif.readBy.some((r) => String(r || '').trim().toLowerCase() === targetEmailLower);
          return !alreadyRead;
        }
      : null;
    dispatchWorkflowNotification({
      kind: isRev ? 'REVISION' : 'SYSTEM',
      priority: isRev ? 'URGENT' : 'NORMAL',
      title: `Status Pengajuan KPI: ${statusLabel}`,
      message: isRev
        ? `Admin meminta revisi pada pengajuan KPI unit ${record.unit || email}: "${effectiveActionNote}"`
        : status === 'APPROVED'
          ? `Bukti dukung terverifikasi dan pengajuan evaluasi KPI unit ${record.unit || email} telah diperbarui menjadi ${statusLabel}.${effectiveActionNote ? ` Catatan: ${effectiveActionNote}` : ''}`
          : `Pengajuan evaluasi KPI unit ${record.unit || email} telah diperbarui menjadi ${statusLabel}.${effectiveActionNote ? ` Catatan: ${effectiveActionNote}` : ''}`,
      targetType: 'USER',
      targetEmails: [email],
      includeSuperadmin: true,
      actionUrl: resolveUnitKpiEntryPath(email, form?.period || '2026'),
      actionLabel: isRev ? 'Buka & Perbaiki Isian KPI' : 'Lihat Hasil Evaluasi KPI',
      meta: { formId, period: form?.period || '2026', email, unit: record.unit, status, note: effectiveActionNote },
      actor,
      supersedePredicate: supersedeUnreadVerify,
      sendEmail: true,
      deferEmailDispatch,
      emailRecipients: [email],
      emailSubject: `[PORTAL KPI ITPLN] Status Evaluasi KPI Unit ${record.unit || email}: ${statusLabel}`,
      emailBody: `Yth. Bapak/Ibu PIC ${record.unit || email},\n\nStatus pengajuan evaluasi KPI Anda pada Periode ${form?.period || '2026'} telah diperbarui oleh Admin menjadi: ${statusLabel}.\n${note.trim() ? `Catatan Admin: "${note.trim()}"\n` : ''}\nSilakan masuk ke Portal KPI ITPLN untuk melihat rinciannya.`,
    });
  }

  return next;
}

/**
 * Membatalkan status pengesahan (Batal Sahkan) pada pengajuan KPI unit yang berstatus APPROVED atau LOCKED,
 * mengembalikannya ke NEEDS_REVISION, memulihkan draf agar unit dapat mengunggah perbaikan,
 * serta langsung menyembunyikan kembali data unit tersebut dari akun SPI.
 */
export function unapproveUnitKpi(formId, email, note = '', actor, { deferEmailDispatch = false } = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const key = submissionKey(formId, normalizedEmail);
  const record = state.submissions?.[key];
  if (!record || !['APPROVED', 'LOCKED'].includes(record.status)) {
    throw new Error('Hanya pengajuan berstatus Disahkan atau Dikunci yang dapat dibatalkan pengesahannya.');
  }
  const form = state.forms.find((f) => f.id === formId);
  const evidence = readUnitEvidence(formId, normalizedEmail, state);
  const effectiveNote = String(note || '').trim()
    || 'Pengesahan dibatalkan oleh Admin untuk perbaikan berkas bukti dukung atau isian capaian.';
  const reviewedAt = new Date().toISOString();

  const next = {
    ...record,
    status: 'NEEDS_REVISION',
    revisionNote: `[Batal Sahkan] ${effectiveNote}`,
    reviewedAt,
    reviewedBy: actor?.email || 'admin@itpln.ac.id',
    lockedAt: null,
    history: history(record, 'NEEDS_REVISION', `Batal Sahkan oleh Admin: ${effectiveNote}`, actor, evidence),
  };

  const nextDrafts = {
    ...(state.drafts || {}),
    [key]: {
      formId,
      email: normalizedEmail,
      unit: record.unit || normalizedEmail,
      picCodes: record.picCodes || [],
      values: { ...(record.values || {}) },
      notes: { ...(record.notes || {}) },
      updatedAt: reviewedAt,
    },
  };

  const nextForms = (state.forms || []).map((f) => (
    f.id === formId
      ? { ...f, renbangValidatedFinal: false }
      : f
  ));

  write(
    {
      ...state,
      forms: nextForms,
      drafts: nextDrafts,
      submissions: {
        ...(state.submissions || {}),
        [key]: next,
      },
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: `${record.status} -> NEEDS_REVISION: Batal Sahkan oleh Admin (${record.unit || normalizedEmail})`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  if (normalizedEmail) {
    dispatchWorkflowNotification({
      kind: 'REVISION',
      priority: 'URGENT',
      title: `Pengesahan KPI Dibatalkan Admin (${record.unit || normalizedEmail})`,
      message: `Admin membatalkan status sah pada pengajuan KPI unit ${record.unit || normalizedEmail}: "${effectiveNote}". Silakan perbaiki berkas bukti atau isian Anda lalu kirim kembali.`,
      targetType: 'USER',
      targetEmails: [normalizedEmail],
      includeSuperadmin: true,
      actionUrl: resolveUnitKpiEntryPath(normalizedEmail, form?.period || '2026'),
      actionLabel: 'Perbaiki & Unggah Ulang',
      meta: {
        formId,
        period: form?.period || '2026',
        email: normalizedEmail,
        unit: record.unit,
        status: 'NEEDS_REVISION',
        unapproved: true,
        note: effectiveNote,
      },
      actor,
      sendEmail: true,
      deferEmailDispatch,
      emailRecipients: [normalizedEmail],
      emailSubject: `[BATAL SAHKAN KPI ITPLN] Perbaikan Pengajuan Unit ${record.unit || normalizedEmail}`,
      emailBody: `Yth. Bapak/Ibu PIC ${record.unit || normalizedEmail},\n\nAdmin telah membatalkan status sah pada pengajuan KPI Periode ${form?.period || '2026'} untuk perbaikan dokumen:\nCatatan Admin: "${effectiveNote}"\n\nSilakan masuk ke Portal KPI ITPLN untuk mengunggah perbaikan sebelum data diteruskan ke SPI.`,
    });
  }

  return next;
}

/**
 * Mengevaluasi progres validasi akhir dari Renbang (PRP) pada satu formulir periode.
 * Tabel Audit KPI (Read-Only) di akun SPI otomatis terbuka segera setelah validasi Renbang mencapai 100%,
 * dan wajib terkunci ("Akses masih tertutup") selama masih ada unit yang belum tervalidasi final.
 */
export function evaluateRenbangValidationStatus(formId, state = readKpiWorkflow()) {
  const form = state?.forms?.find((entry) => entry.id === formId)
    || getFormForPeriod(formId, state, { fallbackToLatest: true })
    || null;

  if (!form) {
    return {
      formId: null,
      period: '2026',
      totalUnits: 0,
      validatedUnits: 0,
      spiValidatedUnits: 0,
      submittedUnits: 0,
      draftUnits: 0,
      revisionUnits: 0,
      pendingUnits: 0,
      progressPercent: 0,
      isValidated100: false,
      renbangValidatedFinal: false,
      renbangExplicitlyLocked: false,
      renbangValidatedAt: null,
      renbangValidatedBy: null,
      renbangValidationNote: '',
      statusLabel: 'Akses masih tertutup',
      unitBreakdown: [],
    };
  }

  const serverSummary = form.renbangValidationSummary || state?.validationByFormId?.[form.id] || null;
  const rawUnits = (Array.isArray(form.units) && form.units.length > 0 ? form.units : getKpiUnits())
    .filter((u) => u && u.status !== 'Nonaktif' && !u._deleted && !u.deleted);
  const allSectionItems = (form.sections || []).flatMap((sec) => sec.items || []);
  const requiredPrimaryPics = new Set();
  allSectionItems.forEach((item) => {
    const { primaryPic } = resolveItemPicRoles(item);
    if (primaryPic) requiredPrimaryPics.add(String(primaryPic).trim().toUpperCase());
  });

  const scopedUnits = rawUnits.filter((unit) => {
    if (unit?.role === 'pimpinan' || unit?.role === 'superadmin_prp') return false;
    const email = String(unit?.email || '').trim().toLowerCase();
    if (!email) return false;
    const isSpiUnit = email === 'spi@itpln.ac.id';
    const assigned = getEditableItemsForUser(form, {
      role: isSpiUnit ? 'spi' : 'kpi_only',
      status: 'Aktif',
      email,
      picCodes: unit.picCodes || (isSpiUnit ? ['SPI'] : []),
      unit: unit.name,
    });
    return assigned.length > 0;
  });
  const effectiveUnits = scopedUnits.length > 0
    ? scopedUnits
    : rawUnits.filter((u) => String(u?.email || '').toLowerCase() !== 'spi@itpln.ac.id');

  // Hitung berbasis unit PIC Utama unik (deduplikasi akun pengguna ganda yang berbagi kode PIC Utama yang sama)
  const rawUnitRows = effectiveUnits.map((unit) => {
    const key = submissionKey(form.id, unit.email);
    const sub = state.submissions?.[key] || null;
    const draft = state.drafts?.[key] || null;
    const hasDraftVals = Boolean(
      draft
      && (
        Object.values(draft.values || {}).some((v) => String(v ?? '').trim() !== '')
        || Object.values(draft.notes || {}).some((v) => String(v ?? '').trim() !== '')
      ),
    );
    const rawStatus = sub?.status || (hasDraftVals ? 'DRAFT' : 'BELUM_MENGISI');
    const isValidated = rawStatus === 'APPROVED' || rawStatus === 'LOCKED';
    const isSpiUnit = String(unit.email || '').trim().toLowerCase() === 'spi@itpln.ac.id';
    const picList = normalizePicCodes(unit.picCodes || (isSpiUnit ? ['SPI'] : []));
    const primaryMatches = requiredPrimaryPics.size > 0
      ? picList.filter((p) => requiredPrimaryPics.has(String(p).trim().toUpperCase()))
      : [];
    return {
      email: unit.email,
      name: unit.name,
      picCodes: picList,
      primaryMatches,
      status: rawStatus,
      priority: STATUS_PRIORITY[rawStatus] ?? -1,
      isValidated,
      reviewedAt: sub?.reviewedAt || null,
    };
  });

  let unitBreakdown = [];
  if (requiredPrimaryPics.size > 0 && rawUnitRows.some((r) => r.primaryMatches.length > 0)) {
    const byPrimaryPic = new Map();
    rawUnitRows.forEach((row) => {
      const bucketKeys = row.primaryMatches.length > 0
        ? row.primaryMatches.map((p) => String(p).trim().toUpperCase())
        : [String(row.email || '').trim().toLowerCase()];
      bucketKeys.forEach((bk) => {
        const prev = byPrimaryPic.get(bk);
        if (!prev || row.priority > prev.priority || (row.priority === prev.priority && String(row.reviewedAt || '') > String(prev.reviewedAt || ''))) {
          byPrimaryPic.set(bk, {
            email: row.email,
            name: row.name,
            picCodes: row.picCodes,
            status: row.status,
            isValidated: row.isValidated,
            reviewedAt: row.reviewedAt,
          });
        }
      });
    });
    unitBreakdown = [...byPrimaryPic.values()];
  } else {
    unitBreakdown = rawUnitRows.map(({ email, name, picCodes, status, isValidated, reviewedAt }) => ({
      email,
      name,
      picCodes,
      status,
      isValidated,
      reviewedAt,
    }));
  }

  let totalUnits = unitBreakdown.length;
  let validatedUnits = unitBreakdown.filter((u) => u.isValidated).length;
  const submittedUnits = unitBreakdown.filter((u) => u.status === 'SUBMITTED').length;
  const draftUnits = unitBreakdown.filter((u) => u.status === 'DRAFT').length;
  const revisionUnits = unitBreakdown.filter((u) => u.status === 'NEEDS_REVISION').length;

  // Jika state.submissions disaring oleh backend (mis. akun SPI hanya menyimpan pengajuan miliknya sendiri saat rekap dikunci),
  // gunakan ringkasan otoritatif server agar angka total/validasi tidak salah hitung.
  const localFormSubKeys = Object.keys(state.submissions || {}).filter((k) => k.startsWith(`${form.id}:`));
  const hasOnlySpiOrNoneLocalSub = localFormSubKeys.length === 0
    || (localFormSubKeys.length === 1 && localFormSubKeys[0].toLowerCase().endsWith(':spi@itpln.ac.id'));
  if (hasOnlySpiOrNoneLocalSub && serverSummary && typeof serverSummary === 'object') {
    totalUnits = Number(serverSummary.totalUnits) || totalUnits;
    validatedUnits = Number(serverSummary.validatedUnits) || 0;
  }

  const isExplicitlyLocked = Boolean(form.renbangExplicitlyLocked);
  const renbangValidatedFinal = Boolean(form.renbangValidatedFinal && !isExplicitlyLocked);
  const isValidated100 = !isExplicitlyLocked && (
    (totalUnits > 0 && validatedUnits === totalUnits)
    || Boolean(serverSummary?.isValidated100 && hasOnlySpiOrNoneLocalSub)
  );

  const pendingUnits = Math.max(0, totalUnits - validatedUnits);
  const spiValidatedUnits = isExplicitlyLocked ? 0 : validatedUnits;
  const progressPercent = isExplicitlyLocked
    ? 0
    : (isValidated100
      ? 100
      : (totalUnits > 0 ? Math.min(99, Math.floor((validatedUnits / totalUnits) * 100)) : 0));

  return {
    formId: form.id,
    period: String(form.period || '2026'),
    totalUnits,
    validatedUnits,
    spiValidatedUnits,
    submittedUnits,
    draftUnits,
    revisionUnits,
    pendingUnits,
    progressPercent,
    isValidated100,
    renbangValidatedFinal,
    renbangExplicitlyLocked: isExplicitlyLocked,
    renbangValidatedAt: form.renbangValidatedAt || null,
    renbangValidatedBy: form.renbangValidatedBy || null,
    renbangValidationNote: form.renbangValidationNote || '',
    statusLabel: isValidated100
      ? 'Terbuka (100% Tervalidasi Renbang)'
      : isExplicitlyLocked
        ? 'Rekapitulasi Periode Dikunci Admin (Menunggu Pengesahan Ulang)'
        : renbangValidatedFinal
          ? `Pengajuan Terkirim Disahkan (${validatedUnits}/${totalUnits} Unit)`
          : 'Akses masih tertutup',
    unitBreakdown,
  };
}

/**
 * Mengizinkan Admin Renbang (Superadmin PRP) mengesahkan validasi final 100% seluruh data KPI periode
 * untuk membuka otomatis Tabel Audit KPI (Read-Only) di akun SPI, atau menguncinya kembali bila masih ditinjau.
 */
export function setRenbangFinalValidation(formId, isValidated, actor, { approveAllSubmitted = true, note = '' } = {}) {
  maintenance();
  reviewer(actor);
  const state = readKpiWorkflow();
  const form = state.forms.find((entry) => entry.id === formId)
    || getFormForPeriod(formId, state, { fallbackToLatest: true })
    || null;
  if (!form) {
    throw new Error('Formulir evaluasi KPI tidak ditemukan.');
  }

  const now = new Date().toISOString();
  const trimmedNote = String(note || '').trim();
  const nextSubmissions = { ...(state.submissions || {}) };
  const nextEvidence = { ...(state.evidence || {}) };

  if (isValidated) {
    const submittedOrApprovedCount = Object.entries(nextSubmissions).filter(
      ([k, sub]) => k.startsWith(`${form.id}:`) && sub && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(sub.status),
    ).length;
    if (submittedOrApprovedCount === 0) {
      throw new Error('Belum ada pengajuan unit berstatus Terkirim atau Disahkan pada periode ini untuk divalidasi final.');
    }
    if (approveAllSubmitted !== false) {
      (form.units || []).forEach((unit) => {
        const key = submissionKey(form.id, unit.email);
        const sub = nextSubmissions[key];
        const evList = nextEvidence[key] || [];
        if (evList.length > 0) {
          nextEvidence[key] = evList.map((ev) => (
            ev.status === 'PENDING'
              ? { ...ev, status: 'VERIFIED', reviewedAt: now, reviewedBy: actor?.email || 'prp@itpln.ac.id' }
              : ev
          ));
        }
        if (sub && sub.status === 'SUBMITTED') {
          nextSubmissions[key] = {
            ...sub,
            status: 'APPROVED',
            reviewedAt: now,
            reviewedBy: actor?.email || 'prp@itpln.ac.id',
            revisionNote: trimmedNote || sub.revisionNote || '',
            history: history(
              sub,
              'APPROVED',
              trimmedNote || 'Disahkan dalam Validasi Final 100% Renbang (PRP)',
              actor,
              nextEvidence[key] || evList,
            ),
          };
        }
      });
    }
  }

  const updatedForm = {
    ...form,
    renbangValidatedFinal: Boolean(isValidated),
    renbangExplicitlyLocked: !isValidated,
    renbangValidatedAt: isValidated ? now : null,
    renbangValidatedBy: isValidated ? (actor?.email || 'prp@itpln.ac.id') : null,
    renbangValidatedByName: isValidated ? (actor?.name || 'Admin Renbang / PRP') : null,
    renbangValidationNote: trimmedNote,
  };
  delete updatedForm.renbangValidationSummary;

  const nextForms = state.forms.map((f) => (f.id === form.id ? updatedForm : f));
  write(
    {
      ...state,
      forms: nextForms,
      submissions: nextSubmissions,
      evidence: nextEvidence,
    },
    {
      auditEntry: {
        action: 'KPI_WORKFLOW',
        detail: isValidated
          ? `Validasi Final 100% Renbang disahkan (Periode ${form.period})`
          : `Validasi Final Renbang dibuka kembali (Periode ${form.period})`,
        actor: actor?.email || 'admin@itpln.ac.id',
      },
    },
  );

  dispatchWorkflowNotification({
    kind: 'WORKFLOW',
    title: isValidated
      ? `Validasi Final 100% Renbang Selesai (Periode ${form.period}) · Akses Audit SPI Terbuka`
      : `Akses Tabel Audit KPI SPI Dikunci Kembali (Periode ${form.period})`,
    message: isValidated
      ? `Pihak Renbang (PRP) telah menyelesaikan validasi final 100% data KPI periode ${form.period}. Menu Tabel Audit KPI (Read-Only) pada akun SPI kini terbuka secara otomatis.`
      : `Pihak Renbang (PRP) membuka kembali proses validasi data KPI periode ${form.period}. Menu Tabel Audit KPI pada akun SPI dikunci sementara ("Akses masih tertutup").`,
    targetType: 'ROLE',
    targetRoles: ['spi'],
    actionUrl: `/internal?period=${encodeURIComponent(form.period || '2026')}&spiView=audit-table`,
    actionLabel: isValidated ? 'Buka Tabel Audit KPI SPI' : 'Lihat Status Validasi',
    meta: { formId: form.id, period: form.period, isValidated100: Boolean(isValidated) },
    actor,
  });

  return evaluateRenbangValidationStatus(form.id, readKpiWorkflow());
}

function spiActorGuard() {
  throw new Error('Akun Verifikasi SPI bersifat ketat Hanya Lihat (Read-Only) tanpa wewenang mengedit data, mengubah status, maupun mengisi umpan balik.');
}

export function readSpiAuditStore() {
  const raw = readScopedStore(SPI_AUDIT_KEY, { records: {}, byForm: {}, updatedAt: null });
  const recordsMap = (raw && typeof raw.records === 'object' && Object.keys(raw.records).length > 0)
    ? raw.records
    : (raw && typeof raw.byForm === 'object' ? raw.byForm : {});
  return {
    records: recordsMap,
    byForm: recordsMap,
    updatedAt: raw?.updatedAt || null,
  };
}

export function readSpiAuditForForm(formId, state = readKpiWorkflow()) {
  const form = state?.forms?.find((entry) => entry.id === formId)
    || getFormForPeriod(formId, state, { fallbackToLatest: true })
    || null;
  const resolvedId = form?.id || String(formId || 'default');
  const store = readSpiAuditStore();
  let record = store.records?.[resolvedId] || null;
  if (!record && form?.period) {
    record = Object.values(store.records || {}).find((r) => String(r?.period) === String(form.period)) || null;
  }
  return {
    formId: resolvedId,
    period: String(form?.period || record?.period || '2026'),
    header: {
      auditDocNumber: '',
      auditDate: '',
      auditorName: 'Satuan Pengawasan Internal (SPI) ITPLN',
      auditFocus: 'Pemeriksaan Dokumen Pendukung & Hasil Akhir KPI Tervalidasi Renbang',
      generalSummary: '',
      overallConclusion: 'SESUAI_BUKTI',
      followUpSummary: '',
      preferredReportFormat: 'RINGKAS',
      ...(record?.header || {}),
    },
    items: record?.items && typeof record.items === 'object' ? { ...record.items } : {},
    updatedBy: record?.updatedBy || null,
    updatedByName: record?.updatedByName || null,
    updatedAt: record?.updatedAt || null,
  };
}

/**
 * Menyimpan Status Pemeriksaan SPI independen (BELUM_DIPERIKSA / SESUAI_BUKTI / PERLU_KLARIFIKASI / TEMUAN_AUDIT)
 * khusus ke prp_spi_audit_v1 (tidak pernah menyentuh angka capaian, skor, maupun status pengesahan unit).
 * Hanya untuk mode luring (offline fallback); pada sesi server gunakan saveSpiInspectionViaBackend().
 */
export function updateSpiInspectionStatusLocally(formId, period, indicatorId, { verificationStatus, auditNote = '' } = {}, actor = null) {
  maintenance();
  if (!actor || actor.role !== 'spi') {
    throw new Error('Hanya akun Auditor SPI yang berwenang menetapkan Status Pemeriksaan SPI.');
  }
  const cleanStatus = String(verificationStatus || '').trim().toUpperCase();
  if (!['BELUM_DIPERIKSA', 'SESUAI_BUKTI', 'PERLU_KLARIFIKASI', 'TEMUAN_AUDIT'].includes(cleanStatus)) {
    throw new Error('Status pemeriksaan SPI tidak valid.');
  }
  const cleanId = String(indicatorId || '').trim();
  if (!cleanId) throw new Error('Indikator target pemeriksaan wajib dipilih.');
  const now = new Date().toISOString();
  const state = readKpiWorkflow();
  const targetForm = (state.forms || []).find((f) => f.id === formId) || null;
  if (targetForm) {
    if (targetForm.renbangExplicitlyLocked) {
      throw new Error('Status pemeriksaan SPI tidak dapat diubah karena pengesahan rekapitulasi periode sedang dibuka kembali oleh Admin.');
    }
    const periodEntry = listKpiPeriodsWithStatus().find((p) => (
      String(p.id || '').trim() === String(targetForm.periodId || targetForm.period || period || '').trim()
      || String(p.year || '').trim() === String(targetForm.period || period || '').trim()
    ));
    if (periodEntry && (periodEntry.status === 'Archived' || periodEntry.inputOpen === false)) {
      throw new Error(`Periode ${periodEntry.label || periodEntry.id} berstatus Arsip sehingga status pemeriksaan SPI tidak dapat diubah.`);
    }
    const board = readIntegratedKpiBoard(targetForm.id, state, { confirmedOnly: true });
    const contributor = board.contributorsByItem?.[cleanId] || null;
    if (!contributor) {
      throw new Error('Status pemeriksaan SPI hanya dapat ditetapkan pada indikator yang sudah disahkan Admin.');
    }
    if (contributor.status === 'LOCKED') {
      throw new Error('Status pemeriksaan SPI tidak dapat diubah karena unit pemilik indikator telah dikunci final (LOCKED) oleh Admin.');
    }
  }
  const current = readSpiAuditForForm(formId, state);
  const nextRecord = {
    ...current,
    period: String(period || current.period || '2026'),
    items: {
      ...(current.items || {}),
      [cleanId]: {
        ...(current.items?.[cleanId] || {}),
        indicatorId: cleanId,
        verificationStatus: cleanStatus,
        auditNote: String(auditNote ?? '').trim().slice(0, 500),
        evidenceChecked: cleanStatus !== 'BELUM_DIPERIKSA',
        updatedBy: actor.email?.toLowerCase() || 'spi@itpln.ac.id',
        updatedByName: actor.name || 'SPI ITPLN',
        updatedAt: now,
      },
    },
    updatedBy: actor.email?.toLowerCase() || 'spi@itpln.ac.id',
    updatedByName: actor.name || 'SPI ITPLN',
    updatedAt: now,
  };
  const store = readSpiAuditStore();
  const nextRecordsMap = {
    ...(store.records || {}),
    [nextRecord.formId]: nextRecord,
  };
  const nextStore = {
    records: nextRecordsMap,
    byForm: nextRecordsMap,
    updatedAt: now,
  };
  try {
    writeScopedStore(SPI_AUDIT_KEY, JSON.stringify(nextStore));
  } catch {
    // Abaikan kuota storage lokal
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SPI_AUDIT_EVENT));
    window.dispatchEvent(new Event(EVENT));
  }
  return nextRecord;
}

function writeSpiAuditRecord(nextRecord, actor, auditDetail) {
  if (typeof localStorage === 'undefined') return nextRecord;
  const store = readSpiAuditStore();
  const nextRecordsMap = {
    ...(store.records || {}),
    [nextRecord.formId]: nextRecord,
  };
  const nextStore = {
    records: nextRecordsMap,
    byForm: nextRecordsMap,
    updatedAt: nextRecord.updatedAt,
  };
  try {
    writeScopedStore(SPI_AUDIT_KEY, JSON.stringify(nextStore));
  } catch {
    // Abaikan kegagalan kuota penyimpanan lokal
  }

  const entries = read('prp_audit', []);
  try {
    writeScopedJson(
      'prp_audit',
      [
        {
          id: createId('audit'),
          action: 'SPI_AUDIT_REALTIME',
          detail: auditDetail,
          actor: actor?.email || 'spi@itpln.ac.id',
          at: nextRecord.updatedAt,
        },
        ...(Array.isArray(entries) ? entries : []),
      ].slice(0, 500),
    );
  } catch {
    // Abaikan kegagalan kuota pada log audit lokal
  }

  if (typeof fetch === 'function') {
    const token = readActiveAccessToken();
    if (token) {
      fetch(apiUrl('/api/v1/spi/audit'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(nextRecord),
      }).catch(() => {});
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SPI_AUDIT_EVENT));
    window.dispatchEvent(new Event(EVENT));
  }

  return nextRecord;
}

/**
 * Menyimpan isian dokumen/ringkasan audit khusus SPI secara real-time ke penyimpanan lokal & database server.
 * Hanya akun SPI yang dapat memanggil fungsi ini (tidak mencampuri isian Renbang maupun unit).
 */
export function saveSpiAuditHeader(formId, user, headerPatch = {}) {
  maintenance();
  spiActorGuard(user);
  const state = readKpiWorkflow();
  const current = readSpiAuditForForm(formId, state);
  const now = new Date().toISOString();
  const cleanHeader = {
    ...current.header,
  };
  if (headerPatch.auditDocNumber !== undefined) cleanHeader.auditDocNumber = String(headerPatch.auditDocNumber ?? '');
  if (headerPatch.auditDate !== undefined) cleanHeader.auditDate = String(headerPatch.auditDate ?? '');
  if (headerPatch.auditorName !== undefined) cleanHeader.auditorName = String(headerPatch.auditorName ?? '');
  if (headerPatch.auditFocus !== undefined) cleanHeader.auditFocus = String(headerPatch.auditFocus ?? '');
  if (headerPatch.generalSummary !== undefined) cleanHeader.generalSummary = String(headerPatch.generalSummary ?? '');
  if (headerPatch.followUpSummary !== undefined) cleanHeader.followUpSummary = String(headerPatch.followUpSummary ?? '');
  if (headerPatch.preferredReportFormat !== undefined && ['RINGKAS', 'CETAK_LAPORAN'].includes(headerPatch.preferredReportFormat)) {
    cleanHeader.preferredReportFormat = headerPatch.preferredReportFormat;
  }
  if (headerPatch.overallConclusion !== undefined && SPI_VERIFICATION_STATUSES.includes(headerPatch.overallConclusion)) {
    cleanHeader.overallConclusion = headerPatch.overallConclusion;
  }

  const nextRecord = {
    ...current,
    header: cleanHeader,
    updatedBy: user.email.toLowerCase(),
    updatedByName: user.name || user.unit || 'SPI ITPLN',
    updatedAt: now,
  };

  return writeSpiAuditRecord(
    nextRecord,
    user,
    `Form inputan khusus SPI diperbarui secara real-time untuk periode ${nextRecord.period} (${nextRecord.formId})`,
  );
}

/**
 * Menyimpan isian khusus SPI pada Bagian D No. 5: Tindaklanjut Rekomendasi Audit & Temuan (SPI, PJM, KAP, WBS)
 * secara real-time ke penyimpanan lokal & database server, sekaligus menyinkronkan ke papan integrasi KPI.
 * Akun SPI hanya diperbolehkan mengisi indikator D_5 miliknya sendiri.
 */
export function saveSpiIndicatorAudit(formId, user, indicatorId = 'D_5', itemPatch = {}) {
  maintenance();
  spiActorGuard(user);
  const cleanId = String(indicatorId || 'D_5').trim();
  if (cleanId !== 'D_5') {
    throw new Error('Akun SPI hanya dapat mengisi Bagian D No. 5: Tindaklanjut Rekomendasi Audit & Temuan (SPI, PJM, KAP, WBS).');
  }
  const state = readKpiWorkflow();
  const form = state?.forms?.find((entry) => entry.id === formId)
    || getFormForPeriod(formId, state, { fallbackToLatest: true })
    || null;
  const current = readSpiAuditForForm(form?.id || formId, state);
  const spiSubKey = form ? submissionKey(form.id, user.email) : null;
  const existingSub = spiSubKey ? state.submissions?.[spiSubKey] : null;
  const existingEv = spiSubKey ? (state.evidence?.[spiSubKey] || []) : [];

  const d5ItemDef = form?.sections
    ?.flatMap((s) => s.items || [])
    ?.find((it) => it.id === 'D_5' || (String(it.no) === '5' && /tindak\s*lanjut\s+rekomendasi\s+audit/i.test(String(it.indikator || ''))));
  const subKeyUn = d5ItemDef?.subrows?.[0]?.key || 'd_5_un';
  const subKeyTot = d5ItemDef?.subrows?.[1]?.key || 'd_5_tot';

  const prevItem = current.items?.D_5 || {
    indicatorId: 'D_5',
    unfollowedCount: existingSub?.values?.[subKeyUn] ?? '',
    totalRecommendations: existingSub?.values?.[subKeyTot] ?? '',
    verificationStatus: 'SESUAI_BUKTI',
    auditNote: existingSub?.notes?.D_5 ?? '',
    recommendation: '',
    followUpStatus: 'OPEN',
    evidenceChecked: true,
    evidenceList: existingEv,
  };

  const now = new Date().toISOString();
  const nextUnfollowed = itemPatch.unfollowedCount !== undefined
    ? String(itemPatch.unfollowedCount ?? '')
    : String(prevItem.unfollowedCount ?? '');
  const nextTotalRec = itemPatch.totalRecommendations !== undefined
    ? String(itemPatch.totalRecommendations ?? '')
    : String(prevItem.totalRecommendations ?? '');
  const nextAuditNote = itemPatch.auditNote !== undefined
    ? String(itemPatch.auditNote ?? '')
    : String(prevItem.auditNote ?? '');
  const nextEvList = Array.isArray(itemPatch.evidenceList)
    ? itemPatch.evidenceList.filter((ev) => ev && ev.indicatorId === 'D_5')
    : (existingEv.length > 0 ? existingEv : (Array.isArray(prevItem.evidenceList) ? prevItem.evidenceList : []));

  const nextItem = {
    ...prevItem,
    indicatorId: 'D_5',
    unfollowedCount: nextUnfollowed,
    totalRecommendations: nextTotalRec,
    verificationStatus: itemPatch.verificationStatus && SPI_VERIFICATION_STATUSES.includes(itemPatch.verificationStatus)
      ? itemPatch.verificationStatus
      : prevItem.verificationStatus,
    auditNote: nextAuditNote,
    recommendation: itemPatch.recommendation !== undefined ? String(itemPatch.recommendation ?? '') : prevItem.recommendation,
    followUpStatus: itemPatch.followUpStatus && SPI_FOLLOWUP_STATUSES.includes(itemPatch.followUpStatus)
      ? itemPatch.followUpStatus
      : prevItem.followUpStatus,
    evidenceChecked: itemPatch.evidenceChecked !== undefined ? Boolean(itemPatch.evidenceChecked) : Boolean(prevItem.evidenceChecked),
    evidenceList: nextEvList,
    updatedBy: user.email.toLowerCase(),
    updatedByName: user.name || user.unit || 'SPI ITPLN',
    updatedAt: now,
  };

  // Sinkronkan langsung ke prp_kpi_distribution_v1 khusus indikator D_5 milik SPI
  if (form && spiSubKey) {
    const d5Values = {
      [subKeyUn]: nextUnfollowed,
      [subKeyTot]: nextTotalRec,
    };
    const computedD5 = d5ItemDef
      ? computeKpiItem(d5ItemDef, d5Values, true, form.sections)
      : { ratioPercent: null, weightedScore: 0 };
    const isDraftOnly = Boolean(itemPatch.isDraft);
    if (isDraftOnly && (!existingSub || existingSub.status === 'DRAFT' || existingSub.status === 'NEEDS_REVISION')) {
      write(
        {
          ...state,
          drafts: {
            ...(state.drafts || {}),
            [spiSubKey]: {
              formId: form.id,
              email: user.email.toLowerCase(),
              unit: user.unit || user.name || 'Satuan Pengawasan Internal (SPI)',
              picCodes: ['SPI'],
              values: d5Values,
              notes: nextAuditNote.trim() ? { D_5: nextAuditNote.trim() } : {},
              updatedAt: now,
            },
          },
          evidence: {
            ...(state.evidence || {}),
            [spiSubKey]: nextEvList,
          },
        },
        { skipAudit: true },
      );
    } else {
      const nextSpiSubmission = {
        ...(existingSub || {}),
        formId: form.id,
        email: user.email.toLowerCase(),
        unit: user.unit || user.name || 'Satuan Pengawasan Internal (SPI)',
        picCodes: ['SPI'],
        assignedIndicatorIds: ['D_5'],
        values: d5Values,
        notes: nextAuditNote.trim() ? { D_5: nextAuditNote.trim() } : {},
        status: existingSub?.status || 'SUBMITTED',
        submittedAt: now,
        sectionScores: [
          {
            code: 'D',
            title: 'PERSPEKTIF KEPATUHAN (COMPLIANCE)',
            score: computedD5.weightedScore || 0,
          },
        ],
        totalScore: computedD5.weightedScore || 0,
      };
      write(
        {
          ...state,
          submissions: {
            ...(state.submissions || {}),
            [spiSubKey]: nextSpiSubmission,
          },
          evidence: {
            ...(state.evidence || {}),
            [spiSubKey]: nextEvList,
          },
        },
        { skipAudit: true },
      );
    }
  }

  const nextRecord = {
    ...current,
    items: {
      D_5: nextItem,
    },
    updatedBy: user.email.toLowerCase(),
    updatedByName: user.name || user.unit || 'SPI ITPLN',
    updatedAt: now,
  };

  return writeSpiAuditRecord(
    nextRecord,
    user,
    `Input real-time SPI Bagian D.5 (Tindaklanjut Rekomendasi Audit & Temuan) diperbarui: Belum ditindaklanjuti=${nextUnfollowed || '0'}, Total rekomendasi=${nextTotalRec || '0'}`,
  );
}

export function subscribeSpiAudit(callback) {
  const storage = (event) => {
    if (!event.key || event.key === SPI_AUDIT_KEY || event.key === KEY) callback();
  };
  window.addEventListener(SPI_AUDIT_EVENT, callback);
  window.addEventListener(EVENT, callback);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(SPI_AUDIT_EVENT, callback);
    window.removeEventListener(EVENT, callback);
    window.removeEventListener('storage', storage);
  };
}
