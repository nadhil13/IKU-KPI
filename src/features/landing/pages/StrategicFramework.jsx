import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Target,
  TrendingUp,
  Users,
  BookOpen,
  Briefcase,
  Globe,
  Award,
  ShieldCheck,
  FileText,
} from 'lucide-react';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';

const PERSPECTIVE_PILLARS = [
  {
    code: 'PERSPEKTIF A',
    weightHint: 'Keuangan & Keberlanjutan',
    icon: <TrendingUp size={20} />,
    title: 'Perspektif Keberlanjutan & Finansial',
    desc: 'Pertumbuhan pendapatan, kemandirian pendanaan riset dan kerja sama industri, serta efisiensi pengelolaan anggaran unit kerja ITPLN.',
  },
  {
    code: 'PERSPEKTIF B',
    weightHint: 'Layanan & Kemitraan',
    icon: <Users size={20} />,
    title: 'Perspektif Mahasiswa & Pemangku Kepentingan',
    desc: 'Mutu layanan akademik, kepuasan mahasiswa, kemitraan industri ketenagalistrikan, serta daya serap lulusan.',
  },
  {
    code: 'PERSPEKTIF C',
    weightHint: 'Akademik, Riset & Digital',
    icon: <Briefcase size={20} />,
    title: 'Perspektif Proses Bisnis Internal',
    desc: 'Kepatuhan kalender akademik, transformasi sistem digital BPTI, publikasi riset LPPM, dan layanan operasional biro.',
  },
  {
    code: 'PERSPEKTIF D',
    weightHint: 'SDM, Kepatuhan & Audit',
    icon: <ShieldCheck size={20} />,
    title: 'Perspektif Tata Kelola, SDM & Audit SPI',
    desc: 'Pengembangan kompetensi SDM, kepatuhan pelaporan unit, tindak lanjut audit internal, serta target mandiri KPI SPI (D.6).',
  },
];

const GOVERNANCE_SPECS = [
  {
    code: 'KOORD A-L',
    icon: <BookOpen size={18} />,
    title: 'Sinkronisasi Koordinat Sel Excel',
    meta: 'Kolom E = Isian Realisasi · F = Bobot Poin · G = Target 100% · I = Formula · J = Capaian % · K = Skor · L = Eviden',
    desc: 'Setiap baris dan sub-baris KPI disinkronkan mengikuti koordinat kolom A s.d. L sehingga rumus skor otomatis identik dengan lembar kerja Excel institusi.',
  },
  {
    code: 'TARGET 100%',
    icon: <Target size={18} />,
    title: 'Standar Capaian & Penanda Evaluasi',
    meta: '>= 100% Tercapai · 90%-99% Perhatian · < 90% Di Bawah Target',
    desc: 'Standar capaian kinerja ditetapkan 100% tanpa batas atas penguncian persentase riil. Indikator di bawah target ditandai otomatis untuk evaluasi.',
  },
  {
    code: 'VALIDASI',
    icon: <Award size={18} />,
    title: 'Pengesahan Terpusat & Batal Sahkan',
    meta: 'Review Eviden Per Baris · Catatan Revisi · Penguncian Capaian',
    desc: 'Admin meninjau bukti dukung per baris, mengirim catatan revisi bila dokumen belum sesuai, mengesahkan capaian unit, atau membatalkan pengesahan.',
  },
  {
    code: 'AUDIT SPI',
    icon: <Globe size={18} />,
    title: 'Visibilitas Pasca-Validasi di SPI',
    meta: 'Akses Baca Saja (Strict Read-Only) · Unduh Eviden & Ekspor Excel/PDF',
    desc: 'Data capaian dan berkas eviden unit kerja hanya tampil pada ruang rekapitulasi SPI setelah disahkan oleh Admin untuk keperluan audit internal.',
  },
];

const PDCA_STEPS = [
  {
    phase: 'PLAN',
    actor: 'Admin Terpusat',
    title: 'Desain Tabel & Koordinat Excel',
    text: 'Admin menyusun struktur indikator 4 perspektif KPI, bobot poin, rumus otomatis, dan penugasan kode PIC untuk periode berjalan.',
  },
  {
    phase: 'DO',
    actor: 'Unit Kerja, Unit PRP & SPI',
    title: 'Pengisian Mandiri & Bukti Eviden',
    text: 'Setiap akun unit kerja melalui PIC Utama mengisi realisasi kolom E dan mengunggah berkas atau tautan eviden pada kolom L.',
  },
  {
    phase: 'CHECK',
    actor: 'Admin Verifikator',
    title: 'Review Per Baris, Sahkan & Batal Sahkan',
    text: 'Admin memverifikasi bukti dukung, mengirim catatan revisi bila dokumen belum sesuai, mengesahkan, atau membatalkan pengesahan.',
  },
  {
    phase: 'ACT',
    actor: 'Unit SPI & Manajemen',
    title: 'Rekapitulasi Audit & Evaluasi Capaian',
    text: 'SPI meninjau serta mengunduh eviden unit yang telah disahkan Admin dan mengekspor rekapitulasi Excel/PDF untuk evaluasi manajemen.',
  },
];

