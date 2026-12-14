import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  Radio,
  Send,
  CheckCircle2,
  AlertTriangle,
  Info,
  X,
  Trash2,
  ArrowUpRight,
  Users,
  ShieldAlert,
  Plus,
  Settings2,
} from 'lucide-react';
import { readMergedUsers } from '../../auth/authAccounts';
import { useAuth } from '../../auth/hooks/useAuth';
import { MASTER_KPI_PICS, readMasterPicCatalog } from '../../kpi/kpiSchema';
import {
  pushRealtimeNotification,
  readEmailOutbox,
  buildMailtoHref,
} from '../notificationStore';
import {
  getAccessToken,
  getActiveBroadcastsForUser,
  getManageableBroadcasts,
  fetchActiveBroadcastsViaBackend,
  sendRealtimeBroadcast,
  acknowledgeRealtimeBroadcast,
  stopRealtimeBroadcast,
  stopAllRealtimeBroadcasts,
  subscribeBroadcasts,
  dispatchEmailAuditViaBackend,
} from '../../../lib/realtimeSync';

const PRIORITY_STYLES = {
  URGENT: {
    label: 'INSTRUKSI MENDESAK',
    bg: '#FEF2F2',
    border: '#FCA5A5',
    badgeBg: '#991B1B',
    badgeText: '#FFFFFF',
    titleColor: '#7F1D1D',
    bodyColor: '#072534',
    icon: ShieldAlert,
  },
  IMPORTANT: {
    label: 'PENGINGAT PENTING',
    bg: '#FFFBEB',
    border: '#FCD34D',
    badgeBg: '#78350F',
    badgeText: '#FFFFFF',
    titleColor: '#78350F',
    bodyColor: '#072534',
    icon: AlertTriangle,
  },
  INFO: {
    label: 'INFORMASI TERPUSAT',
    bg: '#F7FAFB',
    border: '#94B8C7',
    badgeBg: '#094E68',
    badgeText: '#FFFFFF',
    titleColor: '#072534',
    bodyColor: '#334155',
    icon: Info,
  },
};

const QUICK_TEMPLATES = [
  {
    id: 'tpl-urgent-input',
    label: 'Segera Input & Submit KPI',
    priority: 'URGENT',
    targetType: 'ROLE',
    targetValue: 'kpi_only',
    title: 'Instruksi Pengisian & Submit Capaian KPI Periode Berjalan',
    message:
      'Dimohon kepada seluruh Penanggung Jawab (PIC) Unit untuk segera melengkapi angka realisasi, keterangan, serta bukti dukung pada baris indikator masing-masing dan menekan tombol Submit ke Sistem Pusat hari ini.',
    actionUrl: '/internal/kpi',
    actionLabel: 'Buka Lembar Kerja KPI',
  },
  {
    id: 'tpl-single-account',
    label: 'Notifikasi Khusus 1 Akun (Targeted)',
    priority: 'URGENT',
    targetType: 'USER',
    targetValue: '',
    title: 'Tindak Lanjut Revisi & Bukti Capaian Khusus Unit Anda',
    message:
      'Mohon segera memeriksa catatan revisi dari Admin dan memperbarui angka capaian serta lampiran bukti pada baris indikator milik unit Anda.',
    actionUrl: '/internal/kpi',
    actionLabel: 'Buka Indikator Unit Anda',
  },
  {
    id: 'tpl-evidence-check',
    label: 'Lampirkan Bukti Per Baris',
    priority: 'IMPORTANT',
    targetType: 'ALL',
    targetValue: '',
    title: 'Kelengkapan Bukti Capaian (Eviden) Wajib Per Baris Indikator',
    message:
      'Setiap baris indikator wajib dilampiri dokumen resmi (unggah PDF/gambar atau tautan penyimpanan berkas HTTPS) sebelum disahkan oleh Admin.',
    actionUrl: '/internal',
    actionLabel: 'Periksa Bukti Capaian',
  },
];

