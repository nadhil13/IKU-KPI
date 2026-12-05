/**
 * Klien Ekspor Laporan PDF / Excel Backend & Verifikasi Tautan Eviden.
 * Mengutamakan endpoint server (/api/v1/reports/kpi/pdf, /api/v1/reports/kpi/excel, /api/v1/evidence/verify-link)
 * dengan token sesi tab saat ini (Bearer), disertai fallback lokal bila server sedang luring.
 */
import { readTabAccessToken } from './sessionIsolation';

function sanitizeFileSlug(text) {
  return String(text || 'KPI')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'KPI';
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
  const periodSlug = sanitizeFileSlug(reportPayload.period || '2025-2026');
  const scopeSlug = sanitizeFileSlug(reportPayload.scopeLabel || 'Unit');
  const filename = `Laporan-KPI-ITPLN-${scopeSlug}-${periodSlug}.pdf`;

  try {
    const res = await fetch('/api/v1/reports/kpi/pdf', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(reportPayload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/pdf')) {
      const pdfBlob = await res.blob();
      triggerBlobDownload(pdfBlob, filename);
      return { ok: true, mode: 'backend-pdf', filename };
    }
  } catch {
    // Gunakan fallback cetak apabila server tidak dapat dihubungi
  }

  if (typeof fallbackPrintFn === 'function') {
    fallbackPrintFn();
    return { ok: true, mode: 'browser-print', filename };
  }
  return { ok: false, error: 'Gagal mengunduh berkas PDF dari server.' };
}

export async function downloadKpiExcelViaBackend(reportPayload = {}, fallbackExcelFn = null) {
  const token = readTabAccessToken();
  const periodSlug = sanitizeFileSlug(reportPayload.period || '2025-2026');
  const scopeSlug = sanitizeFileSlug(reportPayload.scopeLabel || 'Rekap');
  const filename = `Rekap-KPI-ITPLN-${scopeSlug}-${periodSlug}.xls`;

  try {
    const res = await fetch('/api/v1/reports/kpi/excel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify(reportPayload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && (contentType.includes('ms-excel') || contentType.includes('spreadsheet'))) {
      const xlsBlob = await res.blob();
      triggerBlobDownload(xlsBlob, filename);
      return { ok: true, mode: 'backend-excel', filename };
    }
  } catch {
    // Fallback lokal apabila server sedang tidak terhubung
  }

  if (typeof fallbackExcelFn === 'function') {
    fallbackExcelFn();
    return { ok: true, mode: 'client-excel', filename };
  }
  return { ok: false, error: 'Gagal mengunduh berkas Excel dari server.' };
}

export function verifyEvidenceLinkLocally(rawUrl = '', kind = 'link', fileName = '') {
  if (kind === 'file' && fileName) {
    return {
      ok: true,
      valid: true,
      provider: 'Berkas Unggahan Sistem',
      normalizedUrl: '',
      canOpenDirectly: true,
    };
  }
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, valid: false, provider: 'Kosong', reason: 'Tautan bukti belum diisi.' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, valid: false, provider: 'Format Tidak Valid', reason: 'Format URL tidak valid. Gunakan awalan https://.' };
  }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return { ok: false, valid: false, provider: 'Protokol Ditolak', reason: 'Hanya tautan HTTP/HTTPS resmi tanpa kredensial yang diizinkan.' };
  }
  const host = parsed.hostname.toLowerCase();
  let provider = 'Tautan Penyimpanan Web';
  if (host.includes('drive.google.com') || host.includes('docs.google.com')) provider = 'Google Drive / Docs';
  else if (host.includes('sharepoint.com') || host.includes('onedrive.live.com') || host.includes('1drv.ms')) provider = 'OneDrive / SharePoint';
  else if (host.includes('dropbox.com')) provider = 'Dropbox Cloud';
  else if (host.endsWith('itpln.ac.id')) provider = 'Domain Resmi ITPLN';
  return {
    ok: true,
    valid: true,
    provider,
    normalizedUrl: parsed.toString(),
    canOpenDirectly: true,
  };
}

export async function verifyEvidenceLinkViaBackend(rawUrl = '', kind = 'link', fileName = '') {
  const localCheck = verifyEvidenceLinkLocally(rawUrl, kind, fileName);
  if (!localCheck.valid || kind === 'file') return localCheck;
  const token = readTabAccessToken();
  try {
    const res = await fetch('/api/v1/evidence/verify-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify({ url: rawUrl, kind, fileName }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json();
      if (data?.ok) return data;
    }
  } catch {
    // Gunakan verifikasi lokal apabila luring
  }
  return localCheck;
}
