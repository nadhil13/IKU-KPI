import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Layers,
  Lock,
  Printer,
  ShieldCheck,
  Undo2,
} from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';

const EXCEL_COORD_GUIDE = [
  { col: 'A', name: 'Nomor Indikator', example: 'A3 = 1a', desc: 'Kode urut indikator pada perspektif A, B, C, atau D.' },
  { col: 'B', name: 'Indikator Kinerja', example: 'B3', desc: 'Pernyataan indikator KPI strategis atau operasional.' },
  { col: 'C', name: 'Penanggung Jawab (PIC)', example: 'C3 = PPA', desc: 'PIC Utama penginput data dan Co-PIC kolaborasi.' },
  { col: 'D', name: 'Rumusan Capaian', example: 'D3, D4', desc: 'Label komponen pembilang, penyebut, atau realisasi sub-baris.' },
  { col: 'E', name: 'Isian Realisasi', example: 'E3, E4', desc: 'Sel angka realisasi yang diacu langsung oleh rumus (misal E3/E4*100).', userDesc: 'Angka realisasi kinerja yang diisi oleh PIC unit kerja untuk perhitungan capaian otomatis.' },
  { col: 'F', name: 'Bobot Poin', example: 'F3', desc: 'Bobot poin indikator terhadap total 100 poin institusi.' },
  { col: 'G', name: 'Target 100%', example: 'G3', desc: 'Standar target 100% capaian indikator.' },
  { col: 'H', name: 'Satuan', example: 'H3 = %', desc: 'Satuan pengukuran (%, Dokumen, Rasio, Hari, Miliar).' },
  { col: 'I', name: 'Formula Excel', example: '=E3/E4*100', desc: 'Rumus dinamis berbasis koordinat sel Excel.' },
  { col: 'J - K', name: 'Capaian (%) & Skor', example: 'J3, K3', desc: 'Capaian di bawah 100% otomatis ditandai Perlu Evaluasi.' },
  { col: 'L', name: 'Bukti Eviden & Catatan', example: 'L3', desc: 'Berkas PDF/gambar atau tautan penyimpanan cloud terverifikasi.' },
];

