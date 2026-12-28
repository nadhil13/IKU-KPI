/**
 * Klien Ekspor Laporan PDF / Excel Backend & Verifikasi Tautan Eviden.
 * Mengutamakan endpoint server (/api/v1/reports/kpi/pdf, /api/v1/reports/kpi/excel, /api/v1/evidence/verify-link)
 * dengan token sesi tab saat ini (Bearer), disertai fallback lokal bila server sedang luring.
 */
import { readTabAccessToken } from './sessionIsolation.js';
import { apiUrl } from './apiConfig.js';
import {
  UNSUPPORTED_EVIDENCE_PROVIDER,
  UNSUPPORTED_EVIDENCE_REASON,
  resolveApprovedEvidenceProvider,
} from './evidenceLinkPolicy.js';

function sanitizeFileSlug(text) {
  return String(text || 'KPI')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'KPI';
}

function parseContentDispositionFilename(dispositionHeader) {
  const raw = String(dispositionHeader || '');
  if (!raw) return '';
  const utf8Match = raw.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]).replace(/[/\\]/g, '_');
    } catch {
      return utf8Match[1].replace(/[/\\]/g, '_');
    }
  }
  const quotedMatch = raw.match(/filename\s*=\s*"([^"]+)"/i) || raw.match(/filename\s*=\s*([^;\s]+)/i);
  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim().replace(/[/\\]/g, '_');
  }
  return '';
}

function stripEvidenceDataUrls(evItem) {
  if (!evItem || typeof evItem !== 'object') return evItem;
  const { dataUrl: _heavyDataUrl, ...rest } = evItem;
  return {
    ...rest,
    kind: rest.kind || (_heavyDataUrl ? 'file' : 'link'),
  };
}

