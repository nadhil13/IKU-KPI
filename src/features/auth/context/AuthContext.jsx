import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Wrench, LogOut } from 'lucide-react';
import { minimumPasswordLength, notifyAdminUpdated, readSystemConfig, writeAudit } from '../../internal/adminStore';
import {
  connectRealtimeEngine,
  loginViaBackend,
  logoutViaBackend,
  getAccessToken,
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
  getConcurrentSessionAlert,
  clearConcurrentSessionAlert,
  emitConcurrentSessionAlert,
  subscribeConcurrentSessionAlert,
  subscribeSessionRevoked,
  revokeOtherConcurrentSessions,
  summarizeUserAgent,
} from '../../../lib/sessionIsolation';
import { AuthContext } from '../authContext';
import { MOCK_ACCOUNTS, portalsForRole, readMergedUsers } from '../authAccounts';

function isAccountActiveAndConsistent(account, sessionUser) {
  if (!account || account.status !== 'Aktif') return false;
  if (account.mustChangePassword && !sessionUser?.mustChangePassword) return false;
  if (account.password && sessionUser?.password && account.password !== sessionUser.password) return false;
  return true;
}

function recordLocalUserLoginTimestamp(email, loginIso) {
  if (!email || typeof localStorage === 'undefined') return;
  const cleanEmail = String(email).trim().toLowerCase();
  try {
    const raw = JSON.parse(localStorage.getItem('prp_users') || '[]');
    const arr = Array.isArray(raw) ? raw : [];
    let found = false;
    const next = arr.map((u) => {
      if (String(u?.email || '').toLowerCase() === cleanEmail) {
        found = true;
        return { ...u, lastLoginAt: loginIso, lastActivity: loginIso };
      }
      return u;
    });
    if (!found) {
      const base = MOCK_ACCOUNTS.find((a) => a.email.toLowerCase() === cleanEmail);
      if (base) {
        next.push({ ...base, status: 'Aktif', lastLoginAt: loginIso, lastActivity: loginIso });
      }
    }
    localStorage.setItem('prp_users', JSON.stringify(next));
  } catch {
    // Abaikan kegagalan penulisan metadata lokal
  }
}

