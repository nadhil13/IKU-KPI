import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Outlet, Link, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  UserCircle,
  LogOut,
  Loader2,
  Menu,
  X,
  ShieldCheck,
  Bell,
  ArrowUpRight,
  Building2,
  ChevronDown,
  ChevronRight,
  Search,
  CornerDownLeft,
  Radio,
  Smartphone,
  Download,
  CheckCircle2,
  PanelLeftClose,
  PanelLeftOpen,
  BookOpen,
  PenLine,
  AlertTriangle,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useAuth } from '../features/auth/hooks/useAuth';
import { readKpiWorkflow } from '../features/kpi/kpiWorkflowStore';
import { readAudit } from '../features/internal/adminStore';
import { mountSmoothScroll, getLenis } from '../lib/smoothScroll';
import { BroadcastComposerModal } from '../features/internal/components/BroadcastCenter';
import NotificationCornerPopups from '../shared/components/NotificationCornerPopups';
import ErrorBoundary from '../shared/components/ErrorBoundary';
import {
  getNotificationsForUser,
  markNotificationRead,
  markAllNotificationsRead,
  readEmailOutbox,
  subscribeNotifications,
} from '../features/internal/notificationStore';
import {
  acknowledgeRealtimeBroadcast,
  fetchActiveBroadcastsViaBackend,
  getActiveBroadcastsForUser,
  getEstimatedServerNowMs,
  getRealtimeStatus,
  subscribeBroadcasts,
  subscribeRealtimeStatus,
  isBootstrapHydratedForCurrentTab,
} from '../lib/realtimeSync';
import {
  initPwaAndNotifications,
  getPwaAndNotificationState,
  subscribePwaState,
  triggerPwaInstallPrompt,
  requestOsNotificationPermission,
  setOsNotificationEnabledByUser,
  dispatchOsNotification,
  bindAutomaticNotificationActivation,
  checkForAppUpdate,
} from '../lib/pwaNotifications';

gsap.registerPlugin(ScrollTrigger);