function resolveBroadcastActionUrl(rawUrl, user) {
  const url = rawUrl || '/internal';
  if (user?.role === 'pimpinan') {
    return '/internal/executive';
  }
  if (user?.role === 'superadmin_prp' && (url === '/internal' || url === '/internal/kpi' || url === '/internal/dashboard')) {
    return '/internal/admin/governance?tab=submissions';
  }
  if (user?.role === 'spi' && url === '/internal/kpi') {
    return '/internal/spi-kpi';
  }
  if (user?.role === 'spi' && url === '/internal/dashboard') {
    return '/internal/spi-rekap';
  }
  return url;
}

function getActiveKpiUnitAccountCount() {
  return readMergedUsers().filter(
    (u) => u.status !== 'Nonaktif' && (u.role === 'kpi_only' || u.role === 'dual'),
  ).length;
}

function formatBroadcastTargetLabel(b, kpiCount = getActiveKpiUnitAccountCount()) {
  if (!b) return 'Semua Akun';
  if (b.targetType === 'ALL') return 'Seluruh Akun Portal KPI';
  if (b.targetType === 'ROLE') {
    if (b.targetValue === 'pimpinan') return 'Jajaran Pimpinan / Rektorat (R, WR 1-4)';
    return b.targetValue === 'spi'
      ? 'Satuan Pengawasan Internal (SPI)'
      : `Seluruh Unit PIC KPI (${kpiCount} Akun/Unit)`;
  }
  if (b.targetType === 'PIC') return `Khusus PIC: ${b.targetValue}`;
  if (b.targetType === 'USER') return `Akun Tujuan: ${b.targetValue}`;
  return 'Semua Akun';
}

