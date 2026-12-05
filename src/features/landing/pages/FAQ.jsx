import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, ArrowUpRight, BookOpen, FileText, Mail, MapPin, Phone } from 'lucide-react';
import gsap from 'gsap';
import { runArchitecturalMotion, prefersReducedMotion } from '../../../lib/smoothScroll';

const FAQS = [
  {
    q: 'Bagaimana alur pengisian, pengesahan, dan fitur Batal Sahkan KPI di ITPLN?',
    a: 'Akun unit kerja mengisi realisasi capaian dan mengunggah bukti dukung (eviden) lalu menekan Kirim. Notifikasi otomatis masuk ke Admin. Admin memeriksa setiap baris eviden, memberikan catatan revisi bila belum sesuai, atau mengesahkan data. Jika data yang telah disahkan masih memerlukan perbaikan berkas, Admin dapat menekan tombol Batal Sahkan agar unit mengunggah perbaikan sebelum data tampil di SPI.',
  },
  {
    q: 'Kapan akun SPI dapat melihat capaian dan mengunduh berkas eviden unit kerja?',
    a: 'Akun SPI hanya dapat melihat rekapitulasi capaian serta melakukan pratinjau dan unduh berkas eviden setelah data unit disahkan oleh Admin. Selain itu, SPI memiliki menu Input Mandiri KPI SPI untuk melaporkan target indikator kinerja unit SPI sendiri serta fitur ekspor Excel dan PDF.',
  },
  {
    q: 'Apakah akun Admin dan akun Unit PRP sudah dipisahkan sepenuhnya?',
    a: 'Ya. Akun Admin (berstatus murni Admin) memegang otoritas peninjauan, koreksi eviden, dan pengesahan seluruh unit, sedangkan akun Unit PRP merupakan akun entitas terpisah yang difokuskan murni menginput indikator KPI milik unit PRP sendiri.',
  },
  {
    q: 'Apakah bisa login beberapa akun berbeda di tab browser yang sama tanpa saling terpental?',
    a: 'Ya. Setiap tab peramban menggunakan penyimpanan sesi terisolasi sehingga tab 1 (misalnya akun Unit) dan tab 2 (misalnya akun Admin) tidak akan saling menimpa atau mengeluarkan sesi satu sama lain. Apabila satu akun yang sama login bersamaan di sesi/perangkat lain, sistem otomatis memunculkan peringatan sesi ganda secara realtime.',
  },
  {
    q: 'Bagaimana format verifikasi bukti dukung (eviden) dan ekspor PDF/Excel bekerja?',
    a: 'Seluruh berkas sertifikat, laporan PDF/gambar, maupun tautan penyimpanan cloud HTTPS dapat diverifikasi dan dibuka langsung dari pratinjau sistem maupun dari lembar laporan PDF A4 Landscape dan Excel resmi yang dihasilkan oleh backend.',
  },
  {
    q: 'Bagaimana standar target capaian dan jadwal periode evaluasi yang aktif saat ini?',
    a: 'Standar target capaian kinerja adalah 100%, dan capaian di bawah 100% ditandai otomatis sebagai Perlu Evaluasi. Konfigurasi difokuskan penuh pada periode berjalan 2025/2026 (konfigurasi periode 2027 ditunda sesuai ketetapan tim).',
  },
];

