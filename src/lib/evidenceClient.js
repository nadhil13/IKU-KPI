/**
 * Klien Pengelolaan Berkas Bukti Dukung (Evidence) Privat Terstruktur PERFORMA ITPLN.
 *
 * Fitur:
 * - Mengunggah berkas PDF/PNG/JPG/WEBP (maks. 2 MB) ke endpoint /api/v1/evidence/upload
 *   agar tersimpan terstruktur di server: uploads/<periode>/<UNIT>/<INDIKATOR>/<tanggal>_<id>_<nama>.<ext>
 * - Membuka pratinjau & mengunduh berkas privat memakai token sesi Authorization: Bearer (tanpa token di URL)
 * - Fallback kompatibel penuh untuk berkas inline Base64 legacy atau mode luring (tanpa melewati blokir keamanan server).
 */
import { readTabAccessToken } from './sessionIsolation.js';
import { apiUrl } from './apiConfig.js';
import { buildZipBytes, sanitizeZipEntryPath } from './zipArchive.js';

export const MAX_EVIDENCE_FILE_BYTES = 2 * 1024 * 1024;
export const ALLOWED_EVIDENCE_MIME_TYPES = Object.freeze([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

export function normalizeEvidenceMimeType(fileName = '', rawMime = '') {
  const mime = String(rawMime || '').trim().toLowerCase();
  if (ALLOWED_EVIDENCE_MIME_TYPES.includes(mime)) {
    return mime === 'image/jpg' ? 'image/jpeg' : mime;
  }
  const lowerName = String(fileName || '').trim().toLowerCase();
  const isGenericOrPdfAlias = !mime
    || mime === 'application/octet-stream'
    || mime === 'application/x-pdf'
    || mime === 'application/acrobat'
    || mime === 'applications/vnd.pdf'
    || mime === 'text/pdf'
    || mime === 'binary/octet-stream';
  if (lowerName.endsWith('.pdf') && isGenericOrPdfAlias) return 'application/pdf';
  if (lowerName.endsWith('.png') && (!mime || mime === 'application/octet-stream' || mime === 'image/x-png')) return 'image/png';
  if ((lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) && (!mime || mime === 'application/octet-stream' || mime === 'image/pjpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp') && (!mime || mime === 'application/octet-stream')) return 'image/webp';
  return mime;
}

export function validateEvidenceFileSelection(file) {
  if (!file || typeof file !== 'object') {
    return { valid: false, reason: 'missing', error: 'Pilih dokumen PDF atau gambar terlebih dahulu.' };
  }
  const fileName = String(file.name || '').trim();
  const rawMime = String(file.type || '').trim();
  const fileSize = Number(file.size) || 0;
  const mime = normalizeEvidenceMimeType(fileName, rawMime);
  const extMatch = fileName.match(/(\.[a-z0-9]{1,8})$/i);
  if (!ALLOWED_EVIDENCE_MIME_TYPES.includes(mime)) {
    return {
      valid: false,
      reason: 'unsupported_format',
      mimeType: mime,
      error: `Format berkas tidak didukung${extMatch ? ` (${extMatch[1]})` : ''}. Gunakan PDF, PNG, JPG, WEBP, atau tautan Google Drive.`,
    };
  }
  if (fileSize > MAX_EVIDENCE_FILE_BYTES) {
    const mbLabel = (fileSize / (1024 * 1024)).toLocaleString('id-ID', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return {
      valid: false,
      reason: 'oversize',
      mimeType: mime,
      fileSize,
      error: `Ukuran berkas (${mbLabel} MB) melebihi kapasitas maksimal 2 MB. Untuk dokumen berukuran besar yang tidak dapat dikompres, silakan gunakan opsi Tautan (Link) Dokumen.`,
    };
  }
  return {
    valid: true,
    reason: 'ok',
    mimeType: mime,
    fileName,
    fileSize,
    error: '',
  };
}

export function isServerStoredEvidence(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.fileId && String(ev.fileId).trim()) return true;
  if (typeof ev.fileUrl === 'string' && ev.fileUrl.trim().startsWith('/api/v1/evidence/file/')) return true;
  return false;
}

export function hasEvidenceBinary(ev) {
  if (!ev || typeof ev !== 'object') return false;
  return Boolean(
    isServerStoredEvidence(ev)
    || (typeof ev.dataUrl === 'string' && ev.dataUrl.trim())
    || (typeof ev.fileDataUrl === 'string' && ev.fileDataUrl.trim()),
  );
}

export function getEvidenceApiPath(ev) {
  if (!ev || typeof ev !== 'object') return '';
  if (typeof ev.fileUrl === 'string' && ev.fileUrl.trim().startsWith('/api/v1/evidence/file/')) {
    return ev.fileUrl.trim();
  }
  if (ev.fileId && String(ev.fileId).trim()) {
    return `/api/v1/evidence/file/${encodeURIComponent(String(ev.fileId).trim())}`;
  }
  return '';
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca berkas dari perangkat.'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBlob(dataUrl, fallbackMime = 'application/octet-stream') {
  const parts = String(dataUrl || '').split(',');
  if (parts.length < 2) return null;
  const mimeMatch = parts[0].match(/^data:([^;]+);base64/i);
  const mime = mimeMatch?.[1] || fallbackMime;
  const binary = window.atob(parts[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

function triggerClientBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'bukti-kpi';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Mengunggah berkas biner (File atau objek { fileName, mimeType, fileSize, dataUrl }) ke penyimpanan privat server.
 * Bila server menolak karena keamanan (400/403/413/503), error langsung dilempar ke pengguna.
 * Fallback lokal hanya aktif apabila token sesi tidak ada atau server sedang luring total.
 */
export async function uploadEvidenceFileToServer(fileOrPayload, context = {}) {
  let fileName = '';
  let mimeType = '';
  let fileSize = 0;
  let dataUrl = '';

  if (typeof File !== 'undefined' && fileOrPayload instanceof File) {
    fileName = fileOrPayload.name;
    mimeType = normalizeEvidenceMimeType(fileOrPayload.name, fileOrPayload.type);
    fileSize = fileOrPayload.size;
    if (!ALLOWED_EVIDENCE_MIME_TYPES.includes(mimeType)) {
      throw new Error('Format berkas wajib berupa PDF, PNG, JPG, atau WEBP.');
    }
    if (fileSize <= 0 || fileSize > MAX_EVIDENCE_FILE_BYTES) {
      throw new Error('Ukuran berkas melebihi kapasitas maksimal 2 MB. Untuk dokumen besar yang tidak dapat dikompres, gunakan opsi Tautan (Link) Dokumen.');
    }
    const rawUrl = await readFileAsDataUrl(fileOrPayload);
    dataUrl = rawUrl.replace(/^data:[^;,\s]*;base64,/i, `data:${mimeType};base64,`);
  } else if (fileOrPayload && typeof fileOrPayload === 'object') {
    if (fileOrPayload.fileId && fileOrPayload.fileUrl) {
      return {
        ...fileOrPayload,
        storageMode: 'server-file',
        dataUrl: '',
      };
    }
    if (typeof File !== 'undefined' && fileOrPayload.rawFile instanceof File && !fileOrPayload.dataUrl) {
      return uploadEvidenceFileToServer(fileOrPayload.rawFile, context);
    }
    fileName = String(fileOrPayload.fileName || '').trim();
    mimeType = normalizeEvidenceMimeType(fileName, fileOrPayload.mimeType);
    const rawUrl = String(fileOrPayload.dataUrl || '').trim();
    dataUrl = rawUrl ? rawUrl.replace(/^data:[^;,\s]*;base64,/i, `data:${mimeType};base64,`) : '';
    fileSize = Number(fileOrPayload.fileSize) || Math.round((dataUrl.length * 3) / 4);
    if (!fileName || !dataUrl) {
      throw new Error('Berkas bukti wajib dipilih.');
    }
    if (!ALLOWED_EVIDENCE_MIME_TYPES.includes(mimeType)) {
      throw new Error('Format berkas wajib berupa PDF, PNG, JPG, atau WEBP.');
    }
    if (fileSize <= 0 || fileSize > MAX_EVIDENCE_FILE_BYTES) {
      throw new Error('Ukuran berkas melebihi kapasitas maksimal 2 MB. Untuk dokumen besar yang tidak dapat dikompres, gunakan opsi Tautan (Link) Dokumen.');
    }
  } else {
    throw new Error('Berkas bukti belum dipilih.');
  }

  const token = readTabAccessToken();
  if (!token) {
    return {
      fileName,
      mimeType,
      fileSize,
      dataUrl,
      storageMode: 'local-inline',
    };
  }

  const doUpload = () => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(25000)
      : undefined;
    return fetch(apiUrl('/api/v1/evidence/upload'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Tab-Isolated': '1',
      },
      body: JSON.stringify({
        dataUrl,
        fileName,
        period: String(context.period || '2026'),
        unitCode: String(context.unitCode || ''),
        ownerEmail: String(context.ownerEmail || ''),
        indicatorId: String(context.indicatorId || 'UMUM'),
      }),
      ...(signal ? { signal } : {}),
    });
  };

  let res;
  try {
    res = await doUpload();
  } catch {
    try {
      await new Promise((r) => setTimeout(r, 400));
      res = await doUpload();
    } catch {
      throw new Error('Gagal terhubung ke server saat mengunggah berkas bukti. Periksa koneksi jaringan lalu coba simpan ulang.');
    }
  }

  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }

  if (res.ok && json?.ok && json.file?.fileId) {
    return {
      fileId: json.file.fileId,
      fileUrl: json.file.fileUrl || `/api/v1/evidence/file/${json.file.fileId}`,
      folderPath: json.file.folderPath || '',
      sha256: json.file.sha256 || '',
      fileName: json.file.fileName || fileName,
      mimeType: json.file.mimeType || mimeType,
      fileSize: json.file.fileSize || fileSize,
      storageMode: 'server-file',
      dataUrl: '',
    };
  }

  if (res.status >= 400 && res.status < 500) {
    throw new Error(json?.error || 'Unggahan berkas bukti ditolak oleh validasi keamanan server.');
  }
  if (res.status === 503) {
    throw new Error(
      json?.error
      || (json?.maintenanceMode
        ? 'Sistem sedang dalam Mode Pemeliharaan.'
        : 'Penyimpanan server sedang sibuk menyinkronkan data. Silakan coba kembali beberapa detik lagi.'),
    );
  }

  throw new Error(json?.error || 'Gagal menyimpan berkas bukti ke server.');
}

/**
 * Mengambil URL pratinjau aman (Blob URL) untuk berkas bukti privat dari server atau dataUrl lokal.
 */
export async function resolveProtectedEvidenceBlobUrl(ev, signal = undefined) {
  if (!ev || typeof ev !== 'object') {
    return { url: '', mimeType: '', isBlob: false, revoke: () => {} };
  }

  if (isServerStoredEvidence(ev)) {
    const apiPath = getEvidenceApiPath(ev);
    const token = readTabAccessToken();
    const timeoutController = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) {
        timeoutController.abort();
      } else {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timeoutId = typeof window !== 'undefined'
      ? window.setTimeout(() => {
          timedOut = true;
          timeoutController.abort();
        }, 15000)
      : setTimeout(() => {
          timedOut = true;
          timeoutController.abort();
        }, 15000);
    let res;
    try {
      res = await fetch(apiUrl(apiPath), {
        method: 'GET',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Tab-Isolated': '1',
        },
        cache: 'no-store',
        signal: timeoutController.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new Error('Waktu muat berkas bukti dari server habis (15 detik). Silakan coba lagi atau gunakan tombol Unduh Berkas.');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
    if (!res.ok) {
      let errMsg = `Gagal memuat berkas bukti dari server (HTTP ${res.status}).`;
      try {
        const errJson = await res.json();
        if (errJson?.error) errMsg = errJson.error;
      } catch {
        // Abaikan bila bukan JSON
      }
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    return {
      url: blobUrl,
      mimeType: blob.type || ev.mimeType || 'application/octet-stream',
      isBlob: true,
      revoke: () => URL.revokeObjectURL(blobUrl),
    };
  }

  const rawData = String(ev.dataUrl || '').trim();
  if (rawData) {
    if (/^data:application\/pdf;base64,/i.test(rawData)) {
      const blob = dataUrlToBlob(rawData, 'application/pdf');
      if (blob) {
        const blobUrl = URL.createObjectURL(blob);
        return {
          url: blobUrl,
          mimeType: 'application/pdf',
          isBlob: true,
          revoke: () => URL.revokeObjectURL(blobUrl),
        };
      }
      return { url: '', mimeType: '', isBlob: false, revoke: () => {} };
    }
    const imgMatch = rawData.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,/i);
    if (imgMatch) {
      return {
        url: rawData,
        mimeType: imgMatch[1].toLowerCase(),
        isBlob: false,
        revoke: () => {},
      };
    }
    return { url: '', mimeType: '', isBlob: false, revoke: () => {} };
  }

  return { url: '', mimeType: '', isBlob: false, revoke: () => {} };
}

/**
 * Mengunduh berkas bukti secara aman (via Bearer token untuk berkas server, atau lokal untuk dataUrl/tautan eksternal).
 */
export async function downloadProtectedEvidenceFile(ev, customFilename = '') {
  if (!ev || typeof ev !== 'object') {
    throw new Error('Data bukti tidak ditemukan.');
  }

  const targetName = customFilename || ev.fileName || `${ev.label || 'bukti-kpi'}.pdf`;

  if (isServerStoredEvidence(ev)) {
    const apiPath = getEvidenceApiPath(ev);
    const sep = apiPath.includes('?') ? '&' : '?';
    const token = readTabAccessToken();
    const res = await fetch(apiUrl(`${apiPath}${sep}download=1`), {
      method: 'GET',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tab-Isolated': '1',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      let errMsg = `Gagal mengunduh berkas bukti dari server (HTTP ${res.status}).`;
      try {
        const errJson = await res.json();
        if (errJson?.error) errMsg = errJson.error;
      } catch {
        // Abaikan bila bukan JSON
      }
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    triggerClientBlobDownload(blob, targetName);
    return true;
  }

  const rawData = String(ev.dataUrl || '').trim();
  if (rawData) {
    if (!/^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(rawData)) {
      throw new Error('Format berkas bukti tidak didukung atau tidak valid untuk diunduh.');
    }
    const blob = dataUrlToBlob(rawData, ev.mimeType || 'application/octet-stream');
    if (!blob) {
      throw new Error('Berkas bukti tidak dapat dibaca sebagai dokumen biner valid.');
    }
    triggerClientBlobDownload(blob, targetName);
    return true;
  }

  if (ev.url && /^https?:\/\//i.test(String(ev.url).trim())) {
    window.open(String(ev.url).trim(), '_blank', 'noopener,noreferrer');
    return true;
  }

  throw new Error(`Berkas "${ev.label || ev.fileName || 'Bukti'}" tidak tersedia untuk diunduh.`);
}

function sanitizeArchiveSegment(raw, fallback = 'berkas') {
  const text = String(raw || '').trim();
  let filtered = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const ch = text[i];
    filtered += (code < 32 || '<>:"/\\|?*'.includes(ch)) ? '_' : ch;
  }
  const clean = filtered
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
  return clean || fallback;
}

export function escapeCsvCell(val) {
  const s = String(val ?? '');
  const trimmed = s.trimStart();
  const needsEscape = /^[\t\r\n]/.test(s)
    || /^[=+@]/.test(trimmed)
    || (trimmed.startsWith('-') && trimmed !== '-' && !/^-\d+(?:[.,]\d+)?%?$/.test(trimmed.trim()));
  const safe = needsEscape ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function decodeDataUrlToBytes(dataUrl) {
  const raw = String(dataUrl || '');
  const commaIdx = raw.indexOf(',');
  if (commaIdx === -1) return null;
  const meta = raw.slice(0, commaIdx);
  const body = raw.slice(commaIdx + 1);
  if (meta.includes(';base64')) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(body));
}

/**
 * Mengunduh seluruh berkas bukti fisik dalam satu arsip ZIP tunggal (.zip) beserta MANIFEST_EVIDEN.csv.
 * Strategi hibrida: coba endpoint server /api/v1/evidence/archive terlebih dahulu, lalu otomatis fallback
 * merakit ZIP di browser jika melampaui batas respons serverless (HTTP 413) atau terdapat berkas inline lokal.
 */
export async function downloadEvidenceBundleAsZip({
  files = [],
  allEvidence = [],
  formId = '',
  period = '2026',
  scopeLabel = 'KPI-ITPLN',
  filters = {},
  onProgress = null,
} = {}) {
  const downloadable = Array.isArray(files) ? files.filter(Boolean) : [];
  if (downloadable.length === 0) {
    throw new Error('Tidak ada berkas fisik (PDF/gambar) yang tersedia untuk dikemas ke arsip ZIP.');
  }

  const periodClean = sanitizeArchiveSegment(period, '2026');
  const scopeClean = sanitizeArchiveSegment(scopeLabel, 'KPI-ITPLN');
  const stamp = new Date().toISOString().slice(0, 10);
  const defaultArchiveName = `Eviden-${scopeClean}-${periodClean}-${stamp}.zip`;
  const token = readTabAccessToken();
  const allServerFiles = downloadable.every((ev) => isServerStoredEvidence(ev));
  const estimatedBytes = downloadable.reduce((acc, ev) => acc + (Number(ev?.fileSize) || 0), 0);
  const canTryServerArchive = Boolean(
    token
    && allServerFiles
    && !filters?.forceClientZip
    && (estimatedBytes === 0 || estimatedBytes <= 3.5 * 1024 * 1024),
  );

  if (canTryServerArchive && typeof fetch === 'function') {
    try {
      onProgress?.({ phase: 'server', completed: 0, total: downloadable.length, label: 'Menyiapkan arsip ZIP di server...' });
      const params = new URLSearchParams();
      if (formId) params.set('formId', String(formId));
      if (period) params.set('period', String(period));
      if (filters?.unitEmail && filters.unitEmail !== 'ALL') params.set('unitEmail', String(filters.unitEmail));
      if (filters?.picCode && filters.picCode !== 'ALL') params.set('picCode', String(filters.picCode));
      if (filters?.status && filters.status !== 'ALL') params.set('status', String(filters.status));
      if (Array.isArray(filters?.indicatorIds) && filters.indicatorIds.length > 0) {
        params.set('indicatorIds', filters.indicatorIds.join(','));
      }
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(25000)
        : undefined;
      const res = await fetch(apiUrl(`/api/v1/evidence/archive?${params.toString()}`), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Tab-Isolated': '1',
        },
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.includes('application/zip')) {
        const blob = await res.blob();
        const disp = res.headers.get('content-disposition') || '';
        const fnMatch = disp.match(/filename="?([^"]+)"?/i);
        const filename = fnMatch?.[1] || defaultArchiveName;
        const countHeader = Number(res.headers.get('x-archive-file-count')) || downloadable.length;
        triggerClientBlobDownload(blob, filename);
        onProgress?.({ phase: 'done', completed: countHeader, total: countHeader, label: 'Arsip ZIP berhasil diunduh.' });
        return { ok: true, mode: 'server-zip', fileCount: countHeader, filename };
      }
      if (res.status !== 413 && contentType.includes('application/json')) {
        const errJson = await res.json().catch(() => ({}));
        if (!errJson?.fallbackClientZip && res.status === 403) {
          throw new Error(errJson?.error || 'Anda tidak berwenang mengunduh arsip eviden ini.');
        }
      }
    } catch (err) {
      if (err?.message && err.message.includes('tidak berwenang')) {
        throw err;
      }
    }
  }

  const zipEntries = [];
  const manifestList = Array.isArray(allEvidence) && allEvidence.length > 0 ? allEvidence : downloadable;
  const pathByEvId = new Map();
  let completed = 0;
  let failedCount = 0;
  let cursor = 0;
  const CONCURRENCY = 4;

  const fetchOneFile = async (ev) => {
    const unitSeg = sanitizeArchiveSegment(
      (Array.isArray(ev.picCodes) && ev.picCodes[0])
      || ev.ownerUnit
      || ev.owner?.split?.('@')?.[0]
      || 'UNIT',
      'UNIT',
    );
    const indSeg = sanitizeArchiveSegment(String(ev.indicatorCode || ev.indicatorId || 'KPI').replace(/\./g, '_'), 'KPI');
    const baseName = sanitizeArchiveSegment(ev.fileName || ev.label || 'dokumen-bukti', 'dokumen-bukti');
    const entryPath = sanitizeZipEntryPath(`${periodClean}/${unitSeg}/${indSeg}_${baseName}`);

    if (isServerStoredEvidence(ev)) {
      const apiPath = getEvidenceApiPath(ev);
      const sep = apiPath.includes('?') ? '&' : '?';
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(20000)
        : undefined;
      const res = await fetch(apiUrl(`${apiPath}${sep}download=1`), {
        method: 'GET',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Tab-Isolated': '1',
        },
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      return { name: entryPath, data: new Uint8Array(buf), compress: false };
    }

    const rawData = String(ev.dataUrl || ev.fileDataUrl || '').trim();
    if (rawData) {
      const bytes = decodeDataUrlToBytes(rawData);
      if (bytes && bytes.length > 0) {
        return { name: entryPath, data: bytes, compress: false };
      }
    }
    throw new Error('Sumber berkas tidak tersedia');
  };

  onProgress?.({
    phase: 'client',
    completed: 0,
    total: downloadable.length,
    label: `Mengemas berkas 0/${downloadable.length} ke arsip ZIP...`,
  });

  const worker = async () => {
    while (cursor < downloadable.length) {
      const idx = cursor;
      cursor += 1;
      const ev = downloadable[idx];
      try {
        const entry = await fetchOneFile(ev);
        zipEntries.push(entry);
        if (ev.id) pathByEvId.set(ev.id, entry.name);
      } catch {
        failedCount += 1;
        if (ev.id) pathByEvId.set(ev.id, 'GAGAL_MUAT_BERKAS');
      } finally {
        completed += 1;
        onProgress?.({
          phase: 'client',
          completed,
          total: downloadable.length,
          label: `Mengemas berkas ${completed}/${downloadable.length} ke arsip ZIP...`,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, downloadable.length) }, () => worker()));

  if (zipEntries.length === 0) {
    throw new Error('Tidak ada berkas fisik yang berhasil dimuat untuk dikemas ke arsip ZIP.');
  }

  const manifestRows = [
    ['No', 'Kode Indikator', 'Unit Kerja', 'Pengunggah', 'Nama Bukti', 'Jenis', 'Status Admin', 'SHA-256', 'Lokasi di ZIP / Tautan'].map(escapeCsvCell).join(','),
    ...manifestList.map((ev, idx) => [
      idx + 1,
      ev.indicatorCode || ev.indicatorId || '-',
      ev.ownerUnit || '-',
      ev.owner || '-',
      ev.label || ev.fileName || '-',
      (ev.fileId || ev.dataUrl || ev.fileDataUrl) ? 'Berkas' : 'Tautan',
      ev.status || 'PENDING',
      ev.sha256 || '-',
      (ev.fileId || ev.dataUrl || ev.fileDataUrl)
        ? (pathByEvId.get(ev.id) || '-')
        : (ev.url || '-'),
    ].map(escapeCsvCell).join(',')),
  ];

  zipEntries.unshift({
    name: sanitizeZipEntryPath(`${periodClean}/MANIFEST_EVIDEN.csv`),
    data: new TextEncoder().encode(`\ufeff${manifestRows.join('\r\n')}`),
    compress: false,
  });

  const zipBytes = buildZipBytes(zipEntries, { defaultCompress: false });
  const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
  triggerClientBlobDownload(zipBlob, defaultArchiveName);
  onProgress?.({
    phase: 'done',
    completed: zipEntries.length - 1,
    total: downloadable.length,
    label: 'Arsip ZIP berhasil diunduh.',
  });
  return {
    ok: true,
    mode: 'client-zip',
    fileCount: zipEntries.length - 1,
    failedCount,
    filename: defaultArchiveName,
  };
}
