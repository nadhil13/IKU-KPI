import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Bell, Calendar, ChevronDown, ChevronUp, ClipboardCheck, Download, History, Lock, Plus, RotateCcw, Save, Settings2, Table2, Trash2, X } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Link, useSearchParams } from 'react-router-dom';
import { readMergedUsers } from '../../auth/authAccounts';
import KPITableDesigner from '../../kpi/components/KPITableDesigner';
import KPISubmissionInbox from '../../kpi/components/KPISubmissionInbox';
import AllSubmissionsTable from '../components/AllSubmissionsTable';
import SystemSettings from '../components/SystemSettings';
import { readAudit, readSystemConfig, writeAudit } from '../adminStore';
import {
  captureWorkflowMutationSnapshot,
  ensureKpiFormForPeriod,
  getFormForPeriod,
  listKpiPeriodsWithStatus,
  readKpiWorkflow,
  removeKpiFormsForDeletedPeriod,
  resetAllFormKpiData,
  restoreWorkflowMutationSnapshot,
  syncPeriodMasterTable,
} from '../../kpi/kpiWorkflowStore';
import { KPI_SECTIONS_CONFIG } from '../../kpi/kpiTemplateConfig';
import {
  pushRealtimeNotification,
  readEmailOutbox,
  readNotifications,
  subscribeNotifications,
} from '../notificationStore';
import { useAuth } from '../../auth/hooks/useAuth';
import { prefersReducedMotion, runArchitecturalMotion } from '../../../lib/smoothScroll';
import {
  cancelPendingStorePush,
  fetchAuditFromBackend,
  flushPendingStorePushNow,
  getAccessToken,
  resetPeriodDataViaBackend,
} from '../../../lib/realtimeSync';
import { buildBlankKpiTableStructure } from '../../kpi/kpiSchema';
import { readScopedJson, writeScopedJson } from '../../../lib/scopedStorage';

gsap.registerPlugin(ScrollTrigger);

const CANONICAL_AUDIT_ACTIONS = [
  'SECURITY_VIOLATION',
  'LOGIN_BERHASIL',
  'LOGIN_GAGAL',
  'LOGIN_TERKUNCI',
  'LOGOUT_SESI',
  'EVIDENCE_FILE_UPLOADED',
  'KPI_UNIT_SYNC',
  'KPI_WORKFLOW_PRP',
  'SPI_INSPECTION_UPDATED',
  'LAPORAN_PDF_DIUNDUH',
  'LAPORAN_EXCEL_DIUNDUH',
  'BROADCAST_DIKIRIM',
  'BROADCAST_DIBACA',
  'BROADCAST_DIARSIPKAN',
  'KPI_PERIOD_RESET',
  'SYNC_CONFIG_PRP',
  'PERIODE_EVALUASI',
  'EXPORT_AUDIT',
];

const toLocalDateKey = (isoStr) => {
  if (!isoStr || typeof isoStr !== 'string') return '';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr.slice(0, 10);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const DEFAULT_PERIODS = [
  { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
  { id: '2024/2025', label: 'Tahun Akademik 2024/2025', start: '2024-08-01', end: '2025-07-31', status: 'Archived', inputOpen: false },
];

const TABS = [
  { idx: '01', id: 'kpi-builder', label: 'Desainer Tabel KPI', desc: 'Struktur & sel Excel', icon: Table2 },
  { idx: '02', id: 'submissions', label: 'Pusat Review & Pengesahan', desc: 'Sahkan & Batal Sahkan', icon: ClipboardCheck },
  { idx: '03', id: 'notifications', label: 'Panel Notifikasi Global', desc: 'Riwayat pengajuan & revisi', icon: Bell },
  { idx: '04', id: 'periods', label: 'Periode & Tenggat', desc: 'Siklus 2025/2026', icon: Calendar },
  { idx: '05', id: 'audit', label: 'Audit Trail', desc: 'Login & aktivitas', icon: History },
  { idx: '06', id: 'settings', label: 'Kebijakan Sistem', desc: 'Maintenance mode', icon: Settings2 },
];

const VALID_TAB_IDS = new Set(TABS.map((t) => t.id));

const readJSON = (key, fallback) => readScopedJson(key, fallback);

function formatDeadlineDisplay(value) {
  if (!value) return '';
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return String(value);
  return new Date(ts).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeDeadlineInput(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  const match = str.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2})?/);
  return match ? match[1] : str;
}

function getCurrentTimestampInfo() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return {
    nowMs: now.getTime(),
    nowIso: now.toISOString(),
    todayIso: `${y}-${m}-${d}`,
    currentYear: y,
    newPeriodId: `PER-${now.getTime().toString(36).toUpperCase()}`,
  };
}

