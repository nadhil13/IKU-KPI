import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  Bell,
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  Lock,
  Printer,
  Radio,
  Settings2,
  ShieldCheck,
  Table2,
  Undo2,
  UploadCloud,
  Users,
} from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';

const EXCEL_COORD_GUIDE = [
  { col: 'A', name: 'Nomor Indikator', example: 'A3 = 1a', desc: 'Kode urut indikator pada perspektif A, B, C, atau D (mendukung Merge/Unmerge sel).' },
  { col: 'B', name: 'Indikator Kinerja', example: 'B3', desc: 'Pernyataan indikator KPI strategis atau operasional (mendukung Merge/Unmerge sel).' },
  { col: 'C', name: 'Penanggung Jawab (PIC)', example: 'C3 = PPA', desc: 'PIC Utama penginput data dan Co-PIC kolaborasi (dapat disesuaikan di Desainer).' },
  { col: 'D', name: 'Rumusan Capaian', example: 'D3, D4', desc: 'Label komponen pembilang, penyebut, atau realisasi sub-baris.' },
  { col: 'E', name: 'Isian Realisasi', example: 'E3, E4', desc: 'Sel angka realisasi yang diacu langsung oleh rumus (misal E3/E4*100).', userDesc: 'Angka realisasi kinerja yang diisi oleh PIC unit kerja untuk perhitungan capaian otomatis.' },
  { col: 'F', name: 'Bobot Poin', example: 'F3', desc: 'Bobot poin indikator terhadap total 100 poin institusi (atau bobot penalti pada bagian D).' },
  { col: 'G', name: 'Target 100%', example: 'G3', desc: 'Standar target 100% capaian indikator pada periode terkait.' },
  { col: 'H', name: 'Satuan', example: 'H3 = %', desc: 'Satuan pengukuran (%, Dokumen, Rasio, Hari, Miliar, Indeks).' },
  { col: 'I', name: 'Formula Excel', example: '=E3/E4*100', desc: 'Rumus dinamis berbasis koordinat sel Excel (khusus tampilan Admin & Desainer).' },
  { col: 'J - K', name: 'Capaian (%) & Skor', example: 'J3, K3', desc: 'Capaian >= 100% (Hijau), 90-99% (Kuning), < 90% (Merah / Perlu Evaluasi).' },
  { col: 'L', name: 'Bukti Eviden & Catatan', example: 'L3', desc: 'Berkas PDF/PNG/JPG/WEBP maksimal 2 MB atau tautan penyimpanan HTTPS (Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id).' },
];

