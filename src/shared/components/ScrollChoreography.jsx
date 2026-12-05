import { useEffect, useRef, useState } from 'react';
import {
  animate,
  motion,
  useInView,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from 'framer-motion';

import {
  ARCH_CLOSE_EASE,
  ARCH_EASE,
  ARCH_SPRING,
} from './motionTokens';

/**
 * Blok konten bolak-balik (buka-tutup): terbuka mulus saat digulir masuk viewport
 * dan menutup halus kembali saat pengguna menggulir naik meninggalkan seksi.
 */
export function ScrollReveal({
  children,
  className = '',
  style,
  delay = 0,
  y = 26,
  scale = 0.985,
  amount = 0.12,
  as = 'div',
}) {
  const reduced = useReducedMotion();
  const Component = motion[as] || motion.div;

  if (reduced) {
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  }

  return (
    <Component
      className={className}
      style={{ willChange: 'transform, opacity', ...style }}
      initial="closed"
      whileInView="open"
      viewport={{ once: false, amount, margin: '0px 0px -6% 0px' }}
      variants={{
        closed: {
          opacity: 0,
          y,
          scale,
          transition: {
            duration: 0.44,
            ease: ARCH_CLOSE_EASE,
          },
        },
        open: {
          opacity: 1,
          y: 0,
          scale: 1,
          transition: {
            duration: 0.68,
            delay,
            ease: ARCH_EASE,
          },
        },
      }}
    >
      {children}
    </Component>
  );
}

/**
 * Pengungkapan tajuk bermasker editorial: membuka naik dari tirai saat masuk layar
 * dan menutup turun kembali ke dalam masker saat digulir naik menjauh.
 */
export function ScrollMaskLine({
  children,
  className = '',
  style,
  delay = 0,
  immediate = false,
}) {
  const reduced = useReducedMotion();

  if (reduced) {
    return (
      <span className={className} style={{ display: 'block', ...style }}>
        {children}
      </span>
    );
  }

  if (immediate) {
    return (
      <span style={{ display: 'block', overflow: 'hidden', paddingBottom: '0.07em' }}>
        <motion.span
          className={className}
          style={{ display: 'block', willChange: 'transform, opacity', ...style }}
          initial={{ y: '104%', opacity: 0 }}
          animate={{ y: '0%', opacity: 1 }}
          transition={{ duration: 0.78, delay, ease: ARCH_EASE }}
        >
          {children}
        </motion.span>
      </span>
    );
  }

  return (
    <span style={{ display: 'block', overflow: 'hidden', paddingBottom: '0.07em' }}>
      <motion.span
        className={className}
        style={{ display: 'block', willChange: 'transform, opacity', ...style }}
        initial="closed"
        whileInView="open"
        viewport={{ once: false, amount: 'some', margin: '0px 0px -5% 0px' }}
        variants={{
          closed: {
            y: '104%',
            opacity: 0,
            transition: { duration: 0.42, ease: ARCH_CLOSE_EASE },
          },
          open: {
            y: '0%',
            opacity: 1,
            transition: { duration: 0.72, delay, ease: ARCH_EASE },
          },
        }}
      >
        {children}
      </motion.span>
    </span>
  );
}

/**
 * Garis struktural arsitektural yang ditarik kiri-ke-kanan saat terbuka
 * dan menutup halus kembali saat pengguna menggulir naik.
 */
export function ScrollRule({
  className = '',
  style,
  delay = 0,
  immediate = false,
}) {
  const reduced = useReducedMotion();

  if (reduced) {
    return <div className={className} style={style} />;
  }

  if (immediate) {
    return (
      <motion.div
        className={className}
        style={{ transformOrigin: 'left center', willChange: 'transform', ...style }}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: 0.82, delay, ease: ARCH_EASE }}
      />
    );
  }

  return (
    <motion.div
      className={className}
      style={{ transformOrigin: 'left center', willChange: 'transform', ...style }}
      initial="closed"
      whileInView="open"
      viewport={{ once: false, amount: 'some' }}
      variants={{
        closed: {
          scaleX: 0,
          transition: { duration: 0.4, ease: ARCH_CLOSE_EASE },
        },
        open: {
          scaleX: 1,
          transition: { duration: 0.74, delay, ease: ARCH_EASE },
        },
      }}
    />
  );
}

/**
 * Bingkai foto atau kartu penutup dengan koreografi scroll-scrubbed kontinu (useScroll + useSpring):
 * membuka penuh secara mulus mengikuti gulir turun, dan menutup rapi mengikuti gulir naik.
 */
export function ScrollCurtainCard({
  children,
  className = '',
  style,
  parallaxMedia = false,
}) {
  const ref = useRef(null);
  const reduced = useReducedMotion();

  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ['start end', 'end start'],
  });
  const smooth = useSpring(scrollYProgress, ARCH_SPRING);

  const y = useTransform(smooth, [0, 0.24, 0.76, 1], [36, 0, 0, -24]);
  const scale = useTransform(smooth, [0, 0.24, 0.76, 1], [0.94, 1, 1, 0.975]);
  const opacity = useTransform(smooth, [0, 0.18, 0.84, 1], [0.22, 1, 1, 0.5]);
  const clipPath = useTransform(
    smooth,
    [0, 0.22],
    ['inset(10% 0% 0% 0% round 8px)', 'inset(0% 0% 0% 0% round 8px)'],
  );
  const mediaY = useTransform(smooth, [0, 1], ['-8%', '8%']);
  const mediaScale = useTransform(smooth, [0, 0.5, 1], [1.1, 1.03, 1.07]);

  if (reduced) {
    return (
      <div ref={ref} className={className} style={style}>
        {typeof children === 'function' ? children({ mediaY: 0, mediaScale: 1 }) : children}
      </div>
    );
  }

  return (
    <motion.div
      ref={ref}
      className={className}
      style={{
        ...style,
        y,
        scale,
        opacity,
        clipPath,
        willChange: 'transform, opacity, clip-path',
      }}
    >
      {typeof children === 'function'
        ? children({ mediaY: parallaxMedia ? mediaY : 0, mediaScale: parallaxMedia ? mediaScale : 1 })
        : children}
    </motion.div>
  );
}

/**
 * Pencacah angka tabular-nums yang memutar angka secara halus setiap kali blok masuk layar.
 */
export function ScrollOdometer({
  target = 0,
  suffix = '',
  pad = false,
  decimals = 0,
  className = '',
  style,
}) {
  const ref = useRef(null);
  const reduced = useReducedMotion();
  const inView = useInView(ref, { once: false, amount: 0.35 });

  const formatNum = (val) => {
    if (decimals > 0) {
      return `${val.toLocaleString('id-ID', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}${suffix}`;
    }
    const rounded = Math.round(val);
    if (pad && rounded >= 0 && rounded < 10) {
      return `${String(rounded).padStart(2, '0')}${suffix}`;
    }
    return `${rounded.toLocaleString('id-ID')}${suffix}`;
  };

  const [display, setDisplay] = useState(() => formatNum(target));

  useEffect(() => {
    if (reduced) {
      setDisplay(formatNum(target));
      return undefined;
    }
    if (!inView) return undefined;
    const controls = animate(0, Number(target) || 0, {
      duration: 0.88,
      ease: ARCH_EASE,
      onUpdate: (latest) => setDisplay(formatNum(latest)),
      onComplete: () => setDisplay(formatNum(target)),
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, target, suffix, pad, decimals, reduced]);

  return (
    <div ref={ref} className={className} style={{ fontVariantNumeric: 'tabular-nums', ...style }}>
      {display}
    </div>
  );
}