function PeriodRow({
  period,
  globalDeadline,
  canDelete,
  deleteDisabledReason = '',
  onSavePeriod,
  onCancelEdit,
  onDeletePeriod,
  onResetPeriodData,
}) {
  const [draft, setDraft] = useState({});
  const [rowError, setRowError] = useState('');
  const [savingRow, setSavingRow] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const labelVal = 'label' in draft ? draft.label : (period.label || '');
  const startVal = 'start' in draft ? draft.start : (period.start || '');
  const endVal = 'end' in draft ? draft.end : (period.end || '');
  const deadlineVal = 'submissionDeadline' in draft ? draft.submissionDeadline : normalizeDeadlineInput(period.submissionDeadline || '');
  const statusVal = 'status' in draft ? draft.status : (period.status || 'Draft');
  const inputOpenVal = 'inputOpen' in draft ? draft.inputOpen : (period.inputOpen !== false);
  const isArchivedLocked = period.status === 'Archived' && statusVal === 'Archived';
  const lockedInputStyle = isArchivedLocked
    ? { background: '#F1F5F9', color: '#475569', cursor: 'not-allowed', opacity: 0.82 }
    : undefined;

  const isDirty = (
    labelVal.trim() !== String(period.label || '').trim()
    || startVal !== String(period.start || '')
    || endVal !== String(period.end || '')
    || normalizeDeadlineInput(deadlineVal) !== normalizeDeadlineInput(period.submissionDeadline || '')
    || statusVal !== String(period.status || 'Draft')
    || inputOpenVal !== (period.inputOpen !== false)
  );

  const patchDraft = (patch) => {
    setRowError('');
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = async () => {
    if (savingRow) return;
    setRowError('');
    setSavingRow(true);
    try {
      const result = await onSavePeriod(period.id, {
        ...period,
        label: labelVal.trim(),
        start: startVal,
        end: endVal,
        submissionDeadline: normalizeDeadlineInput(deadlineVal),
        status: statusVal,
        inputOpen: statusVal === 'Archived' ? false : inputOpenVal,
      });
      const ok = typeof result === 'object' ? Boolean(result?.ok) : Boolean(result);
      if (ok) {
        setDraft({});
        setRowError('');
      } else if (typeof result === 'object' && result?.error) {
        setRowError(result.error);
      }
    } finally {
      setSavingRow(false);
    }
  };

  const handleCancel = () => {
    setDraft({});
    setRowError('');
    onCancelEdit?.();
  };

  return (
    <div
      className="gov-period-row"
      data-period-archived={isArchivedLocked ? 'true' : 'false'}
      style={isArchivedLocked ? { background: '#F8FAFC' } : undefined}
    >
      <div className="gov-period-cell">
        <span className="gov-period-field-label">Nama Periode</span>
        <input
          name={`period_label_${period.id}`}
          aria-label={`Nama periode ${period.label}`}
          value={labelVal}
          disabled={isArchivedLocked}
          readOnly={isArchivedLocked}
          style={lockedInputStyle}
          onChange={(event) => patchDraft({ label: event.target.value })}
        />
        {isArchivedLocked && (
          <small style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px', color: '#64748B', fontSize: '0.67rem', fontWeight: 700 }}>
            <Lock size={11} /> Arsip terkunci (Read-Only). Ubah Status Siklus untuk membuka edit.
          </small>
        )}
      </div>
      <div className="gov-period-cell">
        <span className="gov-period-field-label">Tanggal Mulai</span>
        <input
          name={`period_start_${period.id}`}
          aria-label={`Tanggal mulai ${period.label}`}
          type="date"
          value={startVal}
          disabled={isArchivedLocked}
          readOnly={isArchivedLocked}
          style={lockedInputStyle}
          onChange={(event) => patchDraft({ start: event.target.value })}
        />
      </div>
      <div className="gov-period-cell">
        <span className="gov-period-field-label">Tanggal Akhir</span>
        <input
          name={`period_end_${period.id}`}
          aria-label={`Tanggal akhir ${period.label}`}
          type="date"
          value={endVal}
          disabled={isArchivedLocked}
          readOnly={isArchivedLocked}
          style={lockedInputStyle}
          onChange={(event) => patchDraft({ end: event.target.value })}
        />
      </div>
      {(() => {
        const effectiveDeadline = deadlineVal || globalDeadline || '';
        const parsedDeadlineMs = effectiveDeadline ? Date.parse(effectiveDeadline) : Number.NaN;
        const isDeadlinePassed = Boolean(!isArchivedLocked && effectiveDeadline && Number.isFinite(parsedDeadlineMs) && nowMs > parsedDeadlineMs);
        const isActuallyOpen = !isArchivedLocked && statusVal === 'Active' && inputOpenVal && !isDeadlinePassed;
        return (
          <>
            <div className="gov-period-cell">
              <span className="gov-period-field-label">Tenggat Pengisian</span>
              <input
                name={`period_deadline_${period.id}`}
                aria-label={`Tenggat periode opsional ${period.label}`}
                type="datetime-local"
                value={deadlineVal}
                disabled={isArchivedLocked}
                readOnly={isArchivedLocked}
                style={lockedInputStyle}
                onChange={(event) => patchDraft({ submissionDeadline: event.target.value })}
              />
              <small style={{ display: 'block', marginTop: '4px', color: isDeadlinePassed ? '#B91C1C' : (deadlineVal ? '#094E68' : '#475569'), fontSize: '0.68rem', fontWeight: (isDeadlinePassed || deadlineVal) ? 700 : 400 }}>
                {isArchivedLocked
                  ? 'Periode arsip terkunci permanen untuk integritas historis.'
                  : isDeadlinePassed
                    ? `Tenggat telah berakhir (${formatDeadlineDisplay(effectiveDeadline)}) - input unit terkunci otomatis.`
                    : deadlineVal
                      ? `Tenggat periode aktif: ${formatDeadlineDisplay(deadlineVal)}`
                      : globalDeadline
                        ? `Mengikuti tenggat global: ${formatDeadlineDisplay(globalDeadline)}`
                        : 'Belum ada tenggat khusus (mengikuti tanggal akhir periode)'}
              </small>
            </div>
            <div className="gov-period-cell">
              <span className="gov-period-field-label">Status Siklus</span>
              <select
                name={`period_status_${period.id}`}
                aria-label={`Status periode ${period.label}`}
                value={statusVal}
                onChange={(event) => {
                  const nextStatus = event.target.value;
                  patchDraft({
                    status: nextStatus,
                    ...(nextStatus === 'Archived'
                      ? { inputOpen: false }
                      : nextStatus === 'Active'
                        ? { inputOpen: true }
                        : {}),
                  });
                }}
              >
                <option>Active</option>
                <option>Draft</option>
                <option>Archived</option>
              </select>
            </div>
            <div className="gov-period-cell gov-period-check-cell">
              <span className="gov-period-field-label">Akses Unit &amp; Simpan</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <label style={isArchivedLocked ? { opacity: 0.65, cursor: 'not-allowed' } : undefined}>
                  <input
                    type="checkbox"
                    name={`period_open_${period.id}`}
                    aria-label={`Buka akses input untuk ${period.label}`}
                    checked={statusVal === 'Archived' ? false : inputOpenVal}
                    disabled={isArchivedLocked || statusVal === 'Archived'}
                    onChange={(event) => patchDraft({ inputOpen: event.target.checked })}
                  />
                  <span>Input dibuka</span>
                </label>
                <strong
                  style={{
                    fontFamily: 'var(--ent-mono)',
                    fontSize: '0.68rem',
                    fontWeight: 800,
                    letterSpacing: '0.03em',
                    color: isActuallyOpen ? '#166534' : (isDeadlinePassed && statusVal === 'Active' ? '#92400E' : '#B91C1C'),
                  }}
                >
                  {isArchivedLocked
                    ? 'ARSIP (TERKUNCI)'
                    : isActuallyOpen
                      ? 'AKTIF (TERBUKA)'
                      : isDeadlinePassed && statusVal === 'Active' && inputOpenVal
                        ? 'AKTIF (TERKUNCI TENGGAT)'
                        : 'TIDAK AKTIF (TERTUTUP)'}
                </strong>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.45rem' }}>
                <button
                  type="button"
                  className={`gov-button ${isDirty ? 'gov-button-primary' : ''}`}
                  disabled={!isDirty || savingRow}
                  style={{ minHeight: '38px', padding: '0.35rem 0.75rem', opacity: isDirty && !savingRow ? 1 : 0.55 }}
                  onClick={handleSave}
                >
                  <Save size={13} />
                  <span>{savingRow ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
                </button>
                {isDirty && (
                  <button
                    type="button"
                    className="gov-button"
                    disabled={savingRow}
                    style={{ minHeight: '38px', padding: '0.35rem 0.65rem' }}
                    onClick={handleCancel}
                  >
                    <span>Batal</span>
                  </button>
                )}
                {onResetPeriodData && (
                  <button
                    type="button"
                    className="gov-button"
                    aria-label={`Reset data periode ${period.label}`}
                    style={{ minHeight: '38px', padding: '0.35rem 0.7rem', borderColor: '#FCA5A5', color: '#B91C1C', background: '#FEF2F2' }}
                    onClick={() => onResetPeriodData(period)}
                  >
                    <RotateCcw size={13} />
                    <span>Reset Data Periode</span>
                  </button>
                )}
                <button
                  type="button"
                  className="gov-button"
                  disabled={!canDelete}
                  aria-disabled={!canDelete}
                  aria-label={`Hapus periode ${period.label}`}
                  title={canDelete ? `Hapus periode ${period.label}` : (deleteDisabledReason || 'Periode tidak dapat dihapus.')}
                  style={canDelete
                    ? { minHeight: '38px', padding: '0.35rem 0.65rem', borderColor: '#FCA5A5', color: '#B91C1C', background: '#FEF2F2' }
                    : { minHeight: '38px', padding: '0.35rem 0.65rem', borderColor: '#CBD5E1', color: '#64748B', background: '#F1F5F9', cursor: 'not-allowed', opacity: 0.75 }}
                  onClick={() => {
                    if (canDelete) onDeletePeriod(period.id);
                  }}
                >
                  <Trash2 size={13} />
                  <span>Hapus</span>
                </button>
              </div>
              {rowError && (
                <div
                  role="alert"
                  style={{
                    marginTop: '0.45rem',
                    padding: '0.5rem 0.7rem',
                    borderRadius: '6px',
                    border: '1px solid #DC2626',
                    background: '#FEF2F2',
                    color: '#991B1B',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    lineHeight: 1.45,
                  }}
                >
                  {rowError}
                </div>
              )}
            </div>
          </>
        );
      })()}
    </div>
  );
}

export default function PRPGovernance() {
  const { currentUser } = useAuth();
  const actor = currentUser?.name || currentUser?.email || 'Admin lokal';
  const pageRef = useRef(null);
  const tabStageRef = useRef(null);
  const tabBarRef = useRef(null);
  const tabLineRef = useRef(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab = VALID_TAB_IDS.has(rawTab) ? rawTab : 'kpi-builder';

  const selectTab = (tabId) => {
    setFeedback('');
    setFeedbackTone('info');
    setSearchParams({ tab: tabId }, { replace: true });
  };

  const [periods, setPeriods] = useState(() => readJSON('prp_periods', DEFAULT_PERIODS));
  const [audit, setAudit] = useState(() => readJSON('prp_audit', []));
  const [globalNotifs, setGlobalNotifs] = useState(() => readNotifications());
  const [emailOutbox, setEmailOutbox] = useState(() => readEmailOutbox());
  const [notifKindFilter, setNotifKindFilter] = useState('');
  const [notifSearch, setNotifSearch] = useState('');
  const [feedback, setFeedback] = useState('');
  const [feedbackTone, setFeedbackTone] = useState('info');
  const feedbackBannerRef = useRef(null);
  const showFeedback = (message, tone = 'info') => {
    setFeedback(message);
    setFeedbackTone(tone);
  };
  const [search, setSearch] = useState('');
  const [auditFilter, setAuditFilter] = useState({ action: '', actor: '', from: '', to: '' });
  const [serverFilteredAudit, setServerFilteredAudit] = useState(null);
  const [auditReloadNonce, setAuditReloadNonce] = useState(0);
  const [newPeriodTemplate, setNewPeriodTemplate] = useState('blank');
  const [submissionsStatusFilter, setSubmissionsStatusFilter] = useState('');
  const [submissionsSearch, setSubmissionsSearch] = useState('');
  const [submissionsPeriod, setSubmissionsPeriod] = useState(() => {
    const pList = listKpiPeriodsWithStatus(readKpiWorkflow());
    const active = pList.find((p) => p.inputOpen || p.status === 'Active');
    return active?.year || active?.id || '2026';
  });
  const [kpiSelected, setKpiSelected] = useState(null);
  const [showAllLoginSummary, setShowAllLoginSummary] = useState(true);
  const [usersTick, setUsersTick] = useState(0);
  const [serverAuditActions, setServerAuditActions] = useState([]);
  const [serverAuditActors, setServerAuditActors] = useState([]);
  const [serverLoginSummary, setServerLoginSummary] = useState([]);
  const [pendingDeletePeriod, setPendingDeletePeriod] = useState(null);
  const [pendingResetPeriod, setPendingResetPeriod] = useState(null);
  const [resetPeriodConfirmText, setResetPeriodConfirmText] = useState('');
  const [resetPeriodBusy, setResetPeriodBusy] = useState(false);
  const [resetPeriodError, setResetPeriodError] = useState('');

  useEffect(() => {
    if (!pendingDeletePeriod && !pendingResetPeriod) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (pendingDeletePeriod) setPendingDeletePeriod(null);
        if (pendingResetPeriod && !resetPeriodBusy) {
          setPendingResetPeriod(null);
          setResetPeriodConfirmText('');
          setResetPeriodError('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDeletePeriod, pendingResetPeriod, resetPeriodBusy]);

  useEffect(() => {
    const RELEVANT_KEYS = new Set([
      'prp_periods',
      'prp_audit',
      'prp_notifications_v1',
      'prp_email_outbox_v1',
      'prp_users',
      'prp_system_config',
    ]);
    const refresh = (event) => {
      if (event?.type === 'storage' && event.key && !RELEVANT_KEYS.has(event.key)) return;
      setAudit(readAudit());
      setPeriods(readJSON('prp_periods', DEFAULT_PERIODS));
      setGlobalNotifs(readNotifications());
      setEmailOutbox(readEmailOutbox());
      setUsersTick((n) => n + 1);
    };
    const offNotif = subscribeNotifications(refresh);
    window.addEventListener('prp-admin-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      offNotif();
      window.removeEventListener('prp-admin-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const currentAuditFilterKey = useMemo(
    () => JSON.stringify({
      action: auditFilter.action,
      actor: String(auditFilter.actor || '').trim().toLowerCase(),
      q: search.trim().toLowerCase(),
      from: auditFilter.from,
      to: auditFilter.to,
    }),
    [auditFilter.action, auditFilter.actor, auditFilter.from, auditFilter.to, search],
  );

  useEffect(() => {
    if (activeTab !== 'audit') return undefined;
    let active = true;
    const hasActiveAuditFilter = Boolean(
      auditFilter.action || auditFilter.actor || search.trim() || auditFilter.from || auditFilter.to,
    );
    const requestFilterKey = currentAuditFilterKey;
    fetchAuditFromBackend({
      action: auditFilter.action,
      actor: auditFilter.actor,
      q: search.trim(),
      from: auditFilter.from,
      to: auditFilter.to,
      limit: 500,
    }).then((res) => {
      if (!active || !res?.ok) {
        if (active && !hasActiveAuditFilter) setServerFilteredAudit(null);
        return;
      }
      if (Array.isArray(res.entries) && !hasActiveAuditFilter) {
        setAudit(res.entries);
        setServerFilteredAudit(null);
      } else if (Array.isArray(res.entries)) {
        // Simpan hasil filter server lengkap dengan kunci filternya agar hasil filter lama tidak pernah tampil saat filter berubah
        setServerFilteredAudit({ key: requestFilterKey, entries: res.entries });
      }
      if (Array.isArray(res.availableActions)) {
        setServerAuditActions(res.availableActions);
      }
      if (Array.isArray(res.availableActors)) {
        setServerAuditActors(res.availableActors);
      }
      if (Array.isArray(res.loginSummary)) {
        setServerLoginSummary(res.loginSummary);
      }
    });
    return () => {
      active = false;
    };
  }, [activeTab, auditFilter.action, auditFilter.actor, auditFilter.from, auditFilter.to, search, currentAuditFilterKey, auditReloadNonce]);

  const loginSummaryRows = useMemo(() => {
    void usersTick;
    const mapByEmail = new Map();
    audit.forEach((entry) => {
      if (entry?.action !== 'LOGIN_BERHASIL' || !entry.actor || !entry.at) return;
      const key = String(entry.actor).trim().toLowerCase();
      const prev = mapByEmail.get(key);
      if (!prev || String(entry.at).localeCompare(String(prev.at || '')) > 0) {
        mapByEmail.set(key, entry);
      }
    });
    const serverByEmail = new Map(
      (Array.isArray(serverLoginSummary) ? serverLoginSummary : []).map((row) => [
        String(row.email || '').trim().toLowerCase(),
        row,
      ]),
    );
    return readMergedUsers()
      .map((u) => {
        const key = String(u.email || '').toLowerCase();
        const latestAudit = mapByEmail.get(key);
        const srv = serverByEmail.get(key);
        const candidates = [srv?.lastLoginAt, latestAudit?.at, u.lastLoginAt].filter((ts) => ts && Number.isFinite(Date.parse(ts)));
        candidates.sort((a, b) => String(b).localeCompare(String(a)));
        const lastLoginAt = candidates[0] || null;
        return {
          email: u.email,
          name: u.name,
          unit: u.unit || u.name,
          roleLabel: u.role === 'superadmin_prp'
            ? 'Admin'
            : u.role === 'pimpinan'
              ? `Pimpinan (${u.shortName || 'Rektorat'})`
              : u.role === 'spi'
                ? 'SPI'
                : `Unit (${(u.picCodes || []).join(', ') || 'KPI'})`,
          lastLoginAt,
          loginCount: Number(srv?.loginCount || 0),
        };
      })
      .sort((a, b) => String(b.lastLoginAt || '').localeCompare(String(a.lastLoginAt || '')) || a.email.localeCompare(b.email));
  }, [audit, serverLoginSummary, usersTick]);

  const loggedInAccountCount = useMemo(
    () => loginSummaryRows.filter((row) => Boolean(row.lastLoginAt)).length,
    [loginSummaryRows],
  );

  const filteredGlobalNotifs = useMemo(() => {
    const q = notifSearch.trim().toLowerCase();
    const deduped = [];
    for (const n of globalNotifs) {
      if (!n?.id) continue;
      const nKind = String(n.kind || '').toUpperCase();
      const nTitle = String(n.title || '').trim().toLowerCase();
      const nMs = Date.parse(n.createdAt || '') || 0;
      const isDuplicatePeriod = nKind === 'PERIOD_STATUS' && deduped.some((kept) => (
        String(kept.kind || '').toUpperCase() === 'PERIOD_STATUS'
        && String(kept.title || '').trim().toLowerCase() === nTitle
        && Math.abs((Date.parse(kept.createdAt || '') || 0) - nMs) <= 60000
      ));
      if (isDuplicatePeriod) continue;
      deduped.push(n);
    }
    return deduped.filter((n) => {
      if (notifKindFilter) {
        if (notifKindFilter === 'WORKFLOW') {
          if (n.kind !== 'WORKFLOW' && n.kind !== 'SUBMISSION_STATUS') return false;
        } else if (notifKindFilter === 'BROADCAST') {
          if (n.kind !== 'BROADCAST' && n.kind !== 'BROADCAST_ACK') return false;
        } else if (notifKindFilter === 'STRUCTURE_SYNC') {
          if (n.kind !== 'STRUCTURE_SYNC' && n.kind !== 'TABLE_SYNC') return false;
        } else if (n.kind !== notifKindFilter) {
          return false;
        }
      }
      if (!q) return true;
      return `${n.title} ${n.message} ${n.actorName} ${n.actorEmail} ${n.targetValue} ${(n.targetEmails || []).join(' ')}`.toLowerCase().includes(q);
    });
  }, [globalNotifs, notifKindFilter, notifSearch]);

  const auditActions = useMemo(
    () => [...new Set([
      ...CANONICAL_AUDIT_ACTIONS,
      ...serverAuditActions,
      ...audit.map((item) => item.action),
    ].filter(Boolean))].sort(),
    [audit, serverAuditActions],
  );
  const auditActors = useMemo(
    () => [...new Set([
      ...serverAuditActors,
      ...audit.map((item) => item.actor),
      ...(Array.isArray(serverLoginSummary) ? serverLoginSummary.filter((row) => row?.lastLoginAt).map((row) => row.email) : []),
    ].map((actor) => String(actor || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [audit, serverAuditActors, serverLoginSummary],
  );
  const hasAuditFilter = Boolean(
    auditFilter.action || auditFilter.actor || search.trim() || auditFilter.from || auditFilter.to,
  );
  const filteredAudit = useMemo(() => {
    const sourceRows = (
      hasAuditFilter
      && serverFilteredAudit
      && serverFilteredAudit.key === currentAuditFilterKey
      && Array.isArray(serverFilteredAudit.entries)
    )
      ? serverFilteredAudit.entries
      : audit;
    const actorFilterLower = String(auditFilter.actor || '').trim().toLowerCase();
    const qLower = search.trim().toLowerCase();
    return sourceRows.filter((item) => {
      const localDay = toLocalDateKey(item.at);
      return (
        (!qLower || [item.action, item.detail, item.actor, item.at].join(' ').toLowerCase().includes(qLower)) &&
        (!auditFilter.action || item.action === auditFilter.action) &&
        (!actorFilterLower || String(item.actor || '').trim().toLowerCase() === actorFilterLower) &&
        (!auditFilter.from || localDay >= auditFilter.from) &&
        (!auditFilter.to || localDay <= auditFilter.to)
      );
    });
  }, [audit, auditFilter.action, auditFilter.actor, auditFilter.from, auditFilter.to, currentAuditFilterKey, hasAuditFilter, search, serverFilteredAudit]);

  /** Unduh audit terfilter sebagai berkas CSV siap buka di Microsoft Excel (aman terhadap koma/kutip & formula injection). */
  const downloadAuditCsv = () => {
    try {
      const cell = (value) => {
        const raw = String(value ?? '');
        const safe = /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const body = [
        'waktu,aksi,pelaku,detail',
        ...filteredAudit.map((item) => [item.at, item.action, item.actor, item.detail].map(cell).join(',')),
      ].join('\r\n');
      const blob = new Blob(['\ufeff' + body], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'prp-audit-log.csv';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      if (!getAccessToken()) {
        writeAudit('EXPORT_AUDIT', `${filteredAudit.length} entri (CSV)`, actor, { skipNotify: true });
      }
      showFeedback(`Berkas CSV audit (${filteredAudit.length} entri) mulai diunduh.`, 'success');
    } catch {
      showFeedback('Gagal menyiapkan berkas unduhan CSV audit.', 'error');
    }
  };

  const validatePeriods = (items, targetId = '') => {
    if (!Array.isArray(items) || !items.length) throw new Error('Daftar periode harus berisi minimal satu periode.');
    const ids = new Set();
    const validDate = (value) =>
      typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value;
    for (const period of items) {
      if (!period || typeof period.id !== 'string' || !period.id.trim() || ids.has(period.id)) {
        throw new Error('Setiap periode wajib memiliki ID yang unik.');
      }
      ids.add(period.id);
      const isTarget = !targetId || period.id === targetId;
      if (!isTarget) continue;
      if (typeof period.label !== 'string' || !period.label.trim()) {
        throw new Error('Nama periode wajib diisi.');
      }
      if (!['Active', 'Draft', 'Archived'].includes(period.status) || typeof period.inputOpen !== 'boolean') {
        throw new Error('Status siklus dan flag akses input periode tidak valid.');
      }
      if (!validDate(period.start) || !validDate(period.end)) {
        throw new Error('Tanggal mulai dan tanggal akhir periode harus berupa tanggal kalender yang valid (YYYY-MM-DD).');
      }
      if (period.start > period.end) {
        throw new Error(`Tanggal mulai (${period.start}) tidak boleh lebih lambat dari tanggal akhir (${period.end}).`);
      }
      const rawDeadline = period.submissionDeadline;
      if (rawDeadline !== undefined && rawDeadline !== null && rawDeadline !== '') {
        if (typeof rawDeadline !== 'string') {
          throw new Error('Format tenggat pengisian periode tidak valid.');
        }
        const deadline = normalizeDeadlineInput(rawDeadline);
        if (
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(deadline)
          || !validDate(deadline.slice(0, 10))
          || !Number.isFinite(new Date(deadline).getTime())
          || deadline.slice(11, 13) > '23'
          || deadline.slice(14, 16) > '59'
        ) {
          throw new Error('Format tenggat pengisian periode harus tanggal dan jam yang valid.');
        }
        if (deadline.slice(0, 10) < period.start || deadline.slice(0, 10) > period.end) {
          throw new Error(
            `Tenggat pengisian (${deadline.slice(0, 10)}) harus berada di antara tanggal mulai (${period.start}) dan tanggal akhir (${period.end}).`,
          );
        }
      }
    }
    if (items.filter((period) => period.status === 'Active').length > 1) throw new Error('Hanya satu periode boleh aktif pada saat yang sama.');
  };

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      heroSelector: '.gov-title-line, .gov-reveal',
      lineSelector: '.gov-keyline',
    });
  }, []);

  const syncTabUnderline = useCallback(() => {
    const reduced = prefersReducedMotion();
    if (!tabBarRef.current || !tabLineRef.current) return;
    const activeBtn = tabBarRef.current.querySelector('[data-tab-active="true"]');
    if (!activeBtn) return;
    gsap.to(tabLineRef.current, {
      x: activeBtn.offsetLeft,
      y: activeBtn.offsetTop + activeBtn.offsetHeight - 2.5,
      width: activeBtn.offsetWidth,
      opacity: 1,
      duration: reduced ? 0 : 0.32,
      ease: 'expo.out',
      overwrite: 'auto',
    });
  }, []);

  useEffect(() => {
    syncTabUnderline();
    const stage = tabStageRef.current;
    let stageTween = null;
    if (stage) {
      if (prefersReducedMotion()) {
        gsap.set(stage, { opacity: 1, clearProps: 'transform' });
      } else {
        stageTween = gsap.fromTo(
          stage,
          { opacity: 0.88, y: 8 },
          {
            opacity: 1,
            y: 0,
            duration: 0.28,
            ease: 'expo.out',
            clearProps: 'transform',
            overwrite: 'auto',
          },
        );
      }
    }
    const refreshTimer = window.setTimeout(() => {
      ScrollTrigger.refresh();
    }, 90);
    return () => {
      window.clearTimeout(refreshTimer);
      if (stageTween) stageTween.kill();
    };
  }, [activeTab, syncTabUnderline]);

  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar) return undefined;
    const handleResize = () => syncTabUnderline();
    window.addEventListener('resize', handleResize);
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(handleResize);
      ro.observe(bar);
    }
    return () => {
      window.removeEventListener('resize', handleResize);
      if (ro) ro.disconnect();
    };
  }, [activeTab, syncTabUnderline]);

  const handleTabKeyDown = (event, currentIndex) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex >= 0) {
      event.preventDefault();
      const targetTab = TABS[nextIndex];
      selectTab(targetTab.id);
      requestAnimationFrame(() => {
        document.getElementById(`gov-tab-${targetTab.id}`)?.focus();
      });
    }
  };

  const activePeriod = useMemo(
    () => periods.find((period) => period.status === 'Active') || null,
    [periods]
  );

  const savePeriods = async (
    next,
    detail = 'Periode evaluasi diperbarui',
    { notify = true, successMessage = '', skipFlush = false, targetId = '' } = {},
  ) => {
    try {
      const normalizedNext = (Array.isArray(next) ? next : []).map((p) => ({
        ...p,
        submissionDeadline: normalizeDeadlineInput(p?.submissionDeadline || ''),
      }));
      validatePeriods(normalizedNext, targetId);
      const previous = readJSON('prp_periods', DEFAULT_PERIODS);
      if (JSON.stringify(previous) === JSON.stringify(normalizedNext)) {
        const msg = successMessage || 'Tidak ada perubahan baru pada daftar periode.';
        showFeedback(msg, 'success');
        return { ok: true, message: msg };
      }
      writeScopedJson('prp_periods', normalizedNext);
      const isOnline = Boolean(getAccessToken());
      // Pada mode server aktif, audit PERIODE_EVALUASI dicatat otoritatif oleh server pasca-commit agar tidak bertentangan bila simpan gagal
      if (!isOnline) {
        writeAudit('PERIODE_EVALUASI', detail, actor, { skipNotify: true });
      }
      setPeriods(normalizedNext);
      window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: false, keys: ['prp_periods'] } }));
      if (!skipFlush) {
        const pushRes = await flushPendingStorePushNow().catch((err) => ({ ok: false, error: err?.message }));
        if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          cancelPendingStorePush(['prp_periods']);
          if (pushRes.outcome !== 'conflict') {
            writeScopedJson('prp_periods', previous);
            window.dispatchEvent(new CustomEvent('prp-admin-updated', { detail: { localOnly: true, keys: ['prp_periods'] } }));
          }
          setPeriods(readJSON('prp_periods', DEFAULT_PERIODS));
          const syncErr = pushRes.error || 'Gagal menyinkronkan perubahan periode ke server pusat.';
          showFeedback(syncErr, 'error');
          return { ok: false, error: syncErr };
        }
      }
      // Hanya terbitkan notifikasi status periode SETELAH penyimpanan periode terkonfirmasi (atau bila akan diflush bersama aktivasi form)
      if (notify && !skipFlush) {
        pushRealtimeNotification({
          kind: 'PERIOD_STATUS',
          title: 'Pembaruan Status & Tenggat Periode Evaluasi',
          message: `${detail}. Silakan periksa status periode pada filter dashboard KPI Anda.`,
          priority: 'WARNING',
          targetType: 'ALL',
          actionUrl: '/internal',
          actionLabel: 'Lihat Status Periode',
          actorName: actor,
          actorEmail: currentUser?.email || 'admin@itpln.ac.id',
        });
        if (isOnline) {
          flushPendingStorePushNow().catch(() => undefined);
        }
      }
      const msg = successMessage
        || (notify
          ? 'Perubahan periode berhasil disimpan, diaudit, dan dinotifikasikan ke seluruh unit.'
          : 'Daftar periode berhasil diperbarui dan disimpan ke server.');
      showFeedback(msg, 'success');
      return { ok: true, message: msg };
    } catch (error) {
      const errMsg = error?.message || 'Gagal menyimpan perubahan periode.';
      showFeedback(errMsg, 'error');
      return { ok: false, error: errMsg };
    }
  };

  const saveEditedPeriod = async (id, updatedRow) => {
    const existing = periods.find((p) => p.id === id);
    if (existing?.status === 'Archived' && updatedRow.status === 'Archived') {
      const errMsg = 'Periode berstatus Arsip terkunci dari pengubahan data. Ubah status ke Draft atau Active terlebih dahulu bila ingin mengubahnya.';
      showFeedback(errMsg, 'error');
      return { ok: false, error: errMsg };
    }
    const { todayIso, nowIso, nowMs } = getCurrentTimestampInfo();
    const isActivatingPeriod = updatedRow.status === 'Active' && existing?.status !== 'Active';
    const normalizedRow = {
      ...updatedRow,
      submissionDeadline: normalizeDeadlineInput(updatedRow.submissionDeadline || ''),
      inputOpen: updatedRow.status === 'Archived'
        ? false
        : (isActivatingPeriod && updatedRow.inputOpen === undefined ? true : Boolean(updatedRow.inputOpen)),
      ...(updatedRow.status === 'Active' ? { syncedAt: nowIso } : {}),
    };
    if (
      (normalizedRow.inputOpen === true || normalizedRow.status === 'Active')
      && normalizedRow.end
      && normalizedRow.end < todayIso
    ) {
      const errMsg = `Tanggal akhir (${normalizedRow.end}) sudah melewati hari ini (${todayIso}). Gunakan tanggal akhir hari ini atau setelahnya untuk periode aktif/terbuka, atau ubah status siklus ke Archived.`;
      showFeedback(errMsg, 'error');
      return { ok: false, error: errMsg };
    }
    const nextList = periods.map((period) => {
      if (period.id === id) return normalizedRow;
      if (normalizedRow.status === 'Active' && period.status === 'Active') {
        return { ...period, status: 'Archived', inputOpen: false };
      }
      return period;
    });
    const hasActiveAfterSave = nextList.some((p) => p.status === 'Active');
    const wasDeactivatingActive = existing?.status === 'Active' && normalizedRow.status !== 'Active' && !hasActiveAfterSave;
    const effectiveDeadline = normalizedRow.submissionDeadline || readSystemConfig()?.submissionDeadline || '';
    const deadlineMs = effectiveDeadline ? Date.parse(effectiveDeadline) : Number.NaN;
    const isDeadlinePassed = Boolean(effectiveDeadline && Number.isFinite(deadlineMs) && nowMs > deadlineMs);
    const inputStatusText = !normalizedRow.inputOpen
      ? 'Ditutup'
      : (isDeadlinePassed ? 'Terkunci Tenggat' : 'Dibuka');
    const detailParts = [
      `Periode ${normalizedRow.label || id} disimpan`,
      `Status: ${normalizedRow.status}`,
      `Input: ${inputStatusText}`,
    ];
    if (effectiveDeadline) {
      detailParts.push(`Tenggat: ${formatDeadlineDisplay(effectiveDeadline)}`);
    }
    const customSuccessMessage = wasDeactivatingActive
      ? `Periode "${normalizedRow.label || id}" disimpan sebagai ${normalizedRow.status}. Saat ini tidak ada periode aktif; ubah status periode lain ke Active jika ingin membuka kembali pengisian KPI unit.`
      : '';
    const txSnapshot = normalizedRow.status === 'Active' ? captureWorkflowMutationSnapshot() : null;
    const saved = await savePeriods(nextList, detailParts.join(' · '), {
      notify: true,
      successMessage: customSuccessMessage,
      skipFlush: normalizedRow.status === 'Active',
      targetId: id,
    });
    if (saved.ok && normalizedRow.status !== 'Active') {
      // Sinkronkan juga perubahan nama/tenggat periode Draft/Archived pada form KPI eksisting agar nama lama tidak bocor ke Review/ZIP
      const wfBeforeRename = readKpiWorkflow();
      const matchedFormForRename = getFormForPeriod(normalizedRow.id || normalizedRow.label, wfBeforeRename, { fallbackToLatest: false });
      if (matchedFormForRename && normalizedRow.label && matchedFormForRename.periodLabel !== normalizedRow.label) {
        ensureKpiFormForPeriod(normalizedRow, currentUser, matchedFormForRename.sections || KPI_SECTIONS_CONFIG);
        if (getAccessToken()) {
          flushPendingStorePushNow().catch(() => undefined);
        }
      }
    }
    if (saved.ok && normalizedRow.status === 'Active') {
      // Pastikan periode aktif langsung memiliki formulir distribusi KPI (kosong untuk periode blank baru, atau default 30 indikator)
      const useBlank = String(normalizedRow.tableTemplate || '').toLowerCase() === 'blank';
      const starterSecs = useBlank ? buildBlankKpiTableStructure().sections : KPI_SECTIONS_CONFIG;
      ensureKpiFormForPeriod(normalizedRow, currentUser, starterSecs, { useBlankTemplate: useBlank });
      const pushRes = await flushPendingStorePushNow().catch((err) => ({ ok: false, error: err?.message }));
      if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
        cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1']);
        if (pushRes.outcome !== 'conflict' && txSnapshot) {
          restoreWorkflowMutationSnapshot(txSnapshot);
        }
        setPeriods(readJSON('prp_periods', DEFAULT_PERIODS));
        const syncErr = pushRes.error || 'Gagal menyinkronkan periode aktif ke server pusat.';
        showFeedback(syncErr, 'error');
        return { ok: false, error: syncErr };
      }
      pushRealtimeNotification({
        kind: 'PERIOD_STATUS',
        title: 'Pembaruan Status & Tenggat Periode Evaluasi',
        message: `${detailParts.join(' · ')}. Silakan periksa status periode pada filter dashboard KPI Anda.`,
        priority: 'WARNING',
        targetType: 'ALL',
        actionUrl: '/internal',
        actionLabel: 'Lihat Status Periode',
        actorName: actor,
        actorEmail: currentUser?.email || 'admin@itpln.ac.id',
      });
      if (getAccessToken()) {
        flushPendingStorePushNow().catch(() => undefined);
      }
    }
    return saved;
  };

  const requestDeletePeriod = (id) => {
    const target = periods.find((p) => p.id === id);
    if (!target) return;
    if (periods.length <= 1) {
      showFeedback('Minimal satu periode evaluasi harus tetap tersedia.', 'error');
      return;
    }
    if (target.status === 'Active') {
      showFeedback('Periode berstatus Active tidak dapat dihapus sebelum periode lain diaktifkan atau statusnya diubah ke Draft/Archived.', 'error');
      return;
    }
    setPendingDeletePeriod(target);
  };

  const confirmDeletePeriod = async () => {
    const target = pendingDeletePeriod;
    setPendingDeletePeriod(null);
    if (!target) return;
    const res = await savePeriods(
      periods.filter((p) => p.id !== target.id),
      `Periode ${target.label || target.id} (${target.id}) dihapus oleh Admin`,
      {
        notify: false,
        skipFlush: true,
        successMessage: `Periode "${target.label || target.id}" sedang dihapus dan disinkronkan ke server...`,
      },
    );
    if (res.ok) {
      removeKpiFormsForDeletedPeriod([target.id, target.label], currentUser);
      await flushPendingStorePushNow().catch(() => undefined);
      showFeedback(`Periode "${target.label || target.id}" berhasil dihapus dan disinkronkan ke seluruh unit.`, 'success');
    }
  };

  const requestResetPeriodData = (periodItem) => {
    if (!periodItem) return;
    setResetPeriodConfirmText('');
    setResetPeriodError('');
    setPendingResetPeriod(periodItem);
  };

  const confirmResetPeriodData = async () => {
    const target = pendingResetPeriod;
    if (!target || resetPeriodBusy) return;
    if (resetPeriodConfirmText.trim().toUpperCase() !== 'RESET') {
      setResetPeriodError('Ketik "RESET" untuk mengonfirmasi pembersihan data periode.');
      return;
    }
    setResetPeriodBusy(true);
    setResetPeriodError('');
    try {
      const wfState = readKpiWorkflow();
      const matchedForm = getFormForPeriod(target.id || target.label, wfState, { fallbackToLatest: false })
        || getFormForPeriod(target.label || target.id, wfState, { fallbackToLatest: false })
        || null;
      const targetFormId = matchedForm?.id || '';
      const targetPeriodKey = target.id || target.label || '';
      if (getAccessToken()) {
        const res = await resetPeriodDataViaBackend({
          formId: targetFormId,
          period: targetPeriodKey,
          confirmText: resetPeriodConfirmText.trim(),
        });
        if (!res?.ok) {
          throw new Error(res?.error || 'Gagal mereset data periode di server.');
        }
        const s = res.summary || {};
        setFeedback(
          `Data periode "${target.label || target.id}" berhasil direset di server (${s.removedSubmissions || 0} pengajuan, ${s.removedDrafts || 0} draf, ${s.removedEvidences || 0} bukti, ${s.removedSpiRecords || 0} audit SPI dibersihkan).`,
        );
      } else {
        if (!targetFormId) {
          throw new Error('Formulir periode belum tersedia untuk direset.');
        }
        resetAllFormKpiData(targetFormId, currentUser);
        setFeedback(`Data periode "${target.label || target.id}" berhasil direset ke kondisi awal.`);
      }
      setPendingResetPeriod(null);
      setResetPeriodConfirmText('');
    } catch (err) {
      setResetPeriodError(err?.message || 'Gagal mereset data periode.');
    } finally {
      setResetPeriodBusy(false);
    }
  };

  const addPeriod = async () => {
    const { todayIso, currentYear, newPeriodId: newId } = getCurrentTimestampInfo();
    const defaultEndIso = todayIso >= `${currentYear}-10-01`
      ? `${currentYear + 1}-12-31`
      : (`${currentYear}-12-31` >= todayIso ? `${currentYear}-12-31` : todayIso);
    const selectedTpl = newPeriodTemplate === 'default' ? 'default' : 'blank';
    const newEntry = {
      id: newId,
      label: `Periode Evaluasi Baru (${periods.length + 1})`,
      start: todayIso,
      end: defaultEndIso,
      status: 'Draft',
      inputOpen: false,
      submissionDeadline: '',
      tableTemplate: selectedTpl,
    };
    const starterStruct = selectedTpl === 'default'
      ? { sections: JSON.parse(JSON.stringify(KPI_SECTIONS_CONFIG)), tableConfig: null }
      : buildBlankKpiTableStructure();
    syncPeriodMasterTable(starterStruct.sections, {
      period: newId,
      periodId: newId,
      periodLabel: newEntry.label,
      actor: currentUser,
      openPeriod: false,
      lockPreviousPeriods: false,
      tableConfig: starterStruct.tableConfig,
      tableTemplate: selectedTpl,
      skipNotification: true,
      allowIncompleteDraft: true,
      note: `Inisialisasi periode draft baru ${newEntry.label} (${selectedTpl === 'default' ? 'Template Default 30 Indikator' : 'Tabel Kosong 1 Indikator'})`,
    });
    await savePeriods(
      [...periods, newEntry],
      `Periode draft baru "${newEntry.label}" (${newId}) ditambahkan`,
      {
        notify: false,
        targetId: newId,
        successMessage: `Periode draft baru "${newEntry.label}" (${selectedTpl === 'blank' ? 'Tabel Kosong 1 Indikator' : 'Template Default 30 Indikator'}) berhasil ditambahkan. Sesuaikan nama/tanggal/status lalu klik Simpan Perubahan pada baris tersebut.`,
      },
    );
  };

  return (
    <section ref={pageRef} className="governance-page">
      <style>{`
        .governance-page {
          max-width: 1680px;
          width: 100%;
          min-width: 0;
          margin: 0 auto;
          padding: 0 0 4rem;
          color: #072534;
        }
        .gov-meta-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 0.75rem;
          padding-bottom: 0.9rem;
          border-bottom: 1px solid #D8E4EA;
          font-family: var(--ent-mono);
          font-size: 0.66rem;
          color: #475569;
          letter-spacing: 0.08em;
          text-transform: uppercase;
        }
        .gov-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          flex-wrap: wrap;
          gap: 1.5rem;
          padding: 1.65rem 0 1.4rem;
        }
        .gov-title {
          margin: 0;
          font: 800 clamp(1.85rem, 3.2vw, 2.75rem)/1.04 Outfit, sans-serif;
          letter-spacing: -0.04em;
          color: #072534;
        }
        .gov-title-mask {
          display: block;
          padding-bottom: 0.05em;
        }
        .gov-title-line {
          display: block;
        }
        .gov-lede {
          max-width: 680px;
          margin: 0.75rem 0 0;
          color: #334155;
          font-size: 0.9rem;
          line-height: 1.65;
        }
        .gov-keyline {
          width: 100%;
          height: 2px;
          background: #094E68;
        }
        .gov-layout {
          display: flex;
          flex-direction: column;
          gap: 1.35rem;
          width: 100%;
          min-width: 0;
        }
        .gov-tabs {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 0.75rem;
          border-bottom: 1px solid #D8E4EA;
          background: #ffffff;
        }
        .gov-tabs-list {
          position: relative;
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 0.25rem;
        }
        .gov-tab-underline {
          position: absolute;
          left: 0;
          top: 0;
          height: 2.5px;
          width: 0;
          background: #094E68;
          opacity: 0;
          pointer-events: none;
        }
        .gov-tab {
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          gap: 0.48rem;
          padding: 0.75rem 0.95rem;
          border: none;
          border-radius: 6px 6px 0 0;
          background: transparent;
          color: #475569;
          text-align: left;
          font-size: 0.8rem;
          font-weight: 600;
          cursor: pointer;
          transition: color 0.18s ease, background-color 0.18s ease;
        }
        .gov-tab:hover {
          color: #072534;
          background: #F7FAFB;
        }
        .gov-tab.active {
          color: #094E68;
          font-weight: 700;
        }
        .gov-tab-idx {
          font-family: var(--ent-mono);
          font-size: 0.64rem;
          color: #475569;
          font-weight: 600;
        }
        .gov-tab.active .gov-tab-idx {
          color: #0E7480;
          font-weight: 700;
        }
        .gov-button {
          position: relative;
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.45rem;
          box-sizing: border-box;
          padding: 0.5rem 0.9rem;
          border: 1px solid #64748B;
          border-radius: 7px;
          background: #ffffff;
          color: #072534;
          font-weight: 600;
          font-size: 0.75rem;
          cursor: pointer;
          text-decoration: none;
          transition: background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease;
          white-space: nowrap;
        }
        .gov-button:hover:not(:disabled) {
          background: #F7FAFB;
          border-color: #094E68;
        }
        .gov-button:focus-within {
          outline: 2px solid #0E7480;
          outline-offset: 2px;
        }
        .gov-button-primary {
          background: #094E68;
          color: #ffffff !important;
          border-color: #094E68;
        }
        .gov-button-primary:hover:not(:disabled) {
          background: #072534;
          color: #ffffff !important;
          border-color: #072534;
        }
        .gov-button-primary span {
          color: #ffffff !important;
        }
        .gov-sr-only {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }
        .gov-table {
          width: 100%;
          min-width: 0;
          max-width: 100%;
          border: 1px solid #D8E4EA;
          border-radius: 8px;
          background: #ffffff;
          overflow: hidden;
        }
        .gov-table-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          flex-wrap: wrap;
          gap: 1rem;
          padding: 1.05rem 1.25rem;
          border-bottom: 1px solid #D8E4EA;
          background: #F7FAFB;
        }
        .gov-table-head h2 {
          margin: 0;
          font: 700 1rem Outfit, sans-serif;
          color: #072534;
          letter-spacing: -0.015em;
        }
        .gov-table-head > div:first-child > span {
          display: block;
          margin-top: 0.2rem;
          color: #475569;
          font-size: 0.75rem;
        }
        .gov-field {
          display: block;
          width: 100%;
          min-height: 44px;
          box-sizing: border-box;
          padding: 0.56rem 0.75rem;
          border: 1px solid #64748B;
          border-radius: 6px;
          background: #ffffff;
          color: #072534;
          font: inherit;
          font-size: 0.8rem;
          transition: border-color 0.18s ease;
        }
        .gov-field::placeholder {
          color: #475569;
        }
        .gov-field:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 1px;
          border-color: #094E68;
        }
        .gov-period-row {
          display: grid;
          grid-template-columns: minmax(170px, 1.3fr) minmax(130px, 0.9fr) minmax(130px, 0.9fr) minmax(185px, 1.2fr) minmax(115px, 0.75fr) auto;
          gap: 0.75rem;
          align-items: start;
          padding: 0.95rem 1.25rem;
          border-bottom: 1px solid #D8E4EA;
          font-size: 0.78rem;
          transition: background-color 0.18s ease;
        }
        .gov-period-cell {
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 0.28rem;
        }
        .gov-period-field-label {
          font-family: var(--ent-mono);
          font-size: 0.62rem;
          font-weight: 700;
          color: #475569;
          text-transform: uppercase;
          letter-spacing: 0.06em;
        }
        .gov-period-row:hover {
          background: #F7FAFB;
        }
        .gov-period-row:last-child {
          border-bottom: none;
        }
        .gov-period-row input:not([type="checkbox"]),
        .gov-period-row select {
          width: 100%;
          min-width: 0;
          min-height: 44px;
          box-sizing: border-box;
          padding: 0.48rem 0.65rem;
          border: 1px solid #64748B;
          border-radius: 6px;
          font-size: 0.78rem;
          background: #ffffff;
          color: #072534;
        }
        .gov-period-row input:not([type="checkbox"]):focus-visible,
        .gov-period-row select:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 1px;
          border-color: #094E68;
        }
        .gov-period-row label {
          min-height: 44px;
          display: inline-flex;
          align-items: center;
          gap: 0.5rem;
          color: #072534;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .gov-audit-row {
          display: grid;
          grid-template-columns: minmax(160px, 205px) minmax(0, 1fr) minmax(140px, 175px);
          gap: 1rem;
          align-items: center;
          padding: 0.9rem 1.25rem;
          border-bottom: 1px solid #D8E4EA;
          font-size: 0.78rem;
          transition: background-color 0.18s ease;
        }
        .gov-audit-row > * {
          min-width: 0;
          overflow-wrap: anywhere;
        }
        .gov-audit-row:hover {
          background: #F7FAFB;
        }
        .gov-audit-row:last-child {
          border-bottom: none;
        }
        .gov-placeholder {
          padding: 2.5rem 1.5rem;
          text-align: center;
          color: #475569;
          font-size: 0.84rem;
        }
        .gov-feedback-banner {
          margin-bottom: 0.85rem;
          padding: 0.75rem 1rem;
          border: 1px solid #094E68;
          background: #F7FAFB;
          border-radius: 6px;
          color: #072534;
          font-size: 0.8rem;
          font-weight: 600;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.75rem;
        }
        .gov-feedback-banner[data-tone="error"] {
          border-color: #DC2626;
          background: #FEF2F2;
          color: #991B1B;
        }
        .gov-feedback-banner[data-tone="success"] {
          border-color: #166534;
          background: #F0FDF4;
          color: #14532D;
        }
        @media (max-width: 1360px) {
          .gov-period-row {
            grid-template-columns: repeat(3, minmax(0, 1fr));
          }
        }
        @media (max-width: 1120px) {
          .gov-audit-row {
            grid-template-columns: 1fr;
            gap: 0.35rem;
          }
          .gov-audit-time {
            text-align: left !important;
          }
        }
        @media (max-width: 900px) {
          .gov-period-row {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (max-width: 768px) {
          .gov-tabs-list {
            flex-wrap: nowrap;
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
            max-width: 100%;
            width: 100%;
            scrollbar-width: thin;
            scrollbar-color: #94B8C7 transparent;
          }
          .gov-tab {
            white-space: nowrap;
            flex-shrink: 0;
          }
          .gov-button,
          .gov-field,
          .gov-period-row input:not([type="checkbox"]),
          .gov-period-row select,
          .gov-period-row label {
            min-height: 44px;
          }
        }
        @media (max-width: 600px) {
          .gov-period-row {
            grid-template-columns: 1fr;
            padding: 0.85rem 0.9rem;
          }
          .gov-table-head {
            padding: 0.9rem;
          }
          .gov-table-head > div {
            min-width: 0;
            max-width: 100%;
          }
          .gov-button {
            white-space: normal;
            text-align: center;
          }
        }
      `}</style>

      <div className="gov-meta-top gov-reveal">
        <span style={{ color: '#094E68', fontWeight: 700 }}>OTORITAS ADMIN · TATA KELOLA PORTAL KPI ITPLN</span>
        <span>
          SIKLUS AKTIF:{' '}
          <strong style={{ color: activePeriod ? '#072534' : '#B91C1C' }}>
            {activePeriod?.label || 'Tidak ada periode aktif (Semua Terarsip/Draft)'}
          </strong>
        </span>
      </div>

      <div className="gov-head">
        <div>
          <h1 className="gov-title">
            <span className="gov-title-mask">
              <span className="gov-title-line">Konfigurasi &amp; Tata Kelola KPI</span>
            </span>
          </h1>
          <p className="gov-lede gov-reveal">
            Pengaturan struktur sel Excel tabel dinamis KPI, pusat review dan pengesahan capaian seluruh unit (termasuk Batal Sahkan), panel notifikasi global, audit trail login, serta mode pemeliharaan sistem.
          </p>
        </div>
      </div>

      <div className="gov-keyline" />

      <div className="gov-layout">
        <div className="gov-tabs gov-reveal">
          <div ref={tabBarRef} role="tablist" aria-label="Sub-modul tata kelola KPI" className="gov-tabs-list">
            {TABS.map(({ idx, id, label, icon: TabIcon }, tabIdx) => {
              const isSelected = activeTab === id;
              return (
                <button
                  key={id}
                  id={`gov-tab-${id}`}
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls="gov-active-tabpanel"
                  tabIndex={isSelected ? 0 : -1}
                  type="button"
                  data-tab-active={isSelected ? 'true' : undefined}
                  className={`gov-tab ${isSelected ? 'active' : ''}`}
                  onClick={() => selectTab(id)}
                  onKeyDown={(e) => handleTabKeyDown(e, tabIdx)}
                >
                  {TabIcon && <TabIcon size={14} />}
                  <span className="gov-tab-idx">{idx}</span>
                  <span>{label}</span>
                </button>
              );
            })}
            <div ref={tabLineRef} className="gov-tab-underline" aria-hidden="true" />
          </div>
        </div>

        <div id="gov-active-tabpanel" ref={tabStageRef} role="tabpanel" aria-labelledby={`gov-tab-${activeTab}`} style={{ minWidth: 0, width: '100%', maxWidth: '100%' }}>
          {feedback && (
            <div
              ref={feedbackBannerRef}
              role={feedbackTone === 'error' ? 'alert' : 'status'}
              aria-live={feedbackTone === 'error' ? 'assertive' : 'polite'}
              data-tone={feedbackTone}
              className="gov-feedback-banner"
            >
              <span>{feedback}</span>
              <button
                type="button"
                aria-label="Tutup pesan status"
                onClick={() => {
                  setFeedback('');
                  setFeedbackTone('info');
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontWeight: 800,
                  fontSize: '0.9rem',
                  lineHeight: 1,
                  padding: '0.2rem 0.35rem',
                  flexShrink: 0,
                }}
              >
                ×
              </button>
            </div>
          )}

          {activeTab === 'kpi-builder' && <KPITableDesigner />}

          {activeTab === 'submissions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem', minWidth: 0, width: '100%', maxWidth: '100%' }}>
              <div
                className="ent-card"
                style={{
                  padding: '1.05rem 1.3rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                }}
              >
                <div>
                  <strong
                    style={{
                      fontSize: '0.95rem',
                      fontFamily: 'Outfit, sans-serif',
                      color: '#072534',
                      display: 'block',
                    }}
                  >
                    Pusat Review Tata Kelola Isian, Pengesahan, &amp; Batal Sahkan KPI Unit
                  </strong>
                  <span style={{ fontSize: '0.78rem', color: '#475569' }}>
                    Periksa capaian dan bukti eviden seluruh unit, berikan catatan revisi per dokumen/baris, sahkan ke SPI, atau batalkan pengesahan (Batal Sahkan).
                  </span>
                </div>
                <button type="button" className="gov-button" onClick={() => selectTab('notifications')}>
                  <Bell size={14} />
                  <span>Buka Panel Notifikasi Global ({globalNotifs.length})</span>
                </button>
              </div>
              <AllSubmissionsTable
                onReviewKpi={(target) => setKpiSelected({ ...target })}
                selectedPeriod={submissionsPeriod}
                onSelectedPeriodChange={setSubmissionsPeriod}
                statusFilter={submissionsStatusFilter}
                onStatusFilterChange={setSubmissionsStatusFilter}
                searchQuery={submissionsSearch}
                onSearchQueryChange={setSubmissionsSearch}
              />
              <KPISubmissionInbox
                selected={kpiSelected}
                onSelect={setKpiSelected}
                selectedPeriod={submissionsPeriod}
                onSelectedPeriodChange={setSubmissionsPeriod}
                statusFilter={submissionsStatusFilter}
                onStatusFilterChange={setSubmissionsStatusFilter}
                searchQuery={submissionsSearch}
                onSearchQueryChange={setSubmissionsSearch}
              />
            </div>
          )}

          {activeTab === 'notifications' && (
            <div className="gov-table">
              <div className="gov-table-head">
                <div>
                  <h2>Panel Notifikasi Global (Riwayat Pengajuan &amp; Catatan Revisi Terpusat)</h2>
                  <span>
                    {`${globalNotifs.length} aktivitas terekam · ${globalNotifs.filter((n) => n.kind === 'WORKFLOW' || n.kind === 'SUBMISSION_STATUS').length} alur pengajuan · ${globalNotifs.filter((n) => n.kind === 'REVISION').length} catatan revisi/batal sahkan · ${emailOutbox.length} log email tercatat`}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="gov-button"
                    onClick={() => {
                      setNotifKindFilter('');
                      setNotifSearch('');
                    }}
                  >
                    <RotateCcw size={13} /> Reset Filter
                  </button>
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                  gap: '0.65rem',
                  padding: '0.9rem 1.25rem',
                  background: '#F7FAFB',
                  borderBottom: '1px solid #D8E4EA',
                }}
              >
                <input
                  id="gov-notif-search"
                  name="notif_search"
                  className="gov-field"
                  type="search"
                  aria-label="Cari riwayat notifikasi global"
                  placeholder="Cari unit kerja, judul pengajuan, atau isi catatan revisi..."
                  value={notifSearch}
                  onChange={(e) => setNotifSearch(e.target.value)}
                />
                <select
                  id="gov-notif-kind"
                  name="notif_kind"
                  className="gov-field"
                  aria-label="Filter kategori notifikasi"
                  value={notifKindFilter}
                  onChange={(e) => setNotifKindFilter(e.target.value)}
                >
                  <option value="">Semua kategori aktivitas</option>
                  <option value="WORKFLOW">Alur Pengajuan &amp; Pengesahan KPI (Workflow)</option>
                  <option value="REVISION">Catatan Revisi Eviden / Baris &amp; Batal Sahkan</option>
                  <option value="BROADCAST">Siaran Instruksi Admin</option>
                  <option value="STRUCTURE_SYNC">Sinkronisasi Struktur Tabel KPI</option>
                  <option value="PERIOD_STATUS">Status &amp; Tenggat Periode Evaluasi</option>
                </select>
              </div>

              {filteredGlobalNotifs.length === 0 ? (
                <div className="gov-placeholder">
                  Belum ada rekaman notifikasi global yang cocok dengan filter saat ini. Setiap pengajuan unit dan catatan revisi eviden akan otomatis tercatat di sini.
                </div>
              ) : (
                filteredGlobalNotifs.map((n) => {
                  const isRev = n.kind === 'REVISION';
                  const isSub = n.kind === 'SUBMISSION_STATUS' || n.kind === 'WORKFLOW';
                  const kindBadgeLabel = {
                    REVISION: 'CATATAN REVISI',
                    WORKFLOW: 'ALUR PENGAJUAN',
                    SUBMISSION_STATUS: 'ALUR PENGAJUAN',
                    BROADCAST: 'SIARAN ADMIN',
                    BROADCAST_ACK: 'KONFIRMASI SIARAN',
                    STRUCTURE_SYNC: 'SINKRONISASI TABEL',
                    TABLE_SYNC: 'SINKRONISASI TABEL',
                    PERIOD_STATUS: 'STATUS PERIODE',
                  }[n.kind] || n.kind;
                  return (
                    <div
                      key={n.id}
                      className="gov-audit-row"
                      style={{
                        background: isRev ? '#FFFBEB' : isSub ? '#F0FDF4' : '#FFFFFF',
                      }}
                    >
                      <div>
                        <strong
                          style={{
                            color: isRev ? '#92400E' : isSub ? '#166534' : '#094E68',
                            fontSize: '0.72rem',
                            fontFamily: 'var(--ent-mono)',
                            display: 'block',
                          }}
                        >
                          {kindBadgeLabel}
                        </strong>
                        <small style={{ display: 'block', color: '#475569', marginTop: '2px', fontSize: '0.71rem' }}>
                          Oleh: {n.actorName || n.actorEmail || 'Sistem'}
                        </small>
                        {n.targetValue && (
                          <small style={{ display: 'block', color: '#094E68', fontWeight: 700, fontSize: '0.69rem', marginTop: '2px' }}>
                            Sasaran: {n.targetValue}
                          </small>
                        )}
                      </div>
                      <div>
                        <strong style={{ display: 'block', color: '#072534', fontSize: '0.82rem', marginBottom: '0.2rem' }}>
                          {n.title}
                        </strong>
                        <span style={{ color: '#334155', lineHeight: 1.5, display: 'block' }}>{n.message}</span>
                        {n.actionUrl && (
                          <Link
                            to={n.actionUrl}
                            style={{ display: 'inline-block', marginTop: '0.3rem', fontSize: '0.72rem', fontWeight: 700, color: '#094E68' }}
                          >
                            {n.actionLabel || 'Buka Rincian'}
                          </Link>
                        )}
                      </div>
                      <time
                        className="gov-audit-time"
                        dateTime={n.createdAt}
                        style={{
                          color: '#475569',
                          fontFamily: 'var(--ent-mono)',
                          fontSize: '0.71rem',
                          fontVariantNumeric: 'tabular-nums',
                          textAlign: 'right',
                        }}
                      >
                        {Number.isFinite(Date.parse(n.createdAt)) ? new Date(n.createdAt).toLocaleString('id-ID') : n.createdAt}
                      </time>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'settings' && <SystemSettings />}

          {activeTab === 'periods' && (
            <div className="gov-table">
              <div className="gov-table-head">
                <div>
                  <h2>Manajemen Periode Evaluasi KPI</h2>
                  <span>Kelola siklus aktif, periode draf baru, tenggat pengisian, serta arsip historis seluruh unit kerja</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <select
                    aria-label="Template tabel periode baru"
                    className="gov-field"
                    value={newPeriodTemplate}
                    onChange={(e) => setNewPeriodTemplate(e.target.value)}
                    style={{ minHeight: '42px', fontSize: '0.76rem', fontWeight: 700 }}
                  >
                    <option value="blank">Struktur Awal: Tabel Kosong (1 Indikator)</option>
                    <option value="default">Struktur Awal: Salin Template Default (30 Indikator)</option>
                  </select>
                  <button type="button" className="gov-button gov-button-primary" onClick={addPeriod}>
                    <Plus size={14} />
                    <span>Tambah Periode Baru</span>
                  </button>
                </div>
              </div>
              {periods.map((period) => {
                const isOnlyPeriod = periods.length <= 1;
                const isActiveStatus = period.status === 'Active';
                const canDeletePeriod = !isOnlyPeriod && !isActiveStatus;
                const deleteDisabledReason = isOnlyPeriod
                  ? 'Minimal satu periode evaluasi harus tetap tersedia.'
                  : 'Periode berstatus Active tidak dapat dihapus sebelum dinonaktifkan/diarsipkan atau periode lain diaktifkan.';
                return (
                  <PeriodRow
                    key={period.id}
                    period={period}
                    globalDeadline={readSystemConfig().submissionDeadline}
                    canDelete={canDeletePeriod}
                    deleteDisabledReason={deleteDisabledReason}
                    onSavePeriod={saveEditedPeriod}
                    onCancelEdit={() => {
                      setFeedback('');
                      setFeedbackTone('info');
                    }}
                    onDeletePeriod={requestDeletePeriod}
                    onResetPeriodData={requestResetPeriodData}
                  />
                );
              })}
            </div>
          )}

          {pendingDeletePeriod && (() => {
            const deleteDialog = (
              <div
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="gov-delete-period-title"
                data-top-modal="true"
                onClick={(event) => {
                  if (event.target === event.currentTarget) setPendingDeletePeriod(null);
                }}
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 1450,
                  background: 'rgba(6, 44, 61, 0.58)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '1rem',
                }}
              >
                <div
                  style={{
                    width: 'min(440px, 100%)',
                    background: '#FFFFFF',
                    borderRadius: '10px',
                    border: '1px solid #FCA5A5',
                    boxShadow: '0 24px 48px rgba(7, 37, 52, 0.24)',
                    padding: '1.35rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginBottom: '0.55rem', color: '#991B1B' }}>
                    <AlertTriangle size={18} />
                    <h3
                      id="gov-delete-period-title"
                      style={{ margin: 0, fontSize: '1.02rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
                    >
                      Konfirmasi Hapus Periode Evaluasi
                    </h3>
                  </div>
                  <p style={{ margin: '0 0 1.1rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
                    Anda yakin ingin menghapus periode <strong>{pendingDeletePeriod.label || pendingDeletePeriod.id}</strong> ({pendingDeletePeriod.start} s.d. {pendingDeletePeriod.end}, status {pendingDeletePeriod.status})? Tindakan ini tidak dapat dibatalkan.
                  </p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="gov-button"
                      style={{ minHeight: '44px' }}
                      onClick={() => setPendingDeletePeriod(null)}
                    >
                      <X size={14} />
                      <span>Batal</span>
                    </button>
                    <button
                      type="button"
                      className="gov-button"
                      style={{ minHeight: '44px', background: '#B91C1C', borderColor: '#B91C1C', color: '#FFFFFF' }}
                      onClick={confirmDeletePeriod}
                    >
                      <Trash2 size={14} />
                      <span>Ya, Hapus Periode</span>
                    </button>
                  </div>
                </div>
              </div>
            );
            return typeof document !== 'undefined' ? createPortal(deleteDialog, document.body) : deleteDialog;
          })()}

          {pendingResetPeriod && (() => {
            const isConfirmValid = resetPeriodConfirmText.trim().toUpperCase() === 'RESET';
            const resetPeriodDialog = (
              <div
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="gov-reset-period-title"
                data-top-modal="true"
                onClick={(event) => {
                  if (event.target === event.currentTarget && !resetPeriodBusy) {
                    setPendingResetPeriod(null);
                    setResetPeriodConfirmText('');
                    setResetPeriodError('');
                  }
                }}
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 1460,
                  background: 'rgba(6, 44, 61, 0.6)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '1rem',
                }}
              >
                <div
                  style={{
                    width: 'min(500px, 100%)',
                    background: '#FFFFFF',
                    borderRadius: '10px',
                    border: '1px solid #FCA5A5',
                    boxShadow: '0 24px 48px rgba(7, 37, 52, 0.28)',
                    padding: '1.35rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.85rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', color: '#991B1B' }}>
                    <AlertTriangle size={18} />
                    <h3
                      id="gov-reset-period-title"
                      style={{ margin: 0, fontSize: '1.02rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
                    >
                      Konfirmasi Reset Data Periode
                    </h3>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
                    Anda akan mereset seluruh data pengisian untuk periode <strong>{pendingResetPeriod.label || pendingResetPeriod.id}</strong> ({pendingResetPeriod.start} s.d. {pendingResetPeriod.end}).
                  </p>
                  <div style={{ padding: '0.75rem 0.9rem', borderRadius: '8px', background: '#FEF2F2', border: '1px solid #FCA5A5', fontSize: '0.76rem', color: '#7F1D1D', lineHeight: 1.5 }}>
                    <strong>Data yang dibersihkan permanen:</strong> seluruh pengajuan unit, status pengesahan/kunci final, draf, bukti unggahan beserta berkas server, catatan revisi, override Admin, serta status dan catatan pemeriksaan SPI pada periode ini.
                  </div>
                  <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: '#F7FAFB', border: '1px solid #CBD5E1', fontSize: '0.75rem', color: '#334155', lineHeight: 1.5 }}>
                    <strong>Tetap dipertahankan:</strong> definisi periode, templat indikator &amp; rumus Excel, daftar akun pengguna, kebijakan sistem, dan Audit Trail.
                  </div>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
                    <span>Ketik <code>RESET</code> untuk mengonfirmasi:</span>
                    <input
                      type="text"
                      name="gov_reset_period_confirm"
                      className="gov-field"
                      autoFocus
                      autoComplete="off"
                      disabled={resetPeriodBusy}
                      placeholder="RESET"
                      value={resetPeriodConfirmText}
                      onChange={(e) => {
                        setResetPeriodConfirmText(e.target.value);
                        if (resetPeriodError) setResetPeriodError('');
                      }}
                    />
                  </label>
                  {resetPeriodError && (
                    <div role="alert" style={{ padding: '0.6rem 0.75rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#991B1B', fontSize: '0.76rem', fontWeight: 700 }}>
                      {resetPeriodError}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="gov-button"
                      disabled={resetPeriodBusy}
                      style={{ minHeight: '44px' }}
                      onClick={() => {
                        setPendingResetPeriod(null);
                        setResetPeriodConfirmText('');
                        setResetPeriodError('');
                      }}
                    >
                      <X size={14} />
                      <span>Batal</span>
                    </button>
                    <button
                      type="button"
                      className="gov-button"
                      disabled={!isConfirmValid || resetPeriodBusy}
                      style={{
                        minHeight: '44px',
                        background: !isConfirmValid || resetPeriodBusy ? '#FCA5A5' : '#B91C1C',
                        borderColor: '#B91C1C',
                        color: '#FFFFFF',
                        cursor: !isConfirmValid || resetPeriodBusy ? 'not-allowed' : 'pointer',
                      }}
                      onClick={confirmResetPeriodData}
                    >
                      <RotateCcw size={14} />
                      <span>{resetPeriodBusy ? 'Mereset di Server...' : 'Ya, Reset Data Periode'}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
            return typeof document !== 'undefined' ? createPortal(resetPeriodDialog, document.body) : resetPeriodDialog;
          })()}

          {activeTab === 'audit' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
              <div className="gov-table">
                <div className="gov-table-head">
                  <div>
                    <h2>Rekap Waktu Login Terakhir Pengguna (Admin, SPI, &amp; Unit Kerja)</h2>
                    <span>
                      Menampilkan seluruh {loginSummaryRows.length} akun terdaftar ({loggedInAccountCount} akun sudah tercatat login pada Portal KPI ITPLN)
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {loginSummaryRows.length > 8 && (
                      <button
                        type="button"
                        className="gov-button"
                        onClick={() => setShowAllLoginSummary((prev) => !prev)}
                      >
                        {showAllLoginSummary ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        <span>{showAllLoginSummary ? 'Ringkas' : `Tampilkan Semua (${loginSummaryRows.length})`}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="gov-button"
                      onClick={() => setAuditFilter((f) => ({ ...f, action: f.action === 'LOGIN_BERHASIL' ? '' : 'LOGIN_BERHASIL' }))}
                    >
                      <History size={14} />
                      <span>{auditFilter.action === 'LOGIN_BERHASIL' ? 'Tampilkan Semua Aktivitas' : 'Saring Log Login Saja'}</span>
                    </button>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '0.65rem', padding: '0.95rem 1.25rem' }}>
                  {(showAllLoginSummary ? loginSummaryRows : loginSummaryRows.slice(0, 8)).map((u) => (
                    <div key={u.email} style={{ padding: '0.7rem 0.85rem', borderRadius: '6px', border: '1px solid #D8E4EA', background: '#F7FAFB' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                        <strong style={{ fontSize: '0.78rem', color: '#072534' }}>{u.unit}</strong>
                        <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 800, color: '#094E68' }}>{u.roleLabel}</span>
                      </div>
                      <div style={{ fontSize: '0.69rem', color: '#475569', marginTop: '0.15rem' }}>{u.email}</div>
                      <div style={{ fontSize: '0.71rem', fontWeight: 700, color: u.lastLoginAt ? '#166534' : '#64748B', marginTop: '0.3rem', fontFamily: 'var(--ent-mono)' }}>
                        {u.lastLoginAt && Number.isFinite(Date.parse(u.lastLoginAt))
                          ? `Login: ${new Date(u.lastLoginAt).toLocaleString('id-ID')}${u.loginCount > 0 ? ` (${u.loginCount}x)` : ''}`
                          : 'Belum tercatat login'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="gov-table">
                <div className="gov-table-head">
                  <div>
                    <h2>Log Audit Aktivitas Sistem</h2>
                    <span>Rekam jejak autentikasi pengguna, perubahan struktur KPI, keputusan pengesahan/batal sahkan, dan kebijakan sistem</span>
                  </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button type="button" className="gov-button" onClick={() => selectTab('settings')}>
                    <Settings2 size={14} /> Kebijakan Sistem
                  </button>
                  <button type="button" className="gov-button" onClick={downloadAuditCsv}>
                    <Download size={14} /> Unduh Log Audit CSV ({filteredAudit.length})
                  </button>
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 165px), 1fr))',
                  gap: '0.65rem',
                  padding: '0.95rem 1.25rem',
                  background: '#F7FAFB',
                  borderBottom: '1px solid #D8E4EA',
                  alignItems: 'end',
                }}
              >
                <label htmlFor="gov-audit-search" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                  <span>Kata Kunci</span>
                  <input
                    id="gov-audit-search"
                    name="audit_search"
                    className="gov-field"
                    type="search"
                    aria-label="Cari audit"
                    placeholder="Cari aktivitas, detail, pelaku..."
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <label htmlFor="gov-audit-action" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                  <span>Jenis Aksi</span>
                  <select
                    id="gov-audit-action"
                    name="audit_action"
                    className="gov-field"
                    aria-label="Filter aksi"
                    value={auditFilter.action}
                    onChange={(e) => setAuditFilter((f) => ({ ...f, action: e.target.value }))}
                  >
                    <option value="">Semua aksi</option>
                    {auditActions.map((a) => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                </label>
                <label htmlFor="gov-audit-actor" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                  <span>Pelaku</span>
                  <select
                    id="gov-audit-actor"
                    name="audit_actor"
                    className="gov-field"
                    aria-label="Filter pelaku"
                    value={auditFilter.actor}
                    onChange={(e) => setAuditFilter((f) => ({ ...f, actor: e.target.value }))}
                  >
                    <option value="">Semua pelaku</option>
                    {auditActors.map((a) => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                </label>
                <label htmlFor="gov-audit-from" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                  <span>Dari Tanggal</span>
                  <input
                    id="gov-audit-from"
                    name="audit_from"
                    className="gov-field"
                    type="date"
                    aria-label="Dari tanggal"
                    value={auditFilter.from}
                    onChange={(e) => setAuditFilter((f) => ({ ...f, from: e.target.value }))}
                    onInput={(e) => {
                      const val = String(e.target.value || '').trim();
                      if (/^\d{4}-\d{2}-\d{2}$/.test(val) || val === '') {
                        setAuditFilter((f) => (f.from === val ? f : { ...f, from: val }));
                      }
                    }}
                  />
                </label>
                <label htmlFor="gov-audit-to" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                  <span>Sampai Tanggal</span>
                  <input
                    id="gov-audit-to"
                    name="audit_to"
                    className="gov-field"
                    type="date"
                    aria-label="Sampai tanggal"
                    value={auditFilter.to}
                    onChange={(e) => setAuditFilter((f) => ({ ...f, to: e.target.value }))}
                    onInput={(e) => {
                      const val = String(e.target.value || '').trim();
                      if (/^\d{4}-\d{2}-\d{2}$/.test(val) || val === '') {
                        setAuditFilter((f) => (f.to === val ? f : { ...f, to: val }));
                      }
                    }}
                  />
                </label>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="gov-button"
                    style={{ minHeight: '44px', padding: '0.4rem 0.65rem' }}
                    onClick={() => {
                      const today = toLocalDateKey(new Date().toISOString());
                      setAuditFilter((f) => ({ ...f, from: today, to: today }));
                    }}
                  >
                    Hari Ini
                  </button>
                  <button
                    type="button"
                    className="gov-button"
                    style={{ minHeight: '44px', padding: '0.4rem 0.65rem' }}
                    onClick={() => {
                      const now = new Date();
                      const weekAgo = new Date(now.getTime() - 6 * 86400000);
                      setAuditFilter((f) => ({
                        ...f,
                        from: toLocalDateKey(weekAgo.toISOString()),
                        to: toLocalDateKey(now.toISOString()),
                      }));
                    }}
                  >
                    7 Hari
                  </button>
                  <button
                    type="button"
                    className="gov-button"
                    style={{ minHeight: '44px', padding: '0.4rem 0.65rem' }}
                    onClick={() => {
                      setServerFilteredAudit(null);
                      setSearch('');
                      setAuditFilter({ action: '', actor: '', from: '', to: '' });
                      setAuditReloadNonce((n) => n + 1);
                    }}
                  >
                    <RotateCcw size={13} /> Reset Filter
                  </button>
                </div>
              </div>
              {filteredAudit.length ? (
                filteredAudit.map((item) => {
                  const isSecurityAlert = item.action === 'SECURITY_VIOLATION' || item.action === 'LOGIN_TERKUNCI';
                  return (
                  <div
                    className="gov-audit-row"
                    key={item.id}
                    style={isSecurityAlert ? { background: '#FEF2F2', borderLeft: '3px solid #B91C1C' } : undefined}
                  >
                    <div>
                      <strong style={{ color: isSecurityAlert ? '#B91C1C' : '#072534', fontSize: '0.76rem', fontFamily: 'var(--ent-mono)', letterSpacing: '0.02em' }}>
                        {item.action}
                      </strong>
                      <small style={{ display: 'block', color: '#475569', marginTop: '2px', fontSize: '0.72rem' }}>
                        {item.actor || 'Pelaku tidak tercatat'}
                      </small>
                    </div>
                    <span style={{ color: isSecurityAlert ? '#7F1D1D' : '#334155', lineHeight: 1.5 }}>{item.detail}</span>
                    <time
                      className="gov-audit-time"
                      dateTime={item.at}
                      style={{
                        color: '#475569',
                        fontFamily: 'var(--ent-mono)',
                        fontSize: '0.71rem',
                        fontVariantNumeric: 'tabular-nums',
                        textAlign: 'right',
                      }}
                    >
                      {Number.isFinite(Date.parse(item.at)) ? new Date(item.at).toLocaleString('id-ID') : item.at}
                    </time>
                  </div>
                  );
                })
              ) : (
                <div className="gov-placeholder">Tidak ada aktivitas audit yang sesuai dengan kriteria pencarian.</div>
              )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