const ADMIN_MODULE_GUIDES = [
  {
    code: 'ADM.01',
    icon: Layers,
    title: 'Dashboard Eksekutif KPI & Ekspor Laporan Resmi',
    route: '/internal/admin',
    routeLabel: 'Buka Dashboard Eksekutif',
    steps: [
      'Pantau skor institusi (0-100 poin), rata-rata capaian riil, progres keterisian indikator, serta sebaran status warna Hijau (>= 100%), Kuning (90-99%), dan Merah (< 90%).',
      'Gunakan filter Periode/Tahun, filter Perspektif (A-D), dan filter Status Warna untuk membedah indikator yang perlu perhatian evaluasi.',
      'Ekspor laporan resmi berformat Excel (.xlsx dua sheet dengan rumus SUM) atau PDF (.pdf) yang secara otomatis mencantumkan nama pencetak, tanggal cetak, dan waktu cetak di kanan bawah setiap halaman.',
    ],
  },
  {
    code: 'ADM.02',
    icon: Table2,
    title: 'Desainer Tabel KPI Dinamis (Multi-Periode & Merge Cell)',
    route: '/internal/admin/governance?tab=kpi-builder',
    routeLabel: 'Buka Desainer Tabel KPI',
    steps: [
      'Struktur 11 kolom utama (A s.d. K) tetap terjaga, sementara judul/label kolom dapat diubah namanya sesuai kebutuhan periode.',
      'Tambah periode/tahun baru (misalnya 2027) dengan opsi menyalin struktur periode sebelumnya atau merancang tabel baru sepenuhnya tanpa mengubah maupun menghapus data historis tahun sebelumnya.',
      'Kelola perspektif (tambah, ubah urutan naik/turun, atur bobot/penalti), sisipkan/duplikat/pindahkan/hapus baris indikator dan baris isian secara fleksibel, gunakan tombol Undo/Redo, serta aktifkan Merge Cell / Batal Merge Cell.',
      'Tulis rumus ala Excel pada formula bar (mendukung SUM, AVERAGE/AVG, MIN, MAX, ROUND, IF, ABS, rentang E3:E8, dan klik langsung sel untuk menyisipkan koordinat) dengan penyesuaian koordinat otomatis saat baris berubah.',
      'Gunakan tombol Reset Tabel (Kosongkan) untuk mengosongkan isi tabel sambil tetap menyisakan kerangka 11 kolom baku A..K dan 1 perspektif awal siap susun, atau tekan Balikkan Struktur Default untuk mengembalikan struktur resmi ITPLN (30 indikator, Perspektif A-D) kapan saja.',
    ],
  },
  {
    code: 'ADM.03',
    icon: ClipboardCheck,
    title: 'Pusat Review, Verifikasi Eviden, Sahkan, Batal Sahkan, & Kunci Final',
    route: '/internal/admin/governance?tab=submissions',
    routeLabel: 'Buka Pusat Review Admin',
    steps: [
      'Tinjau seluruh pengajuan unit kerja pada daftar konsolidasi dan filter berdasarkan status pengajuan.',
      'Pratinjau dan verifikasi berkas eviden (satu per satu atau Verifikasi Semua Bukti), atau kirim catatan revisi spesifik per indikator/dokumen bila diperlukan perbaikan.',
      'Tekan Sahkan Pengajuan agar data unit terbuka ke akun SPI, gunakan Batal Sahkan bila perlu menarik data kembali untuk revisi, atau tekan Kunci Final untuk penguncian permanen setelah pemeriksaan selesai.',
      'Gunakan tombol Unduh Berkas Eviden untuk mengunduh satu arsip ZIP tunggal beserta MANIFEST_EVIDEN.csv.',
    ],
  },
  {
    code: 'ADM.04',
    icon: Calendar,
    title: 'Periode, Tenggat Pengisian, & Reset Data Periode',
    route: '/internal/admin/governance?tab=periods',
    routeLabel: 'Buka Periode & Tenggat',
    steps: [
      'Buat, edit, aktifkan, atau arsipkan siklus evaluasi tahunan. Mengaktifkan periode baru akan otomatis menyediakan distribusi formulir KPI sehingga seluruh unit langsung dapat mengisi.',
      'Tetapkan tanggal dan jam tenggat pengisian; saat melewati tenggat, formulir unit terkunci otomatis secara realtime.',
      'Gunakan kontrol Reset Data Periode (berkonfirmasi) khusus saat pembersihan uji coba atau inisialisasi ulang siklus.',
    ],
  },
  {
    code: 'ADM.05',
    icon: Radio,
    title: 'Siaran Instruksi Realtime & Panel Notifikasi Global',
    route: '/internal/admin/governance?tab=notifications',
    routeLabel: 'Buka Panel Notifikasi',
    steps: [
      'Klik tombol Siaran Realtime di bilah atas untuk mengirim pengumuman mendesak ke seluruh unit, peran tertentu, atau unit PIC spesifik, lalu pantau daftar konfirmasi baca secara langsung.',
      'Buka Panel Notifikasi Global untuk menelusuri seluruh riwayat pengiriman unit, revisi, pengesahan, kunci final, dan konfirmasi baca siaran.',
    ],
  },
  {
    code: 'ADM.06',
    icon: Users,
    title: 'Manajemen Pengguna, Organisasi Unit, & Aturan Superadmin Tunggal',
    route: '/internal/users',
    routeLabel: 'Buka Manajemen Pengguna',
    steps: [
      'Kelola 4 peran resmi sistem: Admin (Superadmin Tunggal), Pimpinan / Rektorat (Rektor, WR 1, WR 2, WR 3, WR 4 berstatus Hanya Lihat), Unit Kerja KPI (PIC Utama), dan Unit SPI.',
      'Sistem menegakkan aturan Superadmin Tunggal (maksimal 1 akun aktif) untuk mencegah bentrok data dan konfigurasi.',
      'Akun Pimpinan langsung diarahkan ke Dashboard Eksekutif tanpa menu inputan, tanpa rincian isian/eviden, dan tanpa menu buku panduan.',
      'Atur katalog kode PIC dan struktur organisasi pada menu Manajemen Organisasi Unit serta pantau waktu login terakhir tiap akun.',
    ],
  },
  {
    code: 'ADM.07',
    icon: Settings2,
    title: 'Audit Trail, Integritas Basis Data, & Kebijakan Sistem',
    route: '/internal/admin/governance?tab=audit',
    routeLabel: 'Buka Audit Trail',
    steps: [
      'Saring jejak audit berdasarkan jenis aksi, pelaku, kata kunci, maupun rentang tanggal (termasuk filter satu hari penuh) serta ekspor log ke CSV.',
      'Jalankan Verifikasi & Checkpoint DB untuk memeriksa integritas rantai audit SHA-256 dan status penyimpanan SQLite WAL.',
      'Pada Kebijakan Sistem, atur nama institusi, panjang minimum kata sandi, kebijakan wajib bukti saat kirim, serta aktifkan/nonaktifkan Mode Pemeliharaan (Maintenance Mode).',
    ],
  },
];

