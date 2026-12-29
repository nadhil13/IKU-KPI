import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
  needsPasswordRehash,
  computeSha256,
  signAuditHmacHex,
  verifyAuditHmacHex,
  isExplicitAppSecretConfigured,
} from '../config/security.js';
import { getRemotePersistenceStatus, isRemotePersistenceEnabled, registerPostImportMigrationHook } from './remotePersistence.js';
import { KPI_SECTIONS_CONFIG } from '../../../src/features/kpi/kpiTemplateConfig.js';
import { normalizeKpiSections } from '../../../src/features/kpi/kpiSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_DB_PATH = path.resolve(__dirname, '../../storage/app/private/performa_itpln.sqlite');
const DEFAULT_DB_PATH = process.env.PERFORMA_DB_PATH
  || process.env.DATABASE_PATH
  || (process.env.VERCEL
    ? path.join(os.tmpdir(), 'performa_itpln.sqlite')
    : BUNDLED_DB_PATH);

export const SEED_ACCOUNTS = Object.freeze([
  {
    id: 'user-admin',
    code: '01',
    email: 'admin@itpln.ac.id',
    name: 'Admin',
    shortName: 'Admin',
    role: 'superadmin_prp',
    roleTitle: 'Admin',
    badge: 'ADMIN',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Administrator Sistem KPI',
    avatar: 'ADM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-prp',
    code: '02',
    email: 'prp.unit@itpln.ac.id',
    name: 'Pusat Perencanaan dan Pengembangan (PRP)',
    shortName: 'PRP',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PRP',
    badge: 'UNIT: PRP',
    allowedPortals: ['kpi'],
    picCodes: ['PRP'],
    unit: 'Pusat Perencanaan dan Pengembangan (PRP)',
    avatar: 'PRP',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-spi',
    code: '03',
    email: 'spi@itpln.ac.id',
    name: 'Satuan Pengawasan Internal (SPI)',
    shortName: 'SPI',
    role: 'spi',
    roleTitle: 'Satuan Pengawasan Internal (SPI)',
    badge: 'UNIT SPI',
    allowedPortals: ['kpi'],
    picCodes: ['SPI'],
    unit: 'Satuan Pengawasan Internal (SPI)',
    avatar: 'SPI',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-ppa',
    code: '04',
    email: 'ppa@itpln.ac.id',
    name: 'Pusat Pelayanan Akademik (PPA)',
    shortName: 'PPA',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PPA',
    badge: 'UNIT: PPA',
    allowedPortals: ['kpi'],
    picCodes: ['PPA'],
    unit: 'Pusat Pelayanan Akademik (PPA)',
    avatar: 'PPA',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bakt',
    code: '05',
    email: 'bakt@itpln.ac.id',
    name: 'Biro Akuntansi (BAKT)',
    shortName: 'BAKT',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BAKT',
    badge: 'UNIT: BAKT',
    allowedPortals: ['kpi'],
    picCodes: ['BAKT'],
    unit: 'Biro Akuntansi (BAKT)',
    avatar: 'BAKT',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bag',
    code: '06',
    email: 'bag@itpln.ac.id',
    name: 'Biro Anggaran (BAG)',
    shortName: 'BAG',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BAG',
    badge: 'UNIT: BAG',
    allowedPortals: ['kpi'],
    picCodes: ['BAG'],
    unit: 'Biro Anggaran (BAG)',
    avatar: 'BAG',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bku',
    code: '07',
    email: 'bku@itpln.ac.id',
    name: 'Biro Keuangan (BKU)',
    shortName: 'BKU',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKU',
    badge: 'UNIT: BKU',
    allowedPortals: ['kpi'],
    picCodes: ['BKU'],
    unit: 'Biro Keuangan (BKU)',
    avatar: 'BKU',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-pjm',
    code: '08',
    email: 'pjm@itpln.ac.id',
    name: 'Pusat Jaminan Mutu (PJM)',
    shortName: 'PJM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PJM',
    badge: 'UNIT: PJM',
    allowedPortals: ['kpi'],
    picCodes: ['PJM'],
    unit: 'Pusat Jaminan Mutu (PJM)',
    avatar: 'PJM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bpka',
    code: '09',
    email: 'bpka@itpln.ac.id',
    name: 'Biro Pengembangan Karir & Alumni (BPKA)',
    shortName: 'BPKA',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPKA',
    badge: 'UNIT: BPKA',
    allowedPortals: ['kpi'],
    picCodes: ['BPKA'],
    unit: 'Biro Pengembangan Karir & Alumni (BPKA)',
    avatar: 'BPKA',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bkk',
    code: '10',
    email: 'bkk@itpln.ac.id',
    name: 'Biro Kemahasiswaan & Konseling (BKK)',
    shortName: 'BKK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKK',
    badge: 'UNIT: BKK',
    allowedPortals: ['kpi'],
    picCodes: ['BKK'],
    unit: 'Biro Kemahasiswaan & Konseling (BKK)',
    avatar: 'BKK',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bkai',
    code: '11',
    email: 'bkai@itpln.ac.id',
    name: 'Biro Kerja Sama Akademik Internasional (BKAI)',
    shortName: 'BKAI',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKAI',
    badge: 'UNIT: BKAI',
    allowedPortals: ['kpi'],
    picCodes: ['BKAI'],
    unit: 'Biro Kerja Sama Akademik Internasional (BKAI)',
    avatar: 'BKAI',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bpik',
    code: '12',
    email: 'bpik@itpln.ac.id',
    name: 'Biro Pemasaran, Informasi & Komunikasi (BPIK)',
    shortName: 'BPIK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPIK',
    badge: 'UNIT: BPIK',
    allowedPortals: ['kpi'],
    picCodes: ['BPIK'],
    unit: 'Biro Pemasaran, Informasi & Komunikasi (BPIK)',
    avatar: 'BPIK',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-fak',
    code: '13',
    email: 'fak@itpln.ac.id',
    name: 'Fakultas & Program Studi (FAK)',
    shortName: 'FAK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja Fakultas (FAK)',
    badge: 'UNIT: FAK',
    allowedPortals: ['kpi'],
    picCodes: ['FAK'],
    unit: 'Fakultas & Program Studi (FAK)',
    avatar: 'FAK',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-lppm',
    code: '14',
    email: 'lppm@itpln.ac.id',
    name: 'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)',
    shortName: 'LPPM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja LPPM',
    badge: 'UNIT: LPPM',
    allowedPortals: ['kpi'],
    picCodes: ['LPPM'],
    unit: 'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)',
    avatar: 'LPPM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-sdm',
    code: '15',
    email: 'sdm@itpln.ac.id',
    name: 'Bagian Sumber Daya Manusia (SDM)',
    shortName: 'SDM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja SDM',
    badge: 'UNIT: SDM',
    allowedPortals: ['kpi'],
    picCodes: ['SDM'],
    unit: 'Bagian Sumber Daya Manusia (SDM)',
    avatar: 'SDM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bkan',
    code: '16',
    email: 'bkan@itpln.ac.id',
    name: 'Biro Kerja Sama Akademik Nasional (BKAN)',
    shortName: 'BKAN',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKAN',
    badge: 'UNIT: BKAN',
    allowedPortals: ['kpi'],
    picCodes: ['BKAN'],
    unit: 'Biro Kerja Sama Akademik Nasional (BKAN)',
    avatar: 'BKAN',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bpti',
    code: '17',
    email: 'bpti@itpln.ac.id',
    name: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    shortName: 'BPTI',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPTI',
    badge: 'UNIT: BPTI',
    allowedPortals: ['kpi'],
    picCodes: ['BPTI'],
    unit: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    avatar: 'BPTI',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-wbs',
    code: '18',
    email: 'wbs@itpln.ac.id',
    name: 'Unit Kepatuhan & Whistleblowing System (WBS)',
    shortName: 'WBS',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja WBS',
    badge: 'UNIT: WBS',
    allowedPortals: ['kpi'],
    picCodes: ['WBS'],
    unit: 'Unit Kepatuhan & Whistleblowing System (WBS)',
    avatar: 'WBS',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bkm',
    code: '19',
    email: 'bkm@itpln.ac.id',
    name: 'Biro Kemahasiswaan (BKM)',
    shortName: 'BKM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKM',
    badge: 'UNIT: BKM',
    allowedPortals: ['kpi'],
    picCodes: ['BKM'],
    unit: 'Biro Kemahasiswaan (BKM)',
    avatar: 'BKM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bsar',
    code: '20',
    email: 'bsar@itpln.ac.id',
    name: 'Biro Sarana & Prasarana (BSAR)',
    shortName: 'BSAR',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BSAR',
    badge: 'UNIT: BSAR',
    allowedPortals: ['kpi'],
    picCodes: ['BSAR'],
    unit: 'Biro Sarana & Prasarana (BSAR)',
    avatar: 'BSAR',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bpad',
    code: '21',
    email: 'bpad@itpln.ac.id',
    name: 'Biro Pengelolaan Aset & Dukungan (BPAD)',
    shortName: 'BPAD',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPAD',
    badge: 'UNIT: BPAD',
    allowedPortals: ['kpi'],
    picCodes: ['BPAD'],
    unit: 'Biro Pengelolaan Aset & Dukungan (BPAD)',
    avatar: 'BPAD',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-bsdm',
    code: '22',
    email: 'bsdm@itpln.ac.id',
    name: 'Biro Sumber Daya Manusia (BSDM)',
    shortName: 'BSDM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BSDM',
    badge: 'UNIT: BSDM',
    allowedPortals: ['kpi'],
    picCodes: ['BSDM'],
    unit: 'Biro Sumber Daya Manusia (BSDM)',
    avatar: 'BSDM',
    status: 'Aktif',
  },
  {
    id: 'user-kpi-akuntansi',
    code: '23',
    email: 'akuntansi@itpln.ac.id',
    name: 'Tim Akuntansi & Pelaporan (Akuntansi)',
    shortName: 'Akuntansi',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja Akuntansi',
    badge: 'UNIT: AKUNTANSI',
    allowedPortals: ['kpi'],
    picCodes: ['Akuntansi'],
    unit: 'Tim Akuntansi & Pelaporan (Akuntansi)',
    avatar: 'AKNT',
    status: 'Aktif',
  },
  {
    id: 'user-pimpinan-rektor',
    code: '24',
    email: 'rektor@itpln.ac.id',
    name: 'Rektor ITPLN (R)',
    shortName: 'Rektor',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Rektor (R)',
    badge: 'PIMPINAN · R',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Rektorat ITPLN (R)',
    avatar: 'REKT',
    status: 'Aktif',
  },
  {
    id: 'user-pimpinan-wr1',
    code: '25',
    email: 'wr1@itpln.ac.id',
    name: 'Wakil Rektor I (WR 1)',
    shortName: 'WR 1',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor I (WR 1)',
    badge: 'PIMPINAN · WR 1',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor I (WR 1)',
    avatar: 'WR1',
    status: 'Aktif',
  },
  {
    id: 'user-pimpinan-wr2',
    code: '26',
    email: 'wr2@itpln.ac.id',
    name: 'Wakil Rektor II (WR 2)',
    shortName: 'WR 2',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor II (WR 2)',
    badge: 'PIMPINAN · WR 2',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor II (WR 2)',
    avatar: 'WR2',
    status: 'Aktif',
  },
  {
    id: 'user-pimpinan-wr3',
    code: '27',
    email: 'wr3@itpln.ac.id',
    name: 'Wakil Rektor III (WR 3)',
    shortName: 'WR 3',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor III (WR 3)',
    badge: 'PIMPINAN · WR 3',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor III (WR 3)',
    avatar: 'WR3',
    status: 'Aktif',
  },
  {
    id: 'user-pimpinan-wr4',
    code: '28',
    email: 'wr4@itpln.ac.id',
    name: 'Wakil Rektor IV (WR 4)',
    shortName: 'WR 4',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor IV (WR 4)',
    badge: 'PIMPINAN · WR 4',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor IV (WR 4)',
    avatar: 'WR4',
    status: 'Aktif',
  },
]);