export function ActiveBroadcastBanner({ onOpenManager }) {
  const { currentUser } = useAuth();
  const [, setBroadcastVersion] = useState(0);

  useEffect(() => {
    const syncBcasts = () => {
      fetchActiveBroadcastsViaBackend()
        .then(() => setBroadcastVersion((v) => v + 1))
        .catch(() => undefined);
    };
    syncBcasts();
    const unsub = subscribeBroadcasts(() => {
      setBroadcastVersion((v) => v + 1);
    });
    const onFocusOrVis = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncBcasts();
    };
    window.addEventListener('focus', onFocusOrVis);
    window.addEventListener('visibilitychange', onFocusOrVis);
    const pollId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (getActiveBroadcastsForUser(currentUser).length > 0) {
        syncBcasts();
      }
    }, 10000);
    return () => {
      unsub();
      window.removeEventListener('focus', onFocusOrVis);
      window.removeEventListener('visibilitychange', onFocusOrVis);
      window.clearInterval(pollId);
    };
  }, [currentUser]);

  if (!currentUser) return null;

  const broadcasts = getActiveBroadcastsForUser(currentUser);
  const isSuperadmin = currentUser.role === 'superadmin_prp';
  const unacknowledged = broadcasts.filter((b) => {
    const acks = Array.isArray(b.acknowledgements) ? b.acknowledgements : [];
    return !acks.some((a) => a.email?.toLowerCase() === currentUser.email.toLowerCase());
  });

  if (unacknowledged.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginBottom: '1.15rem' }}>
      {unacknowledged.slice(0, 3).map((b) => {
        const tone = PRIORITY_STYLES[b.priority] || PRIORITY_STYLES.IMPORTANT;
        const IconComp = tone.icon;
        const ackCount = Array.isArray(b.acknowledgements) ? b.acknowledgements.length : 0;

        return (
          <div
            key={b.id}
            role="region"
            aria-label={`Siaran instruksi: ${b.title}`}
            style={{
              background: tone.bg,
              border: `1px solid ${tone.border}`,
              borderRadius: '8px',
              padding: '0.9rem 1.15rem',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: '1rem',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.7rem', flex: '1 1 320px', minWidth: 0 }}>
              <IconComp size={18} color={tone.titleColor} style={{ flexShrink: 0, marginTop: '2px' }} />

              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <strong
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.66rem',
                      fontWeight: 800,
                      letterSpacing: '0.05em',
                      color: tone.titleColor,
                    }}
                  >
                    {tone.label}
                  </strong>
                  <span>·</span>
                  <strong
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.66rem',
                      fontWeight: 800,
                      color: '#094E68',
                    }}
                  >
                    {formatBroadcastTargetLabel(b)}
                  </strong>
                  <span style={{ fontSize: '0.7rem', color: '#475569', fontWeight: 600 }}>
                    Oleh {b.senderName || 'Superadmin PRP'} ·{' '}
                    {b.createdAt
                      ? new Date(b.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                      : 'Baru saja'}
                  </span>
                </div>

                <div
                  style={{
                    fontFamily: 'Outfit, sans-serif',
                    fontSize: '0.92rem',
                    fontWeight: 800,
                    color: tone.titleColor,
                    marginTop: '0.35rem',
                  }}
                >
                  {b.title}
                </div>
                <p
                  style={{
                    margin: '0.22rem 0 0',
                    fontSize: '0.8rem',
                    color: tone.bodyColor,
                    lineHeight: 1.5,
                  }}
                >
                  {b.message}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', alignSelf: 'center' }}>
              {b.actionUrl && (
                <Link
                  to={resolveBroadcastActionUrl(b.actionUrl, currentUser)}
                  style={{
                    minHeight: '44px',
                    padding: '0.4rem 0.78rem',
                    borderRadius: '6px',
                    background: '#FFFFFF',
                    border: '1px solid #094E68',
                    color: '#094E68',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <span>{b.actionLabel || 'Buka Lembar Kerja'}</span>
                  <ArrowUpRight size={13} />
                </Link>
              )}

              <button
                type="button"
                onClick={() => acknowledgeRealtimeBroadcast(b.id, currentUser)}
                style={{
                  minHeight: '44px',
                  padding: '0.45rem 0.9rem',
                  borderRadius: '6px',
                  background: '#094E68',
                  border: '1px solid #094E68',
                  color: '#FFFFFF',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
              >
                <CheckCircle2 size={14} />
                <span>{isSuperadmin ? `Tutup (${ackCount} Konfirmasi)` : 'Siap Tindak Lanjut'}</span>
              </button>

              {isSuperadmin && onOpenManager && (
                <button
                  type="button"
                  onClick={onOpenManager}
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.85rem',
                    borderRadius: '6px',
                    background: '#FFFFFF',
                    border: '1px solid #64748B',
                    color: '#072534',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <Settings2 size={14} />
                  <span>Kelola Siaran</span>
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BroadcastComposerModal({ open, onClose }) {
  const { currentUser } = useAuth();
  const [, setBroadcastVersion] = useState(0);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState('URGENT');
  const [targetType, setTargetType] = useState('ALL');
  const [targetValue, setTargetValue] = useState('');
  const [actionUrl, setActionUrl] = useState('/internal');
  const [actionLabel, setActionLabel] = useState('Buka Lembar Kerja');
  const [sendEmail, setSendEmail] = useState(true);
  const [feedback, setFeedback] = useState('');
  const [feedbackTone, setFeedbackTone] = useState('info');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [stoppingId, setStoppingId] = useState(null);
  const [confirmStopId, setConfirmStopId] = useState(null);
  const titleInputRef = useRef(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const allAccounts = readMergedUsers().filter((u) => u.status !== 'Nonaktif');
  const picCatalog = readMasterPicCatalog();
  const emailOutbox = readEmailOutbox();

  const defaultTargetUserEmail =
    allAccounts.find((a) => a.role === 'kpi_only' || a.role === 'dual')?.email
    || allAccounts.find((a) => a.role !== 'superadmin_prp')?.email
    || allAccounts[0]?.email
    || '';

  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    fetchActiveBroadcastsViaBackend()
      .then(() => setBroadcastVersion((v) => v + 1))
      .catch(() => undefined);
    const unsub = subscribeBroadcasts(() => {
      setBroadcastVersion((v) => v + 1);
    });
    const onNotif = () => setBroadcastVersion((v) => v + 1);
    window.addEventListener('prp-notifications-updated', onNotif);
    const onKey = (event) => {
      if (event.key === 'Escape') onCloseRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      unsub();
      window.removeEventListener('prp-notifications-updated', onNotif);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!open || !currentUser || currentUser.role !== 'superadmin_prp') return null;

  const broadcasts = getManageableBroadcasts(currentUser);

  const applyTemplate = (tpl) => {
    setTitle(tpl.title);
    setMessage(tpl.message);
    setPriority(tpl.priority);
    setTargetType(tpl.targetType);
    if (tpl.targetType === 'USER') {
      const validUser = allAccounts.some((a) => a.email === tpl.targetValue)
        ? tpl.targetValue
        : defaultTargetUserEmail;
      setTargetValue(validUser);
    } else {
      setTargetValue(tpl.targetValue);
    }
    setActionUrl(tpl.actionUrl);
    setActionLabel(tpl.actionLabel);
    setFeedback(`Template "${tpl.label}" diterapkan. Anda dapat menyesuaikan isi pesan sebelum mengirim.`);
    setFeedbackTone('info');
  };

  const handleTargetTypeChange = (nextType) => {
    setTargetType(nextType);
    if (nextType === 'ALL') setTargetValue('');
    else if (nextType === 'ROLE') setTargetValue('kpi_only');
    else if (nextType === 'PIC') setTargetValue(picCatalog[0]?.code || MASTER_KPI_PICS[0]?.code || 'BAKT');
    else if (nextType === 'USER') setTargetValue(defaultTargetUserEmail);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (sendingRef.current) return;
    if (!title.trim() || !message.trim()) {
      setFeedback('Judul dan isi pesan instruksi wajib diisi.');
      setFeedbackTone('error');
      return;
    }
    const cleanTitle = title.trim();
    const cleanMessage = message.trim();
    sendingRef.current = true;
    setSending(true);
    setFeedback('');
    setFeedbackTone('info');
    try {
      const created = await sendRealtimeBroadcast(
        {
          title: cleanTitle,
          message: cleanMessage,
          priority,
          targetType,
          targetValue,
          actionUrl,
          actionLabel,
        },
        currentUser,
      );
      if (getAccessToken()) {
        // Server sudah mencatat entri notifikasi siaran secara atomik dalam transaksi POST /api/v1/broadcasts.
        // Pengiriman outbox audit email (bila dicentang) dijalankan di latar belakang agar tombol tidak terblokir.
        if (sendEmail) {
          const recipientEmails = allAccounts
            .filter((acc) => {
              if (!acc?.email || acc.email.toLowerCase() === String(currentUser?.email || '').toLowerCase()) return false;
              if (targetType === 'ALL') return acc.role !== 'superadmin_prp' && acc.role !== 'pimpinan';
              if (targetType === 'ROLE') return acc.role === targetValue || (acc.role === 'dual' && targetValue === 'kpi_only');
              if (targetType === 'USER') return acc.email.toLowerCase() === String(targetValue || '').trim().toLowerCase();
              if (targetType === 'PIC') {
                const pics = (acc.picCodes || []).map((c) => String(c).toUpperCase());
                return pics.includes(String(targetValue || '').trim().toUpperCase());
              }
              return false;
            })
            .map((acc) => acc.email.toLowerCase());
          if (recipientEmails.length > 0) {
            dispatchEmailAuditViaBackend({
              id: `email_bc_${created.id}`,
              kind: 'BROADCAST',
              toEmails: recipientEmails,
              recipientLabel: formatBroadcastTargetLabel(created),
              subject: `[SIARAN KPI ITPLN] ${cleanTitle}`,
              body: cleanMessage,
              actionUrl,
            }).catch(() => undefined);
          }
        }
      } else {
        pushRealtimeNotification({
          kind: 'BROADCAST',
          title: cleanTitle,
          message: cleanMessage,
          priority: priority === 'URGENT' ? 'URGENT' : 'INFO',
          targetType,
          targetValue,
          actionUrl,
          actionLabel,
          actorName: currentUser?.name || 'Admin Sistem KPI',
          actorEmail: currentUser?.email || 'admin@itpln.ac.id',
          includeSuperadmin: false,
          sendEmail,
          emailSubject: `[SIARAN KPI ITPLN] ${cleanTitle}`,
          suppressOsNotification: true,
        });
      }
      setTitle('');
      setMessage('');
      setFeedbackTone('ok');
      setFeedback(
        `Siaran "${created.title}" berhasil dikirim secara realtime ke ${formatBroadcastTargetLabel(created)}${sendEmail ? ' dan tercatat pada Outbox Audit Email.' : '.'}`,
      );
    } catch (err) {
      setFeedbackTone('error');
      setFeedback(err?.message || 'Gagal mengirim siaran ke server pusat. Silakan coba lagi.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pusat Siaran Instruksi Realtime PRP"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: 'rgba(6, 44, 61, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'max(0.75rem, env(safe-area-inset-top, 0px)) max(0.75rem, env(safe-area-inset-right, 0px)) max(0.75rem, env(safe-area-inset-bottom, 0px)) max(0.75rem, env(safe-area-inset-left, 0px))',
      }}
    >
      <div
        data-lenis-prevent
        style={{
          width: 'min(860px, 100%)',
          maxHeight: 'calc(100dvh - 1.5rem - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
          overflowY: 'auto',
          background: '#FFFFFF',
          borderRadius: '8px',
          border: '1px solid #094E68',
          boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          style={{
            padding: '1.1rem 1.35rem',
            borderBottom: '1px solid #D8E4EA',
            background: '#F7FAFB',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <Radio size={18} color="#094E68" style={{ flexShrink: 0 }} />
            <div>
              <div
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.64rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.07em',
                  textTransform: 'uppercase',
                }}
              >
                PUSAT SIARAN INSTRUKSI · DIREKTORAT PRP
              </div>
              <h2
                style={{
                  margin: 0,
                  fontFamily: 'Outfit, sans-serif',
                  fontSize: '1.1rem',
                  fontWeight: 800,
                  color: '#072534',
                }}
              >
                Kirim Siaran &amp; Instruksi Realtime ke Akun / Unit PIC
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog siaran"
            style={{
              minHeight: '44px',
              padding: '0.45rem 0.85rem',
              borderRadius: '6px',
              border: '1px solid #64748B',
              background: '#FFFFFF',
              color: '#072534',
              fontSize: '0.75rem',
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

        <div style={{ padding: '1.25rem 1.35rem', display: 'flex', flexDirection: 'column', gap: '1.2rem' }}>
          <div>
            <div
              style={{
                fontSize: '0.72rem',
                fontWeight: 700,
                color: '#475569',
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                marginBottom: '0.45rem',
              }}
            >
              Template Instruksi Cepat (1-Klik)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {QUICK_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  style={{
                    minHeight: '44px',
                    padding: '0.42rem 0.82rem',
                    borderRadius: '6px',
                    background: '#EDF3F6',
                    border: '1px solid #64748B',
                    color: '#072534',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <Plus size={13} />
                  <span>{tpl.label}</span>
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))',
                gap: '0.85rem',
              }}
            >
              <label htmlFor="bc-target-type" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                <span>Tujuan Penerima Siaran</span>
                <select
                  id="bc-target-type"
                  name="targetType"
                  value={targetType}
                  onChange={(e) => handleTargetTypeChange(e.target.value)}
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.65rem',
                    borderRadius: '6px',
                    border: '1px solid #64748B',
                    background: '#FFFFFF',
                    color: '#072534',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                  }}
                >
                  <option value="ALL">Seluruh Akun Portal KPI (Unit Kerja &amp; SPI)</option>
                  <option value="ROLE">Berdasarkan Kelompok Peran (Unit Kerja / SPI)</option>
                  <option value="PIC">Spesifik Kode Unit PIC KPI (BAKT, PPA, PRP, LPPM, dll.)</option>
                  <option value="USER">Spesifik Akun Email Pengguna</option>
                </select>
              </label>

              {targetType === 'ROLE' && (
                <label htmlFor="bc-target-role" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                  <span>Pilih Kelompok Peran</span>
                  <select
                    id="bc-target-role"
                    name="targetRole"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid #64748B',
                      background: '#FFFFFF',
                      color: '#072534',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                    }}
                  >
                    <option value="kpi_only">
                      Seluruh Unit PIC KPI ({getActiveKpiUnitAccountCount()} Akun/Unit Kerja)
                    </option>
                    <option value="spi">Satuan Pengawasan Internal (SPI)</option>
                  </select>
                </label>
              )}

              {targetType === 'PIC' && (
                <label htmlFor="bc-target-pic" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                  <span>Pilih Kode PIC Tujuan</span>
                  <select
                    id="bc-target-pic"
                    name="targetPic"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid #64748B',
                      background: '#FFFFFF',
                      color: '#072534',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                    }}
                  >
                    {picCatalog.map((u) => (
                      <option key={u.code} value={u.code}>
                        {u.code} ({u.name})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {targetType === 'USER' && (
                <label htmlFor="bc-target-user" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                  <span>Pilih Akun Khusus Tujuan (Hanya 1 Akun)</span>
                  <select
                    id="bc-target-user"
                    name="targetUser"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid #64748B',
                      background: '#FFFFFF',
                      color: '#072534',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                    }}
                  >
                    {allAccounts.map((acc) => (
                      <option key={acc.email} value={acc.email}>
                        {acc.email} ({acc.unit || acc.name})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label htmlFor="bc-priority" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
                <span>Tingkat Prioritas</span>
                <select
                  id="bc-priority"
                  name="priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.65rem',
                    borderRadius: '6px',
                    border: '1px solid #64748B',
                    background: '#FFFFFF',
                    color: '#072534',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                  }}
                >
                  <option value="URGENT">MENDESAK (Tampil Banner Merah + Toast Instan)</option>
                  <option value="IMPORTANT">PENTING (Pengingat Tenggat &amp; Verifikasi)</option>
                  <option value="INFO">INFORMASI UMUM (Pemberitahuan Regulasi)</option>
                </select>
              </label>
            </div>

            <label htmlFor="bc-title-input" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
              <span>Judul Siaran / Instruksi</span>
              <input
                id="bc-title-input"
                name="title"
                ref={titleInputRef}
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Contoh: Instruksi Pengisian & Submit Capaian KPI Triwulan Berjalan"
                style={{
                  minHeight: '44px',
                  padding: '0.45rem 0.75rem',
                  borderRadius: '6px',
                  border: '1px solid #64748B',
                  fontSize: '0.82rem',
                  color: '#072534',
                }}
              />
            </label>

            <label htmlFor="bc-message-input" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
              <span>Isi Pesan Instruksi</span>
              <textarea
                id="bc-message-input"
                name="message"
                rows={3}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Tulis instruksi lengkap untuk akun atau unit PIC yang dituju..."
                style={{
                  padding: '0.55rem 0.75rem',
                  borderRadius: '6px',
                  border: '1px solid #64748B',
                  fontSize: '0.82rem',
                  color: '#072534',
                  fontFamily: 'inherit',
                  resize: 'vertical',
                }}
              />
            </label>

            <label htmlFor="bc-send-email" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', minHeight: '44px', fontSize: '0.76rem', fontWeight: 700, color: '#072534', cursor: 'pointer' }}>
              <input
                id="bc-send-email"
                name="sendEmail"
                type="checkbox"
                checked={sendEmail}
                onChange={(e) => setSendEmail(e.target.checked)}
                style={{ width: '16px', height: '16px', accentColor: '#094E68' }}
              />
              <span>
                Catat pada Outbox Audit Email &amp; Kirim via Gateway (Bila Aktif)
              </span>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              {feedback ? (
                <span
                  role={feedbackTone === 'error' ? 'alert' : 'status'}
                  style={{
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    color: feedbackTone === 'error' ? '#B91C1C' : feedbackTone === 'ok' ? '#166534' : '#094E68',
                  }}
                >
                  {feedback}
                </span>
              ) : (
                <span style={{ fontSize: '0.74rem', color: '#475569' }}>
                  Pesan akan langsung muncul secara realtime di layar akun penerima tanpa perlu muat ulang halaman.
                </span>
              )}

              <button
                type="submit"
                disabled={sending}
                style={{
                  minHeight: '44px',
                  padding: '0.5rem 1.15rem',
                  borderRadius: '6px',
                  background: '#094E68',
                  border: '1px solid #094E68',
                  color: '#FFFFFF',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: sending ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                }}
              >
                <Send size={14} />
                <span>{sending ? 'Mengirim Siaran...' : 'Kirim Siaran Realtime Sekarang'}</span>
              </button>
            </div>
          </form>

          <div style={{ borderTop: '1px solid #D8E4EA', paddingTop: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.65rem' }}>
              <h3 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '0.92rem', fontWeight: 800, color: '#072534' }}>
                Daftar Siaran Aktif &amp; Status Konfirmasi Baca ({broadcasts.length})
              </h3>
              {broadcasts.length > 0 && (
                <button
                  type="button"
                  disabled={stoppingId === '__ALL__'}
                  onClick={async () => {
                    setStoppingId('__ALL__');
                    try {
                      const res = await stopAllRealtimeBroadcasts(currentUser);
                      setBroadcastVersion((v) => v + 1);
                      setConfirmStopId('');
                      setFeedbackTone('ok');
                      setFeedback(`Seluruh ${res?.count || broadcasts.length} siaran aktif berhasil dihentikan.`);
                    } catch (err) {
                      setFeedbackTone('error');
                      setFeedback(err?.message || 'Gagal menghentikan semua siaran aktif.');
                    } finally {
                      setStoppingId('');
                    }
                  }}
                  style={{
                    minHeight: '38px',
                    padding: '0.35rem 0.75rem',
                    borderRadius: '6px',
                    border: '1px solid #FCA5A5',
                    background: '#FEF2F2',
                    color: '#991B1B',
                    fontSize: '0.73rem',
                    fontWeight: 700,
                    cursor: stoppingId === '__ALL__' ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <Trash2 size={13} />
                  <span>{stoppingId === '__ALL__' ? 'Menghentikan...' : 'Hentikan Semua Siaran Aktif'}</span>
                </button>
              )}
            </div>

            {broadcasts.length === 0 ? (
              <div
                style={{
                  padding: '1rem',
                  borderRadius: '6px',
                  background: '#F7FAFB',
                  border: '1px dashed #64748B',
                  fontSize: '0.78rem',
                  color: '#475569',
                  textAlign: 'center',
                }}
              >
                Belum ada siaran instruksi aktif saat ini.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {broadcasts.map((b) => {
                  const acks = Array.isArray(b.acknowledgements) ? b.acknowledgements : [];
                  return (
                    <div
                      key={b.id}
                      style={{
                        padding: '0.75rem 0.95rem',
                        borderRadius: '6px',
                        border: '1px solid #D8E4EA',
                        background: '#F7FAFB',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <strong
                            style={{
                              fontFamily: 'var(--ent-mono)',
                              fontSize: '0.65rem',
                              fontWeight: 800,
                              color: b.priority === 'URGENT' ? '#B91C1C' : '#094E68',
                            }}
                          >
                            {b.priority}
                          </strong>
                          <span>·</span>
                          <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#094E68' }}>
                            {formatBroadcastTargetLabel(b)}
                          </span>
                          <span style={{ fontSize: '0.7rem', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                            <Users size={12} /> {acks.length} akun telah mengonfirmasi
                          </span>
                        </div>
                        <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#072534', marginTop: '0.2rem' }}>
                          {b.title}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#334155', marginTop: '0.1rem' }}>{b.message}</div>
                      </div>

                      {confirmStopId === b.id ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            disabled={stoppingId === b.id}
                            onClick={async () => {
                              if (stoppingId) return;
                              setStoppingId(b.id);
                              try {
                                const res = await stopRealtimeBroadcast(b.id, currentUser);
                                if (res && res.ok === false) {
                                  setFeedback(res.error || 'Gagal menghentikan siaran di server.');
                                } else {
                                  setConfirmStopId(null);
                                  setFeedback(`Siaran "${b.title}" berhasil dihentikan dan dihapus dari daftar aktif.`);
                                  setBroadcastVersion((v) => v + 1);
                                }
                              } catch (err) {
                                setFeedback(err?.message || 'Gagal menghentikan siaran.');
                              } finally {
                                setStoppingId(null);
                              }
                            }}
                            style={{
                              minHeight: '44px',
                              padding: '0.35rem 0.7rem',
                              borderRadius: '6px',
                              border: '1px solid #991B1B',
                              background: '#991B1B',
                              color: '#FFFFFF',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: stoppingId === b.id ? 'wait' : 'pointer',
                              opacity: stoppingId === b.id ? 0.72 : 1,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                            }}
                          >
                            <Trash2 size={13} />
                            <span>{stoppingId === b.id ? 'Menghentikan...' : 'Ya, Hentikan'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmStopId(null)}
                            style={{
                              minHeight: '44px',
                              padding: '0.35rem 0.7rem',
                              borderRadius: '6px',
                              border: '1px solid #64748B',
                              background: '#FFFFFF',
                              color: '#072534',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                            }}
                          >
                            <X size={13} />
                            <span>Batal</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmStopId(b.id)}
                          style={{
                            minHeight: '44px',
                            padding: '0.35rem 0.7rem',
                            borderRadius: '6px',
                            border: '1px solid #B91C1C',
                            background: '#FEF2F2',
                            color: '#991B1B',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                          }}
                        >
                          <Trash2 size={13} />
                          <span>Hentikan</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div style={{ borderTop: '1px solid #D8E4EA', paddingTop: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.65rem', flexWrap: 'wrap', gap: '0.4rem' }}>
              <h3 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '0.92rem', fontWeight: 800, color: '#072534' }}>
                Rekam Jejak Notifikasi Email Revisi &amp; Broadcast ({emailOutbox.length})
              </h3>
              <span style={{ fontSize: '0.68rem', color: '#475569', fontFamily: 'var(--ent-mono)' }}>
                INTEGRASI AUDIT TRAIL EMAIL · IT/BBTI READY
              </span>
            </div>

            {emailOutbox.length === 0 ? (
              <div
                style={{
                  padding: '0.85rem',
                  borderRadius: '6px',
                  background: '#F7FAFB',
                  border: '1px dashed #64748B',
                  fontSize: '0.76rem',
                  color: '#475569',
                  textAlign: 'center',
                }}
              >
                Belum ada rekam jejak pengiriman email revisi atau broadcast pada sesi ini.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '220px', overflowY: 'auto' }}>
                {emailOutbox.slice(0, 12).map((mail) => (
                  <div
                    key={mail.id}
                    style={{
                      padding: '0.65rem 0.85rem',
                      borderRadius: '6px',
                      border: '1px solid #D8E4EA',
                      background: '#FFFFFF',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.75rem',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <strong
                          style={{
                            fontSize: '0.64rem',
                            fontWeight: 800,
                            color: (mail.status === 'TERKIRIM_GATEWAY' || mail.status === 'SENT_VIA_GATEWAY') ? '#166534' : '#094E68',
                            fontFamily: 'var(--ent-mono)',
                          }}
                        >
                          {(mail.status === 'TERKIRIM_GATEWAY' || mail.status === 'SENT_VIA_GATEWAY')
                            ? 'TERKIRIM VIA GATEWAY'
                            : 'TERCATAT DI OUTBOX AUDIT'}
                        </strong>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#094E68' }}>
                          Ke: {(mail.toEmails || []).join(', ')}
                        </span>
                        <span style={{ fontSize: '0.66rem', color: '#475569' }}>
                          {mail.sentAt ? new Date(mail.sentAt).toLocaleString('id-ID') : ''}
                        </span>
                      </div>
                      <div style={{ fontWeight: 700, fontSize: '0.78rem', color: '#072534', marginTop: '0.18rem' }}>
                        {mail.subject}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#334155', marginTop: '0.1rem' }}>
                        {mail.body}
                      </div>
                    </div>
                    <a
                      href={buildMailtoHref(mail)}
                      style={{
                        minHeight: '44px',
                        padding: '0.3rem 0.65rem',
                        borderRadius: '6px',
                        border: '1px solid #094E68',
                        background: '#F7FAFB',
                        color: '#094E68',
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem',
                      }}
                    >
                      <span>Buka Klien Email</span>
                      <ArrowUpRight size={12} />
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