const UNIT_CORE_INPUT_GUIDES = [
  {
    code: 'UNT.01',
    icon: Layers,
    title: 'Dashboard KPI Unit',
    route: '/internal/dashboard',
    routeLabel: 'Buka Dashboard Unit',
    steps: [
      'Pantau ringkasan progres pengisian indikator tanggung jawab unit Anda, skor kontribusi sementara, serta status pengajuan terkini (Draft, Menunggu Review, Perlu Revisi, Disahkan, atau Dikunci Final).',
      'Periksa indikator periode berjalan dan batas waktu (tenggat) agar pengiriman dilakukan sebelum lembar input terkunci.',
    ],
  },
  {
    code: 'UNT.02',
    icon: FileText,
    title: 'Pengisian Inputan KPI (PIC Utama & Co-PIC)',
    route: '/internal/kpi',
    routeLabel: 'Buka Inputan KPI',
    steps: [
      'Pilih periode evaluasi aktif pada bilah atas. Anda hanya dapat mengisi indikator yang menjadi tanggung jawab PIC Utama unit Anda; indikator Co-PIC bersifat kolaborasi informasional dan menampilkan capaian serta bukti resmi PIC Utama setelah disahkan Admin.',
      'Isi angka realisasi atau tanggal kepatuhan pada kolom Isian. Nilai draf tersimpan otomatis, dan capaian (%) serta warna status (Hijau >= 100%, Kuning 90-99%, Merah < 90%) terhitung seketika.',
      'Catatan: Kolom Formula Excel hanya ditampilkan pada sisi Admin; unit kerja cukup berfokus mengisi data realisasi yang akurat sesuai rumusan capaian.',
    ],
  },
  {
    code: 'UNT.03',
    icon: UploadCloud,
    title: 'Ketentuan Unggah Bukti Eviden (Maks. 2 MB) & Opsi Tautan Link',
    route: '/internal/kpi',
    routeLabel: 'Kelola Bukti Eviden',
    steps: [
      'Lampirkan bukti pendukung pada setiap indikator sebelum mengirim pengajuan (sesuai kebijakan wajib bukti).',
      'Format berkas yang diterima: PDF, PNG, JPG, dan WEBP dengan batas kapasitas maksimal 2 MB per berkas. Sistem otomatis menolak berkas melebihi 2 MB beserta peringatan batas kapasitas.',
      'Untuk dokumen berukuran lebih dari 2 MB yang tidak memungkinkan dikompres, gunakan opsi Tautan (Link) Dokumen dengan memasukkan alamat HTTPS resmi (Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id).',
    ],
  },
];

