/**
 * Konfigurasi alamat dasar API backend PERFORMA ITPLN.
 * Mendukung mode monolitik (frontend + backend satu origin, default kosong)
 * maupun mode Alpha/Beta terpisah melalui variabel Vite `VITE_API_BASE_URL`.
 */
const RAW_API_BASE = (
  typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env.VITE_API_BASE_URL === 'string'
    ? import.meta.env.VITE_API_BASE_URL
    : ''
).trim().replace(/\/+$/, '');

export function getApiBaseUrl() {
  return RAW_API_BASE;
}

export function isSplitBackendMode() {
  return Boolean(RAW_API_BASE);
}

export function apiUrl(pathname = '') {
  const normalizedPath = String(pathname || '').startsWith('/')
    ? String(pathname)
    : `/${String(pathname || '')}`;
  return RAW_API_BASE ? `${RAW_API_BASE}${normalizedPath}` : normalizedPath;
}
