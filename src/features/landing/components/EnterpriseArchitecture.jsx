import { useEffect, useRef, useState, useCallback } from 'react';
import { Layers, Lock, Pencil, ShieldCheck } from 'lucide-react';
import gsap from 'gsap';
import { prefersReducedMotion } from '../../../lib/smoothScroll';
import {
  ScrollMaskLine,
  ScrollReveal,
  ScrollRule,
} from '../../../shared/components/ScrollChoreography';

// 3 Titik Koordinat Y yang Sinkron dengan 3 Kondisi Login
const Y_NODES = [85, 210, 335];

const ROLES_DATA = [
  {
    id: '01',
    title: 'Akun Unit Kerja & Unit PRP',
    tag: 'UNIT KERJA KPI',
    desc: 'Akun unit standar (termasuk akun Unit PRP yang terpisah penuh dari Admin) difokuskan murni menginput capaian dan eviden KPI unitnya sendiri.',
    iku: {
      unlocked: true,
      mode: 'BACA & INPUT',
      actionText: 'Inputan KPI & Dashboard Unit',
      code: '4 MENU UTAMA',
      metrics: [
        { label: 'Input Realisasi & Unggah Bukti Eviden', val: 'AKTIF' },
        { label: 'Notifikasi Catatan Revisi Realtime', val: 'OTOMATIS' },
      ],
    },
    kpi: {
      unlocked: false,
      mode: 'TERKUNCI',
      actionText: 'Pengesahan Terpusat di Admin',
      code: 'ISOLASI 403',
      metrics: [
        { label: 'Pengesahan & Batal Sahkan Lintas Unit', val: 'TERKUNCI' },
        { label: 'Rekapitulasi Audit Seluruh Unit', val: 'NONAKTIF' },
      ],
    },
  },
  {
    id: '02',
    title: 'Akun Satuan Pengawasan Internal',
    tag: 'UNIT SPI',
    desc: 'SPI menginput target KPI mandiri unitnya (D.6) serta hanya melihat dan mengunduh rekapitulasi eviden unit lain setelah disahkan Admin.',
    iku: {
      unlocked: true,
      mode: 'BACA & INPUT',
      actionText: 'Input Mandiri KPI SPI',
      code: 'INDIKATOR SPI',
      metrics: [
        { label: 'Pengisian Target & Realisasi KPI SPI', val: 'AKTIF' },
        { label: 'Isolasi Edit Data Unit Kerja Lain', val: 'READ-ONLY' },
      ],
    },
    kpi: {
      unlocked: true,
      mode: 'PASCA-VALIDASI',
      actionText: 'Pratinjau Eviden & Ekspor Excel/PDF',
      code: 'SETELAH DISAHKAN',
      metrics: [
        { label: 'Data Unit Sebelum Disahkan Admin', val: 'DISEMBUNYIKAN' },
        { label: 'Unduh Eviden & Ekspor Excel/PDF', val: 'AKTIF' },
      ],
    },
  },
  {
    id: '03',
    title: 'Akun Admin Terpusat',
    tag: 'ADMIN',
    desc: 'Otoritas penuh meninjau isian seluruh unit, memberi catatan koreksi per baris eviden, mengesahkan data, serta membatalkan pengesahan.',
    iku: {
      unlocked: true,
      mode: 'AKSES PENUH',
      actionText: 'Desainer Koordinat Excel A-L',
      code: 'OTORITAS ADMIN',
      metrics: [
        { label: 'Sinkronisasi Koordinat Sel Excel (E3)', val: 'AKTIF' },
        { label: 'Audit Trail Login & Kebijakan Sistem', val: 'AKTIF' },
      ],
    },
    kpi: {
      unlocked: true,
      mode: 'AKSES PENUH',
      actionText: 'Review, Sahkan & Batal Sahkan',
      code: 'OTORITAS ADMIN',
      metrics: [
        { label: 'Koreksi Eviden & Batal Sahkan Unit', val: 'TERPUSAT' },
        { label: 'Panel Notifikasi Global & Ekspor PDF', val: 'AKTIF' },
      ],
    },
  },
];

