import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion, useScroll, useSpring, useTransform } from 'framer-motion';
import { Briefcase, Compass, LogIn, ShieldCheck, TrendingUp, Users } from 'lucide-react';
import { readMergedUsers } from '../../auth/authAccounts';
import { readSystemConfig } from '../../internal/adminStore';
import { fetchPublicPortalMeta } from '../../../lib/realtimeSync';
import { KPI_SECTIONS_CONFIG } from '../../kpi/kpiTemplateConfig';
import { smoothScrollTo } from '../../../lib/smoothScroll';
import {
  ARCH_EASE,
  ARCH_SPRING,
} from '../../../shared/components/motionTokens';
import {
  ScrollCurtainCard,
  ScrollMaskLine,
  ScrollOdometer,
  ScrollReveal,
  ScrollRule,
} from '../../../shared/components/ScrollChoreography';
import EnterpriseArchitecture from '../components/EnterpriseArchitecture';

export default function Home() {
  const heroRef = useRef(null);
  const reduced = useReducedMotion();
  const [accountCount, setAccountCount] = useState(() => readMergedUsers().length);
  const [institutionName, setInstitutionName] = useState(
    () => String(readSystemConfig()?.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN',
  );

  useEffect(() => {
    let active = true;
    fetchPublicPortalMeta().then((meta) => {
      if (!active || !meta?.ok) return;
      if (typeof meta.accountCount === 'number' && meta.accountCount > 0) {
        setAccountCount(meta.accountCount);
      }
      if (meta.institutionName) {
        setInstitutionName(String(meta.institutionName).trim() || 'Institut Teknologi PLN');
      }
    });
    const onConfigUpdate = (event) => {
      if (event?.type === 'storage' && event.key && event.key !== 'prp_system_config') return;
      const next = String(readSystemConfig()?.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN';
      setInstitutionName(next);
    };
    window.addEventListener('prp-admin-updated', onConfigUpdate);
    window.addEventListener('storage', onConfigUpdate);
    return () => {
      active = false;
      window.removeEventListener('prp-admin-updated', onConfigUpdate);
      window.removeEventListener('storage', onConfigUpdate);
    };
  }, []);

  // Koreografi kontinu Hero saat digulir turun dan kembali terbuka mulus saat digulir naik ke puncak.
  const { scrollYProgress: heroScrollProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  });
  const heroSmooth = useSpring(heroScrollProgress, ARCH_SPRING);
  const heroBgY = useTransform(heroSmooth, [0, 1], ['0%', '16%']);
  const heroBgScale = useTransform(heroSmooth, [0, 1], [1.05, 1.12]);
  const heroContentY = useTransform(heroSmooth, [0, 1], [0, -34]);
  const heroContentOpacity = useTransform(heroSmooth, [0, 0.85, 1], [1, 0.35, 0.15]);

  const corporatePillars = useMemo(
    () => [
      { idx: '01', target: 4, suffix: '', pad: true, label: 'Perspektif KPI Unit', sub: 'Keberlanjutan · Mahasiswa · Bisnis Internal · Kepatuhan' },
      { idx: '02', target: 100, suffix: '%', pad: false, label: 'Standar Target Capaian', sub: 'Capaian di bawah 100% ditandai otomatis untuk evaluasi' },
      { idx: '03', target: 4, suffix: '', pad: true, label: 'Peran Otoritas Sistem', sub: 'Admin Terpusat · Unit Kerja PIC · Audit SPI · Pimpinan Rektorat' },
      { idx: '04', target: accountCount, suffix: '', pad: true, label: 'Akun KPI Terdaftar', sub: 'Isolasi sesi multi-tab mandiri & rantai audit SHA-256' },
    ],
    [accountCount],
  );

  const perspectiveMetrics = useMemo(() => {
    const byCode = new Map(KPI_SECTIONS_CONFIG.map((sec) => [String(sec.code || '').toUpperCase(), sec]));
    const positiveSum = KPI_SECTIONS_CONFIG
      .filter((sec) => !sec.isPenaltySection)
      .reduce((acc, sec) => acc + (Number(sec.totalWeight) || 0), 0);
    const penaltySum = KPI_SECTIONS_CONFIG
      .filter((sec) => sec.isPenaltySection)
      .reduce((acc, sec) => acc + (Number(sec.totalWeight) || 0), 0);
    const weightOf = (code, fallback) => {
      const sec = byCode.get(code);
      return sec && Number.isFinite(Number(sec.totalWeight)) ? Number(sec.totalWeight) : fallback;
    };
    const wA = weightOf('A', 25);
    const wB = weightOf('B', 26);
    const wC = weightOf('C', 49);
    const wD = weightOf('D', -15);
    return {
      positiveSum,
      penaltySum,
      cards: [
        {
          code: 'PERSPEKTIF A',
          weightLabel: `Bobot ${wA}%`,
          icon: TrendingUp,
          title: 'Keberlanjutan & Finansial',
          summary: 'Pertumbuhan pendapatan institusi, realisasi kerja sama dan riset berbayar, serta efisiensi arus kas operasional unit kerja ITPLN.',
          focus: 'PPA · BAKT · BKU · LPPM · PRP',
        },
        {
          code: 'PERSPEKTIF B',
          weightLabel: `Bobot ${wB}%`,
          icon: Users,
          title: 'Mahasiswa & Pemangku Kepentingan',
          summary: 'Mutu layanan akademik, kepuasan mahasiswa dan mitra industri ketenagalistrikan, penerimaan mahasiswa baru, serta keterserapan lulusan.',
          focus: 'PPA · PJM · BPKA · BKK · BKAI · BPIK',
        },
        {
          code: 'PERSPEKTIF C',
          weightLabel: `Bobot ${wC}%`,
          icon: Briefcase,
          title: 'Proses Bisnis Internal & Kapabilitas',
          summary: 'Kepatuhan kalender akademik, transformasi sistem digital BPTI, publikasi riset bereputasi, sertifikasi kompetensi, dan layanan biro.',
          focus: 'FAK · LPPM · SDM · BKAN · BPTI · PJM',
        },
        {
          code: 'PERSPEKTIF D',
          weightLabel: `Kepatuhan (Pengurang ${wD} Poin)`,
          icon: ShieldCheck,
          title: 'Kepatuhan, Tata Kelola & Audit SPI',
          summary: 'Ketepatan pelaporan anggaran dan tata kelola, kepatuhan sistem informasi dan WBS, serta tindak lanjut hasil pemeriksaan SPI (D.6).',
          focus: 'BAG · BAKT · PRP · BPTI · WBS · SPI',
        },
      ],
    };
  }, []);
  const perspectiveCards = perspectiveMetrics.cards;

  const performanceFlowSteps = useMemo(
    () => [
      {
        step: '01',
        phase: 'PLAN',
        actor: 'Admin PRP',
        title: 'Penetapan Struktur & Distribusi Periode',
        detail: 'Admin menyusun indikator Perspektif A sampai D, bobot poin, rumus otomatis, dan penugasan PIC Utama/Co-PIC lalu mendistribusikan formulir periode aktif.',
      },
      {
        step: '02',
        phase: 'DO',
        actor: 'Unit Kerja & SPI',
        title: 'Pengisian Realisasi & Lampiran Eviden',
        detail: 'Unit PIC Utama mengisi angka capaian per baris dan melampirkan bukti dokumen (maks. 2 MB) atau tautan Google Drive terverifikasi, lalu mengirim pengajuan.',
      },
      {
        step: '03',
        phase: 'CHECK',
        actor: 'Admin Verifikator',
        title: 'Review Per Baris, Revisi & Pengesahan',
        detail: 'Admin memverifikasi bukti dukung, mengirim catatan revisi bila dokumen perlu dilengkapi, mengesahkan capaian unit, dan melakukan penguncian final.',
      },
      {
        step: '04',
        phase: 'ACT',
        actor: 'Audit SPI & Pimpinan',
        title: 'Audit Tervalidasi & Evaluasi Eksekutif',
        detail: 'SPI memeriksa capaian dan mengunduh arsip eviden tervalidasi, sementara Rektor dan Wakil Rektor memantau skor institusi serta indikator merah/hijau.',
      },
    ],
    [],
  );

  const handleScrollToArsitektur = (event) => {
    event.preventDefault();
    const target = document.getElementById('arsitektur');
    if (target) {
      const topOffset = Math.max(0, target.getBoundingClientRect().top + window.scrollY - 82);
      smoothScrollTo(topOffset, { duration: 0.95 });
    }
  };

  return (
    <div style={{ background: '#ffffff', overflowX: 'clip', color: '#072534' }}>
      <style>{`
        .home-ledger-grid {
          max-width: 1400px;
          margin: 0 auto;
          display: grid;
          grid-template-columns: repeat(4, 1fr);
        }
        .corp-pillar-cell {
          padding: 2.25rem 1.85rem;
          border-right: 1px solid #D8E4EA;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          transition: background-color 0.25s ease;
        }
        .corp-pillar-cell:last-child {
          border-right: none;
        }
        .corp-pillar-cell:hover {
          background: #F7FAFB;
        }
        .home-persp-grid {
          max-width: 1400px;
          margin: 3.25rem auto 0;
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border: 1px solid #BFD2DC;
          border-radius: 8px;
          background: #FFFFFF;
          overflow: hidden;
        }
        .home-persp-card {
          padding: 1.75rem 1.85rem;
          border-right: 1px solid #D8E4EA;
          border-bottom: 1px solid #D8E4EA;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 0.9rem;
          background: #FFFFFF;
          transition: background-color 0.2s ease;
        }
        .home-persp-card:nth-child(2n) {
          border-right: none;
        }
        .home-persp-card:nth-last-child(-n + 2) {
          border-bottom: none;
        }
        .home-persp-card:hover {
          background: #F7FAFB;
        }
        .home-flow-band {
          background: #FFFFFF;
          border-bottom: 1px solid #D8E4EA;
          padding: clamp(3.5rem, 6vw, 5.25rem) clamp(1.25rem, 4vw, 3.5rem);
        }
        .home-flow-list {
          max-width: 1400px;
          margin: 2.25rem auto 0;
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 0;
          border-top: 2px solid #094E68;
          border-bottom: 1px solid #D8E4EA;
        }
        .home-flow-step {
          padding: 1.6rem 1.4rem;
          border-right: 1px solid #D8E4EA;
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
        }
        .home-flow-step:last-child {
          border-right: none;
        }
        @media (max-width: 960px) {
          .home-persp-grid {
            grid-template-columns: 1fr;
          }
          .home-persp-card {
            border-right: none;
            border-bottom: 1px solid #D8E4EA !important;
          }
          .home-persp-card:last-child {
            border-bottom: none !important;
          }
          .home-flow-list {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .home-flow-step:nth-child(2n) {
            border-right: none;
          }
          .home-flow-step:nth-child(-n + 2) {
            border-bottom: 1px solid #D8E4EA;
          }
        }
        @media (max-width: 600px) {
          .home-flow-list {
            grid-template-columns: 1fr;
          }
          .home-flow-step {
            border-right: none;
            border-bottom: 1px solid #D8E4EA;
          }
          .home-flow-step:last-child {
            border-bottom: none;
          }
        }
        .arch-inline-cta {
          display: inline-flex;
          align-items: center;
          gap: 0.65rem;
          min-height: 44px;
          padding: 0.85rem 1.45rem;
          border: 1px solid #094E68;
          border-radius: 6px;
          background: #094E68;
          color: #ffffff;
          font-family: var(--ent-mono);
          font-size: 0.72rem;
          font-weight: 600;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          text-decoration: none;
          transition: background-color 0.22s ease, border-color 0.22s ease, color 0.22s ease, transform 0.22s ease;
        }
        .arch-inline-cta:hover {
          background: #0E7480;
          border-color: #0E7480;
          color: #ffffff;
          transform: translateY(-1px);
        }
        @media (max-width: 1024px) {
          .home-ledger-grid {
            grid-template-columns: repeat(2, 1fr);
          }
          .corp-pillar-cell:nth-child(2) {
            border-right: none;
          }
          .corp-pillar-cell:nth-child(1),
          .corp-pillar-cell:nth-child(2) {
            border-bottom: 1px solid #D8E4EA;
          }
        }
        @media (max-width: 600px) {
          .home-ledger-grid {
            grid-template-columns: 1fr;
          }
          .corp-pillar-cell {
            border-right: none !important;
            border-bottom: 1px solid #D8E4EA;
            padding: 1.65rem 1.25rem;
          }
        }
      `}</style>

      <section
        id="beranda"
        ref={heroRef}
        className="hero-section"
        style={{
          position: 'relative',
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          padding: 'clamp(7rem, 11vw, 9.5rem) 0 clamp(4rem, 7vw, 6rem)',
          overflow: 'hidden',
          background: '#062C3D',
        }}
      >
        <div className="hero-bg" style={{ position: 'absolute', inset: '-10%', zIndex: 0 }}>
          <motion.div
            className="hero-bg-inner"
            style={{
              position: 'absolute',
              inset: 0,
              backgroundImage: 'url(/pln_view.jpg)',
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              y: reduced ? 0 : heroBgY,
              scale: reduced ? 1.05 : heroBgScale,
              willChange: 'transform',
            }}
          />
        </div>

        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'linear-gradient(180deg, rgba(6, 44, 61, 0.84) 0%, rgba(6, 44, 61, 0.78) 45%, rgba(6, 44, 61, 0.94) 100%)',
            zIndex: 1,
          }}
        />

        <motion.div
          className="container hero-content-wrap home-hero-content"
          style={{
            position: 'relative',
            zIndex: 10,
            width: '100%',
            y: reduced ? 0 : heroContentY,
            opacity: reduced ? 1 : heroContentOpacity,
            willChange: 'transform, opacity',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
            <motion.div
              className="hero-watermark"
              initial={reduced ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.56, ease: ARCH_EASE }}
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.72rem',
                fontWeight: 600,
                letterSpacing: '0.2em',
                color: '#ffffff',
                textTransform: 'uppercase',
                marginBottom: '1.65rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.85rem',
              }}
            >
              <ScrollRule immediate delay={0.05} style={{ width: '32px', height: '2px', background: '#1B9AAA' }} />
              {institutionName.toUpperCase()} · PORTAL EVALUASI KPI
            </motion.div>

            <h1
              className="home-hero-title"
              style={{
                color: '#ffffff',
                fontWeight: 400,
                margin: '0 0 0.5rem',
                lineHeight: 1.04,
                letterSpacing: '-0.045em',
              }}
            >
              <ScrollMaskLine immediate delay={0.08}>Portal Evaluasi</ScrollMaskLine>
              <ScrollMaskLine immediate delay={0.18}>
                <strong style={{ fontWeight: 800 }}>KPI Unit ITPLN.</strong>
              </ScrollMaskLine>
            </h1>

            <ScrollRule
              immediate
              delay={0.26}
              style={{
                height: '1px',
                background: 'rgba(255, 255, 255, 0.42)',
                margin: '2rem 0',
                width: '100%',
                maxWidth: '780px',
              }}
            />

            <motion.p
              className="home-hero-desc"
              initial={reduced ? false : { opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.64, delay: 0.28, ease: ARCH_EASE }}
              style={{
                color: '#F1F7FA',
                maxWidth: '620px',
                fontWeight: 400,
                lineHeight: 1.72,
                marginBottom: '2.4rem',
              }}
            >
              Ruang pengisian, verifikasi bukti dukung, pengesahan terpusat Admin, serta rekapitulasi audit SPI atas Key Performance Indicator (KPI) seluruh unit kerja dan fakultas {institutionName}.
            </motion.p>

            <motion.div
              initial={reduced ? false : { opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.64, delay: 0.36, ease: ARCH_EASE }}
              style={{ display: 'flex', gap: '0.85rem', flexWrap: 'wrap', alignItems: 'center' }}
            >
              <Link
                to="/login"
                className="home-hero-cta"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.65rem',
                  minHeight: '46px',
                  background: '#ffffff',
                  color: '#072534',
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  textDecoration: 'none',
                  borderRadius: '6px',
                  border: '1px solid #ffffff',
                }}
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Masuk Ruang Kerja</span>
              </Link>

              <a
                href="#arsitektur"
                onClick={handleScrollToArsitektur}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.6rem',
                  minHeight: '46px',
                  padding: '1.05rem 1.75rem',
                  borderRadius: '6px',
                  background: '#062C3D',
                  border: '1px solid rgba(255, 255, 255, 0.45)',
                  color: '#ffffff',
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.76rem',
                  fontWeight: 600,
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                  textDecoration: 'none',
                  transition: 'background-color 0.22s ease, border-color 0.22s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = '#094E68';
                  e.currentTarget.style.borderColor = '#ffffff';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = '#062C3D';
                  e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.45)';
                }}
              >
                <Compass size={16} aria-hidden="true" />
                <span>Arsitektur Peran</span>
              </a>
            </motion.div>
          </div>
        </motion.div>
      </section>

      <section
        className="corp-pillars-strip"
        style={{
          background: '#ffffff',
          borderBottom: '1px solid #D8E4EA',
          position: 'relative',
        }}
      >
        <ScrollRule style={{ height: '2px', background: '#094E68', width: '100%' }} />
        <div className="home-ledger-grid">
          {corporatePillars.map((pillar, idx) => (
            <ScrollReveal key={pillar.idx} delay={idx * 0.07} y={24} scale={0.985} className="corp-pillar-cell">
              <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 600, color: '#0E7480', letterSpacing: '0.1em', marginBottom: '0.9rem' }}>
                {pillar.idx} · PARAMETER
              </div>
              <ScrollOdometer
                target={pillar.target}
                suffix={pillar.suffix}
                pad={pillar.pad}
                style={{
                  fontFamily: 'Outfit, sans-serif',
                  fontSize: 'clamp(2.75rem, 4.5vw, 4.1rem)',
                  fontWeight: 700,
                  color: '#072534',
                  letterSpacing: '-0.05em',
                  lineHeight: 0.95,
                  marginBottom: '0.85rem',
                }}
              />
              <div>
                <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#072534', letterSpacing: '-0.015em' }}>
                  {pillar.label}
                </div>
                <div style={{ fontSize: '0.76rem', color: '#475569', marginTop: '0.22rem', lineHeight: 1.5 }}>
                  {pillar.sub}
                </div>
              </div>
            </ScrollReveal>
          ))}
        </div>
      </section>

      <section
        id="kpi"
        className="kpi-section home-content-section"
        style={{ background: '#F7FAFB', scrollMarginTop: '92px', borderBottom: '1px solid #D8E4EA' }}
      >
        <div
          className="home-flex-row home-flex-reverse"
          style={{ maxWidth: '1400px', margin: '0 auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}
        >
          <ScrollCurtainCard
            parallaxMedia
            className="arch-photo-frame home-img-block"
            style={{
              borderRadius: '8px',
              overflow: 'hidden',
              position: 'relative',
              background: '#EDF3F6',
              border: '1px solid #BFD2DC',
            }}
          >
            {({ mediaY, mediaScale }) => (
              <motion.div
                className="card-img-2"
                style={{
                  position: 'absolute',
                  inset: '-15%',
                  backgroundImage: 'url(/pln_view_2.jpg)',
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  y: mediaY,
                  scale: mediaScale,
                  willChange: 'transform',
                }}
              />
            )}
          </ScrollCurtainCard>

          <div className="home-text-block">
            <ScrollReveal delay={0.04} y={20} style={{ marginBottom: '1.5rem', display: 'inline-block' }}>
              <div
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.68rem',
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  color: '#094E68',
                  textTransform: 'uppercase',
                  paddingBottom: '0.75rem',
                }}
              >
                DIMENSI OPERASIONAL MIKRO
              </div>
              <ScrollRule delay={0.08} style={{ height: '2px', background: '#0E7480', width: '100%' }} />
            </ScrollReveal>

            <h3
              className="home-section-title"
              style={{
                fontWeight: 800,
                color: '#072534',
                letterSpacing: '-0.04em',
                margin: '0 0 1.25rem',
                lineHeight: 1.04,
              }}
            >
              <ScrollMaskLine delay={0.06}>Key Performance</ScrollMaskLine>
              <ScrollMaskLine delay={0.14}>Indicator.</ScrollMaskLine>
            </h3>

            <ScrollReveal delay={0.14} y={22}>
              <p className="home-section-desc" style={{ color: '#334155', fontWeight: 400, lineHeight: 1.78, margin: '0 0 2rem' }}>
                Instrumen evaluasi unit kerja dan fakultas ITPLN dengan kalkulasi formula otomatis ala spreadsheet untuk menilai Perspektif Keberlanjutan (A), Mahasiswa (B), Bisnis Internal (C), serta Kepatuhan (D).
              </p>
            </ScrollReveal>

            <ScrollReveal delay={0.2} y={18}>
              <Link to="/login" className="arch-inline-cta">
                <LogIn size={15} aria-hidden="true" />
                <span>Masuk Ruang Kerja KPI</span>
              </Link>
            </ScrollReveal>
          </div>
        </div>

        <div id="perspektif" style={{ maxWidth: '1400px', margin: '3.25rem auto 0', scrollMarginTop: '92px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
            <div>
              <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', color: '#094E68', textTransform: 'uppercase' }}>
                KERANGKA INDIKATOR PERSPEKTIF A - D
              </div>
              <h4 style={{ margin: '0.35rem 0 0', fontFamily: 'Outfit, sans-serif', fontSize: 'clamp(1.35rem, 2.3vw, 1.8rem)', fontWeight: 800, color: '#072534', letterSpacing: '-0.025em' }}>
                Empat Perspektif Pengukuran Kinerja Institusi
              </h4>
            </div>
            <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.7rem', fontWeight: 700, color: '#334155' }}>
              Skor Positif A + B + C = {perspectiveMetrics.positiveSum} Poin · Kepatuhan D = Pengurang ({perspectiveMetrics.penaltySum} Poin)
            </span>
          </div>

          <div className="home-persp-grid" style={{ marginTop: 0 }}>
            {perspectiveCards.map((card, idx) => {
              const IconComp = card.icon;
              return (
                <ScrollReveal key={card.code} delay={idx * 0.06} y={18} className="home-persp-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 800, color: '#0E7480', letterSpacing: '0.08em' }}>
                      {card.code}
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        color: '#072534',
                        background: '#EDF3F6',
                        padding: '0.25rem 0.6rem',
                        borderRadius: '4px',
                      }}
                    >
                      <IconComp size={13} color="#094E68" aria-hidden="true" />
                      <span>{card.weightLabel}</span>
                    </span>
                  </div>
                  <div>
                    <h5 style={{ margin: '0 0 0.45rem', fontFamily: 'Outfit, sans-serif', fontSize: '1.08rem', fontWeight: 800, color: '#072534' }}>
                      {card.title}
                    </h5>
                    <p style={{ margin: 0, fontSize: '0.84rem', color: '#334155', lineHeight: 1.65 }}>
                      {card.summary}
                    </p>
                  </div>
                  <div style={{ paddingTop: '0.65rem', borderTop: '1px solid #E2ECF1', fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 700, color: '#475569' }}>
                    Unit Terkait: {card.focus}
                  </div>
                </ScrollReveal>
              );
            })}
          </div>
        </div>
      </section>

      <section id="alur-kinerja" className="home-flow-band" style={{ scrollMarginTop: '92px' }}>
        <div style={{ maxWidth: '1400px', margin: '0 auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem' }}>
            <div>
              <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', color: '#0E7480', textTransform: 'uppercase' }}>
                ALUR KINERJA INSTITUSI (SIKLUS PDCA)
              </div>
              <h3 style={{ margin: '0.35rem 0 0', fontFamily: 'Outfit, sans-serif', fontSize: 'clamp(1.6rem, 2.8vw, 2.3rem)', fontWeight: 800, color: '#072534', letterSpacing: '-0.03em' }}>
                Alur Evaluasi, Verifikasi &amp; Pengesahan KPI
              </h3>
            </div>
            <p style={{ margin: 0, fontSize: '0.84rem', color: '#334155', maxWidth: '460px', lineHeight: 1.6 }}>
              Setiap angka capaian dan bukti dukung melewati empat tahap tata kelola teraudit agar hasil konsolidasi pimpinan dapat dipertanggungjawabkan.
            </p>
          </div>

          <ol className="home-flow-list" style={{ listStyle: 'none', padding: 0 }}>
            {performanceFlowSteps.map((item, idx) => (
              <li key={item.step} className="home-flow-step">
                <ScrollReveal delay={idx * 0.06} y={16}>
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.65rem' }}>
                    <span style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.85rem', fontWeight: 800, color: '#094E68', lineHeight: 1 }}>
                      {item.step}
                    </span>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#0E7480', letterSpacing: '0.08em' }}>
                      {item.phase} · {item.actor}
                    </span>
                  </div>
                  <h4 style={{ margin: '0 0 0.45rem', fontFamily: 'Outfit, sans-serif', fontSize: '1rem', fontWeight: 800, color: '#072534', lineHeight: 1.3 }}>
                    {item.title}
                  </h4>
                  <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.65 }}>
                    {item.detail}
                  </p>
                </ScrollReveal>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <EnterpriseArchitecture />

      <section
        className="marquee-section"
        style={{
          background: '#F7FAFB',
          borderTop: '1px solid #D8E4EA',
          padding: 'clamp(4rem, 6.5vw, 6.5rem) clamp(1.25rem, 4vw, 3.5rem) clamp(4.5rem, 7.5vw, 7.5rem)',
          position: 'relative',
        }}
      >
        <ScrollCurtainCard
          className="closing-portal-card"
          style={{
            position: 'relative',
            zIndex: 5,
            maxWidth: '1320px',
            margin: '0 auto',
            borderRadius: '8px',
            border: '1px solid #094E68',
            overflow: 'hidden',
            minHeight: '340px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '2.5rem',
            padding: 'clamp(2.25rem, 4.5vw, 4rem)',
            background: '#062C3D',
          }}
        >
          <div style={{ position: 'relative', zIndex: 5, maxWidth: '620px' }}>
            <ScrollReveal
              delay={0.04}
              y={18}
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.68rem',
                fontWeight: 600,
                letterSpacing: '0.18em',
                color: '#C5DEE8',
                textTransform: 'uppercase',
                marginBottom: '1.35rem',
              }}
            >
              GERBANG AUTENTIKASI ITPLN
            </ScrollReveal>

            <h2
              style={{
                fontFamily: "'Outfit', sans-serif",
                fontSize: 'clamp(2.1rem, 4.2vw, 3.35rem)',
                fontWeight: 800,
                color: '#ffffff',
                letterSpacing: '-0.04em',
                lineHeight: 1.05,
                margin: '0 0 1.15rem',
              }}
            >
              <ScrollMaskLine delay={0.08}>Masuk ke ruang kerja</ScrollMaskLine>
              <ScrollMaskLine delay={0.16}>kinerja unit Anda.</ScrollMaskLine>
            </h2>

            <ScrollReveal delay={0.16} y={18}>
              <p
                style={{
                  fontSize: 'clamp(0.92rem, 1.1vw, 1rem)',
                  color: '#E2F1F7',
                  lineHeight: 1.7,
                  margin: 0,
                  maxWidth: '540px',
                }}
              >
                Admin terpusat, Unit PRP, Biro, Fakultas, Lembaga Pelaksana, dan Satuan Pengawasan Internal (SPI) bekerja dalam satu portal KPI dengan isolasi sesi mandiri di setiap tab peramban.
              </p>
            </ScrollReveal>
          </div>

          <ScrollReveal
            delay={0.22}
            y={20}
            style={{
              position: 'relative',
              zIndex: 5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: '0.85rem',
            }}
          >
            <Link
              to="/login"
              className="home-marquee-cta"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.65rem',
                minHeight: '46px',
                background: '#ffffff',
                color: '#072534',
                padding: '1.1rem 2.1rem',
                borderRadius: '6px',
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.8rem',
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                textDecoration: 'none',
                transition: 'transform 0.25s cubic-bezier(0.16, 1, 0.3, 1), background-color 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.background = '#EDF5F7';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.background = '#ffffff';
              }}
            >
              <LogIn size={16} aria-hidden="true" />
              <span>Masuk Sistem KPI</span>
            </Link>

            <div
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.64rem',
                fontWeight: 700,
                letterSpacing: '0.1em',
                color: '#C5DEE8',
              }}
            >
              {accountCount} AKUN KPI TERDAFTAR · RANTAI AUDIT SHA-256
            </div>
          </ScrollReveal>
        </ScrollCurtainCard>
      </section>
    </div>
  );
}
