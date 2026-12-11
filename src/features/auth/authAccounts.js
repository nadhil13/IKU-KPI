import { readScopedJson } from '../../lib/scopedStorage.js';

// Direktori akun resmi khusus portal Key Performance Indicator (KPI) PERFORMA ITPLN.
// Akun Admin dan akun Unit Kerja PRP dipisahkan menjadi dua entitas berbeda tanpa otoritas ganda.
export const MOCK_ACCOUNTS = [
  {
    id: 'user-admin',
    code: '01',
    email: 'admin@itpln.ac.id',
    password: 'password',
    name: 'Admin',
    shortName: 'Admin',
    role: 'superadmin_prp',
    roleTitle: 'Admin',
    badge: 'ADMIN',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Administrator Sistem KPI',
    avatar: 'ADM',
    description: 'Otoritas terpusat peninjauan capaian, pemberian catatan koreksi eviden per baris, pengesahan dan pembatalan sah, serta tata kelola sistem KPI.',
  },
  {
    id: 'user-kpi-prp',
    code: '02',
    email: 'prp.unit@itpln.ac.id',
    password: 'password',
    name: 'Pusat Perencanaan dan Pengembangan (PRP)',
    shortName: 'PRP',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PRP',
    badge: 'UNIT: PRP',
    allowedPortals: ['kpi'],
    picCodes: ['PRP'],
    unit: 'Pusat Perencanaan dan Pengembangan (PRP)',
    avatar: 'PRP',
    description: 'Unit kerja penginput indikator kinerja KPI milik Pusat Perencanaan dan Pengembangan (PRP).',
  },
  {
    id: 'user-kpi-spi',
    code: '03',
    email: 'spi@itpln.ac.id',
    password: 'password',
    name: 'Satuan Pengawasan Internal (SPI)',
    shortName: 'SPI',
    role: 'spi',
    roleTitle: 'Satuan Pengawasan Internal (SPI)',
    badge: 'UNIT SPI',
    allowedPortals: ['kpi'],
    picCodes: ['SPI'],
    unit: 'Satuan Pengawasan Internal (SPI)',
    avatar: 'SPI',
    description: 'Unit penginput KPI mandiri SPI serta pemeriksa rekapitulasi capaian dan berkas eviden seluruh unit kerja yang telah disahkan Admin.',
  },
  {
    id: 'user-kpi-ppa',
    code: '04',
    email: 'ppa@itpln.ac.id',
    password: 'password',
    name: 'Pusat Pelayanan Akademik (PPA)',
    shortName: 'PPA',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PPA',
    badge: 'UNIT: PPA',
    allowedPortals: ['kpi'],
    picCodes: ['PPA'],
    unit: 'Pusat Pelayanan Akademik (PPA)',
    avatar: 'PPA',
    description: 'PIC Utama indikator penerimaan mahasiswa baru pada Perspektif Keberlanjutan.',
  },
  {
    id: 'user-kpi-bakt',
    code: '05',
    email: 'bakt@itpln.ac.id',
    password: 'password',
    name: 'Biro Akuntansi (BAKT)',
    shortName: 'BAKT',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BAKT',
    badge: 'UNIT: BAKT',
    allowedPortals: ['kpi'],
    picCodes: ['BAKT'],
    unit: 'Biro Akuntansi (BAKT)',
    avatar: 'BAKT',
    description: 'PIC Utama indikator realisasi pendapatan, efisiensi biaya operasi, dan ketepatan laporan keuangan.',
  },
  {
    id: 'user-kpi-bag',
    code: '06',
    email: 'bag@itpln.ac.id',
    password: 'password',
    name: 'Biro Anggaran (BAG)',
    shortName: 'BAG',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BAG',
    badge: 'UNIT: BAG',
    allowedPortals: ['kpi'],
    picCodes: ['BAG'],
    unit: 'Biro Anggaran (BAG)',
    avatar: 'BAG',
    description: 'PIC Utama ketepatan waktu dokumen RKA serta Co-PIC kolaborasi anggaran.',
  },
  {
    id: 'user-kpi-bku',
    code: '07',
    email: 'bku@itpln.ac.id',
    password: 'password',
    name: 'Biro Keuangan (BKU)',
    shortName: 'BKU',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKU',
    badge: 'UNIT: BKU',
    allowedPortals: ['kpi'],
    picCodes: ['BKU'],
    unit: 'Biro Keuangan (BKU)',
    avatar: 'BKU',
    description: 'PIC Utama indikator kesehatan arus kas dari aktivitas operasi.',
  },
  {
    id: 'user-kpi-pjm',
    code: '08',
    email: 'pjm@itpln.ac.id',
    password: 'password',
    name: 'Pusat Jaminan Mutu (PJM)',
    shortName: 'PJM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja PJM',
    badge: 'UNIT: PJM',
    allowedPortals: ['kpi'],
    picCodes: ['PJM'],
    unit: 'Pusat Jaminan Mutu (PJM)',
    avatar: 'PJM',
    description: 'PIC Utama indikator tata kelola SOP, kepuasan pengajaran (EDOM), dan kepuasan layanan kampus.',
  },
  {
    id: 'user-kpi-bpka',
    code: '09',
    email: 'bpka@itpln.ac.id',
    password: 'password',
    name: 'Biro Pengembangan Karir & Alumni (BPKA)',
    shortName: 'BPKA',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPKA',
    badge: 'UNIT: BPKA',
    allowedPortals: ['kpi'],
    picCodes: ['BPKA'],
    unit: 'Biro Pengembangan Karir & Alumni (BPKA)',
    avatar: 'BPKA',
    description: 'PIC Utama indikator Tracer Study dan penerimaan lulusan melalui program kerjasama offtaker.',
  },
  {
    id: 'user-kpi-bkk',
    code: '10',
    email: 'bkk@itpln.ac.id',
    password: 'password',
    name: 'Biro Kemahasiswaan & Konseling (BKK)',
    shortName: 'BKK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKK',
    badge: 'UNIT: BKK',
    allowedPortals: ['kpi'],
    picCodes: ['BKK'],
    unit: 'Biro Kemahasiswaan & Konseling (BKK)',
    avatar: 'BKK',
    description: 'PIC Utama indikator mahasiswa berprestasi tingkat nasional dan internasional.',
  },
  {
    id: 'user-kpi-bkai',
    code: '11',
    email: 'bkai@itpln.ac.id',
    password: 'password',
    name: 'Biro Kerja Sama Akademik Internasional (BKAI)',
    shortName: 'BKAI',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKAI',
    badge: 'UNIT: BKAI',
    allowedPortals: ['kpi'],
    picCodes: ['BKAI'],
    unit: 'Biro Kerja Sama Akademik Internasional (BKAI)',
    avatar: 'BKAI',
    description: 'PIC Utama indikator kerjasama program internasional dengan perguruan tinggi luar negeri.',
  },
  {
    id: 'user-kpi-bpik',
    code: '12',
    email: 'bpik@itpln.ac.id',
    password: 'password',
    name: 'Biro Pemasaran, Informasi & Komunikasi (BPIK)',
    shortName: 'BPIK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPIK',
    badge: 'UNIT: BPIK',
    allowedPortals: ['kpi'],
    picCodes: ['BPIK'],
    unit: 'Biro Pemasaran, Informasi & Komunikasi (BPIK)',
    avatar: 'BPIK',
    description: 'PIC Utama efektivitas penjaringan calon mahasiswa baru dari sekolah unggulan dan seleksi industri/pemda.',
  },
  {
    id: 'user-kpi-fak',
    code: '13',
    email: 'fak@itpln.ac.id',
    password: 'password',
    name: 'Fakultas & Program Studi (FAK)',
    shortName: 'FAK',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja Fakultas (FAK)',
    badge: 'UNIT: FAK',
    allowedPortals: ['kpi'],
    picCodes: ['FAK'],
    unit: 'Fakultas & Program Studi (FAK)',
    avatar: 'FAK',
    description: 'PIC Utama indikator penerapan kurikulum OBE dan peningkatan akreditasi program studi.',
  },
  {
    id: 'user-kpi-lppm',
    code: '14',
    email: 'lppm@itpln.ac.id',
    password: 'password',
    name: 'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)',
    shortName: 'LPPM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja LPPM',
    badge: 'UNIT: LPPM',
    allowedPortals: ['kpi'],
    picCodes: ['LPPM'],
    unit: 'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)',
    avatar: 'LPPM',
    description: 'PIC Utama indikator penelitian, publikasi ilmiah, sitasi, PKM, HKI, dan kapasitas reviewer dosen.',
  },
  {
    id: 'user-kpi-sdm',
    code: '15',
    email: 'sdm@itpln.ac.id',
    password: 'password',
    name: 'Bagian Sumber Daya Manusia (SDM)',
    shortName: 'SDM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja SDM',
    badge: 'UNIT: SDM',
    allowedPortals: ['kpi'],
    picCodes: ['SDM'],
    unit: 'Bagian Sumber Daya Manusia (SDM)',
    avatar: 'SDM',
    description: 'PIC Utama indikator peningkatan kualitas jabatan fungsional dosen.',
  },
  {
    id: 'user-kpi-bkan',
    code: '16',
    email: 'bkan@itpln.ac.id',
    password: 'password',
    name: 'Biro Kerja Sama Akademik Nasional (BKAN)',
    shortName: 'BKAN',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKAN',
    badge: 'UNIT: BKAN',
    allowedPortals: ['kpi'],
    picCodes: ['BKAN'],
    unit: 'Biro Kerja Sama Akademik Nasional (BKAN)',
    avatar: 'BKAN',
    description: 'PIC Utama indikator kerjasama akademik nasional dengan industri dan perguruan tinggi.',
  },
  {
    id: 'user-kpi-bpti',
    code: '17',
    email: 'bpti@itpln.ac.id',
    password: 'password',
    name: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    shortName: 'BPTI',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPTI',
    badge: 'UNIT: BPTI',
    allowedPortals: ['kpi'],
    picCodes: ['BPTI'],
    unit: 'Biro Pengembangan Teknologi Informasi (BPTI)',
    avatar: 'BPTI',
    description: 'PIC Utama indikator integrasi sistem informasi akademik dan keuangan (Siakad & SimKug).',
  },
  {
    id: 'user-kpi-wbs',
    code: '18',
    email: 'wbs@itpln.ac.id',
    password: 'password',
    name: 'Unit Kepatuhan & Whistleblowing System (WBS)',
    shortName: 'WBS',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja WBS',
    badge: 'UNIT: WBS',
    allowedPortals: ['kpi'],
    picCodes: ['WBS'],
    unit: 'Unit Kepatuhan & Whistleblowing System (WBS)',
    avatar: 'WBS',
    description: 'PIC Utama indikator tindak lanjut rekomendasi audit dan kepatuhan Whistleblowing System.',
  },
  {
    id: 'user-kpi-bkm',
    code: '19',
    email: 'bkm@itpln.ac.id',
    password: 'password',
    name: 'Biro Kemahasiswaan (BKM)',
    shortName: 'BKM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BKM',
    badge: 'UNIT: BKM',
    allowedPortals: ['kpi'],
    picCodes: ['BKM'],
    unit: 'Biro Kemahasiswaan (BKM)',
    avatar: 'BKM',
    description: 'Unit kerja pengelola dan Co-PIC indikator layanan serta aktivitas kemahasiswaan ITPLN.',
  },
  {
    id: 'user-kpi-bsar',
    code: '20',
    email: 'bsar@itpln.ac.id',
    password: 'password',
    name: 'Biro Sarana & Prasarana (BSAR)',
    shortName: 'BSAR',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BSAR',
    badge: 'UNIT: BSAR',
    allowedPortals: ['kpi'],
    picCodes: ['BSAR'],
    unit: 'Biro Sarana & Prasarana (BSAR)',
    avatar: 'BSAR',
    description: 'Unit kerja pengelola dan Co-PIC kepuasan fasilitas sarana dan prasarana kampus.',
  },
  {
    id: 'user-kpi-bpad',
    code: '21',
    email: 'bpad@itpln.ac.id',
    password: 'password',
    name: 'Biro Pengelolaan Aset & Dukungan (BPAD)',
    shortName: 'BPAD',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BPAD',
    badge: 'UNIT: BPAD',
    allowedPortals: ['kpi'],
    picCodes: ['BPAD'],
    unit: 'Biro Pengelolaan Aset & Dukungan (BPAD)',
    avatar: 'BPAD',
    description: 'Unit kerja pengelola aset, logistik, dan dukungan layanan operasional kampus.',
  },
  {
    id: 'user-kpi-bsdm',
    code: '22',
    email: 'bsdm@itpln.ac.id',
    password: 'password',
    name: 'Biro Sumber Daya Manusia (BSDM)',
    shortName: 'BSDM',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja BSDM',
    badge: 'UNIT: BSDM',
    allowedPortals: ['kpi'],
    picCodes: ['BSDM'],
    unit: 'Biro Sumber Daya Manusia (BSDM)',
    avatar: 'BSDM',
    description: 'Unit kerja Co-PIC pengembangan kompetensi SDM dan tata kelola kepegawaian.',
  },
  {
    id: 'user-kpi-akuntansi',
    code: '23',
    email: 'akuntansi@itpln.ac.id',
    password: 'password',
    name: 'Tim Akuntansi & Pelaporan (Akuntansi)',
    shortName: 'Akuntansi',
    role: 'kpi_only',
    roleTitle: 'Unit Kerja Akuntansi',
    badge: 'UNIT: AKUNTANSI',
    allowedPortals: ['kpi'],
    picCodes: ['Akuntansi'],
    unit: 'Tim Akuntansi & Pelaporan (Akuntansi)',
    avatar: 'AKNT',
    description: 'Tim kolaborasi pencatatan dan kepatuhan pelaporan keuangan institusi.',
  },
  {
    id: 'user-pimpinan-rektor',
    code: '24',
    email: 'rektor@itpln.ac.id',
    password: 'password',
    name: 'Rektor ITPLN (R)',
    shortName: 'Rektor',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Rektor (R)',
    badge: 'PIMPINAN · R',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Rektorat ITPLN (R)',
    avatar: 'REKT',
    description: 'Akun pemantauan eksekutif Rektor (Hanya Lihat) untuk memantau Dashboard Eksekutif serta Capaian & Skor Institusi.',
  },
  {
    id: 'user-pimpinan-wr1',
    code: '25',
    email: 'wr1@itpln.ac.id',
    password: 'password',
    name: 'Wakil Rektor I (WR 1)',
    shortName: 'WR 1',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor I (WR 1)',
    badge: 'PIMPINAN · WR 1',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor I (WR 1)',
    avatar: 'WR1',
    description: 'Akun pemantauan eksekutif Wakil Rektor I (Hanya Lihat) untuk memantau progres capaian dan status indikator institusi.',
  },
  {
    id: 'user-pimpinan-wr2',
    code: '26',
    email: 'wr2@itpln.ac.id',
    password: 'password',
    name: 'Wakil Rektor II (WR 2)',
    shortName: 'WR 2',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor II (WR 2)',
    badge: 'PIMPINAN · WR 2',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor II (WR 2)',
    avatar: 'WR2',
    description: 'Akun pemantauan eksekutif Wakil Rektor II (Hanya Lihat) untuk memantau progres capaian dan status indikator institusi.',
  },
  {
    id: 'user-pimpinan-wr3',
    code: '27',
    email: 'wr3@itpln.ac.id',
    password: 'password',
    name: 'Wakil Rektor III (WR 3)',
    shortName: 'WR 3',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor III (WR 3)',
    badge: 'PIMPINAN · WR 3',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor III (WR 3)',
    avatar: 'WR3',
    description: 'Akun pemantauan eksekutif Wakil Rektor III (Hanya Lihat) untuk memantau progres capaian dan status indikator institusi.',
  },
  {
    id: 'user-pimpinan-wr4',
    code: '28',
    email: 'wr4@itpln.ac.id',
    password: 'password',
    name: 'Wakil Rektor IV (WR 4)',
    shortName: 'WR 4',
    role: 'pimpinan',
    roleTitle: 'Pimpinan · Wakil Rektor IV (WR 4)',
    badge: 'PIMPINAN · WR 4',
    allowedPortals: ['kpi'],
    picCodes: [],
    unit: 'Wakil Rektor IV (WR 4)',
    avatar: 'WR4',
    description: 'Akun pemantauan eksekutif Wakil Rektor IV (Hanya Lihat) untuk memantau progres capaian dan status indikator institusi.',
  },
];

