/**
 * Klien Pengelolaan Berkas Bukti Dukung (Evidence) Privat Terstruktur PERFORMA ITPLN.
 *
 * Fitur:
 * - Mengunggah berkas PDF/PNG/JPG/WEBP (maks. 5 MB) ke endpoint /api/v1/evidence/upload
 *   agar tersimpan terstruktur di server: uploads/<periode>/<UNIT>/<INDIKATOR>/<tanggal>_<id>_<nama>.<ext>
 * - Membuka pratinjau & mengunduh berkas privat memakai token sesi Authorization: Bearer (tanpa token di URL)
 * - Fallback kompatibel penuh untuk berkas inline Base64 legacy atau mode luring (tanpa melewati blokir keamanan server).
 */
import { readTabAccessToken } from './sessionIsolation.js';
import { apiUrl } from './apiConfig.js';

export const MAX_EVIDENCE_FILE_BYTES = 5 * 1024 * 1024;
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
      error: `Ukuran berkas (${mbLabel} MB) melebihi batas maksimum 5 MB. Gunakan opsi Tautan Google Drive.`,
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
      throw new Error('Ukuran berkas melebihi 5 MB. Gunakan opsi Tautan Google Drive untuk dokumen besar.');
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
      throw new Error('Ukuran berkas melebihi 5 MB. Gunakan opsi Tautan Google Drive untuk dokumen besar.');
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

  const doUpload = () => fetch(apiUrl('/api/v1/evidence/upload'), {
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
  });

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
    throw new Error(json?.error || 'Sistem sedang dalam pemeliharaan.');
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

  const rawData = String(ev.dataUrl || ev.fileDataUrl || '').trim();
  if (rawData) {
    const isPdf = ev.mimeType === 'application/pdf' || /^data:application\/pdf/i.test(rawData) || /\.pdf$/i.test(ev.fileName || '');
    if (isPdf && /^data:application\/pdf;base64,/i.test(rawData)) {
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
    }
    return {
      url: rawData,
      mimeType: ev.mimeType || '',
      isBlob: false,
      revoke: () => {},
    };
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

  const rawData = String(ev.dataUrl || ev.fileDataUrl || '').trim();
  if (rawData) {
    const blob = rawData.startsWith('data:') ? dataUrlToBlob(rawData, ev.mimeType || 'application/octet-stream') : null;
    if (blob) {
      triggerClientBlobDownload(blob, targetName);
      return true;
    }
    const a = document.createElement('a');
    a.href = rawData;
    a.download = targetName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  }

  if (ev.url && /^https?:\/\//i.test(String(ev.url).trim())) {
    window.open(String(ev.url).trim(), '_blank', 'noopener,noreferrer');
    return true;
  }

  throw new Error(`Berkas "${ev.label || ev.fileName || 'Bukti'}" tidak tersedia untuk diunduh.`);
}
