import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);
ScrollTrigger.config({ ignoreMobileResize: true });

let activeLenis = null;
let activeWindowLenis = null;

/** Instance Lenis aktif pada area internal (null jika perangkat sentuh murni / reduced motion). */
export const getLenis = () => activeLenis;

/** Instance Lenis aktif pada window publik (null jika perangkat sentuh murni / reduced motion). */
export const getWindowLenis = () => activeWindowLenis;

export function prefersReducedMotion() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function isPureTouchDevice() {
  if (typeof window === 'undefined') return false;
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const noHover = Boolean(window.matchMedia?.('(hover: none)').matches);
  return coarse && noHover;
}

function canScrollVerticallyInDirection(el, deltaY) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const style = window.getComputedStyle(el);
  const canScrollY =
    (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
    el.scrollHeight > el.clientHeight + 2;
  if (!canScrollY) return false;
  if (Math.abs(deltaY) <= 0.5) return true;
  if (deltaY > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1.5;
  return el.scrollTop > 1.5;
}

function canScrollHorizontally(el, deltaX) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const style = window.getComputedStyle(el);
  const canScrollX =
    (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay') &&
    el.scrollWidth > el.clientWidth + 2;
  if (!canScrollX) return false;
  if (Math.abs(deltaX) <= 0.5) return false;
  if (deltaX > 0) return el.scrollLeft + el.clientWidth < el.scrollWidth - 1.5;
  return el.scrollLeft > 1.5;
}

function findNestedScrollBlocker(node, deltaX, deltaY, rootScroller) {
  let el = node instanceof Element ? node : null;
  while (el && el !== document.body && el !== document.documentElement && el !== rootScroller) {
    if (el.hasAttribute?.('data-lenis-prevent')) return el;
    if (el.getAttribute?.('role') === 'dialog' || el.getAttribute?.('aria-modal') === 'true') {
      return el;
    }
    if (Math.abs(deltaX) > Math.abs(deltaY) && canScrollHorizontally(el, deltaX)) {
      return el;
    }
    if (canScrollVerticallyInDirection(el, deltaY)) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function makePreventCheck(rootScroller) {
  return (node) => {
    let el = node instanceof Element ? node : null;
    while (el && el !== document.body && el !== document.documentElement && el !== rootScroller) {
      if (el.hasAttribute?.('data-lenis-prevent')) return true;
      if (el.getAttribute?.('role') === 'dialog' || el.getAttribute?.('aria-modal') === 'true') {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  };
}

/**
 * Mengembalikan elemen scroller terdekat (.internal-main-scroll untuk halaman internal,
 * atau window untuk halaman publik) tanpa mengubah global ScrollTrigger.defaults.
 */
export function resolveScrollContainer(node) {
  if (typeof window === 'undefined') return undefined;
  const internalScroller =
    node instanceof Element
      ? node.closest('.internal-main-scroll')
      : document.querySelector('.internal-main-scroll');
  return internalScroller || window;
}

/**
 * Memasang Lenis + sinkronisasi GSAP ScrollTrigger pada kontainer internal (.internal-main-scroll)
 * secara adaptif: smooth wheel di desktop/trackpad, momentum sentuh native di ponsel/tablet.
 */
export function mountSmoothScroll(wrapper, content) {
  if (typeof window === 'undefined' || !wrapper || !content) return () => {};
  if (prefersReducedMotion()) return () => {};

  let refreshTimer = null;
  const scheduleRefresh = () => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      ScrollTrigger.refresh();
    }, 450);
  };

  // Perangkat sentuh murni (Android / iPhone / iPad): gunakan native momentum + sinkron ScrollTrigger ringan.
  if (isPureTouchDevice()) {
    const onNativeScroll = () => ScrollTrigger.update();
    wrapper.addEventListener('scroll', onNativeScroll, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleRefresh) : null;
    ro?.observe(content);
    ro?.observe(wrapper);
    window.addEventListener('orientationchange', scheduleRefresh);
    return () => {
      window.clearTimeout(refreshTimer);
      wrapper.removeEventListener('scroll', onNativeScroll);
      window.removeEventListener('orientationchange', scheduleRefresh);
      ro?.disconnect();
    };
  }

  const lenis = new Lenis({
    wrapper,
    content,
    autoRaf: false,
    lerp: 0.095,
    wheelMultiplier: 0.96,
    touchMultiplier: 1.2,
    smoothWheel: true,
    syncTouch: false,
    allowNestedScroll: true,
    gestureOrientation: 'vertical',
    prevent: makePreventCheck(wrapper),
    virtualScroll: ({ deltaX, deltaY, event }) => {
      if (event?.shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) return false;
      return !findNestedScrollBlocker(event?.target, deltaX, deltaY, wrapper);
    },
  });

  const handleFormWheelCapture = (event) => {
    const active = document.activeElement;
    if (active && active.tagName === 'INPUT' && active.type === 'number' && wrapper.contains(event.target)) {
      active.blur();
    }
    if (lenis.isScrolling !== 'smooth' && Math.abs(wrapper.scrollTop - lenis.animatedScroll) > 1.5) {
      lenis.animatedScroll = wrapper.scrollTop;
      lenis.targetScroll = wrapper.scrollTop;
    }
  };
  wrapper.addEventListener('wheel', handleFormWheelCapture, { passive: true, capture: true });

  const onNativeScroll = () => ScrollTrigger.update();
  wrapper.addEventListener('scroll', onNativeScroll, { passive: true });

  const onTick = (time) => lenis.raf(time * 1000);
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add(onTick);
  gsap.ticker.lagSmoothing(500, 33);
  activeLenis = lenis;

  let lastContentHeight = content.scrollHeight || 0;
  let lastWrapperHeight = wrapper.clientHeight || 0;
  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        const nextContentH = content.scrollHeight || 0;
        const nextWrapperH = wrapper.clientHeight || 0;
        if (Math.abs(nextContentH - lastContentHeight) < 24 && Math.abs(nextWrapperH - lastWrapperHeight) < 24) {
          return;
        }
        lastContentHeight = nextContentH;
        lastWrapperHeight = nextWrapperH;
        lenis.resize();
        scheduleRefresh();
      })
    : null;
  resizeObserver?.observe(content);
  resizeObserver?.observe(wrapper);
  window.addEventListener('orientationchange', scheduleRefresh);

  return () => {
    window.clearTimeout(refreshTimer);
    resizeObserver?.disconnect();
    window.removeEventListener('orientationchange', scheduleRefresh);
    wrapper.removeEventListener('wheel', handleFormWheelCapture, { capture: true });
    wrapper.removeEventListener('scroll', onNativeScroll);
    gsap.ticker.remove(onTick);
    lenis.destroy();
    if (activeLenis === lenis) activeLenis = null;
  };
}

