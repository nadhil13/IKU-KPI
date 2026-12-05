/**
 * Pembaca versi build frontend (dist/version.json) secara dinamis untuk
 * mendeteksi pembaruan web dan memicu pembaruan otomatis PWA secara realtime.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERSION_JSON_PATH = path.resolve(__dirname, '../../../dist/version.json');
const FALLBACK_BOOT_ID = `srv-${Date.now().toString(36)}`;
const FALLBACK_BOOT_AT = new Date().toISOString();

let cachedMtimeMs = -1;
let cachedVersion = {
  buildId: FALLBACK_BOOT_ID,
  builtAt: FALLBACK_BOOT_AT,
  source: 'runtime-fallback',
};

export function getAppVersionInfo() {
  try {
    if (!fs.existsSync(VERSION_JSON_PATH)) {
      return cachedVersion;
    }
    const stat = fs.statSync(VERSION_JSON_PATH);
    if (stat.mtimeMs !== cachedMtimeMs) {
      const raw = fs.readFileSync(VERSION_JSON_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.buildId === 'string' && parsed.buildId.trim()) {
        cachedMtimeMs = stat.mtimeMs;
        cachedVersion = {
          buildId: parsed.buildId.trim(),
          builtAt: String(parsed.builtAt || new Date(stat.mtimeMs).toISOString()),
          source: 'dist-version-json',
        };
      }
    }
  } catch {
    // Kembalikan versi terakhir yang berhasil terbaca bila berkas sedang ditulis saat build
  }
  return cachedVersion;
}
