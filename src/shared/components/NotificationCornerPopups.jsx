import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Bell, Radio, AlertTriangle, CheckCircle2, X } from 'lucide-react';

const POPUP_DURATION_MS = 5000;
const EXIT_ANIM_MS = 220;

const KIND_META = {
  REVISION: { label: 'CATATAN REVISI', accent: '#B45309', bg: '#FFFBEB', border: '#D97706', icon: AlertTriangle },
  BROADCAST: { label: 'SIARAN REALTIME', accent: '#094E68', bg: '#F0F7FA', border: '#094E68', icon: Radio },
  BROADCAST_ACK: { label: 'KONFIRMASI SIARAN', accent: '#166534', bg: '#F0FDF4', border: '#16A34A', icon: CheckCircle2 },
  STRUCTURE_SYNC: { label: 'SINKRONISASI TABEL', accent: '#094E68', bg: '#FFFFFF', border: '#094E68', icon: Bell },
  TABLE_SYNC: { label: 'SINKRONISASI TABEL', accent: '#094E68', bg: '#FFFFFF', border: '#094E68', icon: Bell },
  SUBMISSION_STATUS: { label: 'PENGAJUAN & PENGESAHAN', accent: '#0E7480', bg: '#FFFFFF', border: '#0E7480', icon: CheckCircle2 },
  PERIOD_STATUS: { label: 'STATUS PERIODE', accent: '#094E68', bg: '#FFFFFF', border: '#094E68', icon: Bell },
  WORKFLOW: { label: 'ALUR KINERJA KPI', accent: '#094E68', bg: '#FFFFFF', border: '#094E68', icon: Bell },
};

function isPageActivelyViewed() {
  if (typeof document === 'undefined') return true;
  if (document.visibilityState === 'hidden') return false;
  if (typeof document.hasFocus === 'function') return document.hasFocus();
  return true;
}