/**
 * Memasang Lenis + sinkronisasi GSAP ScrollTrigger pada window rute publik
 * secara adaptif lintas perangkat (desktop, laptop sentuh, tablet, ponsel).
 */
export function mountWindowSmoothScroll() {
  if (typeof window === 'undefined') return () => {};
  if (prefersReducedMotion()) return () => {};

  let refreshTimer = null;
  const scheduleRefresh = () => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      ScrollTrigger.refresh();
    }, 450);
  };

  if (isPureTouchDevice()) {
    const onNativeScroll = () => ScrollTrigger.update();
    window.addEventListener('scroll', onNativeScroll, { passive: true });
    window.addEventListener('orientationchange', scheduleRefresh);
    const ro = typeof ResizeObserver !== 'undefined' && document.body ? new ResizeObserver(scheduleRefresh) : null;
    if (document.body) ro?.observe(document.body);
    return () => {
      window.clearTimeout(refreshTimer);
      window.removeEventListener('scroll', onNativeScroll);
      window.removeEventListener('orientationchange', scheduleRefresh);
      ro?.disconnect();
    };
  }

  const lenis = new Lenis({
    autoRaf: false,
    lerp: 0.09,
    wheelMultiplier: 0.96,
    touchMultiplier: 1.2,
    smoothWheel: true,
    syncTouch: false,
    allowNestedScroll: true,
    gestureOrientation: 'vertical',
    prevent: makePreventCheck(null),
    virtualScroll: ({ deltaX, deltaY, event }) => {
      if (event?.shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) return false;
      return !findNestedScrollBlocker(event?.target, deltaX, deltaY, null);
    },
  });

  const onNativeScroll = () => ScrollTrigger.update();
  window.addEventListener('scroll', onNativeScroll, { passive: true });

  const onTick = (time) => lenis.raf(time * 1000);
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add(onTick);
  gsap.ticker.lagSmoothing(500, 33);
  activeWindowLenis = lenis;

  const resizeObserver = typeof ResizeObserver !== 'undefined' && document.body
    ? new ResizeObserver(() => {
        lenis.resize();
        scheduleRefresh();
      })
    : null;
  if (document.body) resizeObserver?.observe(document.body);
  window.addEventListener('orientationchange', scheduleRefresh);

  return () => {
    window.clearTimeout(refreshTimer);
    resizeObserver?.disconnect();
    window.removeEventListener('orientationchange', scheduleRefresh);
    window.removeEventListener('scroll', onNativeScroll);
    gsap.ticker.remove(onTick);
    lenis.destroy();
    if (activeWindowLenis === lenis) activeWindowLenis = null;
  };
}

