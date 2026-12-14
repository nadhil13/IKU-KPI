import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  LogOut,
  Mail,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';
import { minimumPasswordLength } from '../adminStore';
import { getRealtimeStatus, subscribeRealtimeStatus } from '../../../lib/realtimeSync';
import './Profile.css';

const accessRows = [
  { label: 'Modul KPI Unit Kerja & Bukti Eviden', key: 'kpi' },
  { label: 'Tata Kelola Admin & Manajemen Pengguna', key: 'admin' },
];

export default function Profile() {
  const {
    currentUser,
    updateProfile,
    updateOwnPassword,
    canAccess: authCanAccess,
    fetchActiveSessions,
    revokeOtherSessions,
    revokeAllSessions,
  } = useAuth();
  const pageRef = useRef(null);
  const [nameDraft, setNameDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  const [rtStatus, setRtStatus] = useState(() => getRealtimeStatus());
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPasswords, setShowPasswords] = useState({ current: false, next: false, confirm: false });
  const [passwordStatus, setPasswordStatus] = useState(null);
  const [sessionState, setSessionState] = useState(() => ({
    loading: typeof fetchActiveSessions === 'function',
    count: 1,
    currentJti: '',
    sessions: [],
  }));
  const [sessionActionBusy, setSessionActionBusy] = useState('');
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [sessionFeedback, setSessionFeedback] = useState(null);

  useEffect(() => {
    if (typeof fetchActiveSessions !== 'function') return undefined;
    let active = true;
    fetchActiveSessions().then((res) => {
      if (!active) return;
      setSessionState({
        loading: false,
        count: Math.max(1, Number(res?.count || 1)),
        currentJti: String(res?.currentJti || ''),
        sessions: Array.isArray(res?.sessions) ? res.sessions : [],
      });
    });
    return () => {
      active = false;
    };
  }, [fetchActiveSessions, currentUser?.email]);

  const handleRevokeOtherSessions = async () => {
    if (sessionActionBusy || typeof revokeOtherSessions !== 'function') return;
    setSessionActionBusy('others');
    setSessionFeedback(null);
    try {
      const res = await revokeOtherSessions();
      if (res?.ok) {
        const refreshed = typeof fetchActiveSessions === 'function' ? await fetchActiveSessions() : null;
        if (refreshed?.ok) {
          setSessionState({
            loading: false,
            count: Math.max(1, Number(refreshed.count || 1)),
            currentJti: String(refreshed.currentJti || ''),
            sessions: Array.isArray(refreshed.sessions) ? refreshed.sessions : [],
          });
        }
        setSessionFeedback({
          type: 'ok',
          text: res.revokedCount > 0
            ? `${res.revokedCount} sesi perangkat/tab lain berhasil diakhiri. Hanya sesi ini yang tetap aktif.`
            : 'Tidak ada sesi aktif lain selain perangkat/tab ini.',
        });
      } else {
        setSessionFeedback({
          type: 'error',
          text: res?.error || 'Gagal mengakhiri sesi perangkat lain.',
        });
      }
    } finally {
      setSessionActionBusy('');
    }
  };

  const handleRevokeAllSessions = async () => {
    if (sessionActionBusy || typeof revokeAllSessions !== 'function') return;
    setSessionActionBusy('all');
    setSessionFeedback(null);
    try {
      const res = await revokeAllSessions();
      if (res && res.ok === false) {
        setSessionFeedback({
          type: 'error',
          text: res.error || 'Gagal keluar dari semua sesi. Silakan coba kembali.',
        });
        setConfirmRevokeAll(false);
      }
    } finally {
      setSessionActionBusy('');
    }
  };

  const displayName = nameDraft ?? (currentUser?.name || '');
  const isSuperadmin = currentUser?.role === 'superadmin_prp';
  const isPimpinan = currentUser?.role === 'pimpinan';
  const resolvedAccessRows = isPimpinan
    ? [
        { label: 'Dashboard Eksekutif & Capaian Skor Institusi (Hanya Lihat)', key: 'executive', permitted: true },
        { label: 'Menu Inputan KPI & Pengelolaan Berkas Eviden', key: 'kpi_input', permitted: false },
        { label: 'Tata Kelola Admin & Manajemen Pengguna', key: 'admin', permitted: false },
      ]
    : accessRows.map((row) => ({
        ...row,
        permitted: (typeof authCanAccess === 'function' && authCanAccess(row.key))
          || (row.key === 'admin' ? isSuperadmin : Boolean(currentUser?.allowedPortals?.includes(row.key))),
      }));

  useEffect(() => subscribeRealtimeStatus((next) => setRtStatus({ ...next })), []);

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.profile-hero-item',
      revealGroups: [{ selector: '.profile-reveal', stagger: 0.055 }],
    });
  }, [currentUser?.id]);

  const handleSubmit = (event) => {
    event.preventDefault();
    const cleaned = displayName.trim();
    if (!cleaned) return;
    updateProfile({ name: cleaned });
    setNameDraft(null);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2800);
  };

  const handlePasswordChange = async (event) => {
    event.preventDefault();
    const minLen = minimumPasswordLength();
    if (!currentUser) return;
    if (!currentPasswordInput) {
      setPasswordStatus({ type: 'error', text: 'Kata sandi saat ini wajib diisi.' });
      return;
    }
    if (newPasswordInput.length < minLen) {
      setPasswordStatus({ type: 'error', text: `Kata sandi baru minimal ${minLen} karakter.` });
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordStatus({ type: 'error', text: 'Konfirmasi kata sandi tidak cocok.' });
      return;
    }
    if (newPasswordInput === currentPasswordInput) {
      setPasswordStatus({ type: 'error', text: 'Kata sandi baru harus berbeda dari kata sandi sebelumnya.' });
      return;
    }

    const res = await updateOwnPassword(currentPasswordInput, newPasswordInput);
    if (!res?.ok) {
      setPasswordStatus({ type: 'error', text: res?.error || 'Gagal memperbarui kata sandi.' });
      return;
    }

    setCurrentPasswordInput('');
    setNewPasswordInput('');
    setConfirmPasswordInput('');
    setPasswordStatus({ type: 'success', text: 'Kata sandi berhasil diperbarui untuk sesi dan login berikutnya.' });
  };

  const picText = currentUser?.picCodes?.length ? currentUser.picCodes.join(', ') : 'Tidak khusus';
  const portalText = currentUser?.allowedPortals?.length
    ? currentUser.allowedPortals.map((p) => p.toUpperCase()).join(' & ')
    : '-';
  const isServerSynced = rtStatus.mode === 'server-sse' || rtStatus.mode === 'server-digest';

  return (
    <section ref={pageRef} className="profile-page">
      <header className="profile-hero">
        <div className="profile-hero-copy">
          <div className="ent-eyebrow profile-hero-item">
            <ShieldCheck size={12} /> IDENTITAS & KEAMANAN SESI
          </div>
          <h1 className="profile-title profile-hero-item">Profil Sesi Saya</h1>
          <p className="profile-subtitle profile-hero-item">
            Kelola nama tampilan, periksa cakupan otorisasi modul aktif, serta pantau status sinkronisasi dan kredensial Anda.
          </p>
        </div>
        <div className="profile-live-state profile-hero-item">
          <i /> {isServerSynced ? 'Sesi Terhubung Server' : 'Sesi Lokal Aktif'}
        </div>
      </header>

      <div className="profile-overview profile-reveal">
        <div className="profile-monogram" aria-hidden="true">
          {currentUser?.avatar || 'USR'}
        </div>
        <div className="profile-overview-main">
          <span className="profile-overline">Akun Sesi Aktif</span>
          <h2>{currentUser?.name}</h2>
          <p>{currentUser?.unit}</p>
        </div>
        <div className="profile-overview-meta">
          <span>Otoritas</span><strong>{currentUser?.roleTitle}</strong>
          <span>ID Sesi</span><strong>{currentUser?.id}</strong>
        </div>
      </div>

      <div className="profile-grid">
        <article className="profile-panel profile-reveal">
          <div className="profile-panel-heading">
            <span className="profile-index">01</span>
            <div>
              <span className="profile-overline">Identitas Pengguna</span>
              <h3>Informasi Akun</h3>
            </div>
          </div>
          <form className="profile-form" onSubmit={handleSubmit}>
            <label htmlFor="profile-display-name">
              Nama Tampilan Resmi
              <input
                id="profile-display-name"
                name="displayName"
                value={displayName}
                onChange={(event) => setNameDraft(event.target.value)}
                required
              />
            </label>
            <div>
              <span className="profile-field-caption">Alamat Email Autentikasi</span>
              <div className="profile-input-locked">
                <Mail size={15} />
                {currentUser?.email}
                <span>TERKUNCI</span>
              </div>
            </div>
            <button className="profile-submit" type="submit">
              <Check size={15} /> Simpan Perubahan Identitas
            </button>
            {saved && (
              <p className="profile-feedback" role="status">
                Identitas berhasil diperbarui dan disinkronkan ke sesi aktif.
              </p>
            )}
          </form>
        </article>

        <article className="profile-panel profile-reveal">
          <div className="profile-panel-heading">
            <span className="profile-index">02</span>
            <div>
              <span className="profile-overline">Matriks Hak Akses</span>
              <h3>Cakupan Otorisasi</h3>
            </div>
          </div>
          <div className="profile-access-list">
            {resolvedAccessRows.map((row) => {
              const permitted = row.permitted;
              return (
                <div className="profile-access-row" key={row.key}>
                  <div>
                    {permitted && <span className="profile-access-dot" />}
                    {row.label}
                  </div>
                  <span className={permitted ? 'profile-access-status is-active' : 'profile-access-status'}>
                    {permitted ? 'DIIZINKAN' : 'DIBATASI'}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="profile-note">
            <KeyRound size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>
              Kebijakan isolasi akses ditetapkan berdasarkan peran akun sesi dan dikelola terpusat oleh Admin.
            </span>
          </div>
        </article>
      </div>

      <div className="profile-grid profile-grid-lower">
        <article className="profile-panel profile-reveal">
          <div className="profile-panel-heading">
            <span className="profile-index">03</span>
            <div>
              <span className="profile-overline">Telemetri & Penugasan</span>
              <h3>Parameter Sesi</h3>
            </div>
          </div>
          <div className="profile-metrics">
            <div>
              <Activity size={17} />
              <strong>
                {rtStatus.mode === 'server-sse'
                  ? 'SERVER SSE'
                  : rtStatus.mode === 'server-digest'
                    ? 'SERVER DIGEST'
                    : 'LOKAL TAB'}
              </strong>
              <span>Mode Sinkronisasi</span>
            </div>
            <div>
              <KeyRound size={17} />
              <strong>{picText}</strong>
              <span>Penugasan PIC KPI</span>
            </div>
            <div>
              <UserRound size={17} />
              <strong>{portalText}</strong>
              <span>Portal Diizinkan</span>
            </div>
          </div>

          <div
            style={{
              marginTop: '1.15rem',
              paddingTop: '1rem',
              borderTop: '1px solid #D8E4EA',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
                <Monitor size={15} color="#094E68" />
                <span>Keamanan Sesi Aktif ({sessionState.loading ? '...' : `${sessionState.count} sesi`})</span>
              </span>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', color: '#475569', fontWeight: 700 }}>
                ISOLASI TOKEN PER PERANGKAT
              </span>
            </div>
            <p style={{ margin: 0, fontSize: '0.76rem', color: '#475569', lineHeight: 1.55 }}>
              Kelola sesi masuk akun Anda pada seluruh tab atau perangkat. Anda dapat memutus perangkat lain saja atau keluar serentak dari semua sesi termasuk tab ini.
            </p>
            <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ent-btn"
                disabled={Boolean(sessionActionBusy)}
                onClick={handleRevokeOtherSessions}
                style={{ minHeight: '44px' }}
              >
                <ShieldAlert size={15} />
                <span>{sessionActionBusy === 'others' ? 'Memutus Sesi Lain...' : 'Akhiri Sesi Perangkat Lain'}</span>
              </button>
              {!confirmRevokeAll ? (
                <button
                  type="button"
                  className="ent-btn"
                  disabled={Boolean(sessionActionBusy)}
                  onClick={() => setConfirmRevokeAll(true)}
                  style={{
                    minHeight: '44px',
                    borderColor: '#FCA5A5',
                    background: '#FEF2F2',
                    color: '#991B1B',
                    fontWeight: 700,
                  }}
                >
                  <LogOut size={15} />
                  <span>Keluar dari Semua Sesi</span>
                </button>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ent-btn"
                    disabled={Boolean(sessionActionBusy)}
                    onClick={handleRevokeAllSessions}
                    style={{
                      minHeight: '44px',
                      borderColor: '#B91C1C',
                      background: '#B91C1C',
                      color: '#FFFFFF',
                      fontWeight: 700,
                    }}
                  >
                    <LogOut size={15} />
                    <span>{sessionActionBusy === 'all' ? 'Mengakhiri Semua Sesi...' : 'Ya, Keluar Semua Sesi Sekarang'}</span>
                  </button>
                  <button
                    type="button"
                    className="ent-btn"
                    disabled={Boolean(sessionActionBusy)}
                    onClick={() => setConfirmRevokeAll(false)}
                    style={{ minHeight: '44px' }}
                  >
                    Batal
                  </button>
                </div>
              )}
            </div>
            {sessionFeedback && (
              <p
                role={sessionFeedback.type === 'error' ? 'alert' : 'status'}
                className="profile-feedback"
                style={
                  sessionFeedback.type === 'error'
                    ? { background: '#FEF2F2', borderColor: '#FCA5A5', color: '#B91C1C', margin: 0 }
                    : { margin: 0 }
                }
              >
                {sessionFeedback.text}
              </p>
            )}
          </div>
        </article>

        <article className="profile-panel profile-reveal">
          <div className="profile-panel-heading">
            <span className="profile-index">04</span>
            <div>
              <span className="profile-overline">Kredensial Akses</span>
              <h3>Ubah Kata Sandi</h3>
            </div>
          </div>
          <form className="profile-form" onSubmit={handlePasswordChange}>
            <label htmlFor="profile-current-password">
              Kata Sandi Saat Ini
              <div className="profile-password-field">
                <input
                  id="profile-current-password"
                  name="currentPassword"
                  type={showPasswords.current ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={currentPasswordInput}
                  onChange={(e) => setCurrentPasswordInput(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="profile-pw-toggle"
                  aria-label={showPasswords.current ? 'Sembunyikan kata sandi saat ini' : 'Tampilkan kata sandi saat ini'}
                  onClick={() => setShowPasswords((prev) => ({ ...prev, current: !prev.current }))}
                >
                  {showPasswords.current ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <label htmlFor="profile-new-password">
              <span>{`Kata Sandi Baru (min. ${minimumPasswordLength()} karakter)`}</span>
              <div className="profile-password-field">
                <input
                  id="profile-new-password"
                  name="newPassword"
                  type={showPasswords.next ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={minimumPasswordLength()}
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="profile-pw-toggle"
                  aria-label={showPasswords.next ? 'Sembunyikan kata sandi baru' : 'Tampilkan kata sandi baru'}
                  onClick={() => setShowPasswords((prev) => ({ ...prev, next: !prev.next }))}
                >
                  {showPasswords.next ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <label htmlFor="profile-confirm-password">
              Konfirmasi Kata Sandi Baru
              <div className="profile-password-field">
                <input
                  id="profile-confirm-password"
                  name="confirmPassword"
                  type={showPasswords.confirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="profile-pw-toggle"
                  aria-label={showPasswords.confirm ? 'Sembunyikan konfirmasi kata sandi' : 'Tampilkan konfirmasi kata sandi'}
                  onClick={() => setShowPasswords((prev) => ({ ...prev, confirm: !prev.confirm }))}
                >
                  {showPasswords.confirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <button className="profile-submit" type="submit">
              <LockKeyhole size={15} /> Perbarui Kata Sandi
            </button>
            {passwordStatus && (
              <p
                role={passwordStatus.type === 'error' ? 'alert' : 'status'}
                className="profile-feedback"
                style={
                  passwordStatus.type === 'error'
                    ? { background: '#FEF2F2', borderColor: '#FCA5A5', color: '#B91C1C' }
                    : undefined
                }
              >
                {passwordStatus.text}
              </p>
            )}
          </form>
        </article>
      </div>
    </section>
  );
}
