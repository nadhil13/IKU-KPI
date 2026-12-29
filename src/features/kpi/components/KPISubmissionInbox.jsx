import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import gsap from 'gsap';
import {
  AlertTriangle, Check, ExternalLink, Eye, Download, FileText, Image as ImageIcon,
  Link2, Search, ShieldCheck, X, Layers, History, CheckCircle2,
  Save, FolderDown, PenLine, Send, MessageSquareWarning, Trash2, Plus, Lock, RotateCcw, Undo2, FileSpreadsheet, Printer,
} from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import { KPI_SECTIONS_CONFIG } from '../kpiTemplateConfig';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { prefersReducedMotion, runArchitecturalMotion } from '../../../lib/smoothScroll';
import KPIDataEntrySheet, { EvidencePreviewModal } from './KPIDataEntrySheet';
import {
  KPI_TRANSITIONS,
  readKpiWorkflow,
  readUnitSubmission,
  readUnitDraft,
  readUnitEvidence,
  reviewUnitKpi,
  unapproveUnitKpi,
  reviewUnitEvidence,
  verifyAllPendingUnitEvidence,
  addUnitEvidenceByAdmin,
  updateUnitEvidenceByAdmin,
  removeUnitEvidenceByAdmin,
  saveUnitKpiByAdmin,
  resetUnitKpiByAdmin,
  resetAllFormKpiData,
  subscribeKpiWorkflow,
  readIntegratedKpiBoard,
  ensureDefaultKpiDistribution,
  getEditableItemsForUser,
  evaluateRenbangValidationStatus,
  setRenbangFinalValidation,
  listKpiPeriodsWithStatus,
  formatPeriodDisplayName,
  getFormForPeriod,
  doesFormMatchPeriod,
  captureWorkflowMutationSnapshot,
  restoreWorkflowMutationSnapshot,
  takePendingDeferredEmails,
  clearPendingDeferredEmails,
} from '../kpiWorkflowStore';
import { computeKpiItem, computeKpiMaxPositiveScore, formatIndonesianNumber, getKpiAchievementMeta, resolveItemPicRoles } from '../kpiSchema';
import { downloadKpiExcelViaBackend, downloadKpiPdfViaBackend } from '../../../lib/reportClient';
import {
  uploadEvidenceFileToServer,
  downloadProtectedEvidenceFile,
  downloadEvidenceBundleAsZip,
  hasEvidenceBinary,
  validateEvidenceFileSelection,
} from '../../../lib/evidenceClient';
import {
  bootstrapFromBackend,
  cancelPendingStorePush,
  dispatchEmailAuditViaBackend,
  fetchAuditFromBackend,
  flushPendingStorePushNow,
  getAccessToken,
  resetPeriodDataViaBackend,
} from '../../../lib/realtimeSync';
import { readAudit } from '../../internal/adminStore';
import { readMergedUsers } from '../../auth/authAccounts';

const labels = {
  EMPTY: 'Belum Mengirim',
  COPIC_ONLY: 'Co-PIC (Kolaborasi)',
  DRAFT: 'Belum Mengirim (Draft)',
  SUBMITTED: 'Menunggu review Admin',
  APPROVED: 'Disahkan Admin',
  NEEDS_REVISION: 'Perlu revisi / buka kembali',
  REJECTED: 'Ditolak',
  LOCKED: 'Dikunci final',
};

const badgeFor = (status) => {
  if (status === 'SUBMITTED') return 'ent-badge ent-badge-submitted';
  if (status === 'APPROVED') return 'ent-badge ent-badge-approved';
  if (status === 'NEEDS_REVISION') return 'ent-badge ent-badge-revision';
  if (status === 'REJECTED') return 'ent-badge ent-badge-rejected';
  if (status === 'LOCKED') return 'ent-badge ent-badge-locked';
  return 'ent-badge';
};

const actionLabels = {
  APPROVED: 'Sahkan Pengajuan',
  NEEDS_REVISION: 'Minta Revisi',
  REJECTED: 'Tolak Pengajuan',
  LOCKED: 'Kunci Final',
};

