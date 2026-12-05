import { useRef, useState, useMemo } from 'react';
import { Search, BookMarked, X } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(ScrollTrigger);

const GLOSSARY_TERMS = [
  {
    term: 'KPI',
    expansion: 'Key Performance Indicator Operasional Unit',
    category: 'Kinerja Internal',
    description:
      'Indikator kinerja terukur yang berlaku pada unit kerja, biro, fakultas, lembaga, serta SPI di lingkungan ITPLN dengan standar target capaian 100%.',
  },
  {
    term: 'Admin',
    expansion: 'Administrator Terpusat Evaluasi KPI',
    category: 'Tata Kelola',
    description:
      'Entitas otoritas tertinggi yang mengelola desainer tabel dinamis, meninjau bukti dukung seluruh unit, memberikan catatan koreksi per baris, mengesahkan data, serta membatalkan pengesahan.',
  },
  {
    term: 'Unit PRP',
    expansion: 'Akun Unit Kerja Perencanaan dan Pengembangan',
    category: 'Unit Penginput',
    description:
      'Akun entitas unit kerja yang dipisahkan sepenuhnya dari akun Admin dan difokuskan murni menginput indikator KPI milik unit PRP sendiri.',
  },
  {
    term: 'SPI',
    expansion: 'Satuan Pengawasan Intern ITPLN',
    category: 'Pengawasan Internal',
    description:
      'Unit pengawas internal yang menginput target KPI mandiri SPI serta melakukan pratinjau, unduh berkas eviden, dan ekspor Excel/PDF atas data unit kerja yang telah disahkan Admin.',
  },
  {
    term: 'Batal Sahkan',
    expansion: 'Pembatalan Pengesahan Capaian Unit',
    category: 'Kontrol Kualitas',
    description:
      'Fitur otoritas Admin untuk menarik kembali status sah apabila terdapat berkas eviden yang kurang lengkap sehingga unit dapat mengunggah perbaikan sebelum data tampil di akun SPI.',
  },
  {
    term: 'Eviden',
    expansion: 'Dokumen Bukti Pendukung Capaian',
    category: 'Verifikasi Mutu',
    description:
      'Berkas sertifikat, surat keputusan, laporan PDF/gambar, atau tautan penyimpanan cloud berformat HTTPS yang diverifikasi langsung dari lembar laporan maupun pratinjau sistem.',
  },
  {
    term: 'Koordinat E3',
    expansion: 'Sinkronisasi Koordinat Kolom & Baris Excel',
    category: 'Tabel Dinamis',
    description:
      'Penomoran kolom A s.d. L dan baris berurutan ala Excel pada tabel KPI untuk mempermudah pembacaan sel target, realisasi, capaian, dan penarikan rumus otomatis.',
  },
  {
    term: 'PIC',
    expansion: 'Person In Charge (Penanggung Jawab Indikator)',
    category: 'Peran Operasional',
    description:
      'Kode unit kerja penanggung jawab yang menghimpun data realisasi, mengunggah bukti eviden sah, dan menindaklanjuti catatan revisi realtime pada baris indikatornya.',
  },
  {
    term: 'SPMI',
    expansion: 'Sistem Penjaminan Mutu Internal',
    category: 'Mutu Institusi',
    description:
      'Siklus penetapan, pelaksanaan, evaluasi, pengendalian, dan peningkatan standar kinerja unit secara berkelanjutan di lingkungan Institut Teknologi PLN.',
  },
  {
    term: 'Audit Trail',
    expansion: 'Jejak Rekam Aktivitas & Riwayat Login',
    category: 'Keamanan Sistem',
    description:
      'Pencatatan kronologis atas setiap aktivitas login pengguna (Admin, SPI, BPTI, dan unit kerja), pengajuan data, pengesahan, hingga pembatalan validasi beserta penanda waktu akurat.',
  },
];