/** Scroll halus ke elemen atau posisi pada container aktif maupun window. */
export function smoothScrollTo(target, options = {}) {
  if (typeof window === 'undefined') return;
  const reduced = prefersReducedMotion();
  const immediate = Boolean(options.immediate || reduced);
  const instance = activeLenis || activeWindowLenis;
  if (instance) {
    instance.scrollTo(target, {
      immediate,
      duration: immediate ? 0 : (options.duration ?? 0.95),
      offset: options.offset ?? 0,
      easing: (t) => 1 - Math.pow(1 - t, 4),
    });
    return;
  }
  const behavior = immediate ? 'auto' : 'smooth';
  if (target instanceof Element) {
    target.scrollIntoView({ behavior, block: options.block || 'start' });
  } else if (typeof target === 'number') {
    window.scrollTo({ top: target, behavior });
  } else if (typeof target === 'string' && typeof document !== 'undefined') {
    const found = document.querySelector(target);
    if (found) found.scrollIntoView({ behavior, block: options.block || 'start' });
  }
}

/**
 * Koreografi GSAP + ScrollTrigger adaptif perangkat sesuai DESIGN.md (MOTION: 3, antislop R-19).
 * - Aman di semua resolusi (320px ponsel hingga desktop ultrawide): tidak pernah menggunakan clearProps:'all'
 *   dan elemen yang sudah masuk viewport saat muat awal langsung dianimasikan tanpa tertahan di opacity:0.
 */
