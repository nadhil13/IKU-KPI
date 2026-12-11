/**
 * Penyimpanan terisolasi per-tab (sessionStorage) untuk seluruh store tersinkronisasi
 * selama tab memiliki sesi backend aktif, dengan fallback transparan ke localStorage
 * pada halaman login (tanpa token), mode offline, maupun unit test Node.
 *
 * Tujuan: mencegah Tab 2 (mis. PIC unit) menimpa cache kerja Tab 1 (mis. Admin)
 * pada localStorage bersama (prp_periods, prp_audit, prp_kpi_config, prp_users, dll.).
 */

export const SCOPED_SESSION_PREFIX = 'performa_scoped_';

export const TAB_SCOPED_STORE_KEYS = new Set([
  'prp_kpi_distribution_v1',
  'prp_spi_audit_v1',
  'prp_notifications_v1',
  'prp_email_outbox_v1',
  'prp_broadcasts_v1',
  'prp_periods',
  'prp_kpi_config',
  'prp_kpi_validation_rules',
  'prp_system_config',
  'prp_organization',
  'prp_users',
  'prp_audit',
]);

export function readActiveTabToken() {
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      const tabToken = sessionStorage.getItem('performa_tab_token_v1')
        || sessionStorage.getItem('performa_tab_access_token');
      if (tabToken) return tabToken;
    }
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem('performa_access_token') || '';
    }
  } catch {
    // Abaikan keterbatasan akses storage
  }
  return '';
}

export function isScopedStorageActive(key) {
  if (!TAB_SCOPED_STORE_KEYS.has(key)) return false;
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage !== null && Boolean(readActiveTabToken());
  } catch {
    return false;
  }
}

export function readScopedRaw(key, { fallbackLocal = true } = {}) {
  try {
    if (isScopedStorageActive(key)) {
      const scopedVal = sessionStorage.getItem(`${SCOPED_SESSION_PREFIX}${key}`);
      if (scopedVal !== null) return scopedVal;
      // Kunci sensitif per-peran tidak boleh jatuh ke localStorage sisa tab akun lain
      if (
        !fallbackLocal
        || key === 'prp_kpi_distribution_v1'
        || key === 'prp_spi_audit_v1'
        || key === 'prp_notifications_v1'
        || key === 'prp_email_outbox_v1'
        || key === 'prp_broadcasts_v1'
        || key === 'prp_audit'
      ) {
        return null;
      }
    }
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem(key);
    }
  } catch {
    // Abaikan kesalahan pembacaan storage
  }
  return null;
}

export function writeScopedRaw(key, serialized) {
  try {
    if (isScopedStorageActive(key)) {
      sessionStorage.setItem(`${SCOPED_SESSION_PREFIX}${key}`, serialized);
      return;
    }
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.setItem(key, serialized);
    }
  } catch {
    // Abaikan kuota storage penuh
  }
}

export function removeScopedRaw(key) {
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage && TAB_SCOPED_STORE_KEYS.has(key)) {
      sessionStorage.removeItem(`${SCOPED_SESSION_PREFIX}${key}`);
    }
    if (typeof localStorage !== 'undefined' && localStorage && (!TAB_SCOPED_STORE_KEYS.has(key) || !readActiveTabToken())) {
      localStorage.removeItem(key);
    }
  } catch {
    // Abaikan kesalahan penghapusan storage
  }
}

export function readScopedJson(key, fallback, options = {}) {
  try {
    const raw = readScopedRaw(key, options);
    if (raw === null || raw === undefined || raw === '') return fallback;
    return JSON.parse(raw) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeScopedJson(key, value) {
  writeScopedRaw(key, JSON.stringify(value));
}

export function clearAllTabScopedStores() {
  try {
    if (typeof sessionStorage === 'undefined' || !sessionStorage) return;
    TAB_SCOPED_STORE_KEYS.forEach((key) => {
      sessionStorage.removeItem(`${SCOPED_SESSION_PREFIX}${key}`);
    });
  } catch {
    // Abaikan kesalahan pembersihan sessionStorage
  }
}