export function AuthProvider({ children }) {
  const changedPasswordActor = useRef(null);
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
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
      return isAccountActiveAndConsistent(account, saved)
        ? (saved.password && !account.password ? { ...account, password: saved.password } : account)
        : null;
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
        const merged = previous.password && !account.password ? { ...account, password: previous.password } : account;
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

  const logout = useCallback(() => {
    clearTabPresence();
    logoutViaBackend();
    setCurrentUser(null);
    setActiveWorkspace('kpi');
    setActiveContext('kpi');
    writeTabSessionUser(null);
    writeTabWorkspace('kpi');
    writeTabContext('kpi');
  }, []);

  useEffect(() => {
    return subscribeSessionRevoked((detail) => {
      setRevokedNotice(detail?.reason || 'Sesi ini diakhiri dari perangkat atau tab lain.');
      logout();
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
    setRevokedNotice('');
    setCurrentUser(sessionUser);
    writeTabSessionUser(sessionUser);
    recordLocalUserLoginTimestamp(sessionUser.email, sessionUser.lastLoginAt);
    writeAudit(
      'LOGIN_BERHASIL',
      `Login berhasil (${sessionUser.role === 'superadmin_prp' ? 'Admin' : (sessionUser.unit || sessionUser.name)}) pada ${new Date(loginIso).toLocaleString('id-ID')}`,
      sessionUser.email,
    );

    registerTabPresence(sessionUser, accessToken);

    if (concurrentInfo && Number(concurrentInfo.count) > 1) {
      const other = Array.isArray(concurrentInfo.otherSessions) ? concurrentInfo.otherSessions[0] : null;
      const devLabel = summarizeUserAgent(other?.userAgent || '');
      emitConcurrentSessionAlert({
        email: sessionUser.email,
        activeCount: concurrentInfo.count,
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

    setActiveWorkspace('kpi');
    setActiveContext('kpi');
    return {
      success: true,
      user: sessionUser,
      requiresWorkspaceChoice: false,
      targetWorkspace: 'kpi',
    };
  };

  const login = (email, password) => {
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

    loginViaBackend(cleanEmail, cleanPass).then((res) => {
      if (res?.handledByBackend && !res.success) {
        clearTabPresence();
        setCurrentUser(null);
        writeTabSessionUser(null);
        return;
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

    return sessionResult;
  };

  const authenticate = async (email, password) => {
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
    const maintenanceBlocked = readSystemConfig().maintenanceMode && matchedUser?.role !== 'superadmin_prp';
    if (maintenanceBlocked) {
      writeAudit('LOGIN_GAGAL', 'Login ditolak karena mode pemeliharaan', cleanEmail);
      return {
        success: false,
        message: 'Sistem sedang dalam pemeliharaan. Hanya Admin yang dapat masuk saat pembaruan berlangsung.',
      };
    }

    const backendRes = await loginViaBackend(cleanEmail, cleanPass);
    if (backendRes?.handledByBackend) {
      if (!backendRes.success) {
        writeAudit('LOGIN_GAGAL', 'Login ditolak oleh server', cleanEmail);
        return {
          success: false,
          message: backendRes.message || 'Email atau kata sandi tidak sesuai atau akun sedang nonaktif.',
        };
      }
      const mergedUser = { ...(matchedUser || {}), ...(backendRes.user || {}) };
      delete mergedUser.password;
      return finalizeSessionForUser(mergedUser, backendRes.accessToken, backendRes.concurrentSessions);
    }

    return login(cleanEmail, cleanPass);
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
    const mergedAll = readMergedUsers().map((user) => (
      user.email?.toLowerCase() === next.email.toLowerCase() ? next : user
    ));
    if (!mergedAll.some((user) => user.email?.toLowerCase() === next.email.toLowerCase())) {
      mergedAll.push(next);
    }
    localStorage.setItem('prp_users', JSON.stringify(mergedAll));
    setCurrentUser(currentUser.password && !next.password ? { ...next, password: currentUser.password } : next);
    updateOwnProfileViaBackend(safe);
    notifyAdminUpdated();
    writeAudit('PROFIL_DIPERBARUI', 'Profil diperbarui', next.email);
  };

  useEffect(() => {
    if (!currentUser?.email) return undefined;
    registerTabPresence(currentUser, getAccessToken());
    let cleanup = () => {};
    let active = true;
    if (!getAccessToken() && currentUser.password) {
      loginViaBackend(currentUser.email, currentUser.password).then((res) => {
        if (active) {
          registerTabPresence(currentUser, res?.accessToken || getAccessToken());
          cleanup = connectRealtimeEngine();
        }
      });
    } else {
      cleanup = connectRealtimeEngine();
    }
    return () => {
      active = false;
      if (typeof cleanup === 'function') cleanup();
    };
  }, [currentUser?.email, currentUser?.password]);

  const canAccess = (portal) => {
    if (!currentUser) return false;
    if (portal === 'admin') return currentUser.role === 'superadmin_prp';
    if (portal === 'kpi') return ['superadmin_prp', 'kpi_only', 'spi', 'dual'].includes(currentUser.role);
    return false;
  };

  const updateOwnPassword = async (currentPassword, nextPassword) => {
    if (!currentUser) return { ok: false, error: 'Sesi pengguna tidak ditemukan.' };
    if (!currentPassword) return { ok: false, error: 'Kata sandi saat ini wajib diisi.' };
    const minLen = minimumPasswordLength();
    if (!nextPassword || nextPassword.length < minLen) {
      return { ok: false, error: `Kata sandi baru minimal ${minLen} karakter.` };
    }
    if (currentUser.password && currentPassword !== currentUser.password) {
      return { ok: false, error: 'Kata sandi saat ini tidak sesuai.' };
    }

    const res = await changeOwnPasswordViaBackend(currentPassword, nextPassword);
    if (res.handled && !res.ok) {
      return { ok: false, error: res.error || 'Gagal memperbarui kata sandi pada server.' };
    }

    const nextUser = {
      ...currentUser,
      ...(res.user || {}),
      ...(res.handled ? {} : { password: nextPassword }),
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
    localStorage.setItem('prp_users', JSON.stringify(mergedUsers));
    writeTabSessionUser(nextUser);
    setCurrentUser(nextUser);
    writeAudit('PASSWORD_DIUBAH', 'Kata sandi diubah melalui halaman profil', nextUser.email);
    notifyAdminUpdated();
    return { ok: true, user: nextUser };
  };

  const isSuperadmin = currentUser?.role === 'superadmin_prp';
  const sysConfig = useMemo(() => {
    void systemConfigTick;
    return readSystemConfig();
  }, [systemConfigTick]);
  const isMaintenanceLockedForUser = Boolean(currentUser && sysConfig.maintenanceMode && !isSuperadmin);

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
    dismissConcurrentAlert: clearConcurrentSessionAlert,
    revokeOtherSessions: revokeOtherConcurrentSessions,
    revokedNotice,
    clearRevokedNotice: () => setRevokedNotice(''),
  };

  const changePassword = async (event) => {
    event.preventDefault();
    const effectiveCurrentPassword = currentPasswordInput || currentUser?.password || '';
    if (
      newPassword.length < minimumPasswordLength()
      || newPassword !== confirmation
      || (effectiveCurrentPassword && newPassword === effectiveCurrentPassword)
    ) {
      setPasswordError(`Gunakan password baru minimal ${minimumPasswordLength()} karakter, berbeda dari password lama, dan konfirmasi yang sama.`);
      return;
    }
    const account = readMergedUsers().find((user) => user.email === currentUser.email.toLowerCase());
    if (!account || account.status !== 'Aktif' || (account.password && currentUser.password && account.password !== currentUser.password)) {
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
        ...(res?.handled ? {} : { password: newPassword }),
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
      localStorage.setItem('prp_users', JSON.stringify(mergedAfterChange));
      setCurrentUser(next);
      changedPasswordActor.current = next.email;
      setCurrentPasswordInput('');
      setNewPassword('');
      setConfirmation('');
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
            <label style={{ display: 'grid', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
              Password saat ini
              <input
                className="ent-input"
                type="password"
                autoComplete="current-password"
                required={!currentUser?.password}
                placeholder="Masukkan kata sandi saat ini"
                value={currentPasswordInput}
                onChange={(e) => setCurrentPasswordInput(e.target.value)}
              />
            </label>
            <label style={{ display: 'grid', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
              Password baru
              <input
                className="ent-input"
                type="password"
                autoComplete="new-password"
                required
                minLength={minimumPasswordLength()}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </label>
            <label style={{ display: 'grid', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
              Konfirmasi password
              <input
                className="ent-input"
                type="password"
                autoComplete="new-password"
                required
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
              />
            </label>
            {passwordError && (
              <p role="alert" style={{ margin: 0, padding: '0.65rem 0.85rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.78rem', fontWeight: 600 }}>
                {passwordError}
              </p>
            )}
            <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '0.35rem' }}>
              <button type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={logout}>
                Keluar
              </button>
              <button type="submit" className="ent-btn ent-btn-teal" style={{ minHeight: '44px' }} disabled={submittingPassword}>
                {submittingPassword ? 'Menyimpan...' : 'Simpan Password Baru'}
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