function CornerPopupCard({ item, onDismiss, onOpen, onAcknowledge }) {
  const [exiting, setExiting] = useState(false);
  const [pageHidden, setPageHidden] = useState(() => !isPageActivelyViewed());
  const durationMs = Math.max(2500, Math.min(8000, Number(item.durationMs) || POPUP_DURATION_MS));
  const remainingRef = useRef(durationMs);
  const startedAtRef = useRef(0);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
    const syncActive = () => {
      setPageHidden(!isPageActivelyViewed());
    };
    const onBlur = () => setPageHidden(true);
    const onFocus = () => setPageHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', syncActive);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', syncActive);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    if (pageHidden) return undefined;
    const leftMs = Math.max(250, remainingRef.current);
    startedAtRef.current = Date.now();
    const fadeDelay = Math.max(120, leftMs - EXIT_ANIM_MS);
    const fadeTimer = window.setTimeout(() => {
      setExiting(true);
    }, fadeDelay);
    const dismissTimer = window.setTimeout(() => {
      onDismiss(item.popupKey);
    }, leftMs);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(dismissTimer);
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [pageHidden, item.popupKey, onDismiss]);

  const kindKey = String(item.kind || 'SYSTEM').toUpperCase();
  const tone = KIND_META[kindKey] || {
    label: 'NOTIFIKASI SISTEM',
    accent: '#094E68',
    bg: '#FFFFFF',
    border: '#094E68',
    icon: Bell,
  };
  const IconComp = tone.icon;
  const broadcastId = item.meta?.broadcastId || (kindKey === 'BROADCAST' ? item.id : '');

  return (
    <div
      role="status"
      aria-live="polite"
      data-notification-corner-popup="true"
      data-notification-popup-id={item.id || item.popupKey}
      data-popup-duration-ms={durationMs}
      className={`notif-corner-card ${exiting ? 'notif-corner-card-exit' : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onDismiss(item.popupKey);
        }
      }}
      style={{
        position: 'relative',
        overflow: 'hidden',
        borderRadius: '8px',
        background: tone.bg,
        border: `1px solid ${tone.border}`,
        borderLeft: `4px solid ${tone.accent}`,
        boxShadow: '0 14px 32px rgba(7, 37, 52, 0.2)',
        padding: '0.8rem 0.9rem 0.9rem',
        color: '#072534',
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.55rem' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', minWidth: 0, flex: 1 }}>
          <span
            aria-hidden="true"
            style={{
              width: '26px',
              height: '26px',
              borderRadius: '6px',
              background: '#EDF3F6',
              color: tone.accent,
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
              marginTop: '1px',
            }}
          >
            <IconComp size={14} />
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.6rem', fontWeight: 800, color: tone.accent, letterSpacing: '0.07em', textTransform: 'uppercase' }}>
              {tone.label}
            </div>
            <strong style={{ display: 'block', fontFamily: 'Outfit, sans-serif', fontSize: '0.82rem', fontWeight: 800, color: '#072534', marginTop: '0.12rem', lineHeight: 1.3 }}>
              {item.title}
            </strong>
            {item.message && (
              <p
                style={{
                  margin: '0.25rem 0 0',
                  fontSize: '0.73rem',
                  color: '#334155',
                  lineHeight: 1.45,
                  display: '-webkit-box',
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {item.message}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onDismiss(item.popupKey)}
          aria-label="Sembunyikan pop-up notifikasi (tetap tersimpan di bel)"
          title="Sembunyikan pop-up (notifikasi tetap tersimpan di bel)"
          style={{
            minWidth: '34px',
            minHeight: '34px',
            borderRadius: '6px',
            border: '1px solid transparent',
            background: 'transparent',
            color: '#475569',
            cursor: 'pointer',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
          }}
        >
          <X size={14} />
        </button>
      </div>

      <div
        style={{
          marginTop: '0.55rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.45rem',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: '0.66rem', color: '#475569', fontWeight: 600 }}>
          Tersimpan di Bel Notifikasi sampai dibaca
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
          {kindKey === 'BROADCAST' && broadcastId && onAcknowledge && (
            <button
              type="button"
              onClick={() => onAcknowledge(item, broadcastId)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.28rem',
                minHeight: '32px',
                padding: '0.22rem 0.6rem',
                borderRadius: '6px',
                border: '1px solid #094E68',
                background: '#094E68',
                color: '#FFFFFF',
                fontSize: '0.7rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <CheckCircle2 size={12} />
              <span>Konfirmasi Dibaca</span>
            </button>
          )}
          {item.actionUrl && (
            <button
              type="button"
              onClick={() => onOpen(item)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.28rem',
                minHeight: '32px',
                padding: '0.22rem 0.6rem',
                borderRadius: '6px',
                border: `1px solid ${tone.accent}`,
                background: '#FFFFFF',
                color: tone.accent,
                fontSize: '0.71rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span>{item.actionLabel || 'Buka'}</span>
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </div>

      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: '3px',
          background: '#E2ECF1',
        }}
      >
        <div
          className="notif-corner-timer-bar"
          style={{
            height: '100%',
            background: tone.accent,
            transformOrigin: 'left center',
            animation: `notifPopupDrain ${durationMs}ms linear forwards`,
            animationPlayState: pageHidden ? 'paused' : 'running',
          }}
        />
      </div>
    </div>
  );
}

export default function NotificationCornerPopups({ items = [], onDismiss, onOpen, onAcknowledge }) {
  if (!Array.isArray(items) || items.length === 0 || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <>
      <style>{`
        @keyframes notifPopupEnter {
          from { opacity: 0; transform: translate3d(16px, -8px, 0); }
          to { opacity: 1; transform: translate3d(0, 0, 0); }
        }
        @keyframes notifPopupDrain {
          from { transform: scaleX(1); }
          to { transform: scaleX(0); }
        }
        .notif-corner-card {
          animation: notifPopupEnter 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          transition: opacity ${EXIT_ANIM_MS}ms ease, transform ${EXIT_ANIM_MS}ms ease;
        }
        .notif-corner-card-exit {
          opacity: 0;
          transform: translate3d(12px, -4px, 0);
        }
        .notif-corner-stack {
          position: fixed;
          top: 74px;
          right: 20px;
          z-index: 1400;
          width: min(390px, calc(100vw - 24px));
          display: flex;
          flex-direction: column;
          gap: 0.6rem;
          pointer-events: none;
        }
        @media (max-width: 640px) {
          .notif-corner-stack {
            top: 68px;
            right: 12px;
            left: 12px;
            width: auto;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .notif-corner-card,
          .notif-corner-timer-bar {
            animation: none !important;
            transition: none !important;
          }
        }
      `}</style>
      <div className="notif-corner-stack" aria-label="Pop-up notifikasi baru">
        {items.map((item) => (
          <CornerPopupCard
            key={item.popupKey}
            item={item}
            onDismiss={onDismiss}
            onOpen={onOpen}
            onAcknowledge={onAcknowledge}
          />
        ))}
      </div>
    </>,
    document.body,
  );
}