export default function FAQ() {
  const mainRef = useRef(null);
  const panelRefs = useRef([]);
  const iconRefs = useRef([]);
  const isInitialFaqRef = useRef(true);
  const [activeIndex, setActiveIndex] = useState(0);

  // Koreografi pengungkapan tajuk bantuan, garis pembatas seksi, baris FAQ, dan kartu kontak resmi.
  useEffect(() => {
    if (!mainRef.current) return undefined;
    return runArchitecturalMotion(mainRef.current, {
      heroSelector: '.faq-hero-eyebrow, .faq-hero-title, .faq-hero-desc',
      lineSelector: '.faq-rule',
      revealGroups: [
        { selector: '.faq-section-aside', stagger: 0.05 },
        { selector: '.faq-row', stagger: 0.05 },
        { selector: '.contact-card', stagger: 0.06 },
      ],
    });
  }, []);

  // Transisi buka panel jawaban FAQ dan rotasi ikon tambah saat topik dipilih.
  useEffect(() => {
    const reduced = prefersReducedMotion();

    iconRefs.current.forEach((iconEl, idx) => {
      if (!iconEl) return;
      const targetRotation = activeIndex === idx ? 45 : 0;
      if (reduced || isInitialFaqRef.current) {
        gsap.set(iconEl, { rotation: targetRotation });
      } else {
        gsap.to(iconEl, {
          rotation: targetRotation,
          duration: 0.24,
          ease: 'power2.out',
          overwrite: 'auto',
        });
      }
    });

    if (isInitialFaqRef.current) {
      isInitialFaqRef.current = false;
      return undefined;
    }

    if (activeIndex >= 0) {
      const activePanel = panelRefs.current[activeIndex];
      if (activePanel) {
        if (reduced) {
          gsap.set(activePanel, { opacity: 1, clearProps: 'transform' });
        } else {
          gsap.fromTo(
            activePanel,
            { opacity: 0, y: -4 },
            {
              opacity: 1,
              y: 0,
              duration: 0.24,
              ease: 'power2.out',
              clearProps: 'transform',
              overwrite: 'auto',
            },
          );
        }
      }
    }

    return undefined;
  }, [activeIndex]);

  return (
    <div
      ref={mainRef}
      style={{
        background: '#ffffff',
        minHeight: '100dvh',
        color: '#072534',
      }}
    >
      <style>{`
        .faq-hero-grid {
          display: grid;
          grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
          gap: clamp(1.5rem, 4vw, 3.5rem);
          align-items: end;
        }
        .faq-layout-grid {
          display: grid;
          grid-template-columns: minmax(190px, 260px) minmax(0, 1fr);
          gap: clamp(1.5rem, 4vw, 3.5rem);
          align-items: start;
        }
        .faq-trigger-btn {
          width: 100%;
          min-height: 56px;
          padding: clamp(1.35rem, 2.5vw, 1.85rem) 0.5rem;
          background: transparent;
          border: none;
          cursor: pointer;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 1.25rem;
          text-align: left;
          color: #072534;
          font-family: inherit;
          transition: background-color 0.2s ease, color 0.2s ease;
        }
        .faq-trigger-btn:focus-visible {
          outline: 2px solid #072534;
          outline-offset: 2px;
          box-shadow: 0 0 0 2px #FFFFFF, 0 0 0 4px #0E7480;
          border-radius: 6px;
        }
        .faq-plus-icon {
          width: 36px;
          height: 36px;
          border-radius: 8px;
          border: 1px solid #64748B;
          background: #F7FAFB;
          color: #094E68;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
        }
        .faq-trigger-btn[aria-expanded="true"] .faq-plus-icon {
          background: #094E68;
          border-color: #094E68;
          color: #ffffff;
        }
        .contact-cards-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 1.25rem;
        }
        .contact-card-link {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 1rem;
          padding: clamp(1.35rem, 2.5vw, 1.85rem);
          border-radius: 8px;
          border: 1px solid #64748B;
          background: #F7FAFB;
          color: #072534;
          text-decoration: none;
          transition: border-color 0.2s ease, background-color 0.2s ease;
        }
        @media (hover: hover) {
          .faq-trigger-btn:hover {
            background-color: #F7FAFB;
          }
          .faq-trigger-btn:hover .faq-q-text {
            color: #094E68;
          }
          .contact-card-link:hover {
            background-color: #ffffff;
            border-color: #094E68;
          }
        }
        @media (max-width: 860px) {
          .faq-hero-grid,
          .faq-layout-grid,
          .contact-cards-grid {
            grid-template-columns: 1fr;
          }
        }
      `}</style>

      <section
        style={{
          padding: 'clamp(7.5rem, 11vw, 10rem) clamp(1.25rem, 4vw, 4rem) clamp(2.5rem, 5vw, 4rem)',
        }}
      >
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="faq-hero-grid">
            <div>
              <div className="faq-hero-eyebrow ent-eyebrow" style={{ marginBottom: '1.25rem' }}>
                PUSAT BANTUAN &amp; KONTAK TEKNIS
              </div>
              <h1
                className="faq-hero-title"
                style={{
                  fontSize: 'clamp(2.35rem, 5.5vw, 4.5rem)',
                  fontWeight: 800,
                  letterSpacing: '-0.04em',
                  lineHeight: 1.04,
                  margin: 0,
                  color: '#072534',
                }}
              >
                Pertanyaan Umum &amp; <span style={{ color: '#094E68' }}>Layanan KPI.</span>
              </h1>
            </div>

            <div className="faq-hero-desc">
              <p
                style={{
                  fontSize: 'clamp(0.96rem, 1.2vw, 1.08rem)',
                  color: '#334155',
                  margin: '0 0 1.25rem',
                  lineHeight: 1.72,
                }}
              >
                Penjelasan teknis mengenai prosedur pengiriman bukti dukung, pemisahan peran Admin, Unit PRP, dan SPI, isolasi sesi multi-tab, serta saluran koordinasi resmi ITPLN.
              </p>
              <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                <Link to="/guide" className="ent-btn" style={{ minHeight: 44 }}>
                  <BookOpen size={15} aria-hidden="true" />
                  <span>Baca SOP Pelaporan</span>
                </Link>
                <Link to="/documents" className="ent-btn ent-btn-primary" style={{ minHeight: 44 }}>
                  <FileText size={15} aria-hidden="true" />
                  <span>Buka Dokumen &amp; Spesifikasi</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section style={{ padding: '0 clamp(1.25rem, 4vw, 4rem) clamp(4rem, 7vw, 6rem)' }}>
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="faq-rule" style={{ height: 2, background: '#094E68', width: '100%', marginBottom: 'clamp(2rem, 4vw, 3rem)' }} />

          <div className="faq-layout-grid">
            <div className="faq-section-aside">
              <div
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  color: '#0E7480',
                  marginBottom: '0.5rem',
                }}
              >
                Direktori Tanya Jawab
              </div>
              <p style={{ margin: 0, fontSize: '0.88rem', color: '#475569', lineHeight: 1.6 }}>
                Pilih topik pertanyaan untuk membaca ketentuan operasional secara lengkap.
              </p>
            </div>

            <div>
              {FAQS.map((faq, idx) => {
                const isActive = activeIndex === idx;
                const buttonId = `faq-trigger-${idx}`;
                const panelId = `faq-panel-${idx}`;

                return (
                  <div
                    key={faq.q}
                    className="faq-row"
                    style={{ borderBottom: '1px solid #D8E4EA' }}
                  >
                    <h2 style={{ margin: 0, fontSize: 'inherit', fontWeight: 'inherit' }}>
                      <button
                        id={buttonId}
                        type="button"
                        aria-expanded={isActive}
                        aria-controls={panelId}
                        onClick={() => setActiveIndex(isActive ? -1 : idx)}
                        className="faq-trigger-btn"
                      >
                        <span
                          className="faq-q-text"
                          style={{
                            fontFamily: 'Outfit, sans-serif',
                            fontSize: 'clamp(1.12rem, 1.8vw, 1.42rem)',
                            fontWeight: 700,
                            letterSpacing: '-0.02em',
                            lineHeight: 1.32,
                            transition: 'color 0.2s ease',
                          }}
                        >
                          {faq.q}
                        </span>
                        <span
                          ref={(el) => {
                            iconRefs.current[idx] = el;
                          }}
                          className="faq-plus-icon"
                          aria-hidden="true"
                        >
                          <Plus size={18} strokeWidth={2.2} />
                        </span>
                      </button>
                    </h2>

                    <div
                      ref={(el) => {
                        panelRefs.current[idx] = el;
                      }}
                      id={panelId}
                      role="region"
                      aria-labelledby={buttonId}
                      hidden={!isActive}
                      style={{
                        padding: '0 0.5rem 1.75rem',
                      }}
                    >
                      <p
                        style={{
                          margin: 0,
                          color: '#334155',
                          fontSize: '0.96rem',
                          lineHeight: 1.75,
                          maxWidth: 780,
                        }}
                      >
                        {faq.a}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section style={{ padding: '0 clamp(1.25rem, 4vw, 4rem) clamp(5rem, 9vw, 8rem)' }}>
        <div style={{ maxWidth: 1320, margin: '0 auto' }}>
          <div className="faq-rule" style={{ height: 1, background: '#D8E4EA', width: '100%', marginBottom: 'clamp(2.5rem, 5vw, 3.5rem)' }} />

          <div className="faq-layout-grid">
            <div className="faq-section-aside">
              <div
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  color: '#0E7480',
                  marginBottom: '0.5rem',
                }}
              >
                Kanal Koordinasi Resmi
              </div>
              <p style={{ margin: 0, fontSize: '0.88rem', color: '#475569', lineHeight: 1.6 }}>
                Hubungi tim administrasi kinerja ITPLN pada jam kerja operasional untuk kendala akun, koreksi bukti, atau konsultasi perhitungan indikator.
              </p>
            </div>

            <div className="contact-cards-grid">
              <a
                href="mailto:spmi@itpln.ac.id"
                className="contact-card contact-card-link"
                style={{
                  gridColumn: '1 / -1',
                  background: '#062C3D',
                  borderColor: '#094E68',
                  color: '#ffffff',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      letterSpacing: '0.1em',
                      textTransform: 'uppercase',
                      color: '#C5DEE8',
                    }}
                  >
                    <Mail size={15} /> Surat Elektronik Direktorat PRP &amp; SPMI
                  </span>
                  <ArrowUpRight size={20} color="#C5DEE8" style={{ flexShrink: 0 }} />
                </div>

                <div
                  style={{
                    fontFamily: 'Outfit, sans-serif',
                    fontSize: 'clamp(1.25rem, 3.6vw, 2.35rem)',
                    fontWeight: 800,
                    letterSpacing: '-0.03em',
                    lineHeight: 1.15,
                    color: '#ffffff',
                    overflowWrap: 'anywhere',
                  }}
                >
                  spmi@itpln.ac.id
                </div>

                <div style={{ fontSize: '0.86rem', color: '#C5DEE8', lineHeight: 1.5 }}>
                  Sertakan kode indikator KPI (mis. A.1 atau D.6) dan nama unit kerja pada subjek pesan untuk mempercepat penanganan.
                </div>
              </a>

              <a
                href="https://maps.google.com/?q=Menara+PLN,+Jl.+Lingkar+Luar+Barat,+Duri+Kosambi,+Cengkareng,+Jakarta+Barat+11750"
                target="_blank"
                rel="noreferrer"
                className="contact-card contact-card-link"
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.68rem',
                      fontWeight: 700,
                      letterSpacing: '0.1em',
                      textTransform: 'uppercase',
                      color: '#0E7480',
                    }}
                  >
                    <MapPin size={15} /> Kampus Pusat ITPLN
                  </span>
                  <ArrowUpRight size={18} color="#094E68" style={{ flexShrink: 0 }} />
                </div>

                <div>
                  <div
                    style={{
                      fontFamily: 'Outfit, sans-serif',
                      fontSize: '1.25rem',
                      fontWeight: 800,
                      color: '#072534',
                      marginBottom: '0.35rem',
                      letterSpacing: '-0.02em',
                    }}
                  >
                    Menara PLN
                  </div>
                  <div style={{ fontSize: '0.92rem', color: '#334155', lineHeight: 1.6 }}>
                    Jl. Lingkar Luar Barat, Duri Kosambi, Cengkareng, Jakarta Barat 11750
                  </div>
                </div>
              </a>

              <a href="tel:+62215440342" className="contact-card contact-card-link">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.68rem',
                      fontWeight: 700,
                      letterSpacing: '0.1em',
                      textTransform: 'uppercase',
                      color: '#0E7480',
                    }}
                  >
                    <Phone size={15} /> Telepon Sekretariat
                  </span>
                  <ArrowUpRight size={18} color="#094E68" style={{ flexShrink: 0 }} />
                </div>

                <div>
                  <div
                    style={{
                      fontFamily: 'Outfit, sans-serif',
                      fontSize: '1.25rem',
                      fontWeight: 800,
                      color: '#072534',
                      marginBottom: '0.35rem',
                      letterSpacing: '-0.02em',
                    }}
                  >
                    (021) 5440342
                  </div>
                  <div style={{ fontSize: '0.92rem', color: '#334155', lineHeight: 1.6 }}>
                    Sekretariat Direktorat Perencanaan &amp; Pengembangan (PRP)
                    <br />
                    Senin s.d. Jumat, 08.00 - 16.00 WIB
                  </div>
                </div>
              </a>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
