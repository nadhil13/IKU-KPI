import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BookOpen, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';

export default function Documents({ embedded = false }) {
  const mainRef = useRef(null);
  const location = useLocation();
  const { currentUser } = useAuth();
  const isEmbedded = embedded || location.pathname.startsWith('/internal');

  const kpiDocuments = useMemo(() => {
    const internalWorkspaceUrl =
      currentUser?.role === 'superadmin_prp'
        ? '/internal/admin'
        : currentUser?.role === 'spi'
          ? '/internal/spi-rekap'
          : '/internal/dashboard';

    const internalProtocolUrl =
      currentUser?.role === 'superadmin_prp'
        ? '/internal/admin/governance?tab=audit'
        : '/internal/guide';

    return [
      {
        id: '01',
        name: 'Buku Panduan Operasional Portal KPI ITPLN (Periode 2025/2026)',
        desc: 'Pedoman penggunaan terstruktur bagi Akun Unit Kerja (4 menu utama), Akun SPI (input mandiri & rekapitulasi pasca-validasi), serta Akun Admin (review, sahkan, & batal sahkan).',
        to: isEmbedded ? '/internal/guide' : '/guide',
        cta: isEmbedded ? 'Buka Buku Panduan' : 'Buka SOP KPI',
        icon: BookOpen,
        type: 'PANDUAN RESMI',
        scope: 'Unit · SPI · Admin',
        edition: 'Periode 2025/2026',
      },
      {
        id: '02',
        name: 'Spesifikasi Koordinat Sel Excel (A s.d. L) & Ekspor Laporan PDF/Excel',
        desc: 'Standar pemetaan kolom Excel (E = Isian Realisasi, F = Bobot Poin, G = Target 100%, H = Satuan, I = Formula Excel, J = Capaian %, K = Skor, L = Bukti Eviden & Catatan) beserta generator ekspor laporan PDF A4 Landscape dan Excel resmi.',
        to: isEmbedded ? internalWorkspaceUrl : '/login',
        cta: isEmbedded ? 'Buka & Ekspor Laporan' : 'Masuk & Ekspor Laporan',
        icon: FileSpreadsheet,
        type: 'INSTRUMEN KPI',
        scope: 'PDF A4 & Excel (.xlsx)',
        edition: 'Standar Target 100%',
      },
      {
        id: '03',
        name: 'Protokol Verifikasi Bukti Dukung (Eviden) & Audit Trail Sistem',
        desc: 'Ketentuan unggah dokumen pendukung (sertifikat, laporan, atau tautan penyimpanan cloud HTTPS) yang diverifikasi langsung pada sistem serta pencatatan riwayat waktu login pengguna.',
        to: isEmbedded ? internalProtocolUrl : '/framework',
        cta: isEmbedded ? (currentUser?.role === 'superadmin_prp' ? 'Buka Audit Trail' : 'Buka Panduan Mutu') : 'Lihat Siklus PDCA',
        icon: ShieldCheck,
        type: 'TATA KELOLA MUTU',
        scope: 'SHA-256 Audit Trail',
        edition: 'SPMI ITPLN',
      },
    ];
  }, [currentUser?.role, isEmbedded]);

  // Koreografi pengungkapan tajuk katalog spesifikasi, garis kepala tabel, dan baris dokumen KPI.
  useEffect(() => {
    if (!mainRef.current) return undefined;
    return runArchitecturalMotion(mainRef.current, {
      heroSelector: '.doc-badge, .doc-title, .doc-desc',
      lineSelector: '.doc-head-rule',
      revealGroups: [{ selector: '.doc-row-container', stagger: 0.055 }],
    });
  }, []);

  return (
    <div
      ref={mainRef}
      style={{
        background: '#ffffff',
        minHeight: isEmbedded ? 'auto' : '100dvh',
        position: 'relative',
        color: '#072534',
      }}
    >
      <style>{`
        .doc-table-head {
          display: grid;
          grid-template-columns: 84px 1fr 200px;
          gap: 1.5rem;
          padding-bottom: 1rem;
        }
        .doc-row-link {
          display: grid;
          grid-template-columns: 84px 1fr 200px;
          gap: 1.5rem;
          padding: clamp(1.75rem, 3.5vw, 2.75rem) 1rem;
          align-items: center;
          text-decoration: none;
          color: #072534;
          border-bottom: 1px solid #D8E4EA;
          transition: background-color 0.2s ease;
        }
        .doc-dl-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          min-height: 44px;
          padding: 0.65rem 1.15rem;
          border-radius: 6px;
          border: 1px solid #094E68;
          background: #ffffff;
          color: #094E68;
          font-family: var(--ent-mono);
          font-size: 0.72rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
        }
        @media (hover: hover) {
          .doc-row-link:hover {
            background-color: #F7FAFB;
          }
          .doc-row-link:hover .doc-dl-btn {
            background-color: #094E68;
            border-color: #094E68;
            color: #ffffff;
          }
        }
        @media (max-width: 768px) {
          .doc-table-head {
            display: none;
          }
          .doc-row-link {
            grid-template-columns: 1fr;
            gap: 1rem;
            padding: 1.5rem 0.25rem;
          }
          .doc-dl-wrap {
            justify-content: flex-start !important;
          }
          .doc-dl-btn {
            width: 100%;
          }
        }
      `}</style>

      <section
        className="doc-hero"
        style={{
          padding: isEmbedded
            ? '0.5rem 0 2rem'
            : 'clamp(7.5rem, 11vw, 10rem) clamp(1.25rem, 4vw, 4rem) clamp(2.5rem, 5vw, 4rem)',
        }}
      >
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="doc-badge ent-eyebrow" style={{ marginBottom: '1.25rem' }}>
            SPESIFIKASI INSTRUMEN &amp; PEDOMAN RESMI KPI
          </div>

          <h1
            className="doc-title"
            style={{
              fontSize: 'clamp(2.35rem, 5.5vw, 4.5rem)',
              fontWeight: 800,
              letterSpacing: '-0.04em',
              margin: '0 0 1rem',
              lineHeight: 1.04,
              color: '#072534',
            }}
          >
            Spesifikasi &amp; Dokumen <span style={{ color: '#094E68' }}>KPI.</span>
          </h1>

          <div className="doc-desc" style={{ maxWidth: 660 }}>
            <p style={{ fontSize: 'clamp(0.96rem, 1.2vw, 1.08rem)', color: '#334155', lineHeight: 1.72, margin: 0 }}>
              Referensi standar tata kelola Key Performance Indicator (KPI) Institut Teknologi PLN meliputi koordinat tabel Excel, prosedur verifikasi bukti dukung, serta cetak laporan PDF dan Excel resmi pada ruang kerja internal.
            </p>
          </div>
        </div>
      </section>

      <section
        style={{
          padding: isEmbedded
            ? '0 0 2rem'
            : '0 clamp(1.25rem, 4vw, 4rem) clamp(5rem, 8vw, 8rem)',
        }}
      >
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="doc-table-head">
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#475569' }}>
              Indeks
            </div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#475569' }}>
              Instrumen &amp; Deskripsi
            </div>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#475569', textAlign: 'right' }}>
              Akses
            </div>
          </div>
          <div className="doc-head-rule" style={{ height: 2, background: '#094E68', width: '100%' }} />

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {kpiDocuments.map((doc) => {
              const DocIcon = doc.icon;
              return (
                <div key={doc.id} className="doc-row-container">
                  <Link to={doc.to} className="doc-row-link">
                    <div
                      style={{
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '1.35rem',
                        fontWeight: 700,
                        color: '#0E7480',
                        lineHeight: 1,
                      }}
                    >
                      {doc.id}.
                    </div>

                    <div>
                      <h2
                        style={{
                          fontSize: 'clamp(1.25rem, 2.4vw, 1.75rem)',
                          fontWeight: 800,
                          letterSpacing: '-0.025em',
                          margin: '0 0 0.55rem',
                          lineHeight: 1.2,
                          color: '#072534',
                        }}
                      >
                        {doc.name}
                      </h2>
                      <p style={{ fontSize: '0.94rem', color: '#334155', lineHeight: 1.68, margin: '0 0 1rem', maxWidth: 760 }}>
                        {doc.desc}
                      </p>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className="ent-badge ent-badge-info">{doc.type}</span>
                        <span aria-hidden="true" style={{ color: '#94A3B8', fontWeight: 700 }}>·</span>
                        <span className="ent-badge">{doc.scope}</span>
                        <span aria-hidden="true" style={{ color: '#94A3B8', fontWeight: 700 }}>·</span>
                        <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 600, color: '#475569', letterSpacing: '0.04em' }}>
                          {doc.edition}
                        </span>
                      </div>
                    </div>

                    <div className="doc-dl-wrap" style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <span className="doc-dl-btn">
                        <DocIcon size={14} strokeWidth={2} aria-hidden="true" />
                        <span>{doc.cta}</span>
                      </span>
                    </div>
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
