import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Wrench, LogOut, KeyRound, Eye, EyeOff } from 'lucide-react';
import { minimumPasswordLength, notifyAdminUpdated, readSystemConfig, writeAudit } from '../../internal/adminStore';
import {
  bootstrapFromBackend,
  clearLocalKpiEntryCachesForForm,
  connectRealtimeEngine,
  flushPendingStorePushNow,
  loginViaBackend,
  logoutViaBackend,
  getAccessToken,
  setAccessToken,
  resetRealtimeSessionState,
  updateOwnProfileViaBackend,
  changeOwnPasswordViaBackend,
} from '../../../lib/realtimeSync';
import {
  readTabSessionUser,
  writeTabSessionUser,
  readTabWorkspace,
  writeTabWorkspace,
  readTabContext,
  writeTabContext,
  registerTabPresence,
  clearTabPresence,
  countAnyActiveLocalTabs,
  getConcurrentSessionAlert,
  clearConcurrentSessionAlert,
  emitConcurrentSessionAlert,
  subscribeConcurrentSessionAlert,
  subscribeSessionRevoked,
  fetchActiveSessionsList,
  revokeOtherConcurrentSessions,
  revokeAllActiveSessions,
  summarizeUserAgent,
} from '../../../lib/sessionIsolation';
import { unsubscribeWebPushOnLogout } from '../../../lib/pwaNotifications';
import { readScopedJson, writeScopedJson } from '../../../lib/scopedStorage';
import { AuthContext } from '../authContext';
import { MOCK_ACCOUNTS, portalsForRole, readMergedUsers } from '../authAccounts';

function isAccountActiveAndConsistent(account, sessionUser) {
  if (!account || account.status !== 'Aktif') return false;
  if (account.mustChangePassword && !sessionUser?.mustChangePassword) return false;
  if (!getAccessToken() && account.password && sessionUser?.password && account.password !== sessionUser.password) {
    return false;
  }
  return true;
}

function recordLocalUserLoginTimestamp(email, loginIso, isBackendSession = false) {
  if (!email) return;
  const cleanEmail = String(email).trim().toLowerCase();
  try {
    const raw = readScopedJson('prp_users', []);
    const arr = Array.isArray(raw) ? raw : [];
    let found = false;
    const next = arr.map((u) => {
      if (String(u?.email || '').toLowerCase() === cleanEmail) {
        found = true;
        const patched = { ...u, lastLoginAt: loginIso, lastActivity: loginIso };
        if (isBackendSession && !u?.passwordUpdatedByAdmin) {
          delete patched.password;
          patched.hasServerPassword = true;
        }
        return patched;
      }
      return u;
    });
    if (!found) {
      const base = MOCK_ACCOUNTS.find((a) => a.email.toLowerCase() === cleanEmail);
      if (base) {
        if (isBackendSession) {
          const { password: _omitted, ...safeBase } = base;
          next.push({ ...safeBase, hasServerPassword: true, status: 'Aktif', lastLoginAt: loginIso, lastActivity: loginIso });
        } else {
          next.push({ ...base, status: 'Aktif', lastLoginAt: loginIso, lastActivity: loginIso });
        }
      }
    }
    writeScopedJson('prp_users', next);
  } catch {
    // Abaikan kegagalan penulisan metadata lokal
  }
}

function clearSensitiveLocalCachesWhenIdle(hadBackendToken = false) {
  if (typeof localStorage === 'undefined') return;
  const alwaysRemoveKeys = [
    'prp_spi_audit_v1',
    'prp_audit',
    'prp_email_outbox_v1',
    'performa_seen_notif_ids_v1',
    'performa_user',
    'performa_access_token',
    'prp_access_token',
  ];
  const backendSyncedKeys = [
    'prp_kpi_distribution_v1',
    'prp_notifications_v1',
    'prp_broadcasts_v1',
  ];
  const keysToClear = hadBackendToken
    ? [...alwaysRemoveKeys, ...backendSyncedKeys]
    : alwaysRemoveKeys;
  keysToClear.forEach((key) => {
    try {
      localStorage.removeItem(key);
    } catch {
      // Abaikan kegagalan penghapusan item storage
    }
  });
  clearLocalKpiEntryCachesForForm();
}

