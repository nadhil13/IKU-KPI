import {
  readActiveTabToken,
  readScopedJson,
  writeScopedJson,
} from '../../lib/scopedStorage.js';

const AUDIT_KEY = 'prp_audit';
const CONFIG_KEY = 'prp_system_config';
const ORG_KEY = 'prp_organization';

export const DEFAULT_ITPLN_ORGANIZATION = Object.freeze({
  units: [
    'Pusat Pelayanan Akademik (PPA)',
    'Pusat Jaminan Mutu (PJM)',
    'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)',
  ],
  faculties: [
    'Fakultas & Program Studi (FAK)',
  ],
  bureaus: [
    'Biro Akuntansi (BAKT)',
    'Biro Anggaran (BAG)',
    'Biro Keuangan (BKU)',
    'Biro Pengembangan Karir & Alumni (BPKA)',
    'Biro Kemahasiswaan & Konseling (BKK)',
    'Biro Kerja Sama Akademik Internasional (BKAI)',
    'Biro Pemasaran, Informasi & Komunikasi (BPIK)',
    'Biro Kemahasiswaan (BKM)',
    'Biro Sarana & Prasarana (BSAR)',
    'Biro Pengelolaan Aset & Dukungan (BPAD)',
    'Bagian Sumber Daya Manusia (SDM)',
    'Biro Sumber Daya Manusia (BSDM)',
    'Biro Kerja Sama Akademik Nasional (BKAN)',
    'Biro Pengembangan Teknologi Informasi (BPTI)',
  ],
  teams: [
    'Pusat Perencanaan dan Pengembangan (PRP)',
    'Satuan Pengawasan Internal (SPI)',
    'Tim Akuntansi & Pelaporan (Akuntansi)',
    'Unit Kepatuhan & Whistleblowing System (WBS)',
  ],
});

export const notifyAdminUpdated = ({ localOnly = false, keys = null } = {}) => {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const detail = {
        localOnly: Boolean(localOnly),
        ...(Array.isArray(keys) && keys.length > 0 ? { keys } : {}),
      };
      const evt = typeof CustomEvent === 'function'
        ? new CustomEvent('prp-admin-updated', { detail })
        : new Event('prp-admin-updated');
      window.dispatchEvent(evt);
    }
  } catch {
    // Abaikan apabila berjalan di luar konteks browser
  }
};

export const minimumPasswordLength = () => Math.max(8, Math.min(64, Number(readSystemConfig().minimumPasswordLength) || 8));

const read = (key, fallback) => readScopedJson(key, fallback);

const write = (key, value) => {
  writeScopedJson(key, value);
};

export const readSystemConfig = () => read(CONFIG_KEY, {
  institutionName: 'Institut Teknologi PLN',
  submissionDeadline: '',
  evidenceRequired: true,
  maintenanceMode: false,
  maintenanceMessage: 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.',
});

export const saveSystemConfig = (patch, actor = 'Admin') => {
  const next = { ...readSystemConfig(), ...patch, updatedAt: new Date().toISOString(), updatedBy: actor };
  write(CONFIG_KEY, next);
  // Pada sesi backend aktif, server mencatat log audit otoritatif (MAINTENANCE_MODE_DIPERBARUI / KONFIGURASI_SISTEM)
  // hanya setelah commit persisten berhasil agar audit tidak pernah bertentangan dengan tampilan bila simpan gagal.
  if (!readActiveTabToken()) {
    writeAudit(
      'KONFIGURASI_SISTEM',
      `Konfigurasi sistem diperbarui${patch.maintenanceMode !== undefined ? ` (Mode Pemeliharaan: ${patch.maintenanceMode ? 'AKTIF' : 'NONAKTIF'})` : ''}`,
      actor,
      { skipNotify: true },
    );
  }
  notifyAdminUpdated({ keys: ['prp_system_config'] });
  return next;
};

export const readOrganization = () => read(ORG_KEY, { units: [], faculties: [], bureaus: [], teams: [] });
export const saveOrganization = (organization, actor = 'Admin') => {
  write(ORG_KEY, organization);
  writeAudit('STRUKTUR_ORGANISASI', 'Struktur unit/fakultas/biro/tim diperbarui', actor, { skipNotify: true });
  notifyAdminUpdated({ keys: ['prp_organization'] });
  return organization;
};

export const seedDefaultOrganization = (actor = 'Admin') => {
  const current = readOrganization();
  const merged = {
    units: [...new Set([...(current.units || []), ...DEFAULT_ITPLN_ORGANIZATION.units])],
    faculties: [...new Set([...(current.faculties || []), ...DEFAULT_ITPLN_ORGANIZATION.faculties])],
    bureaus: [...new Set([...(current.bureaus || []), ...DEFAULT_ITPLN_ORGANIZATION.bureaus])],
    teams: [...new Set([...(current.teams || []), ...DEFAULT_ITPLN_ORGANIZATION.teams])],
  };
  return saveOrganization(merged, actor);
};

export const writeAudit = (action, detail, actor = 'Admin', options = {}) => {
  const entries = read(AUDIT_KEY, []);
  const entry = { id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, action, detail, actor, at: new Date().toISOString() };
  write(AUDIT_KEY, [entry, ...entries].slice(0, 500));
  if (!options?.skipNotify) {
    // Pada sesi backend aktif, log audit lokal hanya untuk tampilan UI tab ini; jangan picu dorongan massal prp_periods/prp_users
    notifyAdminUpdated({ localOnly: Boolean(readActiveTabToken()) });
  }
  return entry;
};
export const readAudit = () => read(AUDIT_KEY, []);

export const generateTemporaryPassword = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.max(16, minimumPasswordLength())));
  return Array.from(bytes, (byte) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[byte & 63]).join('');
};

export const resetUserPassword = (user, actor = 'Admin', { localOnly = false, temporaryPasswordOverride = '' } = {}) => {
  const targetEmail = String(user?.email || '').trim().toLowerCase();
  const temporaryPassword = temporaryPasswordOverride || generateTemporaryPassword();
  const users = read('prp_users', []);
  let matched = false;
  const next = users.map((item) => {
    if (String(item?.email || '').trim().toLowerCase() === targetEmail) {
      matched = true;
      return {
        ...item,
        ...(localOnly ? { hasServerPassword: true } : { password: temporaryPassword }),
        mustChangePassword: true,
        ...(localOnly ? {} : { passwordUpdatedByAdmin: true }),
      };
    }
    return item;
  });
  if (!matched && targetEmail) {
    next.push({
      ...user,
      email: targetEmail,
      ...(localOnly ? { hasServerPassword: true } : { password: temporaryPassword }),
      mustChangePassword: true,
      ...(localOnly ? {} : { passwordUpdatedByAdmin: true }),
    });
  }
  write('prp_users', next);
  if (!localOnly) {
    writeAudit('RESET_PASSWORD', `Password akun ${user?.email || targetEmail} direset`, actor, { skipNotify: true });
  }
  notifyAdminUpdated({ localOnly, keys: ['prp_users'] });
  return temporaryPassword;
};