const UNIT_WORKFLOW_GUIDES = [
  {
    code: 'UNT.04',
    icon: CheckCircle2,
    title: 'Kirim Pengajuan, Tindak Lanjut Revisi, & Status Kunci Final',
    route: '/internal/kpi',
    routeLabel: 'Cek Status Pengajuan',
    steps: [
      'Setelah seluruh indikator terisi dan bukti lengkap, tekan Submit ke Sistem Pusat. Status berubah menjadi Menunggu Review dan formulir terkunci sementara.',
      'Apabila Admin mengirimkan catatan revisi, notifikasi muncul secara realtime dan lembar input terbuka kembali agar Anda dapat memperbaiki angka maupun mengganti bukti, lalu kirim ulang.',
      'Setelah disahkan Admin dan berstatus Dikunci Final, data tersimpan permanen dan tidak dapat diubah lagi oleh unit.',
    ],
  },
  {
    code: 'UNT.05',
    icon: Bell,
    title: 'Notifikasi Realtime, Siaran Instruksi, & Profil Unit',
    route: '/internal/profile',
    routeLabel: 'Buka Profil Unit',
    steps: [
      'Setiap notifikasi baru (distribusi formulir, siaran instruksi, revisi, maupun pengesahan) tampil sebagai pop-up pojok selama sekitar 5 detik dan tetap tersimpan pada ikon lonceng kanan atas sampai ditandai dibaca.',
      'Jika terdapat banner siaran instruksi dari Admin di bagian atas layar, baca pesannya dan tekan tombol konfirmasi baca agar tercatat resmi.',
      'Melalui menu Profil Unit, Anda dapat memperbarui nama tampilan dan mengganti kata sandi secara mandiri (wajib mengganti sandi sementara apabila kata sandi baru saja direset Admin).',
    ],
  },
  {
    code: 'UNT.06',
    icon: Lock,
    title: 'Ekspor Laporan Unit, Kosongkan Draf, & Keamanan Sesi',
    route: '/internal/profile',
    routeLabel: 'Kelola Keamanan Sesi',
    steps: [
      'Unduh salinan capaian unit dalam format Excel (.xlsx) atau PDF resmi dari lembar Inputan KPI untuk arsip internal unit kerja.',
      'Tombol Kosongkan Draf membersihkan seluruh angka draf, catatan unit, dan bukti belum terverifikasi pada sesi aktif (bukti yang sudah diverifikasi Admin tetap terlindungi).',
      'Jika muncul peringatan sesi ganda aktif atau Anda menggunakan perangkat bersama, gunakan tombol Keluar dari Semua Sesi pada menu Profil Unit untuk memutus seluruh sesi lain secara langsung.',
    ],
  },
];

const UNIT_MODULE_GUIDES = [...UNIT_CORE_INPUT_GUIDES, ...UNIT_WORKFLOW_GUIDES];

const SPI_EXTRA_GUIDES = [
  {
    code: 'SPI.01',
    icon: ShieldCheck,
    title: 'Dashboard Rekapitulasi Capaian & Eviden Seluruh Unit',
    route: '/internal/spi-rekap',
    routeLabel: 'Buka Rekapitulasi SPI',
    steps: [
      'Data dan bukti eviden unit lain hanya tampil setelah disahkan oleh Admin (status Disahkan / Dikunci Final).',
      'Lakukan pratinjau dokumen eviden, tetapkan Status Pemeriksaan SPI (Belum Diperiksa, Sesuai Bukti, Perlu Klarifikasi, Temuan Audit), serta tambahkan Catatan SPI tanpa mengubah vonis status pemeriksaan secara sepihak.',
      'Unduh seluruh eviden dalam satu arsip ZIP beserta manifest CSV, atau ekspor laporan resmi PDF dan Excel (.xlsx).',
    ],
  },
  {
    code: 'SPI.02',
    icon: FileText,
    title: 'Input Mandiri KPI SPI (PIC Utama & Kolaborasi Co-PIC)',
    route: '/internal/spi-kpi',
    routeLabel: 'Buka Input Mandiri SPI',
    steps: [
      'Isi capaian indikator kinerja milik unit SPI sendiri (tab Tugas PIC Utama, indikator D.6) beserta bukti dukung (maks. 2 MB per berkas atau tautan link dokumen) lalu kirim ke Admin untuk ditinjau dan disahkan.',
      'Gunakan tab Info Kolaborasi Co-PIC (indikator D.5) untuk memantau status pengesahan, catatan, dan bukti resmi yang telah disahkan dari unit PIC Utama terkait.',
    ],
  },
];

