import { useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion, useReducedMotion, useScroll, useSpring } from 'framer-motion';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Navbar from '../shared/components/Navbar';
import Footer from '../shared/components/Footer';
import { fetchPublicPortalMeta } from '../lib/realtimeSync';
import {
  mountWindowSmoothScroll,
  smoothScrollTo,
} from '../lib/smoothScroll';
import { ARCH_EASE } from '../shared/components/motionTokens';

gsap.registerPlugin(ScrollTrigger);

export default function PublicLayout() {
  const location = useLocation();
  const routeLaserRef = useRef(null);
  const reduced = useReducedMotion();

  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 180,
    damping: 30,
    restDelta: 0.001,
  });

  useEffect(() => mountWindowSmoothScroll(), []);

  useEffect(() => {
    fetchPublicPortalMeta().catch(() => undefined);
  }, []);

  // Arahkan gulir ke target anchor (#beranda, #kpi, #arsitektur) atau kembali ke atas saat pindah rute.
  useEffect(() => {
    if (location.hash) {
      const id = location.hash.replace('#', '');
      let attempts = 0;
      let timer = null;
      const tryScrollToAnchor = () => {
        const el = document.getElementById(id);
        if (el) {
          const offset = Math.max(0, el.getBoundingClientRect().top + window.scrollY - 82);
          smoothScrollTo(offset, { duration: 0.95 });
          return;
        }
        attempts += 1;
        if (attempts < 12) {
          timer = window.setTimeout(tryScrollToAnchor, 80);
        }
      };
      timer = window.setTimeout(tryScrollToAnchor, 60);
      return () => {
        if (timer) window.clearTimeout(timer);
      };
    }
    smoothScrollTo(0, { immediate: true });
    return undefined;
  }, [location.pathname, location.hash]);

  // Sapuan garis indikator rute atas saat perpindahan halaman publik.
  useEffect(() => {
    const laserEl = routeLaserRef.current;
    if (reduced || !laserEl) {
      if (laserEl) gsap.set(laserEl, { scaleX: 0, opacity: 0 });
      ScrollTrigger.refresh();
      return undefined;
    }

    const tl = gsap.timeline();
    tl.set(laserEl, { transformOrigin: 'left center', scaleX: 0, opacity: 1 })
      .to(laserEl, { scaleX: 1, duration: 0.2, ease: 'expo.out' })
      .set(laserEl, { transformOrigin: 'right center' })
      .to(laserEl, {
        scaleX: 0,
        opacity: 0,
        duration: 0.22,
        ease: 'power3.inOut',
        onComplete: () => ScrollTrigger.refresh(),
      });

    return () => {
      tl.kill();
    };
  }, [location.pathname, reduced]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100dvh', position: 'relative', background: '#ffffff' }}>
      <a href="#main-content" className="skip-to-main">
        Lewati ke konten utama
      </a>

      <div
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          height: '2px',
          zIndex: 1100,
          pointerEvents: 'none',
        }}
      >
        <motion.div
          style={{
            position: 'absolute',
            inset: 0,
            background: '#0E7480',
            transformOrigin: 'left center',
            scaleX: reduced ? scrollYProgress : smoothProgress,
          }}
        />
        <div
          ref={routeLaserRef}
          style={{
            position: 'absolute',
            inset: 0,
            background: '#094E68',
            transformOrigin: 'left center',
            transform: 'scaleX(0)',
            opacity: 0,
          }}
        />
      </div>

      <Navbar />

      <motion.main
        id="main-content"
        tabIndex={-1}
        key={location.pathname}
        initial={reduced ? false : { opacity: 0.94, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={reduced ? { duration: 0 } : { duration: 0.34, ease: ARCH_EASE }}
        style={{ flex: 1 }}
      >
        <Outlet />
      </motion.main>

      <Footer />
    </div>
  );
}
