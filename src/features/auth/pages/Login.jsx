import { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  LogIn,
  Loader2,
  ShieldCheck,
  Check,
  AlertCircle,
  Eye,
  EyeOff,
} from 'lucide-react';
import gsap from 'gsap';
import { readMergedUsers } from '../authAccounts';
import { readSystemConfig } from '../../internal/adminStore';
import { useAuth } from '../hooks/useAuth';
import { fetchPublicPortalMeta } from '../../../lib/realtimeSync';
import { prefersReducedMotion } from '../../../lib/smoothScroll';

export default function Login() {
  const navigate = useNavigate();
  const { login, authenticate, mockAccounts, revokedNotice, clearRevokedNotice } = useAuth();

  const [usersRevision, setUsersRevision] = useState(0);
  const [serverMeta, setServerMeta] = useState(() => {
    const localCfg = readSystemConfig();
    return {
      checked: false,
      connected: false,
      institutionName: String(localCfg?.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN',
      maintenanceMode: Boolean(localCfg?.maintenanceMode),
      maintenanceMessage: String(localCfg?.maintenanceMessage || ''),
      activePeriodLabel: '',
      dbMode: '',
      units: null,
    };
  });

  useEffect(() => {
    let active = true;
    const syncPublicMeta = () => {
      fetchPublicPortalMeta().then((meta) => {
        if (!active) return;
        if (meta?.ok) {
          setServerMeta({
            checked: true,
            connected: true,
            institutionName: String(meta.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN',
            maintenanceMode: Boolean(meta.maintenanceMode),
            maintenanceMessage: meta.maintenanceMessage || '',
            activePeriodLabel: meta.activePeriod?.label || '',
            dbMode: meta.database?.persistent
              ? (String(meta.database?.mode || '').startsWith('remote-') ? 'SQLite + Cloud Sync Persisten' : 'SQLite WAL Persisten')
              : 'Mode Serverless Sementara',
            units: Array.isArray(meta.units) ? meta.units : null,
          });
          setUsersRevision((n) => n + 1);
        } else {
          setServerMeta((prev) => ({ ...prev, checked: true, connected: false }));
        }
      });
    };
    syncPublicMeta();

    const refresh = (event) => {
      if (event?.type === 'storage' && event.key && !['prp_users', 'prp_system_config'].includes(event.key)) return;
      const localCfg = readSystemConfig();
      setServerMeta((prev) => {
        // Saat server terhubung, jangan timpa status maintenance dengan cache localStorage basi;
        // verifikasi langsung lewat /api/v1/public/meta agar banner selalu akurat.
        if (prev.connected && event?.key !== 'prp_system_config') {
          return prev;
        }
        return {
          ...prev,
          institutionName: String(localCfg?.institutionName || prev.institutionName || 'Institut Teknologi PLN').trim() || 'Institut Teknologi PLN',
          maintenanceMode: Boolean(localCfg?.maintenanceMode),
          maintenanceMessage: String(localCfg?.maintenanceMessage || ''),
        };
      });
      setUsersRevision((n) => n + 1);
      if (event?.type === 'storage' && event.key === 'prp_system_config') {
        syncPublicMeta();
      }
    };
    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncPublicMeta();
    };
    const pollTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncPublicMeta();
    }, 15000);

    window.addEventListener('prp-admin-updated', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleResume);
    document.addEventListener('visibilitychange', handleResume);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.removeEventListener('prp-admin-updated', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, []);

  const unitAccounts = useMemo(() => {
    void usersRevision;
    if (serverMeta.connected && Array.isArray(serverMeta.units) && serverMeta.units.length > 0) {
      return serverMeta.units.filter((acc) => acc.status !== 'Nonaktif');
    }
    return readMergedUsers().filter((acc) => acc.status !== 'Nonaktif');
  }, [usersRevision, serverMeta.connected, serverMeta.units]);

  const defaultAccount = useMemo(
    () =>
      unitAccounts.find((acc) => acc.email.toLowerCase() === 'admin@itpln.ac.id')
      || unitAccounts[0]
      || mockAccounts[0],
    [unitAccounts, mockAccounts],
  );

  const [email, setEmail] = useState(() => defaultAccount?.email || 'admin@itpln.ac.id');
  const [emailSyncNonce, setEmailSyncNonce] = useState(0);
  const [manualEmailEditable, setManualEmailEditable] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [errorSeq, setErrorSeq] = useState(0);
  const [loginToast, setLoginToast] = useState(null);
  const [lockoutMeta, setLockoutMeta] = useState({ remainingAttempts: null, retryAfterSec: 0 });
  const [focusedField, setFocusedField] = useState(null);

  const containerRef = useRef(null);
  const emailInputRef = useRef(null);
  const passwordInputRef = useRef(null);
  const errorAlertRef = useRef(null);
  const isInitialUnitSwitchRef = useRef(true);
  const lastSelectedUnitEmailRef = useRef(defaultAccount?.email || 'admin@itpln.ac.id');
  const userEditingEmailRef = useRef(false);

  const matchedByEmail = unitAccounts.find(
    (acc) => acc.email.toLowerCase() === email.trim().toLowerCase(),
  );
  const activeAccount = matchedByEmail || defaultAccount;
  const selectedUnitKey = matchedByEmail?.email || '__custom__';

  const handleSelectUnitWorkAccount = (targetEmail) => {
    if (targetEmail === '__custom__') {
      lastSelectedUnitEmailRef.current = '';
      userEditingEmailRef.current = true;
      setManualEmailEditable(true);
      setEmail('');
      setEmailSyncNonce((n) => n + 1);
      setErrorMessage('');
      setLoginToast(null);
      setLockoutMeta({ remainingAttempts: null, retryAfterSec: 0 });
      clearRevokedNotice?.();
      window.setTimeout(() => {
        emailInputRef.current?.focus();
      }, 0);
      return;
    }
    const found = unitAccounts.find((acc) => acc.email.toLowerCase() === targetEmail.toLowerCase());
    if (!found) return;
    lastSelectedUnitEmailRef.current = found.email;
    userEditingEmailRef.current = false;
    setManualEmailEditable(false);
    setEmail(found.email);
    setEmailSyncNonce((n) => n + 1);
    if (emailInputRef.current) {
      emailInputRef.current.value = found.email;
    }
    setErrorMessage('');
    setLoginToast(null);
    setLockoutMeta({ remainingAttempts: null, retryAfterSec: 0 });
    clearRevokedNotice?.();
  };

  useEffect(() => {
    if (!errorMessage) return undefined;
    const raf = requestAnimationFrame(() => {
      errorAlertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      errorAlertRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [errorMessage, errorSeq]);

  useEffect(() => {
    if (!loginToast) return undefined;
    const t = window.setTimeout(() => setLoginToast(null), 8000);
    return () => window.clearTimeout(t);
  }, [loginToast]);

  const isLockoutCountdownRunning = lockoutMeta.retryAfterSec > 0;
  useEffect(() => {
    if (!isLockoutCountdownRunning) return undefined;
    const t = window.setInterval(() => {
      setLockoutMeta((prev) => (
        prev.retryAfterSec > 1
          ? { ...prev, retryAfterSec: prev.retryAfterSec - 1 }
          : { remainingAttempts: null, retryAfterSec: 0 }
      ));
    }, 1000);
    return () => window.clearInterval(t);
  }, [isLockoutCountdownRunning]);

  // Koreografi masuk adaptif perangkat pada panel identitas kiri dan formulir autentikasi kanan.
  useEffect(() => {
    const rootEl = containerRef.current;
    if (!rootEl) return undefined;

    if (prefersReducedMotion()) {
      const allItems = gsap.utils.toArray('.stagger-left, .login-stagger, .morph-text-item', rootEl);
      if (allItems.length) {
        gsap.set(allItems, { opacity: 1, clearProps: 'transform' });
      }
      return undefined;
    }

    const mm = gsap.matchMedia();
    mm.add(
      {
        isDesktop: '(min-width: 1025px)',
        isCompact: '(max-width: 1024px)',
      },
      (context) => {
        const { isDesktop } = context.conditions;
        const shiftY = isDesktop ? 14 : 8;

        if (isDesktop) {
          const leftItems = gsap.utils.toArray('.stagger-left', rootEl);
          if (leftItems.length) {
            gsap.fromTo(
              leftItems,
              { y: shiftY, opacity: 0 },
              {
                y: 0,
                opacity: 1,
                duration: 0.44,
                stagger: 0.04,
                ease: 'expo.out',
                clearProps: 'transform',
                overwrite: 'auto',
              },
            );
          }
        }

        const rightItems = gsap.utils.toArray('.login-stagger', rootEl);
        if (rightItems.length) {
          gsap.fromTo(
            rightItems,
            { y: shiftY, opacity: 0 },
            {
              y: 0,
              opacity: 1,
              duration: 0.44,
              stagger: 0.04,
              ease: 'expo.out',
              clearProps: 'transform',
              overwrite: 'auto',
            },
          );
        }
      },
      rootEl,
    );

    return () => {
      mm.revert();
    };
  }, []);

  // Penyegaran halus deskripsi otoritas unit kerja saat pemilih unit berubah.
  useEffect(() => {
    if (isInitialUnitSwitchRef.current) {
      isInitialUnitSwitchRef.current = false;
      return undefined;
    }
    const rootEl = containerRef.current;
    if (!rootEl) return undefined;
    const morphEls = gsap.utils.toArray('.morph-text-item', rootEl);
    if (!morphEls.length) return undefined;

    if (prefersReducedMotion()) {
      gsap.set(morphEls, { opacity: 1, clearProps: 'transform' });
      return undefined;
    }

    gsap.fromTo(
      morphEls,
      { y: 5, opacity: 0.7 },
      {
        y: 0,
        opacity: 1,
        duration: 0.22,
        stagger: 0.02,
        ease: 'power2.out',
        clearProps: 'transform',
        overwrite: 'auto',
      },
    );
    return undefined;
  }, [selectedUnitKey]);

  const surfaceLoginError = (msg, { isMaintenance = false, isServerBusy = false, detail = '' } = {}) => {
    const cleanMsg = String(msg || 'Gagal melakukan autentikasi. Periksa kembali kredensial akun KPI Anda.');
    const nextSeq = Date.now();
    setErrorMessage(cleanMsg);
    setErrorSeq(nextSeq);
    setLoginToast({
      id: nextSeq,
      title: isMaintenance
        ? 'Akses Masuk Ditolak (Mode Pemeliharaan)'
        : isServerBusy
          ? 'Sinkronisasi Server Sedang Sibuk'
          : 'Gagal Masuk Portal KPI',
      message: cleanMsg,
      detail,
      isMaintenance,
      isServerBusy,
    });
  };

  const isValidEmailShape = (rawValue) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(rawValue ?? '').trim());

  const isAutofillNoiseEmail = (rawValue) => {
    const trimmed = String(rawValue ?? '').trim();
    if (!trimmed) return false;
    if (/\s/.test(trimmed) && !trimmed.includes('@')) return true;
    return !isValidEmailShape(trimmed) && !userEditingEmailRef.current;
  };

  const getAuthoritativeEmail = () => {
    const fromState = String(email ?? '').trim();
    if (isValidEmailShape(fromState)) return fromState;
    const fromRef = String(lastSelectedUnitEmailRef.current ?? '').trim();
    if (isValidEmailShape(fromRef)) return fromRef;
    return defaultAccount?.email || 'admin@itpln.ac.id';
  };

  const enforceCleanDomEmail = () => {
    const domEl = emailInputRef.current;
    if (!domEl || userEditingEmailRef.current) return;
    const domVal = String(domEl.value || '').trim();
    const expected = getAuthoritativeEmail();
    if (selectedUnitKey !== '__custom__' && expected && domVal !== expected) {
      domEl.value = expected;
      if (email !== expected) setEmail(expected);
      return;
    }
    if (isAutofillNoiseEmail(domVal) && expected && isValidEmailShape(expected)) {
      domEl.value = expected;
      if (email !== expected) setEmail(expected);
    }
  };

  const enforceCleanDomEmailRef = useRef(null);
  useEffect(() => {
    enforceCleanDomEmailRef.current = enforceCleanDomEmail;
  });

  // Sinkronkan ref otoritatif setiap kali email cocok dengan akun terdaftar
  useEffect(() => {
    if (matchedByEmail?.email) {
      lastSelectedUnitEmailRef.current = matchedByEmail.email;
    }
  }, [matchedByEmail?.email]);

  // Penjaga sinkronisasi DOM pasca-mount dan perpindahan unit terhadap injeksi autofill Chromium non-email
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const timers = [0, 80, 250, 600, 1200, 2500].map((ms) => window.setTimeout(() => {
      enforceCleanDomEmailRef.current?.();
    }, ms));
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [email, selectedUnitKey, emailSyncNonce]);

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    clearRevokedNotice?.();
    setErrorMessage('');

    const rawDomEmail = String(emailInputRef.current?.value ?? '').trim();
    const fallbackStateEmail = String(email ?? '').trim();
    const authoritativeUnitEmail = String(lastSelectedUnitEmailRef.current ?? '').trim();
    let resolvedEmail = rawDomEmail || fallbackStateEmail;
    if (!isValidEmailShape(resolvedEmail)) {
      if (isValidEmailShape(fallbackStateEmail)) {
        resolvedEmail = fallbackStateEmail;
      } else if (selectedUnitKey !== '__custom__' && isValidEmailShape(authoritativeUnitEmail)) {
        resolvedEmail = authoritativeUnitEmail;
      } else if (isAutofillNoiseEmail(resolvedEmail) && isValidEmailShape(authoritativeUnitEmail)) {
        resolvedEmail = authoritativeUnitEmail;
      }
    }
    const resolvedPassword = String(passwordInputRef.current?.value ?? password ?? '');
    if (emailInputRef.current && emailInputRef.current.value !== resolvedEmail) {
      emailInputRef.current.value = resolvedEmail;
    }
    if (resolvedEmail !== email) setEmail(resolvedEmail);
    if (resolvedPassword !== password) setPassword(resolvedPassword);

    if (!resolvedEmail || !isValidEmailShape(resolvedEmail)) {
      surfaceLoginError('Format email unit kerja tidak valid. Gunakan alamat email resmi @itpln.ac.id.');
      userEditingEmailRef.current = true;
      setManualEmailEditable(true);
      emailInputRef.current?.focus();
      return;
    }
    if (!resolvedPassword) {
      surfaceLoginError('Kata sandi wajib diisi sebelum masuk ke Portal KPI.');
      passwordInputRef.current?.focus();
      return;
    }

    setLoading(true);
    setLoadingStage('Memverifikasi kredensial akun...');
    setLoginToast(null);

    try {
      const result =
        typeof authenticate === 'function'
          ? await authenticate(resolvedEmail, resolvedPassword, {
              onProgress: (stageText) => {
                if (stageText) setLoadingStage(stageText);
              },
            })
          : login(resolvedEmail, resolvedPassword);

      if (!result?.success) {
        setLoading(false);
        setLoadingStage('');
        const isMaint = Boolean(result?.maintenanceMode || result?.code === 'MAINTENANCE_MODE');
        const isServerBusy = !isMaint && (
          result?.code === 'STORAGE_LOCK_BUSY'
          || result?.code === 'REMOTE_SYNC_UNAVAILABLE'
          || result?.status === 503
        );
        if (isMaint) {
          setServerMeta((prev) => ({
            ...prev,
            maintenanceMode: true,
            maintenanceMessage: result?.maintenanceMessage || prev.maintenanceMessage,
          }));
        }
        const msg = isMaint
          ? (result?.message || 'Akses masuk ditolak: Sistem sedang dalam Mode Pemeliharaan dan sementara hanya dapat diakses Administrator Sistem.')
          : isServerBusy
            ? (result?.message || 'Server pusat sedang sibuk menyinkronkan data. Silakan klik tombol Masuk sekali lagi dalam beberapa detik.')
            : (result?.message || 'Gagal melakukan autentikasi. Periksa kembali kredensial akun KPI Anda.');
        surfaceLoginError(msg, {
          isMaintenance: isMaint,
          isServerBusy,
          detail: isMaint
            ? (result?.maintenanceMessage || serverMeta.maintenanceMessage || '')
            : isServerBusy
              ? 'Sistem telah mencoba ulang secara otomatis. Klik tombol Masuk kembali dalam 2-3 detik.'
              : '',
        });
        setLockoutMeta({
          remainingAttempts: typeof result?.remainingAttempts === 'number' ? result.remainingAttempts : null,
          retryAfterSec: Number(result?.retryAfterSec) || 0,
        });
        return;
      }

      setLoadingStage('Autentikasi berhasil, membuka portal...');
      setLockoutMeta({ remainingAttempts: null, retryAfterSec: 0 });
      setLoginToast(null);
      const targetRoute = result.user?.role === 'superadmin_prp'
        ? '/internal/admin'
        : result.user?.role === 'pimpinan'
          ? '/internal/executive'
          : result.user?.role === 'spi'
            ? '/internal/spi-rekap'
            : '/internal/dashboard';
      navigate(targetRoute);
    } catch (err) {
      setLoading(false);
      setLoadingStage('');
      surfaceLoginError(err?.message || 'Terjadi gangguan jaringan saat menghubungi server autentikasi.');
    }
  };

  const submitLabel = loading
    ? (loadingStage || 'Memverifikasi Kredensial...')
    : !matchedByEmail
      ? 'Masuk ke Portal KPI'
      : activeAccount.role === 'superadmin_prp'
        ? 'Masuk sebagai Admin'
        : activeAccount.role === 'pimpinan'
          ? `Masuk Dashboard Eksekutif (${activeAccount.shortName || activeAccount.name})`
          : activeAccount.role === 'spi'
            ? 'Masuk Akun Unit SPI'
            : `Masuk Portal KPI (${activeAccount.shortName || activeAccount.unit || activeAccount.name})`;

  const formatUnitOptionLabel = (acc) => {
    const codeTag = acc.role === 'superadmin_prp'
      ? 'Admin'
      : acc.role === 'pimpinan'
        ? `Pimpinan - ${acc.shortName || acc.name}`
        : (acc.shortName || acc.picCodes?.[0] || acc.name);
    return `${codeTag} (${acc.email})`;
  };

  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        minHeight: '100dvh',
        width: '100%',
        overflowX: 'hidden',
        background: '#ffffff',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        position: 'relative',
      }}
    >
      <style>{`
        .corp-field-wrap {
          position: relative;
          border-bottom: 1.5px solid #64748B;
          transition: border-color 0.2s ease;
        }
        .corp-field-line {
          position: absolute;
          bottom: -1.5px;
          left: 0;
          right: 0;
          height: 2px;
          background: #094E68;
          transform-origin: left center;
          transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
          pointer-events: none;
        }
        .corp-input {
          width: 100%;
          min-height: 46px;
          padding: 0.75rem 0.25rem;
          background: transparent;
          border: none;
          font-size: 1rem;
          font-weight: 500;
          color: #072534;
          border-radius: 6px;
        }
        .corp-input:focus {
          outline: none;
        }
        .corp-input:focus-visible,
        .pw-toggle-btn:focus-visible,
        .submit-corp-btn:focus-visible,
        a.login-back-pill:focus-visible,
        a.mobile-back-link:focus-visible {
          outline: 2px solid #072534;
          outline-offset: 2px;
          box-shadow: 0 0 0 2px #FFFFFF, 0 0 0 4px #0E7480;
        }
        .corp-input::placeholder {
          color: #475569;
          letter-spacing: normal;
        }
        .pw-toggle-btn {
          position: absolute;
          right: 0;
          top: 50%;
          transform: translateY(-50%);
          min-width: 44px;
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: none;
          border-radius: 6px;
          color: #334155;
          cursor: pointer;
          padding: 0;
          transition: color 0.18s ease, background-color 0.18s ease;
        }
        .pw-toggle-btn:hover {
          color: #072534;
          background: #EDF3F6;
        }
        @keyframes performaAutofillDetect {
          from { opacity: 0.999; }
          to { opacity: 1; }
        }
        input:-webkit-autofill,
        input:-webkit-autofill:hover,
        input:-webkit-autofill:focus,
        input:-webkit-autofill:active {
          -webkit-box-shadow: 0 0 0 30px #ffffff inset !important;
          -webkit-text-fill-color: #072534 !important;
        }
        #email-input:-webkit-autofill,
        #email-input:-webkit-autofill:hover,
        #email-input:-webkit-autofill:focus {
          animation-name: performaAutofillDetect;
          animation-duration: 0.01s;
        }
        a.login-back-pill {
          display: inline-flex;
          align-items: center;
          gap: 0.55rem;
          min-height: 44px;
          color: #ffffff !important;
          text-decoration: none;
          font-size: 0.78rem;
          font-weight: 600;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          padding: 0.55rem 1.1rem;
          border-radius: 6px;
          background: #062C3D;
          border: 1.5px solid rgba(197, 222, 232, 0.55);
          transition: background-color 0.2s ease, border-color 0.2s ease;
        }
        a.login-back-pill:hover,
        a.login-back-pill:focus-visible,
        a.login-back-pill:active,
        a.login-back-pill * {
          color: #ffffff !important;
        }
        a.login-back-pill:hover {
          background: #094E68;
          border-color: #ffffff;
        }
        .submit-corp-btn {
          margin-top: 0.25rem;
          min-height: 48px;
          padding: 0.9rem 1.5rem;
          background: #094E68;
          color: #ffffff !important;
          border: 1px solid #094E68;
          border-radius: 6px;
          font-size: 0.82rem;
          font-weight: 700;
          letter-spacing: 0.03em;
          text-transform: uppercase;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.65rem;
          transition: background-color 0.2s ease, border-color 0.2s ease;
        }
        .submit-corp-btn:hover:not(:disabled) {
          background: #072534;
          border-color: #072534;
          color: #ffffff !important;
        }
        a.mobile-back-link {
          display: inline-flex;
          align-items: center;
          gap: 0.45rem;
          min-height: 44px;
          padding: 0.48rem 0.9rem;
          border-radius: 8px;
          border: 1px solid rgba(197, 222, 232, 0.45);
          background: rgba(6, 44, 61, 0.78);
          color: #ffffff !important;
          text-decoration: none;
          font-size: 0.74rem;
          font-weight: 700;
          letter-spacing: 0.05em;
          text-transform: uppercase;
          transition: background-color 0.2s ease, border-color 0.2s ease;
        }
        a.mobile-back-link * {
          color: #ffffff !important;
        }
        a.mobile-back-link:hover {
          background: #094E68;
          border-color: #ffffff;
          color: #ffffff !important;
        }
        .login-mobile-bg,
        .login-mobile-scrim,
        .login-mobile-hero {
          display: none;
        }
        @keyframes loginSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes loginProgressSlide {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }
        .login-spin-icon {
          animation: loginSpin 0.85s linear infinite;
          flex-shrink: 0;
        }
        .login-progress-track {
          position: relative;
          width: 100%;
          height: 4px;
          border-radius: 999px;
          background: #D8E4EA;
          overflow: hidden;
        }
        .login-progress-bar {
          position: absolute;
          top: 0;
          left: 0;
          width: 42%;
          height: 100%;
          border-radius: 999px;
          background: linear-gradient(90deg, #094E68 0%, #0E7480 65%, #38BDF8 100%);
          animation: loginProgressSlide 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .corp-field-wrap,
          .corp-field-line,
          .pw-toggle-btn,
          .submit-corp-btn,
          a.login-back-pill,
          a.mobile-back-link {
            transition: none !important;
          }
          .login-spin-icon,
          .login-progress-bar {
            animation: none !important;
          }
          .login-progress-bar {
            width: 100% !important;
            transform: none !important;
          }
        }
        @media (max-width: 1024px) {
          .login-left-pane {
            display: none !important;
          }
          .login-right-pane {
            background: #062C3D !important;
            flex-direction: column !important;
            align-items: center !important;
            justify-content: flex-start !important;
            padding: max(1.25rem, calc(env(safe-area-inset-top, 0px) + 0.85rem)) 1.5rem max(2.25rem, calc(env(safe-area-inset-bottom, 0px) + 1.5rem)) !important;
            min-height: 100dvh;
            box-sizing: border-box;
          }
          .login-mobile-bg {
            display: block !important;
            position: fixed;
            inset: 0;
            background-image: url(/pln_view.jpg);
            background-size: cover;
            background-position: center 22%;
            z-index: 0;
            pointer-events: none;
          }
          .login-mobile-scrim {
            display: block !important;
            position: fixed;
            inset: 0;
            background: linear-gradient(
              180deg,
              rgba(6, 44, 61, 0.56) 0%,
              rgba(6, 44, 61, 0.78) 28%,
              rgba(6, 44, 61, 0.93) 58%,
              rgba(5, 32, 46, 0.98) 100%
            );
            z-index: 1;
            pointer-events: none;
          }
          .login-mobile-hero {
            display: flex !important;
            flex-direction: column;
            gap: 1.05rem;
            width: 100%;
            max-width: 520px;
            position: relative;
            z-index: 2;
            padding: 0.15rem 0.1rem 1.2rem;
            color: #ffffff;
            box-sizing: border-box;
          }
          .login-desktop-brand {
            display: none !important;
          }
          .right-inner-wrap {
            position: relative;
            z-index: 2;
            width: 100% !important;
            max-width: 520px !important;
            margin: 0 !important;
            background: #ffffff;
            border: 1px solid rgba(197, 222, 232, 0.34);
            border-radius: 16px;
            padding: 1.9rem 1.85rem 1.65rem;
            box-shadow: 0 22px 48px rgba(4, 24, 34, 0.34);
            box-sizing: border-box;
          }
        }
        @media (max-width: 640px) {
          .login-right-pane {
            padding: max(0.85rem, calc(env(safe-area-inset-top, 0px) + 0.65rem)) 0.85rem max(1.65rem, calc(env(safe-area-inset-bottom, 0px) + 1.15rem)) !important;
          }
          .login-mobile-hero {
            gap: 0.8rem;
            padding: 0.1rem 0.15rem 0.95rem;
            max-width: 100%;
          }
          .login-mobile-tagline {
            font-size: 0.79rem !important;
          }
          .right-inner-wrap {
            max-width: 100% !important;
            border-radius: 14px;
            padding: 1.35rem 1.1rem 1.3rem;
          }
          .login-heading {
            font-size: clamp(1.42rem, 6vw, 1.8rem) !important;
          }
          .login-subtitle {
            font-size: 0.84rem !important;
            margin-bottom: 1.05rem !important;
          }
          .login-unit-select {
            font-size: 1rem !important;
            min-height: 46px !important;
          }
        }
      `}</style>

      <div
        className="login-left-pane"
        style={{
          flex: 1.14,
          position: 'relative',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 'clamp(2.25rem, 3.8vw, 3.5rem)',
          color: '#ffffff',
          background: '#062C3D',
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: 'url(/pln_view.jpg)',
            backgroundSize: 'cover',
            backgroundPosition: 'center 28%',
            zIndex: 0,
          }}
        />

        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'linear-gradient(180deg, rgba(6, 44, 61, 0.86) 0%, rgba(6, 44, 61, 0.78) 38%, rgba(6, 44, 61, 0.9) 70%, rgba(6, 44, 61, 0.96) 100%)',
            zIndex: 1,
          }}
        />

        <div style={{ position: 'relative', zIndex: 5, display: 'flex', justifyContent: 'flex-start' }}>
          <Link to="/" className="stagger-left login-back-pill">
            <ArrowLeft size={15} />
            <span>Beranda Publik</span>
          </Link>
        </div>

        <div style={{ position: 'relative', zIndex: 5, maxWidth: '560px' }}>
          <div
            className="stagger-left"
            style={{
              fontFamily: 'var(--ent-mono)',
              fontSize: '0.7rem',
              fontWeight: 800,
              letterSpacing: '0.09em',
              textTransform: 'uppercase',
              color: '#B8D4E0',
              marginBottom: '0.75rem',
            }}
          >
            {serverMeta.institutionName || 'Institut Teknologi PLN'} · Tata Kelola Berbasis Unit Kerja
          </div>

          <h2
            className="stagger-left"
            style={{
              fontFamily: "'Outfit', sans-serif",
              fontSize: 'clamp(2.1rem, 3.3vw, 3rem)',
              fontWeight: 800,
              letterSpacing: '-0.035em',
              lineHeight: 1.08,
              margin: '0 0 0.75rem',
              color: '#ffffff',
            }}
          >
            Satu akun per Unit Kerja,
            <br />
            tanggung jawab terukur.
          </h2>

          <p
            className="stagger-left"
            style={{
              fontSize: '0.92rem',
              color: '#C5DEE8',
              lineHeight: 1.65,
              margin: '0 0 1.45rem',
            }}
          >
            Setiap indikator dikelola oleh 1 PIC Utama sebagai penanggung jawab pengisian data dan dokumen bukti, sementara unit kolaborator tercatat sebagai Co-PIC tanpa duplikasi akun maupun tumpang tindih isian.
          </p>

          <div
            className="stagger-left"
            style={{
              border: '1px solid rgba(197, 222, 232, 0.34)',
              borderRadius: '8px',
              padding: '1.25rem 1.35rem',
              background: 'rgba(6, 44, 61, 0.94)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <div
              className="morph-text-item"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: '0.75rem',
                marginBottom: '0.75rem',
              }}
            >
              <div>
                <div
                  style={{
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.64rem',
                    color: '#B8D4E0',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                  }}
                >
                  Unit Kerja Terpilih
                </div>
                <div
                  style={{
                    fontSize: '0.98rem',
                    fontWeight: 800,
                    color: '#ffffff',
                    marginTop: '3px',
                    fontFamily: "'Outfit', sans-serif",
                  }}
                >
                  {matchedByEmail ? (matchedByEmail.unit || matchedByEmail.name) : (email.trim() || 'Input Email Manual')}
                </div>
              </div>

              <strong
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.68rem',
                  fontWeight: 800,
                  letterSpacing: '0.05em',
                  color: '#B8D4E0',
                  flexShrink: 0,
                }}
              >
                {!matchedByEmail
                  ? 'EMAIL MANUAL'
                  : activeAccount.role === 'superadmin_prp'
                    ? 'OTORITAS ADMIN'
                    : activeAccount.role === 'pimpinan'
                      ? 'PIMPINAN · HANYA LIHAT'
                      : activeAccount.role === 'spi'
                        ? 'UNIT SPI · REKAP & INPUT'
                        : activeAccount.picCodes?.length
                          ? `KODE PIC: ${activeAccount.picCodes[0]}`
                          : 'UNIT KPI AKTIF'}
              </strong>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(197, 222, 232, 0.25)' }}>
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    marginBottom: '0.25rem',
                    color: '#C5DEE8',
                  }}
                >
                  <Check size={14} />
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                    Otoritas Portal KPI
                  </span>
                </div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, fontFamily: "'Outfit', sans-serif", color: '#ffffff' }}>
                  {!matchedByEmail
                    ? 'Sesuai Akun Email Terdaftar'
                    : activeAccount.role === 'superadmin_prp'
                      ? 'Review, Sahkan, & Batal Sahkan'
                      : activeAccount.role === 'pimpinan'
                        ? 'Dashboard Eksekutif & Skor Institusi (Hanya Lihat)'
                        : activeAccount.role === 'spi'
                          ? 'Rekap Tervalidasi & Input Mandiri SPI'
                          : `Inputan & Dashboard KPI (${(activeAccount.picCodes || []).join(', ') || 'PIC'})`}
                </div>
              </div>

              <div style={{ borderLeft: '1px solid rgba(197, 222, 232, 0.28)', paddingLeft: '1rem' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    marginBottom: '0.25rem',
                    color: '#C5DEE8',
                  }}
                >
                  <ShieldCheck size={14} />
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                    Isolasi Sesi Multi-Tab
                  </span>
                </div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, fontFamily: "'Outfit', sans-serif", color: '#ffffff' }}>
                  Aman Lintas Tab &amp; Deteksi Sesi Ganda
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div
        className="login-right-pane"
        style={{
          flex: 1,
          background: '#ffffff',
          color: '#072534',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'center',
          padding: 'clamp(2rem, 4vw, 3.5rem) clamp(1.25rem, 4vw, 3rem)',
          position: 'relative',
          overflowY: 'auto',
        }}
      >
        {loginToast && (
          <div
            key={loginToast.id}
            role="alert"
            aria-live="assertive"
            style={{
              position: 'fixed',
              top: '1rem',
              right: '1rem',
              left: 'auto',
              zIndex: 10020,
              maxWidth: '440px',
              width: 'calc(100vw - 2rem)',
              padding: '0.9rem 1rem',
              borderRadius: '8px',
              background: loginToast.isMaintenance
                ? '#78350F'
                : loginToast.isServerBusy
                  ? '#094E68'
                  : '#991B1B',
              border: loginToast.isMaintenance
                ? '1px solid #F59E0B'
                : loginToast.isServerBusy
                  ? '1px solid #38BDF8'
                  : '1px solid #F87171',
              color: '#FFFFFF',
              boxShadow: '0 12px 32px rgba(7, 37, 52, 0.28)',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.65rem',
            }}
          >
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
            <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: '0.2rem' }}>
              <strong style={{ fontSize: '0.82rem', lineHeight: 1.3 }}>{loginToast.title}</strong>
              <span style={{ fontSize: '0.78rem', lineHeight: 1.45, opacity: 0.96 }}>{loginToast.message}</span>
              {loginToast.detail && (
                <span style={{ fontSize: '0.72rem', lineHeight: 1.4, opacity: 0.85 }}>{loginToast.detail}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLoginToast(null)}
              aria-label="Tutup pemberitahuan kesalahan login"
              style={{
                background: 'transparent',
                border: 'none',
                color: '#FFFFFF',
                cursor: 'pointer',
                fontSize: '0.8rem',
                fontWeight: 800,
                padding: '0.15rem 0.35rem',
                flexShrink: 0,
              }}
            >
              ×
            </button>
          </div>
        )}
        {loading && (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 10040,
              background: 'rgba(7, 37, 52, 0.42)',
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
                <Loader2 size={26} className="login-spin-icon" aria-hidden="true" />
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
                  Memproses Masuk Portal KPI
                </strong>
                <span style={{ fontSize: '0.82rem', color: '#334155', lineHeight: 1.45, fontWeight: 600 }}>
                  {loadingStage || 'Memverifikasi kredensial akun...'}
                </span>
                <span
                  style={{
                    marginTop: '0.15rem',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    color: '#094E68',
                  }}
                >
                  {email || activeAccount?.email || 'Portal Internal ITPLN'}
                </span>
              </div>
              <div className="login-progress-track" aria-hidden="true">
                <div className="login-progress-bar" />
              </div>
            </div>
          </div>
        )}
        <div className="login-mobile-bg" aria-hidden="true" />
        <div className="login-mobile-scrim" aria-hidden="true" />

        <div className="login-mobile-hero">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
            <Link to="/" className="mobile-back-link">
              <ArrowLeft size={15} />
              <span>Beranda</span>
            </Link>
            <span
              style={{
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.67rem',
                fontWeight: 700,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                color: '#C5DEE8',
                textAlign: 'right',
              }}
            >
              {serverMeta.activePeriodLabel || 'Portal Internal'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
            <div
              style={{
                width: '46px',
                height: '46px',
                borderRadius: '10px',
                background: '#FFFFFF',
                padding: '5px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxShadow: '0 6px 16px rgba(4, 24, 34, 0.28)',
              }}
            >
              <img
                src="/logo_pln.png"
                alt={`Logo ${serverMeta.institutionName || 'Institut Teknologi PLN'}`}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontFamily: "'Outfit', sans-serif",
                    fontSize: '1.15rem',
                    fontWeight: 800,
                    letterSpacing: '-0.02em',
                    color: '#FFFFFF',
                    lineHeight: 1.15,
                  }}
                >
                  PERFORMA ITPLN
                </span>
                <span
                  style={{
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.62rem',
                    fontWeight: 700,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                    color: '#C5DEE8',
                  }}
                >
                  PORTAL INTERNAL
                </span>
              </div>
              <div
                style={{
                  fontSize: '0.69rem',
                  fontWeight: 600,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                  color: '#C5DEE8',
                  marginTop: '3px',
                }}
              >
                {serverMeta.institutionName || 'Institut Teknologi PLN'}
              </div>
            </div>
          </div>

          <p
            className="login-mobile-tagline"
            style={{
              margin: 0,
              fontSize: '0.84rem',
              lineHeight: 1.5,
              color: '#E2F0F6',
              fontWeight: 500,
            }}
          >
            Satu akun per Unit Kerja, tanggung jawab terukur untuk evaluasi capaian KPI institusi.
          </p>
        </div>

        <div className="right-inner-wrap" style={{ width: '100%', maxWidth: '456px', margin: 'auto 0' }}>
          <div
            className="stagger-right login-stagger login-desktop-brand"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.9rem',
              marginBottom: '1.75rem',
            }}
          >
            <img src="/logo_pln.png" alt={`Logo ${serverMeta.institutionName || 'Institut Teknologi PLN'}`} style={{ height: '40px', width: 'auto' }} />
            <div style={{ height: '28px', width: '1px', background: '#D8E4EA' }} />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontFamily: "'Outfit', sans-serif",
                    fontSize: '1.05rem',
                    fontWeight: 800,
                    letterSpacing: '-0.02em',
                    color: '#072534',
                  }}
                >
                  PERFORMA ITPLN
                </span>
                <strong
                  style={{
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.64rem',
                    fontWeight: 800,
                    color: '#094E68',
                    letterSpacing: '0.05em',
                  }}
                >
                  PORTAL INTERNAL
                </strong>
              </div>
              <div
                style={{
                  fontSize: '0.65rem',
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: '#475569',
                  marginTop: '2px',
                }}
              >
                {serverMeta.institutionName || 'Institut Teknologi PLN'}
              </div>
            </div>
          </div>

          <div>
            <h1
              className="stagger-right login-stagger login-heading"
              style={{
                fontFamily: "'Outfit', sans-serif",
                fontSize: 'clamp(1.9rem, 3vw, 2.35rem)',
                fontWeight: 800,
                color: '#072534',
                letterSpacing: '-0.035em',
                margin: '0 0 0.4rem',
                lineHeight: 1.1,
              }}
            >
              Masuk per Unit Kerja.
            </h1>
            <p
              className="stagger-right login-stagger login-subtitle"
              style={{
                color: '#334155',
                fontSize: '0.9rem',
                margin: '0 0 1.35rem',
                lineHeight: 1.55,
              }}
            >
              Pilih Unit Kerja Anda atau masukkan alamat email resmi unit beserta kata sandi untuk mengakses modul kinerja.
            </p>

            {serverMeta.maintenanceMode && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginBottom: '1.1rem',
                  padding: '0.78rem 0.95rem',
                  borderRadius: '8px',
                  background: '#FFFBEB',
                  border: '1px solid #F59E0B',
                  color: '#78350F',
                  fontSize: '0.78rem',
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ display: 'block', marginBottom: '0.18rem' }}>
                  Mode Pemeliharaan Sistem Sedang Aktif
                </strong>
                <span>
                  {serverMeta.maintenanceMessage || 'Hanya akun Admin yang dapat masuk selama pembaruan sistem berlangsung.'}
                </span>
              </div>
            )}

            <div
              className="stagger-right login-stagger"
              style={{
                marginBottom: '1.35rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.45rem',
                padding: '0.85rem 0.95rem',
                background: '#F7FAFB',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <label
                  htmlFor="unit-kerja-select"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    color: '#072534',
                    cursor: 'pointer',
                  }}
                >
                  <Building2 size={15} color="#094E68" />
                  <span>Pilih Unit Kerja</span>
                </label>
                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', color: '#094E68', fontWeight: 700 }}>
                  {unitAccounts.length} Unit Terdaftar
                </span>
              </div>

              <select
                id="unit-kerja-select"
                name="unitKerja"
                autoComplete="off"
                className="ent-select login-unit-select"
                disabled={loading}
                value={matchedByEmail ? matchedByEmail.email : '__custom__'}
                onChange={(e) => handleSelectUnitWorkAccount(e.target.value)}
                style={{ minHeight: '44px', background: '#FFFFFF', fontSize: '0.83rem', fontWeight: 700, width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}
              >
                <option value="__custom__">
                  Input Email Manual...
                </option>
                {unitAccounts.map((acc) => (
                  <option key={acc.email} value={acc.email}>
                    {formatUnitOptionLabel(acc)}
                  </option>
                ))}
              </select>

              <div
                className="morph-text-item"
                style={{
                  marginTop: '0.2rem',
                  fontSize: '0.77rem',
                  color: '#334155',
                  lineHeight: 1.5,
                }}
              >
                {matchedByEmail ? (
                  <>
                    <strong style={{ color: '#094E68' }}>{matchedByEmail.unit || matchedByEmail.name}:</strong>{' '}
                    {matchedByEmail.description || 'Hak akses terisolasi sesuai tanggung jawab Unit Kerja.'}
                  </>
                ) : (
                  <span>
                    Menggunakan alamat email manual. Anda juga dapat memilih langsung dari daftar Unit Kerja di atas.
                  </span>
                )}
              </div>
            </div>

            <form
              method="post"
              autoComplete="off"
              noValidate
              aria-busy={loading}
              onSubmit={handleLoginSubmit}
              style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}
            >
              {/* Perangkap autofill tersembunyi agar pengelola sandi browser tidak menimpa kolom Email Unit Kerja yang dipilih */}
              <div
                aria-hidden="true"
                style={{
                  position: 'fixed',
                  left: '-9999px',
                  top: '-9999px',
                  width: '1px',
                  height: '1px',
                  overflow: 'hidden',
                  opacity: 0,
                  pointerEvents: 'none',
                }}
              >
                <input type="text" name="username" autoComplete="username" tabIndex={-1} defaultValue="" />
                <input type="password" name="password" autoComplete="current-password" tabIndex={-1} defaultValue="" />
              </div>

              <div className="stagger-right">
                <label
                  htmlFor="email-input"
                  style={{
                    display: 'block',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: focusedField === 'email' ? '#094E68' : '#475569',
                  }}
                >
                  Email Unit Kerja
                </label>
                <div className="corp-field-wrap">
                  <input
                    key={`${selectedUnitKey}-${emailSyncNonce}`}
                    ref={emailInputRef}
                    id="email-input"
                    name="unit_login_identifier"
                    type="text"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="off"
                    readOnly={selectedUnitKey !== '__custom__' && !manualEmailEditable}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    disabled={loading}
                    className="corp-input"
                    value={email}
                    onPointerDown={() => {
                      userEditingEmailRef.current = true;
                      if (!manualEmailEditable) setManualEmailEditable(true);
                    }}
                    onKeyDown={() => {
                      userEditingEmailRef.current = true;
                      if (!manualEmailEditable) setManualEmailEditable(true);
                    }}
                    onPaste={() => {
                      userEditingEmailRef.current = true;
                      if (!manualEmailEditable) setManualEmailEditable(true);
                    }}
                    onAnimationStart={(e) => {
                      if (e.animationName === 'performaAutofillDetect') {
                        enforceCleanDomEmail();
                      }
                    }}
                    onFocus={() => setFocusedField('email')}
                    onBlur={() => {
                      setFocusedField(null);
                      userEditingEmailRef.current = false;
                      if (matchedByEmail?.email) {
                        setManualEmailEditable(false);
                      }
                    }}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      const nativeInputType = e.nativeEvent?.inputType;
                      const isLikelyBrowserAutofill = !nativeInputType
                        || nativeInputType === 'insertReplacementText'
                        || !userEditingEmailRef.current
                        || (typeof document !== 'undefined' && document.activeElement !== emailInputRef.current);
                      if (
                        isLikelyBrowserAutofill
                        && (!isValidEmailShape(nextVal) || isAutofillNoiseEmail(nextVal))
                      ) {
                        const cleanExpected = getAuthoritativeEmail();
                        if (emailInputRef.current) {
                          emailInputRef.current.value = cleanExpected;
                        }
                        if (email !== cleanExpected) setEmail(cleanExpected);
                        return;
                      }
                      setEmail(nextVal);
                      if (errorMessage) setErrorMessage('');
                      if (revokedNotice) clearRevokedNotice?.();
                    }}
                    placeholder="unit@itpln.ac.id"
                  />
                  <div
                    className="corp-field-line"
                    style={{ transform: focusedField === 'email' ? 'scaleX(1)' : 'scaleX(0)' }}
                  />
                </div>
              </div>

              <div className="stagger-right">
                <label
                  htmlFor="pass-input"
                  style={{
                    display: 'block',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: focusedField === 'password' ? '#094E68' : '#475569',
                  }}
                >
                  Kata Sandi
                </label>
                <div className="corp-field-wrap">
                  <input
                    ref={passwordInputRef}
                    id="pass-input"
                    name="unit_access_secret"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    required
                    disabled={loading}
                    maxLength={256}
                    className="corp-input"
                    value={password}
                    onPointerDown={() => {
                      userEditingEmailRef.current = false;
                      if (selectedUnitKey !== '__custom__') setManualEmailEditable(false);
                      enforceCleanDomEmail();
                    }}
                    onFocus={() => {
                      setFocusedField('password');
                      userEditingEmailRef.current = false;
                      if (selectedUnitKey !== '__custom__') setManualEmailEditable(false);
                      enforceCleanDomEmail();
                    }}
                    onBlur={() => setFocusedField(null)}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      enforceCleanDomEmail();
                      if (errorMessage) setErrorMessage('');
                      if (revokedNotice) clearRevokedNotice?.();
                    }}
                    placeholder="Masukkan kata sandi"
                    style={{
                      paddingRight: '3rem',
                      letterSpacing: password && !showPassword ? '0.08em' : 'normal',
                    }}
                  />
                  <button
                    type="button"
                    className="pw-toggle-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                  <div
                    className="corp-field-line"
                    style={{ transform: focusedField === 'password' ? 'scaleX(1)' : 'scaleX(0)' }}
                  />
                </div>
                <p
                  style={{
                    margin: '0.45rem 0 0',
                    fontSize: '0.76rem',
                    color: '#475569',
                    lineHeight: 1.45,
                  }}
                >
                  Lupa kata sandi? Hubungi Admin Sistem KPI untuk reset kata sandi.
                  {' '}
                  <span style={{ display: 'block', marginTop: '0.2rem', fontSize: '0.72rem', color: '#334155', fontWeight: 600 }}>
                    {lockoutMeta.retryAfterSec > 0
                      ? `Akun sedang dikunci sementara (${lockoutMeta.retryAfterSec} detik tersisa).`
                      : lockoutMeta.remainingAttempts !== null
                        ? `Sisa percobaan login sebelum penguncian sementara: ${lockoutMeta.remainingAttempts} dari 5.`
                        : 'Batas keamanan: maksimal 5 percobaan gagal berturut-turut (kunci sementara 5 menit).'}
                  </span>
                </p>
              </div>

              {(revokedNotice || errorMessage) && (
                <div
                  key={`err-${errorSeq}`}
                  ref={errorAlertRef}
                  tabIndex={-1}
                  role="alert"
                  aria-live="assertive"
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.6rem',
                    padding: '0.8rem 1rem',
                    borderRadius: '8px',
                    background: '#FEF2F2',
                    border: '1px solid #FCA5A5',
                    color: '#991B1B',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    outline: 'none',
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <div style={{ display: 'grid', gap: '0.25rem' }}>
                    <span>{errorMessage || revokedNotice}</span>
                    {lockoutMeta.retryAfterSec > 0 && (
                      <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#991B1B' }}>
                        Tunggu {lockoutMeta.retryAfterSec} detik sebelum mencoba masuk kembali.
                      </span>
                    )}
                    {lockoutMeta.retryAfterSec <= 0 && lockoutMeta.remainingAttempts !== null && (
                      <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#991B1B' }}>
                        {lockoutMeta.remainingAttempts > 0
                          ? `Sisa percobaan sebelum penguncian sementara: ${lockoutMeta.remainingAttempts} dari 5 kali.`
                          : 'Batas percobaan tercapai. Akun dikunci sementara selama 5 menit.'}
                      </span>
                    )}
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                aria-busy={loading}
                title="Masuk ke Portal KPI"
                className="stagger-right login-stagger submit-corp-btn"
                style={{ cursor: loading ? 'wait' : 'pointer', opacity: loading ? 0.88 : 1 }}
              >
                {loading
                  ? <Loader2 size={17} className="login-spin-icon" aria-hidden="true" />
                  : <LogIn size={17} aria-hidden="true" />}
                <span className="morph-text-item">{submitLabel}</span>
              </button>

              {serverMeta.checked && (
                <div
                  style={{
                    marginTop: '0.55rem',
                    paddingTop: '0.75rem',
                    borderTop: '1px solid #E2ECF0',
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.67rem',
                    color: '#475569',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.4rem',
                  }}
                >
                  <span>
                    Server &amp; Basis Data:{' '}
                    <strong style={{ color: serverMeta.connected ? '#166534' : '#92400E' }}>
                      {serverMeta.connected ? `TERHUBUNG (${serverMeta.dbMode})` : 'MODE LURING'}
                    </strong>
                  </span>
                  {serverMeta.activePeriodLabel && (
                    <strong style={{ color: '#094E68' }}>{serverMeta.activePeriodLabel}</strong>
                  )}
                </div>
              )}
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