export default function StrategicFramework() {
  const mainRef = useRef(null);

  // Koreografi pengungkapan tajuk, 4 kartu perspektif, buku spesifikasi, dan tahapan PDCA.
  useEffect(() => {
    if (!mainRef.current) return undefined;
    return runArchitecturalMotion(mainRef.current, {
      heroSelector: '.sf-badge, .sf-hero-title, .sf-hero-accent, .sf-subtitle, .sf-hero-stats',
      lineSelector: '.sf-line',
      revealGroups: [
        { selector: '.sf-section-head', stagger: 0.05 },
        { selector: '.sf-perspective-card', stagger: 0.055 },
        { selector: '.sf-spec-row', stagger: 0.05 },
        { selector: '.sf-pdca-head', stagger: 0.05 },
        { selector: '.sf-pdca-card', stagger: 0.055 },
      ],
    });
  }, []);

  return (
    <div ref={mainRef} style={{ background: '#F7FAFB', color: '#072534' }}>
      <style>{`
        .sf-perspective-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 1.25rem;
        }
        .sf-perspective-card {
          background: #FFFFFF;
          border-radius: 8px;
          padding: 1.75rem;
          display: flex;
          flex-direction: column;
          border: 1px solid #CBD5E1;
          border-top: 2px solid #094E68;
          transition: border-color 0.18s ease;
        }
        .sf-spec-ledger {
          background: #FFFFFF;
          border: 1px solid #CBD5E1;
          border-radius: 8px;
          overflow: hidden;
        }
        .sf-spec-row {
          display: grid;
          grid-template-columns: 168px minmax(0, 1fr);
          gap: 1.25rem;
          padding: 1.35rem 1.5rem;
          border-bottom: 1px solid #E2E8F0;
          align-items: start;
        }
        .sf-spec-row:last-child {
          border-bottom: none;
        }
        .sf-pdca-card {
          display: flex;
          flex-direction: column;
          position: relative;
          padding: 1.85rem 1.65rem;
          background: #F7FAFB;
          border-radius: 8px;
          border: 1px solid #CBD5E1;
          transition: border-color 0.18s ease, background-color 0.18s ease;
        }
        @media (hover: hover) {
          .sf-perspective-card:hover {
            border-color: #0E7480;
          }
          .sf-pdca-card:hover {
            border-color: #094E68;
            background: #FFFFFF;
          }
        }
        @media (max-width: 900px) {
          .sf-perspective-grid {
            grid-template-columns: 1fr;
          }
          .sf-spec-row {
            grid-template-columns: 1fr;
            gap: 0.6rem;
            padding: 1.2rem 1.15rem;
          }
          .sf-hero-stats {
            flex-direction: column;
          }
          .sf-stat-item {
            border-right: none !important;
            border-bottom: 1px solid #D8E4EA;
          }
          .sf-stat-item:last-child {
            border-bottom: none;
          }
        }
      `}</style>

      <section
        className="sf-hero"
        style={{
          minHeight: 'calc(100dvh - 72px)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 'clamp(7rem, 10vw, 9rem) clamp(1.25rem, 4vw, 2.5rem) 4rem',
          position: 'relative',
          background: '#FFFFFF',
          textAlign: 'center',
        }}
      >
        <div className="sf-hero-content" style={{ position: 'relative', zIndex: 1, maxWidth: 860, width: '100%' }}>
          <div className="sf-badge ent-eyebrow" style={{ marginBottom: '1.5rem' }}>
            ARSITEKTUR TATA KELOLA MUTU ITPLN
          </div>

          <h1
            className="sf-hero-title"
            style={{
              fontSize: 'clamp(2.4rem, 6.2vw, 5.2rem)',
              fontWeight: 800,
              lineHeight: 1.06,
              letterSpacing: '-0.035em',
              margin: '0 0 1.5rem',
              color: '#072534',
            }}
          >
            Kerangka{' '}
            <span style={{ color: '#094E68' }}>Strategis PDCA.</span>
          </h1>

          <div className="sf-hero-accent" style={{ display: 'flex', justifyContent: 'center', marginBottom: '1.5rem' }}>
            <div style={{ width: 72, height: 2, background: '#0E7480' }} />
          </div>

          <p
            className="sf-subtitle"
            style={{
              fontSize: 'clamp(0.98rem, 1.3vw, 1.1rem)',
              color: '#334155',
              lineHeight: 1.72,
              maxWidth: '64ch',
              margin: '0 auto',
            }}
          >
            Struktur kerja siklus penjaminan mutu Institut Teknologi PLN yang mengatur perencanaan, pengisian mandiri unit melalui PIC Utama, pengesahan Admin, serta rekapitulasi audit SPI atas 4 perspektif KPI.
          </p>
        </div>

        <div
          className="sf-hero-stats"
          style={{
            position: 'relative',
            zIndex: 1,
            display: 'flex',
            alignItems: 'stretch',
            marginTop: '2.75rem',
            background: '#F7FAFB',
            borderRadius: '8px',
            border: '1px solid #CBD5E1',
            borderTop: '2px solid #094E68',
            overflow: 'hidden',
            maxWidth: 720,
            width: '100%',
          }}
        >
          <div className="sf-stat-item" style={{ flex: 1, padding: '1.5rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', borderRight: '1px solid #D8E4EA' }}>
            <div className="ent-mono" style={{ fontSize: '2.35rem', fontWeight: 700, color: '#072534', letterSpacing: '-0.04em', lineHeight: 1 }}>04</div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 700, color: '#475569', letterSpacing: '0.09em', textTransform: 'uppercase', marginTop: 8 }}>Perspektif KPI</div>
          </div>

          <div className="sf-stat-item" style={{ flex: 1, padding: '1.5rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', borderRight: '1px solid #D8E4EA' }}>
            <div className="ent-mono" style={{ fontSize: '2.35rem', fontWeight: 700, color: '#094E68', letterSpacing: '-0.04em', lineHeight: 1 }}>100%</div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 700, color: '#475569', letterSpacing: '0.09em', textTransform: 'uppercase', marginTop: 8 }}>Standar Capaian</div>
          </div>

          <div className="sf-stat-item" style={{ flex: 1, padding: '1.5rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
            <div className="ent-mono" style={{ fontSize: '2.35rem', fontWeight: 700, color: '#0E7480', letterSpacing: '-0.04em', lineHeight: 1 }}>04</div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 700, color: '#475569', letterSpacing: '0.09em', textTransform: 'uppercase', marginTop: 8 }}>Tahap Siklus PDCA</div>
          </div>
        </div>
      </section>

      <section
        style={{
          padding: 'clamp(4rem, 7vw, 6.5rem) 0',
          background: '#F7FAFB',
          borderTop: '1px solid #D8E4EA',
          borderBottom: '1px solid #D8E4EA',
        }}
      >
        <div className="container">
          <div
            className="sf-section-head"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              gap: '1.5rem',
              marginBottom: '2.5rem',
            }}
          >
            <div style={{ maxWidth: '64ch' }}>
              <div className="ent-eyebrow" style={{ marginBottom: '0.85rem' }}>
                STANDAR EVALUASI KPI ITPLN
              </div>
              <h2
                style={{
                  fontSize: 'clamp(1.85rem, 3.4vw, 2.85rem)',
                  fontWeight: 800,
                  letterSpacing: '-0.035em',
                  margin: '0 0 0.75rem',
                  lineHeight: 1.1,
                  color: '#072534',
                }}
              >
                Arsitektur Evaluasi &amp; Tata Kelola KPI.
              </h2>
              <p style={{ fontSize: '0.96rem', lineHeight: 1.7, color: '#334155', margin: 0 }}>
                Empat perspektif kinerja strategis dipadukan dengan buku spesifikasi teknis pengisian, validasi bukti dukung, serta pengawasan audit internal.
              </p>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              <Link to="/guide" className="ent-btn ent-btn-primary" style={{ minHeight: '44px' }}>
                <BookOpen size={15} /> Baca SOP Pengisian KPI
              </Link>
              <Link
                to="/documents"
                className="ent-btn ent-btn-secondary"
                style={{ minHeight: '44px', border: '1px solid #64748B' }}
              >
                <FileText size={15} /> Spesifikasi &amp; Dokumen
              </Link>
            </div>
          </div>

          <div className="sf-perspective-grid" style={{ marginBottom: '2.25rem' }}>
            {PERSPECTIVE_PILLARS.map((item) => (
              <article key={item.code} className="sf-perspective-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '1.15rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div
                      style={{
                        background: '#EDF5F7',
                        color: '#094E68',
                        width: '40px',
                        height: '40px',
                        borderRadius: '6px',
                        border: '1px solid #B8D9E2',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {item.icon}
                    </div>
                    <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.76rem', fontWeight: 700, color: '#0E7480', letterSpacing: '0.06em' }}>
                      {item.code}
                    </strong>
                  </div>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.7rem', fontWeight: 600, color: '#475569' }}>
                    {item.weightHint}
                  </span>
                </div>

                <h3 style={{ fontSize: '1.2rem', fontWeight: 800, letterSpacing: '-0.02em', margin: '0 0 0.6rem', color: '#072534', lineHeight: 1.28 }}>
                  {item.title}
                </h3>

                <p style={{ fontSize: '0.9rem', color: '#334155', margin: 0, lineHeight: 1.68 }}>
                  {item.desc}
                </p>
              </article>
            ))}
          </div>

          <div className="sf-spec-ledger" aria-label="Buku Spesifikasi Teknis Tata Kelola KPI">
            <div
              style={{
                padding: '0.9rem 1.5rem',
                background: '#EDF3F6',
                borderBottom: '1px solid #CBD5E1',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem',
              }}
            >
              <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', color: '#072534', textTransform: 'uppercase' }}>
                Spesifikasi Teknis &amp; Kaidah Validasi Tabel KPI
              </strong>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.7rem', fontWeight: 600, color: '#475569' }}>
                4 Parameter Kontrol Mutu
              </span>
            </div>

            {GOVERNANCE_SPECS.map((spec) => (
              <div key={spec.code} className="sf-spec-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#094E68' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#0E7480', flexShrink: 0 }}>
                    {spec.icon}
                  </span>
                  <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                    {spec.code}
                  </strong>
                </div>

                <div>
                  <h3 style={{ fontSize: '1.04rem', fontWeight: 700, color: '#072534', margin: '0 0 0.28rem', letterSpacing: '-0.015em' }}>
                    {spec.title}
                  </h3>
                  <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.72rem', fontWeight: 600, color: '#094E68', marginBottom: '0.45rem', lineHeight: 1.5 }}>
                    {spec.meta}
                  </div>
                  <p style={{ margin: 0, fontSize: '0.88rem', color: '#334155', lineHeight: 1.66 }}>
                    {spec.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="sf-pdca" style={{ padding: 'clamp(4.5rem, 8vw, 7rem) 0', background: '#FFFFFF' }}>
        <div className="container">
          <div className="sf-pdca-head" style={{ marginBottom: '2.75rem', maxWidth: '64ch' }}>
            <div className="ent-eyebrow" style={{ marginBottom: '0.9rem' }}>
              SIKLUS PENJAMINAN MUTU
            </div>
            <h2 style={{ fontSize: 'clamp(2rem, 3.8vw, 3rem)', fontWeight: 800, letterSpacing: '-0.035em', margin: '0 0 0.75rem', lineHeight: 1.1, color: '#072534' }}>
              Alur Kerja PDCA Institusi.
            </h2>
            <p style={{ margin: 0, fontSize: '0.96rem', color: '#334155', lineHeight: 1.7 }}>
              Setiap tahapan evaluasi dijalankan oleh unit penanggung jawab yang jelas mulai dari penetapan target hingga tinjauan manajemen.
            </p>
          </div>

          <div>
            <div className="sf-line" style={{ height: 2, background: '#0E7480', width: '100%', marginBottom: '1.75rem' }} />

            <div
              className="sf-pdca-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 245px), 1fr))',
                gap: '1.25rem',
              }}
            >
              {PDCA_STEPS.map((step, idx) => (
                <article key={step.phase} className="sf-pdca-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '1.1rem' }}>
                    <strong
                      style={{
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.74rem',
                        fontWeight: 800,
                        letterSpacing: '0.1em',
                        color: '#094E68',
                      }}
                    >
                      0{idx + 1} · {step.phase}
                    </strong>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 600, color: '#475569' }}>
                      {step.actor}
                    </span>
                  </div>

                  <h3 style={{ fontSize: '1.15rem', color: '#072534', fontWeight: 800, margin: '0 0 0.6rem', letterSpacing: '-0.02em' }}>
                    {step.title}
                  </h3>
                  <p style={{ color: '#334155', fontSize: '0.9rem', lineHeight: 1.68, margin: 0 }}>
                    {step.text}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