export default function UserManual() {
  const { currentUser } = useAuth();
  const pageRef = useRef(null);
  const isAdmin = currentUser?.role === 'superadmin_prp';
  const isSpi = currentUser?.role === 'spi';
  const isPimpinan = currentUser?.role === 'pimpinan';
  const [activeModule, setActiveModule] = useState(() => (isAdmin ? 'admin' : 'unit'));

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.manual-hero-item',
      revealGroups: [
        { selector: '.manual-card', stagger: 0.05 },
        { selector: '.manual-section', stagger: 0.055 },
      ],
    });
  }, [activeModule]);

  // Akun Pimpinan/Rektorat tidak memerlukan panduan khusus dan diarahkan langsung ke Dashboard Eksekutif
  if (isPimpinan) {
    return <Navigate to="/internal/executive" replace />;
  }

  // Semua peran non-Pimpinan memiliki 2 modul panduan terstruktur sesuai hak akses masing-masing:
  // - Admin: Modul 1 (Panduan Pengisian KPI Unit) + Modul 2 (Panduan Tata Kelola Admin).
  // - SPI: Modul 1 (Panduan Pengisian KPI Unit & SPI) + Modul 2 (Panduan Audit & Rekapitulasi SPI).
  // - Unit Kerja: Modul 1 (Panduan Pengisian KPI & Eviden) + Modul 2 (Pengajuan, Revisi, Ekspor & Profil Unit).
  const effectiveModule = isAdmin
    ? (activeModule === 'admin' ? 'admin' : 'unit')
    : isSpi
      ? (activeModule === 'spi' ? 'spi' : 'unit')
      : (activeModule === 'unit_workflow' ? 'unit_workflow' : 'unit');
  const isShowingAdminModule = effectiveModule === 'admin';
  const isShowingSpiModule = effectiveModule === 'spi';
  const isShowingUnitWorkflowModule = effectiveModule === 'unit_workflow';
  const roleLabel = isAdmin
    ? 'Admin'
    : isSpi
      ? 'Satuan Pengawasan Internal (SPI)'
      : `Unit Kerja (${(currentUser?.picCodes || []).join(', ') || currentUser?.unit || 'PIC'})`;

  const activeGuides = isShowingAdminModule
    ? ADMIN_MODULE_GUIDES
    : isShowingSpiModule
      ? SPI_EXTRA_GUIDES
      : isShowingUnitWorkflowModule
        ? UNIT_WORKFLOW_GUIDES
        : (isAdmin || isSpi ? UNIT_MODULE_GUIDES : UNIT_CORE_INPUT_GUIDES);

  const moduleHeading = isShowingAdminModule
    ? 'Modul 2: Panduan Tata Kelola Admin (Seluruh Menu)'
    : isShowingSpiModule
      ? 'Modul 2: Panduan Audit & Rekapitulasi SPI'
      : isShowingUnitWorkflowModule
        ? 'Modul 2: Pengajuan, Revisi, Ekspor & Keamanan Unit'
        : (isAdmin || isSpi
          ? 'Modul 1: Panduan Pengisian KPI Unit Kerja'
          : 'Modul 1: Panduan Pengisian KPI & Eviden Unit Kerja');

  const moduleDescription = isShowingAdminModule
    ? 'Panduan lengkap seluruh menu tata kelola sistem PERFORMA ITPLN bagi Admin, mulai dari Dashboard Eksekutif, Desainer Tabel Dinamis multi-periode, Pusat Review & Pengesahan, Siaran Realtime, Manajemen Pengguna & Superadmin Tunggal, hingga Audit Trail.'
    : isShowingSpiModule
      ? 'Panduan khusus Auditor SPI untuk meninjau Rekapitulasi Seluruh Unit tervalidasi Admin, mencatat status pemeriksaan per indikator, mengunduh arsip ZIP eviden, serta mengelola Input Mandiri KPI SPI (PIC Utama D.6 & Co-PIC D.5).'
      : isShowingUnitWorkflowModule
        ? 'Panduan lanjutan Unit Kerja untuk mengirim pengajuan KPI ke Admin, menindaklanjuti catatan revisi hingga status Dikunci Final, menanggapi notifikasi & siaran realtime, mengekspor arsip laporan unit, serta mengelola keamanan sesi.'
        : 'Panduan operasional pengisian KPI untuk Unit Kerja: memantau Dashboard Unit, mengisi nilai capaian sesuai PIC Utama & kolaborasi Co-PIC, serta melampirkan bukti eviden (maks. 2 MB atau tautan Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id).';

  return (
    <div ref={pageRef} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', paddingBottom: '2.5rem', color: '#072534' }}>
      <header
        style={{
          paddingBottom: '1.25rem',
          borderBottom: '2px solid #094E68',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div className="manual-hero-item">
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              fontFamily: 'var(--ent-mono)',
              fontSize: '0.68rem',
              fontWeight: 800,
              color: '#0E7480',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
            }}
          >
            <BookOpen size={14} />
            <span>PANDUAN PENGGUNAAN (2 MODUL) · {roleLabel}</span>
          </div>
          <h1
            style={{
              margin: '0.35rem 0 0',
              fontFamily: 'Outfit, sans-serif',
              fontSize: 'clamp(1.65rem, 3vw, 2.35rem)',
              fontWeight: 800,
              letterSpacing: '-0.03em',
              color: '#072534',
            }}
          >
            {moduleHeading}
          </h1>
          <p style={{ margin: '0.55rem 0 0', fontSize: '0.88rem', color: '#334155', maxWidth: '760px', lineHeight: 1.6 }}>
            {moduleDescription}
          </p>
        </div>

        <div className="manual-hero-item" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {isAdmin ? (
            <>
              <Link to="/internal/admin/governance?tab=kpi-builder" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <Table2 size={15} />
                <span>Desainer Tabel KPI</span>
              </Link>
              <Link to="/internal/admin/governance?tab=submissions" className="ent-btn ent-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <ShieldCheck size={15} />
                <span>Pusat Review Admin</span>
              </Link>
            </>
          ) : isSpi ? (
            <>
              <Link to="/internal/spi-kpi" className="ent-btn ent-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <FileText size={15} />
                <span>Input Mandiri KPI SPI</span>
              </Link>
              <Link to="/internal/spi-rekap" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <Layers size={15} />
                <span>Rekapitulasi Seluruh Unit</span>
              </Link>
            </>
          ) : (
            <>
              <Link to="/internal/kpi" className="ent-btn ent-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <FileText size={15} />
                <span>Mulai Inputan KPI</span>
              </Link>
              <Link to="/internal/dashboard" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <Layers size={15} />
                <span>Dashboard KPI Unit</span>
              </Link>
            </>
          )}
        </div>
      </header>

      {/* Switcher Modul Panduan: Modul 1 (Pengisian KPI Unit) tampil untuk semua peran non-Pimpinan */}
      <section
        aria-label="Pemilih Modul Panduan Penggunaan"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.85rem',
          padding: '0.9rem 1.1rem',
          borderRadius: '8px',
          background: '#F7FAFB',
          border: '1px solid #CBD5E1',
        }}
      >
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }} role="tablist" aria-label="Modul Panduan">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveModule === 'unit'}
            onClick={() => setActiveModule('unit')}
            className={effectiveModule === 'unit' ? 'ent-btn ent-btn-primary' : 'ent-btn'}
            style={{ minHeight: '44px' }}
          >
            <FileText size={15} />
            <span>{isAdmin || isSpi ? 'Modul 1: Panduan Pengisian KPI (Unit Kerja)' : 'Modul 1: Panduan Pengisian KPI & Eviden'}</span>
          </button>
          {!isAdmin && !isSpi && (
            <button
              type="button"
              role="tab"
              aria-selected={isShowingUnitWorkflowModule}
              onClick={() => setActiveModule('unit_workflow')}
              className={isShowingUnitWorkflowModule ? 'ent-btn ent-btn-primary' : 'ent-btn'}
              style={{ minHeight: '44px' }}
            >
              <CheckCircle2 size={15} />
              <span>Modul 2: Pengajuan, Revisi, Ekspor &amp; Profil</span>
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              role="tab"
              aria-selected={isShowingAdminModule}
              onClick={() => setActiveModule('admin')}
              className={isShowingAdminModule ? 'ent-btn ent-btn-primary' : 'ent-btn'}
              style={{ minHeight: '44px' }}
            >
              <ShieldCheck size={15} />
              <span>Modul 2: Panduan Admin (Seluruh Menu)</span>
            </button>
          )}
          {isSpi && (
            <button
              type="button"
              role="tab"
              aria-selected={isShowingSpiModule}
              onClick={() => setActiveModule('spi')}
              className={isShowingSpiModule ? 'ent-btn ent-btn-primary' : 'ent-btn'}
              style={{ minHeight: '44px' }}
            >
              <ShieldCheck size={15} />
              <span>Modul 2: Panduan Audit &amp; Rekap SPI</span>
            </button>
          )}
        </div>
        <span style={{ fontSize: '0.75rem', color: '#475569', fontWeight: 600 }}>
          Catatan: Akun Pimpinan / Rektorat (R, WR 1-4) diarahkan langsung ke Dashboard Eksekutif (view-only).
        </span>
      </section>

      {/* Daftar Panduan Per Menu sesuai Modul Aktif */}
      <section
        aria-label={isShowingAdminModule ? 'Daftar Panduan Menu Admin' : isShowingSpiModule ? 'Daftar Panduan Audit SPI' : 'Daftar Panduan Pengisian KPI Unit Kerja'}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
          gap: '1rem',
        }}
      >
        {activeGuides.map((mod) => {
          const IconComp = mod.icon || BookOpen;
          return (
            <article
              key={mod.code}
              className="manual-card"
              style={{
                padding: '1.2rem',
                borderRadius: '8px',
                border: '1px solid #CBD5E1',
                background: '#FFFFFF',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '0.8rem',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#0E7480' }}>
                    {mod.code}
                  </span>
                  <IconComp size={16} color="#094E68" aria-hidden="true" />
                </div>
                <h2 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '1.02rem', fontWeight: 800, color: '#072534' }}>
                  {mod.title}
                </h2>
                <ol style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.8rem', color: '#334155', lineHeight: 1.6, display: 'grid', gap: '0.35rem' }}>
                  {mod.steps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </div>
              {mod.route && (
                <div style={{ paddingTop: '0.5rem', borderTop: '1px solid #EDF3F6' }}>
                  <Link
                    to={mod.route}
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      color: '#094E68',
                      textDecoration: 'none',
                    }}
                  >
                    {mod.routeLabel} &rarr;
                  </Link>
                </div>
              )}
            </article>
          );
        })}
      </section>

      {/* Standar Utama Evaluasi & Keamanan */}
      <section
        className="manual-section"
        aria-label="Standar Evaluasi Capaian dan Eviden"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
          gap: '1rem',
          padding: '1.2rem',
          borderRadius: '8px',
          background: '#F7FAFB',
          border: '1px solid #D8E4EA',
        }}
      >
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <CheckCircle2 size={18} color="#166534" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Standar Target 100% &amp; Status Warna</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Capaian <strong>&gt;= 100%</strong> berstatus <strong>Hijau (Tercapai)</strong>, <strong>90% - 99%</strong> berstatus <strong>Kuning (Perhatian)</strong>, dan <strong>&lt; 90%</strong> berstatus <strong>Merah (Di Bawah Target / Perlu Evaluasi)</strong>.
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <UploadCloud size={18} color="#094E68" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Batas Unggah 2 MB &amp; Tautan Link</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Seluruh unggahan berkas PDF/PNG/JPG/WEBP dibatasi maksimal <strong>2 MB</strong>. Berkas yang lebih besar wajib ditautkan melalui <strong>opsi Tautan (Link) Dokumen</strong> (Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id).
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Undo2 size={18} color="#B91C1C" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Pengesahan, Batal Sahkan, &amp; Isolasi SPI</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Data unit hanya terlihat oleh SPI setelah disahkan Admin. Tombol <strong>Batal Sahkan</strong> menarik kembali data untuk revisi sebelum berstatus <strong>Dikunci Final</strong>.
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lock size={18} color="#094E68" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Keamanan Sesi &amp; Jejak Cetak Resmi</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Sesi per tab terisolasi aman dengan deteksi sesi ganda realtime. Dokumen cetak PDF resmi mencantumkan identitas pencetak, tanggal, dan waktu cetak pada kanan bawah setiap halaman.
            </span>
          </div>
        </div>
      </section>

      {/* Tabel Referensi Kolom sesuai Modul */}
      <section className="gov-table manual-section" aria-label="Referensi Struktur Kolom Lembar KPI">
        <div className="gov-table-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2>{isShowingAdminModule ? 'Referensi Koordinat Kolom & Baris Excel (A s.d. L)' : 'Panduan Struktur Kolom Lembar Evaluasi KPI Unit'}</h2>
            <span>
              {isShowingAdminModule
                ? 'Struktur 11 kolom A..K pada Desainer Tabel KPI (nama judul kolom dapat disesuaikan per periode, mendukung Merge/Unmerge sel & rumus dinamis)'
                : 'Ringkasan fungsi setiap kolom yang tampil pada lembar input capaian KPI unit kerja dan pelaporan eviden'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap', fontSize: '0.73rem', fontWeight: 800, color: '#094E68', fontFamily: 'var(--ent-mono)' }}>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }}>
              <FileSpreadsheet size={14} aria-hidden="true" /> EXCEL (.XLSX)
            </strong>
            <span aria-hidden="true" style={{ color: '#64748B' }}>·</span>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }}>
              <Printer size={14} aria-hidden="true" /> PDF RESMI (.PDF)
            </strong>
            {isShowingAdminModule && (
              <>
                <span aria-hidden="true" style={{ color: '#64748B' }}>·</span>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }}>
                  <History size={14} aria-hidden="true" /> MULTI-PERIODE
                </strong>
              </>
            )}
          </div>
        </div>

        <HorizontalTableViewport panLabel={isShowingAdminModule ? 'Geser tabel referensi koordinat kolom Excel' : 'Geser tabel panduan struktur kolom lembar evaluasi KPI'}>
          <table style={{ width: '100%', minWidth: isShowingAdminModule ? '640px' : '520px', borderCollapse: 'collapse', fontSize: '0.77rem' }}>
            <thead>
              <tr style={{ background: '#EDF3F6', borderBottom: '1px solid #64748B', textAlign: 'left', color: '#072534' }}>
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: isShowingAdminModule ? '90px' : '64px' }}>{isShowingAdminModule ? 'KOLOM' : 'NO'}</th>
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: '210px' }}>NAMA KOLOM TABEL</th>
                {isShowingAdminModule && (
                  <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: '160px' }}>CONTOH KOORDINAT</th>
                )}
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem' }}>{isShowingAdminModule ? 'FUNGSI DALAM RUMUS & LAPORAN' : 'FUNGSI KOLOM'}</th>
              </tr>
            </thead>
            <tbody>
              {EXCEL_COORD_GUIDE.filter((row) => isShowingAdminModule || row.col !== 'I').map((row, idx) => (
                <tr key={row.col} style={{ borderTop: '1px solid #D8E4EA', background: '#FFFFFF' }}>
                  <td style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontWeight: 800, color: '#094E68' }}>
                    {isShowingAdminModule ? `[${row.col}]` : `${idx + 1}`}
                  </td>
                  <td style={{ padding: '0.65rem 0.9rem', fontWeight: 700, color: '#072534' }}>
                    {row.name}
                  </td>
                  {isShowingAdminModule && (
                    <td style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.73rem', color: '#0E7480', fontWeight: 700 }}>
                      {row.example}
                    </td>
                  )}
                  <td style={{ padding: '0.65rem 0.9rem', color: '#334155', lineHeight: 1.45 }}>
                    {isShowingAdminModule ? row.desc : (row.userDesc || row.desc)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </HorizontalTableViewport>
      </section>
    </div>
  );
}