export default function Glossary() {
  const mainRef = useRef(null);
  const [searchQuery, setSearchQuery] = useState('');

  const filteredTerms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return GLOSSARY_TERMS;
    return GLOSSARY_TERMS.filter(
      (item) =>
        item.term.toLowerCase().includes(q) ||
        item.expansion.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  useGSAP(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return undefined;
    }

    const tl = gsap.timeline({ delay: 0.06, defaults: { ease: 'expo.out' } });
    tl.fromTo('.glos-badge', { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.65 })
      .fromTo('.glos-title', { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.85 }, '-=0.45')
      .fromTo('.glos-desc', { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.7 }, '-=0.5')
      .fromTo('.glos-search-bar', { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.7 }, '-=0.45');
  }, { scope: mainRef });

  useGSAP(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return undefined;
    }

    const rows = gsap.utils.toArray('.glos-row');
    rows.forEach((row) => {
      gsap.fromTo(
        row,
        { opacity: 0, y: 18 },
        {
          opacity: 1,
          y: 0,
          duration: 0.55,
          ease: 'power3.out',
          scrollTrigger: {
            trigger: row,
            start: 'top 92%',
            once: true,
          },
        }
      );
    });
  }, { scope: mainRef, dependencies: [filteredTerms] });

  return (
    <div
      ref={mainRef}
      style={{
        background: '#ffffff',
        minHeight: '100dvh',
        position: 'relative',
        color: '#072534',
      }}
    >
      <style>{`
        .glos-hero-grid {
          display: grid;
          grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
          gap: clamp(1.5rem, 4vw, 3.5rem);
          align-items: end;
        }
        .glos-search-shell {
          position: sticky;
          top: 84px;
          z-index: 20;
          margin-top: clamp(2rem, 4vw, 3rem);
          background: #ffffff;
          border: 1.5px solid #64748B;
          border-radius: 8px;
          box-shadow: 0 10px 24px -12px rgba(7, 37, 52, 0.1);
          transition: border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .glos-search-shell:focus-within {
          border-color: #0E7480;
          outline: 2px solid #0E7480;
          outline-offset: 2px;
        }
        .glos-search-input {
          width: 100%;
          min-height: 58px;
          padding: 0.95rem 3.5rem 0.95rem 3.35rem;
          background: transparent;
          border: none;
          font-size: clamp(0.95rem, 1.2vw, 1.08rem);
          font-weight: 500;
          color: #072534;
          font-family: inherit;
        }
        .glos-search-input::placeholder {
          color: #475569;
        }
        .glos-clear-btn {
          position: absolute;
          top: 50%;
          right: 0.65rem;
          transform: translateY(-50%);
          width: 44px;
          height: 44px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border-radius: 8px;
          border: none;
          background: transparent;
          color: #475569;
          cursor: pointer;
          transition: background-color 0.2s ease, color 0.2s ease;
        }
        .glos-clear-btn:hover {
          background: #EDF3F6;
          color: #072534;
        }
        .glos-table-head {
          display: grid;
          grid-template-columns: minmax(180px, 280px) minmax(0, 1fr);
          gap: clamp(1.25rem, 3.5vw, 3rem);
          padding-bottom: 1rem;
          border-bottom: 2px solid #094E68;
        }
        .glos-row {
          display: grid;
          grid-template-columns: minmax(180px, 280px) minmax(0, 1fr);
          gap: clamp(1.25rem, 3.5vw, 3rem);
          padding: clamp(1.65rem, 3vw, 2.5rem) 0.75rem;
          border-bottom: 1px solid #D8E4EA;
          align-items: start;
          transition: background-color 0.2s ease;
        }
        @media (hover: hover) {
          .glos-row:hover {
            background-color: #F7FAFB;
          }
        }
        @media (max-width: 768px) {
          .glos-hero-grid {
            grid-template-columns: 1fr;
            align-items: start;
          }
          .glos-search-shell {
            position: relative;
            top: auto;
          }
          .glos-table-head {
            display: none;
          }
          .glos-row {
            grid-template-columns: 1fr;
            gap: 0.75rem;
            padding: 1.5rem 0.25rem;
          }
        }
      `}</style>

      <section
        style={{
          padding: 'clamp(7.5rem, 11vw, 10rem) clamp(1.25rem, 4vw, 4rem) clamp(2rem, 4vw, 3rem)',
        }}
      >
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="glos-hero-grid">
            <div>
              <div className="glos-badge ent-eyebrow" style={{ marginBottom: '1.25rem' }}>
                DIREKTORI TERMINOLOGI TATA KELOLA
              </div>
              <h1
                className="glos-title"
                style={{
                  fontSize: 'clamp(2.35rem, 5.5vw, 4.5rem)',
                  fontWeight: 800,
                  letterSpacing: '-0.04em',
                  margin: 0,
                  lineHeight: 1.04,
                  color: '#072534',
                }}
              >
                Glosarium <span style={{ color: '#094E68' }}>Kinerja.</span>
              </h1>
            </div>

            <div className="glos-desc">
              <p
                style={{
                  fontSize: 'clamp(0.96rem, 1.2vw, 1.08rem)',
                  color: '#334155',
                  lineHeight: 1.72,
                  margin: 0,
                }}
              >
                Daftar istilah resmi, kode peran, dan definisi operasional yang digunakan dalam pengelolaan Key Performance Indicator (KPI) unit kerja di lingkungan ITPLN.
              </p>
            </div>
          </div>

          <div className="glos-search-bar glos-search-shell">
            <label
              htmlFor="glossary-search"
              style={{
                position: 'absolute',
                width: 1,
                height: 1,
                padding: 0,
                margin: -1,
                overflow: 'hidden',
                clip: 'rect(0, 0, 0, 0)',
                whiteSpace: 'nowrap',
                border: 0,
              }}
            >
              Cari singkatan atau definisi istilah kinerja
            </label>
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: '50%',
                left: '1.15rem',
                transform: 'translateY(-50%)',
                color: '#0E7480',
                display: 'flex',
                pointerEvents: 'none',
              }}
            >
              <Search size={20} strokeWidth={2} />
            </div>
            <input
              id="glossary-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari istilah (mis. KPI, SPI, Batal Sahkan, Eviden)..."
              className="glos-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="glos-clear-btn"
                aria-label="Bersihkan kata kunci pencarian"
              >
                <X size={18} />
              </button>
            )}
          </div>

          <div
            aria-live="polite"
            style={{
              marginTop: '0.85rem',
              fontFamily: 'var(--ent-mono)',
              fontSize: '0.72rem',
              fontWeight: 600,
              color: '#475569',
              letterSpacing: '0.04em',
            }}
          >
            Menampilkan {filteredTerms.length} dari {GLOSSARY_TERMS.length} istilah terdaftar
          </div>
        </div>
      </section>

      <section style={{ padding: '0 clamp(1.25rem, 4vw, 4rem) clamp(5rem, 8vw, 8rem)' }}>
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="glos-table-head">
            <div
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.68rem',
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: '#475569',
              }}
            >
              Singkatan &amp; Kategori
            </div>
            <div
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.68rem',
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: '#475569',
              }}
            >
              Kepanjangan &amp; Definisi Operasional
            </div>
          </div>

          {filteredTerms.length > 0 ? (
            <dl style={{ margin: 0 }}>
              {filteredTerms.map((item) => (
                <div key={item.term} className="glos-row">
                  <dt style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', alignItems: 'flex-start' }}>
                    <span
                      style={{
                        fontFamily: 'Outfit, sans-serif',
                        fontSize: 'clamp(1.75rem, 3vw, 2.35rem)',
                        fontWeight: 800,
                        color: '#094E68',
                        letterSpacing: '-0.03em',
                        lineHeight: 1.05,
                      }}
                    >
                      {item.term}
                    </span>
                    <span className="ent-badge ent-badge-info">{item.category}</span>
                  </dt>

                  <dd style={{ margin: 0 }}>
                    <div
                      style={{
                        fontSize: 'clamp(1.02rem, 1.4vw, 1.18rem)',
                        fontWeight: 700,
                        color: '#072534',
                        marginBottom: '0.45rem',
                        letterSpacing: '-0.015em',
                        lineHeight: 1.35,
                      }}
                    >
                      {item.expansion}
                    </div>
                    <p
                      style={{
                        fontSize: '0.95rem',
                        color: '#334155',
                        lineHeight: 1.72,
                        margin: 0,
                        maxWidth: 780,
                      }}
                    >
                      {item.description}
                    </p>
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <div
              style={{
                marginTop: '1.5rem',
                padding: 'clamp(2.5rem, 6vw, 4.5rem) 1.5rem',
                textAlign: 'center',
                background: '#F7FAFB',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
              }}
            >
              <BookMarked size={40} strokeWidth={1.6} color="#094E68" style={{ margin: '0 auto 1rem' }} />
              <h2
                style={{
                  fontSize: '1.35rem',
                  fontWeight: 800,
                  letterSpacing: '-0.02em',
                  color: '#072534',
                  margin: '0 0 0.45rem',
                }}
              >
                Istilah tidak ditemukan
              </h2>
              <p style={{ fontSize: '0.94rem', color: '#475569', margin: '0 0 1.25rem' }}>
                Tidak ada entri glosarium yang cocok dengan kata kunci &ldquo;{searchQuery}&rdquo;.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="ent-btn ent-btn-primary"
                style={{ minHeight: 44 }}
              >
                Tampilkan Semua Istilah
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