let dbInstance = null;
let currentDbPath = null;
let resolvedDbPath = null;

const DEFAULT_PERIODS_SEED = [
  {
    id: '2026',
    label: 'Tahun Akademik 2025/2026',
    start: '2025-08-01',
    end: '2026-12-31',
    status: 'Active',
    inputOpen: true,
    submissionDeadline: '',
  },
  {
    id: '2024/2025',
    label: 'Tahun Akademik 2024/2025',
    start: '2024-08-01',
    end: '2025-07-31',
    status: 'Archived',
    inputOpen: false,
    submissionDeadline: '',
  },
];

const DEFAULT_SYSTEM_CONFIG_SEED = {
  institutionName: 'Institut Teknologi PLN',
  evidenceRequired: true,
  maintenanceMode: false,
  maintenanceMessage:
    'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.',
  minimumPasswordLength: 8,
  submissionDeadline: '',
};

const DEFAULT_ORGANIZATION_SEED = {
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
};

export function getDatabase(customPath = null) {
  if (dbInstance && !customPath) {
    return dbInstance;
  }
  const targetPath = customPath || process.env.PERFORMA_DB_PATH || DEFAULT_DB_PATH;
  if (dbInstance && currentDbPath === targetPath && customPath !== ':memory:') {
    return dbInstance;
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // Abaikan saat penutupan koneksi lama
    }
  }
  let resolvedPath = targetPath;
  let db;
  try {
    if (resolvedPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      if (
        !customPath &&
        !process.env.PERFORMA_DB_PATH &&
        Boolean(process.env.VERCEL) &&
        resolvedPath !== BUNDLED_DB_PATH &&
        !fs.existsSync(resolvedPath) &&
        fs.existsSync(BUNDLED_DB_PATH)
      ) {
        try {
          fs.copyFileSync(BUNDLED_DB_PATH, resolvedPath);
        } catch {
          // Lanjutkan inisialisasi skema baru bila bundel tidak dapat disalin
        }
      }
    }
    db = new DatabaseSync(resolvedPath);
  } catch {
    try {
      resolvedPath = path.join(os.tmpdir(), 'performa_itpln.sqlite');
      if (!fs.existsSync(resolvedPath) && fs.existsSync(BUNDLED_DB_PATH)) {
        try {
          fs.copyFileSync(BUNDLED_DB_PATH, resolvedPath);
        } catch {
          // Abaikan bila gagal menyalin bundel awal
        }
      }
      db = new DatabaseSync(resolvedPath);
    } catch {
      resolvedPath = ':memory:';
      db = new DatabaseSync(':memory:');
    }
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      code TEXT,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      short_name TEXT,
      role TEXT NOT NULL,
      role_title TEXT,
      badge TEXT,
      allowed_portals_json TEXT NOT NULL,
      pic_codes_json TEXT NOT NULL,
      unit TEXT,
      avatar TEXT,
      status TEXT NOT NULL DEFAULT 'Aktif',
      must_change_password INTEGER NOT NULL DEFAULT 0,
      last_login_at TEXT,
      created_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      jti TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at TEXT,
      last_seen_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS kv_store (
      store_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      checksum TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS broadcasts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'IMPORTANT',
      target_type TEXT NOT NULL DEFAULT 'ALL',
      target_value TEXT NOT NULL DEFAULT '',
      action_url TEXT NOT NULL DEFAULT '/internal',
      action_label TEXT NOT NULL DEFAULT 'Buka Ruang Kerja',
      sender_email TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      expires_at TEXT
    );

    CREATE TABLE IF NOT EXISTS broadcast_acks (
      broadcast_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      user_name TEXT,
      unit TEXT,
      acked_at TEXT NOT NULL,
      PRIMARY KEY (broadcast_id, user_email)
    );

    CREATE TABLE IF NOT EXISTS spi_audit_records (
      form_id TEXT PRIMARY KEY,
      period TEXT NOT NULL,
      header_json TEXT NOT NULL DEFAULT '{}',
      items_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      actor TEXT NOT NULL,
      ip TEXT,
      at TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      entry_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_files (
      file_id TEXT PRIMARY KEY,
      period TEXT NOT NULL,
      unit_code TEXT NOT NULL,
      owner_email TEXT NOT NULL,
      indicator_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      safe_name TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_evidence_files_period_unit ON evidence_files (period, unit_code);
    CREATE INDEX IF NOT EXISTS idx_evidence_files_owner ON evidence_files (owner_email);
  `);

  try {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Kolom sudah tersedia pada basis data eksisting
  }
  try {
    db.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT');
  } catch {
    // Kolom sudah tersedia pada basis data eksisting
  }
  try {
    db.exec('ALTER TABLE users ADD COLUMN password_updated_at INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Kolom sudah tersedia pada basis data eksisting
  }
  try {
    db.exec('ALTER TABLE users ADD COLUMN created_at TEXT');
  } catch {
    // Kolom sudah tersedia pada basis data eksisting
  }
  try {
    db.exec('ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Kolom sudah tersedia pada basis data eksisting
  }

  dbInstance = db;
  currentDbPath = targetPath;
  resolvedDbPath = resolvedPath;
  seedDefaultAccounts(db);
  return db;
}

export function closeDatabase() {
  if (!dbInstance) return;
  try {
    dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Checkpoint diabaikan pada database in-memory
  }
  try {
    dbInstance.close();
  } catch {
    // Koneksi sudah tertutup
  }
  dbInstance = null;
  currentDbPath = null;
  resolvedDbPath = null;
}

function shouldForceSeedPasswordRotation() {
  return process.env.NODE_ENV === 'production' || process.env.PERFORMA_ENFORCE_SEED_ROTATION === '1';
}

function buildUniqueSeedPasswordHash() {
  const rawSeed = process.env.PERFORMA_SEED_PASSWORD || crypto.randomBytes(32).toString('base64url');
  return hashPassword(rawSeed);
}

function applyKpiRoleSeparationMigrations(db) {
  db.prepare("DELETE FROM users WHERE email IN ('iku@itpln.ac.id', 'kpi@itpln.ac.id') OR role = 'iku_only'").run();
  db.prepare("DELETE FROM sessions WHERE email IN ('iku@itpln.ac.id', 'kpi@itpln.ac.id')").run();

  const now = new Date().toISOString();
  const migrationMarker = db.prepare("SELECT 1 FROM kv_store WHERE store_key = 'prp_pic22_migration_v2'").get();
  if (!migrationMarker) {
    const insertMissing = db.prepare(`
      INSERT OR IGNORE INTO users (
        email, id, code, password_hash, name, short_name, role, role_title,
        badge, allowed_portals_json, pic_codes_json, unit, avatar, status, must_change_password, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateCanonical = db.prepare(`
      UPDATE users
      SET code = ?,
          name = ?,
          short_name = ?,
          role = ?,
          role_title = ?,
          badge = ?,
          allowed_portals_json = ?,
          pic_codes_json = ?,
          unit = ?,
          avatar = ?
      WHERE email = ?
    `);

    const forceSeedChange = shouldForceSeedPasswordRotation() ? 1 : 0;
    const existsEmailStmt = db.prepare('SELECT 1 FROM users WHERE email = ?');
    for (const acc of SEED_ACCOUNTS) {
      const emailLower = acc.email.toLowerCase();
      if (!existsEmailStmt.get(emailLower)) {
        insertMissing.run(
          emailLower,
          acc.id,
          acc.code,
          buildUniqueSeedPasswordHash(),
          acc.name,
          acc.shortName,
          acc.role,
          acc.roleTitle,
          acc.badge,
          JSON.stringify(acc.allowedPortals),
          JSON.stringify(acc.picCodes),
          acc.unit,
          acc.avatar,
          acc.status,
          forceSeedChange,
          now,
        );
      }
      updateCanonical.run(
        acc.code,
        acc.name,
        acc.shortName,
        acc.role,
        acc.roleTitle,
        acc.badge,
        JSON.stringify(acc.allowedPortals),
        JSON.stringify(acc.picCodes),
        acc.unit,
        acc.avatar,
        emailLower,
      );
    }

    // Perbaiki pemetaan lama prp_organization (BKM/BSAR/BPAD/BSDM/Akuntansi & nama unit SPI/PRP) bila sudah tersimpan di kv_store
    try {
      const orgRow = db.prepare("SELECT payload_json, version FROM kv_store WHERE store_key = 'prp_organization'").get();
      if (orgRow?.payload_json) {
        const org = JSON.parse(orgRow.payload_json);
        const legacyPicEmailFix = {
          BKM: { old: 'bpik@itpln.ac.id', next: 'bkm@itpln.ac.id' },
          BSAR: { old: 'bpik@itpln.ac.id', next: 'bsar@itpln.ac.id' },
          BPAD: { old: 'bpik@itpln.ac.id', next: 'bpad@itpln.ac.id' },
          BSDM: { old: 'sdm@itpln.ac.id', next: 'bsdm@itpln.ac.id' },
          Akuntansi: { old: 'wbs@itpln.ac.id', next: 'akuntansi@itpln.ac.id' },
        };
        const legacyNameFix = {
          'Direktorat Perencanaan & Pengembangan (PRP)': 'Pusat Perencanaan dan Pengembangan (PRP)',
          'Satuan Pengawasan Intern (SPI)': 'Satuan Pengawasan Internal (SPI)',
          'Whistleblowing System (WBS)': 'Unit Kepatuhan & Whistleblowing System (WBS)',
        };
        let orgChanged = false;
        for (const groupKey of ['units', 'faculties', 'bureaus', 'teams']) {
          if (!Array.isArray(org?.[groupKey])) continue;
          org[groupKey] = org[groupKey].map((item) => {
            if (typeof item === 'string') {
              if (legacyNameFix[item]) {
                orgChanged = true;
                return legacyNameFix[item];
              }
              return item;
            }
            if (!item || typeof item !== 'object') return item;
            let nextItem = item;
            if (legacyNameFix[item.name]) {
              nextItem = { ...nextItem, name: legacyNameFix[item.name] };
              orgChanged = true;
            }
            const fix = legacyPicEmailFix[item.code];
            if (fix && (!item.picEmail || String(item.picEmail).toLowerCase() === fix.old)) {
              nextItem = { ...nextItem, picEmail: fix.next };
              orgChanged = true;
            }
            return nextItem;
          });
        }
        if (orgChanged) {
          const serializedOrg = JSON.stringify(org);
          db.prepare(`
            UPDATE kv_store
            SET payload_json = ?, version = version + 1, checksum = ?, updated_by = 'system', updated_at = ?
            WHERE store_key = 'prp_organization'
          `).run(serializedOrg, computeSha256(serializedOrg), now);
        }
      }
    } catch {
      // Abaikan apabila prp_organization belum tersimpan
    }

    // Pastikan seluruh 22 unit terdaftar pada form KPI aktif jika prp_kpi_distribution_v1 sudah ada
    try {
      const wfRow = db.prepare("SELECT payload_json FROM kv_store WHERE store_key = 'prp_kpi_distribution_v1'").get();
      if (wfRow?.payload_json) {
        const wf = JSON.parse(wfRow.payload_json);
        if (Array.isArray(wf?.forms) && wf.forms.length > 0) {
          const allActiveUnits = SEED_ACCOUNTS
            .filter((a) => ['kpi_only', 'dual', 'spi'].includes(a.role))
            .map((a) => ({ email: a.email.toLowerCase(), name: a.unit || a.name, picCodes: a.picCodes }));
          let wfChanged = false;
          wf.forms = wf.forms.map((form) => {
            const existingUnits = Array.isArray(form.units) ? form.units : [];
            const byEmail = new Map(
              existingUnits
                .filter((u) => u?.email && !['iku@itpln.ac.id', 'kpi@itpln.ac.id'].includes(String(u.email).toLowerCase()))
                .map((u) => [String(u.email).toLowerCase(), u]),
            );
            allActiveUnits.forEach((au) => {
              const cur = byEmail.get(au.email);
              if (!cur || JSON.stringify(cur.picCodes || []) !== JSON.stringify(au.picCodes) || cur.name !== au.name) {
                byEmail.set(au.email, { ...(cur || {}), ...au });
                wfChanged = true;
              }
            });
            if (byEmail.size !== existingUnits.length) wfChanged = true;
            return { ...form, units: [...byEmail.values()] };
          });
          if (wfChanged) {
            const serializedWf = JSON.stringify(wf);
            db.prepare(`
              UPDATE kv_store
              SET payload_json = ?, version = version + 1, checksum = ?, updated_by = 'system', updated_at = ?
              WHERE store_key = 'prp_kpi_distribution_v1'
            `).run(serializedWf, computeSha256(serializedWf), now);
          }
        }
      }
    } catch {
      // Abaikan apabila workflow belum ada
    }

    db.prepare(`
      INSERT OR IGNORE INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
      VALUES ('prp_pic22_migration_v2', 'true', 1, 'migrated', 'system', ?)
    `).run(now);
  }

  // Migrasi akun Pimpinan / Rektorat (Rektor, WR 1, WR 2, WR 3, WR 4) bagi basis data eksisting
  const pimpinanMigrated = db.prepare("SELECT 1 FROM kv_store WHERE store_key = 'prp_pimpinan_migration_v1'").get();
  if (!pimpinanMigrated) {
    const insertPimpinan = db.prepare(`
      INSERT OR IGNORE INTO users (
        email, id, code, password_hash, name, short_name, role, role_title,
        badge, allowed_portals_json, pic_codes_json, unit, avatar, status, must_change_password, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const forceSeedChange = shouldForceSeedPasswordRotation() ? 1 : 0;
    const existsPimpinanStmt = db.prepare('SELECT 1 FROM users WHERE email = ?');
    for (const acc of SEED_ACCOUNTS.filter((a) => a.role === 'pimpinan')) {
      const emailLower = acc.email.toLowerCase();
      if (!existsPimpinanStmt.get(emailLower)) {
        insertPimpinan.run(
          emailLower,
          acc.id,
          acc.code,
          buildUniqueSeedPasswordHash(),
          acc.name,
          acc.shortName,
          acc.role,
          acc.roleTitle,
          acc.badge,
          JSON.stringify(acc.allowedPortals),
          JSON.stringify([]),
          acc.unit,
          acc.avatar,
          acc.status,
          forceSeedChange,
          now,
        );
      }
    }
    db.prepare(`
      INSERT OR IGNORE INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
      VALUES ('prp_pimpinan_migration_v1', 'true', 1, 'migrated', 'system', ?)
    `).run(now);
  }

  // Bersihkan sisa siaran uji QA13 lama yang sempat tertinggal aktif di basis data produksi
  try {
    db.prepare(`
      UPDATE broadcasts
      SET active = 0
      WHERE active = 1
        AND (LOWER(title) LIKE '%qa13%' OR LOWER(message) LIKE '%qa13%')
    `).run();
  } catch {
    // Abaikan apabila tabel broadcasts belum terisi
  }

  // Pulihkan last_login_at historis dari audit_logs bagi akun yang sudah pernah login sebelum migrasi kolom
  try {
    db.exec(`
      UPDATE users
      SET last_login_at = (
        SELECT MAX(al.at)
        FROM audit_logs al
        WHERE al.action = 'LOGIN_BERHASIL' AND LOWER(al.actor) = LOWER(users.email)
      )
      WHERE last_login_at IS NULL
        AND EXISTS (
          SELECT 1 FROM audit_logs al
          WHERE al.action = 'LOGIN_BERHASIL' AND LOWER(al.actor) = LOWER(users.email)
        )
    `);
  } catch {
    // Abaikan apabila tabel audit_logs belum terisi
  }
}

registerPostImportMigrationHook(applyKpiRoleSeparationMigrations);

function buildCanonicalKpiWorkflowSeed(db) {
  const now = new Date().toISOString();
  const unitRows = db.prepare("SELECT email, name, unit, pic_codes_json FROM users WHERE role IN ('kpi_only', 'dual', 'spi') AND status = 'Aktif' ORDER BY code ASC").all();
  const units = (unitRows.length > 0 ? unitRows : SEED_ACCOUNTS.filter((a) => ['kpi_only', 'dual', 'spi'].includes(a.role))).map((u) => {
    const picCodes = Array.isArray(u.picCodes)
      ? u.picCodes
      : (() => {
          try {
            const p = JSON.parse(u.pic_codes_json || '[]');
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })();
    return {
      email: String(u.email || '').toLowerCase(),
      name: u.unit || u.name || u.email,
      picCodes,
    };
  });
  return {
    forms: [
      {
        id: 'form_kpi_2026',
        version: 1,
        period: '2026',
        sections: normalizeKpiSections(KPI_SECTIONS_CONFIG),
        units,
        sentAt: now,
      },
    ],
    submissions: {},
    evidence: {},
    drafts: {},
    adminOverrides: {},
    revisions: {},
  };
}

function seedDefaultKvDefaults(db) {
  const now = new Date().toISOString();
  const defaults = [
    ['prp_periods', DEFAULT_PERIODS_SEED],
    ['prp_system_config', DEFAULT_SYSTEM_CONFIG_SEED],
    ['prp_organization', DEFAULT_ORGANIZATION_SEED],
    ['prp_kpi_distribution_v1', buildCanonicalKpiWorkflowSeed(db)],
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
    VALUES (?, ?, 1, ?, 'system', ?)
  `);
  for (const [storeKey, value] of defaults) {
    const serialized = JSON.stringify(value);
    stmt.run(storeKey, serialized, computeSha256(serialized), now);
  }
}

function seedDefaultAccounts(db) {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  const seedMarker = db.prepare("SELECT 1 FROM kv_store WHERE store_key = 'prp_seed_initialized_v1'").get();
  if (seedMarker || (countRow && countRow.cnt > 0)) {
    applyKpiRoleSeparationMigrations(db);
    seedDefaultKvDefaults(db);
    if (!seedMarker) {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT OR IGNORE INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
        VALUES ('prp_seed_initialized_v1', 'true', 1, 'seeded', 'system', ?)
      `).run(now);
    }
    return;
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO users (
      email, id, code, password_hash, name, short_name, role, role_title,
      badge, allowed_portals_json, pic_codes_json, unit, avatar, status, must_change_password, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();
  const forceSeedChange = shouldForceSeedPasswordRotation() ? 1 : 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const acc of SEED_ACCOUNTS) {
      insertStmt.run(
        acc.email.toLowerCase(),
        acc.id,
        acc.code || '',
        buildUniqueSeedPasswordHash(),
        acc.name,
        acc.shortName || acc.name,
        acc.role,
        acc.roleTitle || acc.role,
        acc.badge || '',
        JSON.stringify(acc.allowedPortals || []),
        JSON.stringify(acc.picCodes || []),
        acc.unit || '',
        acc.avatar || 'USR',
        acc.status || 'Aktif',
        forceSeedChange,
        now,
      );
    }
    applyKpiRoleSeparationMigrations(db);
    seedDefaultKvDefaults(db);
    db.prepare(`
      INSERT OR IGNORE INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
      VALUES ('prp_seed_initialized_v1', 'true', 1, 'seeded', 'system', ?)
    `).run(now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function rowToUser(row) {
  if (!row) return null;
  let allowedPortals = [];
  let picCodes = [];
  try {
    allowedPortals = JSON.parse(row.allowed_portals_json || '[]');
  } catch {
    allowedPortals = [];
  }
  try {
    picCodes = JSON.parse(row.pic_codes_json || '[]');
  } catch {
    picCodes = [];
  }
  return {
    id: row.id,
    code: row.code,
    email: row.email,
    name: row.name,
    shortName: row.short_name,
    role: row.role,
    roleTitle: row.role_title,
    badge: row.badge,
    allowedPortals,
    picCodes,
    unit: row.unit,
    avatar: row.avatar,
    status: row.status,
    mustChangePassword: Boolean(row.must_change_password),
    hasServerPassword: true,
    lastLoginAt: row.last_login_at || null,
    passwordUpdatedAt: Number(row.password_updated_at) || 0,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at,
  };
}

export function findUserByEmail(email) {
  if (!email) return null;
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
  return row ? { ...rowToUser(row), passwordHash: row.password_hash } : null;
}

export function listAllUsers() {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM users ORDER BY code ASC, email ASC').all();
  return rows.map(rowToUser);
}

export function verifyUserCredentials(email, plainPassword) {
  const record = findUserByEmail(email);
  if (!record) {
    verifyPassword(plainPassword, DUMMY_PASSWORD_HASH);
    return { ok: false, reason: 'USER_NOT_FOUND' };
  }
  const valid = verifyPassword(plainPassword, record.passwordHash);
  if (!valid) return { ok: false, reason: 'INVALID_PASSWORD' };
  if (record.status === 'Nonaktif') return { ok: false, reason: 'USER_INACTIVE' };
  const { passwordHash: _ignored, ...safeUser } = record;
  return { ok: true, user: safeUser, needsRehash: needsPasswordRehash(record.passwordHash) };
}

export async function verifyUserCredentialsAsync(email, plainPassword) {
  const record = findUserByEmail(email);
  if (!record) {
    await verifyPasswordAsync(plainPassword, DUMMY_PASSWORD_HASH);
    return { ok: false, reason: 'USER_NOT_FOUND' };
  }
  const valid = await verifyPasswordAsync(plainPassword, record.passwordHash);
  if (!valid) return { ok: false, reason: 'INVALID_PASSWORD' };
  if (record.status === 'Nonaktif') return { ok: false, reason: 'USER_INACTIVE' };
  const { passwordHash: _ignored, ...safeUser } = record;
  return { ok: true, user: safeUser, needsRehash: needsPasswordRehash(record.passwordHash) };
}

export async function rehashUserPasswordByEmail(email, plainPassword) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !plainPassword) return false;
  const db = getDatabase();
  const upgradedHash = await hashPasswordAsync(plainPassword);
  const info = db
    .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE email = ?')
    .run(upgradedHash, new Date().toISOString(), cleanEmail);
  return Number(info?.changes) > 0;
}

export function syncUsersListFromAdmin(usersArray, actorEmail = 'admin@itpln.ac.id') {
  if (!Array.isArray(usersArray)) return listAllUsers();
  const db = getDatabase();
  const now = new Date().toISOString();
  const cleanActor = String(actorEmail || 'admin@itpln.ac.id').trim().toLowerCase();
  const existingStmt = db.prepare('SELECT password_hash, must_change_password, created_at, role, pic_codes_json FROM users WHERE email = ?');
  const sysCfgForPw = readKvStore('prp_system_config', {}).value || {};
  const minPwLen = Math.max(8, Math.min(64, Number(sysCfgForPw.minimumPasswordLength ?? sysCfgForPw.passwordMinLength) || 8));
  const upsertStmt = db.prepare(`
    INSERT INTO users (
      email, id, code, password_hash, name, short_name, role, role_title,
      badge, allowed_portals_json, pic_codes_json, unit, avatar, status, must_change_password, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      id = excluded.id,
      code = excluded.code,
      password_hash = excluded.password_hash,
      name = excluded.name,
      short_name = excluded.short_name,
      role = excluded.role,
      role_title = excluded.role_title,
      badge = excluded.badge,
      allowed_portals_json = excluded.allowed_portals_json,
      pic_codes_json = excluded.pic_codes_json,
      unit = excluded.unit,
      avatar = excluded.avatar,
      status = excluded.status,
      must_change_password = excluded.must_change_password,
      created_at = COALESCE(users.created_at, excluded.created_at),
      updated_at = excluded.updated_at
  `);
  const deleteUserStmt = db.prepare('DELETE FROM users WHERE email = ?');
  const revokeAllSessionsStmt = db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL');

  const incomingEmails = new Set();

  db.exec('SAVEPOINT sp_sync_users');
  try {
    usersArray.forEach((u, idx) => {
      if (!u?.email || typeof u.email !== 'string') return;
      const email = u.email.trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw Object.assign(new Error(`Alamat email pengguna tidak valid (${email || 'kosong'}).`), { status: 400 });
      }
      if (u._deleted === true || u.deleted === true) {
        if (email !== cleanActor) {
          deleteUserStmt.run(email);
          revokeAllSessionsStmt.run(now, email);
        }
        return;
      }
      incomingEmails.add(email);
      const existing = existingStmt.get(email);
      const rawPw = typeof u.password === 'string' ? u.password : '';
      const hasValidIncomingPw = Boolean(rawPw && rawPw !== '********');
      if (hasValidIncomingPw) {
        if (!rawPw.trim()) {
          throw Object.assign(new Error('Kata sandi tidak boleh hanya berisi spasi.'), { status: 400 });
        }
        if (rawPw.length < minPwLen || rawPw.length > 256) {
          throw Object.assign(new Error(`Kata sandi harus terdiri dari ${minPwLen} hingga 256 karakter.`), { status: 400 });
        }
      }
      const shouldUpdateExistingPw = hasValidIncomingPw && (
        u.passwordUpdatedByAdmin === true
        || (u.mustChangePassword === true && !existing?.must_change_password)
      );
      const pwHash = !existing
        ? (hasValidIncomingPw ? hashPassword(rawPw) : buildUniqueSeedPasswordHash())
        : (shouldUpdateExistingPw ? hashPassword(rawPw) : existing.password_hash);
      const mustChangePw = typeof u.mustChangePassword === 'boolean'
        ? (u.mustChangePassword ? 1 : 0)
        : (existing ? Number(existing.must_change_password) || 0 : 0);
      const role = ['superadmin_prp', 'pimpinan', 'kpi_only', 'dual', 'spi'].includes(u.role) ? u.role : 'kpi_only';
      if (role === 'dual' && (!existing || existing.role !== 'dual')) {
        throw Object.assign(
          new Error('Peran dual tidak didukung untuk akun baru. Gunakan kpi_only, spi, pimpinan, atau superadmin_prp.'),
          { status: 400 },
        );
      }
      const portals = ['kpi'];
      const picCodes = role === 'superadmin_prp' || role === 'pimpinan'
        ? []
        : (Array.isArray(u.picCodes) ? u.picCodes : []);
      let prevPicArr = [];
      if (existing?.pic_codes_json) {
        try {
          const parsed = JSON.parse(existing.pic_codes_json);
          if (Array.isArray(parsed)) prevPicArr = parsed;
        } catch {
          prevPicArr = [];
        }
      }
      const prevPicNorm = JSON.stringify(prevPicArr.map((c) => String(c || '').trim().toUpperCase()).sort());
      const nextPicNorm = JSON.stringify(picCodes.map((c) => String(c || '').trim().toUpperCase()).sort());
      const roleOrPicChanged = Boolean(existing && (existing.role !== role || prevPicNorm !== nextPicNorm));
      const nextStatus = u.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif';
      const rawAvatar = String(u.avatar || '').trim().toUpperCase();
      const derivedAvatar = rawAvatar && rawAvatar !== 'PIC'
        ? rawAvatar.slice(0, 4)
        : (role === 'superadmin_prp'
            ? 'ADM'
            : (role === 'pimpinan'
                ? 'PIMP'
                : (role === 'spi'
                    ? 'SPI'
                    : (picCodes.length > 0
                        ? String(picCodes[0]).trim().toUpperCase().slice(0, 4)
                        : String(u.shortName || u.name || email)
                            .replace(/[^a-zA-Z0-9]+/g, '')
                            .toUpperCase()
                            .slice(0, 4) || 'USR'))));
      const derivedShortName = String(
        u.shortName
        || (role === 'superadmin_prp'
            ? 'Admin'
            : role === 'pimpinan'
              ? (u.name || 'Pimpinan')
              : (picCodes[0] || u.name || email)),
      );
      const resolvedCreatedAt = existing
        ? (existing.created_at || null)
        : (typeof u.createdAt === 'string' && u.createdAt.trim() ? u.createdAt.trim() : now);
      upsertStmt.run(
        email,
        u.id || `user-${idx + 1}`,
        u.code || String(idx + 1).padStart(2, '0'),
        pwHash,
        String(u.name || email),
        derivedShortName,
        role,
        String(u.roleTitle || role),
        String(u.badge || (picCodes.length ? `PIC: ${picCodes.join(', ')}` : role.toUpperCase())),
        JSON.stringify(portals),
        JSON.stringify(picCodes),
        String(u.unit || ''),
        derivedAvatar,
        nextStatus,
        mustChangePw,
        resolvedCreatedAt,
        now,
      );
      if (existing && (nextStatus === 'Nonaktif' || shouldUpdateExistingPw || roleOrPicChanged)) {
        revokeAllSessionsStmt.run(now, email);
        if (shouldUpdateExistingPw) {
          db.prepare('UPDATE users SET password_updated_at = ? WHERE email = ?').run(Math.floor(Date.now() / 1000), email);
        }
      }
    });

    // Aturan Tata Kelola Superadmin Tunggal: pastikan tepat 1 akun Superadmin aktif (tidak boleh ganda atau nol)
    const superadminRows = db.prepare("SELECT email, status FROM users WHERE role = 'superadmin_prp'").all();
    const activeSuperadmins = superadminRows.filter((r) => r.status === 'Aktif');
    if (superadminRows.length > 1) {
      throw Object.assign(
        new Error('Aturan Tata Kelola: Akun Superadmin hanya boleh dimiliki oleh satu pihak tunggal agar tidak terjadi bentrok data dan konfigurasi.'),
        { status: 409 },
      );
    }
    if (activeSuperadmins.length === 0) {
      throw Object.assign(
        new Error('Minimal satu akun Superadmin aktif harus tetap tersedia.'),
        { status: 400 },
      );
    }

    db.exec('RELEASE SAVEPOINT sp_sync_users');
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT sp_sync_users');
      db.exec('RELEASE SAVEPOINT sp_sync_users');
    } catch {
      // Abaikan bila savepoint sudah ditutup
    }
    throw err;
  }
  appendAuditLog('PENGGUNA_DISINKRONKAN', `Sinkronisasi ${usersArray.length} akun pengguna`, actorEmail);
  return listAllUsers();
}

export function deleteUserByEmail(email, actorEmail = 'admin@itpln.ac.id') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || cleanEmail === String(actorEmail || '').trim().toLowerCase()) return false;
  const db = getDatabase();
  const nowIso = new Date().toISOString();
  const info = db.prepare('DELETE FROM users WHERE email = ?').run(cleanEmail);
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').run(nowIso, cleanEmail);
  if (info.changes > 0) {
    appendAuditLog('PENGGUNA_DIHAPUS', `Akun ${cleanEmail} dihapus oleh ${actorEmail}`, actorEmail);
    return true;
  }
  return false;
}

export function updateUserProfileByEmail(email, changes = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const existing = findUserByEmail(cleanEmail);
  if (!existing) return null;
  const db = getDatabase();
  const now = new Date().toISOString();
  const nextName = typeof changes.name === 'string' && changes.name.trim() ? changes.name.trim() : existing.name;
  const nextShortName = typeof changes.shortName === 'string' && changes.shortName.trim() ? changes.shortName.trim() : existing.shortName;
  const nextUnit = typeof changes.unit === 'string' ? changes.unit.trim() : existing.unit;
  const nextAvatar = typeof changes.avatar === 'string' && changes.avatar.trim() ? changes.avatar.trim().slice(0, 4) : existing.avatar;
  db.prepare(`
    UPDATE users
    SET name = ?, short_name = ?, unit = ?, avatar = ?, updated_at = ?
    WHERE email = ?
  `).run(nextName, nextShortName, nextUnit, nextAvatar, now, cleanEmail);
  appendAuditLog('PROFIL_DIPERBARUI', `Profil ${cleanEmail} diperbarui`, cleanEmail);
  return rowToUser(db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail));
}

export function changeUserPasswordByEmail(email, newPassword, keepJti = null) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !newPassword) return null;
  const existing = findUserByEmail(cleanEmail);
  if (!existing) return null;
  const db = getDatabase();
  const now = new Date().toISOString();
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare(`
    UPDATE users
    SET password_hash = ?, must_change_password = 0, password_updated_at = ?, updated_at = ?
    WHERE email = ?
  `).run(hashPassword(newPassword), nowSec, now, cleanEmail);
  if (keepJti) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND jti != ? AND revoked_at IS NULL').run(now, cleanEmail, keepJti);
  } else {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').run(now, cleanEmail);
  }
  appendAuditLog('PASSWORD_DIUBAH', `Kata sandi ${cleanEmail} diperbarui`, cleanEmail);
  return rowToUser(db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail));
}

export async function changeUserPasswordByEmailAsync(email, newPassword, keepJti = null) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !newPassword) return null;
  const existing = findUserByEmail(cleanEmail);
  if (!existing) return null;
  const newHash = await hashPasswordAsync(newPassword);
  const db = getDatabase();
  const now = new Date().toISOString();
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare(`
    UPDATE users
    SET password_hash = ?, must_change_password = 0, password_updated_at = ?, updated_at = ?
    WHERE email = ?
  `).run(newHash, nowSec, now, cleanEmail);
  if (keepJti) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND jti != ? AND revoked_at IS NULL').run(now, cleanEmail, keepJti);
  } else {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').run(now, cleanEmail);
  }
  appendAuditLog('PASSWORD_DIUBAH', `Kata sandi ${cleanEmail} diperbarui`, cleanEmail);
  return rowToUser(db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail));
}

export function recordUserLoginTimestamp(email, loginIso = new Date().toISOString()) {
  if (!email) return null;
  const cleanEmail = String(email).trim().toLowerCase();
  const db = getDatabase();
  db.prepare('UPDATE users SET last_login_at = ? WHERE email = ?').run(loginIso, cleanEmail);
  return rowToUser(db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail));
}

export const LIVE_SESSION_TTL_SECONDS = 75;

export function createSessionRecord({ jti, email, role, ip, userAgent, expiresAt }) {
  const db = getDatabase();
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowSec - 3600);
  } catch {
    // Abaikan pembersihan sesi kedaluwarsa bila terkunci sesaat
  }
  db.prepare(`
    INSERT OR REPLACE INTO sessions (jti, email, role, ip, user_agent, created_at, expires_at, revoked_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(jti, email.toLowerCase(), role, ip || '', userAgent || '', new Date().toISOString(), expiresAt, nowSec);
}

export function touchSessionActivity(jti, seenAtSec = Math.floor(Date.now() / 1000)) {
  if (!jti) return false;
  const db = getDatabase();
  try {
    const info = db
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE jti = ? AND revoked_at IS NULL')
      .run(Number(seenAtSec) || Math.floor(Date.now() / 1000), String(jti));
    return Number(info?.changes) > 0;
  } catch {
    return false;
  }
}

export function markSessionInactive(jti) {
  if (!jti) return false;
  const db = getDatabase();
  try {
    const info = db
      .prepare('UPDATE sessions SET last_seen_at = -1 WHERE jti = ? AND revoked_at IS NULL')
      .run(String(jti));
    return Number(info?.changes) > 0;
  } catch {
    return false;
  }
}

export function listActiveSessionsForEmail(email, excludeJti = null, { liveOnly = false, activeSseJtis = null, liveTtlSec = LIVE_SESSION_TTL_SECONDS } = {}) {
  if (!email) return [];
  const cleanEmail = String(email).trim().toLowerCase();
  const nowSec = Math.floor(Date.now() / 1000);
  const db = getDatabase();
  const rows = db
    .prepare('SELECT jti, email, role, ip, user_agent AS userAgent, created_at AS createdAt, expires_at AS expiresAt, last_seen_at AS lastSeenAt FROM sessions WHERE email = ? AND revoked_at IS NULL AND expires_at >= ? ORDER BY created_at DESC')
    .all(cleanEmail, nowSec);
  const filteredByExclude = excludeJti ? rows.filter((r) => r.jti !== excludeJti) : rows;
  if (!liveOnly) {
    return filteredByExclude;
  }
  const cutoffSec = nowSec - Math.max(15, Number(liveTtlSec) || LIVE_SESSION_TTL_SECONDS);
  return filteredByExclude.filter((row) => {
    if (activeSseJtis && typeof activeSseJtis.has === 'function' && activeSseJtis.has(row.jti)) {
      return true;
    }
    if (Number(row.lastSeenAt) === -1) {
      return false;
    }
    const lastSeen = Number(row.lastSeenAt) > 0
      ? Number(row.lastSeenAt)
      : Math.floor(Date.parse(String(row.createdAt || '')) / 1000);
    return Number.isFinite(lastSeen) && lastSeen >= cutoffSec;
  });
}

export function listAllActiveSessions({ liveTtlSec = LIVE_SESSION_TTL_SECONDS, includeAllUnexpired = false } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffSec = nowSec - Math.max(15, Number(liveTtlSec) || LIVE_SESSION_TTL_SECONDS);
  const db = getDatabase();
  const rows = db
    .prepare('SELECT jti, email, role, ip, user_agent AS userAgent, created_at AS createdAt, expires_at AS expiresAt, last_seen_at AS lastSeenAt FROM sessions WHERE revoked_at IS NULL AND expires_at >= ? ORDER BY created_at DESC LIMIT 200')
    .all(nowSec);
  if (includeAllUnexpired) {
    return rows.filter((row) => Number(row.lastSeenAt) !== -1);
  }
  return rows.filter((row) => {
    if (Number(row.lastSeenAt) === -1) return false;
    const lastSeen = Number(row.lastSeenAt) > 0
      ? Number(row.lastSeenAt)
      : Math.floor(Date.parse(String(row.createdAt || '')) / 1000);
    return Number.isFinite(lastSeen) && lastSeen >= cutoffSec;
  });
}

export function revokeOtherSessionsForEmail(email, keepJti) {
  if (!email) return 0;
  const cleanEmail = String(email).trim().toLowerCase();
  const db = getDatabase();
  const nowIso = new Date().toISOString();
  const info = keepJti
    ? db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND jti != ? AND revoked_at IS NULL').run(nowIso, cleanEmail, keepJti)
    : db.prepare('UPDATE sessions SET revoked_at = ? WHERE email = ? AND revoked_at IS NULL').run(nowIso, cleanEmail);
  return Number(info?.changes) || 0;
}

export function revokeNonAdminSessions() {
  const db = getDatabase();
  const nowIso = new Date().toISOString();
  const targets = db
    .prepare("SELECT jti, email FROM sessions WHERE revoked_at IS NULL AND LOWER(role) != 'superadmin_prp'")
    .all();
  if (!targets.length) {
    return { count: 0, jtis: [], emails: [] };
  }
  db.prepare("UPDATE sessions SET revoked_at = ? WHERE revoked_at IS NULL AND LOWER(role) != 'superadmin_prp'")
    .run(nowIso);
  return {
    count: targets.length,
    jtis: targets.map((r) => String(r.jti)).filter(Boolean),
    emails: [...new Set(targets.map((r) => String(r.email || '').trim().toLowerCase()).filter(Boolean))],
  };
}

export function revokeSessionRecord(jti, meta = {}) {
  if (!jti) return;
  const db = getDatabase();
  const nowIso = new Date().toISOString();
  const existing = db.prepare('SELECT jti FROM sessions WHERE jti = ?').get(jti);
  if (existing) {
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE jti = ?').run(nowIso, jti);
    return;
  }
  const expSec = Number(meta?.expiresAt) || (Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS);
  db.prepare(`
    INSERT OR REPLACE INTO sessions (jti, email, role, ip, user_agent, created_at, expires_at, revoked_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, -1)
  `).run(
    String(jti),
    String(meta?.email || '').trim().toLowerCase(),
    String(meta?.role || ''),
    String(meta?.ip || ''),
    String(meta?.userAgent || ''),
    nowIso,
    expSec,
    nowIso,
  );
}

export function getSessionRecordStatus(jti) {
  if (!jti) return 'missing';
  const db = getDatabase();
  const row = db.prepare('SELECT revoked_at, expires_at FROM sessions WHERE jti = ?').get(jti);
  if (!row) return 'missing';
  if (row.revoked_at) return 'revoked';
  const numericExp = Number(row.expires_at);
  const expSeconds = Number.isFinite(numericExp)
    ? numericExp
    : Math.floor(Date.parse(String(row.expires_at || '')) / 1000);
  return Number.isFinite(expSeconds) && expSeconds >= Math.floor(Date.now() / 1000)
    ? 'active'
    : 'expired';
}

export function isSessionActive(jti) {
  return getSessionRecordStatus(jti) === 'active';
}

export function readKvStore(key, fallback = null) {
  const db = getDatabase();
  const row = db.prepare('SELECT payload_json, version, checksum, updated_by, updated_at FROM kv_store WHERE store_key = ?').get(key);
  if (!row) return { value: fallback, version: 0, updatedAt: null, updatedBy: null };
  try {
    return {
      value: JSON.parse(row.payload_json),
      version: row.version,
      checksum: row.checksum,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
    };
  } catch {
    return { value: fallback, version: 0, updatedAt: null, updatedBy: null };
  }
}

export function readAllKvStores() {
  const db = getDatabase();
  const rows = db.prepare('SELECT store_key, payload_json, version, checksum, updated_by, updated_at FROM kv_store').all();
  const stores = {};
  const meta = {};
  for (const row of rows) {
    try {
      stores[row.store_key] = JSON.parse(row.payload_json);
      meta[row.store_key] = {
        version: row.version,
        checksum: row.checksum,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      };
    } catch {
      // Abaikan entri korup
    }
  }
  return { stores, meta };
}

export function writeKvStore(key, value, actorEmail = 'system') {
  const db = getDatabase();
  const serialized = JSON.stringify(value ?? null);
  const checksum = computeSha256(serialized);
  const now = new Date().toISOString();

  const existing = db.prepare('SELECT version, checksum FROM kv_store WHERE store_key = ?').get(key);
  if (existing && existing.checksum === checksum) {
    return { version: existing.version, checksum, changed: false, updatedAt: now };
  }

  const nextVersion = (existing?.version || 0) + 1;
  db.prepare(`
    INSERT INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(store_key) DO UPDATE SET
      payload_json = excluded.payload_json,
      version = excluded.version,
      checksum = excluded.checksum,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(key, serialized, nextVersion, checksum, actorEmail, now);

  return { version: nextVersion, checksum, changed: true, updatedAt: now };
}

export function readSpiAuditRecords() {
  const db = getDatabase();
  const rows = db.prepare('SELECT form_id, period, header_json, items_json, updated_by, updated_at FROM spi_audit_records ORDER BY updated_at DESC').all();
  const byForm = {};
  for (const row of rows) {
    try {
      byForm[row.form_id] = {
        formId: row.form_id,
        period: row.period,
        header: JSON.parse(row.header_json || '{}'),
        items: JSON.parse(row.items_json || '{}'),
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
      };
    } catch {
      // Abaikan entri korup
    }
  }
  const kvFallback = readKvStore('prp_spi_audit_v1', { byForm: {}, records: {} }).value;
  const kvMap = (kvFallback?.byForm && typeof kvFallback.byForm === 'object' && Object.keys(kvFallback.byForm).length > 0)
    ? kvFallback.byForm
    : (kvFallback?.records && typeof kvFallback.records === 'object' ? kvFallback.records : null);
  if (kvMap) {
    for (const [fId, entry] of Object.entries(kvMap)) {
      if (!byForm[fId] || String(entry?.updatedAt || '') > String(byForm[fId].updatedAt || '')) {
        byForm[fId] = entry;
      }
    }
  }
  return { byForm, records: byForm };
}

export function upsertSpiAuditRecord(formId, payload = {}, actorEmail = 'spi@itpln.ac.id', ip = '127.0.0.1', options = {}) {
  const cleanFormId = String(formId || payload.formId || 'global').trim();
  if (!cleanFormId) return null;
  const db = getDatabase();
  const existingRow = db.prepare('SELECT period, header_json, items_json FROM spi_audit_records WHERE form_id = ?').get(cleanFormId);
  let prevHeader = {};
  let prevItems = {};
  if (existingRow) {
    try { prevHeader = JSON.parse(existingRow.header_json || '{}'); } catch { prevHeader = {}; }
    try { prevItems = JSON.parse(existingRow.items_json || '{}'); } catch { prevItems = {}; }
  }
  const kvCurrent = readSpiAuditRecords();
  if (kvCurrent.byForm[cleanFormId]) {
    prevHeader = { ...(kvCurrent.byForm[cleanFormId].header || {}), ...prevHeader };
    prevItems = { ...(kvCurrent.byForm[cleanFormId].items || {}), ...prevItems };
  }

  const now = new Date().toISOString();
  const nextPeriod = String(payload.period || existingRow?.period || '2026').trim();
  const nextHeader = payload.header && typeof payload.header === 'object'
    ? { ...prevHeader, ...payload.header, updatedAt: now, updatedBy: actorEmail }
    : prevHeader;
  const nextItems = { ...prevItems };
  if (payload.items && typeof payload.items === 'object') {
    for (const [indId, itemVal] of Object.entries(payload.items)) {
      if (!indId || typeof itemVal !== 'object') continue;
      nextItems[indId] = {
        ...(nextItems[indId] || {}),
        ...itemVal,
        indicatorId: indId,
        updatedAt: now,
        updatedBy: actorEmail,
      };
    }
  }

  db.prepare(`
    INSERT INTO spi_audit_records (form_id, period, header_json, items_json, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(form_id) DO UPDATE SET
      period = excluded.period,
      header_json = excluded.header_json,
      items_json = excluded.items_json,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(
    cleanFormId,
    nextPeriod,
    JSON.stringify(nextHeader),
    JSON.stringify(nextItems),
    actorEmail,
    now,
  );

  const fullState = readSpiAuditRecords();
  const entry = {
    formId: cleanFormId,
    period: nextPeriod,
    header: nextHeader,
    items: nextItems,
    updatedBy: actorEmail,
    updatedAt: now,
  };
  fullState.byForm[cleanFormId] = entry;
  fullState.records = fullState.byForm;
  writeKvStore('prp_spi_audit_v1', fullState, actorEmail);
  if (!options?.skipAuditLog) {
    appendAuditLog(
      'SPI_AUDIT_REALTIME',
      `Auditor SPI memperbarui catatan/evaluasi audit KPI pada formulir ${cleanFormId} (Periode ${nextPeriod})`,
      actorEmail,
      ip,
    );
  }
  return entry;
}

export function deleteSpiAuditRecordForForm(formId, actorEmail = 'admin@itpln.ac.id') {
  const cleanFormId = String(formId || '').trim();
  if (!cleanFormId) return { deletedCount: 0, state: readSpiAuditRecords() };
  const db = getDatabase();
  const res = db.prepare('DELETE FROM spi_audit_records WHERE form_id = ?').run(cleanFormId);
  const fullState = readSpiAuditRecords();
  if (fullState.byForm && Object.prototype.hasOwnProperty.call(fullState.byForm, cleanFormId)) {
    delete fullState.byForm[cleanFormId];
  }
  if (fullState.records && Object.prototype.hasOwnProperty.call(fullState.records, cleanFormId)) {
    delete fullState.records[cleanFormId];
  }
  fullState.records = fullState.byForm;
  fullState.updatedAt = new Date().toISOString();
  writeKvStore('prp_spi_audit_v1', fullState, actorEmail);
  return {
    deletedCount: Number(res?.changes || 0),
    state: fullState,
  };
}

export function hasRecentDuplicateAudit(action, actor, windowMs = 4000, detailPrefix = '') {
  if (!action || !actor) return false;
  try {
    const db = getDatabase();
    const row = db
      .prepare('SELECT at, detail FROM audit_logs WHERE action = ? AND LOWER(actor) = ? ORDER BY seq DESC LIMIT 1')
      .get(String(action), String(actor).trim().toLowerCase());
    if (!row?.at) return false;
    const prevMs = Date.parse(row.at);
    if (!Number.isFinite(prevMs) || Date.now() - prevMs > Math.max(500, Number(windowMs) || 4000)) {
      return false;
    }
    if (detailPrefix && !String(row.detail || '').startsWith(detailPrefix)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function appendAuditLog(action, detail, actor = 'system', ip = '127.0.0.1') {
  const db = getDatabase();
  db.exec('SAVEPOINT sp_audit_log');
  try {
    const lastRow = db.prepare('SELECT entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1').get();
    const prevHash = lastRow?.entry_hash || 'GENESIS_PERFORMA_ITPLN_2026';
    const at = new Date().toISOString();
    const id = `aud_${crypto.randomUUID()}`;
    const cleanAction = String(action);
    const cleanDetail = String(detail);
    const cleanActor = String(actor);
    const cleanIp = String(ip || '');

    const info = db.prepare(`
      INSERT INTO audit_logs (id, action, detail, actor, ip, at, prev_hash, entry_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, cleanAction, cleanDetail, cleanActor, cleanIp, at, prevHash, 'pending');
    const seq = Number(info.lastInsertRowid);
    const canonical = JSON.stringify([prevHash, seq, id, cleanAction, cleanDetail, cleanActor, cleanIp, at]);
    const entryHash = `hmac_sha256:${signAuditHmacHex(canonical)}`;
    db.prepare('UPDATE audit_logs SET entry_hash = ? WHERE seq = ?').run(entryHash, seq);

    db.exec('RELEASE SAVEPOINT sp_audit_log');
    return { id, seq, action: cleanAction, detail: cleanDetail, actor: cleanActor, ip: cleanIp, at, prevHash, entryHash };
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT sp_audit_log');
      db.exec('RELEASE SAVEPOINT sp_audit_log');
    } catch {
      // Abaikan bila savepoint sudah dilepas
    }
    throw err;
  }
}

export function listAuditLogs(limit = 500) {
  const db = getDatabase();
  return db
    .prepare('SELECT id, seq, action, detail, actor, ip, at, prev_hash AS prevHash, entry_hash AS entryHash FROM audit_logs ORDER BY seq DESC LIMIT ?')
    .all(Math.min(1000, Math.max(1, Number(limit) || 500)));
}

export function listDistinctAuditActions() {
  const db = getDatabase();
  const rows = db.prepare('SELECT DISTINCT action FROM audit_logs WHERE action IS NOT NULL ORDER BY action ASC').all();
  return rows.map((r) => String(r.action || '')).filter(Boolean);
}

export function listDistinctAuditActors() {
  const db = getDatabase();
  const rows = db.prepare("SELECT DISTINCT actor FROM audit_logs WHERE actor IS NOT NULL AND TRIM(actor) != '' ORDER BY LOWER(actor) ASC").all();
  return rows.map((r) => String(r.actor || '').trim()).filter(Boolean);
}

function resolveAuditDateBoundIso(rawDate, boundary = 'start', tzOffsetMin = 0) {
  const text = String(rawDate || '').trim();
  if (!text) return '';
  if (text.includes('T')) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
  }
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const safeOffset = Number.isFinite(Number(tzOffsetMin))
    ? Math.max(-840, Math.min(840, Math.trunc(Number(tzOffsetMin))))
    : 0;
  const baseUtcMs = boundary === 'end'
    ? Date.UTC(y, m - 1, d, 23, 59, 59, 999)
    : Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  return new Date(baseUtcMs + safeOffset * 60000).toISOString();
}

export function queryAuditLogs({ action = '', actor = '', q = '', from = '', to = '', tzOffset = 0, limit = 500 } = {}) {
  const db = getDatabase();
  const where = [];
  const params = [];
  if (action && String(action).trim()) {
    where.push('action = ?');
    params.push(String(action).trim());
  }
  if (actor && String(actor).trim()) {
    where.push('LOWER(actor) = ?');
    params.push(String(actor).trim().toLowerCase());
  }
  const fromIso = resolveAuditDateBoundIso(from, 'start', tzOffset);
  if (fromIso) {
    where.push('at >= ?');
    params.push(fromIso);
  }
  const toIso = resolveAuditDateBoundIso(to, 'end', tzOffset);
  if (toIso) {
    where.push('at <= ?');
    params.push(toIso);
  }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim().toLowerCase()}%`;
    where.push('(LOWER(action) LIKE ? OR LOWER(detail) LIKE ? OR LOWER(actor) LIKE ? OR LOWER(at) LIKE ?)');
    params.push(like, like, like, like);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 500));
  const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereSql}`).get(...params);
  const entries = db
    .prepare(`SELECT id, seq, action, detail, actor, ip, at, prev_hash AS prevHash, entry_hash AS entryHash FROM audit_logs ${whereSql} ORDER BY seq DESC LIMIT ?`)
    .all(...params, safeLimit);
  return {
    totalCount: Number(totalRow?.cnt || 0),
    entries,
  };
}

export function listUserLoginSummaries() {
  const db = getDatabase();
  const users = listAllUsers();
  const loginRows = db
    .prepare("SELECT LOWER(actor) AS email, MAX(at) AS last_at, COUNT(*) AS login_count FROM audit_logs WHERE action = 'LOGIN_BERHASIL' GROUP BY LOWER(actor)")
    .all();
  const sessionRows = db
    .prepare('SELECT LOWER(email) AS email, MAX(created_at) AS last_at, COUNT(*) AS sess_count FROM sessions GROUP BY LOWER(email)')
    .all();
  const loginMap = new Map(loginRows.map((r) => [String(r.email || '').toLowerCase(), { lastAt: r.last_at, count: Number(r.login_count || 0) }]));
  const sessionMap = new Map(sessionRows.map((r) => [String(r.email || '').toLowerCase(), { lastAt: r.last_at, count: Number(r.sess_count || 0) }]));
  return users
    .map((u) => {
      const key = String(u.email || '').toLowerCase();
      const fromAudit = loginMap.get(key);
      const fromSessions = sessionMap.get(key);
      const bestAt = [u.lastLoginAt, fromAudit?.lastAt, fromSessions?.lastAt]
        .filter((ts) => ts && Number.isFinite(Date.parse(String(ts))))
        .sort()
        .pop() || null;
      const bestCount = Math.max(
        Number(fromAudit?.count || 0),
        Number(fromSessions?.count || 0),
        bestAt ? 1 : 0,
      );
      return {
        email: u.email,
        name: u.name,
        unit: u.unit || u.name,
        role: u.role,
        picCodes: u.picCodes || [],
        status: u.status,
        lastLoginAt: bestAt,
        loginCount: bestCount,
      };
    })
    .sort((a, b) => String(b.lastLoginAt || '').localeCompare(String(a.lastLoginAt || '')) || String(a.unit || '').localeCompare(String(b.unit || '')));
}

export function verifyAuditChain() {
  const db = getDatabase();
  const rows = db.prepare('SELECT seq, id, action, detail, actor, ip, at, prev_hash, entry_hash FROM audit_logs ORDER BY seq ASC').all();
  let expectedPrev = 'GENESIS_PERFORMA_ITPLN_2026';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, totalEntries: rows.length, brokenAtId: row.id };
    }
    const storedHash = String(row.entry_hash || '');
    if (storedHash.startsWith('hmac_sha256:')) {
      const providedHex = storedHash.slice('hmac_sha256:'.length);
      const canonical = JSON.stringify([
        row.prev_hash,
        Number(row.seq),
        row.id,
        row.action,
        row.detail,
        row.actor,
        row.ip ?? '',
        row.at,
      ]);
      if (!verifyAuditHmacHex(canonical, providedHex)) {
        return { valid: false, totalEntries: rows.length, brokenAtId: row.id };
      }
    } else {
      const recomputed = computeSha256(`${row.prev_hash}|${row.id}|${row.action}|${row.detail}|${row.actor}|${row.at}`);
      if (recomputed !== storedHash) {
        return { valid: false, totalEntries: rows.length, brokenAtId: row.id };
      }
    }
    expectedPrev = row.entry_hash;
  }
  return { valid: true, totalEntries: rows.length, headHash: expectedPrev };
}

const DEFAULT_BROADCAST_TTL_MS = 72 * 60 * 60 * 1000;

function isBroadcastExpired(broadcast, nowMs = Date.now()) {
  if (!broadcast) return true;
  if (broadcast.expiresAt) {
    const expMs = Date.parse(broadcast.expiresAt);
    if (Number.isFinite(expMs) && expMs < nowMs) return true;
    return false;
  }
  if (broadcast.createdAt) {
    const createdMs = Date.parse(broadcast.createdAt);
    if (Number.isFinite(createdMs) && nowMs - createdMs > DEFAULT_BROADCAST_TTL_MS) return true;
  }
  return false;
}

export function createBroadcast({
  title,
  message,
  priority = 'IMPORTANT',
  targetType = 'ALL',
  targetValue = '',
  actionUrl = '/internal',
  actionLabel = 'Buka Lembar Kerja',
  senderEmail,
  senderName,
  expiresAt = null,
}) {
  const db = getDatabase();
  const id = `bc_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  const effectiveExpiresAt = expiresAt || new Date(Date.now() + DEFAULT_BROADCAST_TTL_MS).toISOString();
  const cleanPriority = ['INFO', 'IMPORTANT', 'URGENT'].includes(priority) ? priority : 'IMPORTANT';
  const cleanTargetType = ['ALL', 'ROLE', 'PIC', 'USER'].includes(targetType) ? targetType : 'ALL';
  const cleanTargetValue = cleanTargetType === 'ALL' ? '' : String(targetValue || '').trim();

  db.prepare(`
    INSERT INTO broadcasts (
      id, title, message, priority, target_type, target_value,
      action_url, action_label, sender_email, sender_name, active, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    String(title || '').trim(),
    String(message || '').trim(),
    cleanPriority,
    cleanTargetType,
    cleanTargetValue,
    String(actionUrl || '/internal').trim(),
    String(actionLabel || 'Buka Ruang Kerja').trim(),
    String(senderEmail || 'admin@itpln.ac.id').toLowerCase(),
    String(senderName || 'Admin'),
    createdAt,
    effectiveExpiresAt,
  );

  appendAuditLog(
    'BROADCAST_DIKIRIM',
    `[${cleanPriority}] "${String(title).trim()}" -> ${cleanTargetType}${cleanTargetValue ? `:${cleanTargetValue}` : ''}`,
    senderEmail || 'admin@itpln.ac.id',
  );

  return getBroadcastById(id);
}

export function getBroadcastById(id, viewer = null) {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(id);
  if (!row) return null;
  let acks = db
    .prepare('SELECT user_email AS email, user_name AS name, unit, acked_at AS ackedAt FROM broadcast_acks WHERE broadcast_id = ? ORDER BY acked_at DESC')
    .all(id);
  if (viewer && viewer.role !== 'superadmin_prp') {
    const viewerEmail = String(viewer.email || '').trim().toLowerCase();
    acks = acks.filter((a) => String(a?.email || '').trim().toLowerCase() === viewerEmail);
  }
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    priority: row.priority,
    targetType: row.target_type,
    targetValue: row.target_value,
    actionUrl: row.action_url,
    actionLabel: row.action_label,
    senderEmail: row.sender_email,
    senderName: row.sender_name,
    active: Boolean(row.active),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acknowledgements: acks,
  };
}

export function doesBroadcastMatchUser(broadcast, user) {
  if (!broadcast || !broadcast.active) return false;
  if (isBroadcastExpired(broadcast)) return false;
  if (!user) return broadcast.targetType === 'ALL';
  const userEmail = String(user.email || '').trim().toLowerCase();
  const senderEmail = String(broadcast.senderEmail || '').trim().toLowerCase();
  if (broadcast.targetType === 'ALL') {
    // Siaran "Semua Akun" ditujukan untuk seluruh akun unit kerja & SPI,
    // bukan menumpuk banner pada Admin pengirim maupun akun pemantauan Pimpinan.
    return user.role !== 'superadmin_prp' && user.role !== 'pimpinan' && (!senderEmail || userEmail !== senderEmail);
  }
  if (broadcast.targetType === 'ROLE') {
    const tRole = String(broadcast.targetValue || '').trim().toLowerCase();
    const uRole = String(user.role || '').trim().toLowerCase();
    if (uRole === tRole) {
      return !senderEmail || userEmail !== senderEmail || tRole === 'superadmin_prp';
    }
    if (uRole === 'dual' && (tRole === 'kpi_only' || tRole === 'iku_only')) return true;
    return false;
  }
  if (broadcast.targetType === 'USER') {
    const targets = String(broadcast.targetValue || '')
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return Boolean(userEmail && targets.includes(userEmail));
  }
  if (broadcast.targetType === 'PIC') {
    const targetPics = String(broadcast.targetValue || '')
      .split(/[,;/+&]|\bdan\b/i)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const userPics = (user.picCodes || []).map((c) => String(c).trim().toUpperCase());
    return targetPics.some((code) => userPics.includes(code));
  }
  return false;
}

export function listBroadcastsForUser(user = null) {
  const db = getDatabase();
  const rows = db.prepare('SELECT id FROM broadcasts WHERE active = 1 ORDER BY created_at DESC LIMIT 50').all();
  const all = rows
    .map((r) => getBroadcastById(r.id, user))
    .filter((b) => b && !isBroadcastExpired(b));
  if (!user || user.role === 'superadmin_prp') return all;
  return all.filter((b) => doesBroadcastMatchUser(b, user));
}

export function acknowledgeBroadcast(broadcastId, user, ip = '127.0.0.1') {
  if (!broadcastId || !user?.email) return null;
  const db = getDatabase();
  const existing = getBroadcastById(broadcastId);
  if (!existing) return null;
  const emailLower = String(user.email || '').trim().toLowerCase();
  const alreadyAcked = Array.isArray(existing.acknowledgements)
    && existing.acknowledgements.some((a) => String(a?.email || '').trim().toLowerCase() === emailLower);
  if (alreadyAcked) {
    return { ...existing, alreadyAcknowledged: true };
  }
  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO broadcast_acks (broadcast_id, user_email, user_name, unit, acked_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    broadcastId,
    emailLower,
    user.name || user.email,
    user.unit || '',
    now,
  );
  const cleanName = String(user.name || '').trim();
  const cleanUnit = String(user.unit || '').trim();
  const actorLabel = cleanName && cleanUnit && cleanName.toLowerCase() !== cleanUnit.toLowerCase()
    ? `${cleanName} (${cleanUnit})`
    : (cleanName || cleanUnit || emailLower);
  appendAuditLog(
    'BROADCAST_DIBACA',
    `Konfirmasi baca siaran "${existing.title}" oleh ${actorLabel}`,
    emailLower,
    ip,
  );
  const updated = getBroadcastById(broadcastId);
  return updated ? { ...updated, alreadyAcknowledged: false } : null;
}

export function deleteBroadcast(broadcastId, actorEmail = 'admin@itpln.ac.id', ip = '127.0.0.1') {
  const db = getDatabase();
  const existing = getBroadcastById(broadcastId);
  if (!existing) return false;
  if (!existing.active) return true;
  db.prepare('UPDATE broadcasts SET active = 0 WHERE id = ?').run(broadcastId);
  appendAuditLog('BROADCAST_DIARSIPKAN', `Siaran "${existing.title}" dihentikan oleh Admin`, actorEmail, ip);
  return true;
}

export function deactivateAllBroadcasts(actorEmail = 'admin@itpln.ac.id', ip = '127.0.0.1') {
  const db = getDatabase();
  const activeRows = db.prepare('SELECT id, title FROM broadcasts WHERE active = 1').all();
  if (!activeRows.length) return { count: 0, ids: [] };
  db.prepare('UPDATE broadcasts SET active = 0 WHERE active = 1').run();
  const ids = activeRows.map((r) => String(r.id));
  appendAuditLog(
    'BROADCAST_DIARSIPKAN',
    `Seluruh ${activeRows.length} siaran aktif dihentikan serentak oleh Admin`,
    actorEmail,
    ip,
  );
  return { count: activeRows.length, ids };
}

const SERVER_BOOT_ID = `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

export const INTERNAL_KV_KEYS = new Set([
  'prp_vapid_keys_v1',
  'prp_web_push_subscriptions_v1',
  'prp_seed_initialized_v1',
  'prp_pic22_migration_v1',
  'prp_pic22_migration_v2',
  'prp_pimpinan_migration_v1',
]);

export function getRealtimeDigest(user = null) {
  const db = getDatabase();
  const kvRows = db
    .prepare('SELECT store_key, version, checksum, updated_at FROM kv_store')
    .all();

  const canReadSpiAudit = Boolean(user && ['superadmin_prp', 'spi'].includes(user.role));
  const kvVersions = {};
  let latestKvAt = '';
  for (const row of kvRows) {
    if (INTERNAL_KV_KEYS.has(row.store_key)) continue;
    if (row.store_key === 'prp_spi_audit_v1' && !canReadSpiAudit) continue;
    kvVersions[row.store_key] = {
      version: row.version,
      checksum: row.checksum,
      updatedAt: row.updated_at,
    };
    if (row.updated_at && String(row.updated_at) > latestKvAt) {
      latestKvAt = String(row.updated_at);
    }
  }

  const broadcasts = listBroadcastsForUser(user);
  const latestBc = broadcasts[0] || null;
  const bcSignature = broadcasts
    .map((b) => `${b.id}:${Array.isArray(b.acknowledgements) ? b.acknowledgements.length : 0}`)
    .sort()
    .join(',');
  let latestAuditSeq = 0;
  if (canReadSpiAudit) {
    const seqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM audit_logs').get();
    latestAuditSeq = Number(seqRow?.max_seq || 0);
  }
  const signatureParts = Object.entries(kvVersions)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v.version}:${String(v.checksum || '').slice(0, 10)}`);

  const digestHash = computeSha256(
    `${signatureParts.join('|')}|bc:${bcSignature}|aud:${latestAuditSeq}`,
  );

  return {
    digestHash,
    serverBootId: SERVER_BOOT_ID,
    kvVersions,
    latestKvAt: latestKvAt || null,
    activeBroadcastCount: broadcasts.length,
    latestBroadcastId: latestBc?.id || null,
    latestBroadcastAt: latestBc?.createdAt || null,
    serverTime: new Date().toISOString(),
  };
}

export function getDatabaseTelemetry() {
  const db = getDatabase();
  const activePath = resolvedDbPath || currentDbPath || DEFAULT_DB_PATH;
  const nowSec = Math.floor(Date.now() / 1000);
  const remoteStatus = getRemotePersistenceStatus();
  const localMode = activePath === ':memory:'
    ? 'in-memory'
    : (activePath.startsWith(os.tmpdir()) ? 'ephemeral-tmp' : 'persistent-file');
  const mode = remoteStatus.enabled ? remoteStatus.provider : localMode;
  const isPersistent = mode === 'persistent-file' || remoteStatus.enabled;
  const persistenceWarning = !isPersistent
    ? 'Server berjalan pada penyimpanan sementara (/tmp serverless) tanpa basis data jarak jauh. Konfigurasikan KV_REST_API_URL + KV_REST_API_TOKEN (Vercel KV/Upstash) atau TURSO_DATABASE_URL + TURSO_AUTH_TOKEN agar data dan akun baru bertahan 100% antar-sesi.'
    : '';

  let fileSizeBytes = 0;
  if (activePath && activePath !== ':memory:') {
    try {
      fileSizeBytes = fs.statSync(activePath).size;
    } catch {
      fileSizeBytes = 0;
    }
  }

  let journalMode = 'wal';
  try {
    const jm = db.prepare('PRAGMA journal_mode').get();
    journalMode = String(jm?.journal_mode || 'wal').toLowerCase();
  } catch {
    journalMode = 'wal';
  }

  let integrityOk = true;
  try {
    const qc = db.prepare('PRAGMA quick_check').get();
    integrityOk = String(qc?.quick_check || '').toLowerCase() === 'ok';
  } catch {
    integrityOk = false;
  }

  const usersCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt || 0);
  const activeUsersCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE status = 'Aktif'").get()?.cnt || 0);
  const activeSessionsCount = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE revoked_at IS NULL AND expires_at > ?').get(nowSec)?.cnt || 0,
  );
  const kvStoresCount = Number(
    db.prepare("SELECT COUNT(*) AS cnt FROM kv_store WHERE store_key NOT IN ('prp_vapid_keys_v1', 'prp_web_push_subscriptions_v1', 'prp_seed_initialized_v1', 'prp_pic22_migration_v1', 'prp_pic22_migration_v2', 'prp_pimpinan_migration_v1')").get()?.cnt || 0,
  );
  const broadcastsCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM broadcasts WHERE active = 1').get()?.cnt || 0);
  const spiAuditCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM spi_audit_records').get()?.cnt || 0);
  const auditLogsCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get()?.cnt || 0);
  const evidenceFilesCount = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM evidence_files WHERE deleted_at IS NULL').get()?.cnt || 0,
  );

  return {
    engine: remoteStatus.enabled ? `sqlite-wal+${remoteStatus.provider}` : 'sqlite-wal-acid',
    mode,
    persistent: isPersistent,
    warning: persistenceWarning,
    secretConfigured: isExplicitAppSecretConfigured(),
    remotePersistence: remoteStatus,
    dbFileName: activePath === ':memory:' ? ':memory:' : path.basename(activePath),
    fileSizeBytes,
    journalMode,
    integrityOk,
    tables: {
      users: usersCount,
      activeUsers: activeUsersCount,
      activeSessions: activeSessionsCount,
      kvStores: kvStoresCount,
      broadcasts: broadcastsCount,
      spiAuditRecords: spiAuditCount,
      auditLogs: auditLogsCount,
      evidenceFiles: evidenceFilesCount,
    },
  };
}

export function isPersistentStorageActive() {
  if (isRemotePersistenceEnabled()) return true;
  const activePath = resolvedDbPath || currentDbPath || DEFAULT_DB_PATH;
  return Boolean(activePath && activePath !== ':memory:' && !activePath.startsWith(os.tmpdir()));
}

function rowToEvidenceFile(row) {
  if (!row) return null;
  return {
    fileId: row.file_id,
    period: row.period,
    unitCode: row.unit_code,
    ownerEmail: row.owner_email,
    indicatorId: row.indicator_id,
    originalName: row.original_name,
    safeName: row.safe_name,
    relativePath: row.relative_path,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size) || 0,
    sha256Hash: row.sha256_hash,
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    deletedAt: row.deleted_at || null,
  };
}

export function insertEvidenceFileRecord(entry) {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO evidence_files (
      file_id, period, unit_code, owner_email, indicator_id,
      original_name, safe_name, relative_path, mime_type, file_size,
      sha256_hash, uploaded_by, uploaded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.fileId,
    entry.period,
    entry.unitCode,
    entry.ownerEmail,
    entry.indicatorId,
    entry.originalName,
    entry.safeName,
    entry.relativePath,
    entry.mimeType,
    Number(entry.fileSize) || 0,
    entry.sha256Hash,
    entry.uploadedBy,
    entry.uploadedAt,
  );
  return getEvidenceFileById(entry.fileId);
}

export function deleteEvidenceFileRecordById(fileId) {
  if (!fileId) return false;
  const db = getDatabase();
  const info = db.prepare('DELETE FROM evidence_files WHERE file_id = ?').run(String(fileId));
  return Number(info?.changes || 0) > 0;
}

export function getEvidenceFileById(fileId) {
  if (!fileId) return null;
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM evidence_files WHERE file_id = ?').get(String(fileId));
  return rowToEvidenceFile(row);
}

export function listEvidenceFiles({ period = '', unitCode = '', ownerEmail = '', indicatorId = '' } = {}) {
  const db = getDatabase();
  const clauses = ['deleted_at IS NULL'];
  const params = [];
  if (period) {
    clauses.push('period = ?');
    params.push(String(period));
  }
  if (unitCode) {
    clauses.push('unit_code = ?');
    params.push(String(unitCode).toUpperCase());
  }
  if (ownerEmail) {
    clauses.push('owner_email = ?');
    params.push(String(ownerEmail).toLowerCase());
  }
  if (indicatorId) {
    clauses.push('indicator_id = ?');
    params.push(String(indicatorId).trim());
  }
  const rows = db
    .prepare(`SELECT * FROM evidence_files WHERE ${clauses.join(' AND ')} ORDER BY uploaded_at DESC LIMIT 500`)
    .all(...params);
  return rows.map(rowToEvidenceFile);
}

export function deleteEvidenceFilesForPeriod({ period = '', fileIds = [], keepFileIds = new Set() } = {}) {
  const db = getDatabase();
  const keepSet = keepFileIds instanceof Set
    ? new Set([...keepFileIds].map((id) => String(id || '').trim()).filter(Boolean))
    : new Set((Array.isArray(keepFileIds) ? keepFileIds : []).map((id) => String(id || '').trim()).filter(Boolean));
  const candidateRows = new Map();
  const cleanIds = [...new Set((Array.isArray(fileIds) ? fileIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
  for (const fid of cleanIds) {
    if (keepSet.has(fid)) continue;
    const row = db.prepare('SELECT * FROM evidence_files WHERE file_id = ? AND deleted_at IS NULL').get(fid);
    if (row) candidateRows.set(row.file_id, rowToEvidenceFile(row));
  }
  const cleanPeriod = String(period || '').trim();
  if (cleanPeriod) {
    const rowsByPeriod = db.prepare('SELECT * FROM evidence_files WHERE period = ? AND deleted_at IS NULL').all(cleanPeriod);
    for (const row of rowsByPeriod) {
      if (!row?.file_id || keepSet.has(String(row.file_id))) continue;
      candidateRows.set(row.file_id, rowToEvidenceFile(row));
    }
  }
  const records = [...candidateRows.values()];
  if (records.length === 0) {
    return { deletedCount: 0, records: [] };
  }
  const now = new Date().toISOString();
  const stmt = db.prepare('UPDATE evidence_files SET deleted_at = ? WHERE file_id = ? AND deleted_at IS NULL');
  let deletedCount = 0;
  for (const rec of records) {
    const info = stmt.run(now, rec.fileId);
    deletedCount += Number(info?.changes || 0);
  }
  return { deletedCount, records };
}

export function runDatabaseCheckpoint(actorEmail = 'system', ip = '127.0.0.1') {
  const db = getDatabase();
  const checkpointedAt = new Date().toISOString();
  let integrity = 'ok';
  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  } catch {
    // Abaikan untuk database in-memory
  }
  try {
    const qc = db.prepare('PRAGMA quick_check').get();
    integrity = String(qc?.quick_check || 'ok').toLowerCase();
  } catch {
    integrity = 'error';
  }
  if (actorEmail && actorEmail !== 'system') {
    appendAuditLog(
      'DB_WAL_CHECKPOINT',
      `Verifikasi integritas basis data (${integrity}) & WAL checkpoint dijalankan oleh ${actorEmail}`,
      actorEmail,
      ip,
    );
  }
  return {
    ok: integrity === 'ok',
    integrity,
    checkpointedAt,
    database: getDatabaseTelemetry(),
  };
}

export function getPublicPortalMetadata() {
  const db = getDatabase();
  const sysConfig = readKvStore('prp_system_config', DEFAULT_SYSTEM_CONFIG_SEED).value || DEFAULT_SYSTEM_CONFIG_SEED;
  const periodsRaw = readKvStore('prp_periods', DEFAULT_PERIODS_SEED).value;
  const periods = Array.isArray(periodsRaw) && periodsRaw.length > 0 ? periodsRaw : DEFAULT_PERIODS_SEED;
  const activePeriod = periods.find((p) => p?.status === 'Active') || periods[0] || DEFAULT_PERIODS_SEED[0];

  const rows = db
    .prepare("SELECT id, code, email, name, short_name, role, role_title, badge, pic_codes_json, unit, avatar, status FROM users WHERE status = 'Aktif' ORDER BY code ASC, email ASC")
    .all();

  const units = rows.map((row) => {
    let picCodes = [];
    try {
      picCodes = JSON.parse(row.pic_codes_json || '[]');
    } catch {
      picCodes = [];
    }
    return {
      id: row.id,
      code: row.code || '',
      email: row.email,
      name: row.name,
      shortName: row.short_name || row.name,
      role: row.role,
      roleTitle: row.role_title || row.role,
      picCodes,
      unit: row.unit || '',
      avatar: row.avatar || 'USR',
      status: 'Aktif',
    };
  });

  const telemetry = getDatabaseTelemetry();

  return {
    institutionName: String(sysConfig.institutionName || 'Institut Teknologi PLN'),
    maintenanceMode: Boolean(sysConfig.maintenanceMode),
    maintenanceMessage: String(sysConfig.maintenanceMessage || DEFAULT_SYSTEM_CONFIG_SEED.maintenanceMessage),
    activePeriod: {
      id: String(activePeriod.id || '2026'),
      label: String(activePeriod.label || 'Tahun Akademik 2025/2026'),
      status: String(activePeriod.status || 'Active'),
      inputOpen: Boolean(activePeriod.inputOpen),
    },
    accountCount: units.length,
    units,
    database: {
      mode: telemetry.mode,
      persistent: telemetry.persistent,
      ready: telemetry.integrityOk,
    },
  };
}