const OUT_PATH_IKU = 'M 185 210 C 275 210, 280 95, 370 95';
const OUT_PATH_KPI = 'M 185 210 C 275 210, 280 325, 370 325';

export default function EnterpriseArchitecture() {
  const sectionRef = useRef(null);
  const activePathRef = useRef(null);
  const outPathIkuRef = useRef(null);
  const outPathKpiRef = useRef(null);
  const rbacRingRef = useRef(null);
  const signalDotRef = useRef(null);
  const progressFillRef = useRef(null);
  const isInitialMountRef = useRef(true);
  const [activeIdx, setActiveIdx] = useState(0);
  const current = ROLES_DATA[activeIdx];
  const currentY = Y_NODES[activeIdx] ?? Y_NODES[0];
  const activeDynamicCurve = `M 0 ${currentY} C 95 ${currentY}, 95 210, 185 210`;
  const progressRatio = (activeIdx + 1) / ROLES_DATA.length;

  // Koreografi perpindahan peran aktif (01/02/03): penarikan jalur Bezier SVG, sinyal satu-siklus, rotasi cincin RBAC, dan panel otoritas.
  useEffect(() => {
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      if (progressFillRef.current) {
        gsap.set(progressFillRef.current, { scaleX: progressRatio, transformOrigin: 'left center' });
      }
      if (signalDotRef.current) {
        gsap.set(signalDotRef.current, { opacity: 0 });
      }
      return undefined;
    }

    if (prefersReducedMotion()) {
      if (progressFillRef.current) {
        gsap.set(progressFillRef.current, { scaleX: progressRatio, transformOrigin: 'left center' });
      }
      const planeItems = sectionRef.current ? gsap.utils.toArray('.plane-anim-content', sectionRef.current) : [];
      if (planeItems.length) {
        gsap.set(planeItems, { opacity: 1, clearProps: 'transform' });
      }
      return undefined;
    }

    const tweens = [];

    if (activePathRef.current) {
      const pathEl = activePathRef.current;
      const totalLen = typeof pathEl.getTotalLength === 'function' ? pathEl.getTotalLength() : 240;
      tweens.push(
        gsap.fromTo(
          pathEl,
          { strokeDasharray: totalLen, strokeDashoffset: totalLen },
          {
            strokeDashoffset: 0,
            duration: 0.46,
            ease: 'expo.out',
            overwrite: 'auto',
            onComplete: () => {
              pathEl.style.strokeDasharray = '';
              pathEl.style.strokeDashoffset = '';
            },
          },
        ),
      );

      if (signalDotRef.current && typeof pathEl.getPointAtLength === 'function') {
        const dotEl = signalDotRef.current;
        const progress = { dist: 0 };
        const startPt = pathEl.getPointAtLength(0);
        gsap.set(dotEl, { attr: { cx: startPt.x, cy: startPt.y }, opacity: 1 });
        tweens.push(
          gsap.to(progress, {
            dist: totalLen,
            duration: 0.48,
            ease: 'power2.out',
            overwrite: 'auto',
            onUpdate: () => {
              const pt = pathEl.getPointAtLength(progress.dist);
              dotEl.setAttribute('cx', pt.x.toFixed(1));
              dotEl.setAttribute('cy', pt.y.toFixed(1));
              if (progress.dist > totalLen * 0.82) {
                const fade = Math.max(0, 1 - (progress.dist - totalLen * 0.82) / (totalLen * 0.18));
                dotEl.style.opacity = fade.toFixed(2);
              }
            },
            onComplete: () => {
              dotEl.style.opacity = '0';
            },
          }),
        );
      }
    }

    const animateOutPath = (pathEl, isUnlocked, delaySec) => {
      if (!pathEl) return;
      if (!isUnlocked) {
        pathEl.style.strokeDasharray = '';
        pathEl.style.strokeDashoffset = '';
        return;
      }
      const outLen = typeof pathEl.getTotalLength === 'function' ? pathEl.getTotalLength() : 240;
      tweens.push(
        gsap.fromTo(
          pathEl,
          { strokeDasharray: outLen, strokeDashoffset: outLen },
          {
            strokeDashoffset: 0,
            duration: 0.44,
            delay: delaySec,
            ease: 'expo.out',
            overwrite: 'auto',
            onComplete: () => {
              pathEl.style.strokeDasharray = '';
              pathEl.style.strokeDashoffset = '';
            },
          },
        ),
      );
    };

    animateOutPath(outPathIkuRef.current, current.iku.unlocked, 0.12);
    animateOutPath(outPathKpiRef.current, current.kpi.unlocked, 0.18);

    if (rbacRingRef.current) {
      tweens.push(
        gsap.to(rbacRingRef.current, {
          rotation: activeIdx * 60,
          svgOrigin: '185 210',
          duration: 0.55,
          ease: 'expo.out',
          overwrite: 'auto',
        }),
      );
    }

    if (progressFillRef.current) {
      tweens.push(
        gsap.to(progressFillRef.current, {
          scaleX: progressRatio,
          transformOrigin: 'left center',
          duration: 0.4,
          ease: 'expo.out',
          overwrite: 'auto',
        }),
      );
    }

    if (sectionRef.current) {
      const planeItems = gsap.utils.toArray('.plane-anim-content', sectionRef.current);
      if (planeItems.length) {
        tweens.push(
          gsap.fromTo(
            planeItems,
            { y: 10, opacity: 0.55 },
            {
              y: 0,
              opacity: 1,
              duration: 0.36,
              stagger: 0.03,
              ease: 'expo.out',
              clearProps: 'transform',
              overwrite: 'auto',
            },
          ),
        );
      }
    }

    return () => {
      tweens.forEach((tw) => tw.kill());
    };
  }, [activeIdx, current.iku.unlocked, current.kpi.unlocked, progressRatio]);

  const handleSelectRole = useCallback((idx) => {
    setActiveIdx(idx);
  }, []);

  const renderBadgeIcon = (mode) => {
    if (mode === 'TERKUNCI') return <Lock size={13} />;
    if (mode === 'AKSES PENUH') return <ShieldCheck size={13} />;
    return <Pencil size={13} />;
  };

  return (
    <section
      id="arsitektur"
      ref={sectionRef}
      style={{
        background: '#ffffff',
        color: '#072534',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        position: 'relative',
        overflow: 'hidden',
        borderTop: '1px solid #D8E4EA',
      }}
    >
      <style>{`
        .topo-layout {
          display: grid;
          grid-template-columns: 1.05fr 370px 1.25fr;
          align-items: center;
          width: 100%;
          position: relative;
        }
        .role-item-row {
          width: 100%;
          text-align: left;
          background: transparent;
          border: 1px solid #64748B;
          cursor: pointer;
          padding: 1.05rem 0.95rem;
          border-radius: 6px;
          transition: background-color 0.2s ease, border-color 0.2s ease;
        }
        .role-item-row:hover {
          background-color: #F7FAFB;
          border-color: #094E68;
        }
        .role-desc-grid {
          display: grid;
          transition: grid-template-rows 0.25s ease, opacity 0.2s ease, margin-top 0.25s ease;
        }
        .role-desc-inner {
          overflow: hidden;
        }
        .workspace-plane {
          padding: 1.5rem 1.75rem;
          border-radius: 8px;
          transition: background-color 0.25s ease, color 0.25s ease, border-color 0.25s ease;
        }
        @media (max-width: 1080px) {
          .topo-layout {
            grid-template-columns: 1fr;
            gap: 2rem;
          }
          .topo-svg-bridge {
            display: none;
          }
          .topo-roles-list {
            padding-right: 0 !important;
          }
        }
      `}</style>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '2.5rem',
          padding: 'clamp(3.5rem, 6vw, 5.5rem) clamp(1.25rem, 4vw, 3.5rem)',
          maxWidth: '1400px',
          margin: '0 auto',
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ textAlign: 'center', maxWidth: '780px', margin: '0 auto' }}>
          <ScrollReveal y={18} style={{ display: 'inline-block', marginBottom: '1.25rem' }}>
            <div
              className="topo-header-item"
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.68rem',
                fontWeight: 600,
                letterSpacing: '0.14em',
                color: '#094E68',
                textTransform: 'uppercase',
                paddingBottom: '0.65rem',
              }}
            >
              ARSITEKTUR OTORITAS PERAN · KPI INSTITUSI &amp; UNIT KERJA ITPLN
            </div>
            <ScrollRule delay={0.06} style={{ height: '2px', background: '#0E7480', width: '100%' }} />
          </ScrollReveal>

          <h2
            style={{
              fontFamily: "'Outfit', sans-serif",
              fontSize: 'clamp(2rem, 4vw, 3.1rem)',
              fontWeight: 800,
              color: '#072534',
              letterSpacing: '-0.035em',
              lineHeight: 1.08,
              margin: '0 0 0.85rem',
            }}
          >
            <ScrollMaskLine delay={0.06}>Pemisahan Tegas Otoritas</ScrollMaskLine>
            <ScrollMaskLine delay={0.14}>Admin, Unit Kerja, dan SPI.</ScrollMaskLine>
          </h2>

          <ScrollReveal delay={0.14} y={20}>
            <p
              className="topo-header-item"
              style={{
                fontSize: 'clamp(0.92rem, 1.1vw, 1.02rem)',
                color: '#334155',
                lineHeight: 1.7,
                margin: '0 auto',
                maxWidth: '620px',
              }}
            >
              Tata kelola evaluasi KPI Institusi &amp; Unit Kerja ITPLN memisahkan otoritas pengisian, pengesahan, dan audit dengan sesi tab peramban yang terisolasi mandiri.
            </p>
          </ScrollReveal>
        </div>

        <div className="topo-layout">
          {/* Skenario otoritas login dengan navigasi tombol ramah papan ketik. */}
          <div className="topo-roles-list" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', paddingRight: '1rem' }}>
            {ROLES_DATA.map((item, idx) => {
              const isActive = idx === activeIdx;
              return (
                <ScrollReveal key={item.id} delay={idx * 0.08} y={22} scale={0.985}>
                <button
                  type="button"
                  aria-pressed={isActive}
                  className="role-item-row"
                  onClick={() => handleSelectRole(idx)}
                  style={{
                    background: isActive ? '#F7FAFB' : '#FFFFFF',
                    border: isActive ? '2px solid #094E68' : '1px solid #64748B',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '1rem' }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        letterSpacing: '0.08em',
                        color: isActive ? '#0E7480' : '#475569',
                      }}
                    >
                      <Layers size={14} aria-hidden="true" />
                      {item.id}
                    </span>

                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <h3
                          style={{
                            fontFamily: "'Outfit', sans-serif",
                            fontSize: '1.32rem',
                            fontWeight: 800,
                            margin: 0,
                            letterSpacing: '-0.025em',
                            color: isActive ? '#072534' : '#334155',
                          }}
                        >
                          {item.title}
                        </h3>

                        <strong
                          style={{
                            fontFamily: 'var(--ent-mono)',
                            fontSize: '0.64rem',
                            fontWeight: 800,
                            letterSpacing: '0.08em',
                            color: '#094E68',
                            opacity: isActive ? 1 : 0,
                            transform: isActive ? 'translateX(0)' : 'translateX(-6px)',
                            transition: 'opacity 0.45s cubic-bezier(0.16, 1, 0.3, 1), transform 0.45s cubic-bezier(0.16, 1, 0.3, 1)',
                            pointerEvents: 'none',
                          }}
                        >
                          {item.tag}
                        </strong>
                      </div>

                      <div
                        className="role-desc-grid"
                        style={{
                          gridTemplateRows: isActive ? '1fr' : '0fr',
                          opacity: isActive ? 1 : 0,
                          marginTop: isActive ? '0.45rem' : '0rem',
                        }}
                      >
                        <div className="role-desc-inner">
                          <p
                            style={{
                              fontSize: '0.88rem',
                              color: '#334155',
                              lineHeight: 1.6,
                              margin: 0,
                              maxWidth: '390px',
                            }}
                          >
                            {item.desc}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </button>
                </ScrollReveal>
              );
            })}
          </div>

          {/* Jembatan Bezier SVG antara peran aktif dan ruang kerja tujuan. */}
          <ScrollReveal delay={0.1} y={20} scale={0.96} className="topo-svg-bridge" style={{ width: '370px', height: '420px', position: 'relative' }}>
            <svg
              aria-hidden="true"
              viewBox="0 0 370 420"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              style={{ width: '100%', height: '100%', overflow: 'visible' }}
            >
              {/* 3 Jalur Statis Latar Belakang */}
              {Y_NODES.map((y, i) => (
                <g key={i}>
                  <path
                    d={`M 0 ${y} C 95 ${y}, 95 210, 185 210`}
                    stroke="#D8E4EA"
                    strokeWidth="1.5"
                  />
                  <circle cx="0" cy={y} r="3.5" fill="#BFD2DC" />
                </g>
              ))}

              {/* Kabel Aktif Berdasarkan Skenario Peran */}
              <path
                ref={activePathRef}
                d={activeDynamicCurve}
                stroke="#094E68"
                strokeWidth="2.4"
              />
              <circle cx="0" cy={currentY} r="5.5" fill="#0E7480" />
              <circle ref={signalDotRef} cx="0" cy={currentY} r="4.5" fill="#1B9AAA" style={{ opacity: 0 }} />

              {/* 2 Jalur Keluar Menuju Ruang Kerja Pengisian & Validasi KPI */}
              <path
                ref={outPathIkuRef}
                className="out-path-iku"
                d={OUT_PATH_IKU}
                stroke="#094E68"
                strokeWidth={current.iku.unlocked ? '2.2' : '1.5'}
                opacity={current.iku.unlocked ? 1 : 0.25}
                strokeDasharray={!current.iku.unlocked ? '4 6' : 'none'}
              />
              <path
                ref={outPathKpiRef}
                className="out-path-kpi"
                d={OUT_PATH_KPI}
                stroke="#094E68"
                strokeWidth={current.kpi.unlocked ? '2.2' : '1.5'}
                opacity={current.kpi.unlocked ? 1 : 0.25}
                strokeDasharray={!current.kpi.unlocked ? '4 6' : 'none'}
              />

              {/* Titik Terminal Kanan */}
              <circle
                cx="370"
                cy="95"
                r="5"
                fill={current.iku.unlocked ? '#0E7480' : '#ffffff'}
                stroke={current.iku.unlocked ? '#094E68' : '#64748B'}
                strokeWidth="2"
                style={{ transition: 'fill 0.25s ease, stroke 0.25s ease' }}
              />
              <circle
                cx="370"
                cy="325"
                r="5"
                fill={current.kpi.unlocked ? '#0E7480' : '#ffffff'}
                stroke={current.kpi.unlocked ? '#094E68' : '#64748B'}
                strokeWidth="2"
                style={{ transition: 'fill 0.25s ease, stroke 0.25s ease' }}
              />

              {/* Simpul pusat gerbang RBAC sesi lokal/server. */}
              <g style={{ transformOrigin: '185px 210px' }}>
                <circle cx="185" cy="210" r="46" fill="#ffffff" stroke="#D8E4EA" strokeWidth="1" />
                <circle
                  ref={rbacRingRef}
                  className="sso-orbit-dashed"
                  cx="185"
                  cy="210"
                  r="38"
                  fill="none"
                  stroke="#0E7480"
                  strokeWidth="1.2"
                  strokeDasharray="4 6"
                />
                <circle cx="185" cy="210" r="28" fill="#062C3D" />
                <text
                  x="185"
                  y="207"
                  textAnchor="middle"
                  fill="#ffffff"
                  style={{ fontSize: '8px', fontWeight: 800, letterSpacing: '1.5px' }}
                >
                  RBAC
                </text>
                <text
                  x="185"
                  y="218"
                  textAnchor="middle"
                  fill="#C5DEE8"
                  style={{ fontSize: '6.5px', fontWeight: 600, letterSpacing: '1px' }}
                >
                  ITPLN
                </text>
              </g>
            </svg>
          </ScrollReveal>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <ScrollReveal
              delay={0.08}
              y={24}
              scale={0.98}
              className="workspace-plane"
              style={{
                background: current.iku.unlocked ? '#062C3D' : '#F7FAFB',
                color: current.iku.unlocked ? '#ffffff' : '#475569',
                border: current.iku.unlocked ? '1px solid #094E68' : '1px solid #CBD5E1',
                boxShadow: current.iku.unlocked
                  ? '0 20px 40px -12px rgba(7, 37, 52, 0.18)'
                  : 'none',
              }}
            >
              <div
                className="plane-anim-content"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.9rem' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '1px',
                      background: current.iku.unlocked ? '#1B9AAA' : '#64748B',
                    }}
                  />
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: current.iku.unlocked ? '#C5DEE8' : '#475569' }}>
                    Ruang Kerja Pengisian · Lembar KPI
                  </span>
                </div>

                <strong
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.66rem',
                    fontWeight: 800,
                    color: current.iku.unlocked ? '#B8D4E0' : '#475569',
                  }}
                >
                  {renderBadgeIcon(current.iku.mode)}
                  {current.iku.mode}
                </strong>
              </div>

              <div className="plane-anim-content" style={{ marginBottom: '0.85rem' }}>
                <div style={{ fontFamily: "'Outfit', sans-serif", fontSize: '1.22rem', fontWeight: 800, letterSpacing: '-0.025em', color: current.iku.unlocked ? '#ffffff' : '#334155' }}>
                  Lembar Kerja &amp; Koordinat KPI
                </div>
              </div>

              <div
                className="plane-anim-content"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  padding: '0.7rem 0',
                  borderTop: current.iku.unlocked ? '1px solid #12485E' : '1px solid #D8E4EA',
                  borderBottom: current.iku.unlocked ? '1px solid #12485E' : '1px solid #D8E4EA',
                  marginBottom: '0.8rem',
                }}
              >
                {current.iku.metrics.map((m, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                    <span style={{ color: current.iku.unlocked ? '#C5DEE8' : '#475569' }}>{m.label}</span>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.72rem', fontWeight: 700, color: current.iku.unlocked ? '#ffffff' : '#334155' }}>{m.val}</span>
                  </div>
                ))}
              </div>

              <div className="plane-anim-content" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.73rem' }}>
                <span style={{ color: current.iku.unlocked ? '#C5DEE8' : '#475569' }}>{current.iku.actionText}</span>
                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', color: current.iku.unlocked ? '#E2F1F7' : '#475569' }}>{current.iku.code}</span>
              </div>
            </ScrollReveal>

            <ScrollReveal
              delay={0.16}
              y={24}
              scale={0.98}
              className="workspace-plane"
              style={{
                background: current.kpi.unlocked ? '#062C3D' : '#F7FAFB',
                color: current.kpi.unlocked ? '#ffffff' : '#475569',
                border: current.kpi.unlocked ? '1px solid #094E68' : '1px solid #CBD5E1',
                boxShadow: current.kpi.unlocked
                  ? '0 20px 40px -12px rgba(7, 37, 52, 0.18)'
                  : 'none',
              }}
            >
              <div
                className="plane-anim-content"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.9rem' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '1px',
                      background: current.kpi.unlocked ? '#1B9AAA' : '#64748B',
                    }}
                  />
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: current.kpi.unlocked ? '#C5DEE8' : '#475569' }}>
                    Tata Kelola Validasi · Pengesahan &amp; SPI
                  </span>
                </div>

                <strong
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.66rem',
                    fontWeight: 800,
                    color: current.kpi.unlocked ? '#B8D4E0' : '#475569',
                  }}
                >
                  {renderBadgeIcon(current.kpi.mode)}
                  {current.kpi.mode}
                </strong>
              </div>

              <div className="plane-anim-content" style={{ marginBottom: '0.85rem' }}>
                <div style={{ fontFamily: "'Outfit', sans-serif", fontSize: '1.22rem', fontWeight: 800, letterSpacing: '-0.025em', color: current.kpi.unlocked ? '#ffffff' : '#334155' }}>
                  Pengesahan Admin &amp; Rekapitulasi SPI
                </div>
              </div>

              <div
                className="plane-anim-content"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  padding: '0.7rem 0',
                  borderTop: current.kpi.unlocked ? '1px solid #12485E' : '1px solid #D8E4EA',
                  borderBottom: current.kpi.unlocked ? '1px solid #12485E' : '1px solid #D8E4EA',
                  marginBottom: '0.8rem',
                }}
              >
                {current.kpi.metrics.map((m, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                    <span style={{ color: current.kpi.unlocked ? '#C5DEE8' : '#475569' }}>{m.label}</span>
                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.72rem', fontWeight: 700, color: current.kpi.unlocked ? '#ffffff' : '#334155' }}>{m.val}</span>
                  </div>
                ))}
              </div>

              <div className="plane-anim-content" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.73rem' }}>
                <span style={{ color: current.kpi.unlocked ? '#C5DEE8' : '#475569' }}>{current.kpi.actionText}</span>
                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', color: current.kpi.unlocked ? '#E2F1F7' : '#475569' }}>{current.kpi.code}</span>
              </div>
            </ScrollReveal>
          </div>
        </div>

        {/* Indikator progres dan tombol pemilih skenario (target sentuh >= 44x44px). */}
        <ScrollReveal
          delay={0.1}
          y={18}
          style={{
            paddingTop: '1.25rem',
            borderTop: '1px solid #D8E4EA',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
            position: 'relative',
          }}
        >
          <div
            ref={progressFillRef}
            style={{
              position: 'absolute',
              top: '-1px',
              left: 0,
              right: 0,
              height: '2px',
              background: '#0E7480',
              transformOrigin: 'left center',
              transform: `scaleX(${progressRatio})`,
            }}
          />

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <span
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.76rem',
                fontWeight: 700,
                color: '#072534',
                letterSpacing: '0.08em',
              }}
            >
              0{activeIdx + 1} / 0{ROLES_DATA.length}
            </span>
            <span style={{ width: '1px', height: '12px', background: '#BFD2DC' }} />
            <span
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.7rem',
                fontWeight: 600,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: '#475569',
              }}
            >
              {current.title}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            {ROLES_DATA.map((r, i) => (
              <button
                key={r.id}
                type="button"
                aria-label={`Pilih skenario ${r.title}`}
                aria-pressed={activeIdx === i}
                onClick={() => handleSelectRole(i)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.32rem',
                  border: activeIdx === i ? '1px solid #094E68' : '1px solid #64748B',
                  cursor: 'pointer',
                  minWidth: '44px',
                  minHeight: '44px',
                  padding: '0.4rem 0.75rem',
                  borderRadius: '6px',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  fontFamily: 'var(--ent-mono)',
                  background: activeIdx === i ? '#094E68' : '#F7FAFB',
                  color: activeIdx === i ? '#ffffff' : '#072534',
                  transition: 'background-color 0.25s ease, color 0.25s ease, border-color 0.25s ease',
                }}
              >
                <Layers size={13} aria-hidden="true" />
                <span>{r.id}</span>
              </button>
            ))}
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}