export const getStoredUsers = () => {
  try {
    const stored = readScopedJson('prp_users', []);
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
};

export const portalsForRole = (role) =>
  ['superadmin_prp', 'pimpinan', 'kpi_only', 'spi', 'dual'].includes(role) ? ['kpi'] : [];

const LEGACY_ADMIN_LABELS = new Set([
  'direktorat perencanaan & pengembangan (prp)',
  'direktorat prp',
  'superadmin direktorat prp',
  'superadmin prp',
]);

export const readMergedUsers = () => {
  const merged = new Map(MOCK_ACCOUNTS.map((user) => [user.email.toLowerCase(), { ...user, status: 'Aktif' }]));
  getStoredUsers().forEach((user) => {
    if (typeof user?.email !== 'string') return;
    const email = user.email.trim().toLowerCase();
    if (!email || email === 'iku@itpln.ac.id' || email === 'kpi@itpln.ac.id' || user.role === 'iku_only') return;
    const base = merged.get(email);
    let nextRole = user.role === 'dual' ? 'kpi_only' : (user.role || base?.role || 'kpi_only');
    let nextPicCodes = Array.isArray(user.picCodes)
      ? user.picCodes
      : (Array.isArray(base?.picCodes) ? base.picCodes : []);
    const patch = { ...base, ...user, email, role: nextRole };
    const isServerManagedRecord = Boolean(
      user.hasServerPassword === true
      || (!Object.prototype.hasOwnProperty.call(user, 'password') && user.updatedAt),
    );
    if (isServerManagedRecord && !(user.passwordUpdatedByAdmin === true && user.password)) {
      delete patch.password;
      patch.hasServerPassword = true;
    }

    // Pastikan akun Admin murni berstatus Admin dan tidak lagi mewarisi kode PIC maupun label unit PRP
    if (nextRole === 'superadmin_prp') {
      nextPicCodes = [];
      if (!patch.name || LEGACY_ADMIN_LABELS.has(String(patch.name).trim().toLowerCase())) {
        patch.name = 'Admin';
      }
      if (!patch.shortName || LEGACY_ADMIN_LABELS.has(String(patch.shortName).trim().toLowerCase())) {
        patch.shortName = 'Admin';
      }
      if (!patch.roleTitle || LEGACY_ADMIN_LABELS.has(String(patch.roleTitle).trim().toLowerCase())) {
        patch.roleTitle = 'Admin';
      }
      if (!patch.unit || LEGACY_ADMIN_LABELS.has(String(patch.unit).trim().toLowerCase())) {
        patch.unit = 'Administrator Sistem KPI';
      }
      if (!patch.avatar || patch.avatar === 'PRP') {
        patch.avatar = 'ADM';
      }
      patch.badge = 'ADMIN';
    } else if (nextRole === 'pimpinan') {
      nextPicCodes = [];
      if (!patch.roleTitle) {
        patch.roleTitle = 'Pimpinan / Rektorat (Hanya Lihat)';
      }
      if (!patch.badge) {
        patch.badge = 'PIMPINAN';
      }
      if (!patch.avatar) {
        patch.avatar = 'PIMP';
      }
    } else if (nextRole === 'spi') {
      if (!nextPicCodes.some((c) => String(c).toUpperCase() === 'SPI')) {
        nextPicCodes = ['SPI', ...nextPicCodes];
      }
      patch.roleTitle = 'Satuan Pengawasan Internal (SPI)';
      patch.badge = 'UNIT SPI';
    } else if (email === 'prp.unit@itpln.ac.id') {
      if (!nextPicCodes.some((c) => String(c).toUpperCase() === 'PRP')) {
        nextPicCodes = ['PRP', ...nextPicCodes];
      }
      if (patch.name === 'Unit Pelaporan Manajemen PRP') {
        patch.name = 'Pusat Perencanaan dan Pengembangan (PRP)';
      }
      patch.shortName = 'PRP';
      patch.roleTitle = 'Unit Kerja PRP';
      patch.badge = 'UNIT: PRP';
      patch.unit = 'Pusat Perencanaan dan Pengembangan (PRP)';
      patch.avatar = 'PRP';
    }

    patch.picCodes = nextPicCodes;
    merged.set(email, patch);
  });

  return [...merged.values()].map((user) => ({
    ...user,
    picCodes: Array.isArray(user.picCodes) ? user.picCodes : [],
    allowedPortals: portalsForRole(user.role),
  }));
};
