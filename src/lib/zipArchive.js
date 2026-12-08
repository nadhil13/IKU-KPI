/**
 * Utilitas pembangun arsip ZIP standar (PKZIP 2.0) tanpa dependensi eksternal.
 * Berjalan identik di Node.js maupun browser menggunakan Uint8Array + DataView + TextEncoder.
 * - Mendukung metode STORE (0, tanpa kompresi, instan untuk berkas biner PDF/PNG/JPG/WEBP).
 * - Mendukung metode DEFLATE (8) apabila fungsi deflateFn (mis. zlib.deflateRawSync) disediakan.
 */

const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function computeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function stripInvalidFilenameChars(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const ch = str[i];
    if (code < 32 || '<>:"|?*'.includes(ch)) {
      out += '_';
    } else {
      out += ch;
    }
  }
  return out;
}

export function sanitizeZipEntryPath(rawPath, fallbackName = 'berkas') {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => stripInvalidFilenameChars(seg).replace(/_+/g, '_'))
    .filter(Boolean);
  if (normalized.length === 0) {
    return String(fallbackName || 'berkas').replace(/[^a-zA-Z0-9._-]+/g, '_');
  }
  return normalized.join('/');
}

function deduplicateZipPath(rawPath, usedPaths) {
  const clean = sanitizeZipEntryPath(rawPath);
  const lowerKey = clean.toLowerCase();
  if (!usedPaths.has(lowerKey)) {
    usedPaths.add(lowerKey);
    return clean;
  }
  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  let counter = 2;
  while (counter < 10000) {
    const candidate = `${dir}${stem} (${counter})${ext}`;
    if (!usedPaths.has(candidate.toLowerCase())) {
      usedPaths.add(candidate.toLowerCase());
      return candidate;
    }
    counter += 1;
  }
  const fallback = `${dir}${stem}_${Date.now()}${ext}`;
  usedPaths.add(fallback.toLowerCase());
  return fallback;
}

function toDosDateTime(dateInput) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime())
    ? dateInput
    : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return textEncoder.encode(String(data ?? ''));
}

/**
 * Membangun arsip ZIP dalam bentuk Uint8Array.
 * @param {Array<{ name: string, data: Uint8Array|ArrayBuffer|string, compress?: boolean, modifiedAt?: Date }>} entries
 * @param {{ deflateFn?: (raw: Uint8Array) => Uint8Array, defaultCompress?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function buildZipBytes(entries = [], options = {}) {
  const { deflateFn = null, defaultCompress = false } = options || {};
  const list = Array.isArray(entries) ? entries : [];
  const usedPaths = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of list) {
    if (!entry || !entry.name) continue;
    const safeName = deduplicateZipPath(entry.name, usedPaths);
    const nameBytes = textEncoder.encode(safeName);
    const rawBytes = toUint8Array(entry.data);
    const shouldCompress = Boolean(deflateFn) && (entry.compress !== undefined ? Boolean(entry.compress) : Boolean(defaultCompress));
    let payloadBytes = rawBytes;
    let method = 0;
    if (shouldCompress) {
      const compressed = toUint8Array(deflateFn(rawBytes));
      if (compressed.length < rawBytes.length || rawBytes.length === 0) {
        payloadBytes = compressed;
        method = 8;
      }
    }
    const checksum = computeCrc32(rawBytes);
    const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt);

    const localHeader = new Uint8Array(30);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payloadBytes.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localParts.push(localHeader, nameBytes, payloadBytes);

    const centralHeader = new Uint8Array(46);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payloadBytes.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralParts.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + payloadBytes.length;
  }

  const centralLength = centralParts.reduce((acc, part) => acc + part.length, 0);
  const entryCount = centralParts.length / 2;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entryCount, true);
  ev.setUint16(10, entryCount, true);
  ev.setUint32(12, centralLength, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralLength + eocd.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of localParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  output.set(eocd, cursor);
  return output;
}