export default function UserManual() {
  const { currentUser } = useAuth();
  const pageRef = useRef(null);
  const isAdmin = currentUser?.role === 'superadmin_prp';
  const isSpi = currentUser?.role === 'spi';
  const roleLabel = isAdmin
    ? 'Admin'
    : isSpi
      ? 'Satuan Pengawasan Internal (SPI)'
      : `Unit Kerja (${(currentUser?.picCodes || []).join(', ') || currentUser?.unit || 'PIC'})`;

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.manual-hero-item',
      revealGroups: [
        { selector: '.manual-card', stagger: 0.055 },
        { selector: '.manual-section', stagger: 0.06 },
      ],
    });
  }, []);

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
            <span>BUKU PANDUAN OPERASIONAL · {roleLabel}</span>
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
            Panduan Tata Kelola Portal KPI ITPLN
          </h1>
          <p style={{ margin: '0.55rem 0 0', fontSize: '0.88rem', color: '#334155', maxWidth: '720px', lineHeight: 1.6 }}>
            Pedoman resmi penginputan indikator kinerja, pelampiran dokumen bukti dukung (eviden), tata kelola pengesahan Admin, serta pemeriksaan rekapitulasi tervalidasi pada periode berjalan 2025/2026.
          </p>
        </div>

        <div className="manual-hero-item" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {isAdmin ? (
            <Link to="/internal/admin/governance?tab=submissions" className="ent-btn ent-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
              <ShieldCheck size={15} />
              <span>Buka Pusat Review Admin</span>
            </Link>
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

      <section
        aria-label="Alur Kerja Peran"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))',
          gap: '1rem',
        }}
      >
        <article
          className="manual-card"
          style={{
            padding: '1.2rem',
            borderRadius: '8px',
            border: !isAdmin && !isSpi ? '2px solid #094E68' : '1px solid #D8E4EA',
            background: '#FFFFFF',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#0E7480' }}>
            01 · AKUN UNIT KERJA STANDAR (TERMASUK UNIT PRP)
          </div>
          <h2 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '1.05rem', fontWeight: 800 }}>
            Penginputan Mandiri &amp; Bukti Eviden
          </h2>
          <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.8rem', color: '#334155', lineHeight: 1.6 }}>
            <li>Memiliki 4 menu terurut pada bilah sisi: <strong>1. Dashboard KPI Unit</strong>, <strong>2. Inputan KPI</strong>, <strong>3. Profil Unit</strong>, dan <strong>4. Buku Panduan</strong>.</li>
            <li>Isi angka realisasi pada kolom <strong>{isAdmin ? '[E] Isian' : 'Isian'}</strong> khusus indikator yang ditugaskan ke kode PIC Utama unit Anda.</li>
            <li>Wajib melampirkan dokumen bukti dukung (PDF/PNG/JPG/WEBP maks. 5 MB atau tautan HTTPS cloud) sebelum menekan tombol <strong>Submit ke Sistem Pusat</strong>.</li>
            <li>Jika Admin mengirim catatan revisi bukti atau baris, notifikasi muncul seketika dan draf terbuka kembali untuk diperbaiki.</li>
          </ul>
        </article>

        <article
          className="manual-card"
          style={{
            padding: '1.2rem',
            borderRadius: '8px',
            border: isAdmin ? '2px solid #094E68' : '1px solid #D8E4EA',
            background: '#FFFFFF',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#094E68' }}>
            02 · AKUN ADMIN TERPUSAT
          </div>
          <h2 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '1.05rem', fontWeight: 800 }}>
            Otoritas Review, Pengesahan, &amp; Batal Sahkan
          </h2>
          <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.8rem', color: '#334155', lineHeight: 1.6 }}>
            <li>Akun <strong>Admin</strong> terpisah tegas dari akun <strong>Unit PRP</strong> dan memegang otoritas penuh peninjauan seluruh unit.</li>
            <li>Memeriksa bukti per dokumen, mengirim catatan koreksi spesifik per baris/eviden, serta menetapkan pengesahan (<strong>Sahkan Pengajuan</strong>).</li>
            <li>Tombol <strong>Batal Sahkan</strong> menarik kembali data unit yang terlanjur disahkan dari tampilan SPI agar unit dapat mengunggah perbaikan berkas.</li>
            <li>Seluruh riwayat pengajuan, catatan revisi, dan waktu login terakhir terekam di <strong>Panel Notifikasi Global</strong> serta <strong>Audit Trail</strong>.</li>
          </ul>
        </article>

        <article
          className="manual-card"
          style={{
            padding: '1.2rem',
            borderRadius: '8px',
            border: isSpi ? '2px solid #094E68' : '1px solid #D8E4EA',
            background: '#FFFFFF',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#166534' }}>
            03 · AKUN UNIT SPI
          </div>
          <h2 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '1.05rem', fontWeight: 800 }}>
            Rekap Tervalidasi &amp; Input Mandiri KPI SPI
          </h2>
          <ul style={{ margin: 0, paddingLeft: '1.15rem', fontSize: '0.8rem', color: '#334155', lineHeight: 1.6 }}>
            <li>Memiliki 4 menu terurut pada bilah sisi: <strong>1. Dashboard Rekapitulasi Capaian &amp; Eviden Seluruh Unit</strong>, <strong>2. Input Mandiri KPI SPI</strong>, <strong>3. Profil Unit</strong>, dan <strong>4. Buku Panduan</strong>.</li>
            <li>Data capaian dan berkas eviden unit lain <strong>disembunyikan sepenuhnya</strong> sebelum disahkan oleh Admin.</li>
            <li>Setelah disahkan Admin, SPI dapat melakukan pratinjau eviden, menandai Status Pemeriksaan SPI, mengunduh berkas, serta mengekspor rekapitulasi ke format <strong>Excel (.xlsx)</strong> dan <strong>PDF (.pdf)</strong>.</li>
            <li>Melalui <strong>Input Mandiri KPI SPI</strong>, SPI melaporkan target indikator kinerja unit SPI sendiri.</li>
          </ul>
        </article>
      </section>

      <section
        className="manual-section"
        aria-label="Standar Evaluasi Capaian dan Eviden"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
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
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Standar Target 100% &amp; Penanda Evaluasi</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Target standar capaian kinerja adalah <strong>100%</strong>. Setiap indikator dengan capaian di bawah 100% (misal hasil simulasi 75%) otomatis ditandai <strong>Perlu Evaluasi</strong> pada tabel kerja maupun dokumen laporan PDF/Excel.
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Undo2 size={18} color="#B91C1C" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Mekanisme Batal Sahkan &amp; Isolasi SPI</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Apabila berkas bukti pada unit yang telah disahkan masih kurang lengkap, Admin cukup menekan <strong>Batal Sahkan</strong>. Data langsung ditarik dari tampilan SPI dan dikembalikan ke unit untuk diunggah ulang.
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
          <Lock size={18} color="#094E68" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ fontSize: '0.86rem', display: 'block', color: '#072534' }}>Isolasi Multi-Tab &amp; Deteksi Sesi Ganda</strong>
            <span style={{ fontSize: '0.78rem', color: '#334155', lineHeight: 1.55 }}>
              Setiap tab browser memiliki ruang sesi terisolasi sehingga akun Unit di Tab 1 dan Admin di Tab 2 dapat berjalan berdampingan tanpa saling mengeluarkan. Jika satu email login di dua sesi sekaligus, peringatan real-time langsung muncul.
            </span>
          </div>
        </div>
      </section>

      <section className="gov-table manual-section" aria-label="Referensi Koordinat Sel Excel Tabel Dinamis">
        <div className="gov-table-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2>{isAdmin ? 'Referensi Koordinat Kolom & Baris Excel (A s.d. L)' : 'Panduan Struktur Kolom Lembar Evaluasi KPI'}</h2>
            <span>
              {isAdmin
                ? 'Struktur sel pada Desainer Tabel KPI dan Lembar Input disinkronkan dengan koordinat Excel (Baris 1 = Header Tabel, Baris 2 = Header Bagian A, Baris 3 = Indikator pertama E3)'
                : 'Ringkasan fungsi setiap kolom pada lembar input capaian KPI unit kerja dan pelaporan eviden'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap', fontSize: '0.73rem', fontWeight: 800, color: '#094E68', fontFamily: 'var(--ent-mono)' }}>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }}>
              <FileSpreadsheet size={14} aria-hidden="true" /> FORMAT EKSPOR: EXCEL (.XLSX)
            </strong>
            <span aria-hidden="true" style={{ color: '#64748B' }}>·</span>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }}>
              <Printer size={14} aria-hidden="true" /> PDF LAPORAN (.PDF)
            </strong>
          </div>
        </div>

        <HorizontalTableViewport panLabel={isAdmin ? 'Geser tabel referensi koordinat kolom Excel' : 'Geser tabel panduan struktur kolom lembar evaluasi KPI'}>
          <table style={{ width: '100%', minWidth: isAdmin ? '640px' : '520px', borderCollapse: 'collapse', fontSize: '0.77rem' }}>
            <thead>
              <tr style={{ background: '#EDF3F6', borderBottom: '1px solid #64748B', textAlign: 'left', color: '#072534' }}>
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: isAdmin ? '90px' : '64px' }}>{isAdmin ? 'KOLOM' : 'NO'}</th>
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: '210px' }}>NAMA KOLOM TABEL</th>
                {isAdmin && (
                  <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', width: '160px' }}>CONTOH KOORDINAT</th>
                )}
                <th style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem' }}>{isAdmin ? 'FUNGSI DALAM RUMUS & LAPORAN' : 'FUNGSI KOLOM'}</th>
              </tr>
            </thead>
            <tbody>
              {EXCEL_COORD_GUIDE.filter((row) => isAdmin || row.col !== 'I').map((row, idx) => (
                <tr key={row.col} style={{ borderTop: '1px solid #D8E4EA', background: '#FFFFFF' }}>
                  <td style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontWeight: 800, color: '#094E68' }}>
                    {isAdmin ? `[${row.col}]` : `${idx + 1}`}
                  </td>
                  <td style={{ padding: '0.65rem 0.9rem', fontWeight: 700, color: '#072534' }}>
                    {row.name}
                  </td>
                  {isAdmin && (
                    <td style={{ padding: '0.65rem 0.9rem', fontFamily: 'var(--ent-mono)', fontSize: '0.73rem', color: '#0E7480', fontWeight: 700 }}>
                      {row.example}
                    </td>
                  )}
                  <td style={{ padding: '0.65rem 0.9rem', color: '#334155', lineHeight: 1.45 }}>
                    {isAdmin ? row.desc : (row.userDesc || row.desc)}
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
