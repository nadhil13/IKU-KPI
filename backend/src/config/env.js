/**
 * Pemuat variabel lingkungan (.env dan backend/.env) tanpa dependensi eksternal.
 * Variabel yang sudah disetel di OS/server cloud (Railway, Render, VPS, Vercel) tidak pernah ditimpa.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const CANDIDATE_ENV_FILES = [
  path.join(PROJECT_ROOT, '.env'),
  path.join(PROJECT_ROOT, 'backend', '.env'),
];

let envLoaded = false;

function parseEnvContent(rawText) {
  const result = {};
  const lines = String(rawText || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function loadBackendEnv() {
  if (envLoaded) return;
  envLoaded = true;
  for (const envPath of CANDIDATE_ENV_FILES) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const parsed = parseEnvContent(fs.readFileSync(envPath, 'utf8'));
      for (const [key, value] of Object.entries(parsed)) {
        if (process.env[key] === undefined || process.env[key] === '') {
          process.env[key] = value;
        }
      }
    } catch {
      // Abaikan apabila berkas .env tidak dapat dibaca
    }
  }
}

loadBackendEnv();