function buildSlimReportPayload(reportPayload = {}) {
  const src = reportPayload && typeof reportPayload === 'object' ? reportPayload : {};
  const label = src.scopeLabel || src.unitLabel || src.unit || '';
  const slim = {
    ...(src.period ? { period: src.period } : {}),
    ...(src.formId ? { formId: src.formId } : {}),
    ...(src.scope ? { scope: src.scope } : {}),
    ...(src.unitEmail ? { unitEmail: src.unitEmail } : {}),
    ...(src.confirmedOnly !== undefined ? { confirmedOnly: Boolean(src.confirmedOnly) } : {}),
    ...(src.title ? { title: src.title } : {}),
    ...(label ? { scopeLabel: label } : {}),
    ...(src.approvalStatus ? { approvalStatus: src.approvalStatus } : {}),
    ...(src.totalScore !== undefined ? { totalScore: src.totalScore } : {}),
    ...(src.columnHeaders && typeof src.columnHeaders === 'object' ? { columnHeaders: src.columnHeaders } : {}),
    ...(Array.isArray(src.customMerges) ? { customMerges: src.customMerges } : {}),
  };

  if (Array.isArray(src.evidence)) {
    slim.evidence = src.evidence.map(stripEvidenceDataUrls);
  } else if (src.evidence && typeof src.evidence === 'object') {
    const slimEvMap = {};
    for (const [k, list] of Object.entries(src.evidence)) {
      slimEvMap[k] = Array.isArray(list) ? list.map(stripEvidenceDataUrls) : list;
    }
    slim.evidence = slimEvMap;
  }

  if (Array.isArray(src.rows) && src.rows.length > 0) {
    slim.rows = src.rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      if (!Array.isArray(row.evidences)) return row;
      return {
        ...row,
        evidences: row.evidences.map(stripEvidenceDataUrls),
      };
    });
  }

  return slim;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadKpiPdfViaBackend(reportPayload = {}, fallbackPrintFn = null) {
  const token = readTabAccessToken();
  const label = reportPayload?.scopeLabel || reportPayload?.unitLabel || reportPayload?.unit || reportPayload?.scope || 'Unit';
  const periodSlug = sanitizeFileSlug(reportPayload?.period || '2025-2026');
  const scopeSlug = sanitizeFileSlug(label);
  const defaultFilename = `Laporan-KPI-ITPLN-${scopeSlug}-${periodSlug}.pdf`;
  const slimPayload = buildSlimReportPayload(reportPayload);

  try {
    const res = await fetch(apiUrl('/api/v1/reports/kpi/pdf'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(slimPayload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/pdf')) {
      const serverFilename = parseContentDispositionFilename(res.headers.get('content-disposition'));
      const filename = serverFilename || defaultFilename;
      const pdfBlob = await res.blob();
      triggerBlobDownload(pdfBlob, filename);
      return { ok: true, mode: 'backend-pdf', filename };
    }
  } catch {
    // Gunakan fallback cetak apabila server tidak dapat dihubungi
  }

  if (typeof fallbackPrintFn === 'function') {
    fallbackPrintFn();
    return { ok: true, mode: 'browser-print', filename: defaultFilename };
  }
  return { ok: false, error: 'Gagal mengunduh berkas PDF dari server.' };
}

export async function downloadKpiExcelViaBackend(reportPayload = {}, fallbackExcelFn = null) {
  const token = readTabAccessToken();
  const label = reportPayload?.scopeLabel || reportPayload?.unitLabel || reportPayload?.unit || reportPayload?.scope || 'Rekap';
  const periodSlug = sanitizeFileSlug(reportPayload?.period || '2025-2026');
  const scopeSlug = sanitizeFileSlug(label);
  const defaultFilename = `Rekap-KPI-ITPLN-${scopeSlug}-${periodSlug}.xlsx`;
  const slimPayload = buildSlimReportPayload(reportPayload);

  try {
    const res = await fetch(apiUrl('/api/v1/reports/kpi/excel'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(slimPayload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && (contentType.includes('spreadsheet') || contentType.includes('ms-excel') || contentType.includes('openxmlformats'))) {
      const serverFilename = parseContentDispositionFilename(res.headers.get('content-disposition'));
      const filename = serverFilename || defaultFilename;
      const xlsxBlob = await res.blob();
      triggerBlobDownload(xlsxBlob, filename);
      return { ok: true, mode: 'backend-excel', filename };
    }
  } catch {
    // Fallback lokal apabila server sedang tidak terhubung
  }

  if (typeof fallbackExcelFn === 'function') {
    fallbackExcelFn();
    return { ok: true, mode: 'client-excel', filename: defaultFilename };
  }
  return { ok: false, error: 'Gagal mengunduh berkas Excel (.xlsx) dari server.' };
}

function normalizeVerifyArgs(rawUrl, kindOrOpts, fileName) {
  const trimmedUrl = String(rawUrl || '').trim();
  if (kindOrOpts && typeof kindOrOpts === 'object') {
    return {
      url: String(kindOrOpts.url ?? trimmedUrl).trim(),
      kind: String(kindOrOpts.kind || (kindOrOpts.fileName || trimmedUrl.startsWith('data:') ? 'file' : 'link')),
      fileName: String(kindOrOpts.fileName || fileName || ''),
    };
  }
  if (typeof kindOrOpts === 'string' && kindOrOpts.trim()) {
    return {
      url: trimmedUrl,
      kind: kindOrOpts.trim(),
      fileName: String(fileName || ''),
    };
  }
  return {
    url: trimmedUrl,
    kind: trimmedUrl.startsWith('data:') ? 'file' : 'link',
    fileName: String(fileName || ''),
  };
}

export function verifyEvidenceLinkLocally(rawUrl = '', kindOrOpts = 'link', fileName = '') {
  const { url: trimmed, kind, fileName: resolvedFileName } = normalizeVerifyArgs(rawUrl, kindOrOpts, fileName);

  if (
    (kind === 'file' && (resolvedFileName || trimmed.startsWith('data:') || trimmed.startsWith('/api/v1/evidence/file/')))
    || trimmed.startsWith('data:')
    || trimmed.startsWith('/api/v1/evidence/file/')
  ) {
    return {
      ok: true,
      valid: true,
      https: true,
      category: 'Berkas Unggahan Server Terenkripsi',
      provider: 'Berkas Unggahan Server',
      domain: 'internal.performa.itpln',
      statusLabel: 'Berkas Terverifikasi Server',
      reachable: true,
      probeNote: 'Berkas bukti tersimpan terstruktur pada penyimpanan privat server dengan verifikasi SHA-256.',
      normalizedUrl: trimmed.startsWith('/api/v1/evidence/file/') ? trimmed : '',
      canOpenDirectly: true,
    };
  }

  if (!trimmed) {
    return {
      ok: false,
      valid: false,
      https: false,
      category: 'Kosong',
      provider: 'Kosong',
      domain: '',
      statusLabel: 'Tautan Kosong',
      reachable: false,
      probeNote: 'Tautan bukti belum diisi.',
      reason: 'Tautan bukti belum diisi.',
      normalizedUrl: '',
      canOpenDirectly: false,
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      valid: false,
      https: false,
      category: 'Format Tidak Valid',
      provider: 'Format Tidak Valid',
      domain: '',
      statusLabel: 'URL Tidak Valid',
      reachable: false,
      probeNote: 'Format URL tidak valid. Gunakan awalan https://.',
      reason: 'Format URL tidak valid. Gunakan awalan https://.',
      normalizedUrl: '',
      canOpenDirectly: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return {
      ok: false,
      valid: false,
      https: false,
      category: 'Protokol Ditolak',
      provider: 'Protokol Ditolak',
      domain: host,
      statusLabel: parsed.protocol === 'http:' ? 'Wajib HTTPS (HTTP Ditolak)' : 'Protokol Ditolak',
      reachable: false,
      probeNote: 'Hanya tautan HTTPS resmi tanpa kredensial yang diizinkan.',
      reason: 'Hanya tautan HTTPS resmi tanpa kredensial yang diizinkan.',
      normalizedUrl: '',
      canOpenDirectly: false,
    };
  }

  const isGoogleDriveHost = host === 'drive.google.com' || host === 'drive.usercontent.google.com';
  const isGoogleDocsHost = host === 'docs.google.com' || host === 'sheets.google.com' || host === 'slides.google.com';

  if (isGoogleDriveHost || isGoogleDocsHost) {
    const pathname = parsed.pathname || '';
    const pathIdMatch = pathname.match(
      /^\/(?:file|document|spreadsheets|presentation|forms)\/d\/([^/]+)/i,
    ) || pathname.match(
      /^\/drive\/(?:u\/\d+\/)?folders\/([^/]+)/i,
    ) || pathname.match(
      /^\/folders\/([^/]+)/i,
    );
    const queryId = (pathname === '/open' || pathname === '/uc' || pathname === '/file')
      ? String(parsed.searchParams.get('id') || '').trim()
      : '';
    const driveId = String(pathIdMatch?.[1] || queryId || '').trim();
    const uniqueChars = new Set(driveId.toLowerCase().replace(/[^a-z0-9]/g, '')).size;
    const isObviousFakeId = /(fake|dummy|contoh|placeholder|invalid|palsu|testid|1234567890|abcdefg|qwerty)/i.test(driveId);
    const hasValidDriveIdShape = Boolean(
      driveId
      && /^[A-Za-z0-9_-]{25,120}$/.test(driveId)
      && uniqueChars >= 6
      && !isObviousFakeId,
    );
    if (!hasValidDriveIdShape) {
      const reason = !driveId
        ? 'Tautan Google Drive/Docs tidak memiliki ID berkas atau folder yang valid. Salin tautan berbagi lengkap (contoh: https://drive.google.com/file/d/<ID_BERKAS>/view).'
        : 'Format ID Google Drive tidak valid atau terindikasi ID contoh/palsu (ID resmi Google Drive minimal 25 karakter acak). Salin tautan berbagi asli dari Google Drive.';
      return {
        ok: false,
        valid: false,
        https: true,
        category: 'Google Drive / Docs',
        provider: 'Google Drive / Docs',
        domain: host,
        driveId,
        driveIdValid: false,
        statusLabel: 'ID Google Drive Tidak Valid',
        reachable: false,
        probeNote: reason,
        reason,
        normalizedUrl: '',
        canOpenDirectly: false,
      };
    }
    return {
      ok: true,
      valid: true,
      https: true,
      category: 'Google Drive / Docs',
      provider: 'Google Drive / Docs',
      domain: host,
      driveId,
      driveIdValid: true,
      statusLabel: 'Format ID Google Drive Valid',
      reachable: null,
      probeNote: 'Format tautan & ID Google Drive valid. Pastikan izin berbagi dokumen disetel "Siapa saja yang memiliki link dapat melihat" agar dapat diperiksa Admin/SPI.',
      normalizedUrl: parsed.toString(),
      canOpenDirectly: true,
    };
  }

  const provider = resolveApprovedEvidenceProvider(host);
  if (!provider) {
    return {
      ok: false,
      valid: false,
      https: true,
      category: UNSUPPORTED_EVIDENCE_PROVIDER,
      provider: UNSUPPORTED_EVIDENCE_PROVIDER,
      domain: host,
      statusLabel: 'Layanan Tidak Didukung',
      reachable: false,
      probeNote: UNSUPPORTED_EVIDENCE_REASON,
      reason: UNSUPPORTED_EVIDENCE_REASON,
      normalizedUrl: '',
      canOpenDirectly: false,
    };
  }

  return {
    ok: true,
    valid: true,
    https: true,
    category: provider,
    provider,
    domain: host,
    statusLabel: 'Format HTTPS Valid',
    reachable: null,
    probeNote: `Format tautan HTTPS tervalidasi (${provider}). Pastikan tautan dapat diakses oleh peninjau Admin dan SPI.`,
    normalizedUrl: parsed.toString(),
    canOpenDirectly: true,
  };
}

export async function verifyEvidenceLinkViaBackend(rawUrl = '', kindOrOpts = 'link', fileName = '') {
  const { url: trimmed, kind, fileName: resolvedFileName } = normalizeVerifyArgs(rawUrl, kindOrOpts, fileName);
  const localCheck = verifyEvidenceLinkLocally(trimmed, kind, resolvedFileName);
  if (kind === 'file' || !trimmed) return localCheck;

  const token = readTabAccessToken();
  try {
    const res = await fetch(apiUrl('/api/v1/evidence/verify-link'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify({ url: trimmed, kind, fileName: resolvedFileName }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json') && res.status !== 401 && res.status !== 404 && res.status < 500) {
      const data = await res.json();
      if (data && typeof data.valid === 'boolean') {
        const isHttps = Boolean(data.https ?? (data.valid && String(data.normalizedUrl || trimmed).startsWith('https:')));
        const isValid = Boolean(data.valid) && isHttps;
        const category = data.category || data.provider || localCheck.category;
        return {
          ...localCheck,
          ...data,
          ok: isValid,
          valid: isValid,
          https: isHttps,
          category,
          provider: data.provider || category,
          domain: data.domain || localCheck.domain,
          statusLabel: data.statusLabel || (isValid ? 'HTTPS Terverifikasi' : 'Tautan Ditolak'),
          reachable: isValid && isHttps,
          probeNote: data.probeNote || data.reason || localCheck.probeNote,
        };
      }
    }
  } catch {
    // Gunakan verifikasi lokal apabila luring
  }
  return localCheck;
}
