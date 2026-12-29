/**
 * Penyimpanan Berkas Bukti Dukung (Evidence) Privat Terstruktur & Tahan Manipulasi.
 *
 * Struktur folder disk otomatis:
 *   <UPLOADS_ROOT>/<periode>/<UNIT_CODE>/<INDICATOR_ID>/<YYYYMMDD>_<shortId>_<safeName>.<ext>
 *
 * Lapisan keamanan (Defense-in-Depth):
 * 1. Inspeksi Magic Bytes biner murni (%PDF-, PNG, JPEG, WEBP) - menolak ekstensi/MIME palsu & HTML/SVG/JS.
 * 2. Sanitasi ketat setiap segmen jalur + validasi path.resolve() anti Path Traversal.
 * 3. Integritas berkas dengan hash SHA-256 diverifikasi saat simpan maupun unduh.
 * 4. Tautan klik langsung pada ekspor PDF & Excel dilindungi tanda tangan HMAC-SHA256 (timingSafeEqual + expiry).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { computeSha256, signHmacHex, verifyHmacHex, isTrustedOrigin } from '../config/security.js';
import {
  insertEvidenceFileRecord,
  getEvidenceFileById,
  appendAuditLog,
} from './database.js';
import {
  isRemotePersistenceEnabled,
  saveEvidenceBlobToRemote,
  fetchEvidenceBlobFromRemote,
} from './remotePersistence.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOADS_ROOT = path.resolve(__dirname, '../../storage/app/private/uploads');
export const MAX_EVIDENCE_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB per berkas biner

const ALLOWED_MAGIC_SPECS = Object.freeze([
  { mime: 'application/pdf', ext: 'pdf' },
  { mime: 'image/png', ext: 'png' },
  { mime: 'image/jpeg', ext: 'jpg' },
  { mime: 'image/webp', ext: 'webp' },
]);

export function getUploadsRootDir() {
  const configured = String(process.env.PERFORMA_UPLOADS_DIR || '').trim();
  if (configured) {
    return path.resolve(configured);
  }
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), 'performa_itpln_uploads');
  }
  return DEFAULT_UPLOADS_ROOT;
}

export function sanitizeFolderSegment(raw, fallback = 'UMUM', { uppercase = false, maxLen = 40 } = {}) {
  let clean = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\\/]+/g, '-')
    .replace(/\.\.+/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen);
  if (!clean || clean === '.' || clean === '..') {
    clean = fallback;
  }
  return uppercase ? clean.toUpperCase() : clean;
}

function sanitizeBaseFileName(rawName) {
  const withoutDirs = String(rawName || 'dokumen-bukti').split(/[\\/]/).pop() || 'dokumen-bukti';
  const withoutExt = withoutDirs.replace(/\.[^.]+$/, '');
  return sanitizeFolderSegment(withoutExt, 'dokumen-bukti', { uppercase: false, maxLen: 48 }).toLowerCase();
}

export function detectBinaryFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return null;
  }
  // PDF: %PDF- (25 50 44 46 2D)
  if (
    buffer[0] === 0x25
    && buffer[1] === 0x50
    && buffer[2] === 0x44
    && buffer[3] === 0x46
    && buffer[4] === 0x2d
  ) {
    return ALLOWED_MAGIC_SPECS[0];
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return ALLOWED_MAGIC_SPECS[1];
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return ALLOWED_MAGIC_SPECS[2];
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12
    && buffer[0] === 0x52
    && buffer[1] === 0x49
    && buffer[2] === 0x46
    && buffer[3] === 0x46
    && buffer[8] === 0x57
    && buffer[9] === 0x45
    && buffer[10] === 0x42
    && buffer[11] === 0x50
  ) {
    return ALLOWED_MAGIC_SPECS[3];
  }
  return null;
}

export function decodeBase64DataUrl(rawDataUrl) {
  const raw = String(rawDataUrl || '').trim();
  const match = raw.match(/^data:([^;,\s]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return null;
  }
  const declaredMime = match[1].toLowerCase();
  const b64Clean = match[2].replace(/\s+/g, '');
  if (!b64Clean) return null;
  const approxBytes = Math.ceil((b64Clean.length * 3) / 4);
  if (approxBytes > MAX_EVIDENCE_UPLOAD_BYTES + 4096) {
    throw Object.assign(
      new Error('Ukuran berkas melebihi kapasitas maksimal 2 MB. Untuk dokumen besar yang tidak dapat dikompres, gunakan opsi Tautan (Link) Dokumen.'),
      { status: 413 },
    );
  }
  const buffer = Buffer.from(b64Clean, 'base64');
  return { declaredMime, buffer };
}

export function resolveSafeUploadPath(relativePath, customRoot = null) {
  const rootDir = path.resolve(customRoot || getUploadsRootDir());
  const normalizedRel = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.includes('\0')) {
    throw Object.assign(new Error('Jalur berkas ditolak demi keamanan.'), { status: 403 });
  }
  const resolved = path.resolve(rootDir, normalizedRel);
  if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
    throw Object.assign(new Error('Pelanggaran batas direktori penyimpanan ditolak.'), { status: 403 });
  }
  return { rootDir, resolved, normalizedRel };
}

export function saveEvidenceBinaryToDisk({
  dataUrl = '',
  buffer: rawBuffer = null,
  fileName = 'bukti.pdf',
  period = '2026',
  unitCode = 'UNIT',
  ownerEmail = '',
  indicatorId = 'UMUM',
  uploadedBy = 'system',
  ip = '127.0.0.1',
  customRoot = null,
} = {}) {
  let fileBuffer = Buffer.isBuffer(rawBuffer) ? rawBuffer : null;
  if (!fileBuffer && dataUrl) {
    const decoded = decodeBase64DataUrl(dataUrl);
    if (!decoded) {
      throw Object.assign(new Error('Format data unggahan berkas tidak valid.'), { status: 400 });
    }
    fileBuffer = decoded.buffer;
  }

  if (!fileBuffer || fileBuffer.length === 0) {
    throw Object.assign(new Error('Isi berkas kosong dan tidak dapat disimpan.'), { status: 400 });
  }
  if (fileBuffer.length > MAX_EVIDENCE_UPLOAD_BYTES) {
    const mbLabel = (fileBuffer.length / (1024 * 1024)).toLocaleString('id-ID', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    throw Object.assign(
      new Error(`Ukuran berkas (${mbLabel} MB) melebihi kapasitas maksimal 2 MB. Untuk berkas berukuran besar yang tidak dapat dikompres, gunakan opsi Tautan (Link) Dokumen.`),
      { status: 413 },
    );
  }

  const detected = detectBinaryFileType(fileBuffer);
  if (!detected) {
    appendAuditLog(
      'SECURITY_VIOLATION',
      `Penolakan berkas dengan magic-bytes ilegal (${String(fileName || '').slice(0, 80)}) oleh ${uploadedBy}`,
      uploadedBy,
      ip,
    );
    throw Object.assign(
      new Error('Berkas ditolak: isi biner bukan dokumen PDF, PNG, JPG, atau WEBP yang sah.'),
      { status: 400 },
    );
  }

  const cleanPeriod = sanitizeFolderSegment(period, '2026', { uppercase: false, maxLen: 24 });
  const cleanUnit = sanitizeFolderSegment(unitCode, 'UNIT', { uppercase: true, maxLen: 24 });
  const cleanIndicator = sanitizeFolderSegment(indicatorId, 'UMUM', { uppercase: false, maxLen: 32 });
  const baseName = sanitizeBaseFileName(fileName);
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomHex = crypto.randomBytes(16).toString('hex');
  const fileId = `evf_${randomHex}`;
  const shortTag = randomHex.slice(0, 8);
  const safeFileName = `${dateStamp}_${shortTag}_${baseName}.${detected.ext}`;
  const folderPath = `${cleanPeriod}/${cleanUnit}/${cleanIndicator}`;
  const relativePath = `${folderPath}/${safeFileName}`;

  const { resolved } = resolveSafeUploadPath(relativePath, customRoot);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, fileBuffer, { mode: 0o600 });

  const sha256Hash = computeSha256(fileBuffer);
  const uploadedAt = new Date().toISOString();
  const cleanOriginalName = String(fileName || safeFileName).split(/[\\/]/).pop().slice(0, 180) || safeFileName;

  const record = insertEvidenceFileRecord({
    fileId,
    period: cleanPeriod,
    unitCode: cleanUnit,
    ownerEmail: String(ownerEmail || uploadedBy || '').trim().toLowerCase(),
    indicatorId: cleanIndicator,
    originalName: cleanOriginalName,
    safeName: safeFileName,
    relativePath,
    mimeType: detected.mime,
    fileSize: fileBuffer.length,
    sha256Hash,
    uploadedBy: String(uploadedBy || ownerEmail || 'system').trim().toLowerCase(),
    uploadedAt,
  });

  appendAuditLog(
    'EVIDENCE_FILE_UPLOADED',
    `Berkas ${cleanOriginalName} (${detected.mime}, ${fileBuffer.length} B) disimpan di ${folderPath} [${fileId}]`,
    uploadedBy,
    ip,
  );

  return {
    ...record,
    folderPath,
    fileUrl: `/api/v1/evidence/file/${fileId}`,
    _buffer: fileBuffer,
  };
}

export async function syncEvidenceFileToRemote(savedRecord) {
  if (!savedRecord?.fileId || !Buffer.isBuffer(savedRecord._buffer)) return false;
  if (!isRemotePersistenceEnabled()) return false;
  const res = await saveEvidenceBlobToRemote(savedRecord.fileId, savedRecord._buffer, savedRecord.sha256Hash);
  return Boolean(res?.saved);
}

export async function readEvidenceBinaryWithRemoteFallback(fileId, customRoot = null) {
  const local = readEvidenceBinaryFromDisk(fileId, customRoot);
  if (local) return local;
  if (!isRemotePersistenceEnabled()) return null;
  if (!fileId || !/^evf_[a-f0-9]{16,64}$/i.test(String(fileId))) return null;
  const record = getEvidenceFileById(String(fileId));
  if (!record || record.deletedAt) return null;
  const remoteBuf = await fetchEvidenceBlobFromRemote(record.fileId);
  if (!remoteBuf || !Buffer.isBuffer(remoteBuf)) return null;
  const actualHash = computeSha256(remoteBuf);
  if (record.sha256Hash && actualHash !== record.sha256Hash) {
    throw Object.assign(
      new Error('Integritas SHA-256 berkas bukti jarak jauh tidak cocok. Akses diblokir demi keamanan.'),
      { status: 409, integrityMismatch: true },
    );
  }
  try {
    const { resolved } = resolveSafeUploadPath(record.relativePath, customRoot);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, remoteBuf, { mode: 0o600 });
  } catch {
    // Tetap sajikan dari buffer memori bila cache /tmp lokal penuh
  }
  return { record, buffer: remoteBuf };
}

export function readEvidenceBinaryFromDisk(fileId, customRoot = null) {
  if (!fileId || !/^evf_[a-f0-9]{16,64}$/i.test(String(fileId))) {
    return null;
  }
  const record = getEvidenceFileById(String(fileId));
  if (!record || record.deletedAt) {
    return null;
  }
  const { resolved } = resolveSafeUploadPath(record.relativePath, customRoot);
  if (!fs.existsSync(resolved)) {
    return null;
  }
  const buffer = fs.readFileSync(resolved);
  const actualHash = computeSha256(buffer);
  if (record.sha256Hash && actualHash !== record.sha256Hash) {
    throw Object.assign(
      new Error('Integritas SHA-256 berkas bukti tidak cocok. Akses diblokir demi keamanan.'),
      { status: 409, integrityMismatch: true },
    );
  }
  return { record, buffer };
}

export function deleteEvidenceFilesFromDisk(records = [], customRoot = null) {
  let deleted = 0;
  for (const rec of Array.isArray(records) ? records : []) {
    const rel = String(rec?.relativePath || '').trim();
    if (!rel) continue;
    try {
      const { resolved } = resolveSafeUploadPath(rel, customRoot);
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
        deleted += 1;
      }
    } catch {
      // Abaikan jika berkas fisik tidak tersedia pada disk lokal
    }
  }
  return deleted;
}

export function resolvePublicOrigin(req) {
  const configured = String(process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  const trustProxy = process.env.TRUST_PROXY === '1' || Boolean(process.env.VERCEL);
  const reqHostRaw = String(req?.headers?.host || 'localhost:8000').split(',')[0].trim();
  const safeReqHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(reqHostRaw) ? reqHostRaw : 'localhost:8000';
  const isLocalReqHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(safeReqHost);
  const defaultProto = req?.socket?.encrypted || (!isLocalReqHost && Boolean(process.env.VERCEL))
    ? 'https'
    : (isLocalReqHost ? 'http' : 'https');

  if (trustProxy) {
    const fwdProtoRaw = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const fwdHostRaw = String(req?.headers?.['x-forwarded-host'] || '').split(',')[0].trim();
    if (fwdHostRaw && /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(fwdHostRaw)) {
      const fwdProto = fwdProtoRaw === 'https' || fwdProtoRaw === 'http' ? fwdProtoRaw : defaultProto;
      const candidate = `${fwdProto}://${fwdHostRaw}`;
      if (isTrustedOrigin(req, candidate)) {
        return candidate;
      }
    }
    const protoOnly = fwdProtoRaw === 'https' || fwdProtoRaw === 'http' ? fwdProtoRaw : defaultProto;
    return `${protoOnly}://${safeReqHost}`;
  }
  return `${defaultProto}://${safeReqHost}`;
}

export function buildSignedEvidenceUrl(origin, record, scope = 'report', ttlDaysOverride = null) {
  if (!record?.fileId || !record?.sha256Hash) return '';
  const envDays = Number(process.env.EVIDENCE_SIGNED_URL_TTL_DAYS);
  const days = Math.min(
    30,
    Math.max(1, Number(ttlDaysOverride) || (Number.isFinite(envDays) && envDays > 0 ? envDays : 7)),
  );
  const exp = Math.floor(Date.now() / 1000) + Math.floor(days * 86400);
  const cleanScope = sanitizeFolderSegment(scope, 'report', { maxLen: 24 }).toLowerCase();
  const sig = signHmacHex(`evfile|${record.fileId}|${exp}|${cleanScope}|${record.sha256Hash}`);
  const baseOrigin = String(origin || '').replace(/\/+$/, '');
  return `${baseOrigin}/api/v1/evidence/file/${encodeURIComponent(record.fileId)}?exp=${exp}&scope=${encodeURIComponent(cleanScope)}&sig=${sig}`;
}

export function verifySignedEvidenceQuery(record, urlObj) {
  if (!record?.fileId || !record?.sha256Hash || !urlObj?.searchParams) {
    return { valid: false, reason: 'missing_record' };
  }
  const sig = String(urlObj.searchParams.get('sig') || '').trim();
  const expRaw = String(urlObj.searchParams.get('exp') || '').trim();
  const scope = String(urlObj.searchParams.get('scope') || '').trim();
  if (!sig || !expRaw || !scope) {
    return { valid: false, reason: 'missing_params' };
  }
  const exp = Number(expRaw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(exp) || exp < nowSec) {
    return { valid: false, reason: 'expired' };
  }
  const payload = `evfile|${record.fileId}|${exp}|${scope}|${record.sha256Hash}`;
  const valid = verifyHmacHex(payload, sig);
  return valid ? { valid: true, scope, exp } : { valid: false, reason: 'invalid_signature' };
}
