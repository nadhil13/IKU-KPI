import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Outlet, Link, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  UserCircle,
  LogOut,
  Menu,
  X,
  ShieldCheck,
  Bell,
  ArrowUpRight,
  Building2,
  Lock,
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
  RefreshCw,
  BookOpen,
  PenLine,
  AlertTriangle,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { useAuth } from '../features/auth/hooks/useAuth';
import { readKpiWorkflow } from '../features/kpi/kpiWorkflowStore';
import { readAudit } from '../features/internal/adminStore';
import { mountSmoothScroll, getLenis } from '../lib/smoothScroll';
import { ActiveBroadcastBanner, BroadcastComposerModal } from '../features/internal/components/BroadcastCenter';
import {
  getNotificationsForUser,
  markNotificationRead,
  markAllNotificationsRead,
  subscribeNotifications,
} from '../features/internal/notificationStore';
import { getRealtimeStatus, subscribeRealtimeStatus } from '../lib/realtimeSync';
import {
  initPwaAndNotifications,
  getPwaAndNotificationState,
  subscribePwaState,
  triggerPwaInstallPrompt,
  requestOsNotificationPermission,
  setOsNotificationEnabledByUser,
  dispatchOsNotification,
  bindAutomaticNotificationActivation,
  applyPwaUpdateNow,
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
  const [blockedModalInfo, setBlockedModalInfo] = useState(null);
  const [broadcastModalOpen, setBroadcastModalOpen] = useState(false);
  const [pwaModalOpen, setPwaModalOpen] = useState(false);
  const [pwaNotice, setPwaNotice] = useState('');
  const [pwaState, setPwaState] = useState(() => getPwaAndNotificationState());
  const [rtStatus, setRtStatus] = useState(() => getRealtimeStatus());
  const [telemetryTick, setTelemetryTick] = useState(0);
  const [liveWorkflowToast, setLiveWorkflowToast] = useState(null);
  const [sessionActionFeedback, setSessionActionFeedback] = useState('');
  const seenNotifIdsRef = useRef(null);

  useEffect(() => subscribeRealtimeStatus(setRtStatus), []);
  useEffect(() => subscribePwaState(setPwaState), []);
  useEffect(() => {
    if (!currentUser) return undefined;
    initPwaAndNotifications((targetUrl) => {
      if (targetUrl) navigate(targetUrl);
    });
    checkForAppUpdate().catch(() => undefined);
    const unbindGesture = bindAutomaticNotificationActivation();
    return () => {
      unbindGesture();
    };
  }, [currentUser, navigate]);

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
  const blockedCloseBtnRef = useRef(null);

  // Smooth scroll Lenis + sinkron ScrollTrigger pada area konten internal
  useEffect(() => mountSmoothScroll(scrollWrapperRef.current, scrollContentRef.current), [currentUser]);

  // Reset posisi gulir saat pindah rute
  useEffect(() => {
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(0, { immediate: true });
    else if (scrollWrapperRef.current) scrollWrapperRef.current.scrollTop = 0;
    if (scrollProgressRef.current) gsap.set(scrollProgressRef.current, { scaleX: 0 });
  }, [location.pathname, location.search]);

  // Scroll progress hairline
  useEffect(() => {
    const scroller = scrollWrapperRef.current;
    if (!scroller) return undefined;
    const onScroll = () => {
      if (!scrollProgressRef.current) return;
      const max = scroller.scrollHeight - scroller.clientHeight;
      const ratio = max > 8 ? Math.min(1, Math.max(0, scroller.scrollTop / max)) : 0;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gsap.set(scrollProgressRef.current, { scaleX: ratio });
      } else {
        gsap.to(scrollProgressRef.current, { scaleX: ratio, duration: 0.16, ease: 'power2.out', overwrite: 'auto' });
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [currentUser]);

  // Live telemetry listener
  useEffect(() => {
    const bump = () => setTelemetryTick((v) => v + 1);
    const events = ['storage', 'prp-admin-updated', 'prp-kpi-workflow-updated', 'prp-spi-audit-updated', 'prp-notifications-updated'];
    events.forEach((ev) => window.addEventListener(ev, bump));
    const unsubNotif = subscribeNotifications(bump);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, bump));
      unsubNotif();
    };
  }, []);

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
        setBlockedModalInfo(null);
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
      if (cmdPanelRef.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gsap.fromTo(
          cmdPanelRef.current,
          { y: -14, opacity: 0, scale: 0.99 },
          { y: 0, opacity: 1, scale: 1, duration: 0.28, ease: 'expo.out' }
        );
      }
    });
  }, [cmdOpen]);

  // Fokus otomatis ke tombol tutup saat Modal Isolasi Akses muncul
  useEffect(() => {
    if (!blockedModalInfo) return;
    requestAnimationFrame(() => {
      blockedCloseBtnRef.current?.focus();
    });
  }, [blockedModalInfo]);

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
    const handleResize = () => {
      setWindowWidth(window.innerWidth);
      if (window.innerWidth > 1024) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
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
  const showPRP = isSuperadminPrp;
  const effectiveWorkspace = 'kpi';

  const userNotifications = useMemo(() => {
    void telemetryTick;
    return getNotificationsForUser(currentUser);
  }, [currentUser, telemetryTick]);

  const unreadNotifCount = useMemo(
    () => userNotifications.filter((n) => !n.isRead).length,
    [userNotifications],
  );

  // Deteksi notifikasi baru masuk secara real-time (submit unit ke Admin atau catatan revisi ke Unit)
  useEffect(() => {
    if (!currentUser) {
      seenNotifIdsRef.current = null;
      return undefined;
    }
    if (seenNotifIdsRef.current === null) {
      seenNotifIdsRef.current = new Set(userNotifications.map((n) => n.id));
      return undefined;
    }
    const freshUnread = userNotifications.find(
      (n) => !n.isRead && !seenNotifIdsRef.current.has(n.id) && n.actorEmail?.toLowerCase() !== currentUser.email?.toLowerCase(),
    );
    userNotifications.forEach((n) => seenNotifIdsRef.current.add(n.id));
    if (freshUnread) {
      setLiveWorkflowToast(freshUnread);
    }
    return undefined;
  }, [currentUser, userNotifications]);

  useEffect(() => {
    if (!liveWorkflowToast) return undefined;
    const t = window.setTimeout(() => setLiveWorkflowToast(null), 8500);
    return () => window.clearTimeout(t);
  }, [liveWorkflowToast]);

  const telemetry = useMemo(() => {
    void telemetryTick;
    if (!currentUser) {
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

  useGSAP(() => {
    if (!currentUser) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

    const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
    tl.fromTo(
      '.sidebar-stagger',
      { x: -16, opacity: 0 },
      { x: 0, opacity: 1, duration: 0.65, stagger: 0.04, clearProps: 'transform' }
    ).fromTo(
      '.header-stagger',
      { y: -12, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.55, clearProps: 'transform' },
      '-=0.5'
    );
  }, { dependencies: [currentUser?.id], scope: layoutRef });

  useGSAP(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      requestAnimationFrame(syncActiveLaser);
      return undefined;
    }
    gsap.fromTo(
      '.nav-context-item',
      { x: -10, opacity: 0 },
      {
        x: 0,
        opacity: 1,
        duration: 0.42,
        stagger: 0.035,
        ease: 'expo.out',
        overwrite: 'auto',
        clearProps: 'transform',
        onComplete: syncActiveLaser,
      }
    );
  }, { dependencies: [currentUser?.role], scope: layoutRef });

  useGSAP(() => {
    if (!showPRP) return undefined;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prpChevronRef.current) {
      gsap.to(prpChevronRef.current, {
        rotate: prpTreeOpen ? 0 : -90,
        duration: reduced ? 0 : 0.3,
        ease: 'expo.out',
      });
    }
    if (prpSubmenuRef.current) {
      if (prpTreeOpen) {
        if (reduced) {
          gsap.set(prpSubmenuRef.current, { height: 'auto', opacity: 1 });
          requestAnimationFrame(syncActiveLaser);
          return undefined;
        }
        gsap.fromTo(
          prpSubmenuRef.current,
          { height: 0, opacity: 0 },
          {
            height: 'auto',
            opacity: 1,
            duration: 0.4,
            ease: 'expo.out',
            overwrite: 'auto',
            onComplete: syncActiveLaser,
          }
        );
        if (prpSpineRef.current) {
          gsap.fromTo(
            prpSpineRef.current,
            { scaleY: 0 },
            { scaleY: 1, transformOrigin: 'top center', duration: 0.5, ease: 'expo.out', delay: 0.03 }
          );
        }
        gsap.fromTo(
          '.prp-tree-item',
          { x: -10, opacity: 0 },
          {
            x: 0,
            opacity: 1,
            duration: 0.36,
            stagger: 0.028,
            ease: 'expo.out',
            delay: 0.04,
            overwrite: 'auto',
            clearProps: 'transform',
          }
        );
      } else {
        gsap.to(prpSubmenuRef.current, {
          height: 0,
          opacity: 0,
          duration: reduced ? 0 : 0.28,
          ease: 'power3.inOut',
          overwrite: 'auto',
          onComplete: syncActiveLaser,
        });
      }
    }
  }, { dependencies: [prpTreeOpen, showPRP], scope: layoutRef });

  useGSAP(() => {
    requestAnimationFrame(syncActiveLaser);
    const routeScopeKey = `${location.pathname}|${effectiveWorkspace}`;
    const isTabSwitchOnly = prevRouteScopeRef.current === routeScopeKey;
    prevRouteScopeRef.current = routeScopeKey;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      getLenis()?.resize();
      ScrollTrigger.refresh();
      return undefined;
    }

    if (routeLaserRef.current) {
      const laserTl = gsap.timeline();
      laserTl
        .set(routeLaserRef.current, { transformOrigin: 'left center', scaleX: 0, opacity: 1 })
        .to(routeLaserRef.current, { scaleX: 1, duration: 0.3, ease: 'expo.out' })
        .set(routeLaserRef.current, { transformOrigin: 'right center' })
        .to(routeLaserRef.current, { scaleX: 0, opacity: 0, duration: 0.34, ease: 'power3.inOut' });
    }

    if (scrollContentRef.current && !isTabSwitchOnly) {
      gsap.fromTo(
        scrollContentRef.current,
        { opacity: 0, y: 14 },
        {
          opacity: 1,
          y: 0,
          duration: 0.42,
          ease: 'expo.out',
          clearProps: 'transform',
          onComplete: () => {
            getLenis()?.resize();
            ScrollTrigger.refresh();
          },
        }
      );
    } else {
      requestAnimationFrame(() => {
        getLenis()?.resize();
        ScrollTrigger.refresh();
      });
    }
  }, { dependencies: [location.pathname, location.search, effectiveWorkspace] });

  const handleLogout = () => {
    logout();
    navigate('/login');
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
    } else if (isSpiAuditor) {
      list.push(
        { code: 'SPI.01', group: 'Menu Unit SPI', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
        { code: 'SPI.02', group: 'Menu Unit SPI', label: 'Input Mandiri KPI SPI', run: () => navigate('/internal/spi-kpi') },
        { code: 'SPI.03', group: 'Menu Unit SPI', label: 'Dashboard Rekapitulasi Capaian & Eviden Seluruh Unit', run: () => navigate('/internal/spi-rekap') },
        { code: 'SPI.04', group: 'Akun', label: 'Profil Sesi SPI', run: () => navigate('/internal/profile') },
      );
    } else {
      list.push(
        { code: 'UNT.01', group: 'Menu Unit Kerja', label: 'Buku Panduan', run: () => navigate('/internal/guide') },
        { code: 'UNT.02', group: 'Menu Unit Kerja', label: 'Profil Unit', run: () => navigate('/internal/profile') },
        { code: 'UNT.03', group: 'Menu Unit Kerja', label: 'Inputan KPI', run: () => navigate('/internal/kpi') },
        { code: 'UNT.04', group: 'Menu Unit Kerja', label: 'Dashboard KPI Unit', run: () => navigate('/internal/dashboard') },
      );
    }
    list.push({ code: 'PUB.01', group: 'Sesi', label: 'Buka Beranda Publik ITPLN', run: () => navigate('/') });
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((item) => `${item.code} ${item.group} ${item.label}`.toLowerCase().includes(q));
  }, [isSuperadminPrp, isSpiAuditor, cmdQuery, navigate]);

  const breadcrumb = useMemo(() => {
    const p = location.pathname;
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
      return { code: 'REF.DOC', group: 'Referensi', current: 'Dokumen & Regulasi KPI' };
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
  }, [location.pathname, currentGovTab, isSuperadminPrp, isSpiAuditor]);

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
        aria-hidden={isMobile ? !sidebarOpen : !desktopSidebarOpen}
        className={`corp-sidebar ${sidebarOpen ? 'open' : ''}`}
        style={{
          width: isMobile ? 'min(284px, 86vw)' : (desktopSidebarOpen ? '264px' : '0px'),
          minWidth: isMobile ? 'min(284px, 86vw)' : (desktopSidebarOpen ? '264px' : '0px'),
          maxWidth: isMobile ? 'min(284px, 86vw)' : (desktopSidebarOpen ? '264px' : '0px'),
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
            paddingLeft: 'max(1.1rem, env(safe-area-inset-left, 0px))',
            paddingRight: '1.1rem',
            borderBottom: '1px solid #D8E4EA',
            background: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <Link
            to={showPRP ? '/internal/admin' : '/internal'}
            onClick={closeMobileSidebar}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.68rem',
              textDecoration: 'none',
              minHeight: '44px',
            }}
          >
            <img src="/logo_pln.png" alt="Logo ITPLN" style={{ height: '26px', width: 'auto' }} />
            <div style={{ width: '1px', height: '18px', background: '#D8E4EA' }} />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.35rem' }}>
              <span
                style={{
                  fontSize: '0.94rem',
                  fontWeight: 800,
                  color: '#072534',
                  fontFamily: 'Outfit, sans-serif',
                  letterSpacing: '-0.03em',
                }}
              >
                PERFORMA
              </span>
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.6rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.06em',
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
                border: '1px solid #D8E4EA',
                borderRadius: '8px',
                width: '44px',
                height: '44px',
                display: 'grid',
                placeItems: 'center',
                color: '#072534',
                cursor: 'pointer',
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
              style={{
                background: '#F7FAFB',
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
              {isSuperadminPrp ? 'STATUS OTORITAS' : isSpiAuditor ? 'OTORITAS AUDIT' : 'UNIT KERJA'}
            </span>
            <strong style={{ fontWeight: 800, color: '#094E68', textAlign: 'right' }}>
              {isSuperadminPrp ? 'Admin' : isSpiAuditor ? 'Unit SPI' : (currentUser.picCodes?.[0] || 'KPI Unit')}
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
                              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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

            {/* 2. Struktur Navigasi Khusus Akun SPI (3 Menu Utama) */}
            {isSpiAuditor && (
              <div className="sidebar-stagger nav-context-item">
                <div className="corp-nav-section-label">
                  <span>MENU AKUN SPI</span>
                  <span>[03]</span>
                </div>
                <ul className="corp-nav-ul">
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
                </ul>
              </div>
            )}

            {/* 3. Struktur Navigasi Standar Akun Unit Kerja (4 Menu Utama) */}
            {!isSuperadminPrp && !isSpiAuditor && (
              <div className="sidebar-stagger nav-context-item">
                <div className="corp-nav-section-label">
                  <span>MENU UNIT KERJA</span>
                  <span>[04]</span>
                </div>
                <ul className="corp-nav-ul">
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
            title="Keluar Sesi"
            className="corp-logout-btn"
          >
            <LogOut size={14} />
            <span>Keluar</span>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: windowWidth <= 420 ? '0.32rem' : '0.6rem', flexShrink: 0 }}>
            {windowWidth > 768 && (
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
                onClick={() => setBroadcastModalOpen(true)}
                aria-label="Kirim Siaran Instruksi Realtime"
                style={{
                  height: isMobile ? '44px' : '38px',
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

            <div ref={notifRef} style={{ position: 'relative' }}>
              <button
                type="button"
                aria-label={`Notifikasi sistem (${unreadNotifCount} belum dibaca)`}
                aria-expanded={notifOpen}
                aria-haspopup="dialog"
                onClick={() => setNotifOpen((prev) => !prev)}
                style={{
                  position: 'relative',
                  width: isMobile ? '44px' : '38px',
                  height: isMobile ? '44px' : '38px',
                  borderRadius: '8px',
                  background: notifOpen ? '#EDF3F6' : '#ffffff',
                  border: '1px solid #D8E4EA',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  transition: 'border-color 0.18s ease, background-color 0.18s ease',
                }}
              >
                <Bell size={16} color="#072534" />
                {(unreadNotifCount > 0 || (isSuperadminPrp && telemetry.totalPending > 0)) && (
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
                      background: unreadNotifCount > 0 ? '#991B1B' : '#0E7480',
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
                    {unreadNotifCount > 0 ? unreadNotifCount : telemetry.totalPending}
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
                    borderRadius: '10px',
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
                          border: '1px solid #D8E4EA',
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
                          border: '1px solid #D8E4EA',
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
                      userNotifications.slice(0, 12).map((notif) => {
                        const kindLabel = {
                          REVISION: 'CATATAN REVISI EVIDEN',
                          BROADCAST: 'SIARAN ADMIN',
                          TABLE_SYNC: 'SINKRONISASI TABEL',
                          PERIOD_STATUS: 'STATUS PERIODE',
                          SUBMISSION_STATUS: 'PENGAJUAN & PENGESAHAN',
                        }[notif.kind] || 'INFO SISTEM';
                        const isRev = notif.kind === 'REVISION';
                        return (
                          <button
                            key={notif.id}
                            type="button"
                            onClick={() => {
                              markNotificationRead(notif.id, currentUser?.email);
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
                              borderRadius: '7px',
                              border: `1px solid ${!notif.isRead ? (isRev ? '#FCD34D' : '#94B8C7') : '#D8E4EA'}`,
                              borderLeft: `3.5px solid ${isRev ? '#D97706' : !notif.isRead ? '#094E68' : '#64748B'}`,
                              background: !notif.isRead ? (isRev ? '#FFFBEB' : '#F0F7FA') : '#FFFFFF',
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
                                      color: '#166534',
                                    }}
                                  >
                                    Email Tercatat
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
                        );
                      })
                    ) : (
                      <div style={{ padding: '0.75rem 0.25rem', color: '#475569', fontSize: '0.75rem', textAlign: 'center', background: '#F7FAFB', borderRadius: '6px', border: '1px dashed #D8E4EA' }}>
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
                            padding: '0.4rem 0.55rem',
                            borderLeft: '2px solid #094E68',
                            background: '#F7FAFB',
                            borderRadius: '0 5px 5px 0',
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

            {/* User Session Identity (Status Murni Admin / SPI / Unit) */}
            <Link
              to="/internal/profile"
              aria-label={`Profil pengguna ${isSuperadminPrp ? 'Admin' : currentUser.name}`}
              className="corp-profile-chip"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.55rem',
                minWidth: isMobile ? '44px' : 'auto',
                height: isMobile ? '44px' : '38px',
                padding: isMobile && windowWidth <= 600 ? '0 0.55rem' : '0 0.7rem 0 0.4rem',
                justifyContent: 'center',
                borderRadius: '8px',
                background: '#ffffff',
                border: '1px solid #D8E4EA',
                textDecoration: 'none',
                transition: 'border-color 0.18s ease, background-color 0.18s ease',
              }}
            >
              <div
                style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '5px',
                  background: '#094E68',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '0.62rem',
                  fontFamily: 'var(--ent-mono)',
                  flexShrink: 0,
                }}
              >
                {isSuperadminPrp ? 'AD' : currentUser.avatar}
              </div>
              <span
                style={{
                  display: windowWidth <= 600 ? 'none' : 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  fontWeight: 700,
                  fontSize: '0.76rem',
                  color: '#072534',
                }}
              >
                <span>{isSuperadminPrp ? 'Admin' : currentUser.name}</span>
                {windowWidth > 960 && (
                  <strong
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.6rem',
                      fontWeight: 800,
                      color: '#094E68',
                      background: '#EDF3F6',
                      border: '1px solid #D8E4EA',
                      padding: '1px 6px',
                      borderRadius: '4px',
                    }}
                  >
                    {isSuperadminPrp ? 'Admin' : isSpiAuditor ? 'SPI' : (currentUser.picCodes?.[0] || 'Unit')}
                  </strong>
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
            {pwaState.updateAvailable && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.75rem 1rem',
                  borderRadius: '8px',
                  background: '#094E68',
                  border: '1px solid #072534',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                  <strong style={{ display: 'block', fontSize: '0.8rem', fontFamily: 'Outfit, sans-serif' }}>
                    Pembaruan Aplikasi Web Tersedia Secara Realtime
                  </strong>
                  <span style={{ fontSize: '0.73rem', color: '#E2E8F0', lineHeight: 1.45 }}>
                    Versi terbaru PERFORMA ITPLN telah dirilis. Muat ulang aplikasi agar pembaruan tampilan dan fitur aplikasi langsung aktif di perangkat Anda.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={applyPwaUpdateNow}
                  style={{
                    minHeight: '44px',
                    padding: '0.48rem 0.95rem',
                    borderRadius: '6px',
                    background: '#FFFFFF',
                    border: '1px solid #FFFFFF',
                    color: '#072534',
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                  }}
                >
                  <RefreshCw size={14} />
                  <span>Perbarui Instan</span>
                </button>
              </div>
            )}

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
                    <span
                      style={{
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.64rem',
                        fontWeight: 800,
                        color: '#92400E',
                        background: '#FEF3C7',
                        border: '1px solid #F59E0B',
                        padding: '1px 6px',
                        borderRadius: '4px',
                      }}
                    >
                      {concurrentSessionAlert.activeCount || 2} SESI AKTIF
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.75rem', color: '#334155', lineHeight: 1.5 }}>
                    {concurrentSessionAlert.message || `Akun ${currentUser.email} terdeteksi sedang login bersamaan pada tab atau perangkat lain.`}
                    {' '}Jika bukan Anda, segera akhiri sesi lain di bawah ini.
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await revokeOtherSessions();
                      setSessionActionFeedback(
                        res?.revokedCount
                          ? `${res.revokedCount} sesi lain untuk akun ${currentUser.email} berhasil diakhiri.`
                          : 'Sesi lain untuk akun Anda telah diputus secara realtime.',
                      );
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
                      cursor: 'pointer',
                    }}
                  >
                    Akhiri Sesi Lain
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
                    }}
                  >
                    Tutup Peringatan
                  </button>
                </div>
              </div>
            )}

            {sessionActionFeedback && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.7rem 0.95rem',
                  borderRadius: '8px',
                  background: '#F0FDF4',
                  border: '1px solid #166534',
                  color: '#14532D',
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
                  onClick={() => setSessionActionFeedback('')}
                  style={{
                    minHeight: '44px',
                    minWidth: '44px',
                    padding: '0 0.65rem',
                    borderRadius: '6px',
                    border: '1px solid #166534',
                    background: '#FFFFFF',
                    color: '#14532D',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Tutup
                </button>
              </div>
            )}

            {liveWorkflowToast && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginBottom: '0.85rem',
                  padding: '0.8rem 1rem',
                  borderRadius: '8px',
                  background: liveWorkflowToast.kind === 'REVISION' ? '#FFFBEB' : '#EDF3F6',
                  border: `1px solid ${liveWorkflowToast.kind === 'REVISION' ? '#D97706' : '#094E68'}`,
                  borderLeft: `4px solid ${liveWorkflowToast.kind === 'REVISION' ? '#B45309' : '#094E68'}`,
                  color: '#072534',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                  <strong style={{ display: 'block', fontSize: '0.8rem', fontFamily: 'Outfit, sans-serif', color: liveWorkflowToast.kind === 'REVISION' ? '#92400E' : '#094E68' }}>
                    {liveWorkflowToast.title}
                  </strong>
                  <span style={{ fontSize: '0.74rem', color: '#334155', lineHeight: 1.45 }}>
                    {liveWorkflowToast.message}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      markNotificationRead(liveWorkflowToast.id, currentUser?.email);
                      const rawUrl = liveWorkflowToast.actionUrl || '/internal';
                      setLiveWorkflowToast(null);
                      const [pathnamePart, hashPart] = rawUrl.split('#');
                      navigate(pathnamePart || '/internal');
                      if (hashPart) {
                        window.setTimeout(() => {
                          const targetEl = document.getElementById(hashPart);
                          if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 220);
                      }
                    }}
                    className="ent-btn ent-btn-primary"
                    style={{ minHeight: '44px' }}
                  >
                    <span>{liveWorkflowToast.actionLabel || 'Buka Sekarang'}</span>
                    <ArrowUpRight size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLiveWorkflowToast(null)}
                    className="ent-btn"
                    style={{ minHeight: '44px' }}
                  >
                    <span>Tutup</span>
                  </button>
                </div>
              </div>
            )}

            <ActiveBroadcastBanner onOpenManager={() => setBroadcastModalOpen(true)} />
            <Outlet />
          </div>
        </div>
      </main>

      <BroadcastComposerModal open={broadcastModalOpen} onClose={() => setBroadcastModalOpen(false)} />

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
              borderRadius: '10px',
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
                    border: '1px solid #B8CAD4',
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
              borderRadius: '10px',
              boxShadow: '0 28px 56px -14px rgba(7, 37, 52, 0.24)',
              overflow: 'hidden',
            }}
          >
            <div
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

      {/* Dialog pemberitahuan isolasi akses peran. */}
      {blockedModalInfo && (
        <div
          onClick={() => setBlockedModalInfo(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 130,
            background: 'rgba(6, 44, 61, 0.48)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: 'max(1.25rem, env(safe-area-inset-top, 0px))',
            paddingRight: 'max(1.25rem, env(safe-area-inset-right, 0px))',
            paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
            paddingLeft: 'max(1.25rem, env(safe-area-inset-left, 0px))',
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="blocked-modal-title"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              border: '1px solid #094E68',
              borderRadius: '10px',
              width: '100%',
              maxWidth: '460px',
              padding: '1.85rem',
              color: '#072534',
              boxShadow: '0 24px 48px -12px rgba(7, 37, 52, 0.24)',
            }}
          >
            <div className="ent-eyebrow" style={{ marginBottom: '0.85rem' }}>
              <Lock size={12} /> {blockedModalInfo.code}
            </div>

            <h2
              id="blocked-modal-title"
              style={{
                fontFamily: 'Outfit, sans-serif',
                fontSize: '1.25rem',
                fontWeight: 800,
                margin: '0 0 0.55rem',
                color: '#072534',
                letterSpacing: '-0.025em',
              }}
            >
              {blockedModalInfo.title}
            </h2>

            <p style={{ color: '#334155', fontSize: '0.86rem', lineHeight: 1.65, margin: '0 0 1.15rem' }}>
              {blockedModalInfo.message}
            </p>

            <div
              style={{
                padding: '0.85rem 1rem',
                border: '1px solid #CBD5E1',
                background: '#F7FAFB',
                borderRadius: '6px',
                fontSize: '0.78rem',
                color: '#334155',
                lineHeight: 1.55,
                marginBottom: '1.4rem',
              }}
            >
              <strong style={{ color: '#072534' }}>Prosedur Lintas Modul:</strong> {blockedModalInfo.allowedAction}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                ref={blockedCloseBtnRef}
                type="button"
                onClick={() => setBlockedModalInfo(null)}
                className="ent-btn ent-btn-primary"
                style={{ minHeight: '44px' }}
              >
                <X size={15} />
                <span>Tutup Dialog</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .cmd-palette-field:focus {
          outline: none;
        }
        .cmd-palette-field:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 2px;
          border-radius: 4px;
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
          border-radius: 7px;
          background: #ffffff;
          border: 1px solid #D8E4EA;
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
          border: 1px solid #D8E4EA;
          color: #475569;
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
          align-items: center;
          gap: 0.55rem;
          padding: 0.46rem 0.6rem;
          border-radius: 6px;
          text-decoration: none;
          font-size: 0.78rem;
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
        }
        .corp-nav-locked {
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0.35rem 0.6rem;
          border: none;
          background: transparent;
          color: #64748B;
          font-size: 0.75rem;
          font-weight: 600;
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
          border: 1px solid #D8E4EA;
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
        @media (max-width: 1024px) {
          .arch-cmd-trigger,
          .corp-parent-hub-btn,
          .corp-tree-row,
          .corp-nav-item,
          .corp-nav-locked,
          .corp-footer-link,
          .corp-logout-btn {
            min-height: 44px;
          }
        }
        html:has(.internal-wrapper),
        body:has(.internal-wrapper) {
          overflow: hidden !important;
          height: 100% !important;
          max-height: 100dvh !important;
          margin: 0 !important;
          padding: 0 !important;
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