export function AuthProvider({ children }) {
  const changedPasswordActor = useRef(null);
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [submittingPassword, setSubmittingPassword] = useState(false);
  const [systemConfigTick, setSystemConfigTick] = useState(0);
  const [concurrentSessionAlert, setConcurrentSessionAlert] = useState(() => getConcurrentSessionAlert());
  const [revokedNotice, setRevokedNotice] = useState('');

  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = readTabSessionUser();
      if (!saved?.email) return null;
      const account = readMergedUsers().find((user) => user.email === saved.email.toLowerCase());
      if (!isAccountActiveAndConsistent(account, saved)) return null;
      if (getAccessToken()) {
        const cleanAccount = { ...account };
        delete cleanAccount.password;
        return cleanAccount;
      }
      return saved.password && !account.password ? { ...account, password: saved.password } : account;
    } catch {
      return null;
    }
  });

  // Revalidasi akun tab ini sendiri tanpa terpengaruh login/logout akun berbeda di tab lain
  useEffect(() => {
    const revalidate = (event) => {
      if (event?.type === 'storage' && event.key && !['prp_users', 'prp_system_config'].includes(event.key)) {
        return;
      }
      setSystemConfigTick((v) => v + 1);
      setCurrentUser((previous) => {
        if (!previous) return null;
        const account = readMergedUsers().find((user) => user.email === previous.email.toLowerCase());
        if (!isAccountActiveAndConsistent(account, previous)) return null;
        const merged = !getAccessToken() && previous.password && !account.password
          ? { ...account, password: previous.password }
          : { ...account };
        if (getAccessToken()) {
          delete merged.password;
        }
        return JSON.stringify(merged) === JSON.stringify(previous) ? previous : merged;
      });
    };
    window.addEventListener('prp-admin-updated', revalidate);
    window.addEventListener('storage', revalidate);
    return () => {
      window.removeEventListener('prp-admin-updated', revalidate);
      window.removeEventListener('storage', revalidate);
    };
  }, []);

  useEffect(() => subscribeConcurrentSessionAlert(setConcurrentSessionAlert), []);

  const [activeWorkspace, setActiveWorkspace] = useState(() => {
    const saved = readTabWorkspace();
    return saved || 'kpi';
  });

  const [activeContext, setActiveContext] = useState(() => {
    const savedCtx = readTabContext();
    if (savedCtx === 'prp' || savedCtx === 'kpi') return savedCtx;
    const savedUser = readTabSessionUser();
    return savedUser?.role === 'superadmin_prp' ? 'prp' : 'kpi';
  });

  const effectiveWorkspace = useMemo(() => {
    void activeWorkspace;
    return 'kpi';
  }, [activeWorkspace]);

  const effectiveContext = useMemo(() => {
    if (!currentUser) return activeContext || 'kpi';
    if (currentUser.role === 'superadmin_prp') {
      return activeContext === 'kpi' ? 'kpi' : 'prp';
    }
    return 'kpi';
  }, [currentUser, activeContext]);

  useEffect(() => {
    writeTabSessionUser(currentUser || null);
  }, [currentUser]);

  useEffect(() => {
    writeTabWorkspace(effectiveWorkspace);
  }, [effectiveWorkspace]);

  useEffect(() => {
    writeTabContext(effectiveContext);
  }, [effectiveContext]);

  const logoutInFlightRef = useRef(false);

  const logout = useCallback(async ({ skipServerLogout = false } = {}) => {
    if (logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    const startedAt = Date.now();
    const priorToken = getAccessToken();
    try {
      if (!skipServerLogout) {
        // Batasi tunggu flush antrean agar klik pertama "Keluar" tidak tertahan berlama-lama di jaringan/lock server
        await Promise.race([
          flushPendingStorePushNow({ keepalive: true }).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 900)),
        ]);
      }
      // Jika pengguna sudah terlanjur login ulang dengan token baru saat flush berjalan, jangan hapus sesi baru
      if (priorToken && getAccessToken() && getAccessToken() !== priorToken) {
        return;
      }
      resetRealtimeSessionState();
      // Selalu bersihkan token tab (termasuk saat skipServerLogout: true pasca-eviction maintenance)
      // agar tidak menyisakan token basi pada /login yang menahan pembaruan metadata publik.
      setAccessToken('');
      clearTabPresence();
      const otherActiveTabs = countAnyActiveLocalTabs();
      if (otherActiveTabs === 0) {
        unsubscribeWebPushOnLogout(priorToken).catch(() => undefined);
        clearSensitiveLocalCachesWhenIdle(Boolean(priorToken));
      }
      if (!skipServerLogout) {
        // Tunggu pemutusan sesi server (maks. 650ms) + pastikan animasi proses keluar tampil halus dan terbaca
        const backendLogoutPromise = logoutViaBackend(priorToken).catch(() => undefined);
        const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        const minVisualMs = reducedMotion ? 0 : 380;
        await Promise.race([
          backendLogoutPromise,
          new Promise((resolve) => setTimeout(resolve, 650)),
        ]);
        const elapsed = Date.now() - startedAt;
        if (minVisualMs > elapsed) {
          await new Promise((resolve) => setTimeout(resolve, minVisualMs - elapsed));
        }
      }
      // Hapus sesi lokal setelah server revocation selesai / melampaui batas aman agar transisi ke /login bersih
      writeTabSessionUser(null);
      writeTabWorkspace('kpi');
      writeTabContext('kpi');
      setCurrentUser(null);
      setActiveWorkspace('kpi');
      setActiveContext('kpi');
    } finally {
      logoutInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    return subscribeSessionRevoked((detail) => {
      setRevokedNotice(detail?.reason || 'Sesi ini diakhiri dari perangkat atau tab lain.');
      logout({ skipServerLogout: true });
    });
  }, [logout]);

  const finalizeSessionForUser = (userObj, accessToken = '', concurrentInfo = null) => {
    const normalizedRole = userObj.role || 'kpi_only';
    const loginIso = new Date().toISOString();
    const sessionUser = {
      ...userObj,
      lastLoginAt: userObj.lastLoginAt || loginIso,
      allowedPortals: ['kpi'],
    };
    if (accessToken) {
      delete sessionUser.password;
      sessionUser.hasServerPassword = true;
    }
    setRevokedNotice('');
    setCurrentUser(sessionUser);
    writeTabSessionUser(sessionUser);
    recordLocalUserLoginTimestamp(sessionUser.email, sessionUser.lastLoginAt, Boolean(accessToken));
    // Pada sesi backend, server sudah mencatat LOGIN_BERHASIL di SQLite; hindari writeAudit lokal yang memicu push prp_users sebelum bootstrap
    if (!accessToken) {
      writeAudit(
        'LOGIN_BERHASIL',
        `Login berhasil (${sessionUser.role === 'superadmin_prp' ? 'Admin' : (sessionUser.unit || sessionUser.name)}) pada ${new Date(loginIso).toLocaleString('id-ID')}`,
        sessionUser.email,
      );
    }

    registerTabPresence(sessionUser, accessToken);

    if (concurrentInfo && Number(concurrentInfo.count) > 1) {
      const other = Array.isArray(concurrentInfo.otherSessions) ? concurrentInfo.otherSessions[0] : null;
      const devLabel = summarizeUserAgent(other?.userAgent || '');
      emitConcurrentSessionAlert({
        email: sessionUser.email,
        activeCount: concurrentInfo.count,
        sessionJtis: Array.isArray(concurrentInfo.sessionJtis) ? concurrentInfo.sessionJtis : [],
        otherDevice: other?.ip ? `${devLabel} · IP ${other.ip}` : devLabel,
        otherIp: other?.ip || '',
        detectedAt: loginIso,
        reason: `Akun ${sessionUser.email} sudah sedang login dan aktif di sesi lain.`,
      });
    }

    if (normalizedRole === 'superadmin_prp') {
      setActiveWorkspace('kpi');
      setActiveContext('prp');
      return {
        success: true,
        user: sessionUser,
        requiresWorkspaceChoice: false,
        targetWorkspace: 'admin',
      };
    }

    if (normalizedRole === 'pimpinan') {
      setActiveWorkspace('kpi');
      setActiveContext('kpi');
      return {
        success: true,
        user: sessionUser,
        requiresWorkspaceChoice: false,
        targetWorkspace: 'executive',
      };
    }

    setActiveWorkspace('kpi');
    setActiveContext('kpi');
    return {
      success: true,
      user: sessionUser,
      requiresWorkspaceChoice: false,
      targetWorkspace: 'kpi',
    };
  };

  const performLocalLogin = (email, password, { syncBackendOnce = false } = {}) => {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPass = password || '';

    const matchedUser = readMergedUsers().find(
      (acc) => acc.email.toLowerCase() === cleanEmail,
    );

    const maintenanceBlocked = readSystemConfig().maintenanceMode && matchedUser?.role !== 'superadmin_prp';
    const passwordMatches = Boolean(
      matchedUser && typeof matchedUser.password === 'string' && matchedUser.password.length > 0 && cleanPass === matchedUser.password,
    );

    if (maintenanceBlocked) {
      writeAudit('LOGIN_GAGAL', 'Login ditolak karena mode pemeliharaan sistem aktif', cleanEmail);
      return {
        success: false,
        message: 'Sistem sedang dalam pemeliharaan. Hanya Admin yang dapat masuk saat pembaruan berlangsung.',
      };
    }

    if (!matchedUser || matchedUser.status !== 'Aktif' || !passwordMatches) {
      writeAudit('LOGIN_GAGAL', 'Login ditolak', cleanEmail);
      return {
        success: false,
        message: 'Email atau kata sandi tidak sesuai atau akun sedang nonaktif.',
      };
    }

    const sessionResult = finalizeSessionForUser(matchedUser);

    if (syncBackendOnce) {
      loginViaBackend(cleanEmail, cleanPass).then((res) => {
        if (res?.handledByBackend && !res.success) {
          clearTabPresence();
          setCurrentUser(null);
          writeTabSessionUser(null);
          return;
        }
        if (res?.handledByBackend && res.success) {
          setCurrentUser((prev) => {
            if (!prev || prev.email.toLowerCase() !== cleanEmail) return prev;
            const cleaned = { ...prev, ...(res.user || {}), hasServerPassword: true };
            delete cleaned.password;
            writeTabSessionUser(cleaned);
            return cleaned;
          });
          registerTabPresence(sessionResult.user, res.accessToken || getAccessToken());
        }
        if (res?.concurrentSessions?.count > 1) {
          const other = res.concurrentSessions.otherSessions?.[0];
          const devLabel = summarizeUserAgent(other?.userAgent || '');
          emitConcurrentSessionAlert({
            email: cleanEmail,
            activeCount: res.concurrentSessions.count,
            otherDevice: other?.ip ? `${devLabel} · IP ${other.ip}` : devLabel,
            otherIp: other?.ip || '',
            detectedAt: new Date().toISOString(),
            reason: `Akun ${cleanEmail} sudah sedang login dan aktif di sesi lain.`,
          });
        }
        connectRealtimeEngine();
      });
    }

    return sessionResult;
  };

  const login = (email, password) => performLocalLogin(email, password, { syncBackendOnce: true });

  const authenticate = async (email, password, { onProgress } = {}) => {
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPass = password || '';
    if (!cleanEmail || !cleanPass) {
      return {
        success: false,
        message: 'Email dan kata sandi wajib diisi.',
      };
    }

    const matchedUser = readMergedUsers().find(
      (acc) => acc.email.toLowerCase() === cleanEmail,
    );

    onProgress?.('Memverifikasi kredensial akun...');
    const backendRes = await loginViaBackend(cleanEmail, cleanPass, {
      onStatus: (stageText) => onProgress?.(stageText),
    });
    if (backendRes?.handledByBackend) {
      if (!backendRes.success) {
        return {
          success: false,
          status: backendRes.status,
          code: backendRes.code || '',
          maintenanceMode: Boolean(backendRes.maintenanceMode),
          maintenanceMessage: backendRes.maintenanceMessage || '',
          remainingAttempts: backendRes.remainingAttempts ?? null,
          retryAfterSec: backendRes.retryAfterSec || 0,
          message: backendRes.message || 'Email atau kata sandi tidak sesuai atau akun sedang nonaktif.',
        };
      }
      onProgress?.('Menyinkronkan data & menyiapkan ruang kerja...');
      const mergedUser = { ...(matchedUser || {}), ...(backendRes.user || {}), hasServerPassword: true };
      delete mergedUser.password;
      // Bersihkan sisa cache sesi/antrean/formulir tab sebelumnya sebelum bootstrap agar akun baru
      // tidak pernah menampilkan kilasan snapshot lama (mis. pra-reset) sesaat setelah login.
      resetRealtimeSessionState();
      clearLocalKpiEntryCachesForForm();
      // Tulis konteks sesi tab terlebih dahulu lalu tarik state pusat otoritatif dari SQLite SEBELUM
      // memicu setCurrentUser & navigasi agar seluruh dashboard/tabel selalu dirender dengan data server penuh.
      writeTabSessionUser({
        ...mergedUser,
        lastLoginAt: mergedUser.lastLoginAt || new Date().toISOString(),
        allowedPortals: ['kpi'],
      });
      const hydrated = await bootstrapFromBackend({ force: true }).catch(() => false);
      if (!hydrated) {
        await bootstrapFromBackend({ force: true }).catch(() => false);
      }
      onProgress?.('Autentikasi berhasil, membuka portal...');
      const result = finalizeSessionForUser(mergedUser, backendRes.accessToken, backendRes.concurrentSessions);
      return result;
    }

    return performLocalLogin(cleanEmail, cleanPass, { syncBackendOnce: false });
  };

  const completeDualLogin = (user) => {
    const targetUser = user || currentUser;
    if (!targetUser) return;
    setCurrentUser(targetUser);
    setActiveWorkspace('kpi');
    setActiveContext(targetUser.role === 'superadmin_prp' ? 'prp' : 'kpi');
  };

  const switchWorkspace = () => {
    setActiveWorkspace('kpi');
    setActiveContext(currentUser?.role === 'superadmin_prp' ? 'prp' : 'kpi');
  };

  const enterPRP = () => {
    if (currentUser?.role === 'superadmin_prp') setActiveContext('prp');
  };

  const updateProfile = (changes) => {
    if (!currentUser) return;
    const safe = Object.fromEntries(
      ['name', 'shortName', 'avatar', 'unit']
        .filter((key) => typeof changes[key] === 'string')
        .map((key) => [key, changes[key].trim()]),
    );
    const account = readMergedUsers().find((user) => user.email === currentUser.email.toLowerCase()) || currentUser;
    const next = { ...account, ...safe };
    if (getAccessToken()) {
      delete next.password;
      next.hasServerPassword = true;
    }
    const mergedAll = readMergedUsers().map((user) => (
      user.email?.toLowerCase() === next.email.toLowerCase() ? next : user
    ));
    if (!mergedAll.some((user) => user.email?.toLowerCase() === next.email.toLowerCase())) {
      mergedAll.push(next);
    }
    writeScopedJson('prp_users', mergedAll);
    setCurrentUser(!getAccessToken() && currentUser.password && !next.password ? { ...next, password: currentUser.password } : next);
    updateOwnProfileViaBackend(safe);
    notifyAdminUpdated({ localOnly: Boolean(getAccessToken()), keys: ['prp_users'] });
    if (!getAccessToken()) {
      writeAudit('PROFIL_DIPERBARUI', 'Profil diperbarui', next.email, { skipNotify: true });
    }
  };

  useEffect(() => {
    if (!currentUser?.email) return undefined;
    registerTabPresence(currentUser, getAccessToken());
    const cleanup = connectRealtimeEngine();
    return () => {
      if (typeof cleanup === 'function') cleanup();
    };
  }, [currentUser?.email]);

  const canAccess = (portal) => {
    if (!currentUser) return false;
    if (portal === 'admin') return currentUser.role === 'superadmin_prp';
    if (portal === 'kpi') return ['superadmin_prp', 'pimpinan', 'kpi_only', 'spi', 'dual'].includes(currentUser.role);
    return false;
  };

  const updateOwnPassword = async (currentPassword, nextPassword) => {
    if (!currentUser) return { ok: false, error: 'Sesi pengguna tidak ditemukan.' };
    if (!currentPassword) return { ok: false, error: 'Kata sandi saat ini wajib diisi.' };
    const minLen = minimumPasswordLength();
    if (!nextPassword || nextPassword.length < minLen) {
      return { ok: false, error: `Kata sandi baru minimal ${minLen} karakter.` };
    }
    if (nextPassword.length > 256 || currentPassword.length > 256) {
      return { ok: false, error: 'Kata sandi melebihi batas panjang maksimum (256 karakter).' };
    }

    const hasBackendToken = Boolean(getAccessToken());
    if (!hasBackendToken && currentUser.password && currentPassword !== currentUser.password) {
      return { ok: false, error: 'Kata sandi saat ini tidak sesuai.' };
    }

    const res = await changeOwnPasswordViaBackend(currentPassword, nextPassword);
    if (res.handled && !res.ok) {
      return { ok: false, error: res.error || 'Gagal memperbarui kata sandi pada server.' };
    }

    const nextUser = {
      ...currentUser,
      ...(res.user || {}),
      ...(res.handled ? { hasServerPassword: true } : { password: nextPassword }),
      mustChangePassword: false,
    };
    if (res.handled) {
      delete nextUser.password;
    }
    const mergedUsers = readMergedUsers().map((u) => (
      u.email?.toLowerCase() === nextUser.email.toLowerCase() ? nextUser : u
    ));
    if (!mergedUsers.some((u) => u.email?.toLowerCase() === nextUser.email.toLowerCase())) {
      mergedUsers.push(nextUser);
    }
    writeScopedJson('prp_users', mergedUsers);
    writeTabSessionUser(nextUser);
    setCurrentUser(nextUser);
    if (!res.handled) {
      writeAudit('PASSWORD_DIUBAH', 'Kata sandi diubah melalui halaman profil', nextUser.email, { skipNotify: true });
    }
    notifyAdminUpdated({ localOnly: Boolean(res.handled), keys: ['prp_users'] });
    return { ok: true, user: nextUser };
  };

  const isSuperadmin = currentUser?.role === 'superadmin_prp';
  const sysConfig = useMemo(() => {
    void systemConfigTick;
    return readSystemConfig();
  }, [systemConfigTick]);
  const isMaintenanceLockedForUser = Boolean(currentUser && sysConfig.maintenanceMode && !isSuperadmin);

  // Apabila Mode Pemeliharaan aktif saat akun non-Admin sedang login, keluarkan sesi secara otomatis ke halaman login
  useEffect(() => {
    if (!isMaintenanceLockedForUser) return;
    const msg = sysConfig.maintenanceMessage
      || 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.';
    setRevokedNotice(`Mode Pemeliharaan sedang aktif. Sesi Anda diakhiri sementara: ${msg}`);
    logout({ skipServerLogout: true });
  }, [isMaintenanceLockedForUser, sysConfig.maintenanceMessage, logout]);

  const value = {
    currentUser,
    activeWorkspace: effectiveWorkspace,
    activeContext: effectiveContext,
    login,
    authenticate,
    completeDualLogin,
    switchWorkspace,
    enterPRP,
    updateProfile,
    updateOwnPassword,
    logout,
    canAccess,
    isSuperadmin,
    mockAccounts: MOCK_ACCOUNTS,
    portalsForRole,
    concurrentSessionAlert,
    dismissConcurrentAlert: () => clearConcurrentSessionAlert({ persistDismiss: true }),
    fetchActiveSessions: fetchActiveSessionsList,
    revokeOtherSessions: revokeOtherConcurrentSessions,
    revokeAllSessions: async () => {
      const res = await revokeAllActiveSessions();
      if (res?.ok) {
        await logout({ skipServerLogout: true });
      }
      return res;
    },
    revokedNotice,
    clearRevokedNotice: () => setRevokedNotice(''),
  };

  const changePassword = async (event) => {
    event.preventDefault();
    const hasBackendToken = Boolean(getAccessToken());
    const effectiveCurrentPassword = currentPasswordInput || (!hasBackendToken ? (currentUser?.password || '') : '');
    if (
      newPassword.length < minimumPasswordLength()
      || newPassword.length > 256
      || newPassword !== confirmation
      || (effectiveCurrentPassword && newPassword === effectiveCurrentPassword)
    ) {
      setPasswordError(`Gunakan password baru minimal ${minimumPasswordLength()} karakter, berbeda dari password lama, dan konfirmasi yang sama.`);
      return;
    }
    const account = readMergedUsers().find((user) => user.email === currentUser.email.toLowerCase());
    if (
      !account
      || account.status !== 'Aktif'
      || (!hasBackendToken && account.password && currentUser.password && account.password !== currentUser.password)
    ) {
      logout();
      return;
    }
    setSubmittingPassword(true);
    setPasswordError('');
    try {
      const res = await changeOwnPasswordViaBackend(effectiveCurrentPassword, newPassword);
      if (res?.handled && !res.ok) {
        setPasswordError(res.error || 'Gagal memperbarui kata sandi pada server.');
        return;
      }
      const next = {
        ...account,
        ...(res?.user || {}),
        ...(res?.handled ? { hasServerPassword: true } : { password: newPassword }),
        mustChangePassword: false,
      };
      if (res?.handled) {
        delete next.password;
      }
      const mergedAfterChange = readMergedUsers().map((user) => (
        user.email?.toLowerCase() === next.email.toLowerCase() ? next : user
      ));
      if (!mergedAfterChange.some((user) => user.email?.toLowerCase() === next.email.toLowerCase())) {
        mergedAfterChange.push(next);
      }
      writeScopedJson('prp_users', mergedAfterChange);
      setCurrentUser(next);
      changedPasswordActor.current = next.email;
      setCurrentPasswordInput('');
      setNewPassword('');
      setConfirmation('');
      setShowCurrentPw(false);
      setShowNewPw(false);
      setShowConfirmPw(false);
      setPasswordError('');
    } finally {
      setSubmittingPassword(false);
    }
  };

  useEffect(() => {
    if (currentUser && !currentUser.mustChangePassword && changedPasswordActor.current) {
      const actor = changedPasswordActor.current;
      changedPasswordActor.current = null;
      writeAudit('PASSWORD_DIUBAH', 'Password wajib berhasil diganti', actor);
      notifyAdminUpdated();
    }
  }, [currentUser]);

  const pwToggleBtnStyle = {
    position: 'absolute',
    right: '2px',
    top: '50%',
    transform: 'translateY(-50%)',
    minWidth: '44px',
    minHeight: '44px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    borderRadius: '6px',
    color: '#334155',
    cursor: 'pointer',
    padding: 0,
  };

  return (
    <AuthContext.Provider value={value}>
      {isMaintenanceLockedForUser ? (
        <main
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: '#F7FAFB',
            display: 'grid',
            placeItems: 'center',
            padding: '1.5rem',
          }}
        >
          <section
            aria-label="Pemberitahuan pemeliharaan sistem"
            style={{
              background: '#FFFFFF',
              border: '1px solid #094E68',
              borderRadius: '8px',
              boxShadow: '0 20px 48px rgba(7, 37, 52, 0.12)',
              padding: '2rem',
              width: 'min(480px, 100%)',
              display: 'grid',
              gap: '1rem',
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', color: '#92400E', fontFamily: 'var(--ent-mono)', fontSize: '0.72rem', fontWeight: 800 }}>
              <Wrench size={16} />
              <span>MODE PEMELIHARAAN SISTEM AKTIF</span>
            </div>
            <h1 style={{ margin: 0, fontSize: '1.35rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              Pembaruan Portal KPI Sedang Berlangsung
            </h1>
            <p style={{ margin: 0, color: '#334155', fontSize: '0.88rem', lineHeight: 1.65 }}>
              {sysConfig.maintenanceMessage || 'Administrator sedang menjalankan pemeliharaan atau sinkronisasi pembaruan sistem. Selama mode ini aktif, akses pengisian unit dijeda sementara agar integritas data tetap terjaga.'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.5rem' }}>
              <button type="button" className="ent-btn ent-btn-primary" style={{ minHeight: '44px' }} onClick={logout}>
                <LogOut size={15} />
                <span>Keluar dari Sesi</span>
              </button>
            </div>
          </section>
        </main>
      ) : currentUser?.mustChangePassword ? (
        <main
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: '#F7FAFB',
            display: 'grid',
            placeItems: 'center',
            padding: '1.5rem',
          }}
        >
          <form
            onSubmit={changePassword}
            aria-label="Ganti password wajib"
            style={{
              background: '#FFFFFF',
              border: '1px solid #D8E4EA',
              borderRadius: '8px',
              boxShadow: '0 20px 48px rgba(7, 37, 52, 0.12)',
              padding: '2rem',
              width: 'min(460px, 100%)',
              display: 'grid',
              gap: '1rem',
            }}
          >
            <span className="ent-eyebrow" style={{ justifySelf: 'start' }}>KEAMANAN KREDENSIAL WAJIB</span>
            <h1 style={{ margin: 0, fontSize: '1.4rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              Perbarui Kata Sandi Sementara
            </h1>
            <p style={{ margin: 0, color: '#334155', fontSize: '0.84rem', lineHeight: 1.6 }}>
              Demi keamanan otoritas sesi, Anda wajib mengganti kata sandi sementara sebelum mengakses ruang kerja PERFORMA ITPLN.
            </p>
            <div style={{ display: 'grid', gap: '0.35rem' }}>
              <label htmlFor="forced-current-pw" style={{ fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
                Password saat ini
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  id="forced-current-pw"
                  name="currentPassword"
                  className="ent-input"
                  type={showCurrentPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  required={Boolean(getAccessToken()) || !currentUser?.password}
                  placeholder="Masukkan kata sandi saat ini"
                  value={currentPasswordInput}
                  onChange={(e) => setCurrentPasswordInput(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', paddingRight: '3rem' }}
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPw((v) => !v)}
                  aria-label={showCurrentPw ? 'Sembunyikan password saat ini' : 'Tampilkan password saat ini'}
                  aria-pressed={showCurrentPw}
                  style={pwToggleBtnStyle}
                >
                  {showCurrentPw ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>
            <div style={{ display: 'grid', gap: '0.35rem' }}>
              <label htmlFor="forced-new-pw" style={{ fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
                Password baru
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  id="forced-new-pw"
                  name="newPassword"
                  className="ent-input"
                  type={showNewPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={minimumPasswordLength()}
                  placeholder={`Minimal ${minimumPasswordLength()} karakter`}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', paddingRight: '3rem' }}
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label={showNewPw ? 'Sembunyikan password baru' : 'Tampilkan password baru'}
                  aria-pressed={showNewPw}
                  style={pwToggleBtnStyle}
                >
                  {showNewPw ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>
            <div style={{ display: 'grid', gap: '0.35rem' }}>
              <label htmlFor="forced-confirm-pw" style={{ fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
                Konfirmasi password
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  id="forced-confirm-pw"
                  name="confirmPassword"
                  className="ent-input"
                  type={showConfirmPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  placeholder="Ulangi kata sandi baru"
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', paddingRight: '3rem' }}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPw((v) => !v)}
                  aria-label={showConfirmPw ? 'Sembunyikan konfirmasi password' : 'Tampilkan konfirmasi password'}
                  aria-pressed={showConfirmPw}
                  style={pwToggleBtnStyle}
                >
                  {showConfirmPw ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>
            {passwordError && (
              <p role="alert" style={{ margin: 0, padding: '0.65rem 0.85rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.78rem', fontWeight: 600 }}>
                {passwordError}
              </p>
            )}
            <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '0.35rem' }}>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
                onClick={logout}
              >
                <LogOut size={15} />
                <span>Keluar</span>
              </button>
              <button
                type="submit"
                className="ent-btn ent-btn-teal"
                style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
                disabled={submittingPassword}
              >
                <KeyRound size={15} />
                <span>{submittingPassword ? 'Menyimpan...' : 'Simpan Password Baru'}</span>
              </button>
            </div>
          </form>
        </main>
      ) : (
        children
      )}
    </AuthContext.Provider>
  );
}
