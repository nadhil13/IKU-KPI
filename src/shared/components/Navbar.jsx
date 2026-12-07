import { useRef, useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { LogIn, Menu, X } from 'lucide-react';
import { smoothScrollTo } from '../../lib/smoothScroll';
import { readSystemConfig } from '../../features/internal/adminStore';
import { ARCH_EASE, NAV_SPRING, PILL_SPRING } from './motionTokens';
import logoPln from '../../assets/logo_pln.png';
import './Navbar.css';

const FOLD_ENTER = 28; // px: ringkas bilah navigasi menjadi pulau dinamis ringkas
const FOLD_LEAVE = 12; // px: kembalikan ke bilah penuh saat kembali ke puncak halaman

const NAV_LINKS = [
  { label: 'Beranda', id: 'beranda' },
  { label: 'Indikator KPI', id: 'kpi' },
  { label: 'Arsitektur Peran', id: 'arsitektur' },
];

export default function Navbar() {
  const [isOpen, setIsOpen] = useState(false);
  const [activeSection, setActiveSection] = useState('beranda');
  const [hoveredId, setHoveredId] = useState(null);
  const [isFolded, setIsFolded] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth : 1440),
  );
  const [institutionName, setInstitutionName] = useState(
    () => String(readSystemConfig()?.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN',
  );
  const isCompactViewport = viewportWidth <= 1024;
  const isFoldedRef = useRef(false);
  const location = useLocation();
  const navigate = useNavigate();
  const reduced = useReducedMotion();

  useEffect(() => {
    const handleResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth > 1024) setIsOpen(false);
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const syncBrand = (event) => {
      if (event?.type === 'storage' && event.key && event.key !== 'prp_system_config') return;
      const next = String(readSystemConfig()?.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN';
      setInstitutionName(next);
    };
    window.addEventListener('prp-admin-updated', syncBrand);
    window.addEventListener('storage', syncBrand);
    return () => {
      window.removeEventListener('prp-admin-updated', syncBrand);
      window.removeEventListener('storage', syncBrand);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // Sinkronisasi status pulau dinamis dan deteksi seksi aktif saat scroll naik/turun.
  useEffect(() => {
    let rafId = null;

    const evaluateScroll = () => {
      rafId = null;
      const y = window.scrollY;
      if (!isFoldedRef.current && y > FOLD_ENTER) {
        isFoldedRef.current = true;
        setIsFolded(true);
      } else if (isFoldedRef.current && y < FOLD_LEAVE) {
        isFoldedRef.current = false;
        setIsFolded(false);
      }

      if (location.pathname !== '/') return;
      const ids = ['beranda', 'kpi', 'arsitektur'];
      const probeY = window.innerHeight * 0.4;
      let nextActive = 'beranda';
      for (let i = 0; i < ids.length; i += 1) {
        const el = document.getElementById(ids[i]);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.top <= probeY) {
            nextActive = ids[i];
          }
        }
      }
      setActiveSection((prev) => (prev === nextActive ? prev : nextActive));
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluateScroll);
    };

    evaluateScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [location.pathname]);

  const handleNavClick = (e, item) => {
    e.preventDefault();
    setIsOpen(false);
    if (item.to) {
      navigate(item.to);
      return;
    }
    if (location.pathname !== '/') {
      navigate(`/#${item.id}`);
      return;
    }
    const el = document.getElementById(item.id);
    if (el) {
      const topOffset = Math.max(0, el.getBoundingClientRect().top + window.scrollY - 82);
      smoothScrollTo(topOffset, { duration: 0.95 });
    }
    setActiveSection(item.id);
  };

  const foldedWidthPx = isCompactViewport
    ? Math.max(296, viewportWidth - 20)
    : Math.min(780, Math.max(720, viewportWidth - 48));
  const expandedWidthPx = Math.max(320, viewportWidth);
  const foldedHeight = 54;
  const expandedHeight = isCompactViewport ? 64 : 70;
  const headerTransition = reduced ? { duration: 0 } : NAV_SPRING;

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        width: '100%',
        maxWidth: '100vw',
        boxSizing: 'border-box',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
        zIndex: 1000,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-start',
        pointerEvents: 'none',
      }}
    >
      <motion.header
        initial={reduced ? false : { y: -14, opacity: 0 }}
        animate={{
          y: isFolded ? (isCompactViewport ? 8 : 12) : 0,
          opacity: 1,
          maxWidth: isFolded ? foldedWidthPx : expandedWidthPx,
          height: isFolded ? foldedHeight : expandedHeight,
          borderRadius: isFolded ? 10 : 0,
          paddingLeft: isFolded ? (isCompactViewport ? 12 : 16) : (isCompactViewport ? 16 : 32),
          paddingRight: isFolded ? (isCompactViewport ? 12 : 16) : (isCompactViewport ? 16 : 32),
          boxShadow: isFolded
            ? '0 14px 34px -12px rgba(7, 37, 52, 0.18), 0 2px 6px rgba(7, 37, 52, 0.06)'
            : '0 2px 12px rgba(7, 37, 52, 0.05)',
          borderColor: isFolded ? '#BFD2DC' : '#CBD5E1',
          backgroundColor: isFolded ? 'rgba(255, 255, 255, 0.96)' : 'rgba(255, 255, 255, 0.94)',
        }}
        transition={headerTransition}
        style={{
          pointerEvents: 'auto',
          position: 'relative',
          zIndex: 1002,
          width: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          borderStyle: 'solid',
          borderWidth: isFolded ? '1px' : '0 0 1px 0',
          willChange: 'max-width, height, border-radius, box-shadow, transform',
          transformOrigin: 'center top',
        }}
      >
        <div
          className="navbar-island-inner"
          style={{
            maxWidth: isFolded ? '100%' : '1320px',
            gap: isFolded ? '0.75rem' : '1.25rem',
            transition: 'max-width 0.38s cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        >
          <Link
            to="/"
            style={{
              position: 'relative',
              zIndex: 2,
              display: 'flex',
              alignItems: 'center',
              gap: isFolded ? '0.55rem' : '0.75rem',
              textDecoration: 'none',
              flexShrink: isCompactViewport ? 1 : 0,
              minWidth: 0,
              userSelect: 'none',
              transition: 'gap 0.32s cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            <div
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <motion.img
                src={logoPln}
                alt={`Logo ${institutionName}`}
                animate={{ height: isFolded ? 28 : 36 }}
                transition={headerTransition}
                onError={(e) => {
                  e.currentTarget.src = '/logo_pln.png';
                }}
                style={{
                  width: 'auto',
                  objectFit: 'contain',
                }}
              />
            </div>

            <motion.div
              animate={{ height: isFolded ? 18 : 24 }}
              transition={headerTransition}
              style={{
                width: '1px',
                background: '#BFD2DC',
                flexShrink: 0,
              }}
            />

            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                <span
                  style={{
                    fontSize: isFolded ? 'clamp(0.86rem, 3.2vw, 0.98rem)' : 'clamp(0.92rem, 3.6vw, 1.12rem)',
                    fontWeight: 800,
                    color: '#072534',
                    letterSpacing: '-0.025em',
                    lineHeight: 1.1,
                    whiteSpace: 'nowrap',
                    fontFamily: 'Outfit, system-ui, sans-serif',
                    transition: 'font-size 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                >
                  PERFORMA ITPLN
                </span>
                <motion.strong
                  className="navbar-brand-tag"
                  animate={{
                    opacity: !isCompactViewport && isFolded ? 0 : 1,
                    maxWidth: !isCompactViewport && isFolded ? 0 : 96,
                    marginLeft: !isCompactViewport && isFolded ? 0 : 7,
                  }}
                  transition={reduced ? { duration: 0 } : { duration: 0.24, ease: ARCH_EASE }}
                  style={{
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.6rem',
                    fontWeight: 800,
                    color: '#094E68',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    display: 'inline-block',
                  }}
                >
                  PORTAL KPI
                </motion.strong>
              </div>
              <motion.span
                className="navbar-brand-sub"
                animate={{
                  opacity: isFolded ? 0 : 1,
                  maxHeight: isFolded ? 0 : 16,
                  marginTop: isFolded ? 0 : 2,
                }}
                transition={reduced ? { duration: 0 } : { duration: 0.24, ease: ARCH_EASE }}
                style={{
                  fontSize: '0.62rem',
                  color: '#334155',
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  overflow: 'hidden',
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                }}
              >
                {institutionName}
              </motion.span>
            </div>
          </Link>

          <nav
            aria-label="Navigasi Utama"
            className="navbar-desktop-nav"
            onMouseLeave={() => setHoveredId(null)}
          >
            {NAV_LINKS.map((item) => {
              const active = location.pathname === '/' && activeSection === item.id;
              const isHovered = hoveredId === item.id && !active;
              const href = `/#${item.id}`;
              return (
                <a
                  key={item.id}
                  href={href}
                  className="nav-btn-item"
                  aria-current={active ? 'page' : undefined}
                  onClick={(e) => handleNavClick(e, item)}
                  onMouseEnter={() => setHoveredId(item.id)}
                  style={{
                    position: 'relative',
                    color: active ? '#094E68' : '#334155',
                    padding: isFolded ? '0.4rem 0.85rem' : '0.46rem 1.0rem',
                    borderRadius: '6px',
                    fontSize: isFolded ? '0.81rem' : '0.84rem',
                    fontWeight: active ? 700 : 500,
                    letterSpacing: '-0.01em',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.38rem',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    zIndex: 1,
                    transition: 'padding 0.3s cubic-bezier(0.16, 1, 0.3, 1), color 0.18s ease',
                  }}
                >
                  {active && (
                    <motion.span
                      layoutId="performa-nav-active-pill"
                      transition={reduced ? { duration: 0 } : PILL_SPRING}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        borderRadius: '6px',
                        background: '#ffffff',
                        border: '1px solid #D8E4EA',
                        boxShadow: '0 2px 6px rgba(7, 37, 52, 0.08)',
                        zIndex: -1,
                      }}
                    />
                  )}
                  {isHovered && (
                    <motion.span
                      layoutId="performa-nav-hover-pill"
                      transition={reduced ? { duration: 0 } : PILL_SPRING}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        borderRadius: '6px',
                        background: 'rgba(255, 255, 255, 0.65)',
                        zIndex: -2,
                      }}
                    />
                  )}
                  <motion.span
                    animate={{
                      scale: active ? 1 : 0,
                      width: active ? 5 : 0,
                      opacity: active ? 1 : 0,
                    }}
                    transition={reduced ? { duration: 0 } : { duration: 0.22, ease: ARCH_EASE }}
                    style={{
                      height: '5px',
                      borderRadius: '1px',
                      background: '#0E7480',
                      display: 'inline-block',
                      overflow: 'hidden',
                      flexShrink: 0,
                    }}
                  />
                  <span>{item.label}</span>
                </a>
              );
            })}
          </nav>

          <div className="navbar-desktop-cta">
            <Link
              to="/login"
              style={{
                background: '#094E68',
                color: '#ffffff',
                textDecoration: 'none',
                padding: isFolded ? '0.46rem 1.0rem' : '0.56rem 1.25rem',
                fontSize: isFolded ? '0.8rem' : '0.83rem',
                fontWeight: 600,
                letterSpacing: '0.01em',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                whiteSpace: 'nowrap',
                borderRadius: '6px',
                border: '1px solid #094E68',
                transition: 'padding 0.3s cubic-bezier(0.16, 1, 0.3, 1), background-color 0.2s ease, border-color 0.2s ease, transform 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = '#0E7480';
                e.currentTarget.style.borderColor = '#0E7480';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = '#094E68';
                e.currentTarget.style.borderColor = '#094E68';
                e.currentTarget.style.transform = 'translateY(0)';
              }}
            >
              <LogIn size={14} aria-hidden="true" />
              <span>Masuk Portal</span>
            </Link>
          </div>

          <div className="navbar-mobile-toggle" style={{ flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setIsOpen((prev) => !prev)}
              aria-label={isOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
              aria-expanded={isOpen}
              style={{
                background: '#F7FAFB',
                border: '1px solid #64748B',
                cursor: 'pointer',
                minWidth: '44px',
                minHeight: '44px',
                padding: '0.45rem 0.65rem',
                color: '#072534',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.35rem',
                borderRadius: '6px',
                fontSize: '0.76rem',
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxSizing: 'border-box',
                transition: 'background 0.2s ease, border-color 0.2s ease',
              }}
            >
              {isOpen ? <X size={18} strokeWidth={2} /> : <Menu size={18} strokeWidth={2} />}
              <span>{isOpen ? 'Tutup' : 'Menu'}</span>
            </button>
          </div>
        </div>
      </motion.header>

      <AnimatePresence>
        {isOpen && (
          <>
            <motion.div
              key="mobile-backdrop"
              className="navbar-mobile-backdrop"
              aria-hidden="true"
              onClick={() => setIsOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.2 }}
            />
            <motion.div
              key="mobile-drawer"
              className="navbar-mobile-drawer"
              role="navigation"
              aria-label="Menu Mobile"
              initial={reduced ? { opacity: 1 } : { opacity: 0, y: -12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.98 }}
              transition={reduced ? { duration: 0 } : NAV_SPRING}
            >
              {NAV_LINKS.map((item, idx) => {
                const isItemActive = location.pathname === '/' && activeSection === item.id;
                const href = `/#${item.id}`;
                return (
                  <motion.a
                    key={item.id}
                    href={href}
                    className="mobile-nav-item"
                    onClick={(e) => handleNavClick(e, item)}
                    initial={reduced ? false : { opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={reduced ? { duration: 0 } : { duration: 0.24, delay: idx * 0.04, ease: ARCH_EASE }}
                    style={{
                      background: isItemActive ? '#EDF5F7' : 'transparent',
                      border: isItemActive ? '1px solid #094E68' : '1px solid transparent',
                      textAlign: 'left',
                      fontSize: '0.94rem',
                      fontWeight: isItemActive ? 700 : 500,
                      color: isItemActive ? '#094E68' : '#072534',
                      minHeight: '44px',
                      padding: '0.65rem 0.9rem',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      textDecoration: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      transition: 'background-color 0.2s ease',
                    }}
                  >
                    <span>{item.label}</span>
                    {isItemActive && (
                      <div
                        style={{
                          width: '6px',
                          height: '6px',
                          borderRadius: '1px',
                          background: '#0E7480',
                        }}
                      />
                    )}
                  </motion.a>
                );
              })}

              <Link
                to="/login"
                className="mobile-nav-item"
                onClick={() => setIsOpen(false)}
                style={{
                  marginTop: '0.4rem',
                  background: '#094E68',
                  color: '#ffffff',
                  textDecoration: 'none',
                  minHeight: '44px',
                  padding: '0.75rem 1rem',
                  fontSize: '0.9rem',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem',
                  borderRadius: '6px',
                }}
              >
                <LogIn size={15} aria-hidden="true" />
                <span>Masuk Portal</span>
              </Link>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