export default function InternalLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    currentUser,
    logout,
    concurrentSessionAlert,
    dismissConcurrentAlert,
    revokeOtherSessions,
  } = useAuth();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem('performa_desktop_sidebar_v1') !== 'collapsed';
    } catch {
      return true;
    }
  });
  const handleToggleSidebar = useCallback(() => {
    if (window.innerWidth <= 1024) {
      setSidebarOpen((prev) => !prev);
      return;
    }
    setDesktopSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('performa_desktop_sidebar_v1', next ? 'open' : 'collapsed');
      } catch {
        return next;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      getLenis()?.resize();
      ScrollTrigger.refresh();
    }, 310);
    return () => clearTimeout(timer);
  }, [desktopSidebarOpen]);
  const prevRouteScopeRef = useRef('');
  const [prpTreeOpen, setPrpTreeOpen] = useState(true);
  const [notifOpen, setNotifOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdIdx, setCmdIdx] = useState(0);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [broadcastModalOpen, setBroadcastModalOpen] = useState(false);
  const [pwaModalOpen, setPwaModalOpen] = useState(false);
  const [pwaNotice, setPwaNotice] = useState('');
  const [pwaState, setPwaState] = useState(() => getPwaAndNotificationState());
  const [rtStatus, setRtStatus] = useState(() => getRealtimeStatus());
  const [telemetryTick, setTelemetryTick] = useState(0);
  const [broadcastTick, setBroadcastTick] = useState(0);
  const [cornerPopups, setCornerPopups] = useState([]);
  const isTabActivelyViewed = useCallback(() => {
    if (typeof document === 'undefined') return true;
    if (document.visibilityState === 'hidden') return false;
    if (typeof document.hasFocus === 'function') return document.hasFocus();
    return true;
  }, []);
  const [isTabVisible, setIsTabVisible] = useState(() => {
    if (typeof document === 'undefined') return true;
    if (document.visibilityState === 'hidden') return false;
    if (typeof document.hasFocus === 'function') return document.hasFocus();
    return true;
  });
  const [focusTick, setFocusTick] = useState(0);
  const pendingBroadcastPopupsRef = useRef([]);
  const [notifPopoverLimit, setNotifPopoverLimit] = useState(12);
  const [sessionActionFeedback, setSessionActionFeedback] = useState('');
  const [sessionActionIsError, setSessionActionIsError] = useState(false);
  const [revokingOtherSessions, setRevokingOtherSessions] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutGuardRef = useRef(false);
  const seenNotifIdsRef = useRef(null);
  const hasAuthenticatedUser = Boolean(currentUser);
  const handleCloseBroadcastModal = useCallback(() => setBroadcastModalOpen(false), []);

  useEffect(() => subscribeRealtimeStatus(setRtStatus), []);
  useEffect(() => subscribePwaState(setPwaState), []);
  const currentUserEmail = currentUser?.email || '';
  useEffect(() => {
    if (!currentUserEmail) return undefined;
    initPwaAndNotifications((targetUrl) => {
      if (targetUrl) navigate(targetUrl);
    });
    checkForAppUpdate().catch(() => undefined);
    const unbindGesture = bindAutomaticNotificationActivation();
    return () => {
      unbindGesture();
    };
  }, [currentUserEmail, navigate]);

  const layoutRef = useRef(null);
  const navScrollRef = useRef(null);
  const hoverFollowerRef = useRef(null);
  const activeLaserRef = useRef(null);
  const scrollWrapperRef = useRef(null);
  const scrollContentRef = useRef(null);
  const scrollProgressRef = useRef(null);
  const routeLaserRef = useRef(null);
  const prpSubmenuRef = useRef(null);
  const prpSpineRef = useRef(null);
  const prpChevronRef = useRef(null);
  const notifRef = useRef(null);
  const cmdPanelRef = useRef(null);
  const cmdInputRef = useRef(null);
  const pwaCloseBtnRef = useRef(null);

  // Smooth scroll Lenis + sinkron ScrollTrigger pada area konten internal
  useEffect(() => mountSmoothScroll(scrollWrapperRef.current, scrollContentRef.current), [hasAuthenticatedUser]);

  // Reset posisi gulir saat pindah rute
  useEffect(() => {
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(0, { immediate: true });
    else if (scrollWrapperRef.current) scrollWrapperRef.current.scrollTop = 0;
    if (scrollProgressRef.current) gsap.set(scrollProgressRef.current, { scaleX: 0 });
  }, [location.pathname, location.search]);

  // Scroll progress hairline berbasis rAF tanpa menumpuk tween GSAP per scroll event
  useEffect(() => {
    const scroller = scrollWrapperRef.current;
    if (!scroller) return undefined;
    let rafId = 0;
    const syncBar = () => {
      rafId = 0;
      if (!scrollProgressRef.current) return;
      const max = scroller.scrollHeight - scroller.clientHeight;
      const ratio = max > 8 ? Math.min(1, Math.max(0, scroller.scrollTop / max)) : 0;
      scrollProgressRef.current.style.transform = `scaleX(${ratio})`;
    };
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(syncBar);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [hasAuthenticatedUser]);

  // Live telemetry listener (saring event storage agar heartbeat sesi 20 detik tidak memicu re-render massal)
  useEffect(() => {
    const RELEVANT_STORAGE_KEYS = new Set([
      'prp_notifications_v1',
      'prp_email_outbox_v1',
      'prp_kpi_distribution_v1',
      'prp_spi_audit_v1',
      'prp_audit',
      'prp_users',
      'prp_system_config',
      'prp_periods',
    ]);
    const bump = () => setTelemetryTick((v) => v + 1);
    const onStorage = (event) => {
      if (!event?.key || RELEVANT_STORAGE_KEYS.has(event.key)) {
        bump();
      }
    };
    const events = ['prp-admin-updated', 'prp-kpi-workflow-updated', 'prp-spi-audit-updated', 'prp-notifications-updated'];
    events.forEach((ev) => window.addEventListener(ev, bump));
    window.addEventListener('storage', onStorage);
    const unsubNotif = subscribeNotifications(bump);
    const unsubBroadcast = subscribeBroadcasts(() => setBroadcastTick((v) => v + 1));
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, bump));
      window.removeEventListener('storage', onStorage);
      unsubNotif();
      unsubBroadcast();
    };
  }, []);

  useEffect(() => {
    if (!currentUserEmail) return undefined;
    const syncBcasts = () => {
      fetchActiveBroadcastsViaBackend()
        .then(() => setBroadcastTick((v) => v + 1))
        .catch(() => undefined);
    };
    syncBcasts();
    const onFocusOrVis = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncBcasts();
    };
    window.addEventListener('focus', onFocusOrVis);
    document.addEventListener('visibilitychange', onFocusOrVis);
    return () => {
      window.removeEventListener('focus', onFocusOrVis);
      document.removeEventListener('visibilitychange', onFocusOrVis);
    };
  }, [currentUserEmail]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const syncVis = () => {
      const active = isTabActivelyViewed();
      setIsTabVisible(active);
      if (active) setFocusTick((n) => n + 1);
    };
    const onFocus = () => {
      const visible = document.visibilityState !== 'hidden';
      setIsTabVisible(visible);
      if (visible) setFocusTick((n) => n + 1);
    };
    const onBlur = () => {
      setIsTabVisible(false);
    };
    document.addEventListener('visibilitychange', syncVis);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', syncVis);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [isTabActivelyViewed]);

  // Global Keyboard Shortcut Ctrl+K / Meta+K & Escape untuk semua dialog/drawer
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => {
          const next = !prev;
          if (next) {
            setCmdQuery('');
            setCmdIdx(0);
          }
          return next;
        });
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
        setNotifOpen(false);
        setSidebarOpen(false);
        setPwaModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Fokus otomatis saat Command Palette dibuka
  useEffect(() => {
    if (!cmdOpen) return;
    requestAnimationFrame(() => {
      cmdInputRef.current?.focus();
    });
  }, [cmdOpen]);

  // Fokus otomatis saat Modal PWA dibuka
  useEffect(() => {
    if (!pwaModalOpen) return;
    requestAnimationFrame(() => {
      pwaCloseBtnRef.current?.focus();
    });
  }, [pwaModalOpen]);

  // Tutup popover notifikasi saat klik di luar
  useEffect(() => {
    if (!notifOpen) return undefined;
    const onDown = (event) => {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [notifOpen]);

  useEffect(() => {
    const syncViewportWidth = () => {
      const w = document.documentElement?.clientWidth || window.innerWidth;
      setWindowWidth(w);
      if (w > 1024) {
        setSidebarOpen(false);
      }
    };
    syncViewportWidth();
    window.addEventListener('resize', syncViewportWidth);
    window.visualViewport?.addEventListener('resize', syncViewportWidth);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && document.documentElement) {
      ro = new ResizeObserver(syncViewportWidth);
      ro.observe(document.documentElement);
    }
    return () => {
      window.removeEventListener('resize', syncViewportWidth);
      window.visualViewport?.removeEventListener('resize', syncViewportWidth);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
    };
  }, []);

  useEffect(() => {
    if (!currentUser) {
      navigate('/login');
    }
  }, [currentUser, navigate]);

  const isSpiAuditor = currentUser?.role === 'spi';
  const isSuperadminPrp = currentUser?.role === 'superadmin_prp';
  const isPimpinan = currentUser?.role === 'pimpinan';
  const showPRP = isSuperadminPrp;
  const effectiveWorkspace = 'kpi';

  const userNotifications = useMemo(() => {
    void telemetryTick;
    if (currentUser?.role === 'pimpinan') return [];
    return getNotificationsForUser(currentUser);
  }, [currentUser, telemetryTick]);

  const emailOutboxById = useMemo(() => {
    void telemetryTick;
    const map = new Map();
    try {
      readEmailOutbox().forEach((entry) => {
        if (entry?.id) map.set(entry.id, entry);
      });
    } catch {
      /* fallback */
    }
    return map;
  }, [telemetryTick]);

  const unreadNotifCount = useMemo(
    () => userNotifications.filter((n) => !n.isRead).length,
    [userNotifications],
  );

  const activeBroadcastById = useMemo(() => {
    void broadcastTick;
    const map = new Map();
    if (!currentUser || currentUser.role === 'pimpinan') return map;
    getActiveBroadcastsForUser(currentUser).forEach((b) => {
      if (b?.id) map.set(b.id, b);
    });
    return map;
  }, [currentUser, broadcastTick]);

  const dismissCornerPopup = useCallback((popupKey) => {
    // Hanya menyembunyikan pop-up pojok sementara; notifikasi tetap tersimpan permanen (belum dibaca) di bel notifikasi
    setCornerPopups((prev) => prev.filter((item) => item.popupKey !== popupKey));
  }, []);

  const handleOpenCornerPopup = useCallback((item) => {
    setCornerPopups((prev) => prev.filter((entry) => entry.popupKey !== item.popupKey));
    const rawUrl = item?.actionUrl || '/internal';
    const [pathnamePart, hashPart] = rawUrl.split('#');
    navigate(pathnamePart || '/internal');
    if (hashPart) {
      window.setTimeout(() => {
        const targetEl = document.getElementById(hashPart);
        if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 220);
    }
  }, [navigate]);

  const handleAcknowledgeBroadcastItem = useCallback(async (item, broadcastId) => {
    if (!currentUser || !broadcastId) return;
    if (item?.popupKey) {
      setCornerPopups((prev) => prev.filter((entry) => entry.popupKey !== item.popupKey));
    }
    await acknowledgeRealtimeBroadcast(broadcastId, currentUser).catch(() => undefined);
    if (item?.id) {
      markNotificationRead(item.id, currentUser.email);
    }
    markNotificationRead(`notif_bc_${broadcastId}`, currentUser.email);
    setBroadcastTick((v) => v + 1);
  }, [currentUser]);

  // Dengarkan event siaran masuk secara real-time agar muncul sebagai pop-up pojok 5 detik tanpa duplikasi
  useEffect(() => {
    if (typeof window === 'undefined' || !currentUser || currentUser.role === 'pimpinan') return undefined;
    const emailLower = String(currentUser.email || '').trim().toLowerCase();
    const seenStorageKey = `performa_seen_toast_ids_v1:${emailLower}`;
    const ensureSeenSet = () => {
      if (seenNotifIdsRef.current) return seenNotifIdsRef.current;
      try {
        const raw = sessionStorage.getItem(seenStorageKey);
        const parsed = raw ? JSON.parse(raw) : [];
        seenNotifIdsRef.current = new Set(Array.isArray(parsed) ? parsed : []);
      } catch {
        seenNotifIdsRef.current = new Set();
      }
      return seenNotifIdsRef.current;
    };
    const persistSeen = (setObj) => {
      try {
        sessionStorage.setItem(seenStorageKey, JSON.stringify([...setObj].slice(-200)));
      } catch {
        // Abaikan
      }
    };
    const enqueueOrShowBroadcastPopup = (bc) => {
      if (!bc || !bc.id) return;
      if (String(bc.senderEmail || '').trim().toLowerCase() === emailLower) return;
      if (!isTabActivelyViewed()) {
        // Tunda pop-up pojok saat tab/jendela penerima tidak sedang difokuskan atau tersembunyi agar timer 5 detik tidak habis tak terlihat
        if (!pendingBroadcastPopupsRef.current.some((p) => p?.id === bc.id)) {
          pendingBroadcastPopupsRef.current = [...pendingBroadcastPopupsRef.current.slice(-4), bc];
        }
        return;
      }
      const seenSet = ensureSeenSet();
      const bcKey = `bc:${bc.id}`;
      const linkedNotifId = `notif_bc_${bc.id}`;
      if (seenSet.has(bcKey) || seenSet.has(linkedNotifId)) return;
      seenSet.add(bcKey);
      seenSet.add(linkedNotifId);
      persistSeen(seenSet);
      setCornerPopups((prev) => {
        if (prev.some((p) => p.popupKey === bcKey || p.meta?.broadcastId === bc.id)) return prev;
        const entry = {
          popupKey: bcKey,
          id: linkedNotifId,
          kind: 'BROADCAST',
          title: bc.title || 'Siaran Instruksi Admin',
          message: bc.message || '',
          actionUrl: bc.actionUrl || '/internal/kpi',
          actionLabel: bc.actionLabel || 'Buka Instruksi',
          meta: { broadcastId: bc.id },
          durationMs: 5000,
        };
        return [...prev.slice(-2), entry];
      });
    };
    const onIncomingBroadcast = (event) => {
      enqueueOrShowBroadcastPopup(event?.detail);
    };
    if (isTabVisible && isTabActivelyViewed() && pendingBroadcastPopupsRef.current.length > 0) {
      const queued = pendingBroadcastPopupsRef.current.splice(0);
      queued.forEach((bc) => enqueueOrShowBroadcastPopup(bc));
    }
    window.addEventListener('prp-broadcast-incoming-toast', onIncomingBroadcast);
    return () => window.removeEventListener('prp-broadcast-incoming-toast', onIncomingBroadcast);
  }, [currentUser, isTabVisible, focusTick, isTabActivelyViewed]);

  // Deteksi notifikasi baru masuk secara real-time (pop-up pojok 5 detik, tetap permanen di bel sampai dibaca)
  useEffect(() => {
    if (!currentUser || currentUser.role === 'pimpinan') {
      seenNotifIdsRef.current = null;
      pendingBroadcastPopupsRef.current = [];
      setCornerPopups([]);
      return undefined;
    }
    if (!isTabVisible || !isTabActivelyViewed()) {
      // Jangan tandai notifikasi baru sebagai sudah tampil saat tab tidak sedang dilihat; tampilkan penuh 5 detik saat tab dibuka
      return undefined;
    }
    const currentEmailLower = String(currentUser.email || '').trim().toLowerCase();
    const SEEN_TOAST_SESSION_KEY = `performa_seen_toast_ids_v1:${currentEmailLower}`;
    const readSeenToastSet = () => {
      try {
        const raw = sessionStorage.getItem(SEEN_TOAST_SESSION_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(parsed) ? parsed : []);
      } catch {
        return new Set();
      }
    };
    const persistSeenToastSet = (setObj) => {
      try {
        sessionStorage.setItem(SEEN_TOAST_SESSION_KEY, JSON.stringify([...setObj].slice(-200)));
      } catch {
        // Abaikan
      }
    };

    if (!isBootstrapHydratedForCurrentTab()) {
      return undefined;
    }

    const estNowMs = getEstimatedServerNowMs();
    const isInitialMount = seenNotifIdsRef.current === null;
    if (isInitialMount) {
      seenNotifIdsRef.current = readSeenToastSet();
    }

    // Pada mount pertama izinkan jendela 25 detik untuk notifikasi umum & 180 detik untuk siaran baru (antisipasi login/reload cepat);
    // pada pembaruan live berikutnya izinkan jendela 5 menit berbasis jam server agar beda jam perangkat tidak menekan pop-up.
    const defaultMaxAgeMs = isInitialMount ? 25000 : 300000;
    const isUnitRole = currentUser.role !== 'superadmin_prp' && currentUser.role !== 'pimpinan';

    let liveUnitStatusByFormId = null;
    const isUnitStatusNotificationStillValid = (notif) => {
      if (!isUnitRole) return true;
      const nKind = String(notif?.kind || '').toUpperCase();
      const nTitleLower = String(notif?.title || '').trim().toLowerCase();
      const isStatusLike = nKind === 'SUBMISSION_STATUS'
        || nKind === 'REVISION'
        || (nKind === 'SYSTEM' && (Boolean(notif?.meta?.status) || nTitleLower.startsWith('status pengajuan kpi')));
      if (!isStatusLike) return true;
      const notifTargetEmail = String(notif?.meta?.email || notif?.targetValue || '').trim().toLowerCase();
      if (notifTargetEmail && !notifTargetEmail.includes(currentEmailLower)) return false;
      if (!liveUnitStatusByFormId) {
        liveUnitStatusByFormId = new Map();
        try {
          const wf = readKpiWorkflow();
          for (const [k, sub] of Object.entries(wf?.submissions || {})) {
            if (k.toLowerCase().endsWith(`:${currentEmailLower}`)) {
              const fId = k.slice(0, k.lastIndexOf(':'));
              liveUnitStatusByFormId.set(fId, String(sub?.status || '').toUpperCase());
            }
          }
        } catch {
          // Abaikan
        }
      }
      const metaFormId = String(notif?.meta?.formId || '');
      const metaStatus = String(notif?.meta?.status || '').toUpperCase();
      if (metaFormId && metaStatus) {
        const liveStatus = liveUnitStatusByFormId.get(metaFormId) || 'EMPTY';
        if (liveStatus !== metaStatus) return false;
      }
      return true;
    };

    const freshUnreadList = userNotifications.filter((n) => {
      if (!n?.id || n.isRead || seenNotifIdsRef.current.has(n.id)) return false;
      if (n.meta?.broadcastId && seenNotifIdsRef.current.has(`bc:${n.meta.broadcastId}`)) return false;
      if (String(n.actorEmail || '').trim().toLowerCase() === currentEmailLower) return false;
      const createdMs = Date.parse(n.createdAt || '');
      const allowedAgeMs = String(n.kind || '').toUpperCase() === 'BROADCAST'
        ? Math.max(defaultMaxAgeMs, 180000)
        : defaultMaxAgeMs;
      if (Number.isFinite(createdMs) && estNowMs - createdMs > allowedAgeMs) return false;
      return isUnitStatusNotificationStillValid(n);
    });

    userNotifications.forEach((n) => {
      if (n?.id) seenNotifIdsRef.current.add(n.id);
      if (n?.meta?.broadcastId) seenNotifIdsRef.current.add(`bc:${n.meta.broadcastId}`);
    });
    persistSeenToastSet(seenNotifIdsRef.current);

    if (freshUnreadList.length > 0) {
      const additions = freshUnreadList.slice(0, 3).map((n) => ({
        ...n,
        popupKey: n.meta?.broadcastId ? `bc:${n.meta.broadcastId}` : `notif:${n.id}`,
        durationMs: 5000,
      }));
      setCornerPopups((prev) => {
        const existingKeys = new Set(prev.map((p) => p.popupKey));
        const dedupedNew = additions.filter((a) => !existingKeys.has(a.popupKey));
        if (dedupedNew.length === 0) return prev;
        return [...prev, ...dedupedNew].slice(-3);
      });
    }
    return undefined;
  }, [currentUser, userNotifications, isTabVisible, focusTick, isTabActivelyViewed]);

  const telemetry = useMemo(() => {
    void telemetryTick;
    if (!currentUser || currentUser.role === 'pimpinan') {
      return {
        kpiPending: 0,
        totalPending: 0,
        recentAudit: [],
      };
    }
    let kpiPending = 0;
    let recentAudit = [];
    try {
      const kpi = readKpiWorkflow();
      kpiPending = Object.values(kpi.submissions || {}).filter((r) => r.status === 'SUBMITTED').length;
    } catch {
      /* fallback */
    }
    try {
      recentAudit = readAudit().slice(0, 4);
    } catch {
      /* fallback */
    }
    return {
      kpiPending,
      totalPending: kpiPending,
      recentAudit,
    };
  }, [currentUser, telemetryTick]);

  // Sinkronisasi Posisi Indikator Aktif di Sidebar
  const syncActiveLaser = useCallback(() => {
    const navEl = navScrollRef.current;
    const laserEl = activeLaserRef.current;
    if (!navEl || !laserEl) return;
    const activeNode = navEl.querySelector('[data-nav-active="true"]');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!activeNode) {
      gsap.to(laserEl, { opacity: 0, duration: reduced ? 0 : 0.2 });
      return;
    }
    const navRect = navEl.getBoundingClientRect();
    const itemRect = activeNode.getBoundingClientRect();
    const top = itemRect.top - navRect.top + navEl.scrollTop;
    gsap.to(laserEl, {
      y: top + 6,
      height: Math.max(16, itemRect.height - 12),
      opacity: 1,
      duration: reduced ? 0 : 0.4,
      ease: 'expo.out',
      overwrite: 'auto',
    });
  }, []);

  // Hover Follower (khusus perangkat pointer presisi)
  const handleNavItemEnter = useCallback((e) => {
    if (!window.matchMedia('(hover: hover)').matches) return;
    const navEl = navScrollRef.current;
    const follower = hoverFollowerRef.current;
    if (!navEl || !follower) return;
    const navRect = navEl.getBoundingClientRect();
    const itemRect = e.currentTarget.getBoundingClientRect();
    const top = itemRect.top - navRect.top + navEl.scrollTop;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    gsap.to(follower, {
      y: top,
      height: itemRect.height,
      opacity: 1,
      duration: reduced ? 0 : 0.24,
      ease: 'expo.out',
      overwrite: 'auto',
    });
  }, []);

  const handleNavLeave = useCallback(() => {
    if (hoverFollowerRef.current) {
      gsap.to(hoverFollowerRef.current, { opacity: 0, duration: 0.18, ease: 'power2.out', overwrite: 'auto' });
    }
  }, []);

  useEffect(() => {
    if (!currentUser || !layoutRef.current) return undefined;
    const raf = requestAnimationFrame(syncActiveLaser);
    return () => cancelAnimationFrame(raf);
  }, [currentUser, currentUser?.role, syncActiveLaser]);

  useEffect(() => {
    if (!hasAuthenticatedUser || !showPRP || !layoutRef.current) return undefined;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ctx = gsap.context(() => {
      if (prpChevronRef.current) {
        gsap.to(prpChevronRef.current, {
          rotate: prpTreeOpen ? 0 : -90,
          duration: reduced ? 0 : 0.22,
          ease: 'power2.out',
        });
      }
      if (prpSubmenuRef.current) {
        if (prpTreeOpen) {
          gsap.set(prpSubmenuRef.current, { height: 'auto', opacity: 1 });
          const treeItems = gsap.utils.toArray('.prp-tree-item', prpSubmenuRef.current);
          if (treeItems.length) {
            gsap.set(treeItems, { opacity: 1, x: 0, clearProps: 'transform,opacity' });
          }
          requestAnimationFrame(syncActiveLaser);
        } else {
          gsap.to(prpSubmenuRef.current, {
            height: 0,
            opacity: 0,
            duration: reduced ? 0 : 0.22,
            ease: 'power2.inOut',
            overwrite: 'auto',
            onComplete: syncActiveLaser,
          });
        }
      }
    }, layoutRef.current);
    return () => ctx.revert();
  }, [hasAuthenticatedUser, prpTreeOpen, showPRP, syncActiveLaser]);

  useEffect(() => {
    if (!hasAuthenticatedUser) return undefined;
    requestAnimationFrame(syncActiveLaser);
    prevRouteScopeRef.current = `${location.pathname}|${effectiveWorkspace}`;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (scrollContentRef.current) {
        gsap.set(scrollContentRef.current, { opacity: 1, clearProps: 'transform' });
      }
      getLenis()?.resize();
      ScrollTrigger.refresh();
      return undefined;
    }

    if (scrollContentRef.current) {
      gsap.fromTo(
        scrollContentRef.current,
        { opacity: 0.92, y: 8 },
        { opacity: 1, y: 0, duration: 0.34, ease: 'expo.out', clearProps: 'transform', overwrite: 'auto' },
      );
    }

    let laserTl = null;
    if (routeLaserRef.current) {
      laserTl = gsap.timeline();
      laserTl
        .set(routeLaserRef.current, { transformOrigin: 'left center', scaleX: 0, opacity: 1 })
        .to(routeLaserRef.current, { scaleX: 1, duration: 0.24, ease: 'expo.out' })
        .set(routeLaserRef.current, { transformOrigin: 'right center' })
        .to(routeLaserRef.current, { scaleX: 0, opacity: 0, duration: 0.26, ease: 'power3.inOut' });
    }

    const raf = requestAnimationFrame(() => {
      getLenis()?.resize();
      ScrollTrigger.refresh();
    });

    return () => {
      cancelAnimationFrame(raf);
      if (laserTl) laserTl.kill();
    };
  }, [hasAuthenticatedUser, location.pathname, location.search, effectiveWorkspace, syncActiveLaser]);

  const handleLogout = async () => {
    if (logoutGuardRef.current) return;
    logoutGuardRef.current = true;
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      logoutGuardRef.current = false;
      setLoggingOut(false);
    }
  };

  const searchParams = new URLSearchParams(location.search);
  const currentGovTab = searchParams.get('tab') || 'kpi-builder';

  const isExactPath = (path) => location.pathname === path;
  const isActivePrefix = (path) => {
    if (path === '/internal' || path === '/internal/admin') return location.pathname === path;
    return location.pathname === path || location.pathname.startsWith(`${path}/`);
  };

  const isPrpHubChildActive =
    location.pathname === '/internal/admin'
    || location.pathname.startsWith('/internal/admin/governance')
    || location.pathname.startsWith('/internal/guide');

  const prpSubItems = [
    {
      idx: '01',
      id: 'overview',
      label: 'Dashboard Eksekutif KPI',
      to: '/internal/admin',
      active: isExactPath('/internal/admin'),
    },
    {
      idx: '02',
      id: 'kpi-builder',
      label: 'Desainer Tabel KPI',
      to: '/internal/admin/governance?tab=kpi-builder',
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'kpi-builder',
    },
    {
      idx: '03',
      id: 'submissions',
      label: 'Pusat Review & Pengesahan',
      to: '/internal/admin/governance?tab=submissions',
      badge: telemetry.totalPending > 0 ? telemetry.totalPending : null,
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'submissions',
    },
    {
      idx: '04',
      id: 'notifications',
      label: 'Panel Notifikasi Global',
      to: '/internal/admin/governance?tab=notifications',
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'notifications',
    },
    {
      idx: '05',
      id: 'periods',
      label: 'Periode & Tenggat',
      to: '/internal/admin/governance?tab=periods',
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'periods',
    },
    {
      idx: '06',
      id: 'audit',
      label: 'Audit Trail',
      to: '/internal/admin/governance?tab=audit',
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'audit',
    },
    {
      idx: '07',
      id: 'settings',
      label: 'Kebijakan Sistem',
      to: '/internal/admin/governance?tab=settings',
      active: isExactPath('/internal/admin/governance') && currentGovTab === 'settings',
    },
    {
      idx: '08',
      id: 'guide',
      label: 'Buku Panduan',
      to: '/internal/guide',
      active: isActivePrefix('/internal/guide'),
    },
  ];

  const closeMobileSidebar = () => {
    if (windowWidth <= 1024) setSidebarOpen(false);
  };

  // Daftar Perintah untuk Command Palette (Ctrl+K) sesuai isolasi peran aktif
  const commandItems = useMemo(() => {
    const list = [];
    if (isSuperadminPrp) {
      list.push(
        { code: 'KPI.01', group: 'Kelompok Menu KPI', label: 'Dashboard Eksekutif KPI', run: () => navigate('/internal/admin') },
        { code: 'KPI.02', group: 'Kelompok Menu KPI', label: 'Desainer Tabel & Formula Excel KPI', run: () => navigate('/internal/admin/governance?tab=kpi-builder') },
        { code: 'KPI.03', group: 'Kelompok Menu KPI', label: 'Pusat Review, Pengesahan, & Batal Sahkan', run: () => navigate('/internal/admin/governance?tab=submissions') },
        { code: 'KPI.04', group: 'Kelompok Menu KPI', label: 'Panel Notifikasi Global', run: () => navigate('/internal/admin/governance?tab=notifications') },
        { code: 'KPI.05', group: 'Kelompok Menu KPI', label: 'Periode & Tenggat Evaluasi', run: () => navigate('/internal/admin/governance?tab=periods') },
        { code: 'KPI.06', group: 'Kelompok Menu KPI', label: 'Audit Trail & Riwayat Login', run: () => navigate('/internal/admin/governance?tab=audit') },
        { code: 'KPI.07', group: 'Kelompok Menu KPI', label: 'Kebijakan Sistem (Maintenance Mode)', run: () => navigate('/internal/admin/governance?tab=settings') },
        { code: 'KPI.08', group: 'Kelompok Menu KPI', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
        { code: 'AKN.01', group: 'Kelompok Menu Akun', label: 'Profil Admin', run: () => navigate('/internal/profile') },
        { code: 'AKN.02', group: 'Kelompok Menu Akun', label: 'Manajemen Organisasi Unit', run: () => navigate('/internal/team') },
        { code: 'AKN.03', group: 'Kelompok Menu Akun', label: 'Manajemen Pengguna', run: () => navigate('/internal/users') },
      );
    } else if (isPimpinan) {
      list.push(
        { code: 'PIM.01', group: 'Menu Pimpinan', label: 'Dashboard Eksekutif & Skor Institusi', run: () => navigate('/internal/executive') },
        { code: 'PIM.02', group: 'Menu Pimpinan', label: 'Profil & Keamanan Akun Pimpinan', run: () => navigate('/internal/profile') },
        { code: 'PIM.03', group: 'Menu Pimpinan', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
      );
    } else if (isSpiAuditor) {
      list.push(
        { code: 'SPI.01', group: 'Menu Unit SPI', label: 'Dashboard Rekapitulasi Capaian & Eviden Seluruh Unit', run: () => navigate('/internal/spi-rekap') },
        { code: 'SPI.02', group: 'Menu Unit SPI', label: 'Input Mandiri KPI SPI', run: () => navigate('/internal/spi-kpi') },
        { code: 'SPI.03', group: 'Menu Unit SPI', label: 'Profil Unit', run: () => navigate('/internal/profile') },
        { code: 'SPI.04', group: 'Menu Unit SPI', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
      );
    } else {
      list.push(
        { code: 'UNT.01', group: 'Menu Unit Kerja', label: 'Dashboard KPI Unit', run: () => navigate('/internal/dashboard') },
        { code: 'UNT.02', group: 'Menu Unit Kerja', label: 'Inputan KPI', run: () => navigate('/internal/kpi') },
        { code: 'UNT.03', group: 'Menu Unit Kerja', label: 'Profil Unit', run: () => navigate('/internal/profile') },
        { code: 'UNT.04', group: 'Menu Unit Kerja', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
      );
    }
    list.push({ code: 'PUB.01', group: 'Sesi', label: 'Buka Beranda Publik ITPLN', run: () => navigate('/') });
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((item) => `${item.code} ${item.group} ${item.label}`.toLowerCase().includes(q));
  }, [isSuperadminPrp, isPimpinan, isSpiAuditor, cmdQuery, navigate]);

  const breadcrumb = useMemo(() => {
    const p = location.pathname;
    if (p.startsWith('/internal/executive') || isPimpinan) {
      if (p.startsWith('/internal/guide')) {
        return { code: 'PIM.GD', group: 'Pimpinan / Rektorat', current: 'Buku Panduan' };
      }
      if (p.startsWith('/internal/profile')) {
        return { code: 'PIM.PRF', group: 'Pimpinan / Rektorat', current: 'Profil & Keamanan Akun' };
      }
      return { code: 'PIM.01', group: 'Pimpinan / Rektorat', current: 'Dashboard Eksekutif KPI' };
    }
    if (p === '/internal/admin') {
      return { code: 'KPI.01', group: 'KPI', current: 'Dashboard Eksekutif KPI' };
    }
    if (p.startsWith('/internal/admin/governance')) {
      const tabMap = {
        'kpi-builder': { code: 'KPI.02', title: 'Desainer Tabel KPI' },
        submissions: { code: 'KPI.03', title: 'Pusat Review & Pengesahan' },
        notifications: { code: 'KPI.04', title: 'Panel Notifikasi Global' },
        periods: { code: 'KPI.05', title: 'Periode & Tenggat Evaluasi' },
        audit: { code: 'KPI.06', title: 'Audit Trail & Riwayat Login' },
        settings: { code: 'KPI.07', title: 'Kebijakan Sistem' },
      };
      const found = tabMap[currentGovTab] || { code: 'KPI.02', title: 'Konfigurasi KPI' };
      return { code: found.code, group: 'KPI', current: found.title };
    }
    if (p.startsWith('/internal/guide')) {
      return { code: 'KPI.GD', group: isSuperadminPrp ? 'KPI' : isSpiAuditor ? 'Unit SPI' : 'Unit Kerja', current: 'Buku Panduan' };
    }
    if (p.startsWith('/internal/users')) {
      return { code: 'AKN.USR', group: 'Kelompok Menu Akun', current: 'Manajemen Pengguna' };
    }
    if (p.startsWith('/internal/team')) {
      return { code: 'AKN.ORG', group: 'Kelompok Menu Akun', current: 'Manajemen Organisasi Unit' };
    }
    if (p.startsWith('/internal/documents')) {
      return { code: 'REF.DOC', group: 'Referensi', current: 'Dokumen & Spesifikasi' };
    }
    if (p.startsWith('/internal/profile')) {
      return { code: 'AKN.PRF', group: isSuperadminPrp ? 'Kelompok Menu Akun' : 'Unit Kerja', current: isSuperadminPrp ? 'Profil Admin' : 'Profil Unit' };
    }
    if (p.startsWith('/internal/spi-kpi')) {
      return { code: 'SPI.INP', group: 'Unit SPI', current: 'Input Mandiri KPI SPI' };
    }
    if (p.startsWith('/internal/spi-rekap') || isSpiAuditor) {
      return { code: 'SPI.RKP', group: 'Unit SPI', current: 'Dashboard Rekapitulasi Capaian & Eviden Seluruh Unit' };
    }
    if (p.startsWith('/internal/kpi')) {
      return { code: 'KPI.INP', group: 'Unit Kerja', current: 'Inputan KPI' };
    }
    return {
      code: 'KPI.DSH',
      group: 'Unit Kerja',
      current: 'Dashboard KPI Unit',
    };
  }, [location.pathname, currentGovTab, isSuperadminPrp, isPimpinan, isSpiAuditor]);

  if (!currentUser) {
    return null;
  }

  const isMobile = windowWidth <= 1024;

  return (
    <div
      ref={layoutRef}
      className="internal-wrapper"
      style={{
        display: 'flex',
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100dvh',
        background: '#ffffff',
        overflow: 'hidden',
        color: '#072534',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        zIndex: 1,
      }}
    >
      <a href="#internal-main-content" className="skip-to-main">
        Lewati ke konten utama
      </a>
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(6, 44, 61, 0.48)',
            zIndex: 90,
          }}
        />
      )}

      {/* Bilah sisi navigasi ruang kerja internal. */}
      <aside
        aria-label="Navigasi ruang kerja internal"
        inert={(isMobile ? !sidebarOpen : !desktopSidebarOpen) || undefined}
        className={`corp-sidebar ${sidebarOpen ? 'open' : ''}`}
        style={{
          width: isMobile ? 'min(288px, 86vw)' : (desktopSidebarOpen ? '276px' : '0px'),
          minWidth: isMobile ? 'min(288px, 86vw)' : (desktopSidebarOpen ? '276px' : '0px'),
          maxWidth: isMobile ? 'min(288px, 86vw)' : (desktopSidebarOpen ? '276px' : '0px'),
          flexShrink: 0,
          background: '#F7FAFB',
          borderRight: isMobile || desktopSidebarOpen ? '1px solid #D8E4EA' : 'none',
          display: 'flex',
          flexDirection: 'column',
          position: isMobile ? 'fixed' : 'relative',
          top: 0,
          left: 0,
          bottom: 0,
          height: '100dvh',
          zIndex: isMobile ? 95 : 20,
          overflow: 'hidden',
          opacity: isMobile ? (sidebarOpen ? 1 : 0) : (desktopSidebarOpen ? 1 : 0),
          visibility: isMobile ? (sidebarOpen ? 'visible' : 'hidden') : (desktopSidebarOpen ? 'visible' : 'hidden'),
          pointerEvents: (isMobile ? !sidebarOpen : !desktopSidebarOpen) ? 'none' : 'auto',
          transform: isMobile ? (sidebarOpen ? 'translateX(0)' : 'translateX(-100%)') : 'none',
          transition: (isMobile ? sidebarOpen : desktopSidebarOpen)
            ? 'transform 0.34s cubic-bezier(0.16, 1, 0.3, 1), width 0.28s cubic-bezier(0.16, 1, 0.3, 1), min-width 0.28s cubic-bezier(0.16, 1, 0.3, 1), max-width 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease, visibility 0s'
            : 'transform 0.34s cubic-bezier(0.16, 1, 0.3, 1), width 0.28s cubic-bezier(0.16, 1, 0.3, 1), min-width 0.28s cubic-bezier(0.16, 1, 0.3, 1), max-width 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease, visibility 0s linear 0.34s',
        }}
      >
        {/* Brand Header */}
        <div
          className="sidebar-stagger"
          style={{
            height: 'calc(60px + env(safe-area-inset-top, 0px))',
            paddingTop: 'env(safe-area-inset-top, 0px)',
            paddingLeft: 'max(0.85rem, env(safe-area-inset-left, 0px))',
            paddingRight: '0.75rem',
            borderBottom: '1px solid #D8E4EA',
            background: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.6rem',
            minWidth: 0,
            flexShrink: 0,
          }}
        >
          <Link
            to={showPRP ? '/internal/admin' : isPimpinan ? '/internal/executive' : '/internal'}
            onClick={closeMobileSidebar}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              textDecoration: 'none',
              minHeight: '44px',
              minWidth: 0,
              flex: '1 1 0',
              overflow: 'hidden',
            }}
          >
            <img
              src="/logo_pln.png"
              alt="Logo ITPLN"
              style={{ height: '24px', width: 'auto', maxWidth: '36px', objectFit: 'contain', flexShrink: 0 }}
            />
            <div style={{ width: '1px', height: '18px', background: '#CBD5E1', flexShrink: 0 }} />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.3rem', minWidth: 0, overflow: 'hidden' }}>
              <span
                style={{
                  fontSize: '0.9rem',
                  fontWeight: 800,
                  color: '#072534',
                  fontFamily: 'Outfit, sans-serif',
                  letterSpacing: '-0.03em',
                  whiteSpace: 'nowrap',
                }}
              >
                PERFORMA
              </span>
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.58rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.06em',
                  whiteSpace: 'nowrap',
                }}
              >
                ITPLN
              </span>
            </div>
          </Link>

          {isMobile ? (
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Tutup navigasi"
              style={{
                background: '#ffffff',
                border: '1px solid #64748B',
                borderRadius: '8px',
                width: '44px',
                height: '44px',
                display: 'grid',
                placeItems: 'center',
                color: '#072534',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <X size={18} />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleSidebar}
              aria-label="Tutup bilah navigasi"
              title="Ciutkan sidebar"
              className="corp-header-control"
              style={{
                background: '#F7FAFB',
                border: '1px solid #64748B',
                borderRadius: '8px',
                width: '40px',
                height: '40px',
                display: 'grid',
                placeItems: 'center',
                color: '#072534',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <PanelLeftClose size={16} />
            </button>
          )}
        </div>

        {/* Quick Command Trigger + Workspace Switcher */}
        <div
          className="sidebar-stagger"
          style={{
            padding: '0.85rem 0.95rem',
            borderBottom: '1px solid #D8E4EA',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.7rem',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => {
              setCmdQuery('');
              setCmdIdx(0);
              setCmdOpen(true);
            }}
            className="arch-cmd-trigger"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', color: '#334155' }}>
              <Search size={14} strokeWidth={2} color="#0E7480" />
              <span>Navigasi cepat...</span>
            </span>
            <kbd className="arch-kbd">Ctrl K</kbd>
          </button>

          {/* Identitas Peran Tunggal (Tanpa Konteks Ganda) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              padding: '0.25rem 0.15rem 0.05rem',
              fontFamily: 'var(--ent-mono)',
              fontSize: '0.65rem',
            }}
          >
            <span style={{ color: '#475569', fontWeight: 700 }}>
              {isSuperadminPrp ? 'STATUS OTORITAS' : isPimpinan ? 'PIMPINAN · HANYA LIHAT' : isSpiAuditor ? 'OTORITAS AUDIT' : 'UNIT KERJA'}
            </span>
            <strong style={{ fontWeight: 800, color: '#094E68', textAlign: 'right' }}>
              {isSuperadminPrp ? 'Admin' : isPimpinan ? (currentUser.shortName || 'Rektorat') : isSpiAuditor ? 'Unit SPI' : (currentUser.picCodes?.[0] || 'KPI Unit')}
            </strong>
          </div>
        </div>

        {/* Navigation Ledger */}
        <nav
          ref={navScrollRef}
          onMouseLeave={handleNavLeave}
          data-lenis-prevent
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            padding: '0.85rem 0.75rem',
            overflowY: 'auto',
          }}
        >
          {/* Hover Follower */}
          <div
            ref={hoverFollowerRef}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '0.75rem',
              right: '0.75rem',
              top: 0,
              height: '36px',
              borderRadius: '6px',
              background: '#EDF3F6',
              opacity: 0,
              pointerEvents: 'none',
              zIndex: 0,
            }}
          />

          {/* Sliding Active Prussian Petrol Bar */}
          <div
            ref={activeLaserRef}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '0.75rem',
              top: 0,
              width: '3px',
              height: '22px',
              background: '#094E68',
              borderRadius: '2px',
              opacity: 0,
              pointerEvents: 'none',
              zIndex: 3,
            }}
          />

          <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
            {/* 1. Struktur Navigasi Admin: Kelompok Menu KPI, Kelompok Menu Akun, Sesi */}
            {isSuperadminPrp && (
              <>
                <div className="sidebar-stagger nav-context-item">
                  <div className="corp-nav-section-label">
                    <span>KELOMPOK MENU KPI</span>
                    <span>[08]</span>
                  </div>

                  <button
                    type="button"
                    aria-expanded={prpTreeOpen}
                    aria-controls="prp-submenu-tree"
                    onMouseEnter={handleNavItemEnter}
                    data-nav-active={isPrpHubChildActive && !prpTreeOpen ? 'true' : undefined}
                    onClick={() => {
                      if (!isPrpHubChildActive) {
                        navigate('/internal/admin');
                        setPrpTreeOpen(true);
                      } else {
                        setPrpTreeOpen((prev) => !prev);
                      }
                    }}
                    className={`corp-parent-hub-btn ${isPrpHubChildActive ? 'hub-active' : ''}`}
                  >
                    <LayoutDashboard size={15} strokeWidth={1.9} />
                    <span style={{ flex: 1, textAlign: 'left' }}>KPI</span>
                    {telemetry.totalPending > 0 && !prpTreeOpen && (
                      <span className="corp-nav-counter">{telemetry.totalPending}</span>
                    )}
                    <span ref={prpChevronRef} style={{ display: 'inline-flex', color: '#475569' }}>
                      <ChevronDown size={14} />
                    </span>
                  </button>

                  <div id="prp-submenu-tree" ref={prpSubmenuRef} style={{ overflow: 'hidden' }}>
                    <div style={{ position: 'relative', marginLeft: '1.05rem', paddingLeft: '0.85rem', marginTop: '0.2rem' }}>
                      <div
                        ref={prpSpineRef}
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: '4px',
                          bottom: '4px',
                          width: '1.5px',
                          background: '#D8E4EA',
                        }}
                      />
                      <ul className="corp-nav-ul">
                        {prpSubItems.map((sub) => (
                          <li key={sub.id} className="prp-tree-item">
                            <Link
                              to={sub.to}
                              onClick={closeMobileSidebar}
                              onMouseEnter={handleNavItemEnter}
                              data-nav-active={sub.active ? 'true' : undefined}
                              aria-current={sub.active ? 'page' : undefined}
                              className={`corp-tree-row ${sub.active ? 'active' : ''}`}
                            >
                              <span className="corp-tree-idx">{sub.idx}</span>
                              <span style={{ flex: 1, minWidth: 0, lineHeight: 1.32, overflowWrap: 'break-word' }}>
                                {sub.label}
                              </span>
                              {sub.badge && <span className="corp-nav-counter">{sub.badge}</span>}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>

                <div className="sidebar-stagger nav-context-item">
                  <div className="corp-nav-section-label">
                    <span>KELOMPOK MENU AKUN</span>
                    <span>[03]</span>
                  </div>
                  <ul className="corp-nav-ul">
                    <li>
                      <Link
                        to="/internal/profile"
                        onClick={closeMobileSidebar}
                        onMouseEnter={handleNavItemEnter}
                        data-nav-active={isActivePrefix('/internal/profile') ? 'true' : undefined}
                        aria-current={isActivePrefix('/internal/profile') ? 'page' : undefined}
                        className={`corp-nav-item ${isActivePrefix('/internal/profile') ? 'active' : ''}`}
                      >
                        <UserCircle size={15} strokeWidth={1.85} className="corp-item-icon" />
                        <span>Profil Admin</span>
                      </Link>
                    </li>
                    <li>
                      <Link
                        to="/internal/team"
                        onClick={closeMobileSidebar}
                        onMouseEnter={handleNavItemEnter}
                        data-nav-active={isActivePrefix('/internal/team') ? 'true' : undefined}
                        aria-current={isActivePrefix('/internal/team') ? 'page' : undefined}
                        className={`corp-nav-item ${isActivePrefix('/internal/team') ? 'active' : ''}`}
                      >
                        <Building2 size={15} strokeWidth={1.85} className="corp-item-icon" />
                        <span>Manajemen Organisasi Unit</span>
                      </Link>
                    </li>
                    <li>
                      <Link
                        to="/internal/users"
                        onClick={closeMobileSidebar}
                        onMouseEnter={handleNavItemEnter}
                        data-nav-active={isActivePrefix('/internal/users') ? 'true' : undefined}
                        aria-current={isActivePrefix('/internal/users') ? 'page' : undefined}
                        className={`corp-nav-item ${isActivePrefix('/internal/users') ? 'active' : ''}`}
                      >
                        <Users size={15} strokeWidth={1.85} className="corp-item-icon" />
                        <span>Manajemen Pengguna</span>
                      </Link>
                    </li>
                  </ul>
                </div>

                <div className="sidebar-stagger nav-context-item">
                  <div className="corp-nav-section-label">
                    <span>SESI</span>
                    <span>[TERISOLASI]</span>
                  </div>
                  <div
                    style={{
                      padding: '0.5rem 0.68rem',
                      borderRadius: '6px',
                      background: '#FFFFFF',
                      border: '1px solid #D8E4EA',
                      fontSize: '0.72rem',
                      color: '#334155',
                      lineHeight: 1.45,
                    }}
                  >
                    <strong style={{ display: 'block', color: '#072534', fontSize: '0.74rem' }}>
                      Sesi Aktif: Admin
                    </strong>
                    <span>Tab terisolasi mandiri (multi-akun aman).</span>
                  </div>
                </div>
              </>
            )}

            {/* 2. Struktur Navigasi Khusus Akun Pimpinan / Rektorat (Dashboard Eksekutif, Profil, & Buku Panduan) */}
            {isPimpinan && (
              <div className="sidebar-stagger nav-context-item">
                <div className="corp-nav-section-label">
                  <span>MENU PIMPINAN</span>
                  <span>[03]</span>
                </div>
                <ul className="corp-nav-ul">
                  <li>
                    <Link
                      to="/internal/executive"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={
                        isActivePrefix('/internal/executive') || isExactPath('/internal') ? 'true' : undefined
                      }
                      aria-current={
                        isActivePrefix('/internal/executive') || isExactPath('/internal') ? 'page' : undefined
                      }
                      className={`corp-nav-item ${
                        isActivePrefix('/internal/executive') || isExactPath('/internal') ? 'active' : ''
                      }`}
                    >
                      <LayoutDashboard size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Dashboard Eksekutif KPI</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/profile"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/profile') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/profile') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/profile') ? 'active' : ''}`}
                    >
                      <UserCircle size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Profil Pimpinan</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/guide"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/guide') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/guide') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/guide') ? 'active' : ''}`}
                    >
                      <BookOpen size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Buku Panduan</span>
                    </Link>
                  </li>
                </ul>
              </div>
            )}

            {/* 3. Struktur Navigasi Khusus Akun SPI (4 Menu Utama Terurut) */}
            {isSpiAuditor && (
              <div className="sidebar-stagger nav-context-item">
                <div className="corp-nav-section-label">
                  <span>MENU AKUN SPI</span>
                  <span>[04]</span>
                </div>
                <ul className="corp-nav-ul">
                  <li>
                    <Link
                      to="/internal/spi-rekap"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={
                        isActivePrefix('/internal/spi-rekap') || isExactPath('/internal') ? 'true' : undefined
                      }
                      aria-current={
                        isActivePrefix('/internal/spi-rekap') || isExactPath('/internal') ? 'page' : undefined
                      }
                      className={`corp-nav-item ${
                        isActivePrefix('/internal/spi-rekap') || isExactPath('/internal') ? 'active' : ''
                      }`}
                      style={{ alignItems: 'flex-start' }}
                    >
                      <ShieldCheck size={15} strokeWidth={1.85} className="corp-item-icon" style={{ marginTop: '2px' }} />
                      <span style={{ lineHeight: 1.35 }}>
                        Dashboard Rekapitulasi Capaian &amp; Eviden Seluruh Unit
                      </span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/spi-kpi"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/spi-kpi') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/spi-kpi') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/spi-kpi') ? 'active' : ''}`}
                    >
                      <PenLine size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Input Mandiri KPI SPI</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/profile"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/profile') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/profile') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/profile') ? 'active' : ''}`}
                    >
                      <UserCircle size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Profil Unit</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/guide"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/guide') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/guide') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/guide') ? 'active' : ''}`}
                    >
                      <BookOpen size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Buku Panduan</span>
                    </Link>
                  </li>
                </ul>
              </div>
            )}

            {/* 4. Struktur Navigasi Standar Akun Unit Kerja (4 Menu Utama Terurut) */}
            {!isSuperadminPrp && !isSpiAuditor && !isPimpinan && (
              <div className="sidebar-stagger nav-context-item">
                <div className="corp-nav-section-label">
                  <span>MENU UNIT KERJA</span>
                  <span>[04]</span>
                </div>
                <ul className="corp-nav-ul">
                  <li>
                    <Link
                      to="/internal/dashboard"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={
                        isActivePrefix('/internal/dashboard') || isExactPath('/internal') ? 'true' : undefined
                      }
                      aria-current={
                        isActivePrefix('/internal/dashboard') || isExactPath('/internal') ? 'page' : undefined
                      }
                      className={`corp-nav-item ${
                        isActivePrefix('/internal/dashboard') || isExactPath('/internal') ? 'active' : ''
                      }`}
                    >
                      <LayoutDashboard size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Dashboard KPI Unit</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/kpi"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/kpi') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/kpi') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/kpi') ? 'active' : ''}`}
                    >
                      <PenLine size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Inputan KPI</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/profile"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/profile') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/profile') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/profile') ? 'active' : ''}`}
                    >
                      <UserCircle size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Profil Unit</span>
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/internal/guide"
                      onClick={closeMobileSidebar}
                      onMouseEnter={handleNavItemEnter}
                      data-nav-active={isActivePrefix('/internal/guide') ? 'true' : undefined}
                      aria-current={isActivePrefix('/internal/guide') ? 'page' : undefined}
                      className={`corp-nav-item ${isActivePrefix('/internal/guide') ? 'active' : ''}`}
                    >
                      <BookOpen size={15} strokeWidth={1.85} className="corp-item-icon" />
                      <span>Buku Panduan</span>
                    </Link>
                  </li>
                </ul>
              </div>
            )}
          </div>
        </nav>

        {/* Sidebar Footer */}
        <div
          style={{
            paddingTop: '0.75rem',
            paddingRight: '0.85rem',
            paddingBottom: 'max(0.75rem, calc(0.65rem + env(safe-area-inset-bottom, 0px)))',
            paddingLeft: 'max(0.85rem, env(safe-area-inset-left, 0px))',
            borderTop: '1px solid #D8E4EA',
            background: '#ffffff',
            display: 'grid',
            gridTemplateColumns: '1fr auto',
            gap: '0.5rem',
            flexShrink: 0,
          }}
        >
          <Link to="/" className="corp-footer-link">
            <span>Portal Publik</span>
            <ArrowUpRight size={14} />
          </Link>

          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            aria-busy={loggingOut}
            title="Keluar Sesi"
            className="corp-logout-btn"
            style={{ opacity: loggingOut ? 0.78 : 1, cursor: loggingOut ? 'wait' : 'pointer' }}
          >
            {loggingOut
              ? <Loader2 size={14} className="corp-spin-icon" aria-hidden="true" />
              : <LogOut size={14} aria-hidden="true" />}
            <span>{loggingOut ? 'Keluar...' : 'Keluar'}</span>
          </button>
        </div>
      </aside>

      <main
        id="internal-main-content"
        tabIndex={-1}
        style={{
          flex: 1,
          height: '100dvh',
          minWidth: 0,
          maxWidth: '100%',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          zIndex: 'auto',
          overflow: 'hidden',
          background: '#ffffff',
        }}
      >
        {/* Top Header (60px + Safe-Area Notch, Solid Clean Surface) */}
        <header
          className="header-stagger"
          style={{
            position: 'relative',
            height: 'calc(60px + env(safe-area-inset-top, 0px))',
            flexShrink: 0,
            background: '#ffffff',
            paddingTop: 'env(safe-area-inset-top, 0px)',
            paddingLeft: 'max(clamp(0.65rem, 2.5vw, 2.25rem), env(safe-area-inset-left, 0px))',
            paddingRight: 'max(clamp(0.65rem, 2.5vw, 2.25rem), env(safe-area-inset-right, 0px))',
            borderBottom: '1px solid #D8E4EA',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: windowWidth <= 420 ? '0.35rem' : '0.75rem',
            zIndex: 30,
          }}
        >
          {/* Left: Hamburger + Breadcrumb */}
          <div style={{ display: 'flex', alignItems: 'center', gap: windowWidth <= 420 ? '0.42rem' : '0.65rem', minWidth: 0, flex: '1 1 0' }}>
            <button
              type="button"
              onClick={handleToggleSidebar}
              aria-label={isMobile ? 'Buka navigasi' : (desktopSidebarOpen ? 'Tutup bilah navigasi' : 'Buka bilah navigasi')}
              aria-expanded={isMobile ? sidebarOpen : desktopSidebarOpen}
              title={isMobile ? 'Buka menu navigasi' : (desktopSidebarOpen ? 'Tutup sidebar (lebih luas)' : 'Buka sidebar navigasi')}
              style={{
                background: !isMobile && !desktopSidebarOpen ? '#094E68' : '#F7FAFB',
                border: `1px solid ${!isMobile && !desktopSidebarOpen ? '#094E68' : '#64748B'}`,
                borderRadius: '8px',
                minWidth: '44px',
                minHeight: '44px',
                padding: isMobile || !desktopSidebarOpen ? '0 0.68rem' : '0',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.4rem',
                color: !isMobile && !desktopSidebarOpen ? '#ffffff' : '#072534',
                cursor: 'pointer',
                flexShrink: 0,
                fontSize: '0.72rem',
                fontWeight: 700,
                transition: 'all 0.2s ease',
              }}
            >
              {isMobile ? (
                <>
                  <Menu size={18} />
                  <span>Menu</span>
                </>
              ) : desktopSidebarOpen ? (
                <PanelLeftClose size={17} />
              ) : (
                <>
                  <PanelLeftOpen size={17} />
                  <span>Menu</span>
                </>
              )}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, overflow: 'hidden', flex: '1 1 0' }}>
              {windowWidth > 380 && (
                <>
                  <strong
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.68rem',
                      fontWeight: 800,
                      color: '#094E68',
                      letterSpacing: '0.06em',
                      flexShrink: 0,
                    }}
                  >
                    {breadcrumb.code}
                  </strong>
                  <span aria-hidden="true" style={{ color: '#94A3B8', fontWeight: 700, flexShrink: 0 }}>·</span>
                </>
              )}
              {(windowWidth > 1240 || (!isMobile && !desktopSidebarOpen && windowWidth > 860)) && (
                <>
                  <span style={{ fontSize: '0.78rem', color: '#475569', fontWeight: 500, whiteSpace: 'nowrap' }}>
                    {breadcrumb.group}
                  </span>
                  <ChevronRight size={14} color="#475569" style={{ flexShrink: 0 }} />
                </>
              )}
              <span
                style={{
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: '#072534',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  letterSpacing: '-0.01em',
                }}
              >
                {breadcrumb.current}
              </span>
            </div>
          </div>

          {/* Right: Realtime Status + Broadcast Button + Activity Bell + User Session Identity */}
          <div style={{ display: 'flex', alignItems: 'center', gap: windowWidth <= 420 ? '0.32rem' : '0.55rem', flexShrink: 0 }}>
            {(windowWidth > 1120 || (!isMobile && !desktopSidebarOpen && windowWidth > 860)) && (
              <strong
                title={
                  rtStatus.mode === 'server-sse'
                    ? 'Terhubung ke Server Realtime SQLite WAL (SSE Aktif).'
                    : rtStatus.mode === 'server-digest'
                      ? 'Sinkronisasi server aktif.'
                      : 'Mode penyimpanan lokal browser.'
                }
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.66rem',
                  fontWeight: 800,
                  letterSpacing: '0.05em',
                  color: rtStatus.mode === 'server-sse' || rtStatus.mode === 'server-digest' ? '#166534' : '#094E68',
                  whiteSpace: 'nowrap',
                }}
              >
                {rtStatus.mode === 'server-sse'
                  ? 'SSE Aktif'
                  : rtStatus.mode === 'server-digest'
                    ? 'Sync Server'
                    : 'Mode Lokal'}
              </strong>
            )}

            <button
              type="button"
              data-open-pwa-modal="true"
              className="corp-header-control"
              onClick={() => {
                setPwaNotice('');
                setPwaModalOpen(true);
              }}
              aria-label="Install Aplikasi HP dan Pengaturan Notifikasi"
              title="Install Aplikasi di Android/iPhone & Pengaturan Notifikasi Layar HP"
              style={{
                minHeight: isMobile ? '44px' : '38px',
                minWidth: isMobile ? '44px' : 'auto',
                padding: isMobile && windowWidth <= 600 ? '0 0.65rem' : '0 0.75rem',
                borderRadius: '6px',
                background: '#FFFFFF',
                border: '1px solid #64748B',
                color: '#072534',
                fontSize: '0.73rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.38rem',
              }}
            >
              <Smartphone size={14} />
              {windowWidth > 900 && (
                <span>
                  {pwaState.standalone ? 'Pengaturan Notif HP' : 'Install & Notif HP'}
                </span>
              )}
            </button>

            {isSuperadminPrp && (
              <button
                type="button"
                className="corp-header-control"
                onClick={() => setBroadcastModalOpen(true)}
                aria-label="Kirim Siaran Instruksi Realtime"
                style={{
                  minHeight: isMobile ? '44px' : '38px',
                  padding: windowWidth <= 680 ? '0 0.65rem' : '0 0.85rem',
                  borderRadius: '8px',
                  background: '#094E68',
                  border: '1px solid #094E68',
                  color: '#FFFFFF',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                }}
              >
                <Radio size={14} />
                {windowWidth > 640 && <span>Siaran Realtime</span>}
              </button>
            )}

            {!isPimpinan && (
            <div ref={notifRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="corp-header-control"
                aria-label={`Notifikasi sistem (${unreadNotifCount} belum dibaca)`}
                aria-expanded={notifOpen}
                aria-haspopup="dialog"
                onClick={() => setNotifOpen((prev) => !prev)}
                style={{
                  position: 'relative',
                  minWidth: isMobile ? '44px' : '38px',
                  minHeight: isMobile ? '44px' : '38px',
                  borderRadius: '8px',
                  background: notifOpen ? '#EDF3F6' : '#ffffff',
                  border: '1px solid #64748B',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  transition: 'border-color 0.18s ease, background-color 0.18s ease',
                }}
              >
                <Bell size={16} color="#072534" />
                {unreadNotifCount > 0 && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: '-4px',
                      right: '-4px',
                      minWidth: '17px',
                      height: '17px',
                      padding: '0 4px',
                      borderRadius: '999px',
                      background: '#991B1B',
                      color: '#FFFFFF',
                      fontSize: '0.6rem',
                      fontWeight: 800,
                      fontFamily: 'var(--ent-mono)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      border: '2px solid #FFFFFF',
                    }}
                  >
                    {unreadNotifCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  role="dialog"
                  aria-label="Pusat Notifikasi Sistem KPI"
                  data-lenis-prevent
                  style={{
                    position: windowWidth <= 640 ? 'fixed' : 'absolute',
                    top: windowWidth <= 640 ? 'calc(64px + env(safe-area-inset-top, 0px))' : 'calc(100% + 8px)',
                    left: windowWidth <= 640 ? 'max(0.65rem, env(safe-area-inset-left, 0px))' : 'auto',
                    right: windowWidth <= 640 ? 'max(0.65rem, env(safe-area-inset-right, 0px))' : 0,
                    width: windowWidth <= 640 ? 'auto' : 'min(420px, calc(100vw - 1.5rem))',
                    maxHeight: windowWidth <= 640
                      ? 'calc(100dvh - 82px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))'
                      : '78dvh',
                    overflowY: 'auto',
                    background: '#ffffff',
                    border: '1px solid #094E68',
                    borderRadius: '8px',
                    boxShadow: '0 20px 44px -12px rgba(7, 37, 52, 0.22)',
                    padding: '0.95rem',
                    zIndex: 80,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                      paddingBottom: '0.6rem',
                      marginBottom: '0.65rem',
                      borderBottom: '1px solid #D8E4EA',
                    }}
                  >
                    <strong
                      style={{
                        fontSize: '0.74rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        fontFamily: 'var(--ent-mono)',
                        color: '#072534',
                      }}
                    >
                      NOTIFIKASI OTOMATIS KPI ({unreadNotifCount} BARU)
                    </strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                      {unreadNotifCount > 0 && (
                        <button
                          type="button"
                          onClick={() => markAllNotificationsRead(currentUser)}
                          style={{
                            border: '1px solid #64748B',
                            background: '#F7FAFB',
                            color: '#094E68',
                            borderRadius: '5px',
                            minHeight: '44px',
                            padding: '6px 10px',
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                          }}
                        >
                          <CheckCircle2 size={13} />
                          <span>Tandai Semua Dibaca</span>
                        </button>
                      )}
                      {isSuperadminPrp && (
                        <span className="ent-badge ent-badge-info">{telemetry.totalPending} ANTREAN</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        aria-label="Tutup panel notifikasi"
                        style={{
                          width: '44px',
                          height: '44px',
                          borderRadius: '6px',
                          border: '1px solid #64748B',
                          background: '#FFFFFF',
                          color: '#072534',
                          display: 'inline-grid',
                          placeItems: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  </div>

                  {isSuperadminPrp && (
                    <div style={{ display: 'grid', gap: '0.45rem', marginBottom: '0.65rem' }}>
                      <Link
                        to="/internal/admin/governance?tab=submissions"
                        onClick={() => setNotifOpen(false)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          minHeight: '44px',
                          padding: '0.55rem 0.75rem',
                          borderRadius: '8px',
                          background: '#F7FAFB',
                          border: '1px solid #64748B',
                          textDecoration: 'none',
                          color: '#094E68',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                        }}
                      >
                        <span>
                          {telemetry.kpiPending} pengajuan KPI unit menunggu review Admin
                        </span>
                        <ArrowUpRight size={14} />
                      </Link>
                      <Link
                        to="/internal/admin/governance?tab=notifications"
                        onClick={() => setNotifOpen(false)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          minHeight: '44px',
                          padding: '0.5rem 0.75rem',
                          borderRadius: '8px',
                          background: '#FFFFFF',
                          border: '1px solid #64748B',
                          textDecoration: 'none',
                          color: '#072534',
                          fontSize: '0.74rem',
                          fontWeight: 700,
                        }}
                      >
                        <span>Buka Panel Notifikasi Global (Riwayat Terpusat)</span>
                        <ArrowUpRight size={14} />
                      </Link>
                    </div>
                  )}

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.75rem' }}>
                    {userNotifications.length > 0 ? (
                      <>
                      {userNotifications.slice(0, notifPopoverLimit).map((notif) => {
                        const kindLabel = {
                          REVISION: 'CATATAN REVISI EVIDEN',
                          BROADCAST: 'SIARAN ADMIN',
                          BROADCAST_ACK: 'KONFIRMASI SIARAN',
                          STRUCTURE_SYNC: 'SINKRONISASI TABEL',
                          TABLE_SYNC: 'SINKRONISASI TABEL',
                          WORKFLOW: 'ALUR PENGAJUAN',
                          PERIOD_STATUS: 'STATUS PERIODE',
                          SUBMISSION_STATUS: 'PENGAJUAN & PENGESAHAN',
                        }[notif.kind] || 'INFO SISTEM';
                        const isRev = notif.kind === 'REVISION';
                        const mailRecord = notif.emailAuditId ? emailOutboxById.get(notif.emailAuditId) : null;
                        const isEmailGateway =
                          notif.emailStatus === 'TERKIRIM_GATEWAY'
                          || notif.emailStatus === 'SENT_VIA_GATEWAY'
                          || mailRecord?.status === 'TERKIRIM_GATEWAY'
                          || mailRecord?.status === 'SENT_VIA_GATEWAY';
                        const linkedBroadcastId = notif.meta?.broadcastId || '';
                        const linkedBroadcast = linkedBroadcastId ? activeBroadcastById.get(linkedBroadcastId) : null;
                        const needsBroadcastAck = Boolean(
                          linkedBroadcast
                          && currentUser?.email
                          && !isSuperadminPrp
                          && !(Array.isArray(linkedBroadcast.acknowledgements)
                            && linkedBroadcast.acknowledgements.some(
                              (a) => String(a?.email || '').trim().toLowerCase() === currentUser.email.toLowerCase(),
                            )),
                        );
                        return (
                          <div
                            key={notif.id}
                            style={{
                              width: '100%',
                              borderRadius: '6px',
                              border: `1px solid ${!notif.isRead ? (isRev ? '#B45309' : '#094E68') : '#64748B'}`,
                              borderLeft: `3.5px solid ${isRev ? '#B45309' : !notif.isRead ? '#094E68' : '#64748B'}`,
                              background: !notif.isRead ? (isRev ? '#FFFBEB' : '#F0F7FA') : '#FFFFFF',
                              overflow: 'hidden',
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                markNotificationRead(notif.id, currentUser?.email);
                                if (needsBroadcastAck && linkedBroadcastId) {
                                  acknowledgeRealtimeBroadcast(linkedBroadcastId, currentUser)
                                    .then(() => setBroadcastTick((v) => v + 1))
                                    .catch(() => undefined);
                                }
                                setNotifOpen(false);
                                const rawUrl = notif.actionUrl || '/internal';
                                const [pathnamePart, hashPart] = rawUrl.split('#');
                                navigate(pathnamePart || '/internal');
                                if (hashPart) {
                                  window.setTimeout(() => {
                                    const targetEl = document.getElementById(hashPart);
                                    if (targetEl) {
                                      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    }
                                  }, 220);
                                }
                              }}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                padding: '0.6rem 0.7rem',
                                border: 'none',
                                background: 'transparent',
                                cursor: 'pointer',
                                display: 'grid',
                                gap: '0.25rem',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                                <strong
                                  style={{
                                    fontFamily: 'var(--ent-mono)',
                                    fontSize: '0.62rem',
                                    fontWeight: 800,
                                    color: isRev ? '#92400E' : '#094E68',
                                  }}
                                >
                                  {kindLabel}
                                </strong>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                                  {notif.emailAuditId && (
                                    <strong
                                      style={{
                                        fontSize: '0.6rem',
                                        fontWeight: 800,
                                        color: isEmailGateway ? '#166534' : '#094E68',
                                      }}
                                    >
                                      {isEmailGateway ? 'Email Gateway' : 'Outbox Tercatat'}
                                    </strong>
                                  )}
                                  {!notif.isRead && (
                                    <strong
                                      style={{
                                        fontSize: '0.6rem',
                                        fontWeight: 800,
                                        fontFamily: 'var(--ent-mono)',
                                        color: '#B91C1C',
                                      }}
                                    >
                                      BARU
                                    </strong>
                                  )}
                                </div>
                              </div>
                              <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#072534', lineHeight: 1.35 }}>
                                {notif.title}
                              </div>
                              <div style={{ fontSize: '0.71rem', color: '#334155', lineHeight: 1.45 }}>
                                {notif.message}
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.15rem', fontSize: '0.64rem', color: '#475569' }}>
                                <span>{new Date(notif.createdAt).toLocaleString('id-ID')}</span>
                                <span style={{ fontWeight: 700, color: '#094E68', display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                                  {notif.actionLabel || 'Buka Tujuan'} <ArrowUpRight size={11} />
                                </span>
                              </div>
                            </button>
                            {needsBroadcastAck && (
                              <div style={{ padding: '0 0.7rem 0.55rem', display: 'flex', justifyContent: 'flex-end' }}>
                                <button
                                  type="button"
                                  onClick={() => handleAcknowledgeBroadcastItem(notif, linkedBroadcastId)}
                                  style={{
                                    minHeight: '34px',
                                    padding: '0.25rem 0.65rem',
                                    borderRadius: '6px',
                                    border: '1px solid #094E68',
                                    background: '#094E68',
                                    color: '#FFFFFF',
                                    fontSize: '0.68rem',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.3rem',
                                  }}
                                >
                                  <CheckCircle2 size={12} />
                                  <span>Konfirmasi Dibaca</span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {userNotifications.length > notifPopoverLimit && (
                        <button
                          type="button"
                          onClick={() => setNotifPopoverLimit((prev) => prev + 25)}
                          style={{
                            width: '100%',
                            minHeight: '40px',
                            padding: '0.45rem 0.7rem',
                            borderRadius: '6px',
                            border: '1px solid #B8CAD4',
                            background: '#F7FAFB',
                            color: '#094E68',
                            fontSize: '0.73rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Tampilkan Lebih Banyak ({userNotifications.length - notifPopoverLimit} notifikasi lainnya)
                        </button>
                      )}
                      </>
                    ) : (
                      <div style={{ padding: '0.75rem 0.25rem', color: '#475569', fontSize: '0.75rem', textAlign: 'center', background: '#F7FAFB', borderRadius: '6px', border: '1px dashed #CBD5E1' }}>
                        Belum ada notifikasi pembaruan atau revisi untuk akun Anda.
                      </div>
                    )}
                  </div>

                  {isSuperadminPrp && telemetry.recentAudit.length > 0 && (
                    <div style={{ borderTop: '1px solid #D8E4EA', paddingTop: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <strong style={{ fontSize: '0.65rem', fontFamily: 'var(--ent-mono)', color: '#475569', textTransform: 'uppercase' }}>
                        LOG AUDIT TERAKHIR
                      </strong>
                      {telemetry.recentAudit.slice(0, 3).map((item) => (
                        <div
                          key={item.id}
                          style={{
                            padding: '0.45rem 0.6rem',
                            border: '1px solid #CBD5E1',
                            background: '#F7FAFB',
                            borderRadius: '6px',
                            fontSize: '0.69rem',
                          }}
                        >
                          <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: '#072534' }}>
                            {item.action}
                          </div>
                          <div style={{ color: '#334155', fontSize: '0.68rem', marginTop: '1px' }}>{item.detail}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            )}

            {/* User Session Identity (Status Murni Admin / Pimpinan / SPI / Unit) */}
            <Link
              to="/internal/profile"
              aria-label={`Profil pengguna ${isSuperadminPrp ? 'Admin' : currentUser.name}`}
              className="corp-profile-chip"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.55rem',
                minWidth: isMobile ? '44px' : 'auto',
                minHeight: isMobile ? '44px' : '38px',
                padding: isMobile && windowWidth <= 600 ? '0 0.55rem' : '0 0.7rem 0 0.4rem',
                justifyContent: 'center',
                borderRadius: '8px',
                background: '#ffffff',
                border: '1px solid #64748B',
                textDecoration: 'none',
                transition: 'border-color 0.18s ease, background-color 0.18s ease',
              }}
            >
              <div
                style={{
                  minWidth: '32px',
                  height: '26px',
                  padding: '0 0.34rem',
                  borderRadius: '5px',
                  background: '#094E68',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '0.58rem',
                  letterSpacing: '0.02em',
                  fontFamily: 'var(--ent-mono)',
                  flexShrink: 0,
                }}
              >
                {isSuperadminPrp ? 'ADM' : currentUser.avatar}
              </div>
              <span
                style={{
                  display: windowWidth <= 600 ? 'none' : 'inline-flex',
                  alignItems: 'center',
                  gap: '0.38rem',
                  fontWeight: 700,
                  fontSize: '0.76rem',
                  color: '#072534',
                }}
              >
                <span>{isSuperadminPrp ? 'Admin' : (windowWidth <= 1180 ? (currentUser.shortName || currentUser.name) : currentUser.name)}</span>
                {windowWidth > 1180 && !isSuperadminPrp && (
                  <>
                    <span aria-hidden="true" style={{ color: '#64748B', fontWeight: 700 }}>·</span>
                    <strong
                      style={{
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.64rem',
                        fontWeight: 800,
                        color: '#094E68',
                        letterSpacing: '0.04em',
                      }}
                    >
                      {isSuperadminPrp ? 'Admin' : isPimpinan ? (currentUser.shortName || 'Pimpinan') : isSpiAuditor ? 'SPI' : (currentUser.picCodes?.[0] || 'Unit')}
                    </strong>
                  </>
                )}
              </span>
            </Link>
          </div>

          {/* Route Sweep + Scroll Progress Hairline */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: -1,
              height: '2px',
              pointerEvents: 'none',
              overflow: 'hidden',
            }}
          >
            <div
              ref={scrollProgressRef}
              style={{
                position: 'absolute',
                inset: 0,
                background: '#0E7480',
                transformOrigin: 'left center',
                transform: 'scaleX(0)',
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
        </header>

        {/* Scrollable Pure White Canvas */}
        <div
          className="internal-main-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            width: '100%',
            maxWidth: '100%',
            height: 'auto',
            overflowY: 'auto',
            overflowX: 'hidden',
            paddingTop: 'clamp(0.8rem, 2vw, 2.25rem)',
            paddingLeft: 'max(clamp(0.75rem, 2vw, 2.25rem), env(safe-area-inset-left, 0px))',
            paddingRight: 'max(clamp(0.75rem, 2vw, 2.25rem), env(safe-area-inset-right, 0px))',
            paddingBottom: 'calc(clamp(1.2rem, 2.5vw, 2.25rem) + env(safe-area-inset-bottom, 0px))',
            overscrollBehavior: 'contain',
            background: '#ffffff',
          }}
          ref={scrollWrapperRef}
        >
          <div ref={scrollContentRef} style={{ maxWidth: '1640px', margin: '0 auto', width: '100%', minWidth: 0 }}>
            {currentUser && pwaState.notificationPermission !== 'unsupported' && (pwaState.notificationPermission !== 'granted' || !pwaState.osNotifEnabled) && (
              <div
                role="region"
                aria-label="Status wajib notifikasi sistem HP"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.75rem 1rem',
                  borderRadius: '8px',
                  background: pwaState.notificationPermission === 'denied' ? '#FEF2F2' : '#EDF3F6',
                  border: pwaState.notificationPermission === 'denied' ? '1px solid #FCA5A5' : '1px solid #0E7480',
                  color: '#072534',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                  <strong style={{ display: 'block', fontSize: '0.8rem', fontFamily: 'Outfit, sans-serif', color: pwaState.notificationPermission === 'denied' ? '#7F1D1D' : '#094E68' }}>
                    {pwaState.platform === 'ios' && !pwaState.standalone
                      ? 'Aktifkan Mode Aplikasi iPhone agar Notifikasi Layar HP Menyala'
                      : pwaState.notificationPermission === 'denied'
                        ? 'Izin Notifikasi HP Sedang Diblokir Browser'
                        : 'Wajib Aktifkan Notifikasi Layar Kunci & Bilah Status HP'}
                  </strong>
                  <span style={{ fontSize: '0.73rem', color: '#334155', lineHeight: 1.45, display: 'block', marginTop: '0.15rem' }}>
                    {pwaState.platform === 'ios' && !pwaState.standalone
                      ? 'Di Safari iPhone: ketuk ikon Bagikan (Share) lalu pilih "Tambah ke Layar Utama" (Add to Home Screen), buka dari ikon app, lalu aktifkan notifikasi.'
                      : pwaState.notificationPermission === 'denied'
                        ? 'Buka Ikon Gembok / Pengaturan Situs pada browser HP Anda lalu ubah Notifikasi ke "Izinkan" agar catatan revisi & instruksi Admin otomatis masuk ke layar HP.'
                        : 'Tekan tombol di kanan satu kali agar setiap catatan revisi eviden, pengesahan, dan siaran Admin langsung berbunyi di layar HP Anda.'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {!(pwaState.platform === 'ios' && !pwaState.standalone) && pwaState.notificationPermission !== 'denied' && (
                    <button
                      type="button"
                      onClick={async () => {
                        const perm = await requestOsNotificationPermission();
                        if (perm === 'granted') {
                          setOsNotificationEnabledByUser(true);
                          await dispatchOsNotification({
                            id: `auto-notif-on-${Date.now()}`,
                            title: 'Notifikasi HP PERFORMA ITPLN Aktif',
                            body: 'Perangkat Anda kini menerima pembaruan KPI, catatan revisi, dan siaran Admin secara realtime.',
                            priority: 'IMPORTANT',
                            url: '/internal',
                            force: true,
                          });
                        } else {
                          setPwaNotice('Izin notifikasi belum diberikan oleh peramban perangkat Anda.');
                          setPwaModalOpen(true);
                        }
                      }}
                      className="ent-btn ent-btn-primary"
                      style={{ minHeight: '44px' }}
                    >
                      <Bell size={14} />
                      <span>Aktifkan Notif HP</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPwaNotice('');
                      setPwaModalOpen(true);
                    }}
                    className="ent-btn"
                    style={{ minHeight: '44px' }}
                  >
                    <Smartphone size={14} />
                    <span>Panduan HP</span>
                  </button>
                </div>
              </div>
            )}

            {concurrentSessionAlert && (
              <div
                role="alert"
                aria-live="assertive"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.85rem 1rem',
                  borderRadius: '8px',
                  background: '#FFFBEB',
                  border: '1px solid #D97706',
                  borderLeft: '4px solid #B45309',
                  color: '#072534',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.85rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.2rem', flexWrap: 'wrap' }}>
                    <AlertTriangle size={16} color="#92400E" />
                    <strong style={{ fontSize: '0.82rem', fontFamily: 'Outfit, sans-serif', color: '#78350F' }}>
                      Peringatan Sesi Ganda Realtime: Akun Aktif di Sesi Lain
                    </strong>
                    <span aria-hidden="true" style={{ color: '#92400E', fontWeight: 700 }}>·</span>
                    <strong
                      style={{
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.68rem',
                        fontWeight: 800,
                        color: '#92400E',
                        letterSpacing: '0.04em',
                      }}
                    >
                      {concurrentSessionAlert.activeCount || 2} SESI AKTIF
                    </strong>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.75rem', color: '#334155', lineHeight: 1.5 }}>
                    {concurrentSessionAlert.message || concurrentSessionAlert.reason || `Akun ${currentUser.email} terdeteksi sedang login bersamaan pada tab atau perangkat lain.`}
                    {' '}Jika bukan Anda, segera akhiri sesi lain di bawah ini.
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={revokingOtherSessions}
                    onClick={async () => {
                      if (revokingOtherSessions) return;
                      setRevokingOtherSessions(true);
                      setSessionActionFeedback('');
                      setSessionActionIsError(false);
                      try {
                        const res = await revokeOtherSessions();
                        if (!res?.ok) {
                          setSessionActionIsError(true);
                          setSessionActionFeedback(res?.error || 'Gagal memutus sesi lain. Silakan coba kembali.');
                        } else {
                          const count = Number(res.revokedCount ?? res.revokedServerCount ?? 0);
                          setSessionActionIsError(false);
                          setSessionActionFeedback(
                            count > 0
                              ? `${count} sesi lain untuk akun ${currentUser.email} berhasil diakhiri secara realtime.`
                              : 'Tidak ada sesi lain yang tersisa; status sesi akun Anda telah disinkronkan.',
                          );
                        }
                      } finally {
                        setRevokingOtherSessions(false);
                      }
                    }}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.85rem',
                      borderRadius: '6px',
                      border: '1px solid #92400E',
                      background: '#92400E',
                      color: '#FFFFFF',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: revokingOtherSessions ? 'wait' : 'pointer',
                      opacity: revokingOtherSessions ? 0.72 : 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                    }}
                  >
                    <LogOut size={14} />
                    <span>{revokingOtherSessions ? 'Memutus Sesi Lain...' : 'Akhiri Sesi Lain'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={dismissConcurrentAlert}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.8rem',
                      borderRadius: '6px',
                      border: '1px solid #64748B',
                      background: '#FFFFFF',
                      color: '#072534',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.38rem',
                    }}
                  >
                    <X size={14} />
                    <span>Tutup Peringatan</span>
                  </button>
                </div>
              </div>
            )}

            {sessionActionFeedback && (
              <div
                role={sessionActionIsError ? 'alert' : 'status'}
                aria-live="polite"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.7rem 0.95rem',
                  borderRadius: '8px',
                  background: sessionActionIsError ? '#FEF2F2' : '#F0FDF4',
                  border: `1px solid ${sessionActionIsError ? '#B91C1C' : '#166534'}`,
                  color: sessionActionIsError ? '#991B1B' : '#14532D',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                  flexWrap: 'wrap',
                  fontSize: '0.76rem',
                  fontWeight: 600,
                }}
              >
                <span>{sessionActionFeedback}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSessionActionFeedback('');
                    setSessionActionIsError(false);
                  }}
                  style={{
                    minHeight: '44px',
                    minWidth: '44px',
                    padding: '0 0.65rem',
                    borderRadius: '6px',
                    border: `1px solid ${sessionActionIsError ? '#B91C1C' : '#166534'}`,
                    background: '#FFFFFF',
                    color: sessionActionIsError ? '#991B1B' : '#14532D',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <X size={14} />
                  <span>Tutup</span>
                </button>
              </div>
            )}

            <ErrorBoundary resetKey={`${location.pathname}${location.search}`}>
              <Outlet />
            </ErrorBoundary>
          </div>
        </div>
      </main>

      <NotificationCornerPopups
        items={cornerPopups}
        onDismiss={dismissCornerPopup}
        onOpen={handleOpenCornerPopup}
        onAcknowledge={handleAcknowledgeBroadcastItem}
      />

      <BroadcastComposerModal open={broadcastModalOpen} onClose={handleCloseBroadcastModal} />

      {pwaModalOpen && (
        <div
          onClick={() => setPwaModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 145,
            background: 'rgba(6, 44, 61, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 'max(0.75rem, env(safe-area-inset-top, 0px)) max(0.75rem, env(safe-area-inset-right, 0px)) max(0.75rem, env(safe-area-inset-bottom, 0px)) max(0.75rem, env(safe-area-inset-left, 0px))',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-modal-title"
            data-lenis-prevent
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '520px',
              maxHeight: 'calc(100dvh - 1.5rem - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
              overflowY: 'auto',
              background: '#FFFFFF',
              border: '1px solid #094E68',
              borderRadius: '8px',
              boxShadow: '0 24px 48px -12px rgba(7, 37, 52, 0.24)',
              padding: '1.35rem',
              color: '#072534',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', borderBottom: '1px solid #D8E4EA', paddingBottom: '0.85rem' }}>
              <div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.66rem', fontWeight: 800, color: '#094E68', fontFamily: 'var(--ent-mono)', letterSpacing: '0.06em' }}>
                  <Smartphone size={13} /> PWA STANDALONE &amp; NOTIFIKASI LAYAR HP
                </div>
                <h2 id="pwa-modal-title" style={{ margin: '0.25rem 0 0', fontFamily: 'Outfit, sans-serif', fontSize: '1.12rem', fontWeight: 800, color: '#072534' }}>
                  Install di Android / iPhone &amp; Aktifkan Notifikasi Layar Kunci
                </h2>
              </div>
              <button
                ref={pwaCloseBtnRef}
                type="button"
                onClick={() => setPwaModalOpen(false)}
                aria-label="Tutup dialog aplikasi"
                style={{ width: '44px', height: '44px', borderRadius: '6px', border: '1px solid #64748B', background: '#FFFFFF', color: '#072534', display: 'grid', placeItems: 'center', cursor: 'pointer', flexShrink: 0 }}
              >
                <X size={16} />
              </button>
            </div>

            {pwaNotice && (
              <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: '#F0FDF4', border: '1px solid #86EFAC', color: '#14532D', fontSize: '0.76rem', fontWeight: 600 }}>
                {pwaNotice}
              </div>
            )}

            <div style={{ padding: '0.9rem 1rem', borderRadius: '8px', background: '#F7FAFB', border: '1px solid #D8E4EA', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <div>
                  <strong style={{ fontSize: '0.82rem', color: '#072534', display: 'block' }}>
                    1. Notifikasi Layar Kunci &amp; Bilah Status HP
                  </strong>
                  <span style={{ fontSize: '0.73rem', color: '#334155', lineHeight: 1.45 }}>
                    Saat akun Anda masih login, instruksi siaran Admin, pengesahan, dan catatan revisi eviden akan muncul langsung di layar HP walaupun browser sedang di latar belakang.
                  </span>
                </div>
                <strong
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: 800,
                    fontFamily: 'var(--ent-mono)',
                    color: pwaState.notificationPermission === 'granted' && pwaState.osNotifEnabled ? '#166534' : '#094E68',
                  }}
                >
                  {pwaState.notificationPermission === 'granted' && pwaState.osNotifEnabled ? 'AKTIF DI LAYAR HP' : 'BELUM DIAKTIFKAN'}
                </strong>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-enable-os-notification="true"
                  onClick={async () => {
                    if (pwaState.notificationPermission === 'granted') {
                      const next = !pwaState.osNotifEnabled;
                      setOsNotificationEnabledByUser(next);
                      setPwaNotice(next ? 'Notifikasi layar HP diaktifkan.' : 'Notifikasi layar HP dijeda.');
                      return;
                    }
                    const permission = await requestOsNotificationPermission();
                    if (permission === 'granted') {
                      setOsNotificationEnabledByUser(true);
                      await dispatchOsNotification({
                        id: `performa-enable-${Date.now()}`,
                        force: true,
                        title: 'PERFORMA ITPLN Terhubung',
                        body: 'Notifikasi layar HP telah diaktifkan untuk menerima siaran dan catatan revisi Admin.',
                        url: '/internal',
                        priority: 'IMPORTANT',
                      });
                      setPwaNotice('Izin notifikasi layar HP aktif. Notifikasi percobaan telah dikirim ke perangkat Anda.');
                    } else if (permission === 'denied') {
                      setPwaNotice('Izin notifikasi diblokir browser. Buka Pengaturan Situs pada browser untuk mengizinkan notifikasi.');
                    } else if (permission === 'unsupported') {
                      setPwaNotice('Browser ini belum mendukung Notification API. Tambahkan aplikasi ke Layar Utama pada iOS Safari untuk mengaktifkan notifikasi.');
                    } else {
                      setPwaNotice('Aktifkan izin notifikasi pada dialog atau pengaturan browser perangkat Anda.');
                    }
                  }}
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.9rem',
                    borderRadius: '6px',
                    border: '1px solid #094E68',
                    background: '#094E68',
                    color: '#FFFFFF',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                  }}
                >
                  <Bell size={14} />
                  <span>
                    {pwaState.notificationPermission === 'granted'
                      ? (pwaState.osNotifEnabled ? 'Jeda Notifikasi HP' : 'Aktifkan Kembali Notifikasi HP')
                      : 'Izinkan Notifikasi Layar HP'}
                  </span>
                </button>

                <button
                  type="button"
                  data-test-os-notification="true"
                  onClick={async () => {
                    const sent = await dispatchOsNotification({
                      id: `performa-test-${Date.now()}`,
                      force: true,
                      title: 'Siaran PERFORMA ITPLN: Uji Notifikasi',
                      body: `Akun ${currentUser?.name || 'Unit'} (${currentUser?.unit || 'ITPLN'}) terhubung ke kanal notifikasi.`,
                      url: '/internal',
                      priority: 'URGENT',
                    });
                    setPwaNotice(
                      sent
                        ? 'Notifikasi sistem operasi dan nada dering berhasil dikirim ke layar perangkat.'
                        : 'Nada pengingat berbunyi. Izinkan notifikasi browser agar banner muncul di luar aplikasi.',
                    );
                  }}
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.85rem',
                    borderRadius: '6px',
                    border: '1px solid #64748B',
                    background: '#FFFFFF',
                    color: '#072534',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                  }}
                >
                  <Radio size={14} />
                  <span>Uji Notifikasi Layar HP</span>
                </button>
              </div>
            </div>

            <div style={{ padding: '0.9rem 1rem', borderRadius: '8px', background: '#F7FAFB', border: '1px solid #D8E4EA', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.82rem', color: '#072534' }}>
                  2. Install Aplikasi di Layar Utama HP (Android, iPhone, &amp; Desktop)
                </strong>
                {pwaState.standalone && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#047857' }}>
                    <CheckCircle2 size={13} /> Terpasang
                  </span>
                )}
              </div>

              {pwaState.canPromptInstall && !pwaState.standalone && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await triggerPwaInstallPrompt();
                    if (res?.outcome === 'accepted') {
                      setPwaNotice('Aplikasi PERFORMA ITPLN berhasil dipasang ke layar utama perangkat Anda.');
                    } else if (res?.outcome === 'dismissed') {
                      setPwaNotice('Pemasangan dibatalkan. Anda dapat mengulanginya kapan saja dari tombol ini.');
                    }
                  }}
                  style={{
                    minHeight: '44px',
                    padding: '0.5rem 0.95rem',
                    borderRadius: '6px',
                    border: '1px solid #0E7480',
                    background: '#0E7480',
                    color: '#FFFFFF',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.45rem',
                  }}
                >
                  <Download size={15} />
                  <span>Install Aplikasi PERFORMA ITPLN Sekarang</span>
                </button>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.85rem', paddingTop: '0.45rem', borderTop: '1px solid #D8E4EA', fontSize: '0.72rem', color: '#334155', lineHeight: 1.5 }}>
                <div>
                  <strong style={{ color: '#072534', display: 'block', marginBottom: '0.2rem' }}>HP Android (Chrome / Edge):</strong>
                  Ketuk tombol <strong>Install Aplikasi</strong> di atas atau buka menu titik tiga browser lalu pilih <strong>Install aplikasi / Tambahkan ke Layar Utama</strong>.
                </div>
                <div>
                  <strong style={{ color: '#072534', display: 'block', marginBottom: '0.2rem' }}>iPhone / iPad (Safari iOS):</strong>
                  Ketuk ikon <strong>Bagikan (Share)</strong> di bilah bawah Safari, gulir ke bawah, lalu pilih <strong>Tambah ke Layar Utama (Add to Home Screen)</strong>.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Dialog navigasi cepat (Ctrl+K). */}
      {cmdOpen && (
        <div
          onClick={() => setCmdOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 140,
            background: 'rgba(6, 44, 61, 0.48)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            paddingTop: 'max(10dvh, env(safe-area-inset-top, 0px))',
            paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
            paddingBottom: 'max(2rem, env(safe-area-inset-bottom, 0px))',
            paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
          }}
        >
          <div
            ref={cmdPanelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigasi cepat modul"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '560px',
              background: '#ffffff',
              border: '1px solid #094E68',
              borderRadius: '8px',
              boxShadow: '0 28px 56px -14px rgba(7, 37, 52, 0.24)',
              overflow: 'hidden',
            }}
          >
            <div
              className="cmd-palette-search-bar"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.65rem',
                padding: '0.85rem 1rem',
                borderBottom: '1px solid #D8E4EA',
              }}
            >
              <Search size={17} color="#0E7480" aria-hidden="true" />
              <label
                htmlFor="cmd-palette-input"
                style={{
                  position: 'absolute',
                  width: 1,
                  height: 1,
                  overflow: 'hidden',
                  clip: 'rect(0, 0, 0, 0)',
                }}
              >
                Cari modul atau ruang kerja
              </label>
              <input
                id="cmd-palette-input"
                ref={cmdInputRef}
                type="text"
                value={cmdQuery}
                onChange={(e) => {
                  setCmdQuery(e.target.value);
                  setCmdIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setCmdIdx((prev) => (commandItems.length ? (prev + 1) % commandItems.length : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setCmdIdx((prev) => (commandItems.length ? (prev - 1 + commandItems.length) % commandItems.length : 0));
                  } else if (e.key === 'Enter' && commandItems[cmdIdx]) {
                    e.preventDefault();
                    commandItems[cmdIdx].run();
                    setCmdOpen(false);
                  }
                }}
                placeholder="Ketik modul, kode rute, atau ruang kerja..."
                className="cmd-palette-field"
                style={{
                  flex: 1,
                  border: 'none',
                  fontSize: '0.88rem',
                  color: '#072534',
                  background: 'transparent',
                  fontFamily: 'inherit',
                }}
              />
              <button
                type="button"
                onClick={() => setCmdOpen(false)}
                className="arch-kbd"
                style={{ cursor: 'pointer', minHeight: '44px', minWidth: '44px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.25rem' }}
              >
                <X size={12} />
                <span>ESC</span>
              </button>
            </div>

            <div data-lenis-prevent style={{ maxHeight: '340px', overflowY: 'auto', padding: '0.45rem' }}>
              {commandItems.length ? (
                commandItems.map((item, idx) => {
                  const selected = idx === cmdIdx;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onMouseEnter={() => setCmdIdx(idx)}
                      onClick={() => {
                        item.run();
                        setCmdOpen(false);
                      }}
                      style={{
                        width: '100%',
                        minHeight: '44px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        padding: '0.62rem 0.8rem',
                        borderRadius: '7px',
                        border: 'none',
                        background: selected ? '#094E68' : 'transparent',
                        color: selected ? '#ffffff' : '#072534',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0 }}>
                        <span
                          style={{
                            fontFamily: 'var(--ent-mono)',
                            fontSize: '0.65rem',
                            fontWeight: 700,
                            color: selected ? '#C5DEE8' : '#0E7480',
                            minWidth: '52px',
                          }}
                        >
                          {item.code}
                        </span>
                        <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>{item.label}</span>
                      </div>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontFamily: 'var(--ent-mono)',
                          fontSize: '0.62rem',
                          color: selected ? '#C5DEE8' : '#475569',
                          flexShrink: 0,
                        }}
                      >
                        {item.group}
                        {selected && <CornerDownLeft size={12} />}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div style={{ padding: '2rem 1rem', textAlign: 'center', color: '#475569', fontSize: '0.84rem' }}>
                  Tidak ada modul yang cocok dengan pencarian Anda.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {loggingOut && typeof document !== 'undefined' && createPortal(
        <div
          role="status"
          aria-live="assertive"
          aria-busy="true"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(7, 37, 52, 0.45)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.25rem',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '390px',
              background: '#FFFFFF',
              border: '1px solid #CBD5E1',
              borderRadius: '12px',
              padding: '1.5rem 1.45rem',
              boxShadow: '0 22px 48px rgba(7, 37, 52, 0.28)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: '0.85rem',
            }}
          >
            <div
              style={{
                width: '54px',
                height: '54px',
                borderRadius: '999px',
                background: '#EDF3F6',
                border: '1px solid #B8D4E0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#094E68',
              }}
            >
              <Loader2 size={26} className="corp-spin-icon" aria-hidden="true" />
            </div>
            <div style={{ display: 'grid', gap: '0.28rem' }}>
              <strong
                style={{
                  fontFamily: "'Outfit', sans-serif",
                  fontSize: '1.02rem',
                  fontWeight: 800,
                  color: '#072534',
                }}
              >
                Mengakhiri Sesi Aman
              </strong>
              <span style={{ fontSize: '0.82rem', color: '#334155', lineHeight: 1.45, fontWeight: 600 }}>
                Menyimpan perubahan terakhir dan memutus sesi aktif pada server pusat...
              </span>
              {currentUser?.email && (
                <span
                  style={{
                    marginTop: '0.15rem',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    color: '#094E68',
                  }}
                >
                  {currentUser.name || currentUser.shortName} ({currentUser.email})
                </span>
              )}
            </div>
            <div className="corp-logout-progress-track" aria-hidden="true">
              <div className="corp-logout-progress-bar" />
            </div>
          </div>
        </div>,
        document.body,
      )}

      <style>{`
        @keyframes corpSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes corpProgressSlide {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }
        .corp-spin-icon {
          animation: corpSpin 0.85s linear infinite;
          flex-shrink: 0;
        }
        .corp-logout-progress-track {
          position: relative;
          width: 100%;
          height: 4px;
          border-radius: 999px;
          background: #D8E4EA;
          overflow: hidden;
        }
        .corp-logout-progress-bar {
          position: absolute;
          top: 0;
          left: 0;
          width: 42%;
          height: 100%;
          border-radius: 999px;
          background: linear-gradient(90deg, #094E68 0%, #0E7480 65%, #38BDF8 100%);
          animation: corpProgressSlide 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .corp-spin-icon,
          .corp-logout-progress-bar {
            animation: none !important;
          }
          .corp-logout-progress-bar {
            width: 100% !important;
            transform: none !important;
          }
        }
        .cmd-palette-field::placeholder {
          color: #475569;
        }
        .corp-profile-chip:hover {
          border-color: #094E68 !important;
          background: #F7FAFB !important;
        }
        .arch-cmd-trigger {
          width: 100%;
          min-height: 40px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0.48rem 0.7rem;
          border-radius: 6px;
          background: #ffffff;
          border: 1px solid #64748B;
          font-size: 0.76rem;
          cursor: pointer;
          transition: border-color 0.18s ease;
        }
        .arch-cmd-trigger:hover {
          border-color: #094E68;
        }
        kbd.arch-kbd {
          font-family: var(--ent-mono);
          font-size: 0.62rem;
          font-weight: 700;
          padding: 0;
          border: none;
          background: transparent;
          color: #475569;
        }
        button.arch-kbd {
          font-family: var(--ent-mono);
          font-size: 0.6rem;
          font-weight: 600;
          padding: 2px 6px;
          border-radius: 4px;
          background: #F7FAFB;
          border: 1px solid #64748B;
          color: #072534;
        }
        .corp-nav-section-label {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-family: var(--ent-mono);
          font-size: 0.6rem;
          font-weight: 700;
          color: #475569;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          padding: 0 0.6rem 0.42rem;
        }
        .corp-nav-ul {
          display: flex;
          flex-direction: column;
          gap: 2px;
          list-style: none;
          padding: 0;
          margin: 0;
        }
        .corp-parent-hub-btn {
          width: 100%;
          min-height: 40px;
          display: flex;
          align-items: center;
          gap: 0.62rem;
          padding: 0.52rem 0.68rem;
          border: none;
          background: transparent;
          color: #072534;
          font-size: 0.82rem;
          font-weight: 600;
          border-radius: 6px;
          cursor: pointer;
          transition: color 0.18s ease;
        }
        .corp-parent-hub-btn.hub-active {
          color: #094E68;
          font-weight: 700;
        }
        .corp-tree-row {
          position: relative;
          min-height: 38px;
          display: flex;
          align-items: flex-start;
          gap: 0.55rem;
          padding: 0.48rem 0.6rem;
          border-radius: 6px;
          text-decoration: none;
          font-size: 0.77rem;
          font-weight: 500;
          color: #334155;
          transition: color 0.18s ease;
        }
        .corp-tree-row:hover {
          color: #072534;
        }
        .corp-tree-row.active {
          color: #094E68;
          font-weight: 700;
        }
        .corp-tree-idx {
          font-family: var(--ent-mono);
          font-size: 0.64rem;
          color: #475569;
          font-weight: 600;
          min-width: 18px;
          line-height: 1.45;
          flex-shrink: 0;
        }
        .corp-tree-row.active .corp-tree-idx {
          color: #0E7480;
          font-weight: 700;
        }
        .corp-nav-item {
          width: 100%;
          min-height: 40px;
          text-align: left;
          position: relative;
          display: flex;
          align-items: center;
          gap: 0.62rem;
          padding: 0.5rem 0.68rem;
          border-radius: 6px;
          border: none;
          background: transparent;
          color: #334155;
          font-size: 0.81rem;
          font-weight: 500;
          text-decoration: none;
          cursor: pointer;
          transition: color 0.18s ease;
        }
        .corp-nav-item:hover {
          color: #072534;
        }
        .corp-nav-item.active {
          color: #094E68;
          font-weight: 700;
        }
        .corp-item-icon {
          flex-shrink: 0;
          color: #475569;
          transition: color 0.18s ease;
        }
        .corp-nav-item:hover .corp-item-icon,
        .corp-nav-item.active .corp-item-icon {
          color: #094E68;
        }
        .corp-nav-counter {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 0;
          background: transparent;
          color: #0E7480;
          font-family: var(--ent-mono);
          font-size: 0.68rem;
          font-weight: 800;
          flex-shrink: 0;
        }
        .corp-footer-link {
          min-height: 40px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.4rem;
          padding: 0.48rem 0.7rem;
          border-radius: 6px;
          background: #F7FAFB;
          border: 1px solid #64748B;
          color: #072534;
          text-decoration: none;
          font-size: 0.74rem;
          font-weight: 600;
          transition: border-color 0.18s ease, background-color 0.18s ease;
        }
        .corp-footer-link:hover {
          border-color: #094E68;
          background: #EDF3F6;
        }
        .corp-logout-btn {
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.4rem;
          padding: 0.48rem 0.75rem;
          border: 1px solid #64748B;
          background: #ffffff;
          color: #072534;
          font-weight: 600;
          font-size: 0.74rem;
          border-radius: 6px;
          cursor: pointer;
          transition: background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease;
        }
        .corp-logout-btn:hover {
          background: #094E68;
          border-color: #094E68;
          color: #ffffff;
        }
        .glass-panel {
          position: relative;
          background: #ffffff;
          border: 1px solid #D8E4EA;
          border-radius: 8px;
          overflow: hidden;
          color: #072534;
          transition: border-color 0.2s ease;
        }
        .glass-panel:hover {
          border-color: #094E68;
        }
        .glass-panel-content {
          position: relative;
          z-index: 5;
        }
        @media (max-width: 1024px), (pointer: coarse) {
          .arch-cmd-trigger,
          .corp-parent-hub-btn,
          .corp-tree-row,
          .corp-nav-item,
          .corp-footer-link,
          .corp-logout-btn,
          .corp-header-control,
          .corp-profile-chip {
            min-height: 44px !important;
          }
          .corp-header-control {
            min-width: 44px !important;
          }
        }
        @media screen {
          html:has(.internal-wrapper),
          body:has(.internal-wrapper) {
            overflow: hidden !important;
            height: 100% !important;
            max-height: 100dvh !important;
            margin: 0 !important;
            padding: 0 !important;
          }
        }
        @media print {
          html:has(.internal-wrapper),
          body:has(.internal-wrapper) {
            overflow: visible !important;
            height: auto !important;
            max-height: none !important;
            width: 100% !important;
            max-width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
          }
        }
        .internal-main-scroll::-webkit-scrollbar,
        .corp-sidebar nav::-webkit-scrollbar {
          width: 6px;
          height: 6px;
        }
        .internal-main-scroll::-webkit-scrollbar-track,
        .corp-sidebar nav::-webkit-scrollbar-track {
          background: transparent;
        }
        .internal-main-scroll::-webkit-scrollbar-thumb,
        .corp-sidebar nav::-webkit-scrollbar-thumb {
          background: #64748B;
          border-radius: 3px;
        }
      `}</style>
    </div>
  );
}