const actionLabel = (from, to) => {
  if ((from === 'APPROVED' || from === 'LOCKED') && to === 'NEEDS_REVISION') {
    return 'Batal Sahkan';
  }
  return actionLabels[to] || labels[to];
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function KPISubmissionInbox({
  selected: controlledSelected,
  onSelect,
  selectedPeriod: controlledSelectedPeriod,
  onSelectedPeriodChange,
  statusFilter,
  onStatusFilterChange,
  searchQuery,
  onSearchQueryChange,
}) {
  const { currentUser } = useAuth();
  const rootRef = useRef(null);
  const reviewModalCardRef = useRef(null);
  const transactionalBusyRef = useRef(false);
  const [state, setState] = useState(readKpiWorkflow);
  const [auditTick, setAuditTick] = useState(0);
  const [serverAuditEntries, setServerAuditEntries] = useState([]);
  const [loadingInboxAudit, setLoadingInboxAudit] = useState(true);
  const [showAllInboxAudit, setShowAllInboxAudit] = useState(false);
  const [localSelected, setLocalSelected] = useState(null);
  const [previewDoc, setPreviewDoc] = useState(null);
  const [showIntegratedSheet, setShowIntegratedSheet] = useState(false);
  const [showEvidenceVault, setShowEvidenceVault] = useState(false);
  const [boardViewMode, setBoardViewMode] = useState('auto');
  const [vaultUnitFilter, setVaultUnitFilter] = useState('');
  const [vaultStatusFilter, setVaultStatusFilter] = useState('');
  const [adminUnitEdits, setAdminUnitEdits] = useState(null);
  const [savedNotice, setSavedNotice] = useState('');
  const [evActionPanel, setEvActionPanel] = useState(null);
  const [newUnitEv, setNewUnitEv] = useState(null);
  const [internalSearch, setInternalSearch] = useState('');
  const [internalFilter, setInternalFilter] = useState('');
  const search = searchQuery !== undefined ? searchQuery : internalSearch;
  const setSearch = onSearchQueryChange || setInternalSearch;
  const filter = statusFilter !== undefined ? statusFilter : internalFilter;
  const setFilter = onStatusFilterChange || setInternalFilter;
  const [note, setNote] = useState('');
  const [complete, setComplete] = useState(false);
  const [pendingUnlock, setPendingUnlock] = useState(null);
  const [pendingResetUnit, setPendingResetUnit] = useState(null);
  const [pendingResetPeriod, setPendingResetPeriod] = useState(null);
  const [resetPeriodConfirmText, setResetPeriodConfirmText] = useState('');
  const [resetPeriodBusy, setResetPeriodBusy] = useState(false);
  const [resetPeriodError, setResetPeriodError] = useState('');
  const [savingTransition, setSavingTransition] = useState(false);
  const [zipProgressLabel, setZipProgressLabel] = useState('');
  const [error, setError] = useState('');
  const [isMobileView, setIsMobileView] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 768
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setIsMobileView(window.innerWidth <= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const selected = controlledSelected !== undefined ? controlledSelected : localSelected;
  const updateSelected = useCallback((next) => {
    if (onSelect) onSelect(next);
    else setLocalSelected(next);
    setNote('');
    setComplete(false);
    setError('');
    setAdminUnitEdits(null);
    if (next) setSavedNotice('');
    setEvActionPanel(null);
    setNewUnitEv(null);
  }, [onSelect]);

  useEffect(() => {
    // subscribeKpiWorkflow sudah mencakup prp-kpi-workflow-updated, prp-admin-updated, dan storage
    const offWorkflow = subscribeKpiWorkflow(() => {
      if (transactionalBusyRef.current) return;
      setState(readKpiWorkflow());
      setAuditTick((n) => n + 1);
    });
    return () => {
      offWorkflow();
    };
  }, []);

  const periodsWithStatus = useMemo(() => {
    void auditTick;
    return listKpiPeriodsWithStatus(state);
  }, [state, auditTick]);
  const [internalSelectedPeriod, setInternalSelectedPeriod] = useState(() => {
    const pList = listKpiPeriodsWithStatus(state);
    const active = pList.find((p) => p.inputOpen || p.status === 'Active');
    return active?.year || active?.id || '2026';
  });
  const rawSelectedPeriod = controlledSelectedPeriod !== undefined ? controlledSelectedPeriod : internalSelectedPeriod;
  const setSelectedPeriod = onSelectedPeriodChange || setInternalSelectedPeriod;

  const selectedPeriod = useMemo(() => {
    if (rawSelectedPeriod === 'ALL' || periodsWithStatus.length === 0) return rawSelectedPeriod;
    const stillExists = periodsWithStatus.some(
      (p) => String(p.year) === String(rawSelectedPeriod) || String(p.id) === String(rawSelectedPeriod),
    );
    if (stillExists) return rawSelectedPeriod;
    const fallback = periodsWithStatus.find((p) => p.inputOpen || p.status === 'Active') || periodsWithStatus[0];
    return fallback?.year || fallback?.id || rawSelectedPeriod;
  }, [periodsWithStatus, rawSelectedPeriod]);

  const latestForm = useMemo(() => {
    if (selectedPeriod === 'ALL') {
      return state.forms[state.forms.length - 1] || null;
    }
    return getFormForPeriod(selectedPeriod, state, { fallbackToLatest: true }) || state.forms[state.forms.length - 1] || null;
  }, [selectedPeriod, state]);
  const integratedBoard = useMemo(
    () => (latestForm ? readIntegratedKpiBoard(latestForm.id, state, { confirmedOnly: false }) : null),
    [latestForm, state],
  );
  const confirmedBoard = useMemo(
    () => (latestForm ? readIntegratedKpiBoard(latestForm.id, state, { confirmedOnly: true }) : null),
    [latestForm, state],
  );

  useEffect(() => {
    let active = true;
    fetchAuditFromBackend({ limit: 120 })
      .then((res) => {
        if (!active) return;
        if (res?.ok && Array.isArray(res.entries)) {
          setServerAuditEntries(res.entries);
        }
        setLoadingInboxAudit(false);
      })
      .catch(() => {
        if (active) setLoadingInboxAudit(false);
      });
    return () => {
      active = false;
    };
  }, [auditTick, currentUser?.email]);

  const activeUserEmails = useMemo(() => {
    void auditTick;
    return new Set(
      readMergedUsers()
        .filter((u) => u?.email && u.status !== 'Nonaktif')
        .map((u) => String(u.email).trim().toLowerCase()),
    );
  }, [auditTick]);

  const kpiAuditEntries = useMemo(() => {
    void auditTick;
    const byId = new Map();
    [...serverAuditEntries, ...readAudit()].forEach((entry) => {
      if (entry?.id && !byId.has(entry.id)) {
        byId.set(entry.id, entry);
      }
    });
    const allSorted = [...byId.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const matched = allSorted.filter((entry) =>
      /KPI|EVIDENCE|DISTRIBUSI|PUBLIKASI|VALIDASI|ORGANISASI|PERIODE|SYNC_CONFIG|BROADCAST|PENGGUNA|RESET_PASSWORD|LAPORAN|KONFIGURASI|SPI_AUDIT/i.test(String(entry.action || '')),
    );
    const source = matched.length > 0 ? matched : allSorted;
    return showAllInboxAudit ? source.slice(0, 60) : source.slice(0, 15);
  }, [auditTick, serverAuditEntries, showAllInboxAudit]);

  const form = state.forms.find((f) => f.id === selected?.formId);
  const record = selected && readUnitSubmission(selected.formId, selected.email, state);
  const draft = selected && readUnitDraft(selected.formId, selected.email, state);
  const selectedFormBoard = useMemo(
    () => (form ? readIntegratedKpiBoard(form.id, state) : null),
    [form, state],
  );

  useEffect(() => {
    if (!rootRef.current) return undefined;
    return runArchitecturalMotion(rootRef.current, {
      heroSelector: '.inbox-summary-strip',
      revealGroups: [
        { selector: '.inbox-unit-card', stagger: 0.04 },
        { selector: '.inbox-audit-panel', stagger: 0.05 },
      ],
      instantVisible: true,
    });
  }, [selectedPeriod]);

  const selectedModalKey = selected && form ? `${selected.formId}:${selected.email}` : '';
  useEffect(() => {
    if (!selectedModalKey || !reviewModalCardRef.current) return undefined;
    if (prefersReducedMotion()) {
      gsap.set(reviewModalCardRef.current, { opacity: 1, clearProps: 'transform' });
      return undefined;
    }
    const tween = gsap.fromTo(
      reviewModalCardRef.current,
      { opacity: 0, y: 10 },
      {
        opacity: 1,
        y: 0,
        duration: 0.24,
        ease: 'expo.out',
        clearProps: 'transform',
        overwrite: 'auto',
      },
    );
    return () => {
      tween.kill();
    };
  }, [selectedModalKey]);

  useEffect(() => {
    if (!selected && !pendingUnlock && !pendingResetUnit) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (savingTransition) return;
        if (pendingResetUnit) {
          event.stopPropagation();
          setPendingResetUnit(null);
        } else if (pendingUnlock) {
          event.stopPropagation();
          setPendingUnlock(null);
        } else if (selected && form && !previewDoc && !(typeof document !== 'undefined' && document.querySelector('[data-top-modal="true"]'))) {
          updateSelected(null);
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selected, form, previewDoc, pendingUnlock, pendingResetUnit, savingTransition, updateSelected]);

  const mutate = async (action) => {
    setError('');
    try {
      if (!currentUser) throw new Error('Silakan masuk kembali.');
      await action();
      setComplete(false);
    } catch (err) {
      setError(err.message);
    }
  };

  // Jalur tulis transaksional untuk status kritis (Sahkan / Kunci Final / Revisi / Tolak / Batal Sahkan / Validasi Final):
  // Status baru dan email audit hanya dikonfirmasi SETELAH penyimpanan persisten di server mengembalikan 200 OK
  // atau terverifikasi sudah ter-commit di server saat terjadi timeout jaringan sisi klien.
  const runTransactionalWorkflowAction = async (mutationFn, successMessage, { verifyCommitted } = {}) => {
    setError('');
    setSavedNotice('');
    if (!currentUser) {
      setError('Silakan masuk kembali.');
      return false;
    }
    if (savingTransition || transactionalBusyRef.current) return false;
    transactionalBusyRef.current = true;
    setSavingTransition(true);
    clearPendingDeferredEmails();
    const snapshot = captureWorkflowMutationSnapshot();
    try {
      await mutationFn();
      // Perbarui Daftar Kedua & Panel Konsolidasi serentak dengan Daftar Pertama agar tidak pernah tertinggal
      setState(readKpiWorkflow());
      if (getAccessToken()) {
        const pushRes = await Promise.race([
          flushPendingStorePushNow(),
          new Promise((resolve) => setTimeout(() => resolve({
            ok: false,
            outcome: 'timeout',
            error: 'Waktu tunggu penyimpanan ke server pusat habis. Memeriksa status terakhir di server...',
          }), 16000)),
        ]);
        if (!pushRes?.ok) {
          // Bila timeout atau gangguan respons (status 0 / 503), rekonsiliasi dengan server terlebih dahulu
          // sebelum menampilkan galat agar mutasi yang sebenarnya sudah tersimpan tidak memunculkan banner keliru.
          const isAmbiguousTransport = pushRes?.outcome === 'timeout'
            || pushRes?.outcome === 'retry'
            || pushRes?.outcome === 'conflict'
            || pushRes?.status === 0
            || pushRes?.status === 409
            || pushRes?.status === 503;
          let confirmedOnServer = false;
          if (isAmbiguousTransport && typeof verifyCommitted === 'function') {
            cancelPendingStorePush(['prp_kpi_distribution_v1', 'prp_notifications_v1', 'prp_email_outbox_v1']);
            const synced = await bootstrapFromBackend({ force: true, timeoutMs: 8000 }).catch(() => false);
            if (synced) {
              try {
                confirmedOnServer = Boolean(verifyCommitted(readKpiWorkflow()));
              } catch {
                confirmedOnServer = false;
              }
            }
          }
          if (!confirmedOnServer) {
            clearPendingDeferredEmails();
            cancelPendingStorePush(['prp_kpi_distribution_v1', 'prp_notifications_v1', 'prp_email_outbox_v1']);
            restoreWorkflowMutationSnapshot(snapshot);
            transactionalBusyRef.current = false;
            setState(readKpiWorkflow());
            setAuditTick((n) => n + 1);
            setError(
              `Gagal menyimpan perubahan secara persisten di server pusat: ${pushRes?.error || 'Koneksi atau penyimpanan jarak jauh gagal.'} Status belum berubah; silakan coba ulang.`,
            );
            return false;
          }
        }
      }
      const pendingEmails = takePendingDeferredEmails();
      transactionalBusyRef.current = false;
      setState(readKpiWorkflow());
      setAuditTick((n) => n + 1);
      setComplete(false);
      if (successMessage) setSavedNotice(successMessage);
      // Kirim audit email secara asinkron di latar belakang setelah state server terkonfirmasi 200 OK
      // agar tombol Kunci Final / Batal Sahkan langsung aktif tanpa menunggu timeout gateway email
      if (pendingEmails.length > 0) {
        Promise.resolve().then(async () => {
          for (const emailRec of pendingEmails) {
            await dispatchEmailAuditViaBackend(emailRec).catch(() => undefined);
          }
        });
      }
      return true;
    } catch (err) {
      clearPendingDeferredEmails();
      cancelPendingStorePush(['prp_kpi_distribution_v1', 'prp_notifications_v1', 'prp_email_outbox_v1']);
      restoreWorkflowMutationSnapshot(snapshot);
      transactionalBusyRef.current = false;
      setState(readKpiWorkflow());
      setAuditTick((n) => n + 1);
      setError(err?.message || 'Gagal memperbarui status pengajuan KPI.');
      return false;
    } finally {
      transactionalBusyRef.current = false;
      setSavingTransition(false);
    }
  };

  const boardMetrics = useMemo(() => {
    if (!integratedBoard) return null;
    const statuses = integratedBoard.unitStatuses || [];
    const submittedCount = statuses.filter((u) => u.status === 'SUBMITTED').length;
    const approvedCount = statuses.filter((u) => u.status === 'APPROVED' || u.status === 'LOCKED').length;
    const revisionCount = statuses.filter((u) => u.status === 'NEEDS_REVISION').length;
    const rejectedCount = statuses.filter((u) => u.status === 'REJECTED').length;
    const draftCount = statuses.filter((u) => u.status === 'DRAFT').length;
    const totalEvidence = statuses.reduce((sum, u) => sum + u.evidenceCount, 0);
    const verifiedEvidence = statuses.reduce((sum, u) => sum + u.verifiedEvidenceCount, 0);
    let belowTargetCount = 0;
    let belowTargetCoreCount = 0;
    let belowTargetPenaltyCount = 0;
    (latestForm?.sections || []).forEach((sec) => {
      const isPenalty = Boolean(sec.isPenaltySection);
      (sec.items || []).forEach((it) => {
        const res = computeKpiItem(it, integratedBoard.values || {}, isPenalty, latestForm.sections);
        if (res.ratioPercent !== null && res.ratioPercent < 100) {
          belowTargetCount += 1;
          if (isPenalty) belowTargetPenaltyCount += 1;
          else belowTargetCoreCount += 1;
        }
      });
    });
    return {
      submittedCount,
      approvedCount,
      revisionCount,
      rejectedCount,
      draftCount,
      totalEvidence,
      verifiedEvidence,
      belowTargetCount,
      belowTargetCoreCount,
      belowTargetPenaltyCount,
    };
  }, [integratedBoard, latestForm]);

  const resolvedBoardMode = boardViewMode === 'auto'
    ? ((boardMetrics?.approvedCount || 0) > 0 ? 'confirmed' : 'live')
    : boardViewMode;
  const activeBoard = resolvedBoardMode === 'confirmed' && confirmedBoard ? confirmedBoard : integratedBoard;

  const latestIndicatorLabelById = useMemo(() => {
    const map = {};
    (latestForm?.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        map[item.id] = `${sec.code}.${item.no} ${item.indikator}`;
      });
    });
    return map;
  }, [latestForm]);

  const latestIndicatorCodeById = useMemo(() => {
    const map = {};
    (latestForm?.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        map[item.id] = `${sec.code}.${item.no}`;
      });
    });
    return map;
  }, [latestForm]);

  const allPeriodEvidence = useMemo(() => {
    if (!latestForm) return [];
    const entries = [];
    const visitedEmails = new Set();
    const pushForUnit = (email, fallbackName = '', fallbackPics = []) => {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || visitedEmails.has(cleanEmail)) return;
      visitedEmails.add(cleanEmail);
      const sub = readUnitSubmission(latestForm.id, cleanEmail, state);
      const unitStatus = sub?.status || 'DRAFT';
      const evList = readUnitEvidence(latestForm.id, cleanEmail, state);
      evList.forEach((ev) => {
        entries.push({
          ...ev,
          unitName: sub?.unit || fallbackName || ev.ownerUnit || cleanEmail,
          unitEmail: cleanEmail,
          unitPicCodes: sub?.picCodes || fallbackPics || ev.picCodes || [],
          unitStatus,
          indicatorLabel: latestIndicatorLabelById[ev.indicatorId] || ev.indicatorId,
        });
      });
    };
    (latestForm.units || []).forEach((u) => pushForUnit(u.email, u.name, u.picCodes || []));
    const formPrefix = `${latestForm.id}:`;
    Object.keys(state.evidence || {}).forEach((k) => {
      if (!k.startsWith(formPrefix)) return;
      const emailPart = k.slice(formPrefix.length);
      pushForUnit(emailPart);
    });
    return entries;
  }, [latestForm, state, latestIndicatorLabelById]);

  const filteredVaultEvidence = useMemo(() => (
    allPeriodEvidence.filter((ev) => {
      if (vaultUnitFilter && ev.unitEmail.toLowerCase() !== vaultUnitFilter.toLowerCase()) return false;
      if (vaultStatusFilter && String(ev.status || 'PENDING').toUpperCase() !== vaultStatusFilter) return false;
      return true;
    })
  ), [allPeriodEvidence, vaultUnitFilter, vaultStatusFilter]);

  const vaultDownloadableFiles = useMemo(
    () => filteredVaultEvidence.filter((ev) => hasEvidenceBinary(ev)),
    [filteredVaultEvidence],
  );

  const handleDownloadAllAttachedFiles = async () => {
    if (zipProgressLabel) return;
    const files = vaultDownloadableFiles;
    if (!files.length) {
      setSavedNotice('Tidak ada berkas PDF/gambar terlampir pada filter aktif (hanya tautan Drive/HTTP). Gunakan tombol Unduh Rekap Daftar Bukti (.csv).');
      return;
    }
    setError('');
    setZipProgressLabel(`Mengemas ${files.length} berkas ke arsip ZIP...`);
    try {
      const normalizedFiles = files.map((ev) => ({
        ...ev,
        owner: ev.unitEmail || ev.owner,
        ownerUnit: ev.unitName || ev.ownerUnit,
        picCodes: ev.unitPicCodes || ev.picCodes || [],
        indicatorCode: ev.indicatorLabel?.split(' ')?.[0] || ev.indicatorId,
      }));
      const normalizedAll = filteredVaultEvidence.map((ev) => ({
        ...ev,
        owner: ev.unitEmail || ev.owner,
        ownerUnit: ev.unitName || ev.ownerUnit,
        picCodes: ev.unitPicCodes || ev.picCodes || [],
        indicatorCode: ev.indicatorLabel?.split(' ')?.[0] || ev.indicatorId,
      }));
      const matchedLivePeriodForZip = periodsWithStatus.find(
        (p) => String(p.id || '') === String(selectedPeriod)
          || String(p.year || '') === String(selectedPeriod)
          || (latestForm && (String(p.id || '') === String(latestForm.periodId || '') || String(p.year || '') === String(latestForm.period || ''))),
      );
      const resolvedZipPeriod = matchedLivePeriodForZip?.label
        || latestForm?.periodLabel
        || latestForm?.period
        || selectedPeriod
        || '2026';
      const res = await downloadEvidenceBundleAsZip({
        files: normalizedFiles,
        allEvidence: normalizedAll,
        formId: latestForm?.id || '',
        period: resolvedZipPeriod,
        scopeLabel: vaultUnitFilter ? vaultUnitFilter.split('@')[0] : 'Gudang-Eviden-Admin',
        filters: {
          unitEmail: vaultUnitFilter || 'ALL',
          status: vaultStatusFilter || 'ALL',
        },
        onProgress: (p) => {
          if (p?.label) setZipProgressLabel(p.label);
        },
      });
      setSavedNotice(
        `Arsip ZIP "${res.filename}" berhasil diunduh (${res.fileCount} berkas bukti + MANIFEST_EVIDEN.csv).`,
      );
    } catch (err) {
      setError(err?.message || 'Gagal mengemas berkas bukti ke dalam arsip ZIP.');
    } finally {
      setZipProgressLabel('');
    }
  };

  const handleDownloadEvidenceManifestCsv = () => {
    if (!filteredVaultEvidence.length) return;
    const escCsv = (val) => {
      const raw = String(val ?? '');
      const safe = /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const headers = ['No', 'Unit Kerja', 'Email PIC', 'Kode PIC', 'Status Submission', 'Indikator', 'Jenis Bukti', 'Judul Dokumen', 'Nama Berkas / Tautan HTTPS', 'Folder Privat Server', 'Status Verifikasi', 'Catatan Admin'];
    const rows = filteredVaultEvidence.map((ev, idx) => [
      idx + 1,
      ev.unitName,
      ev.unitEmail,
      (ev.unitPicCodes || []).join('; '),
      labels[ev.unitStatus] || ev.unitStatus,
      ev.indicatorLabel,
      ev.kind === 'file' ? 'Berkas Terunggah' : 'Tautan HTTPS',
      ev.label,
      ev.kind === 'file' ? (ev.fileName || 'Dokumen') : ev.url,
      ev.folderPath ? `uploads/${ev.folderPath}` : '-',
      ev.status,
      ev.note || '',
    ].map(escCsv).join(','));
    const csv = `\uFEFF${[headers.map(escCsv).join(','), ...rows].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Rekap_Daftar_Berkas_Bukti_KPI_${latestForm?.period || '2026'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const indicatorLabelById = useMemo(() => {
    const map = {};
    (form?.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        map[item.id] = `${sec.code}.${item.no} ${item.indikator}`;
      });
    });
    return map;
  }, [form]);

  const indicatorCodeById = useMemo(() => {
    const map = {};
    (form?.sections || []).forEach((sec) => {
      (sec.items || []).forEach((item) => {
        map[item.id] = `${sec.code}.${item.no}`;
      });
    });
    return map;
  }, [form]);

  const buildInboxExportRowsHtml = (targetForm, targetBoard, isExcel = true) => {
    if (!targetForm || !targetBoard) return '';
    const esc = (val) => {
      const raw = String(val ?? '');
      const trimmed = raw.trimStart();
      const isSignedNum = /^-?\d+([.,]\d+)?%?$/.test(trimmed);
      const safe = isExcel && !isSignedNum && /^[=+\-@]/.test(trimmed) ? `'${raw}` : raw;
      return safe.replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
    };
    let html = '';
    (targetForm.sections || []).forEach((sec) => {
      html += `<tr style="background:#EDF3F6;font-weight:bold;color:#072534;">
        <td style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${esc(sec.code)}</td>
        <td colspan="4" style="border:1px solid #CBD5E1;padding:6px;">${esc(sec.title)}</td>
        <td style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${esc(sec.weightDisplay ?? sec.totalWeight)}</td>
        <td colspan="5" style="border:1px solid #CBD5E1;padding:6px;"></td>
      </tr>`;
      (sec.items || []).forEach((item) => {
        const res = computeKpiItem(item, targetBoard.values || {}, Boolean(sec.isPenaltySection), targetForm.sections);
        const capMeta = getKpiAchievementMeta(res.ratioPercent, { isPenaltySection: Boolean(sec.isPenaltySection) });
        const picRoles = resolveItemPicRoles(item);
        const picLabel = picRoles.primaryPic
          ? (picRoles.coPics.length ? `Utama: ${picRoles.primaryPic} | Co-PIC: ${picRoles.coPics.join(', ')}` : picRoles.primaryPic)
          : (item.picDisplay || '-');
        const itemEvList = (targetBoard.evidenceByItem || {})[item.id] || [];
        const evText = itemEvList.map((e) => `${e.label || e.fileName || 'Bukti'} (${e.kind === 'file' ? e.fileName || 'Berkas' : e.url || '-'})`).join('; ');
        const noteText = (targetBoard.notes || {})[item.id] || '';
        const combinedNote = [evText ? `Bukti: ${evText}` : '', noteText ? `Ket: ${noteText}` : ''].filter(Boolean).join(' | ') || '-';
        const subCount = res.parsedSubs.length || 1;
        res.parsedSubs.forEach((sub, sIdx) => {
          if (sIdx === 0) {
            html += `<tr>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:center;font-weight:bold;">${esc(item.no)}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;padding:6px;font-weight:600;">${esc(item.indikator)}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;padding:6px;">${esc(picLabel)}</td>
              <td style="border:1px solid #CBD5E1;padding:6px;">${esc(sub.label)}</td>
              <td style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;">${esc(sub.raw || (isExcel ? '' : '-'))}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${esc(item.bobotDisplay ?? item.bobot)}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${esc(item.targetDisplay ?? item.targetNum)}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${esc(item.satuan || '-')}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;color:${capMeta.color};">${res.ratioPercent !== null ? esc(`${formatIndonesianNumber(res.ratioPercent, 2)}%`) : (isExcel ? '' : '-')}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;">${res.weightedScore !== null ? esc(formatIndonesianNumber(res.weightedScore, 2)) : (isExcel ? '' : '-')}</td>
              <td rowspan="${subCount}" style="border:1px solid #CBD5E1;padding:6px;">${esc(combinedNote)}</td>
            </tr>`;
          } else {
            html += `<tr>
              <td style="border:1px solid #CBD5E1;padding:6px;">${esc(sub.label)}</td>
              <td style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;">${esc(sub.raw || (isExcel ? '' : '-'))}</td>
            </tr>`;
          }
        });
      });
    });
    return html;
  };

  const handleExportInboxExcel = async () => {
    if (!latestForm || !activeBoard) return;
    setError('');
    const isConf = resolvedBoardMode === 'confirmed';
    const scopeLabel = isConf ? 'Rekapitulasi-Terkonfirmasi-Admin' : 'Rekapitulasi-Konsolidasi-Live';
    const matchedPeriodForExcel = periodsWithStatus.find(
      (p) => doesFormMatchPeriod(latestForm, p.id) || doesFormMatchPeriod(latestForm, p.year),
    ) || latestForm;
    const periodDisplayLabel = formatPeriodDisplayName(matchedPeriodForExcel);
    const fallbackExcel = () => {
      const rowsHtml = buildInboxExportRowsHtml(latestForm, activeBoard, true);
      const safePeriodExcel = escapeHtml(periodDisplayLabel || '2026');
      const maxBoardScore = activeBoard.maxPositiveScore ?? computeKpiMaxPositiveScore(latestForm.sections);
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#072534;">
        <h3>REKAPITULASI KPI ITPLN PERIODE ${safePeriodExcel} (${isConf ? 'FINAL TERKONFIRMASI' : 'KONSOLIDASI LIVE'})</h3>
        <p><strong>Skor Institusi:</strong> ${formatIndonesianNumber(activeBoard.totalScore, 2)} / ${formatIndonesianNumber(maxBoardScore, 0)} Poin | <strong>Indikator Terisi:</strong> ${activeBoard.filledIndicatorCount}/${activeBoard.totalIndicatorCount}</p>
        <table style="border-collapse:collapse;width:100%;">
          <thead><tr style="background:#094E68;color:#FFFFFF;font-weight:bold;">
            <th style="border:1px solid #CBD5E1;padding:6px;">NO</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">INDIKATOR KINERJA</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">PIC</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">RUMUSAN ISIAN</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">ISIAN</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">BOBOT</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">TARGET</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">SATUAN</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">CAPAIAN (%)</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">SKOR</th>
            <th style="border:1px solid #CBD5E1;padding:6px;">BUKTI &amp; KETERANGAN</th>
          </tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </body></html>`;
      const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Rekap-KPI-ITPLN-${scopeLabel}-${latestForm.period}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    };
    const res = await downloadKpiExcelViaBackend({
      period: latestForm.period,
      scopeLabel,
      unitLabel: isConf ? 'Rekapitulasi Terkonfirmasi Admin' : 'Rekapitulasi Konsolidasi Live',
      confirmedOnly: isConf,
      title: `Rekapitulasi KPI ITPLN Periode ${periodDisplayLabel}`,
      sections: latestForm.sections,
      values: activeBoard.values,
      notes: activeBoard.notes,
      evidence: Object.values(activeBoard.evidenceByItem || {}).flat(),
    }, fallbackExcel);
    if (!res?.ok) {
      setError(res?.error || 'Gagal mengekspor berkas Excel.');
      return;
    }
    setSavedNotice(`Rekapitulasi Excel periode ${periodDisplayLabel} berhasil diunduh.`);
  };

  const handleExportInboxPdf = async () => {
    if (!latestForm || !activeBoard) return;
    setError('');
    const isConf = resolvedBoardMode === 'confirmed';
    const scopeLabel = isConf ? 'Rekapitulasi-Terkonfirmasi-Admin' : 'Rekapitulasi-Konsolidasi-Live';
    const matchedPeriodForPdf = periodsWithStatus.find(
      (p) => doesFormMatchPeriod(latestForm, p.id) || doesFormMatchPeriod(latestForm, p.year),
    ) || latestForm;
    const periodDisplayLabel = formatPeriodDisplayName(matchedPeriodForPdf);
    let popupBlocked = false;
    const fallbackPrint = () => {
      const printWin = window.open('', '_blank', 'width=1240,height=880');
      if (!printWin) {
        popupBlocked = true;
        setError('Pop-up diblokir browser. Izinkan pop-up pada bilah alamat untuk mencetak laporan PDF.');
        return;
      }
      const rowsHtml = buildInboxExportRowsHtml(latestForm, activeBoard, false);
      const safePeriodHtml = escapeHtml(periodDisplayLabel || '2026', false);
      const maxBoardScorePdf = activeBoard.maxPositiveScore ?? computeKpiMaxPositiveScore(latestForm.sections);
      printWin.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Laporan KPI ITPLN Periode ${safePeriodHtml}</title>
        <style>@page{size:A4 landscape;margin:8mm;}body{font-family:Inter,Arial,sans-serif;font-size:8pt;color:#072534;}table{border-collapse:collapse;width:100%;}th,td{border:1px solid #CBD5E1;padding:4px 5px;}th{background:#EDF3F6;}</style>
      </head><body>
        <h2 style="margin:0 0 4px;">LAPORAN EVALUASI KPI ITPLN PERIODE ${safePeriodHtml}</h2>
        <p style="margin:0 0 10px;"><strong>Cakupan:</strong> ${isConf ? 'Rekapitulasi Terkonfirmasi Admin' : 'Rekapitulasi Konsolidasi Live'} · <strong>Skor Institusi:</strong> ${formatIndonesianNumber(activeBoard.totalScore, 2)} / ${formatIndonesianNumber(maxBoardScorePdf, 0)} Poin · <strong>Indikator Terisi:</strong> ${activeBoard.filledIndicatorCount}/${activeBoard.totalIndicatorCount}</p>
        <table><thead><tr><th>NO</th><th>INDIKATOR</th><th>PIC</th><th>RUMUSAN</th><th>ISIAN</th><th>BOBOT</th><th>TARGET</th><th>SATUAN</th><th>CAPAIAN</th><th>SKOR</th><th>BUKTI &amp; KETERANGAN</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      </body></html>`);
      printWin.document.close();
      window.setTimeout(() => {
        try {
          printWin.focus();
          printWin.print();
        } catch {
          // Abaikan jika jendela cetak ditutup pengguna
        }
      }, 250);
    };
    const res = await downloadKpiPdfViaBackend({
      period: latestForm.period,
      scopeLabel,
      unitLabel: isConf ? 'Rekapitulasi Terkonfirmasi Admin' : 'Rekapitulasi Konsolidasi Live',
      confirmedOnly: isConf,
      title: `Laporan Evaluasi KPI ITPLN Periode ${periodDisplayLabel}`,
      sections: latestForm.sections,
      values: activeBoard.values,
      notes: activeBoard.notes,
      evidence: Object.values(activeBoard.evidenceByItem || {}).flat(),
    }, fallbackPrint);
    if (popupBlocked) return;
    if (!res?.ok) {
      setError(res?.error || 'Gagal mengekspor laporan PDF.');
      return;
    }
    setSavedNotice(res.mode === 'backend-pdf' ? `Laporan PDF periode ${periodDisplayLabel} berhasil diunduh.` : `Jendela cetak laporan PDF periode ${periodDisplayLabel} dibuka.`);
  };

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', minWidth: 0, width: '100%', maxWidth: '100%' }}>
      {savedNotice && !selected && (
        <div
          role="status"
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            background: '#F0FDF4',
            border: '1px solid #86EFAC',
            color: '#14532D',
            fontSize: '0.8rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={16} color="#166534" style={{ flexShrink: 0 }} />
            <span>{savedNotice}</span>
          </span>
          <button
            type="button"
            className="gov-button"
            style={{ minHeight: '44px', padding: '0.25rem 0.65rem', fontSize: '0.72rem' }}
            onClick={() => setSavedNotice('')}
          >
            <X size={13} />
            <span>Tutup</span>
          </button>
        </div>
      )}
      {error && !selected && (
        <div
          role="alert"
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            background: '#FEF2F2',
            border: '1px solid #FCA5A5',
            color: '#B91C1C',
            fontSize: '0.8rem',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="gov-button"
            style={{ minHeight: '44px', padding: '0.25rem 0.65rem', fontSize: '0.72rem', borderColor: '#FCA5A5', color: '#B91C1C', background: '#FFFFFF' }}
            onClick={() => setError('')}
          >
            <X size={13} />
            <span>Tutup</span>
          </button>
        </div>
      )}
      {latestForm && activeBoard && boardMetrics && (
        <section className="gov-table inbox-summary-strip" aria-label="Papan Integrasi & Tabel Final KPI Terkonsolidasi">
          <div className="gov-table-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.85rem' }}>
            <div>
              <h2>Tabel Final KPI Terkonsolidasi &amp; Gudang Berkas Unit</h2>
              <span>
                Rekonsiliasi hasil revisi &amp; konfirmasi seluruh unit kerja pada Periode {formatPeriodDisplayName(periodsWithStatus.find((p) => doesFormMatchPeriod(latestForm, p.id) || doesFormMatchPeriod(latestForm, p.year)) || latestForm)} (Versi v{latestForm.version ?? latestForm.structureRevision ?? 1}). Ekspor full Excel/PDF dan unduh semua bukti unit.
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <select
                name="inbox_selected_period"
                aria-label="Filter periode evaluasi pada Pusat Review Unit"
                value={selectedPeriod}
                onChange={(e) => setSelectedPeriod(e.target.value)}
                style={{
                  minHeight: '44px',
                  padding: '0.4rem 0.7rem',
                  borderRadius: '6px',
                  border: '1px solid #64748B',
                  background: '#FFFFFF',
                  color: '#072534',
                  fontSize: '0.76rem',
                  fontWeight: 700,
                }}
              >
                {periodsWithStatus.map((p) => {
                  const pVal = p.year || p.id;
                  return (
                    <option key={p.id || pVal} value={pVal}>
                      {formatPeriodDisplayName(p)} ({p.inputOpen ? 'Aktif' : (p.status === 'Draft' ? 'Draft' : (p.status === 'Active' ? 'Aktif · Terkunci' : 'Arsip/Terkunci'))})
                    </option>
                  );
                })}
                <option value="ALL">Semua Periode Aktif &amp; Historis</option>
              </select>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={handleExportInboxPdf}
              >
                <Printer size={14} />
                <span>Ekspor PDF</span>
              </button>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={handleExportInboxExcel}
              >
                <FileSpreadsheet size={14} />
                <span>Ekspor Excel</span>
              </button>
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={() => setShowEvidenceVault((prev) => !prev)}
              >
                <FolderDown size={15} />
                <span>{showEvidenceVault ? 'Tutup Gudang Berkas' : `Semua Berkas Unit (${allPeriodEvidence.length})`}</span>
              </button>
              <button
                type="button"
                className="ent-btn ent-btn-primary"
                style={{ minHeight: '44px' }}
                onClick={() => setShowIntegratedSheet((prev) => !prev)}
              >
                <Layers size={14} />
                <span>{showIntegratedSheet ? 'Sembunyikan Tabel Final' : 'Buka Tabel Final & Ekspor'}</span>
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))',
              gap: '1rem',
              padding: '1rem 1.3rem',
              background: '#FFFFFF',
              borderTop: '1px solid #EDF3F6',
            }}
          >
            <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid #094E68' }}>
              <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                {resolvedBoardMode === 'confirmed'
                  ? (latestForm?.renbangExplicitlyLocked ? 'Skor Rekapitulasi SPI (Dikunci Admin)' : 'Skor Final Terkonfirmasi')
                  : 'Skor Institusi (Progres Live)'}
              </div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'Outfit, sans-serif', color: '#072534', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {`${formatIndonesianNumber(activeBoard.totalScore, 2)} `}
                <span style={{ fontSize: '0.82rem', color: '#475569', fontWeight: 600 }}>
                  / {formatIndonesianNumber(activeBoard.maxPositiveScore ?? computeKpiMaxPositiveScore(latestForm.sections), 0)} Poin
                </span>
              </div>
              {resolvedBoardMode === 'confirmed' && latestForm?.renbangExplicitlyLocked && integratedBoard && (
                <div style={{ fontSize: '0.7rem', fontWeight: 600, color: '#92400E', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                  Progres per-unit: {formatIndonesianNumber(integratedBoard.totalScore, 2)} / {formatIndonesianNumber(integratedBoard.maxPositiveScore ?? computeKpiMaxPositiveScore(latestForm.sections), 0)} (rekap SPI ditahan)
                </div>
              )}
            </div>

            <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid #D8E4EA' }}>
              <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Cakupan Indikator ({resolvedBoardMode === 'confirmed' ? (latestForm?.renbangExplicitlyLocked ? 'Rekap Dikunci' : 'Final') : 'Live'})
              </div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'Outfit, sans-serif', color: '#094E68', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {activeBoard.filledIndicatorCount} / {activeBoard.totalIndicatorCount} <span style={{ fontSize: '0.82rem', color: '#475569', fontWeight: 600 }}>Baris</span>
              </div>
            </div>

            <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid #D8E4EA' }}>
              <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Status Pengajuan Unit PIC
              </div>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#072534', marginTop: '0.35rem', lineHeight: 1.45 }}>
                {boardMetrics.submittedCount} Menunggu Review · {boardMetrics.approvedCount} Terkonfirmasi · {boardMetrics.revisionCount} Perlu Revisi · {boardMetrics.draftCount} Draft{boardMetrics.rejectedCount > 0 ? ` · ${boardMetrics.rejectedCount} Ditolak` : ''}
              </div>
            </div>

            <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid #D8E4EA' }}>
              <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Verifikasi Bukti &amp; Evaluasi Target 100%
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, fontFamily: 'Outfit, sans-serif', color: '#14532D', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {boardMetrics.verifiedEvidence} / {boardMetrics.totalEvidence} <span style={{ fontSize: '0.78rem', color: '#475569', fontWeight: 600 }}>Bukti Sah</span>
              </div>
              {boardMetrics.belowTargetCount > 0 && (
                <div style={{ fontSize: '0.71rem', fontWeight: 700, color: '#B91C1C', marginTop: '0.2rem' }}>
                  {boardMetrics.belowTargetCount} indikator &lt; 100% ({boardMetrics.belowTargetCoreCount} Bag. A-C · {boardMetrics.belowTargetPenaltyCount} Kepatuhan D)
                </div>
              )}
            </div>
          </div>

          {(() => {
            const renbangStatus = evaluateRenbangValidationStatus(latestForm.id, state);
            const hasBulkValidation = Boolean(renbangStatus.isValidated100 || renbangStatus.renbangValidatedFinal);
            return (
              <div
                style={{
                  padding: '0.95rem 1.3rem',
                  borderTop: '1px solid #D8E4EA',
                  background: hasBulkValidation ? '#F0FDF4' : '#F7FAFB',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.65rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontSize: '0.76rem',
                          fontWeight: 800,
                          color: hasBulkValidation ? '#166534' : '#92400E',
                        }}
                      >
                        {hasBulkValidation ? <CheckCircle2 size={14} /> : <Lock size={14} />}
                        {renbangStatus.isValidated100
                          ? 'Status Pengesahan Final Admin: Tervalidasi 100%'
                          : renbangStatus.renbangExplicitlyLocked
                            ? 'Status Pengesahan Final Admin: Rekapitulasi Periode Dibatalkan (Dikunci dari SPI)'
                            : renbangStatus.renbangValidatedFinal
                              ? 'Status Pengesahan Admin: Pengajuan Terkirim Disahkan (Parsial)'
                              : 'Status Pengesahan Final Admin: Dalam Proses Konsolidasi'}
                      </span>
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#072534', fontVariantNumeric: 'tabular-nums' }}>
                        {renbangStatus.renbangExplicitlyLocked
                          ? `· Persetujuan per-unit: ${renbangStatus.validatedUnits}/${renbangStatus.totalUnits} Unit (Rekap SPI dikunci)`
                          : `· Progres pengesahan PIC Utama: ${renbangStatus.validatedUnits}/${renbangStatus.totalUnits} Unit (${renbangStatus.progressPercent}%)`}
                      </span>
                    </div>
                    <span style={{ fontSize: '0.75rem', color: '#334155' }}>
                      {renbangStatus.isValidated100
                        ? 'Seluruh pengajuan KPI periode ini telah disahkan Admin. Data tervalidasi dan bukti dukung telah diteruskan ke akun SPI.'
                        : renbangStatus.renbangExplicitlyLocked
                          ? 'Persetujuan per-unit dan kunci final tetap tersimpan, tetapi tabel rekapitulasi audit SPI dikunci kembali hingga Admin mengesahkan ulang periode.'
                          : renbangStatus.renbangValidatedFinal
                            ? `Seluruh pengajuan yang sudah masuk (${renbangStatus.validatedUnits} dari ${renbangStatus.totalUnits} unit) telah disahkan dan diteruskan ke SPI. ${renbangStatus.pendingUnits} unit lainnya belum mengirim.`
                            : 'Hanya unit yang sudah disahkan Admin yang tampil di akun SPI. Gunakan tombol Batal Sahkan jika ada unit yang perlu memperbaiki berkas.'}
                    </span>
                  </div>

                  {currentUser?.role === 'superadmin_prp' && (
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {!hasBulkValidation ? (
                        <button
                          type="button"
                          disabled={savingTransition}
                          onClick={() => runTransactionalWorkflowAction(
                            () => {
                              setRenbangFinalValidation(latestForm.id, true, currentUser, {
                                approveAllSubmitted: true,
                                note: 'Seluruh pengajuan terkirim disahkan oleh Admin',
                              });
                            },
                            'Seluruh pengajuan terkirim berhasil disahkan dan disimpan ke server pusat.',
                            {
                              verifyCommitted: (wf) => {
                                const targetF = wf?.forms?.find((f) => f.id === latestForm.id);
                                return Boolean(targetF && targetF.renbangValidatedFinal && !targetF.renbangExplicitlyLocked);
                              },
                            },
                          )}
                          className="ent-btn ent-btn-teal"
                          style={{ minHeight: '44px' }}
                        >
                          <CheckCircle2 size={15} />
                          <span>{savingTransition ? 'Menyimpan ke Server...' : 'Sahkan Seluruh Pengajuan Terkirim'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={savingTransition}
                          onClick={() => {
                            setError('');
                            setPendingUnlock({
                              isPeriodUnapprove: true,
                              formId: latestForm.id,
                              title: 'Batal Sahkan Rekapitulasi Periode',
                              message: `Batalkan status pengesahan rekapitulasi final untuk Periode ${latestForm.periodLabel || latestForm.period}? Akses tabel rekapitulasi audit pada akun SPI akan dikunci kembali sampai Admin mengesahkan ulang.`,
                              confirmLabel: 'Ya, Batal Sahkan Periode',
                              danger: true,
                              nextNote: 'Status pengesahan rekapitulasi periode dibatalkan oleh Admin untuk peninjauan ulang.',
                            });
                          }}
                          className="ent-btn"
                          style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FFFFFF' }}
                        >
                          <Undo2 size={15} />
                          <span>{savingTransition ? 'Menyimpan ke Server...' : 'Batal Sahkan Rekapitulasi Periode'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingTransition || resetPeriodBusy}
                        onClick={() => {
                          setError('');
                          setResetPeriodError('');
                          setResetPeriodConfirmText('');
                          setPendingResetPeriod({
                            formId: latestForm.id,
                            period: latestForm.period || selectedPeriod || '2026',
                            periodLabel: latestForm.periodLabel || `Periode ${latestForm.period || selectedPeriod || '2026'}`,
                          });
                        }}
                        className="ent-btn"
                        style={{ minHeight: '44px', borderColor: '#FCA5A5', color: '#B91C1C', background: '#FEF2F2' }}
                      >
                        <RotateCcw size={15} />
                        <span>Reset Data Periode</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {showEvidenceVault && (
            <div style={{ padding: '1rem 1.3rem', borderTop: '1px solid #D8E4EA', background: '#F7FAFB', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <strong style={{ fontSize: '0.88rem', color: '#072534', fontFamily: 'Outfit, sans-serif', display: 'block' }}>
                    Gudang Seluruh Berkas &amp; Tautan Bukti Unit (Periode {latestForm.period})
                  </strong>
                  <span style={{ fontSize: '0.73rem', color: '#475569', display: 'block' }}>
                    Pratinjau langsung dokumen PDF/gambar, akses tautan HTTPS, atau unduh seluruh berkas unit dalam satu klik.
                  </span>
                  <span style={{ fontSize: '0.67rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', display: 'block', marginTop: '0.18rem' }}>
                    Direktori privat: uploads/{latestForm.period}/&lt;UNIT&gt;/&lt;INDIKATOR&gt;/ · Proteksi SHA-256 &amp; Tautan Laporan HMAC-SHA256
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ent-btn"
                    style={{ minHeight: '44px' }}
                    disabled={filteredVaultEvidence.length === 0}
                    onClick={handleDownloadEvidenceManifestCsv}
                  >
                    <Download size={14} />
                    <span>Unduh Rekap Daftar Bukti (.csv)</span>
                  </button>
                  <button
                    type="button"
                    className="ent-btn ent-btn-teal"
                    style={{ minHeight: '44px' }}
                    disabled={Boolean(zipProgressLabel) || vaultDownloadableFiles.length === 0}
                    onClick={handleDownloadAllAttachedFiles}
                  >
                    <FolderDown size={14} />
                    <span>
                      {zipProgressLabel
                        || `Unduh Arsip ZIP Eviden (${vaultDownloadableFiles.length} berkas)`}
                    </span>
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '0.65rem' }}>
                <select name="vault_unit_filter" className="gov-field" aria-label="Filter unit pada gudang berkas" value={vaultUnitFilter} onChange={(e) => setVaultUnitFilter(e.target.value)}>
                  <option value="">Semua unit pengirim ({latestForm.units?.length || 0})</option>
                  {(latestForm.units || []).map((u) => (
                    <option key={u.email} value={u.email}>{u.name} ({(u.picCodes || []).join(', ') || 'PIC'})</option>
                  ))}
                </select>
                <select name="vault_status_filter" className="gov-field" aria-label="Filter status verifikasi berkas" value={vaultStatusFilter} onChange={(e) => setVaultStatusFilter(e.target.value)}>
                  <option value="">Semua status verifikasi</option>
                  <option value="VERIFIED">Terverifikasi (VERIFIED)</option>
                  <option value="NEEDS_REVISION">Perlu Revisi (NEEDS_REVISION)</option>
                  <option value="PENDING">Menunggu Verifikasi (PENDING)</option>
                  <option value="REJECTED">Ditolak (REJECTED)</option>
                </select>
              </div>

              {filteredVaultEvidence.length === 0 ? (
                <div className="gov-placeholder">Belum ada berkas atau tautan bukti dukung yang cocok dengan filter aktif.</div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '0.7rem', maxHeight: '380px', overflowY: 'auto' }}>
                  {filteredVaultEvidence.map((ev) => {
                    const isFile = ev.kind === 'file' || hasEvidenceBinary(ev);
                    const isImg = /^image\//i.test(ev.mimeType || '') || /\.(png|jpe?g|webp)$/i.test(ev.fileName || '');
                    const vaultIndCode = latestIndicatorCodeById[ev.indicatorId] || ev.indicatorId || '';
                    return (
                      <article
                        key={`${ev.unitEmail}:${ev.id}`}
                        style={{
                          padding: '0.8rem 0.9rem',
                          borderRadius: '8px',
                          background: '#FFFFFF',
                          border: '1px solid #D8E4EA',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.45rem',
                          minWidth: 0,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', fontWeight: 700, fontSize: '0.78rem', color: '#072534', overflowWrap: 'anywhere' }}>
                              {isFile ? (isImg ? <ImageIcon size={14} color="#094E68" /> : <FileText size={14} color="#094E68" />) : <Link2 size={14} color="#094E68" />}
                              {vaultIndCode && (
                                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.67rem', fontWeight: 800, padding: '1px 5px', borderRadius: '4px', background: '#EDF3F6', border: '1px solid #B8CAD4', color: '#094E68' }}>
                                  {vaultIndCode}
                                </span>
                              )}
                              <span>{ev.label}</span>
                            </div>
                            <div style={{ fontSize: '0.69rem', color: '#334155', marginTop: '0.2rem', fontWeight: 600 }}>
                              {ev.unitName} · <span style={{ color: '#094E68' }}>{(ev.unitPicCodes || []).join(', ') || 'PIC'}</span>
                            </div>
                            <div style={{ fontSize: '0.67rem', color: '#475569', overflowWrap: 'anywhere' }}>
                              {ev.indicatorLabel}{ev.fileName ? ` · ${ev.fileName} (${formatBytes(ev.fileSize)})` : ''}
                            </div>
                            {ev.folderPath && (
                              <div style={{ fontSize: '0.63rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', marginTop: '0.12rem', overflowWrap: 'anywhere' }}>
                                uploads/{ev.folderPath}
                              </div>
                            )}
                          </div>
                          <span className={ev.status === 'NEEDS_REVISION' ? 'ent-badge ent-badge-revision' : ev.status === 'VERIFIED' ? 'ent-badge ent-badge-approved' : ev.status === 'REJECTED' ? 'ent-badge ent-badge-rejected' : 'ent-badge'}>
                            {ev.status === 'NEEDS_REVISION' ? 'PERLU REVISI' : ev.status}
                          </span>
                        </div>
                        {ev.note && (
                          <div style={{ fontSize: '0.68rem', color: ev.status === 'NEEDS_REVISION' ? '#92400E' : '#475569', fontWeight: 600, overflowWrap: 'anywhere' }}>
                            Catatan Admin: {ev.note}
                          </div>
                        )}

                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginTop: 'auto' }}>
                          {isFile ? (
                            <>
                              <button type="button" className="gov-button" style={{ minHeight: '44px', fontSize: '0.7rem' }} onClick={() => setPreviewDoc({ ...ev, _formId: latestForm.id, _email: ev.unitEmail })}>
                                <Eye size={12} /> Pratinjau, Revisi &amp; Edit
                              </button>
                              {hasEvidenceBinary(ev) && (
                                <button
                                  type="button"
                                  className="gov-button"
                                  style={{ minHeight: '44px', fontSize: '0.7rem' }}
                                  onClick={() => {
                                    setError('');
                                    downloadProtectedEvidenceFile(ev).catch((err) => {
                                      setError(err?.message || 'Gagal mengunduh berkas bukti.');
                                    });
                                  }}
                                >
                                  <Download size={12} /> Unduh Berkas
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button type="button" className="gov-button" style={{ minHeight: '44px', fontSize: '0.7rem' }} onClick={() => setPreviewDoc({ ...ev, _formId: latestForm.id, _email: ev.unitEmail })}>
                                <Eye size={12} /> Pratinjau &amp; Edit
                              </button>
                              <a
                                href={ev.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="gov-button"
                                style={{ minHeight: '44px', fontSize: '0.7rem', textDecoration: 'none' }}
                              >
                                <ExternalLink size={12} /> Buka Tautan Drive
                              </a>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {showIntegratedSheet && (
            <div style={{ padding: 'clamp(0.75rem, 2vw, 1.3rem)', borderTop: '1px solid #D8E4EA', background: '#F7FAFB', minWidth: 0, maxWidth: '100%', overflowX: 'auto', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.65rem' }}>
                <div style={{ display: 'inline-flex', background: '#EDF3F6', padding: '3px', borderRadius: '8px', border: '1px solid #B8CAD4', gap: '3px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setBoardViewMode('confirmed')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      minHeight: '44px',
                      padding: '0.35rem 0.85rem',
                      borderRadius: '6px',
                      border: resolvedBoardMode === 'confirmed' ? '1px solid #094E68' : '1px solid transparent',
                      background: resolvedBoardMode === 'confirmed' ? '#094E68' : 'transparent',
                      color: resolvedBoardMode === 'confirmed' ? '#FFFFFF' : '#334155',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <CheckCircle2 size={14} />
                    <span>Tabel Final Terkonfirmasi ({boardMetrics.approvedCount} Unit Disetujui/Dikunci)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBoardViewMode('live')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      minHeight: '44px',
                      padding: '0.35rem 0.85rem',
                      borderRadius: '6px',
                      border: resolvedBoardMode === 'live' ? '1px solid #094E68' : '1px solid transparent',
                      background: resolvedBoardMode === 'live' ? '#094E68' : 'transparent',
                      color: resolvedBoardMode === 'live' ? '#FFFFFF' : '#334155',
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Layers size={14} />
                    <span>Semua Progres Realtime (Termasuk Draft &amp; Revisi)</span>
                  </button>
                </div>
                {resolvedBoardMode === 'confirmed' && boardMetrics.approvedCount === 0 && (
                  <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#92400E' }}>
                    Belum ada unit yang dikonfirmasi (Disetujui / Dikunci). Beralih ke tab Progres Realtime atau konfirmasi unit di tabel bawah.
                  </span>
                )}
              </div>

              <KPIDataEntrySheet
                key={`integrated:${latestForm.id}:${resolvedBoardMode}:${auditTick}:${latestForm.resetAt || ''}`}
                period={latestForm.period}
                confirmedOnly={resolvedBoardMode === 'confirmed'}
                sectionsOverride={latestForm.sections}
                valuesOverride={activeBoard.values}
                notesOverride={activeBoard.notes}
                evidenceOverride={Object.values(activeBoard.evidenceByItem || {}).flat()}
                contributorMapOverride={activeBoard.contributorsByItem}
                persist={false}
                readOnly
              />
            </div>
          )}
        </section>
      )}

      <div className="gov-table inbox-summary-strip">
        <div className="gov-table-head">
          <div>
            <h2>Pusat Review Tata Kelola Isian &amp; Pengesahan KPI Unit</h2>
            <span>Periksa isian per baris, beri catatan koreksi dokumen bukti, sahkan pengajuan ke SPI, atau batalkan pengesahan (Batal Sahkan)</span>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))',
            gap: '0.65rem',
            padding: '0.9rem 1.3rem',
            background: '#F7FAFB',
            borderBottom: '1px solid #D8E4EA',
          }}
        >
          <div style={{ position: 'relative' }}>
            <Search size={14} color="#475569" style={{ position: 'absolute', left: '0.8rem', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
            <input
              name="inbox_search_unit"
              className="gov-field"
              style={{ paddingLeft: '2.2rem' }}
              aria-label="Cari unit, PIC, atau periode"
              placeholder="Cari unit kerja, kode PIC, atau periode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select name="inbox_status_filter" className="gov-field" aria-label="Status" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">Semua status pengisian</option>
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <select
            name="inbox_table_period_filter"
            className="gov-field"
            aria-label="Filter periode pada daftar unit"
            value={selectedPeriod}
            onChange={(e) => setSelectedPeriod(e.target.value)}
          >
            {periodsWithStatus.map((p) => {
              const pVal = p.year || p.id;
              return (
                <option key={p.id || pVal} value={pVal}>
                  {formatPeriodDisplayName(p)} ({p.inputOpen ? 'Aktif' : (p.status === 'Draft' ? 'Draft' : (p.status === 'Active' ? 'Aktif · Terkunci' : 'Arsip'))})
                </option>
              );
            })}
            <option value="ALL">Semua Periode Aktif &amp; Historis</option>
          </select>
        </div>

        {!state.forms.length && (
          <div className="gov-placeholder" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
            <div>Belum ada distribusi formulir KPI aktif pada penyimpanan peramban ini.</div>
            <button
              type="button"
              className="ent-btn ent-btn-primary"
              onClick={() => mutate(() => ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG))}
            >
              <Plus size={14} />
              <span>Inisialisasi Formulir 30 Indikator &amp; PIC ITPLN</span>
            </button>
          </div>
        )}

        {[...state.forms]
          .reverse()
          .filter((f) => {
            if (periodsWithStatus.length > 0) {
              const matchesActivePeriodList = periodsWithStatus.some(
                (p) => doesFormMatchPeriod(f, p.year) || doesFormMatchPeriod(f, p.id) || doesFormMatchPeriod(f, p.label),
              );
              if (!matchesActivePeriodList) return false;
            }
            return selectedPeriod === 'ALL' || doesFormMatchPeriod(f, selectedPeriod);
          })
          .map((f) => {
          const visibleFormUnits = (f.units || []).filter((u) => {
            const em = String(u?.email || '').trim().toLowerCase();
            if (!em) return false;
            if (activeUserEmails.has(em)) return true;
            // Akun yang telah dihapus tidak boleh memunculkan draf hantu di Pusat Review
            const subRec = readUnitSubmission(f.id, em, state);
            return Boolean(subRec && ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(subRec.status));
          });
          const unitEntries = visibleFormUnits
            .filter((u) => `${u.name} ${u.email} ${(u.picCodes || []).join(' ')} ${f.periodLabel || f.period}`.toLowerCase().includes(search.toLowerCase()))
            .map((u) => {
              const r = readUnitSubmission(f.id, u.email, state);
              const d = readUnitDraft(f.id, u.email, state);
              const evList = readUnitEvidence(f.id, u.email, state);
              const isSpiUnit = u.email?.toLowerCase() === 'spi@itpln.ac.id';
              const assignedCount = getEditableItemsForUser(f, {
                role: isSpiUnit ? 'spi' : 'kpi_only',
                status: 'Aktif',
                email: u.email,
                picCodes: u.picCodes,
                unit: u.name,
              }).length;
              const effectiveStatus = r?.status || (d || evList.length > 0 ? 'DRAFT' : (assignedCount === 0 ? 'COPIC_ONLY' : 'EMPTY'));
              if (filter && effectiveStatus !== filter) return null;
              const verifiedCount = evList.filter((e) => e.status === 'VERIFIED').length;
              const fileCount = evList.filter((e) => e.kind === 'file').length;
              const linkCount = evList.length - fileCount;

              return {
                u,
                r,
                evList,
                effectiveStatus,
                assignedCount,
                verifiedCount,
                fileCount,
                linkCount,
              };
            })
            .filter(Boolean);

          const allUnitMetrics = visibleFormUnits.map((u) => {
            const isSpiUnit = u.email?.toLowerCase() === 'spi@itpln.ac.id';
            const assignedCount = getEditableItemsForUser(f, {
              role: isSpiUnit ? 'spi' : 'kpi_only',
              status: 'Aktif',
              email: u.email,
              picCodes: u.picCodes || (isSpiUnit ? ['SPI'] : []),
              unit: u.name,
            }).length;
            return { email: u.email, assignedCount };
          });
          const primaryUnitTotal = allUnitMetrics.filter((m) => m.assignedCount > 0).length;
          const coPicOnlyTotal = allUnitMetrics.length - primaryUnitTotal;

          return (
          <section key={f.id} className="inbox-unit-card" style={{ borderBottom: '1px solid #D8E4EA' }}>
            <div style={{ padding: '0.8rem 1.3rem', background: '#F7FAFB', borderBottom: '1px solid #D8E4EA', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '0.84rem', fontWeight: 700, color: '#072534', fontFamily: 'Outfit, sans-serif' }}>
                {`Periode ${formatPeriodDisplayName(periodsWithStatus.find((p) => doesFormMatchPeriod(f, p.id) || doesFormMatchPeriod(f, p.year)) || f)} · Versi v${f.version ?? f.structureRevision ?? 1}`}
              </h3>
              <span className="ent-badge">
                {coPicOnlyTotal > 0
                  ? `${primaryUnitTotal} Unit PIC Utama · ${coPicOnlyTotal} Unit Co-PIC (${visibleFormUnits.length} Total Akun)`
                  : `${visibleFormUnits.length} akun unit/PIC terdaftar`}
              </span>
            </div>

            <div className="resp-desktop-table">
              <HorizontalTableViewport panLabel="Geser kolom manajemen unit KPI">
                <table style={{ width: '100%', minWidth: '760px', textAlign: 'left', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                  <thead>
                    <tr style={{ color: '#475569', background: '#FFFFFF', borderBottom: '1px solid #D8E4EA' }}>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Unit Kerja / Akun</th>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Otoritas PIC</th>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Status</th>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Bukti Capaian</th>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em' }}>Skor Kontribusi</th>
                      <th style={{ padding: '0.68rem 0.85rem', fontSize: '0.66rem', textTransform: 'uppercase', letterSpacing: '0.07em', textAlign: 'right' }}>Tindakan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unitEntries.map(({ u, r, evList, effectiveStatus, assignedCount, verifiedCount, fileCount, linkCount }) => (
                      <tr key={u.email} style={{ borderTop: '1px solid #D8E4EA' }}>
                        <td style={{ padding: '0.75rem 0.85rem' }}>
                          <strong style={{ color: '#072534', display: 'block' }}>{u.name}</strong>
                          <small style={{ color: '#475569' }}>{u.email}</small>
                        </td>
                        <td style={{ padding: '0.75rem 0.85rem' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                            {(u.picCodes || []).length > 0 ? (
                              <strong style={{ fontSize: '0.72rem', fontWeight: 800, fontFamily: 'JetBrains Mono, monospace', color: '#094E68' }}>
                                {(u.picCodes || []).join(', ')}
                              </strong>
                            ) : <span style={{ color: '#475569' }}>-</span>}
                            <span style={{ fontSize: '0.69rem', color: '#475569' }}>
                              {assignedCount > 0 ? `(${assignedCount} baris PIC Utama)` : '(Co-PIC Kolaborasi)'}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: '0.75rem 0.85rem' }}>
                          <span className={assignedCount === 0 && effectiveStatus === 'EMPTY' ? 'ent-badge' : badgeFor(effectiveStatus)}>
                            {assignedCount === 0 && effectiveStatus === 'EMPTY'
                              ? 'Co-PIC Kolaborasi'
                              : (labels[effectiveStatus] || 'Belum submit')}
                          </span>
                        </td>
                        <td style={{ padding: '0.75rem 0.85rem', color: '#334155', fontSize: '0.73rem' }}>
                          {evList.length > 0 ? (
                            <div>
                              <strong style={{ color: '#072534' }}>{`${verifiedCount}/${evList.length} terverifikasi`}</strong>
                              <div style={{ fontSize: '0.67rem', color: '#475569' }}>
                                {`${fileCount > 0 ? `${fileCount} berkas` : ''}${fileCount > 0 && linkCount > 0 ? ' · ' : ''}${linkCount > 0 ? `${linkCount} tautan` : ''}`}
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: '#475569' }}>{assignedCount === 0 ? 'Kolaborasi (non-submit)' : 'Belum ada'}</span>
                          )}
                        </td>
                        <td style={{ padding: '0.75rem 0.85rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: '#072534' }}>
                          {r ? `${formatIndonesianNumber(r.totalScore, 2)} Poin` : '-'}
                        </td>
                        <td style={{ padding: '0.75rem 0.85rem', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {(effectiveStatus === 'APPROVED' || effectiveStatus === 'LOCKED') && (
                              <button
                                type="button"
                                className="gov-button"
                                style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FEF2F2' }}
                                onClick={() => setPendingUnlock({
                                  formId: f.id,
                                  email: u.email,
                                  status: 'NEEDS_REVISION',
                                  isUnapprove: true,
                                  title: 'Batal Sahkan Pengajuan KPI Unit',
                                  message: `Batalkan status sah untuk ${u.name} (${u.email})? Data unit ini akan langsung ditarik dari tampilan SPI agar unit dapat mengunggah perbaikan berkas bukti.`,
                                  confirmLabel: 'Ya, Batal Sahkan',
                                  danger: true,
                                  nextNote: 'Pengesahan dibatalkan oleh Admin untuk perbaikan berkas bukti dukung.',
                                  pendingEdits: null,
                                })}
                              >
                                <Undo2 size={13} />
                                <span>Batal Sahkan</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="gov-button"
                              style={{ minHeight: '44px' }}
                              onClick={() => updateSelected({ formId: f.id, email: u.email })}
                            >
                              <PenLine size={13} />
                              <span>{r ? 'Tinjau, Edit & Revisi' : 'Kelola & Edit Unit'}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                 {unitEntries.length === 0 && (
                  <div className="gov-placeholder" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
                    <span>Tidak ada unit KPI yang cocok dengan filter pencarian.</span>
                    {(search || filter) && (
                      <button
                        type="button"
                        className="gov-button"
                        style={{ minHeight: '44px' }}
                        onClick={() => {
                          setSearch('');
                          setFilter('');
                        }}
                      >
                        <X size={14} />
                        <span>Reset Pencarian &amp; Filter</span>
                      </button>
                    )}
                  </div>
                )}
              </HorizontalTableViewport>
            </div>

            <div className="resp-mobile-cards">
              {unitEntries.length === 0 ? (
                <div className="gov-placeholder" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
                  <span>Tidak ada unit KPI yang cocok dengan filter pencarian.</span>
                  {(search || filter) && (
                    <button
                      type="button"
                      className="gov-button"
                      style={{ minHeight: '44px' }}
                      onClick={() => {
                        setSearch('');
                        setFilter('');
                      }}
                    >
                      <X size={14} />
                      <span>Reset Pencarian &amp; Filter</span>
                    </button>
                  )}
                </div>
              ) : (
                unitEntries.map(({ u, r, evList, effectiveStatus, assignedCount, verifiedCount }) => (
                  <article
                    key={`mob-${f.id}-${u.email}`}
                    className="inbox-unit-card"
                    style={{
                      padding: '0.9rem 1rem',
                      borderTop: '1px solid #D8E4EA',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.55rem',
                      background: '#FFFFFF',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <div>
                        <strong style={{ color: '#072534', fontSize: '0.84rem', display: 'block' }}>{u.name}</strong>
                        <small style={{ color: '#475569', fontSize: '0.72rem' }}>{u.email}</small>
                      </div>
                      <span className={assignedCount === 0 && effectiveStatus === 'EMPTY' ? 'ent-badge' : badgeFor(effectiveStatus)}>
                        {assignedCount === 0 && effectiveStatus === 'EMPTY'
                          ? 'Co-PIC Kolaborasi'
                          : (labels[effectiveStatus] || 'Belum submit')}
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                      {(u.picCodes || []).length > 0 && (
                        <strong style={{ fontSize: '0.72rem', fontWeight: 800, fontFamily: 'JetBrains Mono, monospace', color: '#094E68' }}>
                          {(u.picCodes || []).join(', ')}
                        </strong>
                      )}
                      <span style={{ fontSize: '0.7rem', color: '#475569' }}>
                        {assignedCount > 0 ? `(${assignedCount} indikator PIC Utama)` : '(Co-PIC Kolaborasi)'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', paddingTop: '0.2rem' }}>
                      <div style={{ fontSize: '0.73rem', color: '#334155' }}>
                        <strong>{r ? `${formatIndonesianNumber(r.totalScore, 2)} Poin` : 'Belum ada skor'}</strong>
                        {' · '}Bukti {verifiedCount}/{evList.length}
                      </div>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        {(effectiveStatus === 'APPROVED' || effectiveStatus === 'LOCKED') && (
                          <button
                            type="button"
                            className="gov-button"
                            style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FEF2F2' }}
                            onClick={() => setPendingUnlock({
                              formId: f.id,
                              email: u.email,
                              status: 'NEEDS_REVISION',
                              isUnapprove: true,
                              title: 'Batal Sahkan Pengajuan KPI Unit',
                              message: `Batalkan status sah untuk ${u.name} (${u.email})? Data unit ini akan ditarik dari tampilan SPI agar unit dapat memperbaiki berkas bukti.`,
                              confirmLabel: 'Ya, Batal Sahkan',
                              danger: true,
                              nextNote: 'Pengesahan dibatalkan oleh Admin untuk perbaikan berkas bukti dukung.',
                              pendingEdits: null,
                            })}
                          >
                            <Undo2 size={13} />
                            <span>Batal Sahkan</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="gov-button"
                          style={{ minHeight: '44px' }}
                          onClick={() => updateSelected({ formId: f.id, email: u.email })}
                        >
                          <PenLine size={13} />
                          <span>{r ? 'Tinjau, Edit & Revisi' : 'Kelola & Edit Unit'}</span>
                        </button>
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>
          );
        })}
      </div>

      <section className="gov-table inbox-audit-panel" aria-label="Rekap Audit Trail KPI Terpusat">
        <div className="gov-table-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2>Rekap Audit Trail KPI Terpusat</h2>
            <span>Jejak aktivitas pengiriman unit, verifikasi bukti dukung, perubahan struktur tabel, dan aturan validasi Admin</span>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {kpiAuditEntries.length >= 15 && (
              <button
                type="button"
                className="gov-button"
                onClick={() => setShowAllInboxAudit((prev) => !prev)}
              >
                <span>{showAllInboxAudit ? 'Ringkas (15 Terbaru)' : 'Muat Lebih Banyak'}</span>
              </button>
            )}
            <Link to="/internal/admin/governance?tab=audit" className="gov-button" style={{ textDecoration: 'none' }}>
              <History size={14} />
              <span>Buka Log Audit Lengkap</span>
            </Link>
          </div>
        </div>
        {kpiAuditEntries.length === 0 ? (
          <div className="gov-placeholder">
            {loadingInboxAudit
              ? 'Memuat rekaman jejak audit workflow KPI dari server pusat...'
              : 'Belum ada rekaman aktivitas workflow KPI yang tercatat pada basis data server.'}
          </div>
        ) : (
          <HorizontalTableViewport panLabel="Geser kolom log audit KPI">
            <table style={{ width: '100%', minWidth: '640px', textAlign: 'left', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
              <thead>
                <tr style={{ color: '#475569', background: '#F7FAFB', borderBottom: '1px solid #D8E4EA' }}>
                  <th style={{ padding: '0.65rem 1.15rem', fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Waktu</th>
                  <th style={{ padding: '0.65rem 1.15rem', fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Aksi</th>
                  <th style={{ padding: '0.65rem 1.15rem', fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Pelaku / Akun</th>
                  <th style={{ padding: '0.65rem 1.15rem', fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Rincian Rekaman</th>
                </tr>
              </thead>
              <tbody>
                {kpiAuditEntries.map((item) => (
                  <tr key={item.id} style={{ borderTop: '1px solid #D8E4EA' }}>
                    <td style={{ padding: '0.68rem 1.15rem', color: '#475569', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      {item.at ? new Date(item.at).toLocaleString('id-ID') : '-'}
                    </td>
                    <td style={{ padding: '0.68rem 1.15rem' }}>
                      <strong
                        style={{
                          fontSize: '0.68rem',
                          fontWeight: 800,
                          fontFamily: 'JetBrains Mono, monospace',
                          color: '#094E68',
                        }}
                      >
                        {item.action}
                      </strong>
                    </td>
                    <td style={{ padding: '0.68rem 1.15rem', fontWeight: 600, color: '#072534' }}>
                      {item.actor || 'Sistem'}
                    </td>
                    <td style={{ padding: '0.68rem 1.15rem', color: '#334155' }}>
                      {item.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </HorizontalTableViewport>
        )}
      </section>

      {selected && form && (() => {
        const targetEmail = selected.email;
        const unitMeta = (form.units || []).find((u) => u.email?.toLowerCase() === targetEmail?.toLowerCase()) || {
          email: targetEmail,
          name: record?.unit || draft?.unit || targetEmail,
          picCodes: record?.picCodes || draft?.picCodes || [],
        };
        const unitDisplayName = record?.unit || draft?.unit || unitMeta.name || targetEmail;
        const unitPicCodes = record?.picCodes || draft?.picCodes || unitMeta.picCodes || [];
        const isSpiTarget = targetEmail?.toLowerCase() === 'spi@itpln.ac.id';
        const unitAssignedCount = record?.assignedIndicatorIds?.length
          ?? getEditableItemsForUser(form, { role: isSpiTarget ? 'spi' : 'kpi_only', status: 'Aktif', email: targetEmail, picCodes: unitPicCodes, unit: unitDisplayName }).length;
        const activeUnitStatus = record?.status || (draft ? 'DRAFT' : 'EMPTY');
        const unitInitialValues = { ...(draft?.values || {}), ...(record?.values || {}) };
        const unitInitialNotes = { ...(draft?.notes || {}), ...(record?.notes || {}) };
        const currentValuesPayload = adminUnitEdits?.values ?? unitInitialValues;
        const currentNotesPayload = adminUnitEdits?.notes ?? unitInitialNotes;
        const unitEvidenceList = readUnitEvidence(form.id, targetEmail, state);
        const unitVerifiedEvidenceCount = unitEvidenceList.filter((ev) => ev.status === 'VERIFIED').length;

        const saveUnitEditsNow = (nextTransition = null) => {
          mutate(() => {
            saveUnitKpiByAdmin(form.id, targetEmail, currentUser, {
              values: currentValuesPayload,
              notes: currentNotesPayload,
              statusTransition: nextTransition,
              revisionNote: note.trim(),
            });
            setAdminUnitEdits(null);
            if (nextTransition) {
              setNote('');
              setComplete(false);
            }
            setSavedNotice(`Data KPI ${unitDisplayName} berhasil diperbarui${nextTransition ? ` (${labels[nextTransition] || nextTransition})` : ''}.`);
          });
        };

        const runUnitTransition = (status) => {
          const isUnapproveAction = (record?.status === 'APPROVED' || record?.status === 'LOCKED') && status === 'NEEDS_REVISION';
          if (isUnapproveAction || status === 'LOCKED' || status === 'REJECTED') {
            setPendingUnlock({
              formId: form.id,
              email: targetEmail,
              status,
              isUnapprove: isUnapproveAction,
              isUnlock: record?.status === 'LOCKED',
              title: isUnapproveAction
                ? 'Batal Sahkan Pengajuan KPI Unit'
                : status === 'LOCKED'
                  ? 'Kunci Final Pengajuan KPI'
                  : 'Tolak Pengajuan KPI Unit',
              message: isUnapproveAction
                ? `Batalkan status sah untuk ${unitDisplayName} (${targetEmail})? Data unit akan disembunyikan kembali dari SPI dan draf dibuka untuk perbaikan berkas bukti.`
                : status === 'LOCKED'
                  ? `Kunci final pengajuan milik ${unitDisplayName} (${targetEmail})? Setelah dikunci final, unit tidak dapat mengubah isian kecuali dibatalkan pengesahannya oleh Admin.`
                  : `Tolak pengajuan milik ${unitDisplayName} (${targetEmail}) dengan catatan: "${note || '-'}"?`,
              confirmLabel: isUnapproveAction ? 'Ya, Batal Sahkan' : status === 'LOCKED' ? 'Ya, Kunci Final' : 'Ya, Tolak Pengajuan',
              danger: isUnapproveAction || status === 'REJECTED',
              nextNote: note.trim() || (isUnapproveAction
                ? 'Pengesahan dibatalkan oleh Admin untuk perbaikan berkas bukti dukung.'
                : 'Disahkan dan dikunci final oleh Admin'),
              pendingEdits: adminUnitEdits,
            });
            return;
          }
          runTransactionalWorkflowAction(
            () => {
              if (adminUnitEdits) {
                saveUnitKpiByAdmin(form.id, targetEmail, currentUser, {
                  values: adminUnitEdits.values,
                  notes: adminUnitEdits.notes,
                  deferEmailDispatch: true,
                });
              }
              const trimmedNote = note.trim();
              const prevRevHistNote = [...(Array.isArray(record?.history) ? record.history : [])]
                .reverse()
                .find((h) => ['NEEDS_REVISION', 'REJECTED'].includes(h?.status) && String(h?.note || '').trim())
                ?.note || '';
              const staleRevSet = new Set(
                [record?.revisionNote, prevRevHistNote].map((t) => String(t || '').trim()).filter(Boolean),
              );
              const transitionNote = status === 'APPROVED'
                ? (trimmedNote && !staleRevSet.has(trimmedNote)
                    ? trimmedNote
                    : 'Disahkan dan terverifikasi oleh Admin')
                : trimmedNote;
              reviewUnitKpi(
                form.id,
                targetEmail,
                status,
                transitionNote,
                currentUser,
                { deferEmailDispatch: true },
              );
              setAdminUnitEdits(null);
              setNote('');
              setComplete(false);
            },
            `Status unit ${unitDisplayName} berhasil diperbarui dan tersimpan permanen sebagai ${labels[status] || status}.`,
            {
              verifyCommitted: (wf) => readUnitSubmission(form.id, targetEmail, wf)?.status === status,
            },
          );
        };

        const detailDialog = (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Tinjauan & Revisi KPI Unit"
            data-lenis-prevent
            onClick={(event) => {
              if (event.target === event.currentTarget) updateSelected(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1400,
              background: 'rgba(6, 44, 61, 0.58)',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              paddingTop: 'max(0.65rem, env(safe-area-inset-top, 0px))',
              paddingRight: 'max(0.65rem, env(safe-area-inset-right, 0px))',
              paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom, 0px))',
              paddingLeft: 'max(0.65rem, env(safe-area-inset-left, 0px))',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            <div
              ref={reviewModalCardRef}
              style={{
                width: 'min(1340px, 100%)',
                maxHeight: 'calc(100dvh - 1.3rem - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
                minWidth: 0,
                background: '#FFFFFF',
                border: '1px solid #B8CAD4',
                borderRadius: '8px',
                boxShadow: '0 20px 48px rgba(7, 37, 52, 0.22)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  flexShrink: 0,
                  padding: isMobileView ? '0.85rem 1rem' : 'clamp(0.9rem, 2vw, 1.25rem) clamp(1rem, 2.5vw, 1.5rem)',
                  borderBottom: '1px solid #D8E4EA',
                  background: '#F7FAFB',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <div className="ent-eyebrow" style={{ marginBottom: '0.35rem' }}>
                    <ShieldCheck size={12} /> REVIEW, EDIT LANGSUNG &amp; REVISI PER UNIT
                  </div>
                  <h3 style={{ margin: 0, fontSize: 'clamp(1rem, 2vw, 1.18rem)', fontFamily: 'Outfit, sans-serif', color: '#072534', overflowWrap: 'anywhere' }}>
                    {unitDisplayName} · {formatPeriodDisplayName(form)}
                  </h3>
                  <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '0.2rem', overflowWrap: 'anywhere' }}>
                    Akun: <strong>{targetEmail}</strong>
                    {unitPicCodes.length > 0 ? ` · Kode PIC: ${unitPicCodes.join(', ')}` : ''}
                    {` · ${unitAssignedCount} indikator tugas unit`}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <span className={badgeFor(activeUnitStatus)}>
                    <span className="ent-badge-dot" />
                    {labels[activeUnitStatus] || activeUnitStatus}
                  </span>
                  <button
                    type="button"
                    className="ent-btn ent-btn-primary"
                    style={{ minHeight: '44px' }}
                    onClick={() => saveUnitEditsNow(null)}
                  >
                    <Save size={14} />
                    <span>{adminUnitEdits ? 'Simpan Editan Unit Ini*' : 'Simpan Nilai Unit Ini'}</span>
                  </button>
                  <button type="button" className="gov-button" style={{ minHeight: '44px' }} onClick={() => updateSelected(null)}>
                    <X size={15} /> Tutup Detail
                  </button>
                </div>
              </div>

              <div
                data-lenis-prevent
                style={{
                  padding: 'clamp(0.9rem, 2.2vw, 1.5rem)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1.25rem',
                  minWidth: 0,
                  flex: '1 1 auto',
                  minHeight: 0,
                  overflowY: 'auto',
                  overflowX: 'hidden',
                }}
              >
                {error && (
                  <div role="alert" style={{ padding: '0.8rem 1rem', borderRadius: '8px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.8rem', fontWeight: 600 }}>
                    {error}
                  </div>
                )}
                {savedNotice && (
                  <div role="status" style={{ padding: '0.8rem 1rem', borderRadius: '8px', background: '#F0FDF4', border: '1px solid #86EFAC', color: '#14532D', fontSize: '0.8rem', fontWeight: 600 }}>
                    {savedNotice}
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '1.15rem', minWidth: 0 }}>
                  <div className="ent-card" style={{ padding: '1.2rem', minWidth: 0 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', fontSize: '0.78rem', fontWeight: 700, color: '#334155' }}>
                      Catatan pemeriksaan &amp; instruksi revisi Admin untuk {unitDisplayName} (berlaku saat meminta revisi, edit langsung, atau menolak)
                      <textarea
                        name="unit_review_note"
                        className="ent-textarea"
                        rows={3}
                        placeholder="Tuliskan catatan verifikasi, perbaikan isian, atau instruksi revisi untuk unit ini..."
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginTop: '0.95rem', fontSize: '0.78rem', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                      <input name="unit_review_complete" type="checkbox" style={{ accentColor: '#094E68', width: '16px', height: '16px', flexShrink: 0 }} checked={complete} onChange={(e) => setComplete(e.target.checked)} />
                      <span>Saya telah memeriksa kesesuaian capaian, bukti fisik/digital, dan keterangan unit.</span>
                    </label>

                    <p style={{ margin: '0.65rem 0 0.95rem', fontSize: '0.75rem', color: '#475569' }}>
                      Bukti terverifikasi: <strong style={{ color: '#072534' }}>{unitVerifiedEvidenceCount}/{unitEvidenceList.length}</strong>
                      {unitEvidenceList.length && unitVerifiedEvidenceCount < unitEvidenceList.length ? '. Verifikasi seluruh bukti capaian sebelum menyetujui submission.' : ''}
                    </p>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <button
                        type="button"
                        className="ent-btn"
                        style={{ minHeight: '44px', borderColor: '#094E68', color: '#094E68', background: '#EDF3F6' }}
                        onClick={() => saveUnitEditsNow(null)}
                      >
                        <PenLine size={14} />
                        <span>{adminUnitEdits ? 'Simpan Editan Isi Unit*' : 'Simpan Editan Isi Unit'}</span>
                      </button>

                      {!record ? (
                        <>
                          <button
                            type="button"
                            className="ent-btn ent-btn-primary"
                            style={{ minHeight: '44px' }}
                            onClick={() => saveUnitEditsNow('SUBMITTED')}
                          >
                            <Send size={14} />
                            <span>Simpan &amp; Ajukan atas Nama Unit</span>
                          </button>
                          <button
                            type="button"
                            className="ent-btn"
                            style={{ minHeight: '44px' }}
                            disabled={!note.trim()}
                            onClick={() => saveUnitEditsNow('NEEDS_REVISION')}
                          >
                            <MessageSquareWarning size={14} />
                            <span>Kirim Revisi ke Unit</span>
                          </button>
                        </>
                      ) : (
                        (KPI_TRANSITIONS[record.status] || []).filter((s) => s !== 'SUBMITTED').map((status) => {
                          const isUnapproveBtn = (record.status === 'APPROVED' || record.status === 'LOCKED') && status === 'NEEDS_REVISION';
                          const isDisabled = savingTransition
                            || (status === 'APPROVED' && !complete)
                            || (!isUnapproveBtn && status !== 'APPROVED' && status !== 'LOCKED' && !note.trim());
                          return (
                            <button
                              key={status}
                              type="button"
                              className={`ent-btn ${status === 'APPROVED' ? 'ent-btn-teal' : status === 'LOCKED' ? 'ent-btn-primary' : ''}`}
                              style={{
                                minHeight: '44px',
                                ...(isUnapproveBtn ? { borderColor: '#B91C1C', color: '#B91C1C', background: '#FEF2F2' } : null),
                              }}
                              disabled={isDisabled}
                              onClick={() => runUnitTransition(status)}
                            >
                              {status === 'APPROVED' && <Check size={14} />}
                              {status === 'LOCKED' && <Lock size={14} />}
                              {status === 'NEEDS_REVISION' && (isUnapproveBtn ? <Undo2 size={14} /> : <MessageSquareWarning size={14} />)}
                              {status === 'REJECTED' && <X size={14} />}
                              <span>{savingTransition ? 'Menyimpan ke Server...' : actionLabel(record.status, status)}</span>
                            </button>
                          );
                        })
                      )}

                      {(record || draft || unitEvidenceList.length > 0) && (
                        <button
                          type="button"
                          className="ent-btn"
                          style={{ minHeight: '44px', borderColor: '#FCA5A5', color: '#991B1B', background: '#FEF2F2' }}
                          onClick={() => {
                            setPendingResetUnit({
                              formId: form.id,
                              email: targetEmail,
                              unitDisplayName,
                            });
                          }}
                        >
                          <Trash2 size={14} />
                          <span>Reset Data Unit ke Semula</span>
                        </button>
                      )}
                    </div>

                    {Object.keys(currentNotesPayload || {}).length > 0 && (
                      <div style={{ marginTop: '1rem', paddingTop: '0.9rem', borderTop: '1px solid #D8E4EA' }}>
                        <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#072534', marginBottom: '0.45rem' }}>
                          Ringkasan Keterangan per Baris ({Object.keys(currentNotesPayload).length})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '150px', overflowY: 'auto' }}>
                          {Object.entries(currentNotesPayload).map(([itemId, text]) => (
                            <div key={itemId} style={{ fontSize: '0.72rem', padding: '0.38rem 0', borderBottom: '1px solid #EDF3F6', color: '#334155', overflowWrap: 'anywhere' }}>
                              <strong style={{ color: '#094E68' }}>{indicatorLabelById[itemId] || itemId}:</strong> {text}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="ent-card" style={{ padding: '1.2rem', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                      <h4 style={{ margin: 0, fontSize: '0.88rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
                        Daftar Dokumen &amp; Tautan Bukti Capaian ({unitEvidenceList.length})
                      </h4>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="ent-btn"
                          style={{ minHeight: '44px', padding: '0.38rem 0.75rem', fontSize: '0.71rem' }}
                          onClick={() => {
                            const unitItems = getEditableItemsForUser(form, {
                              role: isSpiTarget ? 'spi' : 'kpi_only',
                              status: 'Aktif',
                              email: targetEmail,
                              picCodes: unitPicCodes,
                              unit: unitDisplayName,
                            });
                            const firstId = unitItems[0]?.item?.id || form.sections?.[0]?.items?.[0]?.id || '';
                            setNewUnitEv((prev) => (prev ? null : {
                              indicatorId: firstId,
                              kind: 'file',
                              label: '',
                              url: '',
                              description: '',
                              file: null,
                            }));
                          }}
                        >
                          <Plus size={13} />
                          <span>{newUnitEv ? 'Tutup Form' : 'Tambah Bukti'}</span>
                        </button>
                        {unitEvidenceList.some((e) => (e.status || 'PENDING') !== 'VERIFIED') && (
                          <button
                            type="button"
                            className="ent-btn ent-btn-teal"
                            disabled={savingTransition}
                            style={{ minHeight: '44px', padding: '0.38rem 0.75rem', fontSize: '0.71rem' }}
                            onClick={() => {
                              const pendingCount = unitEvidenceList.filter((e) => (e.status || 'PENDING') !== 'VERIFIED').length;
                              runTransactionalWorkflowAction(
                                () => {
                                  const res = verifyAllPendingUnitEvidence(form.id, targetEmail, currentUser);
                                  if (!res || res.verifiedCount <= 0) {
                                    throw new Error('Tidak ada bukti berstatus menunggu verifikasi pada unit ini.');
                                  }
                                },
                                `${pendingCount} bukti capaian unit berhasil diverifikasi sekaligus dan tersimpan ke server pusat.`,
                                {
                                  verifyCommitted: (wf) => {
                                    const evList = readUnitEvidence(form.id, targetEmail, wf);
                                    return evList.length > 0 && evList.every((e) => (e.status || 'PENDING') === 'VERIFIED');
                                  },
                                },
                              );
                            }}
                          >
                            <CheckCircle2 size={13} />
                            <span>{savingTransition ? 'Menyimpan ke Server...' : 'Verifikasi Semua Bukti'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {newUnitEv && (() => {
                      const selectableUnitItems = getEditableItemsForUser(form, {
                        role: isSpiTarget ? 'spi' : 'kpi_only',
                        status: 'Aktif',
                        email: targetEmail,
                        picCodes: unitPicCodes,
                        unit: unitDisplayName,
                      });
                      const allItemsFallback = selectableUnitItems.length > 0
                        ? selectableUnitItems
                        : (form.sections || []).flatMap((section) => (section.items || []).map((item) => ({ section, item })));

                      return (
                        <div
                          onKeyDown={(ev) => {
                            if (ev.key === 'Escape') {
                              ev.preventDefault();
                              ev.stopPropagation();
                              setNewUnitEv(null);
                            }
                          }}
                          style={{ marginBottom: '0.85rem', padding: '0.8rem', borderRadius: '8px', background: '#EDF3F6', border: '1px solid #94B8C7', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
                        >
                          <strong style={{ fontSize: '0.75rem', color: '#072534' }}>Tambah Bukti Baru untuk {unitDisplayName}</strong>
                          <select
                            name="admin_new_ev_indicator"
                            className="gov-field"
                            aria-label="Indikator target bukti"
                            value={newUnitEv.indicatorId}
                            onChange={(e) => setNewUnitEv((prev) => ({ ...prev, indicatorId: e.target.value }))}
                          >
                            {allItemsFallback.map(({ section, item }) => (
                              <option key={item.id} value={item.id}>{section.code}.{item.no} {item.indikator}</option>
                            ))}
                          </select>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: '0.45rem' }}>
                            <input
                              name="admin_new_ev_label"
                              aria-label="Judul dokumen bukti baru"
                              type="text"
                              className="gov-field"
                              placeholder="Judul dokumen/gambar bukti..."
                              value={newUnitEv.label}
                              onChange={(e) => setNewUnitEv((prev) => ({ ...prev, label: e.target.value }))}
                            />
                            <select
                              name="admin_new_ev_kind"
                              aria-label="Jenis bukti baru"
                              className="gov-field"
                              value={newUnitEv.kind}
                              onChange={(e) => setNewUnitEv((prev) => ({ ...prev, kind: e.target.value }))}
                            >
                              <option value="file">Unggah Gambar / PDF</option>
                              <option value="link">Tautan HTTPS / Drive</option>
                            </select>
                          </div>
                          {newUnitEv.kind === 'link' ? (
                            <input
                              name="admin_new_ev_url"
                              aria-label="URL bukti baru"
                              type="url"
                              className="gov-field"
                              placeholder="https://drive.google.com/..."
                              value={newUnitEv.url}
                              onChange={(e) => setNewUnitEv((prev) => ({ ...prev, url: e.target.value }))}
                            />
                          ) : (
                            <div>
                              <input
                                name="admin_new_ev_file"
                                aria-label="Berkas bukti baru"
                                type="file"
                                accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                                onChange={(event) => {
                                  const f = event.target.files?.[0];
                                  if (!f) return;
                                  const check = validateEvidenceFileSelection(f);
                                  if (!check.valid) {
                                    setError(check.error);
                                    setNewUnitEv((prev) => (prev ? { ...prev, file: null, fileError: check.error } : prev));
                                    event.target.value = '';
                                    return;
                                  }
                                  setError('');
                                  setNewUnitEv((prev) => ({
                                    ...prev,
                                    fileError: '',
                                    label: prev.label.trim() ? prev.label : f.name.replace(/\.[^.]+$/, ''),
                                    file: {
                                      fileName: f.name,
                                      mimeType: check.mimeType,
                                      fileSize: f.size,
                                      rawFile: f,
                                      dataUrl: '',
                                    },
                                  }));
                                }}
                                style={{ fontSize: '0.73rem', color: '#334155', width: '100%' }}
                              />
                              <div style={{ fontSize: '0.67rem', color: '#475569', marginTop: '0.2rem' }}>
                                Batas maksimal unggah berkas: <strong>2 MB</strong> (PDF/PNG/JPG/WEBP). Untuk berkas &gt; 2 MB, gunakan opsi Tautan (Link) Dokumen.
                              </div>
                              {newUnitEv.fileError && (
                                <div role="alert" aria-live="assertive" style={{ fontSize: '0.69rem', fontWeight: 700, color: '#7F1D1D', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '5px', padding: '0.35rem 0.5rem', marginTop: '0.3rem' }}>
                                  {newUnitEv.fileError}
                                </div>
                              )}
                              {newUnitEv.file && (
                                <div style={{ fontSize: '0.68rem', color: '#14532D', fontWeight: 600, marginTop: '0.2rem' }}>
                                  Siap disimpan: {newUnitEv.file.fileName} ({formatBytes(newUnitEv.file.fileSize)})
                                </div>
                              )}
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="ent-btn ent-btn-primary"
                              style={{ minHeight: '44px', fontSize: '0.72rem' }}
                              onClick={() => mutate(async () => {
                                if (newUnitEv.kind === 'file' && !newUnitEv.file) {
                                  throw new Error(newUnitEv.fileError || 'Pilih dokumen PDF atau gambar terlebih dahulu.');
                                }
                                let fileMeta = newUnitEv.kind === 'file' ? (newUnitEv.file || {}) : {};
                                if (newUnitEv.kind === 'file' && (fileMeta.dataUrl || fileMeta.rawFile) && !fileMeta.fileId) {
                                  fileMeta = await uploadEvidenceFileToServer(fileMeta, {
                                    period: form.period || '2026',
                                    unitCode: unitPicCodes?.[0] || unitDisplayName || 'UNIT',
                                    ownerEmail: targetEmail,
                                    indicatorId: newUnitEv.indicatorId || 'UMUM',
                                  });
                                }
                                addUnitEvidenceByAdmin(form.id, targetEmail, currentUser, {
                                  indicatorId: newUnitEv.indicatorId,
                                  kind: newUnitEv.kind,
                                  label: newUnitEv.label,
                                  url: newUnitEv.url,
                                  description: newUnitEv.description,
                                  ...fileMeta,
                                });
                                flushPendingStorePushNow().catch(() => undefined);
                                setNewUnitEv(null);
                                setSavedNotice(`Bukti baru berhasil ditambahkan dan disimpan terstruktur untuk ${unitDisplayName}.`);
                              })}
                            >
                              <Save size={13} />
                              <span>Simpan Bukti Unit</span>
                            </button>
                            <button type="button" className="ent-btn" style={{ minHeight: '44px', fontSize: '0.72rem' }} onClick={() => setNewUnitEv(null)}>
                              <X size={13} />
                              <span>Batal</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {!unitEvidenceList.length && (
                      <p style={{ color: '#475569', fontSize: '0.78rem', margin: 0 }}>
                        Belum ada bukti capaian yang dilampirkan unit ini. Admin dapat menekan Tambah Bukti atau unggah langsung pada baris tabel di bawah.
                      </p>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', maxHeight: '380px', overflowY: 'auto' }}>
                      {unitEvidenceList.map((e) => {
                        const isFile = e.kind === 'file' || hasEvidenceBinary(e);
                        const isImg = /^image\//i.test(e.mimeType || '') || /\.(png|jpe?g|webp)$/i.test(e.fileName || '');
                        const indCode = indicatorCodeById[e.indicatorId] || e.indicatorId || '';
                        const indFullLabel = indicatorLabelById[e.indicatorId] || e.indicatorId || '';
                        const evContextName = indCode ? `[${indCode}] ${e.label}` : e.label;
                        return (
                          <div
                            key={e.id}
                            style={{
                              padding: '0.75rem 0.85rem',
                              borderRadius: '8px',
                              background: '#F7FAFB',
                              border: '1px solid #D8E4EA',
                              fontSize: '0.75rem',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '0.45rem',
                              minWidth: 0,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', fontWeight: 700, color: '#072534', overflowWrap: 'anywhere' }}>
                                  {isFile ? (isImg ? <ImageIcon size={14} color="#094E68" style={{ flexShrink: 0 }} /> : <FileText size={14} color="#094E68" style={{ flexShrink: 0 }} />) : <Link2 size={14} color="#094E68" style={{ flexShrink: 0 }} />}
                                  {indCode && (
                                    <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.67rem', fontWeight: 800, padding: '1px 5px', borderRadius: '4px', background: '#EDF3F6', border: '1px solid #B8CAD4', color: '#094E68' }}>
                                      {indCode}
                                    </span>
                                  )}
                                  <span>{e.label}</span>
                                </div>
                                <div style={{ fontSize: '0.68rem', color: '#475569', marginTop: '0.15rem', overflowWrap: 'anywhere' }}>
                                  Indikator: <strong>{indFullLabel}</strong>
                                  {e.fileName ? ` · ${e.fileName} (${formatBytes(e.fileSize)})` : ''}
                                </div>
                                {e.folderPath && (
                                  <div style={{ fontSize: '0.63rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', marginTop: '0.12rem', overflowWrap: 'anywhere' }}>
                                    Folder Privat: uploads/{e.folderPath}
                                  </div>
                                )}
                              </div>
                              <span className={e.status === 'NEEDS_REVISION' ? 'ent-badge ent-badge-revision' : e.status === 'VERIFIED' ? 'ent-badge ent-badge-approved' : e.status === 'REJECTED' ? 'ent-badge ent-badge-rejected' : 'ent-badge'}>
                                {e.status === 'NEEDS_REVISION' ? 'PERLU REVISI' : e.status}
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                              {isFile ? (
                                <>
                                  <button
                                    type="button"
                                    className="gov-button"
                                    style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem' }}
                                    onClick={() => setPreviewDoc({ ...e, indicatorLabel: indFullLabel, _formId: form.id, _email: targetEmail })}
                                  >
                                    <Eye size={12} /> Pratinjau
                                  </button>
                                  {hasEvidenceBinary(e) && (
                                    <button
                                      type="button"
                                      className="gov-button"
                                      style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem' }}
                                      onClick={() => {
                                        setError('');
                                        downloadProtectedEvidenceFile(e).catch((err) => {
                                          setError(err?.message || 'Gagal mengunduh berkas bukti.');
                                        });
                                      }}
                                    >
                                      <Download size={12} /> Unduh
                                    </button>
                                  )}
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="gov-button"
                                    style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem' }}
                                    onClick={() => setPreviewDoc({ ...e, indicatorLabel: indFullLabel, _formId: form.id, _email: targetEmail })}
                                  >
                                    <Eye size={12} /> Pratinjau
                                  </button>
                                  <a
                                    href={e.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="gov-button"
                                    style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem', textDecoration: 'none' }}
                                  >
                                    <ExternalLink size={12} /> Buka Tautan
                                  </a>
                                </>
                              )}

                              <button
                                type="button"
                                className="ent-btn"
                                style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem', borderColor: '#F59E0B', background: '#FFFBEB', color: '#92400E' }}
                                onClick={() => setEvActionPanel((prev) => (prev?.id === e.id && prev.mode === 'revise'
                                  ? null
                                  : { id: e.id, mode: 'revise', note: e.note || note || '' }))}
                              >
                                <MessageSquareWarning size={12} /> Revisi Bukti
                              </button>

                              <button
                                type="button"
                                className="ent-btn"
                                style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem' }}
                                onClick={() => setEvActionPanel((prev) => (prev?.id === e.id && prev.mode === 'edit'
                                  ? null
                                  : {
                                    id: e.id,
                                    mode: 'edit',
                                    label: e.label || '',
                                    kind: e.kind || 'link',
                                    url: e.url || '',
                                    description: e.description || '',
                                    file: null,
                                  }))}
                              >
                                <PenLine size={12} /> Edit Bukti
                              </button>

                              {(e.status || 'PENDING') !== 'VERIFIED' && (
                                <button
                                  type="button"
                                  className="ent-btn ent-btn-teal"
                                  disabled={savingTransition}
                                  style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem' }}
                                  onClick={() => runTransactionalWorkflowAction(
                                    () => reviewUnitEvidence(
                                      form.id,
                                      targetEmail,
                                      e.id,
                                      'VERIFIED',
                                      note.trim() || 'Bukti capaian sesuai dan terverifikasi oleh Admin',
                                      currentUser,
                                      { deferEmailDispatch: true },
                                    ),
                                    `Bukti "${evContextName}" berhasil diverifikasi dan disimpan ke server pusat.`,
                                    {
                                      verifyCommitted: (wf) => readUnitEvidence(form.id, targetEmail, wf).some(
                                        (evItem) => evItem.id === e.id && evItem.status === 'VERIFIED',
                                      ),
                                    },
                                  )}
                                >
                                  <CheckCircle2 size={12} /> Verifikasi Bukti
                                </button>
                              )}
                              {e.status !== 'REJECTED' && (
                                <button
                                  type="button"
                                  className="ent-btn"
                                  style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem', color: '#7F1D1D' }}
                                  disabled={savingTransition || !note.trim()}
                                  title={note.trim() ? '' : 'Tuliskan alasan penolakan pada kolom catatan terlebih dahulu'}
                                  onClick={() => runTransactionalWorkflowAction(
                                    () => reviewUnitEvidence(
                                      form.id,
                                      targetEmail,
                                      e.id,
                                      'REJECTED',
                                      note,
                                      currentUser,
                                      { deferEmailDispatch: true },
                                    ),
                                    `Bukti "${evContextName}" ditandai Ditolak dan tersimpan ke server pusat.`,
                                    {
                                      verifyCommitted: (wf) => readUnitEvidence(form.id, targetEmail, wf).some(
                                        (evItem) => evItem.id === e.id && evItem.status === 'REJECTED',
                                      ),
                                    },
                                  )}
                                >
                                  <X size={12} /> Tolak Bukti
                                </button>
                              )}
                                <button
                                  type="button"
                                  className="ent-btn"
                                  style={{ minHeight: '44px', padding: '0.35rem 0.7rem', fontSize: '0.7rem', color: '#991B1B', borderColor: '#FCA5A5', background: '#FEF2F2' }}
                                  aria-label={`Hapus bukti ${evContextName}`}
                                  onClick={() => mutate(() => {
                                    removeUnitEvidenceByAdmin(form.id, targetEmail, currentUser, e.id);
                                    setSavedNotice(`Bukti "${evContextName}" dihapus oleh Admin.`);
                                  })}
                                >
                                  <Trash2 size={12} /> Hapus
                                </button>
                              </div>

                              {evActionPanel?.id === e.id && evActionPanel.mode === 'revise' && (
                                <div
                                  onKeyDown={(ev) => {
                                    if (ev.key === 'Escape') {
                                      ev.preventDefault();
                                      ev.stopPropagation();
                                      setEvActionPanel(null);
                                    }
                                  }}
                                  style={{ marginTop: '0.3rem', padding: '0.6rem', borderRadius: '6px', background: '#FFFBEB', border: '1px solid #F59E0B', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}
                                >
                                  <strong style={{ fontSize: '0.71rem', color: '#78350F' }}>
                                    Catatan Revisi Gambar / Dokumen ({evContextName})
                                  </strong>
                                  <textarea
                                    name={`inbox_rev_ev_${e.id}`}
                                    aria-label={`Catatan revisi ${evContextName}`}
                                  rows={2}
                                  className="ent-textarea"
                                  placeholder="Jelaskan revisi pada gambar/PDF/tautan bukti ini (misal: lampiran buram atau belum bertanda tangan)..."
                                  value={evActionPanel.note || ''}
                                  onChange={(ev) => setEvActionPanel((prev) => ({ ...prev, note: ev.target.value }))}
                                />
                                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="ent-btn ent-btn-primary"
                                    style={{ minHeight: '44px', fontSize: '0.71rem', background: '#92400E', borderColor: '#92400E' }}
                                    onClick={() => mutate(() => {
                                      reviewUnitEvidence(form.id, targetEmail, e.id, 'NEEDS_REVISION', evActionPanel.note || '', currentUser);
                                      setEvActionPanel(null);
                                      setSavedNotice(`Permintaan revisi bukti "${e.label}" disimpan ke Notifikasi In-App & Outbox Audit Email unit.`);
                                    })}
                                  >
                                    <Send size={12} /> Kirim Revisi Bukti
                                  </button>
                                  <button type="button" className="ent-btn" style={{ minHeight: '44px', fontSize: '0.71rem' }} onClick={() => setEvActionPanel(null)}>
                                    <X size={12} /> Batal
                                  </button>
                                </div>
                              </div>
                            )}

                            {evActionPanel?.id === e.id && evActionPanel.mode === 'edit' && (
                              <div
                                onKeyDown={(ev) => {
                                  if (ev.key === 'Escape') {
                                    ev.preventDefault();
                                    ev.stopPropagation();
                                    setEvActionPanel(null);
                                  }
                                }}
                                style={{ marginTop: '0.3rem', padding: '0.6rem', borderRadius: '6px', background: '#FFFFFF', border: '1px solid #94B8C7', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}
                              >
                                <strong style={{ fontSize: '0.71rem', color: '#072534' }}>
                                  Edit / Ganti Berkas Bukti ({e.label})
                                </strong>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: '0.4rem' }}>
                                  <input
                                    name={`inbox_edit_ev_label_${e.id}`}
                                    aria-label={`Judul bukti ${e.label}`}
                                    type="text"
                                    className="gov-field"
                                    placeholder="Judul dokumen bukti..."
                                    value={evActionPanel.label || ''}
                                    onChange={(ev) => setEvActionPanel((prev) => ({ ...prev, label: ev.target.value }))}
                                  />
                                  <select
                                    name={`inbox_edit_ev_kind_${e.id}`}
                                    aria-label={`Jenis bukti ${e.label}`}
                                    className="gov-field"
                                    value={evActionPanel.kind || 'link'}
                                    onChange={(ev) => setEvActionPanel((prev) => ({ ...prev, kind: ev.target.value }))}
                                  >
                                    <option value="file">Berkas Gambar / PDF</option>
                                    <option value="link">Tautan HTTPS / Drive</option>
                                  </select>
                                </div>
                                {evActionPanel.kind === 'link' ? (
                                  <input
                                    name={`inbox_edit_ev_url_${e.id}`}
                                    aria-label={`URL bukti ${e.label}`}
                                    type="url"
                                    className="gov-field"
                                    placeholder="https://drive.google.com/..."
                                    value={evActionPanel.url || ''}
                                    onChange={(ev) => setEvActionPanel((prev) => ({ ...prev, url: ev.target.value }))}
                                  />
                                ) : (
                                  <div>
                                    <input
                                      name={`inbox_edit_ev_file_${e.id}`}
                                      aria-label={`Berkas pengganti ${e.label}`}
                                      type="file"
                                      accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                                      onChange={(event) => {
                                        const f = event.target.files?.[0];
                                        if (!f) return;
                                        const check = validateEvidenceFileSelection(f);
                                        if (!check.valid) {
                                          setError(check.error);
                                          setEvActionPanel((prev) => (prev ? { ...prev, file: null, fileError: check.error } : prev));
                                          event.target.value = '';
                                          return;
                                        }
                                        setError('');
                                        setEvActionPanel((prev) => ({
                                          ...prev,
                                          fileError: '',
                                          file: {
                                            fileName: f.name,
                                            mimeType: check.mimeType,
                                            fileSize: f.size,
                                            rawFile: f,
                                            dataUrl: '',
                                          },
                                        }));
                                      }}
                                      style={{ fontSize: '0.72rem', color: '#334155', width: '100%' }}
                                    />
                                    {evActionPanel.fileError && (
                                      <div role="alert" aria-live="assertive" style={{ fontSize: '0.68rem', fontWeight: 700, color: '#7F1D1D', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '5px', padding: '0.35rem 0.5rem', marginTop: '0.3rem' }}>
                                        {evActionPanel.fileError}
                                      </div>
                                    )}
                                    <div style={{ fontSize: '0.67rem', color: '#475569', marginTop: '0.2rem' }}>
                                      {evActionPanel.file
                                        ? `Berkas pengganti siap: ${evActionPanel.file.fileName} (${formatBytes(evActionPanel.file.fileSize)})`
                                        : (e.fileName ? `Saat ini: ${e.fileName}. Biarkan kosong jika tidak mengganti berkas.` : 'Pilih file PDF/PNG/JPG/WEBP maks. 2 MB (gunakan Tautan Link untuk berkas > 2 MB).')}
                                    </div>
                                  </div>
                                )}
                                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="ent-btn ent-btn-primary"
                                    style={{ minHeight: '44px', fontSize: '0.71rem' }}
                                    onClick={() => mutate(async () => {
                                      let fileMeta = evActionPanel.kind === 'file' && evActionPanel.file ? evActionPanel.file : {};
                                      if (evActionPanel.kind === 'file' && (fileMeta.dataUrl || fileMeta.rawFile) && !fileMeta.fileId) {
                                        fileMeta = await uploadEvidenceFileToServer(fileMeta, {
                                          period: form.period || '2026',
                                          unitCode: unitPicCodes?.[0] || unitDisplayName || 'UNIT',
                                          ownerEmail: targetEmail,
                                          indicatorId: e.indicatorId || 'UMUM',
                                        });
                                      }
                                      const updated = updateUnitEvidenceByAdmin(form.id, targetEmail, currentUser, e.id, {
                                        label: evActionPanel.label,
                                        kind: evActionPanel.kind,
                                        url: evActionPanel.url,
                                        description: evActionPanel.description,
                                        ...fileMeta,
                                      });
                                      flushPendingStorePushNow().catch(() => undefined);
                                      setEvActionPanel(null);
                                      setSavedNotice(`Bukti "${updated.label}" berhasil diedit Admin.`);
                                    })}
                                  >
                                    <Save size={12} /> Simpan Perubahan Bukti
                                  </button>
                                  <button type="button" className="ent-btn" style={{ minHeight: '44px', fontSize: '0.71rem' }} onClick={() => setEvActionPanel(null)}>
                                    <X size={12} /> Batal
                                  </button>
                                </div>
                              </div>
                            )}

                            {e.note && <div style={{ color: e.status === 'NEEDS_REVISION' ? '#92400E' : '#475569', fontSize: '0.7rem', fontWeight: e.status === 'NEEDS_REVISION' ? 700 : 400, overflowWrap: 'anywhere' }}>Catatan verifikasi/revisi: {e.note}</div>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {(record?.history || []).length > 0 && (
                  <div className="ent-card" style={{ padding: '1rem 1.2rem', minWidth: 0 }}>
                    <h4 style={{ margin: '0 0 0.6rem', fontSize: '0.86rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
                      Riwayat Audit Submission &amp; Snapshot ({record.history.length})
                    </h4>
                    {(record.history || []).map((h, index) => (
                      <details key={index} style={{ padding: '0.55rem 0', borderTop: index > 0 ? '1px solid #D8E4EA' : 'none', fontSize: '0.74rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#334155', overflowWrap: 'anywhere' }}>
                          {new Date(h.at).toLocaleString('id-ID')} · {h.from} {'->'} {h.status} · {h.actor?.email || 'Sistem'} {h.note ? `· ${h.note}` : ''}
                        </summary>
                        <pre style={{ marginTop: '0.5rem', padding: '0.75rem', borderRadius: '6px', background: '#F7FAFB', border: '1px solid #D8E4EA', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '0.68rem', color: '#334155' }}>
                          {JSON.stringify(
                            {
                              ...h.snapshot,
                              evidence: (h.snapshot?.evidence || []).map((ev) => ({
                                ...ev,
                                dataUrl: ev.dataUrl ? `[Berkas tertanam ${formatBytes(ev.fileSize)}]` : '',
                              })),
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    ))}
                  </div>
                )}

                <div style={{ minWidth: 0, maxWidth: '100%' }}>
                  <KPIDataEntrySheet
                    key={`${form.id}:${targetEmail}:${activeUnitStatus}:${form.resetAt || ''}`}
                    period={form.period}
                    sectionsOverride={form.sections}
                    valuesOverride={unitInitialValues}
                    notesOverride={unitInitialNotes}
                    evidenceOverride={unitEvidenceList}
                    contributorMapOverride={selectedFormBoard?.contributorsByItem}
                    integratedBoardOverride={selectedFormBoard}
                    highlightPicCodes={unitPicCodes}
                    adminUnitContext={{
                      formId: form.id,
                      email: targetEmail,
                      unitName: unitDisplayName,
                      picCodes: unitPicCodes,
                      status: activeUnitStatus,
                      period: form.period,
                    }}
                    onAdminUnitDraftChange={setAdminUnitEdits}
                    persist={false}
                    readOnly={false}
                  />
                </div>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(detailDialog, document.body) : detailDialog;
      })()}

      <EvidencePreviewModal
        evidence={previewDoc}
        onClose={() => setPreviewDoc(null)}
        adminActions={previewDoc && (previewDoc._formId || form?.id) && (previewDoc._email || selected?.email) ? {
          onReview: (ev, status, reviewNote) => {
            const fId = previewDoc._formId || form?.id;
            const em = previewDoc._email || selected?.email;
            reviewUnitEvidence(fId, em, ev.id, status, reviewNote, currentUser);
            const refreshed = readUnitEvidence(fId, em, readKpiWorkflow()).find((item) => item.id === ev.id);
            if (refreshed) setPreviewDoc({ ...refreshed, _formId: fId, _email: em });
            setSavedNotice(`Status bukti "${ev.label}" diperbarui menjadi ${status === 'NEEDS_REVISION' ? 'Perlu Revisi' : status}.`);
          },
          onUpdate: async (ev, metadata) => {
            const fId = previewDoc._formId || form?.id;
            const em = previewDoc._email || selected?.email;
            let finalMeta = metadata;
            if (metadata?.kind === 'file' && (metadata.dataUrl || metadata.rawFile) && !metadata.fileId) {
              const targetForm = state.forms.find((f) => f.id === fId) || form || latestForm;
              const matchedUnit = (targetForm?.units || []).find((u) => u.email?.toLowerCase() === String(em || '').toLowerCase());
              const uploaded = await uploadEvidenceFileToServer(metadata, {
                period: targetForm?.period || '2026',
                unitCode: matchedUnit?.picCodes?.[0] || ev.picCodes?.[0] || 'UNIT',
                ownerEmail: em,
                indicatorId: metadata.indicatorId || ev.indicatorId || 'UMUM',
              });
              const { rawFile: _omitRawFile, ...restMeta } = metadata;
              finalMeta = { ...restMeta, ...uploaded };
            }
            const updated = updateUnitEvidenceByAdmin(fId, em, currentUser, ev.id, finalMeta);
            flushPendingStorePushNow().catch(() => undefined);
            setPreviewDoc({ ...updated, _formId: fId, _email: em });
            setSavedNotice(`Bukti "${updated.label}" berhasil diperbarui Admin.`);
          },
        } : null}
      />

      {pendingUnlock && (() => {
        const unlockDialog = (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kpi-unlock-title"
            data-top-modal="true"
            onClick={(event) => {
              if (event.target === event.currentTarget) setPendingUnlock(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1450,
              background: 'rgba(6, 44, 61, 0.58)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              paddingTop: 'max(1rem, env(safe-area-inset-top, 0px))',
              paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
              paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
              paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
            }}
          >
            <div
              style={{
                width: 'min(440px, 100%)',
                background: '#FFFFFF',
                borderRadius: '10px',
                border: '1px solid #D8E4EA',
                boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
                padding: '1.35rem',
              }}
            >
              <h3
                id="kpi-unlock-title"
                style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
              >
                {pendingUnlock.title || 'Buka Kunci Submission KPI'}
              </h3>
              <p style={{ margin: '0 0 0.85rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
                {pendingUnlock.message || `Buka kembali submission yang sudah dikunci untuk ${pendingUnlock.email}?`}
              </p>
              {error && (
                <div
                  role="alert"
                  style={{
                    marginBottom: '0.85rem',
                    padding: '0.6rem 0.75rem',
                    borderRadius: '6px',
                    background: '#FEF2F2',
                    border: '1px solid #FCA5A5',
                    color: '#7F1D1D',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                  }}
                >
                  {error}
                </div>
              )}
              {(pendingUnlock.isUnapprove || pendingUnlock.isPeriodUnapprove) && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '1rem', fontSize: '0.76rem', fontWeight: 700, color: '#072534' }}>
                  {pendingUnlock.isPeriodUnapprove ? 'Catatan Pembatalan Pengesahan Rekapitulasi Periode' : 'Catatan Perbaikan untuk Unit'}
                  <textarea
                    name="unlock_unit_note"
                    className="ent-textarea"
                    rows={3}
                    value={pendingUnlock.nextNote || ''}
                    onChange={(e) => setPendingUnlock((prev) => ({ ...prev, nextNote: e.target.value }))}
                    placeholder={pendingUnlock.isPeriodUnapprove
                      ? 'Tuliskan alasan pembatalan pengesahan rekapitulasi periode...'
                      : 'Jelaskan berkas bukti yang perlu diperbaiki...'}
                  />
                </label>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ent-btn"
                  style={{ minHeight: '44px' }}
                  disabled={savingTransition}
                  onClick={() => setPendingUnlock(null)}
                >
                  <X size={14} /> Batal
                </button>
                <button
                  type="button"
                  className="ent-btn ent-btn-primary"
                  disabled={savingTransition}
                  style={{
                    minHeight: '44px',
                    ...(pendingUnlock.danger ? { background: '#991B1B', borderColor: '#991B1B', color: '#FFFFFF' } : null),
                  }}
                  onClick={async () => {
                    const target = pendingUnlock;
                    const ok = await runTransactionalWorkflowAction(
                      () => {
                        if (target.isPeriodUnapprove) {
                          setRenbangFinalValidation(target.formId, false, currentUser, {
                            note: String(target.nextNote || '').trim() || 'Status pengesahan rekapitulasi periode dibatalkan oleh Admin',
                          });
                          return;
                        }
                        if (target.pendingEdits) {
                          saveUnitKpiByAdmin(target.formId, target.email, currentUser, {
                            values: target.pendingEdits.values,
                            notes: target.pendingEdits.notes,
                            deferEmailDispatch: true,
                          });
                        }
                        if (target.isUnapprove) {
                          unapproveUnitKpi(target.formId, target.email, target.nextNote, currentUser, { deferEmailDispatch: true });
                        } else {
                          reviewUnitKpi(target.formId, target.email, target.status, target.nextNote, currentUser, { deferEmailDispatch: true });
                        }
                        setAdminUnitEdits(null);
                      },
                      target.isPeriodUnapprove
                        ? 'Status pengesahan rekapitulasi periode berhasil dibatalkan dan disimpan ke server pusat.'
                        : target.isUnapprove
                          ? `Pengesahan unit ${target.email} berhasil dibatalkan di server pusat dan ditarik dari SPI.`
                          : `Status unit ${target.email} berhasil tersimpan permanen sebagai ${labels[target.status] || target.status}.`,
                      {
                        verifyCommitted: (wf) => {
                          if (target.isPeriodUnapprove) {
                            return Boolean(wf?.forms?.find((f) => f.id === target.formId)?.renbangExplicitlyLocked);
                          }
                          const expectedStatus = target.isUnapprove ? 'NEEDS_REVISION' : target.status;
                          return readUnitSubmission(target.formId, target.email, wf)?.status === expectedStatus;
                        },
                      },
                    );
                    if (ok) {
                      setPendingUnlock(null);
                      setNote('');
                      setComplete(false);
                    }
                  }}
                >
                  {(pendingUnlock.isUnapprove || pendingUnlock.isPeriodUnapprove) ? <Undo2 size={14} /> : pendingUnlock.danger ? <X size={14} /> : <Check size={14} />}
                  <span>{savingTransition ? 'Menyimpan ke Server...' : (pendingUnlock.confirmLabel || 'Ya, Lanjutkan')}</span>
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(unlockDialog, document.body) : unlockDialog;
      })()}

      {pendingResetUnit && (() => {
        const resetDialog = (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kpi-reset-unit-title"
            data-top-modal="true"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 10025,
              background: 'rgba(7, 37, 52, 0.58)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPendingResetUnit(null);
            }}
          >
            <div
              style={{
                width: 'min(440px, 100%)',
                background: '#FFFFFF',
                borderRadius: '10px',
                border: '1px solid #64748B',
                boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
                padding: '1.35rem',
              }}
            >
              <h3
                id="kpi-reset-unit-title"
                style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
              >
                Reset Data Unit ke Semula
              </h3>
              <p style={{ margin: '0 0 1.15rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
                Hapus dan reset seluruh data isian serta draf milik <strong>{pendingResetUnit.unitDisplayName}</strong> ({pendingResetUnit.email}) kembali ke Belum Diisi (0,00)?
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={() => setPendingResetUnit(null)}>
                  <X size={14} /> Batal
                </button>
                <button
                  type="button"
                  className="ent-btn"
                  style={{ minHeight: '44px', borderColor: '#DC2626', background: '#DC2626', color: '#FFFFFF' }}
                  onClick={() => {
                    const target = pendingResetUnit;
                    setPendingResetUnit(null);
                    mutate(() => {
                      resetUnitKpiByAdmin(target.formId, target.email, currentUser);
                      setSavedNotice(`Data unit ${target.unitDisplayName} (${target.email}) telah direset ke kondisi awal.`);
                      updateSelected(null);
                    });
                  }}
                >
                  <Trash2 size={14} /> Ya, Reset Data Unit
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(resetDialog, document.body) : resetDialog;
      })()}

      {pendingResetPeriod && (() => {
        const isConfirmValid = resetPeriodConfirmText.trim().toUpperCase() === 'RESET';
        const periodResetDialog = (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kpi-reset-period-title"
            data-top-modal="true"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !resetPeriodBusy) {
                setPendingResetPeriod(null);
                setResetPeriodConfirmText('');
                setResetPeriodError('');
              }
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !resetPeriodBusy) {
                setPendingResetPeriod(null);
                setResetPeriodConfirmText('');
                setResetPeriodError('');
              }
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 10030,
              background: 'rgba(7, 37, 52, 0.62)',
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
                <AlertTriangle size={19} />
                <h3
                  id="kpi-reset-period-title"
                  style={{ margin: 0, fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
                >
                  Konfirmasi Reset Data Periode
                </h3>
              </div>

              <p style={{ margin: 0, fontSize: '0.83rem', lineHeight: 1.55, color: '#334155' }}>
                Anda akan membersihkan seluruh data operasional untuk{' '}
                <strong>{pendingResetPeriod.periodLabel}</strong> ({pendingResetPeriod.formId}).
              </p>

              <div style={{ padding: '0.75rem 0.9rem', borderRadius: '8px', background: '#FEF2F2', border: '1px solid #FCA5A5', fontSize: '0.76rem', color: '#7F1D1D', lineHeight: 1.5 }}>
                <strong>Data yang dibersihkan permanen:</strong> seluruh pengajuan unit, status pengesahan/kunci final, draf, bukti unggahan beserta berkas server, catatan revisi, override Admin, serta status dan catatan pemeriksaan SPI pada periode ini.
              </div>

              <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: '#F7FAFB', border: '1px solid #CBD5E1', fontSize: '0.75rem', color: '#334155', lineHeight: 1.5 }}>
                <strong>Tetap dipertahankan:</strong> definisi periode, templat indikator dan rumus Excel, daftar akun pengguna, konfigurasi sistem, serta riwayat Audit Trail.
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.77rem', fontWeight: 700, color: '#072534' }}>
                <span>Ketik <code>RESET</code> untuk mengonfirmasi:</span>
                <input
                  type="text"
                  name="inbox_reset_period_confirm"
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

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                <button
                  type="button"
                  className="ent-btn"
                  disabled={resetPeriodBusy}
                  style={{ minHeight: '44px' }}
                  onClick={() => {
                    setPendingResetPeriod(null);
                    setResetPeriodConfirmText('');
                    setResetPeriodError('');
                  }}
                >
                  <X size={14} /> Batal
                </button>
                <button
                  type="button"
                  className="ent-btn"
                  disabled={!isConfirmValid || resetPeriodBusy}
                  style={{
                    minHeight: '44px',
                    borderColor: '#B91C1C',
                    background: !isConfirmValid || resetPeriodBusy ? '#FCA5A5' : '#B91C1C',
                    color: '#FFFFFF',
                    cursor: !isConfirmValid || resetPeriodBusy ? 'not-allowed' : 'pointer',
                  }}
                  onClick={async () => {
                    if (!isConfirmValid || resetPeriodBusy) return;
                    const target = pendingResetPeriod;
                    setResetPeriodBusy(true);
                    setResetPeriodError('');
                    try {
                      if (getAccessToken()) {
                        const res = await resetPeriodDataViaBackend({
                          formId: target.formId,
                          period: target.period,
                          confirmText: resetPeriodConfirmText.trim(),
                        });
                        if (!res?.ok) {
                          throw new Error(res?.error || 'Gagal mereset data periode di server.');
                        }
                        const s = res.summary || {};
                        setSavedNotice(
                          `Data ${target.periodLabel} berhasil direset di server (${s.removedSubmissions || 0} pengajuan, ${s.removedDrafts || 0} draf, ${s.removedEvidences || 0} bukti, ${s.removedSpiRecords || 0} audit SPI dibersihkan).`,
                        );
                      } else {
                        resetAllFormKpiData(target.formId, currentUser);
                        setSavedNotice(`Data ${target.periodLabel} berhasil direset ke kondisi awal.`);
                      }
                      setState(readKpiWorkflow());
                      setAuditTick((t) => t + 1);
                      updateSelected(null);
                      setPendingResetPeriod(null);
                      setResetPeriodConfirmText('');
                    } catch (err) {
                      setResetPeriodError(err?.message || 'Gagal mereset data periode.');
                    } finally {
                      setResetPeriodBusy(false);
                    }
                  }}
                >
                  <RotateCcw size={14} />
                  <span>{resetPeriodBusy ? 'Mereset di Server...' : 'Ya, Reset Data Periode'}</span>
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(periodResetDialog, document.body) : periodResetDialog;
      })()}
    </div>
  );
}