export function runArchitecturalMotion(rootEl, config = {}) {
  if (typeof window === 'undefined' || !rootEl) return () => {};

  const {
    maskRevealSelector = '',
    heroSelector = '',
    lineSelector = '',
    curtainRevealSelector = '',
    scaleRevealSelector = '',
    revealGroups = [],
    odometerSelector = '',
    parallaxSelector = '',
    instantVisible = false,
  } = config;

  if (prefersReducedMotion()) {
    const allSelectors = [
      maskRevealSelector,
      heroSelector,
      lineSelector,
      curtainRevealSelector,
      scaleRevealSelector,
      ...revealGroups.map((g) => (typeof g === 'string' ? g : g.selector)),
    ].filter(Boolean);
    allSelectors.forEach((sel) => {
      const nodes = gsap.utils.toArray(sel, rootEl);
      if (nodes.length) gsap.set(nodes, { opacity: 1, clearProps: 'transform,clipPath' });
    });
    return () => {};
  }

  const scroller = resolveScrollContainer(rootEl);
  const getViewportBottom = () => {
    if (scroller && scroller !== window && scroller instanceof Element) {
      return scroller.getBoundingClientRect().bottom;
    }
    return window.innerHeight || document.documentElement.clientHeight || 800;
  };

  const mm = gsap.matchMedia();

  mm.add(
    {
      isDesktop: '(min-width: 1025px)',
      isCompact: '(max-width: 1024px)',
    },
    (context) => {
      const { isDesktop } = context.conditions;
      const heroShift = isDesktop ? 20 : 10;
      const revealShift = isDesktop ? 22 : 11;
      const maskShift = isDesktop ? 28 : 14;

      if (maskRevealSelector) {
        const maskItems = gsap.utils.toArray(maskRevealSelector, rootEl);
        const inViewMasks = [];
        const belowFoldMasks = [];
        const limitY = getViewportBottom() + 16;

        maskItems.forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.top <= limitY) inViewMasks.push(el);
          else belowFoldMasks.push(el);
        });

        if (inViewMasks.length) {
          gsap.fromTo(
            inViewMasks,
            instantVisible
              ? { opacity: 0.92, y: 6 }
              : { opacity: 0, y: maskShift, clipPath: 'inset(0 0 100% 0)' },
            {
              opacity: 1,
              y: 0,
              ...(instantVisible ? {} : { clipPath: 'inset(0 0 0% 0)' }),
              duration: instantVisible ? 0.24 : (isDesktop ? 0.72 : 0.54),
              stagger: instantVisible ? 0.03 : 0.08,
              ease: 'expo.out',
              clearProps: 'transform,clipPath',
              overwrite: 'auto',
            },
          );
        }

        if (belowFoldMasks.length) {
          ScrollTrigger.batch(belowFoldMasks, {
            scroller,
            start: 'top 93%',
            once: true,
            interval: 0.08,
            onEnter: (batch) => {
              gsap.fromTo(
                batch,
                { opacity: 0, y: maskShift, clipPath: 'inset(0 0 100% 0)' },
                {
                  opacity: 1,
                  y: 0,
                  clipPath: 'inset(0 0 0% 0)',
                  duration: isDesktop ? 0.7 : 0.52,
                  stagger: 0.075,
                  ease: 'expo.out',
                  clearProps: 'transform,clipPath',
                  overwrite: 'auto',
                },
              );
            },
          });
          gsap.set(belowFoldMasks, { opacity: 0, y: maskShift, clipPath: 'inset(0 0 100% 0)' });
        }
      }

      if (heroSelector) {
        const heroItems = gsap.utils.toArray(heroSelector, rootEl);
        if (heroItems.length) {
          gsap.fromTo(
            heroItems,
            { opacity: instantVisible ? 0.92 : 0, y: instantVisible ? 5 : heroShift },
            {
              opacity: 1,
              y: 0,
              duration: instantVisible ? 0.22 : (isDesktop ? 0.6 : 0.46),
              delay: instantVisible ? 0 : (maskRevealSelector ? 0.08 : 0),
              stagger: instantVisible ? 0.02 : 0.055,
              ease: 'expo.out',
              clearProps: 'transform',
              overwrite: 'auto',
            },
          );
        }
      }

      if (lineSelector) {
        const lines = gsap.utils.toArray(lineSelector, rootEl);
        lines.forEach((lineEl, idx) => {
          const rect = lineEl.getBoundingClientRect();
          const inViewNow = rect.top <= getViewportBottom() * 0.96;
          if (inViewNow) {
            gsap.fromTo(
              lineEl,
              { scaleX: 0, transformOrigin: 'left center' },
              {
                scaleX: 1,
                duration: 0.7,
                delay: Math.min(0.28, 0.06 + idx * 0.05),
                ease: 'expo.out',
                clearProps: 'transform',
              },
            );
          } else {
            gsap.fromTo(
              lineEl,
              { scaleX: 0, transformOrigin: 'left center' },
              {
                scaleX: 1,
                duration: 0.72,
                ease: 'expo.out',
                clearProps: 'transform',
                scrollTrigger: {
                  trigger: lineEl,
                  scroller,
                  start: 'top 93%',
                  once: true,
                  fastScrollEnd: true,
                },
              },
            );
          }
        });
      }

      if (curtainRevealSelector) {
        const curtains = gsap.utils.toArray(curtainRevealSelector, rootEl);
        curtains.forEach((frameEl) => {
          const rect = frameEl.getBoundingClientRect();
          const fromState = {
            opacity: 0.2,
            y: isDesktop ? 18 : 10,
            clipPath: 'inset(10% 0 0 0)',
          };
          const toState = {
            opacity: 1,
            y: 0,
            clipPath: 'inset(0% 0 0 0)',
            duration: isDesktop ? 0.82 : 0.58,
            ease: 'expo.out',
            clearProps: 'transform,clipPath',
            overwrite: 'auto',
          };
          if (rect.top <= getViewportBottom() * 0.95) {
            gsap.fromTo(frameEl, fromState, toState);
          } else {
            gsap.fromTo(frameEl, fromState, {
              ...toState,
              scrollTrigger: {
                trigger: frameEl,
                scroller,
                start: 'top 92%',
                once: true,
                fastScrollEnd: true,
              },
            });
          }
        });
      }

      if (scaleRevealSelector) {
        const scaleCards = gsap.utils.toArray(scaleRevealSelector, rootEl);
        scaleCards.forEach((cardEl) => {
          const rect = cardEl.getBoundingClientRect();
          const fromState = {
            opacity: 0,
            y: isDesktop ? 24 : 12,
            scale: isDesktop ? 0.965 : 0.985,
          };
          const toState = {
            opacity: 1,
            y: 0,
            scale: 1,
            duration: isDesktop ? 0.72 : 0.52,
            ease: 'expo.out',
            clearProps: 'transform',
            overwrite: 'auto',
          };
          if (rect.top <= getViewportBottom() * 0.95) {
            gsap.fromTo(cardEl, fromState, toState);
          } else {
            gsap.fromTo(cardEl, fromState, {
              ...toState,
              scrollTrigger: {
                trigger: cardEl,
                scroller,
                start: 'top 93%',
                once: true,
                fastScrollEnd: true,
              },
            });
          }
        });
      }

      revealGroups.forEach((groupSpec) => {
        const selector = typeof groupSpec === 'string' ? groupSpec : groupSpec.selector;
        const stagger = typeof groupSpec === 'object' && groupSpec.stagger != null ? groupSpec.stagger : 0.055;
        if (!selector) return;
        const items = gsap.utils.toArray(selector, rootEl);
        if (!items.length) return;

        const inViewBatch = [];
        const belowFoldBatch = [];
        const limitY = getViewportBottom() + 16;

        items.forEach((item) => {
          const rect = item.getBoundingClientRect();
          if (rect.top <= limitY) inViewBatch.push(item);
          else belowFoldBatch.push(item);
        });

        if (inViewBatch.length) {
          gsap.fromTo(
            inViewBatch,
            { opacity: instantVisible ? 0.94 : 0, y: instantVisible ? 6 : Math.round(revealShift * 0.75) },
            {
              opacity: 1,
              y: 0,
              duration: instantVisible ? 0.24 : (isDesktop ? 0.54 : 0.42),
              delay: instantVisible ? 0 : 0.06,
              stagger: instantVisible ? 0.02 : Math.min(stagger, 0.055),
              ease: 'expo.out',
              clearProps: 'transform',
              overwrite: 'auto',
            },
          );
        }

        if (belowFoldBatch.length) {
          ScrollTrigger.batch(belowFoldBatch, {
            scroller,
            start: 'top 95%',
            once: true,
            interval: 0.08,
            batchMax: isDesktop ? 6 : 4,
            onEnter: (batch) => {
              gsap.fromTo(
                batch,
                { opacity: 0, y: revealShift },
                {
                  opacity: 1,
                  y: 0,
                  duration: isDesktop ? 0.58 : 0.44,
                  stagger,
                  ease: 'expo.out',
                  clearProps: 'transform',
                  overwrite: 'auto',
                },
              );
            },
          });
          gsap.set(belowFoldBatch, { opacity: 0, y: revealShift });
        }
      });

      if (odometerSelector) {
        const counters = gsap.utils.toArray(odometerSelector, rootEl);
        const activeOdometerTweens = [];
        counters.forEach((el) => {
          const targetNum = Number(el.getAttribute('data-target'));
          if (!Number.isFinite(targetNum)) return;
          const prefix = el.getAttribute('data-prefix') || '';
          const suffix = el.getAttribute('data-suffix') || '';
          const pad = el.getAttribute('data-pad') === 'true';
          const decimals = Number(el.getAttribute('data-decimals') || 0);
          const formatVal = (val) => {
            if (decimals > 0) {
              const formatted = val.toLocaleString('id-ID', {
                minimumFractionDigits: decimals,
                maximumFractionDigits: decimals,
              });
              return `${prefix}${formatted}${suffix}`;
            }
            const rounded = Math.round(val);
            if (pad && rounded >= 0 && rounded < 10) {
              return `${prefix}${String(rounded).padStart(2, '0')}${suffix}`;
            }
            return `${prefix}${rounded.toLocaleString('id-ID')}${suffix}`;
          };

          const runCount = () => {
            const proxy = { val: 0 };
            const tw = gsap.to(proxy, {
              val: targetNum,
              duration: isDesktop ? 0.95 : 0.72,
              ease: 'power3.out',
              onUpdate: () => {
                el.textContent = formatVal(proxy.val);
              },
              onComplete: () => {
                el.textContent = formatVal(targetNum);
              },
            });
            activeOdometerTweens.push(tw);
          };

          const rect = el.getBoundingClientRect();
          if (rect.top <= getViewportBottom() * 0.95) {
            runCount();
          } else {
            ScrollTrigger.create({
              trigger: el,
              scroller,
              start: 'top 92%',
              once: true,
              onEnter: runCount,
            });
          }
        });
        return () => {
          activeOdometerTweens.forEach((tw) => tw.kill());
        };
      }

      if (isDesktop && parallaxSelector) {
        const frames = gsap.utils.toArray(parallaxSelector, rootEl);
        frames.forEach((frameEl) => {
          gsap.fromTo(
            frameEl,
            { yPercent: -6, scale: 1.07 },
            {
              yPercent: 6,
              scale: 1.01,
              ease: 'none',
              scrollTrigger: {
                trigger: frameEl.parentElement || frameEl,
                scroller,
                start: 'top bottom',
                end: 'bottom top',
                scrub: 0.55,
              },
            },
          );
        });
      }
    },
    rootEl,
  );

  const refreshId = window.setTimeout(() => {
    ScrollTrigger.refresh();
  }, 120);

  return () => {
    window.clearTimeout(refreshId);
    mm.revert();
  };
}
