import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  RotateCcw, FileSpreadsheet, Printer, SlidersHorizontal, Send, LockKeyhole,
  CheckCircle2, AlertTriangle, Clock3, History, RefreshCcw, ShieldCheck, Layers, Users,
  Upload, Link2, Eye, Trash2, X, ExternalLink, FileText, Image as ImageIcon, Download,
  MessageSquareWarning, MailCheck, Save, PenLine, XCircle
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import {
  prefersReducedMotion,
  resolveScrollContainer,
  runArchitecturalMotion,
  smoothScrollTo,
} from '../../../lib/smoothScroll';
import { useAuth } from '../../auth/hooks/useAuth';
import {
  getUnitKpiForm,
  getFormForPeriod,
  listKpiPeriodsWithStatus,
  readUnitSubmission,
  readUnitDraft,
  saveUnitKpiDraft,
  clearUnitKpiDraft,
  resetAllFormKpiData,
  subscribeKpiWorkflow,
  submitUnitKpi,
  readUnitEvidence,
  addUnitEvidence,
  addUnitEvidenceByAdmin,
  updateUnitEvidenceByAdmin,
  reviewUnitEvidence,
  removeUnitEvidence,
  removeUnitEvidenceByAdmin,
  ensureDefaultKpiDistribution,
  readIntegratedKpiBoard,
  readKpiWorkflow,
  saveAdminKpiOverride,
  saveUnitKpiByAdmin,
  saveKpiRevisionComment,
  buildValidKpiPdfDataUrl,
  ensureValidPdfDataUrl,
  formatPeriodDisplayName,
} from '../kpiWorkflowStore';
import { describeKpiFormula } from '../formulaEngine';

import {
  formatIndonesianNumber,
  computeKpiItem, subscribeKpiConfig, readPublishedKpiConfig, normalizeKpiSections,
  canUserEditKpiItem, getUserPicCodes, formatPicDisplay, normalizePicCodes, readKpiValidationRules, createId,
  getKpiAchievementMeta, resolveItemPicRoles, isUserCoPicOnKpiItem, clampInstitutionTotalScore, computeKpiMaxPositiveScore,
  buildKpiCellDirectory, computeKpiExcelRowMap, formatPresetExcelFormula, toExcelFormulaExpr,
  DEFAULT_KPI_COLUMN_HEADERS, normalizeKpiTableConfig,
} from '../kpiSchema';
import { readScopedJson } from '../../../lib/scopedStorage';
import {
  downloadKpiExcelViaBackend,
  downloadKpiPdfViaBackend,
  verifyEvidenceLinkLocally,
  verifyEvidenceLinkViaBackend,
} from '../../../lib/reportClient';
import {
  uploadEvidenceFileToServer,
  resolveProtectedEvidenceBlobUrl,
  downloadProtectedEvidenceFile,
  hasEvidenceBinary,
  isServerStoredEvidence,
  validateEvidenceFileSelection,
} from '../../../lib/evidenceClient';
import { flushPendingStorePushNow, getAccessToken } from '../../../lib/realtimeSync';

gsap.registerPlugin(ScrollTrigger);

import { KPI_SECTIONS_CONFIG } from '../kpiTemplateConfig';

const DEFAULT_PIC_BY_ITEM_ID = new Map(
  KPI_SECTIONS_CONFIG.flatMap((sec) =>
    sec.items.map((item) => [item.id, { pics: item.pics || [], picDisplay: item.picDisplay || '' }]),
  ),
);

function hydrateSectionsWithDefaultPics(sections) {
  return (sections || []).map((sec) => ({
    ...sec,
    items: (sec.items || []).map((item) => {
      const existing = normalizePicCodes(item.pics ?? item.picDisplay ?? []);
      if (existing.length > 0 || item.picClearedByAdmin) {
        return {
          ...item,
          pics: existing,
          picDisplay: formatPicDisplay(existing, item.picDisplay),
        };
      }
      const fallback = DEFAULT_PIC_BY_ITEM_ID.get(item.id);
      if (!fallback) return item;
      const fallbackCodes = normalizePicCodes(fallback.pics);
      return {
        ...item,
        pics: fallbackCodes,
        picDisplay: formatPicDisplay(fallbackCodes, fallback.picDisplay),
      };
    }),
  }));
}

const getGovernedKpiSections = () => {
  const saved = readPublishedKpiConfig();
  const base = Array.isArray(saved?.sections) && saved.sections.length ? saved.sections : KPI_SECTIONS_CONFIG;
  return normalizeKpiSections(hydrateSectionsWithDefaultPics(base));
};

const STORAGE_KEY = 'performa_kpi_bagian_abcd_v5';
const NOTES_STORAGE_KEY = 'performa_kpi_notes_v1';
const LOCAL_EVIDENCE_STORAGE_KEY = 'performa_kpi_local_evidence_v1';
const WORKFLOW_KEY = 'performa_kpi_workflow_v1';

const WORKFLOW_STATUS = {
  NOT_STARTED: 'NOT_STARTED',
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  NEEDS_REVISION: 'NEEDS_REVISION',
  APPROVED: 'APPROVED',
  LOCKED: 'LOCKED',
  OVERDUE: 'OVERDUE',
};

const WORKFLOW_LABELS = {
  [WORKFLOW_STATUS.NOT_STARTED]: 'Belum Diisi',
  [WORKFLOW_STATUS.DRAFT]: 'Sedang Dikerjakan',
  [WORKFLOW_STATUS.SUBMITTED]: 'Menunggu Review Admin',
  [WORKFLOW_STATUS.NEEDS_REVISION]: 'Perlu Revisi',
  [WORKFLOW_STATUS.APPROVED]: 'Disahkan Admin',
  [WORKFLOW_STATUS.LOCKED]: 'Dikunci Final',
  [WORKFLOW_STATUS.OVERDUE]: 'Terlambat',
};

const EVIDENCE_STATUS_META = {
  VERIFIED: { label: 'Terverifikasi', bg: '#F0FDF4', border: '#86EFAC', color: '#14532D' },
  NEEDS_REVISION: { label: 'Perlu Revisi', bg: '#FFFBEB', border: '#F59E0B', color: '#92400E' },
  REJECTED: { label: 'Ditolak', bg: '#FEF2F2', border: '#FCA5A5', color: '#7F1D1D' },
  PENDING: { label: 'Menunggu Verifikasi', bg: '#EDF3F6', border: '#94B8C7', color: '#094E68' },
};

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function KPIDataEntrySheet(props) {
  const { currentUser } = useAuth();
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeKpiWorkflow(() => setRevision((value) => value + 1)), []);

  const urlPeriod = useMemo(() => {
    if (typeof window === 'undefined') return null;
    try {
      return new URLSearchParams(window.location.search).get('period');
    } catch {
      return null;
    }
  }, []);
  const requestedPeriod = props.period || urlPeriod || null;

  const shouldEnsureDefault = props.persist !== false
    && !props.sectionsOverride
    && Boolean(currentUser)
    && (currentUser.role === 'kpi_only' || currentUser.role === 'dual' || currentUser.role === 'superadmin_prp' || currentUser.role === 'spi');

  useEffect(() => {
    if (!shouldEnsureDefault) return;
    ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG, requestedPeriod || '2026', { silent: true });
  }, [shouldEnsureDefault, requestedPeriod]);

  const workflowState = useMemo(() => {
    void revision;
    if (shouldEnsureDefault) {
      const current = readKpiWorkflow();
      if (!current.forms.length) {
        ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG, '2026', { silent: true });
      }
    }
    return readKpiWorkflow();
  }, [revision, shouldEnsureDefault]);

  const isSelfInputSpi = Boolean(props.spiSelfInputMode) && currentUser?.role === 'spi';
  const isUnit = (currentUser?.role === 'kpi_only' || currentUser?.role === 'dual' || isSelfInputSpi) && !props.sectionsOverride;
  const isSpiMode = currentUser?.role === 'spi' && !isSelfInputSpi;
  const isAdminPrp = currentUser?.role === 'superadmin_prp';

  const adminFormId = props.adminUnitContext?.formId;
  const activeForm = useMemo(() => {
    if (adminFormId) {
      return workflowState.forms.find((f) => f.id === adminFormId) || workflowState.forms[workflowState.forms.length - 1] || null;
    }
    if (isUnit) {
      return getUnitKpiForm(currentUser?.email, workflowState, requestedPeriod, {
        fallbackToLatest: !requestedPeriod,
      });
    }
    if (requestedPeriod) {
      return getFormForPeriod(requestedPeriod, workflowState, { fallbackToLatest: false });
    }
    return workflowState.forms[workflowState.forms.length - 1] || null;
  }, [adminFormId, isUnit, currentUser?.email, workflowState, requestedPeriod]);

  const periodStatusMeta = useMemo(() => {
    void revision;
    if (props.periodStatusOverride) {
      return props.periodStatusOverride;
    }
    const allPeriods = listKpiPeriodsWithStatus(workflowState);
    const targetYr = requestedPeriod || activeForm?.period || '2026';
    const targetLower = String(targetYr).trim().toLowerCase();
    const ym = String(targetYr).match(/\b(20\d{2})\b/);
    const yearKey = ym ? ym[1] : String(targetYr);
    const matched = allPeriods.find((p) => (
      String(p.id || '').trim().toLowerCase() === targetLower
      || String(p.year || '').trim().toLowerCase() === targetLower
      || String(p.label || '').trim().toLowerCase() === targetLower
      || String(p.year) === yearKey
    ));
    if (matched) return matched;
    if (allPeriods.length > 0 && requestedPeriod) {
      return {
        year: yearKey,
        label: `Periode ${targetYr}`,
        status: 'Archived',
        inputOpen: false,
        isLocked: true,
        lockReason: 'Periode sudah dihapus atau tidak terdaftar',
      };
    }
    return allPeriods.find((p) => p.status === 'Active') || {
      year: yearKey,
      label: `Periode Evaluasi ${yearKey}`,
      status: 'Archived',
      inputOpen: false,
      isLocked: true,
      lockReason: 'Tidak ada periode aktif saat ini',
    };
  }, [workflowState, requestedPeriod, activeForm?.period, revision, props.periodStatusOverride]);

  const resolvedSectionsOverride = useMemo(() => {
    void revision;
    if (props.sectionsOverride) return props.sectionsOverride;
    if (activeForm?.sections?.length) {
      const isCurrentYearForm = !requestedPeriod || String(activeForm.period || '').includes(String(requestedPeriod));
      if (!isCurrentYearForm) {
        return hydrateSectionsWithDefaultPics(activeForm.sections);
      }
      const published = readPublishedKpiConfig();
      const periodMatchesPublished = !published?.period || String(published.period).trim() === String(activeForm.period || '').trim();
      if (published?.sections?.length && periodMatchesPublished) {
        const pubTime = Date.parse(published.publishedAt || '') || 0;
        const formTime = Date.parse(activeForm?.syncedAt || activeForm?.updatedAt || activeForm?.sentAt || '') || 0;
        if (pubTime > formTime) {
          return hydrateSectionsWithDefaultPics(published.sections);
        }
      }
      return hydrateSectionsWithDefaultPics(activeForm.sections);
    }
    return props.sectionsOverride;
  }, [activeForm, props.sectionsOverride, requestedPeriod, revision]);

  const resolvedTableConfig = useMemo(() => {
    void revision;
    if (props.tableConfigOverride) return normalizeKpiTableConfig(props.tableConfigOverride);
    if (activeForm?.tableConfig) return normalizeKpiTableConfig(activeForm.tableConfig);
    const published = readPublishedKpiConfig();
    const periodMatchesPublished = !published?.period || !activeForm?.period || String(published.period).trim() === String(activeForm.period).trim();
    if (published?.tableConfig && periodMatchesPublished) {
      return normalizeKpiTableConfig(published.tableConfig);
    }
    return normalizeKpiTableConfig(null);
  }, [props.tableConfigOverride, activeForm?.tableConfig, activeForm?.period, revision]);

  const hasMissingRequestedPeriodTable = Boolean(
    !activeForm
    && !props.sectionsOverride
    && (isUnit || requestedPeriod),
  );
  if (hasMissingRequestedPeriodTable) {
    const isArchivedPeriod = periodStatusMeta?.status === 'Archived';
    return (
      <div
        role="status"
        className="gov-placeholder"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '0.75rem',
          padding: '2rem 1.25rem',
          background: '#FFFBEB',
          border: '1px solid #F59E0B',
          borderRadius: '8px',
          color: '#78350F',
        }}
      >
        <strong style={{ fontSize: '0.92rem' }}>
          {requestedPeriod
            ? (isArchivedPeriod
                ? `Tidak Ada Tabel Historis (Arsip Terkunci): ${periodStatusMeta.label}`
                : `Formulir KPI Belum Didistribusikan: ${periodStatusMeta.label}`)
            : 'Formulir KPI Aktif Belum Tersedia'}
        </strong>
        <span style={{ fontSize: '0.82rem', maxWidth: '600px', textAlign: 'center', lineHeight: 1.55 }}>
          {requestedPeriod
            ? (isArchivedPeriod
                ? `Arsip periode ${periodStatusMeta.label} tidak memiliki rekaman struktur tabel KPI tersendiri sehingga sistem tidak menampilkan struktur periode aktif. Pilih periode aktif pada pemilih periode untuk melihat atau mengisi capaian berjalan.`
                : `Periode ${periodStatusMeta.label} belum memiliki rekaman tabel KPI tersinkronisasi dari Admin. Muat ulang halaman atau hubungi Admin untuk memastikan distribusi formulir sudah aktif.`)
            : 'Belum ada formulir KPI aktif untuk akun unit ini. Hubungi Admin untuk mendistribusikan formulir periode berjalan.'}
        </span>
      </div>
    );
  }

  const record = isUnit && activeForm ? readUnitSubmission(activeForm.id, currentUser.email, workflowState) : null;
  const unitDraft = isUnit && activeForm ? readUnitDraft(activeForm.id, currentUser.email, workflowState) : null;
  const integratedBoard = props.integratedBoardOverride || (activeForm && (props.persist !== false || props.adminUnitContext?.formId)
    ? readIntegratedKpiBoard(activeForm.id, workflowState)
    : null);

  const effectiveReadOnly = Boolean(props.readOnly) || isSpiMode || (isUnit && periodStatusMeta.isLocked);

  return (
    <KPIEntryContent
      key={isUnit
        ? `${activeForm.id}:${currentUser.email}:${record?.status || 'DRAFT'}:${activeForm?.resetAt || ''}`
        : `sheet:${activeForm?.id || 'default'}:${Boolean(props.sectionsOverride)}:${activeForm?.resetAt || ''}`}
      {...props}
      spiSelfInputMode={isSelfInputSpi}
      readOnly={effectiveReadOnly}
      sectionsOverride={resolvedSectionsOverride}
      tableConfigOverride={resolvedTableConfig}
      unitForm={isUnit ? activeForm : null}
      activeForm={activeForm}
      periodStatusMeta={periodStatusMeta}
      isSpiMode={isSpiMode}
      isAdminPrp={isAdminPrp}
      unitUser={currentUser}
      submission={record}
      unitDraft={unitDraft}
      integratedBoard={integratedBoard}
      workflowRevision={revision}
    />
  );
}

export function EvidencePreviewModal({ evidence, onClose, adminActions = null, spiActions = null }) {
  const modalBoxRef = useRef(null);
  const evidenceSyncKey = evidence
    ? `${evidence.id || ''}:${evidence.status || ''}:${evidence.label || ''}:${evidence.url || ''}:${evidence.fileName || ''}:${evidence.fileId || ''}`
    : '';
  const [prevSyncKey, setPrevSyncKey] = useState(evidenceSyncKey);
  const [noteText, setNoteText] = useState(evidence?.note || '');
  const [actionError, setActionError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editLabel, setEditLabel] = useState(evidence?.label || '');
  const [editKind, setEditKind] = useState(evidence?.kind || 'link');
  const [editUrl, setEditUrl] = useState(evidence?.url || '');
  const [editDesc, setEditDesc] = useState(evidence?.description || '');
  const [replacementFile, setReplacementFile] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [linkProbeResult, setLinkProbeResult] = useState(null);
  const [linkProbing, setLinkProbing] = useState(false);
  const [serverPreviewState, setServerPreviewState] = useState({ key: '', url: '', error: '' });

  if (evidenceSyncKey !== prevSyncKey) {
    setPrevSyncKey(evidenceSyncKey);
    setNoteText(evidence?.note || '');
    setActionError('');
    setEditOpen(false);
    setEditLabel(evidence?.label || '');
    setEditKind(evidence?.kind || 'link');
    setEditUrl(evidence?.url || '');
    setEditDesc(evidence?.description || '');
    setReplacementFile(null);
    setSavingEdit(false);
    setLinkProbeResult(null);
    setLinkProbing(false);
  }

  const isServerFile = isServerStoredEvidence(evidence);
  const rawInlineData = String(evidence?.dataUrl || '').trim();
  const isPdfEvidence = Boolean(
    evidence
    && (evidence.mimeType === 'application/pdf'
      || /\.pdf$/i.test(evidence.fileName || '')
      || /^data:application\/pdf;base64,/i.test(rawInlineData)),
  );
  const needsProtectedBlob = Boolean(evidence && (isServerFile || (isPdfEvidence && Boolean(rawInlineData))));
  const serverPreviewUrl = serverPreviewState.key === evidenceSyncKey ? serverPreviewState.url : '';
  const previewLoadError = serverPreviewState.key === evidenceSyncKey ? serverPreviewState.error : '';
  const previewLoading = Boolean(evidence && needsProtectedBlob && serverPreviewState.key !== evidenceSyncKey);

  useEffect(() => {
    if (!evidence || !needsProtectedBlob) return undefined;
    const controller = new AbortController();
    let revokeFn = null;
    let active = true;
    const normalizedEv = isPdfEvidence && !isServerFile && rawInlineData
      ? {
          ...evidence,
          dataUrl: ensureValidPdfDataUrl(
            rawInlineData,
            [evidence.label, evidence.fileName ? `(${evidence.fileName})` : ''].filter(Boolean).join(' '),
          ),
        }
      : evidence;
    resolveProtectedEvidenceBlobUrl(normalizedEv, controller.signal)
      .then((res) => {
        if (!active) {
          res.revoke?.();
          return;
        }
        revokeFn = res.revoke;
        setServerPreviewState({ key: evidenceSyncKey, url: res.url || '', error: '' });
      })
      .catch((err) => {
        if (!active) return;
        setServerPreviewState({
          key: evidenceSyncKey,
          url: '',
          error: err?.name === 'AbortError'
            ? 'Pratinjau dokumen dibatalkan atau melebihi batas waktu muat. Silakan coba lagi atau gunakan Unduh Berkas.'
            : (err?.message || 'Gagal memuat pratinjau berkas dari server.'),
        });
      });
    return () => {
      active = false;
      controller.abort();
      if (revokeFn) revokeFn();
    };
  }, [evidence, needsProtectedBlob, isServerFile, isPdfEvidence, rawInlineData, evidenceSyncKey]);

  useEffect(() => {
    if (!evidence) return undefined;
    modalBoxRef.current?.focus({ preventScroll: true });
    const refocusTimer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.activeElement?.tagName === 'IFRAME') {
        modalBoxRef.current?.focus({ preventScroll: true });
      }
    }, 80);
    const handleKey = (event) => {
      if (event.key === 'Escape' || event.keyCode === 27) {
        if (typeof document !== 'undefined' && document.querySelector('[data-confirm-modal="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => {
      window.clearTimeout(refocusTimer);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [evidence, onClose]);

  if (!evidence) return null;
  const isPdf = isPdfEvidence;
  const isImage = /^image\/(png|jpeg|jpg|webp)$/i.test(evidence.mimeType || '')
    || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(rawInlineData)
    || /\.(png|jpe?g|webp)$/i.test(evidence.fileName || '');
  const effectiveDataUrl = needsProtectedBlob ? serverPreviewUrl : rawInlineData;
  const isSafeBlobPreview = typeof effectiveDataUrl === 'string' && effectiveDataUrl.startsWith('blob:');
  const safeImageSrc = isSafeBlobPreview || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(effectiveDataUrl || '')
    ? effectiveDataUrl
    : '';
  const safePdfIframeSrc = isSafeBlobPreview ? effectiveDataUrl : '';
  const canDownloadFile = (evidence.kind === 'file' || hasEvidenceBinary(evidence)) && hasEvidenceBinary(evidence);
  const statusInfo = EVIDENCE_STATUS_META[evidence.status] || EVIDENCE_STATUS_META.PENDING;
  const modalBtnBaseStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.4rem',
    minHeight: '44px',
    padding: '0 0.85rem',
    borderRadius: '6px',
    border: '1px solid #B8CAD4',
    background: '#FFFFFF',
    color: '#072534',
    fontSize: '0.78rem',
    fontWeight: 700,
    cursor: 'pointer',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
  };
  const modalBtnPrimaryStyle = {
    ...modalBtnBaseStyle,
    background: '#094E68',
    borderColor: '#094E68',
    color: '#FFFFFF',
  };

  const handlePickReplacementFile = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setActionError('');
    const check = validateEvidenceFileSelection(file);
    if (!check.valid) {
      setReplacementFile(null);
      setActionError(check.error);
      event.target.value = '';
      return;
    }
    setReplacementFile({
      fileName: file.name,
      mimeType: check.mimeType,
      fileSize: file.size,
      rawFile: file,
      dataUrl: '',
    });
  };

  const runAdminDecision = (status) => {
    setActionError('');
    try {
      adminActions?.onReview?.(evidence, status, noteText);
    } catch (err) {
      setActionError(err.message || 'Gagal memproses tinjauan bukti.');
    }
  };

  const handleSaveEdit = async () => {
    setActionError('');
    if (editKind === 'link') {
      const linkCheck = verifyEvidenceLinkLocally(editUrl.trim(), 'link');
      if (!linkCheck.valid) {
        setActionError(linkCheck.reason || 'Format tautan bukti tidak valid. Gunakan tautan HTTPS resmi atau tautan Google Drive yang lengkap.');
        return;
      }
    }
    setSavingEdit(true);
    try {
      await adminActions?.onUpdate?.(evidence, {
        label: editLabel.trim(),
        kind: editKind,
        url: editKind === 'link' ? editUrl.trim() : '',
        description: editDesc.trim(),
        ...(editKind === 'file' && replacementFile ? replacementFile : {}),
      });
      setEditOpen(false);
    } catch (err) {
      setActionError(err.message || 'Gagal menyimpan perubahan bukti.');
    } finally {
      setSavingEdit(false);
    }
  };

  const dialogNode = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Pratinjau bukti ${evidence.indicatorLabel ? `[${evidence.indicatorLabel}] ` : ''}${evidence.label}`}
      data-top-modal="true"
      data-lenis-prevent
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1450,
        background: 'rgba(6, 44, 61, 0.62)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 'max(0.65rem, env(safe-area-inset-top, 0px))',
        paddingRight: 'max(0.65rem, env(safe-area-inset-right, 0px))',
        paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom, 0px))',
        paddingLeft: 'max(0.65rem, env(safe-area-inset-left, 0px))',
      }}
    >
      <div
        ref={modalBoxRef}
        tabIndex={-1}
        style={{
          width: 'min(960px, 100%)',
          maxHeight: 'calc(100dvh - 1.3rem - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
          background: '#FFFFFF',
          border: '1px solid #B8CAD4',
          borderRadius: '8px',
          boxShadow: '0 24px 48px rgba(7, 37, 52, 0.28)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          outline: 'none',
        }}
      >
        <div
          style={{
            padding: '0.95rem 1.25rem',
            background: '#F7FAFB',
            borderBottom: '1px solid #D8E4EA',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.68rem', fontWeight: 700, color: '#094E68', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Pratinjau Dokumen Bukti Capaian · {evidence.indicatorLabel || evidence.indicatorId} · Tekan Esc untuk menutup
            </div>
            <h4 style={{ margin: '0.15rem 0 0', fontSize: '0.96rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
              {evidence.label}
            </h4>
            <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: '0.1rem' }}>
              {evidence.fileName ? `${evidence.fileName} (${formatFileSize(evidence.fileSize)})` : evidence.url}
              {evidence.ownerUnit ? ` · Diunggah oleh ${evidence.ownerUnit}` : ''}
            </div>
            {evidence.folderPath && (
              <div style={{ fontSize: '0.66rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', marginTop: '0.18rem' }}>
                Folder Privat: uploads/{evidence.folderPath} {evidence.sha256 ? `· SHA-256 ${evidence.sha256.slice(0, 12)}` : ''}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: '0.74rem',
                fontWeight: 800,
                color: statusInfo.color,
              }}
            >
              Status: {statusInfo.label}
            </span>
            {isPdf && effectiveDataUrl && (
              <a
                href={effectiveDataUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="clean-btn"
                style={modalBtnBaseStyle}
              >
                <ExternalLink size={14} />
                <span>Buka di Tab Baru</span>
              </a>
            )}
            {canDownloadFile && (
              <button
                type="button"
                className="clean-btn clean-btn-primary"
                style={modalBtnPrimaryStyle}
                onClick={() => {
                  setActionError('');
                  downloadProtectedEvidenceFile(evidence).catch((err) => {
                    setActionError(err?.message || 'Gagal mengunduh berkas bukti.');
                  });
                }}
              >
                <Download size={14} />
                <span>Unduh Berkas</span>
              </button>
            )}
            {evidence.kind !== 'file' && evidence.url && (
              <a
                href={evidence.url}
                target="_blank"
                rel="noopener noreferrer"
                className="clean-btn clean-btn-primary"
                style={modalBtnPrimaryStyle}
              >
                <ExternalLink size={14} />
                <span>Buka Tautan</span>
              </a>
            )}
            <button type="button" className="clean-btn" style={modalBtnBaseStyle} onClick={onClose}>
              <X size={14} />
              <span>Tutup (Esc)</span>
            </button>
          </div>
        </div>

        <div style={{ padding: '1rem', overflowY: 'auto', background: '#EDF3F6', flex: 1, minHeight: '320px', display: 'grid', placeItems: 'center' }}>
          {previewLoading ? (
            <div style={{ padding: '1.5rem', background: '#FFFFFF', border: '1px solid #D8E4EA', borderRadius: '8px', textAlign: 'center', color: '#094E68', fontSize: '0.84rem', fontWeight: 700 }}>
              Memverifikasi integritas SHA-256 &amp; memuat berkas bukti dari penyimpanan privat server...
            </div>
          ) : previewLoadError ? (
            <div role="alert" style={{ padding: '1.25rem', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '8px', textAlign: 'center', color: '#7F1D1D', fontSize: '0.82rem', fontWeight: 700, maxWidth: '520px' }}>
              {previewLoadError}
            </div>
          ) : isImage && safeImageSrc ? (
            <img
              src={safeImageSrc}
              alt={evidence.label}
              style={{ maxWidth: '100%', maxHeight: '70dvh', borderRadius: '6px', border: '1px solid #D8E4EA', background: '#FFFFFF' }}
            />
          ) : isPdf && safePdfIframeSrc ? (
            <iframe
              title={`Dokumen PDF ${evidence.label}`}
              src={safePdfIframeSrc}
              tabIndex={-1}
              style={{ width: '100%', height: '68dvh', border: '1px solid #D8E4EA', borderRadius: '6px', background: '#FFFFFF' }}
            />
          ) : (
            <div style={{ padding: '1.5rem', background: '#FFFFFF', border: '1px solid #D8E4EA', borderRadius: '8px', textAlign: 'center', maxWidth: '520px', display: 'flex', flexDirection: 'column', gap: '0.75rem', alignItems: 'center' }}>
              {(() => {
                const localCheck = evidence.url ? verifyEvidenceLinkLocally(evidence.url, 'link', evidence.fileName || '') : null;
                const activeCheck = linkProbeResult || localCheck;
                return activeCheck ? (
                  <div
                    style={{
                      padding: '0.55rem 0.85rem',
                      borderRadius: '6px',
                      background: activeCheck.valid ? '#F0FDF4' : '#FEF2F2',
                      border: `1px solid ${activeCheck.valid ? '#86EFAC' : '#FCA5A5'}`,
                      color: activeCheck.valid ? '#14532D' : '#7F1D1D',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      width: '100%',
                    }}
                  >
                    <div>{activeCheck.provider || 'Tautan Eksternal'} · {activeCheck.valid ? 'Protokol HTTPS Terverifikasi' : activeCheck.reason}</div>
                    {linkProbeResult && (
                      <div style={{ fontSize: '0.7rem', marginTop: '0.2rem', fontWeight: 600 }}>
                        {linkProbeResult.reachable
                          ? `Server tujuan merespons aktif (HTTP ${linkProbeResult.httpStatus || 200}).`
                          : linkProbeResult.valid
                            ? `Tautan terverifikasi valid (${linkProbeResult.provider || 'HTTPS'}) dan siap dibuka langsung.`
                            : (linkProbeResult.reason || linkProbeResult.probeNote || 'Format tautan tidak valid.')}
                      </div>
                    )}
                  </div>
                ) : null;
              })()}
              <p style={{ margin: 0, fontSize: '0.82rem', color: '#334155', lineHeight: 1.5 }}>
                Bukti ini berupa tautan dokumen penyimpanan eksternal dan dapat diverifikasi atau dibuka langsung pada tab baru peramban.
              </p>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                {evidence.url && (
                  <button
                    type="button"
                    className="clean-btn"
                    style={{ minHeight: '44px' }}
                    disabled={linkProbing}
                    onClick={async () => {
                      setLinkProbing(true);
                      try {
                        const res = await verifyEvidenceLinkViaBackend(evidence.url, 'link', evidence.fileName || '');
                        setLinkProbeResult(res);
                      } finally {
                        setLinkProbing(false);
                      }
                    }}
                  >
                    <ShieldCheck size={14} />
                    <span>{linkProbing ? 'Memverifikasi...' : 'Verifikasi Tautan Eviden'}</span>
                  </button>
                )}
                {evidence.url && (
                  <a href={evidence.url} target="_blank" rel="noopener noreferrer" className="clean-btn clean-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
                    <ExternalLink size={14} />
                    <span>Buka {evidence.label}</span>
                  </a>
                )}
              </div>
            </div>
          )}
        </div>

        {spiActions && (
          <div style={{ padding: '0.9rem 1.25rem', background: '#F7FAFB', borderTop: '1px solid #D8E4EA', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            {actionError && (
              <div role="alert" style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.75rem', fontWeight: 700 }}>
                {actionError}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.55rem' }}>
              <div>
                <strong style={{ fontSize: '0.78rem', color: '#072534', fontFamily: 'Outfit, sans-serif', display: 'block' }}>
                  Status Pemeriksaan SPI · Indikator {spiActions.indicatorCode || evidence.indicatorId}
                </strong>
                <span style={{ fontSize: '0.72rem', color: '#475569' }}>
                  Status saat ini: <strong style={{ color: '#094E68' }}>{spiActions.currentStatusLabel || 'Belum Diperiksa'}</strong> (tidak mengubah nilai/status unit)
                </span>
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="clean-btn clean-btn-primary"
                  style={{ minHeight: '44px', background: '#14532D', borderColor: '#14532D' }}
                  disabled={Boolean(spiActions.saving)}
                  onClick={async () => {
                    setActionError('');
                    try {
                      await spiActions.onSetStatus('SESUAI_BUKTI');
                    } catch (err) {
                      setActionError(err?.message || 'Gagal memperbarui status pemeriksaan SPI.');
                    }
                  }}
                >
                  <CheckCircle2 size={14} />
                  <span>{spiActions.saving ? 'Menyimpan...' : 'Tandai Sesuai Bukti'}</span>
                </button>
                <button
                  type="button"
                  className="clean-btn"
                  style={{ minHeight: '44px', background: '#FFFBEB', borderColor: '#F59E0B', color: '#92400E' }}
                  disabled={Boolean(spiActions.saving)}
                  onClick={async () => {
                    setActionError('');
                    try {
                      await spiActions.onSetStatus('PERLU_KLARIFIKASI');
                    } catch (err) {
                      setActionError(err?.message || 'Gagal memperbarui status pemeriksaan SPI.');
                    }
                  }}
                >
                  <MessageSquareWarning size={14} />
                  <span>Perlu Klarifikasi</span>
                </button>
                <button
                  type="button"
                  className="clean-btn"
                  style={{ minHeight: '44px', background: '#FEF2F2', borderColor: '#FCA5A5', color: '#7F1D1D' }}
                  disabled={Boolean(spiActions.saving)}
                  onClick={async () => {
                    setActionError('');
                    try {
                      await spiActions.onSetStatus('TEMUAN_AUDIT');
                    } catch (err) {
                      setActionError(err?.message || 'Gagal memperbarui status pemeriksaan SPI.');
                    }
                  }}
                >
                  <AlertTriangle size={14} />
                  <span>Temuan Audit</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {adminActions && (
          <div style={{ padding: '0.95rem 1.25rem', background: '#FFFFFF', borderTop: '1px solid #D8E4EA', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {actionError && (
              <div role="alert" style={{ padding: '0.55rem 0.8rem', borderRadius: '6px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#7F1D1D', fontSize: '0.75rem', fontWeight: 600 }}>
                {actionError}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <strong style={{ fontSize: '0.78rem', color: '#072534', fontFamily: 'Outfit, sans-serif' }}>
                Tinjauan, Revisi &amp; Edit Gambar/Dokumen oleh Admin PRP
              </strong>
              {adminActions.onUpdate && (
                <button
                  type="button"
                  className="clean-btn"
                  style={{ minHeight: '44px', fontSize: '0.72rem' }}
                  onClick={() => setEditOpen((prev) => !prev)}
                >
                  <PenLine size={13} />
                  <span>{editOpen ? 'Tutup Form Edit Bukti' : 'Edit / Ganti Berkas Bukti'}</span>
                </button>
              )}
            </div>

            {editOpen ? (
              <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#F7FAFB', border: '1px solid #B8CAD4', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '0.5rem' }}>
                  <input
                    name="modal_ev_label"
                    type="text"
                    className="clean-row-text-input"
                    aria-label="Judul dokumen bukti"
                    placeholder="Judul dokumen bukti..."
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                  />
                  <select
                    name="modal_ev_kind"
                    className="clean-row-text-input"
                    aria-label="Jenis dokumen bukti"
                    value={editKind}
                    onChange={(e) => setEditKind(e.target.value)}
                  >
                    <option value="file">Berkas Gambar / PDF</option>
                    <option value="link">Tautan Penyimpanan</option>
                  </select>
                </div>
                {editKind === 'link' ? (
                  <input
                    name="modal_ev_url"
                    type="url"
                    className="clean-row-text-input"
                    aria-label="URL bukti baru"
                    placeholder="https://drive.google.com/..."
                    value={editUrl}
                    onChange={(e) => setEditUrl(e.target.value)}
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                    <input
                      name="modal_ev_file"
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                      aria-label="Ganti file gambar atau PDF bukti"
                      onChange={handlePickReplacementFile}
                      style={{ fontSize: '0.72rem', color: '#334155' }}
                    />
                    <span style={{ fontSize: '0.68rem', color: '#475569' }}>
                      {replacementFile
                        ? `Berkas pengganti siap: ${replacementFile.fileName} (${formatFileSize(replacementFile.fileSize)})`
                        : (evidence.fileName ? `Berkas saat ini: ${evidence.fileName}. Biarkan kosong jika tidak mengganti berkas.` : 'Pilih file PDF/PNG/JPG/WEBP maksimal 2 MB (gunakan Tautan Link untuk berkas > 2 MB).')}
                    </span>
                  </div>
                )}
                <input
                  name="modal_ev_desc"
                  type="text"
                  className="clean-row-text-input"
                  aria-label="Keterangan bukti"
                  placeholder="Keterangan singkat dokumen (opsional)..."
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                />
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button type="button" className="clean-btn clean-btn-primary" style={{ minHeight: '44px' }} disabled={savingEdit} onClick={handleSaveEdit}>
                    <Save size={13} />
                    <span>{savingEdit ? 'Mengunggah & Menyimpan...' : 'Simpan Perubahan Bukti'}</span>
                  </button>
                  <button type="button" className="clean-btn" style={{ minHeight: '44px' }} onClick={() => setEditOpen(false)}>
                    <X size={13} />
                    <span>Batal</span>
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <textarea
                  name="modal_ev_review_note"
                  rows={2}
                  className="clean-row-textarea"
                  aria-label="Catatan revisi atau verifikasi gambar bukti"
                  placeholder="Tulis catatan perbaikan gambar/dokumen bukti (wajib diisi saat Minta Revisi atau Tolak Bukti)..."
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                />
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="clean-btn clean-btn-primary"
                    style={{ minHeight: '44px', background: '#14532D', borderColor: '#14532D' }}
                    onClick={() => runAdminDecision('VERIFIED')}
                  >
                    <CheckCircle2 size={14} />
                    <span>Verifikasi Bukti</span>
                  </button>
                  <button
                    type="button"
                    className="clean-btn"
                    style={{ minHeight: '44px', background: '#FFFBEB', borderColor: '#F59E0B', color: '#92400E' }}
                    disabled={!noteText.trim()}
                    onClick={() => runAdminDecision('NEEDS_REVISION')}
                  >
                    <MessageSquareWarning size={14} />
                    <span>Minta Revisi Gambar/Bukti</span>
                  </button>
                  <button
                    type="button"
                    className="clean-btn"
                    style={{ minHeight: '44px', background: '#FEF2F2', borderColor: '#FCA5A5', color: '#7F1D1D' }}
                    disabled={!noteText.trim()}
                    onClick={() => runAdminDecision('REJECTED')}
                  >
                    <XCircle size={14} />
                    <span>Tolak Bukti</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(dialogNode, document.body) : dialogNode;
}

const REVISION_COLUMN_OPTIONS = [
  'Semua Kolom Baris',
  'Isian Capaian',
  'Bukti Capaian',
  'Keterangan Capaian',
];

function RowEvidenceAndNotesCell({
  sectionCode,
  item,
  canEditRow,
  isLocked,
  isUnitMode = false,
  isAdminPrp = false,
  isAdminUnitReview = false,
  ownEvidence,
  sharedEvidence,
  noteValue,
  isNoteDirty = false,
  sharedNoteValue,
  contributor,
  itemRevision = null,
  onNoteChange,
  onAddEvidence,
  onUpdateEvidence,
  onReviewEvidence,
  onRemoveEvidence,
  onPreviewEvidence,
  onSaveItemRevision,
  onFileRejectError,
}) {
  const [composerMode, setComposerMode] = useState(null);
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [savingEvidence, setSavingEvidence] = useState(false);
  const [rowError, setRowError] = useState('');
  const [lastRejectedFileError, setLastRejectedFileError] = useState('');
  const [revComposerOpen, setRevComposerOpen] = useState(false);
  const [revText, setRevText] = useState(itemRevision?.comment || '');
  const [revColumn, setRevColumn] = useState(itemRevision?.targetColumn || 'Semua Kolom Baris');
  const [activeEvPanel, setActiveEvPanel] = useState(null);
  const fileInputRef = useRef(null);
  const editEvFileRef = useRef(null);

  const visibleEvidence = useMemo(() => {
    const byId = new Map();
    (ownEvidence || []).forEach((ev) => byId.set(ev.id, { ...ev, isOwn: true }));
    if (!isUnitMode || canEditRow || item?.isCoPicRow) {
      (sharedEvidence || []).forEach((ev) => {
        if (!byId.has(ev.id)) byId.set(ev.id, { ...ev, isOwn: false });
      });
    }
    return [...byId.values()];
  }, [ownEvidence, sharedEvidence, isUnitMode, canEditRow, item?.isCoPicRow]);

  const handleFilePick = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setRowError('');
    setLastRejectedFileError('');
    const check = validateEvidenceFileSelection(file);
    if (!check.valid) {
      setSelectedFile(null);
      setRowError(check.error);
      setLastRejectedFileError(check.error);
      onFileRejectError?.(check.error);
      event.target.value = '';
      return;
    }
    setSelectedFile({
      fileName: file.name,
      mimeType: check.mimeType,
      fileSize: file.size,
      rawFile: file,
      dataUrl: '',
    });
    if (!label.trim()) {
      setLabel(file.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleSaveEvidence = async () => {
    if (composerMode === 'file' && !selectedFile) {
      const specificError = lastRejectedFileError || 'Pilih dokumen PDF atau gambar terlebih dahulu.';
      setRowError(specificError);
      if (lastRejectedFileError) onFileRejectError?.(lastRejectedFileError);
      return;
    }
    setRowError('');
    setLastRejectedFileError('');
    setSavingEvidence(true);
    try {
      if (composerMode === 'file') {
        await onAddEvidence({
          indicatorId: item.id,
          kind: 'file',
          label: label.trim() || selectedFile.fileName,
          ...selectedFile,
        });
      } else {
        const cleanUrl = url.trim();
        const linkCheck = verifyEvidenceLinkLocally(cleanUrl, 'link');
        if (!linkCheck.valid) {
          setRowError(linkCheck.reason || 'Format tautan bukti tidak valid. Gunakan tautan HTTPS resmi atau tautan berbagi Google Drive yang lengkap.');
          return;
        }
        await onAddEvidence({
          indicatorId: item.id,
          kind: 'link',
          label: label.trim() || `Bukti ${sectionCode}.${item.no}`,
          url: linkCheck.normalizedUrl || cleanUrl,
        });
      }
      setLabel('');
      setUrl('');
      setSelectedFile(null);
      setComposerMode(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      setRowError(err.message || 'Gagal menyimpan bukti capaian.');
    } finally {
      setSavingEvidence(false);
    }
  };

  const displayNote = canEditRow
    ? (isUnitMode ? (noteValue ?? '') : (isNoteDirty ? (noteValue ?? '') : (noteValue || sharedNoteValue || '')))
    : (sharedNoteValue || noteValue || '');

  useEffect(() => {
    if (!composerMode && !activeEvPanel) return undefined;
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-top-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (activeEvPanel) {
        setActiveEvPanel(null);
      } else if (composerMode && !savingEvidence) {
        setComposerMode(null);
        setRowError('');
        setSelectedFile(null);
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [composerMode, activeEvPanel, savingEvidence]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
      {itemRevision?.comment && (
        <div
          style={{
            padding: '0.45rem 0.6rem',
            borderRadius: '6px',
            background: '#FFFBEB',
            border: '1px solid #FCD34D',
            color: '#78350F',
            fontSize: '0.7rem',
            lineHeight: 1.4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.35rem', fontWeight: 800, marginBottom: '0.15rem', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <MessageSquareWarning size={12} /> CATATAN REVISI ADMIN
              {itemRevision.targetColumn && itemRevision.targetColumn !== 'Semua Kolom Baris' && (
                <strong style={{ fontSize: '0.64rem', color: '#92400E', fontWeight: 800 }}>
                  · Kolom: {itemRevision.targetColumn}
                </strong>
              )}
            </span>
            <span style={{ fontSize: '0.6rem', color: '#92400E', fontFamily: 'JetBrains Mono, monospace' }}>
              <MailCheck size={10} style={{ verticalAlign: 'middle' }} /> Tercatat di Outbox Audit
            </span>
          </div>
          <div style={{ fontWeight: 600 }}>{itemRevision.comment}</div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
        {visibleEvidence.length > 0 ? (
          visibleEvidence.map((ev) => {
            const statusMeta = EVIDENCE_STATUS_META[ev.status] || EVIDENCE_STATUS_META.PENDING;
            const isFile = ev.kind === 'file' || hasEvidenceBinary(ev);
            const isImg = /^image\//i.test(ev.mimeType || '') || /\.(png|jpe?g|webp)$/i.test(ev.fileName || '');
            return (
              <div
                key={ev.id}
                style={{
                  padding: '0.45rem 0.55rem',
                  borderRadius: '6px',
                  background: '#F7FAFB',
                  border: '1px solid #D8E4EA',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.28rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.4rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', minWidth: 0, flex: 1 }}>
                    {isFile ? (
                      isImg ? <ImageIcon size={13} color="#094E68" style={{ flexShrink: 0 }} /> : <FileText size={13} color="#094E68" style={{ flexShrink: 0 }} />
                    ) : (
                      <Link2 size={13} color="#094E68" style={{ flexShrink: 0 }} />
                    )}
                    <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#072534', wordBreak: 'break-word' }}>
                      {ev.label}
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: '0.66rem',
                      fontWeight: 800,
                      color: statusMeta.color,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {statusMeta.label}
                  </span>
                </div>

                {ev.fileName && (
                  <div style={{ fontSize: '0.66rem', color: '#475569' }}>
                    {ev.fileName} ({formatFileSize(ev.fileSize)})
                  </div>
                )}
                {ev.folderPath && (
                  <div style={{ fontSize: '0.62rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', wordBreak: 'break-all' }}>
                    uploads/{ev.folderPath}
                  </div>
                )}
                {!ev.isOwn && (ev.unitName || ev.ownerUnit) && (
                  <div style={{ fontSize: '0.65rem', color: '#094E68', fontWeight: 600 }}>
                    Dilampirkan oleh {ev.unitName || ev.ownerUnit}
                  </div>
                )}
                {ev.note && (
                  <div style={{ fontSize: '0.67rem', color: statusMeta.color, fontWeight: 600 }}>
                    Catatan Admin: {ev.note}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.1rem' }}>
                  {isFile ? (
                    <>
                      <button
                        type="button"
                        className="clean-mini-btn"
                        onClick={() => onPreviewEvidence(ev)}
                      >
                        <Eye size={12} />
                        <span>Pratinjau</span>
                      </button>
                      {hasEvidenceBinary(ev) && (
                        <button
                          type="button"
                          className="clean-mini-btn"
                          onClick={() => {
                            setRowError('');
                            downloadProtectedEvidenceFile(ev).catch((err) => {
                              setRowError(err?.message || 'Gagal mengunduh berkas bukti.');
                            });
                          }}
                        >
                          <Download size={12} />
                          <span>Unduh</span>
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="clean-mini-btn"
                        onClick={() => onPreviewEvidence(ev)}
                      >
                        <Eye size={12} />
                        <span>Pratinjau</span>
                      </button>
                      <a
                        href={ev.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="clean-mini-btn"
                        style={{ textDecoration: 'none' }}
                      >
                        <ExternalLink size={12} />
                        <span>Buka Tautan</span>
                      </a>
                    </>
                  )}
                  {canEditRow && !isLocked && isAdminUnitReview && onReviewEvidence && (
                    <>
                      <button
                        type="button"
                        className="clean-mini-btn"
                        style={{ borderColor: '#F59E0B', background: '#FFFBEB', color: '#92400E' }}
                        onClick={() => {
                          setRowError('');
                          setActiveEvPanel((prev) => (prev?.id === ev.id && prev.mode === 'revise'
                            ? null
                            : { id: ev.id, mode: 'revise', note: ev.note || '' }));
                        }}
                      >
                        <MessageSquareWarning size={12} />
                        <span>Revisi Bukti</span>
                      </button>
                      {ev.status !== 'VERIFIED' && (
                        <button
                          type="button"
                          className="clean-mini-btn"
                          style={{ borderColor: '#86EFAC', background: '#F0FDF4', color: '#14532D' }}
                          onClick={() => {
                            try {
                              setRowError('');
                              onReviewEvidence(ev.id, 'VERIFIED', ev.note || 'Bukti terverifikasi oleh Admin PRP');
                            } catch (err) {
                              setRowError(err.message);
                            }
                          }}
                        >
                          <CheckCircle2 size={12} />
                          <span>Verifikasi</span>
                        </button>
                      )}
                    </>
                  )}
                  {canEditRow && !isLocked && isAdminUnitReview && onUpdateEvidence && (
                    <button
                      type="button"
                      className="clean-mini-btn"
                      onClick={() => {
                        setRowError('');
                        setActiveEvPanel((prev) => (prev?.id === ev.id && prev.mode === 'edit'
                          ? null
                          : {
                            id: ev.id,
                            mode: 'edit',
                            label: ev.label || '',
                            kind: ev.kind || 'link',
                            url: ev.url || '',
                            description: ev.description || '',
                            file: null,
                          }));
                      }}
                    >
                      <PenLine size={12} />
                      <span>Edit Bukti</span>
                    </button>
                  )}
                  {canEditRow && !isLocked && (ev.isOwn || isAdminUnitReview) && (
                    <button
                      type="button"
                      className="clean-mini-btn clean-mini-btn-danger"
                      aria-label={`Hapus bukti ${ev.label}`}
                      onClick={() => {
                        try {
                          setRowError('');
                          onRemoveEvidence(ev.id);
                        } catch (err) {
                          setRowError(err.message);
                        }
                      }}
                    >
                      <Trash2 size={12} />
                      <span>Hapus</span>
                    </button>
                  )}
                </div>

                {activeEvPanel?.id === ev.id && activeEvPanel.mode === 'revise' && (
                  <div
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setActiveEvPanel(null);
                      }
                    }}
                    style={{ marginTop: '0.35rem', padding: '0.48rem', borderRadius: '6px', background: '#FFFBEB', border: '1px solid #F59E0B', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}
                  >
                    <div style={{ fontSize: '0.66rem', fontWeight: 800, color: '#78350F' }}>
                      Catatan Revisi Gambar/Bukti ({ev.label})
                    </div>
                    <textarea
                      name={`rev_ev_note_${ev.id}`}
                      aria-label={`Catatan revisi bukti ${ev.label}`}
                      rows={2}
                      className="clean-row-textarea"
                      placeholder="Misal: Gambar buram / SK belum ditandatangani, mohon unggah ulang..."
                      value={activeEvPanel.note || ''}
                      onChange={(e) => setActiveEvPanel((prev) => ({ ...prev, note: e.target.value }))}
                    />
                    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="clean-mini-btn"
                        style={{ background: '#92400E', borderColor: '#92400E', color: '#FFFFFF' }}
                        onClick={() => {
                          try {
                            setRowError('');
                            onReviewEvidence(ev.id, 'NEEDS_REVISION', activeEvPanel.note || '');
                            setActiveEvPanel(null);
                          } catch (err) {
                            setRowError(err.message);
                          }
                        }}
                      >
                        <Send size={11} />
                        <span>Kirim Revisi Bukti</span>
                      </button>
                      <button type="button" className="clean-mini-btn" onClick={() => setActiveEvPanel(null)}>
                        <X size={11} />
                        <span>Batal</span>
                      </button>
                    </div>
                  </div>
                )}

                {activeEvPanel?.id === ev.id && activeEvPanel.mode === 'edit' && (
                  <div
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setActiveEvPanel(null);
                      }
                    }}
                    style={{ marginTop: '0.35rem', padding: '0.48rem', borderRadius: '6px', background: '#FFFFFF', border: '1px solid #94B8C7', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}
                  >
                    <div style={{ fontSize: '0.66rem', fontWeight: 800, color: '#072534' }}>
                      Edit / Ganti Bukti ({ev.label})
                    </div>
                    <input
                      name={`edit_ev_label_${ev.id}`}
                      aria-label={`Judul bukti ${ev.label}`}
                      type="text"
                      className="clean-row-text-input"
                      placeholder="Judul bukti..."
                      value={activeEvPanel.label || ''}
                      onChange={(e) => setActiveEvPanel((prev) => ({ ...prev, label: e.target.value }))}
                    />
                    <select
                      name={`edit_ev_kind_${ev.id}`}
                      aria-label={`Jenis bukti ${ev.label}`}
                      className="clean-row-text-input"
                      value={activeEvPanel.kind || 'link'}
                      onChange={(e) => setActiveEvPanel((prev) => ({ ...prev, kind: e.target.value }))}
                    >
                      <option value="file">Berkas Gambar / PDF</option>
                      <option value="link">Tautan Penyimpanan</option>
                    </select>
                    {activeEvPanel.kind === 'link' ? (
                      <input
                        name={`edit_ev_url_${ev.id}`}
                        aria-label={`URL bukti ${ev.label}`}
                        type="url"
                        className="clean-row-text-input"
                        placeholder="https://drive.google.com/..."
                        value={activeEvPanel.url || ''}
                        onChange={(e) => setActiveEvPanel((prev) => ({ ...prev, url: e.target.value }))}
                      />
                    ) : (
                      <input
                        name={`edit_ev_file_${ev.id}`}
                        aria-label={`Berkas pengganti ${ev.label}`}
                        ref={editEvFileRef}
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                        onChange={(event) => {
                          const f = event.target.files?.[0];
                          if (!f) return;
                          setRowError('');
                          const check = validateEvidenceFileSelection(f);
                          if (!check.valid) {
                            setActiveEvPanel((prev) => (prev ? { ...prev, file: null } : prev));
                            setRowError(check.error);
                            setLastRejectedFileError(check.error);
                            onFileRejectError?.(check.error);
                            event.target.value = '';
                            return;
                          }
                          setActiveEvPanel((prev) => ({
                            ...prev,
                            file: {
                              fileName: f.name,
                              mimeType: check.mimeType,
                              fileSize: f.size,
                              rawFile: f,
                              dataUrl: '',
                            },
                          }));
                        }}
                        style={{ fontSize: '0.68rem', color: '#334155' }}
                      />
                    )}
                    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="clean-mini-btn"
                        style={{ background: '#094E68', borderColor: '#094E68', color: '#FFFFFF' }}
                        disabled={savingEvidence}
                        onClick={async () => {
                          setSavingEvidence(true);
                          try {
                            setRowError('');
                            await onUpdateEvidence(ev.id, {
                              indicatorId: ev.indicatorId || item.id,
                              label: activeEvPanel.label,
                              kind: activeEvPanel.kind,
                              url: activeEvPanel.url,
                              description: activeEvPanel.description,
                              ...(activeEvPanel.kind === 'file' && activeEvPanel.file ? activeEvPanel.file : {}),
                            });
                            setActiveEvPanel(null);
                          } catch (err) {
                            setRowError(err.message);
                          } finally {
                            setSavingEvidence(false);
                          }
                        }}
                      >
                        <Save size={11} />
                        <span>{savingEvidence ? 'Mengunggah...' : 'Simpan Bukti'}</span>
                      </button>
                      <button type="button" className="clean-mini-btn" onClick={() => setActiveEvPanel(null)}>
                        <X size={11} />
                        <span>Batal</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <div
            style={{
              fontSize: '0.71rem',
              fontWeight: 700,
              color: canEditRow && !isLocked ? '#92400E' : '#475569',
              padding: '0.15rem 0',
            }}
          >
            {canEditRow && !isLocked
              ? 'Wajib lampirkan bukti dokumen (PDF/Gambar) atau tautan penyimpanan.'
              : 'Belum ada bukti capaian yang diunggah PIC Utama.'}
          </div>
        )}
      </div>

      {canEditRow && !isLocked && (
        <>
          {!composerMode ? (
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="clean-mini-btn"
                onClick={() => {
                  setRowError('');
                  setLastRejectedFileError('');
                  setComposerMode('file');
                }}
              >
                <Upload size={12} />
                <span>Unggah PDF/Gambar</span>
              </button>
              <button
                type="button"
                className="clean-mini-btn"
                onClick={() => {
                  setRowError('');
                  setLastRejectedFileError('');
                  setComposerMode('link');
                }}
              >
                <Link2 size={12} />
                <span>Tautkan Link Bukti</span>
              </button>
            </div>
          ) : (
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !savingEvidence) {
                  e.preventDefault();
                  e.stopPropagation();
                  setComposerMode(null);
                  setRowError('');
                  setSelectedFile(null);
                }
              }}
              style={{
                padding: '0.55rem',
                borderRadius: '6px',
                background: '#F7FAFB',
                border: '1px solid #B8CAD4',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.4rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem' }}>
                <strong style={{ fontSize: '0.69rem', color: '#072534' }}>
                  {composerMode === 'file' ? 'Unggah Dokumen (PDF/PNG/JPG/WEBP maks. 2 MB · >2 MB gunakan Tautan Link)' : 'Tautkan Link Bukti (Google Drive, OneDrive, SharePoint, Dropbox, atau itpln.ac.id)'}
                </strong>
                <button
                  type="button"
                  className="clean-mini-btn"
                  style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                  disabled={savingEvidence}
                  onClick={() => {
                    if (savingEvidence) return;
                    setComposerMode(null);
                    setRowError('');
                    setLastRejectedFileError('');
                    setSelectedFile(null);
                  }}
                >
                  <X size={11} />
                  <span>Batal</span>
                </button>
              </div>

              <input
                name={`new_ev_label_${item.id}`}
                type="text"
                className="clean-row-text-input"
                aria-label={`Nama bukti ${sectionCode}.${item.no}`}
                placeholder="Judul bukti (misal: SK Rektor / Rekap RKA)"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />

              {composerMode === 'file' ? (
                <div>
                  <input
                    name={`new_ev_file_${item.id}`}
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                    aria-label={`Pilih berkas bukti ${sectionCode}.${item.no}`}
                    onChange={handleFilePick}
                    style={{ fontSize: '0.7rem', width: '100%', color: '#334155' }}
                  />
                  {selectedFile && (
                    <div style={{ fontSize: '0.67rem', color: '#14532D', fontWeight: 600, marginTop: '0.2rem' }}>
                      Siap disimpan: {selectedFile.fileName} ({formatFileSize(selectedFile.fileSize)})
                    </div>
                  )}
                  {rowError && (
                    <div
                      role="alert"
                      aria-live="assertive"
                      style={{ fontSize: '0.68rem', fontWeight: 700, color: '#7F1D1D', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '5px', padding: '0.35rem 0.5rem', marginTop: '0.3rem' }}
                    >
                      {rowError}
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <input
                    name={`new_ev_url_${item.id}`}
                    type="url"
                    className="clean-row-text-input"
                    aria-label={`Tautan bukti HTTPS ${sectionCode}.${item.no}`}
                    placeholder="https://drive.google.com/..."
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                  {rowError && (
                    <div
                      role="alert"
                      aria-live="assertive"
                      style={{ fontSize: '0.68rem', fontWeight: 700, color: '#7F1D1D', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '5px', padding: '0.35rem 0.5rem', marginTop: '0.3rem' }}
                    >
                      {rowError}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                className="clean-btn clean-btn-primary"
                style={{ minHeight: '44px', padding: '0.35rem 0.65rem', fontSize: '0.72rem' }}
                disabled={savingEvidence}
                onClick={handleSaveEvidence}
              >
                <Save size={13} />
                <span>{savingEvidence ? 'Mengunggah ke Server...' : `Simpan Bukti Baris ${sectionCode}.${item.no}`}</span>
              </button>
            </div>
          )}
        </>
      )}

      {rowError && !composerMode && (
        <div role="alert" aria-live="assertive" style={{ fontSize: '0.68rem', fontWeight: 700, color: '#7F1D1D', background: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '5px', padding: '0.35rem 0.5rem' }}>
          {rowError}
        </div>
      )}

      <div>
        <label style={{ display: 'block', fontSize: '0.66rem', fontWeight: 700, color: '#475569', marginBottom: '0.22rem' }}>
          Keterangan Capaian
          {canEditRow && !isLocked ? (
            <textarea
              name={`kpi_note_${item.id}`}
              rows={2}
              className="clean-row-textarea"
              placeholder={`Catatan realisasi ${sectionCode}.${item.no}...`}
              value={isUnitMode ? (noteValue ?? '') : (isNoteDirty ? (noteValue ?? '') : (noteValue || sharedNoteValue || ''))}
              onChange={(e) => onNoteChange(item.id, e.target.value)}
              style={{ marginTop: '0.22rem' }}
            />
          ) : (
            <div
              style={{
                marginTop: '0.18rem',
                padding: '0.15rem 0',
                color: displayNote ? '#334155' : '#475569',
                fontWeight: 500,
                fontSize: '0.72rem',
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
              }}
            >
              {displayNote || 'Belum ada keterangan tambahan.'}
            </div>
          )}
        </label>
        {contributor && (
          <div style={{ fontSize: '0.65rem', color: '#094E68', fontWeight: 600, marginTop: '0.2rem' }}>
            Sumber data: {contributor.unit} ({contributor.status === 'LOCKED' ? 'Dikunci Final' : contributor.status === 'APPROVED' ? 'Disahkan Admin' : contributor.status === 'SUBMITTED' ? 'Sudah Submit' : contributor.status === 'NEEDS_REVISION' ? 'Perlu Revisi' : 'Draft PIC'})
          </div>
        )}
      </div>

      {isAdminPrp && onSaveItemRevision && (
        <div style={{ borderTop: '1px dashed #D8E4EA', paddingTop: '0.45rem' }}>
          {!revComposerOpen ? (
            <button
              type="button"
              className="clean-mini-btn"
              style={{ width: '100%', justifyContent: 'center', borderColor: itemRevision?.comment ? '#F59E0B' : '#B8CAD4', color: itemRevision?.comment ? '#92400E' : '#094E68', background: itemRevision?.comment ? '#FFFBEB' : '#FFFFFF' }}
              onClick={() => {
                setRevText(itemRevision?.comment || '');
                setRevColumn(itemRevision?.targetColumn || 'Semua Kolom Baris');
                setRevComposerOpen(true);
              }}
            >
              <MessageSquareWarning size={12} />
              <span>{itemRevision?.comment ? 'Ubah / Selesaikan Revisi Baris' : `Catatan Revisi Baris ${sectionCode}.${item.no}`}</span>
            </button>
          ) : (
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setRevComposerOpen(false);
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', background: '#FFFBEB', border: '1px solid #FCD34D', borderRadius: '6px', padding: '0.5rem' }}
            >
              <div style={{ fontSize: '0.66rem', fontWeight: 800, color: '#78350F' }}>
                Komentar Revisi Admin ({sectionCode}.{item.no})
              </div>
              <select
                name={`item_rev_col_${item.id}`}
                className="clean-row-text-input"
                aria-label={`Kolom sasaran revisi ${sectionCode}.${item.no}`}
                value={revColumn}
                onChange={(e) => setRevColumn(e.target.value)}
                style={{ fontSize: '0.69rem', fontWeight: 600 }}
              >
                {REVISION_COLUMN_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>Sasaran: {opt}</option>
                ))}
              </select>
              <textarea
                name={`item_rev_text_${item.id}`}
                aria-label={`Isi revisi ${sectionCode}.${item.no}`}
                rows={2}
                className="clean-row-textarea"
                placeholder={`Tulis instruksi perbaikan untuk PIC ${formatPicDisplay(item.pics, item.picDisplay) || 'Unit'}...`}
                value={revText}
                onChange={(e) => setRevText(e.target.value)}
              />
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="clean-mini-btn"
                  style={{ background: '#094E68', color: '#FFFFFF', borderColor: '#094E68', flex: 1 }}
                  onClick={() => {
                    onSaveItemRevision(item.id, revText, false, revColumn);
                    setRevComposerOpen(false);
                  }}
                >
                  <Send size={11} />
                  <span>Kirim Revisi</span>
                </button>
                {itemRevision?.comment && (
                  <button
                    type="button"
                    className="clean-mini-btn"
                    style={{ background: '#F0FDF4', color: '#14532D', borderColor: '#86EFAC' }}
                    onClick={() => {
                      onSaveItemRevision(item.id, '', true);
                      setRevText('');
                      setRevComposerOpen(false);
                    }}
                  >
                    <CheckCircle2 size={11} />
                    <span>Selesai</span>
                  </button>
                )}
                <button
                  type="button"
                  className="clean-mini-btn"
                  onClick={() => setRevComposerOpen(false)}
                >
                  <X size={11} />
                  <span>Batal</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function KPIEntryContent({
  onMetricsUpdate,
  readOnly = false,
  spiSelfInputMode = false,
  confirmedOnly = undefined,
  unitEmailOverride = undefined,
  sectionsOverride = null,
  tableConfigOverride = null,
  persist = true,
  unitForm = null,
  activeForm = null,
  periodStatusMeta = null,
  isSpiMode = false,
  isAdminPrp = false,
  unitUser = null,
  submission = null,
  unitDraft = null,
  integratedBoard = null,
  workflowRevision = 0,
  valuesOverride = null,
  notesOverride = null,
  evidenceOverride = null,
  contributorMapOverride = null,
  highlightPicCodes = null,
  adminUnitContext = null,
  onAdminUnitDraftChange = null,
}) {
  const isUnitMode = Boolean(unitForm && (unitUser?.role === 'kpi_only' || unitUser?.role === 'dual' || (unitUser?.role === 'spi' && !isSpiMode)));
  const isAdminUnitReview = Boolean(isAdminPrp && !isUnitMode && adminUnitContext?.email && !readOnly);
  const showExcelFormulaColumn = Boolean(isAdminPrp);
  const adminUnitPics = useMemo(
    () => normalizePicCodes(adminUnitContext?.picCodes || highlightPicCodes || []),
    [adminUnitContext?.picCodes, highlightPicCodes],
  );
  const adminUnitProxy = useMemo(
    () => (isAdminUnitReview
      ? {
        role: adminUnitContext.email?.toLowerCase() === 'spi@itpln.ac.id' ? 'spi' : 'kpi_only',
        status: 'Aktif',
        email: adminUnitContext.email,
        unit: adminUnitContext.unitName || adminUnitContext.email,
        picCodes: adminUnitPics,
      }
      : null),
    [isAdminUnitReview, adminUnitContext?.email, adminUnitContext?.unitName, adminUnitPics],
  );
  const targetFormId = unitForm?.id || adminUnitContext?.formId || activeForm?.id || 'global';
  const valuesKey = unitForm ? `${STORAGE_KEY}:${unitForm.id}:${unitUser.email}` : `${STORAGE_KEY}:${targetFormId}`;
  const notesKey = unitForm ? `${NOTES_STORAGE_KEY}:${unitForm.id}:${unitUser.email}` : `${NOTES_STORAGE_KEY}:${targetFormId}`;
  const localEvidenceKey = `${LOCAL_EVIDENCE_STORAGE_KEY}:${targetFormId}`;
  const workflowKey = unitForm ? `${WORKFLOW_KEY}:${unitForm.id}:${unitUser.email}` : `${WORKFLOW_KEY}:${targetFormId}`;
  const containerRef = useRef(null);
  const inputRefs = useRef({});
  const fillProgressRef = useRef(null);
  const scrollReadBarRef = useRef(null);
  const tabPillRef = useRef(null);
  const [governanceRevision, setGovernanceRevision] = useState(0);
  const [previewEvidence, setPreviewEvidence] = useState(null);
  const [rowScopeFilter, setRowScopeFilter] = useState(() => (isUnitMode || isAdminUnitReview ? 'MY_PIC' : 'ALL'));
  const [sectionRevComposer, setSectionRevComposer] = useState({ code: null, text: '', targetColumn: 'Semua Kolom Baris' });
  const [hasUnsavedUnitEdit, setHasUnsavedUnitEdit] = useState(false);
  const [dirtyValueKeys, setDirtyValueKeys] = useState(() => new Set());
  const [dirtyNoteIds, setDirtyNoteIds] = useState(() => new Set());
  const [submitValidationError, setSubmitValidationError] = useState('');
  const submitAlertRef = useRef(null);
  const isPreview = Boolean(sectionsOverride) && !isUnitMode && !activeForm && !isAdminUnitReview;

  const governedSections = useMemo(
    () => (sectionsOverride ? normalizeKpiSections(hydrateSectionsWithDefaultPics(sectionsOverride)) : getGovernedKpiSections()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [governanceRevision, sectionsOverride]
  );

  const resolvedHeaders = useMemo(() => {
    void governanceRevision;
    const cfg = tableConfigOverride || activeForm?.tableConfig || readPublishedKpiConfig()?.tableConfig || null;
    return normalizeKpiTableConfig(cfg).columnHeaders || DEFAULT_KPI_COLUMN_HEADERS;
  }, [tableConfigOverride, activeForm?.tableConfig, governanceRevision]);

  const excelRowMap = useMemo(() => computeKpiExcelRowMap(governedSections), [governedSections]);
  const cellDirectory = useMemo(
    () => buildKpiCellDirectory(governedSections, {}, { skipDerivedOutputs: true }),
    [governedSections],
  );

  const orderedKeys = useMemo(
    () => governedSections.flatMap((sec) => sec.items.flatMap((item) => item.subrows.map((sub) => sub.key))),
    [governedSections]
  );

  const userPicCodes = useMemo(() => getUserPicCodes(unitUser), [unitUser]);
  const highlightedPicsSet = useMemo(
    () => new Set(normalizePicCodes(highlightPicCodes || adminUnitContext?.picCodes || []).map((c) => c.toLowerCase())),
    [highlightPicCodes, adminUnitContext?.picCodes],
  );

  const editableItemIds = useMemo(() => {
    const ids = new Set();
    governedSections.forEach((sec) => {
      sec.items.forEach((item) => {
        if (isUnitMode) {
          if (canUserEditKpiItem(item, unitUser)) ids.add(item.id);
        } else if (isAdminUnitReview) {
          if (adminUnitPics.length === 0 || canUserEditKpiItem(item, adminUnitProxy)) {
            ids.add(item.id);
          }
        } else {
          ids.add(item.id);
        }
      });
    });
    return ids;
  }, [governedSections, isUnitMode, unitUser, isAdminUnitReview, adminUnitPics, adminUnitProxy]);

  const coPicItemIds = useMemo(() => {
    const ids = new Set();
    if (!isUnitMode || !unitUser) return ids;
    governedSections.forEach((sec) => {
      sec.items.forEach((item) => {
        if (!editableItemIds.has(item.id) && isUserCoPicOnKpiItem(item, unitUser)) {
          ids.add(item.id);
        }
      });
    });
    return ids;
  }, [governedSections, isUnitMode, unitUser, editableItemIds]);

  const editableSubKeys = useMemo(() => {
    const keys = new Set();
    governedSections.forEach((sec) => {
      sec.items.forEach((item) => {
        if (editableItemIds.has(item.id)) {
          item.subrows.forEach((sub) => keys.add(sub.key));
        }
      });
    });
    return keys;
  }, [governedSections, editableItemIds]);

  const [structureToast, setStructureToast] = useState(null);
  const [newlySyncedItemIds, setNewlySyncedItemIds] = useState(() => new Set());
  const prevItemIdsRef = useRef(null);
  const showToast = (msg) => {
    setStructureToast(msg);
  };
  useEffect(() => {
    if (!structureToast) return undefined;
    const t = setTimeout(() => setStructureToast(null), 4600);
    return () => clearTimeout(t);
  }, [structureToast]);

  // Deteksi penambahan atau perubahan baris indikator secara realtime
  useEffect(() => {
    const currentIds = governedSections.flatMap((sec) => (sec.items || []).map((item) => item.id));
    if (prevItemIdsRef.current === null) {
      prevItemIdsRef.current = new Set(currentIds);
      return undefined;
    }
    const addedIds = currentIds.filter((id) => !prevItemIdsRef.current.has(id));
    const prevCount = prevItemIdsRef.current.size;
    prevItemIdsRef.current = new Set(currentIds);

    if (addedIds.length > 0) {
      setNewlySyncedItemIds(new Set(addedIds));
      showToast(`+${addedIds.length} baris indikator baru ditambahkan oleh Admin PRP secara realtime (total ${currentIds.length} baris).`);
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && containerRef.current) {
        const escapeAttr = (val) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(String(val ?? ''))
          : String(val ?? '').replace(/["\\[\]]/g, '\\$&'));
        requestAnimationFrame(() => {
          addedIds.forEach((id) => {
            const rowEl = containerRef.current?.querySelector(`[data-kpi-row-id="${escapeAttr(id)}"]`);
            if (rowEl) {
              gsap.fromTo(
                rowEl,
                { opacity: 0, y: -10 },
                { opacity: 1, y: 0, duration: 0.65, ease: 'expo.out', clearProps: 'transform' },
              );
            }
          });
        });
      }
      const timer = setTimeout(() => setNewlySyncedItemIds(new Set()), 8000);
      return () => clearTimeout(timer);
    }
    if (currentIds.length !== prevCount) {
      showToast(`Struktur baris indikator diperbarui secara realtime (${currentIds.length} baris aktif).`);
    }
    return undefined;
  }, [governedSections]);

  useEffect(() => {
    if (isPreview) return undefined;
    const unsubscribe = subscribeKpiConfig(() => {
      setGovernanceRevision((revision) => revision + 1);
      const config = readPublishedKpiConfig();
      showToast(config?.version ? `Struktur tabel diperbarui oleh PRP (v${config.version})` : 'Struktur tabel diperbarui oleh PRP');
    });
    return () => unsubscribe();
  }, [isPreview]);

  const [activeSectionTab, setActiveSectionTab] = useState('ALL');
  const [focusedKey, setFocusedKey] = useState(null);
  const [lastSaved, setLastSaved] = useState('Siap');
  const [uploadingEvidenceCount, setUploadingEvidenceCount] = useState(0);
  const pendingEvidencePushRef = useRef(null);
  const [workflow, setWorkflow] = useState(() => {
    if (submission) return { ...submission, history: submission.history || [] };
    if (unitDraft) return { status: WORKFLOW_STATUS.DRAFT, submittedAt: null, submittedBy: unitUser?.name || 'PIC Unit', revisionNote: '', history: [] };
    if (!persist) return { status: WORKFLOW_STATUS.NOT_STARTED, submittedAt: null, submittedBy: 'Preview PRP', revisionNote: '', history: [] };
    if (isUnitMode) {
      return {
        status: WORKFLOW_STATUS.NOT_STARTED,
        submittedAt: null,
        submittedBy: unitUser?.name || 'PIC KPI Unit',
        revisionNote: '',
        history: [],
      };
    }
    try {
      return JSON.parse(localStorage.getItem(workflowKey)) || {
        status: WORKFLOW_STATUS.NOT_STARTED,
        submittedAt: null,
        submittedBy: 'PIC KPI Unit',
        revisionNote: '',
        history: [],
      };
    } catch {
      return { status: WORKFLOW_STATUS.NOT_STARTED, submittedAt: null, submittedBy: 'PIC KPI Unit', revisionNote: '', history: [] };
    }
  });

  useEffect(() => {
    if (submission) {
      setWorkflow({ ...submission, history: submission.history || [] });
    }
  }, [submission]);

  const emptyDefaults = useMemo(() => {
    const map = {};
    orderedKeys.forEach((k) => {
      map[k] = '';
    });
    return map;
  }, [orderedKeys]);

  const [values, setValues] = useState(() => {
    if (valuesOverride) return { ...emptyDefaults, ...valuesOverride };
    if (submission && !['NEEDS_REVISION', 'REJECTED'].includes(submission.status)) return { ...emptyDefaults, ...submission.values };
    const draftTime = Date.parse(unitDraft?.updatedAt || '') || 0;
    const subTime = Date.parse(submission?.reviewedAt || submission?.submittedAt || submission?.updatedAt || '') || 0;
    const draftIsNewer = !submission || draftTime >= subTime;
    if (draftIsNewer && unitDraft?.clearedExplicitly) {
      return { ...emptyDefaults, ...(unitDraft.values || {}) };
    }
    if (draftIsNewer && unitDraft?.values && Object.keys(unitDraft.values).length > 0) {
      return { ...emptyDefaults, ...(submission?.values || {}), ...unitDraft.values };
    }
    if (submission?.values && Object.keys(submission.values).length > 0) {
      return { ...emptyDefaults, ...submission.values };
    }
    if (!persist) return emptyDefaults;
    const hasBoardValues = Boolean(integratedBoard?.values && Object.keys(integratedBoard.values).length > 0);
    const shouldInvalidateLocalCache = isUnitMode
      ? Boolean((activeForm?.resetAt || getAccessToken()) && !unitDraft && !submission)
      : Boolean(activeForm?.resetAt && !unitDraft && !submission && !hasBoardValues);
    if (shouldInvalidateLocalCache) {
      try {
        localStorage.removeItem(valuesKey);
      } catch {
        // Abaikan
      }
      return emptyDefaults;
    }
    try {
      const saved = localStorage.getItem(valuesKey);
      if (saved) return { ...emptyDefaults, ...JSON.parse(saved) };
    } catch {
      // Abaikan kegagalan baca penyimpanan lokal
    }
    if (!isUnitMode && hasBoardValues) {
      return { ...emptyDefaults, ...integratedBoard.values };
    }
    return submission ? { ...emptyDefaults, ...submission.values } : emptyDefaults;
  });

  const [notes, setNotes] = useState(() => {
    if (notesOverride) return { ...notesOverride };
    if (submission && !['NEEDS_REVISION', 'REJECTED'].includes(submission.status)) return { ...(submission.notes || {}) };
    const draftTime = Date.parse(unitDraft?.updatedAt || '') || 0;
    const subTime = Date.parse(submission?.reviewedAt || submission?.submittedAt || submission?.updatedAt || '') || 0;
    const draftIsNewer = !submission || draftTime >= subTime;
    if (draftIsNewer && unitDraft?.clearedExplicitly) {
      return { ...(unitDraft.notes || {}) };
    }
    if (draftIsNewer && unitDraft?.notes && Object.keys(unitDraft.notes).length > 0) {
      return { ...(submission?.notes || {}), ...unitDraft.notes };
    }
    if (submission?.notes && Object.keys(submission.notes).length > 0) {
      return { ...submission.notes };
    }
    if (!persist) return {};
    const hasBoardNotes = Boolean(integratedBoard?.notes && Object.keys(integratedBoard.notes).length > 0);
    const shouldInvalidateLocalNotes = isUnitMode
      ? Boolean((activeForm?.resetAt || getAccessToken()) && !unitDraft && !submission)
      : Boolean(activeForm?.resetAt && !unitDraft && !submission && !hasBoardNotes);
    if (shouldInvalidateLocalNotes) {
      try {
        localStorage.removeItem(notesKey);
      } catch {
        // Abaikan
      }
      return {};
    }
    try {
      const saved = localStorage.getItem(notesKey);
      if (saved) return JSON.parse(saved) || {};
    } catch {
      // Abaikan kegagalan baca penyimpanan lokal
    }
    if (!isUnitMode && integratedBoard?.notes) {
      return { ...integratedBoard.notes };
    }
    return submission?.notes ? { ...submission.notes } : {};
  });

  const [localEvidenceList, setLocalEvidenceList] = useState(() => {
    if (Array.isArray(evidenceOverride)) return evidenceOverride;
    if (!persist || isUnitMode) return [];
    try {
      return JSON.parse(localStorage.getItem(localEvidenceKey) || '[]') || [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    setValues((previous) => ({ ...emptyDefaults, ...previous }));
  }, [emptyDefaults]);

  useEffect(() => {
    if (!persist) return undefined;
    const timer = window.setTimeout(() => {
      try {
        const hasEditableValues = isUnitMode
          ? Object.entries(values).some(([k, v]) => editableSubKeys.has(k) && String(v ?? '').trim() !== '')
          : Object.values(values).some((v) => String(v ?? '').trim() !== '');
        const hasEditableNotes = isUnitMode
          ? Object.entries(notes).some(([id, v]) => editableItemIds.has(id) && String(v ?? '').trim() !== '')
          : Object.values(notes).some((v) => String(v ?? '').trim() !== '');
        if (isUnitMode && !hasEditableValues && !hasEditableNotes) {
          localStorage.removeItem(valuesKey);
          localStorage.removeItem(notesKey);
        } else {
          localStorage.setItem(valuesKey, JSON.stringify(values));
          localStorage.setItem(notesKey, JSON.stringify(notes));
        }
        if (!isUnitMode && !evidenceOverride) {
          localStorage.setItem(localEvidenceKey, JSON.stringify(localEvidenceList));
        }
        setLastSaved(
          new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          })
        );
      } catch {
        // Abaikan batas kuota penyimpanan lokal
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [values, notes, localEvidenceList, persist, valuesKey, notesKey, localEvidenceKey, isUnitMode, evidenceOverride, editableSubKeys, editableItemIds]);

  const isLockedForDraft = readOnly || ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(workflow.status);
  const userDraftDirtyRef = useRef(false);
  const autosaveTimerRef = useRef(null);
  const clearingDraftRef = useRef(false);
  const latestDraftSnapshotRef = useRef({ values, notes, unitFormId: unitForm?.id || null, unitUser, isUnitMode, persist, isLockedForDraft, editableSubKeys, editableItemIds });
  latestDraftSnapshotRef.current = { values, notes, unitFormId: unitForm?.id || null, unitUser, isUnitMode, persist, isLockedForDraft, editableSubKeys, editableItemIds };

  // Sinkronkan perubahan draf/override dari Admin atau server ke layar unit tanpa menimpa ketikan aktif pengguna
  const remoteDraftSyncSig = useMemo(
    () => `${unitDraft?.updatedAt || ''}|${unitDraft?.clearedExplicitly ? '1' : '0'}|${JSON.stringify(unitDraft?.values || {})}|${JSON.stringify(unitDraft?.notes || {})}`,
    [unitDraft],
  );
  const lastAppliedRemoteDraftSigRef = useRef(remoteDraftSyncSig);

  useEffect(() => {
    if (!isUnitMode || !unitDraft || remoteDraftSyncSig === lastAppliedRemoteDraftSigRef.current) return;
    lastAppliedRemoteDraftSigRef.current = remoteDraftSyncSig;
    if (userDraftDirtyRef.current || clearingDraftRef.current) return;
    if (unitDraft.clearedExplicitly) {
      setValues({ ...emptyDefaults, ...(unitDraft.values || {}) });
      setNotes({ ...(unitDraft.notes || {}) });
      return;
    }
    if (unitDraft.values && Object.keys(unitDraft.values).length > 0) {
      setValues((prev) => ({ ...emptyDefaults, ...prev, ...unitDraft.values }));
    }
    if (unitDraft.notes && Object.keys(unitDraft.notes).length > 0) {
      setNotes((prev) => ({ ...prev, ...unitDraft.notes }));
    }
  }, [isUnitMode, unitDraft, remoteDraftSyncSig, emptyDefaults]);

  useEffect(() => {
    if (!persist || !isUnitMode || isLockedForDraft || !userDraftDirtyRef.current || !unitForm?.id) return undefined;
    const hasAnyInput = Object.entries(values).some(([k, v]) => editableSubKeys.has(k) && String(v ?? '').trim() !== '')
      || Object.entries(notes).some(([id, v]) => editableItemIds.has(id) && String(v ?? '').trim() !== '');
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const delayMs = hasAnyInput ? 900 : 350;
    const timer = setTimeout(() => {
      autosaveTimerRef.current = null;
      if (clearingDraftRef.current) return;
      try {
        if (!hasAnyInput) {
          clearUnitKpiDraft(unitForm.id, unitUser, { clearPendingEvidence: false });
          userDraftDirtyRef.current = false;
          flushPendingStorePushNow().catch(() => undefined);
        } else {
          saveUnitKpiDraft(unitForm.id, unitUser, { values, notes });
          userDraftDirtyRef.current = false;
        }
      } catch {
        // Draft tidak disimpan apabila periode ditutup
      }
    }, delayMs);
    autosaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (autosaveTimerRef.current === timer) {
        autosaveTimerRef.current = null;
      }
    };
  }, [values, notes, persist, isUnitMode, isLockedForDraft, unitForm?.id, unitUser, editableSubKeys, editableItemIds]);

  // Pastikan draf yang sudah diketik/dikosongkan langsung tersimpan ke store & server saat pindah halaman atau reload
  useEffect(() => {
    const commitDirtyDraftNow = () => {
      const snap = latestDraftSnapshotRef.current;
      if (!userDraftDirtyRef.current || clearingDraftRef.current || !snap.persist || !snap.isUnitMode || snap.isLockedForDraft || !snap.unitFormId || !snap.unitUser) {
        return;
      }
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const hasAnyInput = Object.entries(snap.values || {}).some(([k, v]) => snap.editableSubKeys.has(k) && String(v ?? '').trim() !== '')
        || Object.entries(snap.notes || {}).some(([id, v]) => snap.editableItemIds.has(id) && String(v ?? '').trim() !== '');
      try {
        if (!hasAnyInput) {
          clearUnitKpiDraft(snap.unitFormId, snap.unitUser, { clearPendingEvidence: false });
        } else {
          saveUnitKpiDraft(snap.unitFormId, snap.unitUser, { values: snap.values, notes: snap.notes });
        }
        userDraftDirtyRef.current = false;
        flushPendingStorePushNow({ keepalive: true }).catch(() => undefined);
      } catch {
        // Abaikan jika form/periode dikunci
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', commitDirtyDraftNow);
      window.addEventListener('beforeunload', commitDirtyDraftNow);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', commitDirtyDraftNow);
        window.removeEventListener('beforeunload', commitDirtyDraftNow);
      }
      commitDirtyDraftNow();
    };
  }, []);

  // Dengarkan galat sinkronisasi 4xx dari server agar tidak hilang diam-diam
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onSyncErr = (event) => {
      const msg = event?.detail?.message;
      if (msg) {
        setSubmitValidationError(msg);
      }
    };
    window.addEventListener('prp-sync-error', onSyncErr);
    return () => window.removeEventListener('prp-sync-error', onSyncErr);
  }, []);

  useEffect(() => {
    if (!persist) return;
    try {
      localStorage.setItem(workflowKey, JSON.stringify(workflow));
    } catch {
      // Abaikan kegagalan tulis status lokal
    }
  }, [workflow, persist, workflowKey]);

  const ownEvidenceList = useMemo(() => {
    void workflowRevision;
    if (isAdminUnitReview && adminUnitContext?.formId && adminUnitContext?.email) {
      return readUnitEvidence(adminUnitContext.formId, adminUnitContext.email);
    }
    if (Array.isArray(evidenceOverride)) return evidenceOverride;
    if (isUnitMode && unitForm && unitUser?.email) {
      const latestWorkflow = readKpiWorkflow();
      const resolvedUnitForm = latestWorkflow.forms?.find((f) => f.id === unitForm.id)
        || getFormForPeriod(unitForm.period || activeForm?.period || '2026', latestWorkflow)
        || unitForm;
      const primaryEv = readUnitEvidence(resolvedUnitForm.id, unitUser.email, latestWorkflow);
      if (primaryEv.length > 0 || resolvedUnitForm.id === unitForm.id) {
        return primaryEv;
      }
      return readUnitEvidence(unitForm.id, unitUser.email, latestWorkflow);
    }
    return localEvidenceList;
  }, [evidenceOverride, isAdminUnitReview, adminUnitContext?.formId, adminUnitContext?.email, isUnitMode, unitForm, activeForm?.period, unitUser, localEvidenceList, workflowRevision]);

  const ownEvidenceByItem = useMemo(() => {
    const map = {};
    ownEvidenceList.forEach((ev) => {
      if (!map[ev.indicatorId]) map[ev.indicatorId] = [];
      map[ev.indicatorId].push(ev);
    });
    return map;
  }, [ownEvidenceList]);

  const effectiveValues = useMemo(() => {
    if (isAdminUnitReview && !readOnly) {
      return { ...emptyDefaults, ...(valuesOverride || {}), ...values };
    }
    if (valuesOverride) return { ...emptyDefaults, ...(integratedBoard?.values || {}), ...valuesOverride };
    if (!isUnitMode) {
      if (integratedBoard?.values) {
        const merged = { ...emptyDefaults, ...integratedBoard.values };
        Object.entries(values).forEach(([k, v]) => {
          if (dirtyValueKeys.has(k) || String(v ?? '').trim() !== '') {
            merged[k] = v ?? '';
          }
        });
        return merged;
      }
      return values;
    }
    const merged = { ...emptyDefaults };
    governedSections.forEach((sec) => {
      sec.items.forEach((item) => {
        const editable = editableItemIds.has(item.id);
        item.subrows.forEach((sub) => {
          if (editable) {
            const ownVal = values[sub.key];
            const adminOverrideVal = integratedBoard?.contributorsByItem?.[item.id]?.isAdminOverride
              ? integratedBoard?.values?.[sub.key]
              : undefined;
            if (dirtyValueKeys.has(sub.key)) {
              merged[sub.key] = ownVal ?? '';
            } else if (adminOverrideVal !== undefined && String(adminOverrideVal).trim() !== '' && String(ownVal ?? '').trim() === '') {
              merged[sub.key] = adminOverrideVal;
            } else if (String(ownVal ?? '').trim() !== '') {
              merged[sub.key] = ownVal;
            } else if (adminOverrideVal !== undefined) {
              merged[sub.key] = adminOverrideVal ?? '';
            } else {
              merged[sub.key] = '';
            }
          } else if (coPicItemIds.has(item.id)) {
            merged[sub.key] = integratedBoard?.values?.[sub.key] ?? '';
          } else {
            merged[sub.key] = '';
          }
        });
      });
    });
    return merged;
  }, [isAdminUnitReview, readOnly, valuesOverride, emptyDefaults, integratedBoard, isUnitMode, values, dirtyValueKeys, governedSections, editableItemIds, coPicItemIds]);

  const effectiveNotes = useMemo(() => {
    if (notesOverride) return { ...(integratedBoard?.notes || {}), ...notesOverride };
    if (isUnitMode || isAdminUnitReview) return notes;
    const merged = { ...(integratedBoard?.notes || {}) };
    Object.entries(notes || {}).forEach(([id, v]) => {
      if (dirtyNoteIds.has(id) || String(v ?? '').trim() !== '') {
        merged[id] = v ?? '';
      }
    });
    return merged;
  }, [notesOverride, isUnitMode, isAdminUnitReview, integratedBoard?.notes, notes, dirtyNoteIds]);

  const isSimulationFillRef = useRef(false);

  useEffect(() => {
    if (!persist || !isAdminPrp || isUnitMode || isAdminUnitReview || readOnly || !activeForm?.id) return undefined;
    if (isSimulationFillRef.current) return undefined;
    // Hanya simpan override otomatis jika Admin benar-benar mengubah nilai/catatan pada sesi ini
    const hasAnyDirty = dirtyValueKeys.size > 0 || dirtyNoteIds.size > 0;
    if (!hasAnyDirty) return undefined;
    const timer = setTimeout(() => {
      try {
        const valPatch = {};
        Object.entries(values || {}).forEach(([k, v]) => {
          if (dirtyValueKeys.has(k)) {
            valPatch[k] = v ?? '';
          }
        });
        const notePatch = {};
        Object.entries(notes || {}).forEach(([id, v]) => {
          if (dirtyNoteIds.has(id)) {
            notePatch[id] = v ?? '';
          }
        });
        saveAdminKpiOverride(activeForm.id, unitUser, { values: valPatch, notes: notePatch });
      } catch {
        // Abaikan jika gagal simpan otomatis override
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [values, notes, dirtyValueKeys, dirtyNoteIds, persist, isAdminPrp, isUnitMode, isAdminUnitReview, readOnly, activeForm?.id, unitUser]);

  const handleSaveAdminOverrideManual = () => {
    if (!isAdminPrp || !activeForm?.id) return;
    isSimulationFillRef.current = false;
    try {
      const valPatch = {};
      Object.entries(values || {}).forEach(([k, v]) => {
        if (dirtyValueKeys.has(k) || String(v ?? '').trim() !== '') {
          valPatch[k] = v ?? '';
        }
      });
      const notePatch = {};
      Object.entries(notes || {}).forEach(([id, v]) => {
        if (dirtyNoteIds.has(id) || String(v ?? '').trim() !== '') {
          notePatch[id] = v ?? '';
        }
      });
      saveAdminKpiOverride(activeForm.id, unitUser, { values: valPatch, notes: notePatch });
      showToast(`Override nilai & keterangan Admin PRP berhasil disimpan pada periode ${activeForm.period || 'aktif'}.`);
    } catch (err) {
      showToast(err.message || 'Gagal menyimpan override Admin PRP.');
    }
  };

  const handleSaveAdminUnitChanges = () => {
    if (!isAdminUnitReview || !adminUnitContext?.formId || !adminUnitContext?.email) return;
    try {
      saveUnitKpiByAdmin(adminUnitContext.formId, adminUnitContext.email, unitUser, {
        values,
        notes,
      });
      setHasUnsavedUnitEdit(false);
      showToast(`Perubahan isian & keterangan ${adminUnitContext.unitName || adminUnitContext.email} berhasil disimpan dan disinkronkan.`);
    } catch (err) {
      showToast(err.message || 'Gagal menyimpan perubahan unit oleh Admin PRP.');
    }
  };

  const handleSaveItemRevision = (itemId, comment, resolved = false, targetColumn = '') => {
    const fId = adminUnitContext?.formId || activeForm?.id || unitForm?.id;
    if (!isAdminPrp || !fId) return;
    try {
      const res = saveKpiRevisionComment(fId, unitUser, {
        scope: 'ITEM',
        targetId: itemId,
        targetColumn,
        targetEmail: isAdminUnitReview ? adminUnitContext.email : '',
        comment,
        resolved,
      });
      if (resolved || !String(comment || '').trim()) {
        showToast('Catatan revisi baris indikator ditandai selesai.');
      } else {
        const recipientsText = res.notifiedEmails?.length ? res.notifiedEmails.join(', ') : 'akun PIC terkait';
        showToast(`Catatan revisi disimpan ke Notifikasi In-App & Outbox Audit Email untuk ${recipientsText}.`);
      }
    } catch (err) {
      showToast(err.message || 'Gagal menyimpan catatan revisi baris.');
    }
  };

  const handleSaveSectionRevision = (sectionCode, comment, resolved = false, targetColumn = '') => {
    const fId = adminUnitContext?.formId || activeForm?.id || unitForm?.id;
    if (!isAdminPrp || !fId) return;
    try {
      const res = saveKpiRevisionComment(fId, unitUser, {
        scope: 'SECTION',
        targetId: sectionCode,
        targetColumn,
        targetEmail: isAdminUnitReview ? adminUnitContext.email : '',
        comment,
        resolved,
      });
      setSectionRevComposer({ code: null, text: '', targetColumn: 'Semua Kolom Baris' });
      if (resolved || !String(comment || '').trim()) {
        showToast(`Catatan revisi Bagian ${sectionCode} ditandai selesai.`);
      } else {
        const recipientsText = res.notifiedEmails?.length ? res.notifiedEmails.join(', ') : 'akun PIC terkait';
        showToast(`Catatan revisi Bagian ${sectionCode} disimpan ke Notifikasi In-App & Outbox Audit Email untuk ${recipientsText}.`);
      }
    } catch (err) {
      showToast(err.message || 'Gagal menyimpan catatan revisi bagian.');
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined' || !containerRef.current) return undefined;
    let params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return undefined;
    }
    const focusItem = params.get('focusItem');
    const focusSection = params.get('focusSection');
    if (!focusItem && !focusSection) return undefined;

    const timer = setTimeout(() => {
      const escapeAttr = (val) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(String(val ?? ''))
        : String(val ?? '').replace(/["\\[\]]/g, '\\$&'));
      const selector = focusItem
        ? `[data-kpi-row-id="${escapeAttr(focusItem)}"]`
        : `[data-kpi-section-code="${escapeAttr(focusSection)}"]`;
      const targetEl = containerRef.current?.querySelector(selector);
      if (targetEl) {
        const inDialog = Boolean(containerRef.current?.closest('[role="dialog"], [aria-modal="true"]'));
        if (inDialog) {
          targetEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
        } else {
          smoothScrollTo(targetEl, { offset: -115, duration: 0.75, block: 'center' });
        }
        if (!prefersReducedMotion()) {
          gsap.fromTo(
            targetEl,
            { x: -6 },
            { x: 0, duration: 0.44, ease: 'expo.out', clearProps: 'transform' },
          );
        }
      }
    }, 320);
    return () => clearTimeout(timer);
  }, [governedSections]);

  const calculated = useMemo(() => {
    let totalFilledInputs = 0;
    let totalInvalidInputs = 0;
    let totalCompletedIndicators = 0;
    let totalIndicatorsCount = 0;
    let positiveScoreABC = 0;
    let penaltyScoreD = 0;

    let picFilledInputs = 0;
    let picInvalidInputs = 0;
    let picTotalInputs = 0;
    let picCompletedIndicators = 0;
    let picTotalIndicators = 0;
    let coPicTotalIndicators = 0;
    let picScoreTotal = 0;
    const missingEvidenceIndicators = [];
    const incompleteFormulaIndicators = [];
    const missingInputDetails = [];
    const invalidInputDetails = [];
    let firstProblemItemId = null;

    const valRules = readKpiValidationRules();
    let sysEvidenceRequired;
    try {
      sysEvidenceRequired = readScopedJson('prp_system_config', null)?.evidenceRequired;
    } catch {
      sysEvidenceRequired = undefined;
    }
    const requireEvidence = valRules.requireEvidenceOnSubmit !== false && sysEvidenceRequired !== false;

    const formulaContextValues = {
      ...emptyDefaults,
      ...(activeForm?.sharedValues || {}),
      ...(integratedBoard?.values || {}),
      ...effectiveValues,
    };

    const sections = governedSections.map((sec) => {
      let secScore = 0;
      let secCompleted = 0;

      const computedItems = sec.items.map((item) => {
        totalIndicatorsCount += 1;
        const canEditRow = editableItemIds.has(item.id);
        const isCoPicRow = coPicItemIds.has(item.id);
        if (isCoPicRow) coPicTotalIndicators += 1;
        const rowValues = isUnitMode && !canEditRow && !isCoPicRow ? effectiveValues : formulaContextValues;
        const result = computeKpiItem(item, rowValues, sec.isPenaltySection, governedSections);
        const itemExcelMeta = excelRowMap.itemRowInfo.get(item.id);
        const itemMissingCoords = [];
        const itemInvalidCoords = [];

        result.parsedSubs.forEach((sub, sIdx) => {
          const subRow = itemExcelMeta?.subRows?.[sIdx] ?? (itemExcelMeta?.startRow ? itemExcelMeta.startRow + sIdx : null);
          const coordLabel = subRow ? `E${subRow}` : `Isian ${sIdx + 1}`;
          if (sub.isFilled) totalFilledInputs += 1;
          if (sub.isInvalid) totalInvalidInputs += 1;
          if (canEditRow) {
            picTotalInputs += 1;
            if (sub.isFilled) picFilledInputs += 1;
            else itemMissingCoords.push(coordLabel);
            if (sub.isInvalid) {
              picInvalidInputs += 1;
              itemInvalidCoords.push(coordLabel);
            }
          } else if (!isUnitMode) {
            if (!sub.isFilled) itemMissingCoords.push(coordLabel);
            if (sub.isInvalid) itemInvalidCoords.push(coordLabel);
          }
        });
        if (result.ratioPercent !== null && result.weightedScore !== null) {
          secCompleted += 1;
          totalCompletedIndicators += 1;
          secScore += result.weightedScore;
        }
        if (canEditRow) {
          picTotalIndicators += 1;
          if (itemMissingCoords.length > 0) {
            missingInputDetails.push(`${sec.code}.${item.no} (${itemMissingCoords.join(', ')})`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
          if (itemInvalidCoords.length > 0) {
            invalidInputDetails.push(`${sec.code}.${item.no} (${itemInvalidCoords.join(', ')})`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
          if (result.ratioPercent !== null && result.weightedScore !== null) {
            picCompletedIndicators += 1;
            picScoreTotal += result.weightedScore;
          } else if (result.parsedSubs.every((s) => s.isFilled && !s.isInvalid)) {
            incompleteFormulaIndicators.push(`${sec.code}.${item.no}`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
          const hasRowEvidence = (ownEvidenceByItem[item.id] || []).length > 0;
          if (requireEvidence && (normalizePicCodes(item.pics).length > 0 || sysEvidenceRequired === true) && !hasRowEvidence) {
            missingEvidenceIndicators.push(`${sec.code}.${item.no}`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
        } else if (!isUnitMode) {
          if (itemMissingCoords.length > 0) {
            missingInputDetails.push(`${sec.code}.${item.no} (${itemMissingCoords.join(', ')})`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
          if (itemInvalidCoords.length > 0) {
            invalidInputDetails.push(`${sec.code}.${item.no} (${itemInvalidCoords.join(', ')})`);
            if (!firstProblemItemId) firstProblemItemId = item.id;
          }
        }
        return { ...item, ...result, canEditRow, isCoPicRow };
      });

      if (sec.isPenaltySection) {
        penaltyScoreD += secScore;
      } else {
        positiveScoreABC += secScore;
      }

      return {
        ...sec,
        items: computedItems,
        secScore,
        secCompleted,
        secTotalItems: sec.items.length,
      };
    });

    const maxPositiveScore = computeKpiMaxPositiveScore(governedSections);
    const netTotalScore = clampInstitutionTotalScore(positiveScoreABC + penaltyScoreD, maxPositiveScore);
    const activeTotalInputs = isUnitMode ? picTotalInputs : orderedKeys.length;
    const activeFilledInputs = isUnitMode ? picFilledInputs : totalFilledInputs;
    const completionRatio = activeTotalInputs > 0 ? activeFilledInputs / activeTotalInputs : 0;

    return {
      sections,
      totalFilledInputs,
      totalInvalidInputs,
      totalInputsCount: orderedKeys.length,
      totalCompletedIndicators,
      totalIndicatorsCount,
      positiveScoreABC,
      penaltyScoreD,
      maxPositiveScore,
      netTotalScore,
      completionRatio,
      picFilledInputs,
      picInvalidInputs,
      picTotalInputs,
      picCompletedIndicators,
      picTotalIndicators,
      coPicTotalIndicators,
      picNetScore: clampInstitutionTotalScore(picScoreTotal, maxPositiveScore),
      missingEvidenceIndicators,
      incompleteFormulaIndicators,
      missingInputDetails,
      invalidInputDetails,
      firstProblemItemId,
    };
  }, [effectiveValues, emptyDefaults, activeForm?.sharedValues, integratedBoard?.values, governedSections, orderedKeys, editableItemIds, coPicItemIds, ownEvidenceByItem, isUnitMode, excelRowMap]);

  const isCoPicOnlyUnit = Boolean(
    isUnitMode
    && calculated.picTotalIndicators === 0
    && calculated.coPicTotalIndicators > 0,
  );

  // Unit Co-PIC-only (0 PIC Utama) otomatis dibuka ke tab Info Kolaborasi Co-PIC;
  // SPI tetap bebas beralih antara Tugas PIC Utama (D.6) dan Info Kolaborasi Co-PIC (D.5).
  useEffect(() => {
    if (isCoPicOnlyUnit && rowScopeFilter !== 'CO_PIC') {
      setRowScopeFilter('CO_PIC');
    }
  }, [isCoPicOnlyUnit, rowScopeFilter]);

  const lastMetricsJsonRef = useRef('');
  useEffect(() => {
    if (onMetricsUpdate) {
      const secA = calculated.sections[0];
      const secB = calculated.sections[1];
      const secC = calculated.sections[2];
      const secD = calculated.sections[3];
      const sourceSections = isUnitMode
        ? calculated.sections
            .map((sec) => {
              const unitItems = sec.items.filter((it) => it.canEditRow);
              const unitWeight = unitItems.reduce((sum, it) => sum + (Number(it.bobot) || 0), 0);
              return {
                ...sec,
                totalWeight: unitWeight,
                weightDisplay: formatIndonesianNumber(unitWeight, 2),
                secScore: unitItems.reduce((sum, it) => sum + (it.weightedScore || 0), 0),
                secCompleted: unitItems.filter((it) => it.ratioPercent !== null).length,
                secTotalItems: unitItems.length,
              };
            })
            .filter((sec) => sec.secTotalItems > 0)
        : calculated.sections;

      const payload = {
        totalBobot: isUnitMode
          ? sourceSections.reduce((sum, sec) => sum + Math.max(0, Number(sec.totalWeight) || 0), 0)
          : calculated.maxPositiveScore,
        totalScore: isUnitMode ? calculated.picNetScore : calculated.netTotalScore,
        positiveScoreABC: calculated.positiveScoreABC,
        penaltyScoreD: calculated.penaltyScoreD,
        filledCount: isUnitMode ? calculated.picCompletedIndicators : calculated.totalCompletedIndicators,
        totalCount: isUnitMode ? calculated.picTotalIndicators : calculated.totalIndicatorsCount,
        filledInputsCount: isUnitMode ? calculated.picFilledInputs : calculated.totalFilledInputs,
        totalInputsCount: isUnitMode ? calculated.picTotalInputs : calculated.totalInputsCount,
        picTotalIndicators: calculated.picTotalIndicators,
        picCompletedIndicators: calculated.picCompletedIndicators,
        picNetScore: calculated.picNetScore,
        scoreA: secA?.secScore || 0,
        scoreB: secB?.secScore || 0,
        scoreC: secC?.secScore || 0,
        scoreD: secD?.secScore || 0,
        sectionScores: sourceSections.map((sec) => ({
          code: sec.code,
          title: sec.title,
          weight: Number(sec.totalWeight) || 0,
          weightDisplay: sec.weightDisplay,
          score: sec.secScore,
          isPenaltySection: Boolean(sec.isPenaltySection),
          completed: sec.secCompleted,
          total: sec.secTotalItems,
        })),
      };
      const serialized = JSON.stringify(payload);
      if (serialized !== lastMetricsJsonRef.current) {
        lastMetricsJsonRef.current = serialized;
        onMetricsUpdate(payload);
      }
    }
  }, [calculated, onMetricsUpdate, isUnitMode]);

  const sectionsStructureKey = useMemo(
    () => governedSections.map((sec) => `${sec.code}:${sec.items.map((item) => item.id).join(',')}`).join('|'),
    [governedSections],
  );

  const availableSectionsForTabs = useMemo(() => {
    if (isUnitMode && rowScopeFilter === 'CO_PIC') {
      return governedSections
        .map((sec) => {
          const coItems = sec.items.filter((item) => coPicItemIds.has(item.id));
          const coWeight = coItems.reduce((sum, it) => sum + (Number(it.bobot) || 0), 0);
          return {
            ...sec,
            items: coItems,
            totalWeight: coWeight,
            weightDisplay: formatIndonesianNumber(coWeight, 2),
          };
        })
        .filter((sec) => sec.items.length > 0);
    }
    if (!isUnitMode && !(isAdminUnitReview && rowScopeFilter === 'MY_PIC')) return governedSections;
    return governedSections
      .map((sec) => {
        const unitItems = sec.items.filter((item) => editableItemIds.has(item.id));
        const unitWeight = unitItems.reduce((sum, it) => sum + (Number(it.bobot) || 0), 0);
        return {
          ...sec,
          items: unitItems,
          totalWeight: unitWeight,
          weightDisplay: formatIndonesianNumber(unitWeight, 2),
        };
      })
      .filter((sec) => sec.items.length > 0);
  }, [governedSections, isUnitMode, isAdminUnitReview, rowScopeFilter, editableItemIds, coPicItemIds]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return undefined;
    const inDialog = Boolean(root.closest('[role="dialog"], [aria-modal="true"]'));
    if (inDialog) {
      const modalTargets = gsap.utils.toArray('.kpi-sheet-hero, .kpi-sheet-summary-card', root);
      if (!modalTargets.length) return undefined;
      if (prefersReducedMotion()) {
        gsap.set(modalTargets, { opacity: 1, clearProps: 'transform' });
        return undefined;
      }
      const tween = gsap.fromTo(
        modalTargets,
        { opacity: 0, y: 10 },
        {
          opacity: 1,
          y: 0,
          duration: 0.34,
          stagger: 0.04,
          ease: 'expo.out',
          clearProps: 'transform',
          overwrite: 'auto',
        },
      );
      return () => {
        tween.kill();
      };
    }
    return runArchitecturalMotion(root, {
      heroSelector: '.kpi-sheet-hero',
      revealGroups: [{ selector: '.kpi-sheet-summary-card', stagger: 0.05 }],
    });
  }, []);

  useGSAP(() => {
    const root = containerRef.current;
    if (!root) return;
    const prefersReduced = prefersReducedMotion();
    const inDialog = Boolean(root.closest('[role="dialog"], [aria-modal="true"]'));
    const scrollerEl = !inDialog ? resolveScrollContainer(root) : null;

    const foundTabIdx = availableSectionsForTabs.findIndex((sec) => sec.code === activeSectionTab);
    const tabIdx = activeSectionTab === 'ALL' || foundTabIdx < 0 ? 0 : foundTabIdx + 1;
    if (tabPillRef.current) {
      if (prefersReduced) {
        gsap.set(tabPillRef.current, { xPercent: tabIdx * 100 });
      } else {
        gsap.to(tabPillRef.current, {
          xPercent: tabIdx * 100,
          duration: 0.45,
          ease: 'expo.out',
          overwrite: 'auto',
        });
      }
    }

    const sectionCards = gsap.utils.toArray('.ledger-section-card', root);
    if (prefersReduced) {
      if (sectionCards.length) {
        gsap.set(sectionCards, { opacity: 1, clearProps: 'transform' });
      }
      return;
    }

    if (sectionCards.length) {
      gsap.fromTo(
        sectionCards,
        { y: 12, opacity: 0.9 },
        {
          y: 0,
          opacity: 1,
          duration: 0.38,
          stagger: 0.05,
          ease: 'expo.out',
          clearProps: 'transform',
          overwrite: 'auto',
        },
      );
    }

    if (scrollerEl && scrollerEl !== window && scrollReadBarRef.current) {
      gsap.fromTo(
        scrollReadBarRef.current,
        { scaleX: 0 },
        {
          scaleX: 1,
          ease: 'none',
          transformOrigin: 'left center',
          scrollTrigger: {
            trigger: root,
            scroller: scrollerEl,
            start: 'top top',
            end: 'bottom bottom',
            scrub: 0.4,
          },
        },
      );
    }

    ScrollTrigger.refresh();
  }, { dependencies: [activeSectionTab, sectionsStructureKey, rowScopeFilter], scope: containerRef });

  useEffect(() => {
    if (activeSectionTab !== 'ALL' && !availableSectionsForTabs.some((sec) => sec.code === activeSectionTab)) {
      setActiveSectionTab('ALL');
    }
  }, [activeSectionTab, availableSectionsForTabs]);

  useGSAP(() => {
    if (!fillProgressRef.current) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      gsap.set(fillProgressRef.current, { scaleX: calculated.completionRatio });
      return;
    }
    gsap.to(fillProgressRef.current, {
      scaleX: calculated.completionRatio,
      duration: 0.65,
      ease: 'expo.out',
    });
  }, { dependencies: [calculated.completionRatio], scope: containerRef });

  const handleCellChange = (key, val) => {
    if (readOnly) return;
    if ((isUnitMode || isAdminUnitReview) && !editableSubKeys.has(key)) return;
    if (!isAdminUnitReview && (workflow.status === WORKFLOW_STATUS.SUBMITTED || workflow.status === WORKFLOW_STATUS.APPROVED)) return;

    isSimulationFillRef.current = false;
    userDraftDirtyRef.current = true;
    setSubmitValidationError('');
    setDirtyValueKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    const nextValues = { ...values, [key]: val };
    setValues(nextValues);
    if (isAdminUnitReview) {
      setHasUnsavedUnitEdit(true);
      onAdminUnitDraftChange?.({ values: nextValues, notes });
    }
    setWorkflow((prev) => ({
      ...prev,
      status: prev.status === WORKFLOW_STATUS.NOT_STARTED ? WORKFLOW_STATUS.DRAFT : prev.status,
    }));
  };

  const handleNoteChange = (itemId, text) => {
    if (readOnly) return;
    if ((isUnitMode || isAdminUnitReview) && !editableItemIds.has(itemId)) return;
    if (!isAdminUnitReview && (workflow.status === WORKFLOW_STATUS.SUBMITTED || workflow.status === WORKFLOW_STATUS.APPROVED)) return;
    isSimulationFillRef.current = false;
    userDraftDirtyRef.current = true;
    setDirtyNoteIds((prev) => {
      if (prev.has(itemId)) return prev;
      const next = new Set(prev);
      next.add(itemId);
      return next;
    });
    const nextNotes = { ...notes, [itemId]: text };
    setNotes(nextNotes);
    if (isAdminUnitReview) {
      setHasUnsavedUnitEdit(true);
      onAdminUnitDraftChange?.({ values, notes: nextNotes });
    }
    setWorkflow((prev) => ({
      ...prev,
      status: prev.status === WORKFLOW_STATUS.NOT_STARTED ? WORKFLOW_STATUS.DRAFT : prev.status,
    }));
  };

  const handleAddRowEvidence = async (payload) => {
    setSubmitValidationError('');
    setUploadingEvidenceCount((c) => c + 1);
    try {
      let finalPayload = payload;
      if (payload?.kind === 'file' && (payload.dataUrl || payload.rawFile) && !payload.fileId) {
        const targetEmail = isAdminUnitReview && adminUnitContext?.email
          ? adminUnitContext.email
          : (unitUser?.email || '');
        const targetUnitCode = isAdminUnitReview
          ? (adminUnitContext?.picCodes?.[0] || adminUnitContext?.unit || 'ADMIN')
          : (unitUser?.picCodes?.[0] || unitUser?.unit || 'UNIT');
        const uploaded = await uploadEvidenceFileToServer(payload, {
          period: activeForm?.period || unitForm?.period || '2026',
          unitCode: targetUnitCode,
          ownerEmail: targetEmail,
          indicatorId: payload.indicatorId || 'UMUM',
        });
        const { rawFile: _omitRawFile, ...restPayload } = payload;
        finalPayload = { ...restPayload, ...uploaded };
      }

      if (isAdminUnitReview && adminUnitContext?.formId && adminUnitContext?.email) {
        addUnitEvidenceByAdmin(adminUnitContext.formId, adminUnitContext.email, unitUser, finalPayload);
        // Jalankan sinkronisasi ke server tanpa menahan panel unggah tetap tersangkut setelah kartu bukti sudah tampil
        const pushPromise = flushPendingStorePushNow().catch(() => undefined);
        pendingEvidencePushRef.current = pushPromise;
        return;
      }
      if (isUnitMode && unitForm) {
        // Ambil formId terbaru dari store jika bootstrap mengganti form.id selama unggah berlangsung
        const latestWorkflow = readKpiWorkflow();
        const latestFormForUnit = latestWorkflow.forms?.find((f) => f.id === unitForm.id)
          || getFormForPeriod(unitForm.period || activeForm?.period || '2026', latestWorkflow)
          || unitForm;
        addUnitEvidence(latestFormForUnit.id, unitUser, finalPayload);
        // Jalankan sinkronisasi latar belakang tanpa memblokir penutupan panel unggah setelah biner & metadata tersimpan
        const pushPromise = flushPendingStorePushNow().catch(() => undefined);
        pendingEvidencePushRef.current = pushPromise;
        return;
      }
      if (!finalPayload.label?.trim()) {
        throw new Error('Judul bukti wajib diisi.');
      }
      if (finalPayload.kind !== 'file') {
        let parsed;
        try {
          parsed = new URL(finalPayload.url);
        } catch {
          throw new Error('URL bukti tidak valid.');
        }
        if (parsed.protocol !== 'https:') {
          throw new Error('Gunakan URL HTTPS yang valid.');
        }
      }
      setLocalEvidenceList((prev) => [
        ...prev,
        {
          id: createId('local_ev'),
          indicatorId: finalPayload.indicatorId,
          kind: finalPayload.kind,
          label: finalPayload.label.trim(),
          url: finalPayload.url || '',
          fileName: finalPayload.fileName || '',
          mimeType: finalPayload.mimeType || '',
          fileSize: finalPayload.fileSize || 0,
          dataUrl: finalPayload.dataUrl || '',
          fileId: finalPayload.fileId || '',
          fileUrl: finalPayload.fileUrl || '',
          folderPath: finalPayload.folderPath || '',
          sha256: finalPayload.sha256 || '',
          storageMode: finalPayload.storageMode || '',
          status: 'PENDING',
          ownerUnit: unitUser?.unit || unitUser?.name || 'Simulasi PRP',
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setUploadingEvidenceCount((c) => Math.max(0, c - 1));
    }
  };

  const [actionConfirmDialog, setActionConfirmDialog] = useState(null);

  useEffect(() => {
    if (!actionConfirmDialog) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape' || event.keyCode === 27) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        setActionConfirmDialog(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [actionConfirmDialog]);

  useEffect(() => {
    if (!hasUnsavedUnitEdit || typeof window === 'undefined') return undefined;
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedUnitEdit]);

  const executeRemoveRowEvidence = (evidenceId) => {
    if (isAdminUnitReview && adminUnitContext?.formId && adminUnitContext?.email) {
      removeUnitEvidenceByAdmin(adminUnitContext.formId, adminUnitContext.email, unitUser, evidenceId);
      return;
    }
    if (isUnitMode && unitForm) {
      removeUnitEvidence(unitForm.id, unitUser, evidenceId);
      return;
    }
    setLocalEvidenceList((prev) => prev.filter((ev) => ev.id !== evidenceId));
  };

  const handleRemoveRowEvidence = (evidenceId) => {
    const found = ownEvidenceList.find((ev) => ev.id === evidenceId);
    setActionConfirmDialog({
      title: 'Hapus Dokumen Bukti Capaian',
      message: `Hapus bukti "${found?.label || evidenceId}" dari baris indikator ini?`,
      confirmLabel: 'Ya, Hapus Bukti',
      danger: true,
      onConfirm: () => executeRemoveRowEvidence(evidenceId),
    });
  };

  const handleUpdateRowEvidence = async (evidenceId, metadata) => {
    if (!isAdminUnitReview || !adminUnitContext?.formId || !adminUnitContext?.email) return;
    let finalMeta = metadata;
    if (metadata?.kind === 'file' && (metadata.dataUrl || metadata.rawFile) && !metadata.fileId) {
      const existingEv = readUnitEvidence(adminUnitContext.formId, adminUnitContext.email).find((e) => e.id === evidenceId);
      const uploaded = await uploadEvidenceFileToServer(metadata, {
        period: activeForm?.period || '2026',
        unitCode: adminUnitContext?.picCodes?.[0] || adminUnitContext?.unit || 'PRP',
        ownerEmail: adminUnitContext.email,
        indicatorId: metadata.indicatorId || existingEv?.indicatorId || 'UMUM',
      });
      const { rawFile: _omitRawFile, ...restMeta } = metadata;
      finalMeta = { ...restMeta, ...uploaded };
    }
    const updated = updateUnitEvidenceByAdmin(adminUnitContext.formId, adminUnitContext.email, unitUser, evidenceId, finalMeta);
    flushPendingStorePushNow().catch(() => undefined);
    if (previewEvidence?.id === evidenceId) {
      setPreviewEvidence(updated);
    }
    showToast(`Bukti "${updated.label}" berhasil diperbarui oleh Admin PRP.`);
  };

  const handleReviewRowEvidence = (evidenceId, status, reviewNote) => {
    if (!isAdminUnitReview || !adminUnitContext?.formId || !adminUnitContext?.email) return;
    reviewUnitEvidence(adminUnitContext.formId, adminUnitContext.email, evidenceId, status, reviewNote, unitUser);
    if (previewEvidence?.id === evidenceId) {
      const latestEv = readUnitEvidence(adminUnitContext.formId, adminUnitContext.email).find((ev) => ev.id === evidenceId);
      if (latestEv) setPreviewEvidence(latestEv);
    }
    if (status === 'NEEDS_REVISION') {
      showToast('Catatan revisi bukti/gambar disimpan ke Notifikasi In-App & Outbox Audit Email unit.');
    } else if (status === 'VERIFIED') {
      showToast('Bukti capaian ditandai Terverifikasi oleh Admin PRP.');
    } else {
      showToast('Status bukti diperbarui oleh Admin PRP.');
    }
  };

  const navigableKeys = useMemo(
    () => (isUnitMode || isAdminUnitReview ? orderedKeys.filter((k) => editableSubKeys.has(k)) : orderedKeys),
    [isUnitMode, isAdminUnitReview, orderedKeys, editableSubKeys],
  );

  const handleKeyDown = (e, currentKey) => {
    const idx = navigableKeys.indexOf(currentKey);
    if (idx === -1) return;

    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextKey = navigableKeys[idx + 1];
      if (nextKey && inputRefs.current[nextKey]) {
        inputRefs.current[nextKey].focus();
        inputRefs.current[nextKey].select();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevKey = navigableKeys[idx - 1];
      if (prevKey && inputRefs.current[prevKey]) {
        inputRefs.current[prevKey].focus();
        inputRefs.current[prevKey].select();
      }
    }
  };

  const handleJumpToNextEmptyInput = () => {
    if (readOnly || isLocked) return;
    const emptyKey = navigableKeys.find((k) => String(effectiveValues[k] ?? '').trim() === '');
    const targetKey = emptyKey || navigableKeys[0];
    if (!targetKey) {
      showToast('Tidak ada kolom input aktif untuk akun ini.');
      return;
    }
    const needsScopeSwitch = isUnitMode && rowScopeFilter === 'CO_PIC';
    const needsTabSwitch = activeSectionTab !== 'ALL';
    if (needsScopeSwitch) setRowScopeFilter('MY_PIC');
    if (needsTabSwitch) setActiveSectionTab('ALL');
    window.setTimeout(() => {
      const inputEl = inputRefs.current[targetKey];
      if (!inputEl) return;
      const rowTarget = inputEl.closest('tr') || inputEl.closest('.kpi-indicator-tbody') || inputEl;
      const inDialog = Boolean(containerRef.current?.closest('[role="dialog"], [aria-modal="true"]'));
      if (inDialog) {
        rowTarget.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      } else {
        smoothScrollTo(rowTarget, { offset: -120, duration: 0.75, block: 'center' });
      }
      inputEl.focus({ preventScroll: true });
      if (rowTarget && !prefersReducedMotion()) {
        gsap.fromTo(
          rowTarget,
          { x: -6 },
          { x: 0, duration: 0.42, ease: 'expo.out', clearProps: 'transform' },
        );
      }
    }, needsScopeSwitch || needsTabSwitch ? 45 : 0);
  };

  const handleFillSample = () => {
    if (readOnly) return;
    if (workflow.status === WORKFLOW_STATUS.SUBMITTED || workflow.status === WORKFLOW_STATUS.APPROVED) return;
    const presetSamples = {
      'a_1a_num': '1850',
      'a_1a_den': '2000',
      'a_1b_num': '94,5',
      'a_1b_den': '100',
      'a_2_num': '76,25',
      'a_2_den': '80',
      'a_3_num': '82,4',
      'a_3_den': '95',
      'a_4_num': '21,5',
      'a_4_den': '95',
      'a_5_num': '78,8',
      'a_5_den': '90',
      'a_6_num': '48',
      'a_6_den': '50',
      'b_1a_1': '420',
      'b_1a_2': '85',
      'b_1a_3': '60',
      'b_1a_4': '25',
      'b_1a_5': '45',
      'b_1a_6': '35',
      'b_1a_resp': '950',
      'b_1b_val': '96',
      'b_2_val': '128',
      'b_3_val': '3,68',
      'b_4_val': '3,75',
      'b_5_val': '2',
      'b_6_orang': '285',
      'b_6_pemda': '14',
      'c_1_val': '96,5',
      'c_2a_val': '132',
      'c_2b_val': '240',
      'c_2c_num': '72',
      'c_2c_den': '250',
      'c_2d_val': '54',
      'c_2e_val': '58',
      'c_2f_val': '68',
      'c_2g_val': '2',
      'c_3_num': '118',
      'c_3_den': '195',
      'c_4_bkan': '38',
      'c_4_bpkl': '29',
      'd_1_date': '25-Nov-26',
      'd_2_date': '26-Mar-26',
      'd_3_sem1': '20-Jul-26',
      'd_3_sem2': '22-Jan-27',
      'd_4_val': '100',
      'd_5_un': '0',
      'd_5_tot': '24',
    };
    const nextValues = { ...values };
    const nextNotes = { ...notes };
    const simulatedEvidenceItems = [];
    governedSections.forEach((sec) => sec.items.forEach((item) => {
      if (isUnitMode && !editableItemIds.has(item.id)) return;
      item.subrows.forEach((sub, subIndex) => {
        if (presetSamples[sub.key] !== undefined) {
          nextValues[sub.key] = presetSamples[sub.key];
        } else if (sub.isTextInput) {
          nextValues[sub.key] = (subIndex === 1 ? item.deadlinesISO?.[1] : item.deadlinesISO?.[0] || item.deadlineISO) || '2026-06-30';
        } else {
          const target = Number(item.targetNum) || 100;
          nextValues[sub.key] = formatIndonesianNumber(subIndex === 0 ? target * 0.85 : target, 2);
        }
      });
      if (!String(nextNotes[item.id] ?? '').trim()) {
        nextNotes[item.id] = `Realisasi capaian indikator ${sec.code}.${item.no} telah diverifikasi unit (${formatPicDisplay(item.pics, item.picDisplay) || 'PIC'}).`;
      }
      if ((ownEvidenceByItem[item.id] || []).length === 0) {
        simulatedEvidenceItems.push({ secCode: sec.code, item });
      }
    }));
    if (!isUnitMode && isAdminPrp) {
      isSimulationFillRef.current = true;
    }
    setValues(nextValues);
    setNotes(nextNotes);
    if (isUnitMode && unitForm && unitUser && simulatedEvidenceItems.length > 0) {
      simulatedEvidenceItems.forEach(({ secCode, item }) => {
        try {
          const fileSlug = `${secCode.toLowerCase()}-${String(item.no).toLowerCase()}`;
          const pdfDataUrl = buildValidKpiPdfDataUrl(
            'DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN',
            `Indikator ${secCode}.${item.no} (${formatPicDisplay(item.pics, item.picDisplay) || 'PIC'})`,
          );
          addUnitEvidence(unitForm.id, unitUser, {
            indicatorId: item.id,
            kind: 'file',
            label: `Bukti Capaian ${secCode}.${item.no} (${formatPicDisplay(item.pics, item.picDisplay) || 'PIC'})`,
            fileName: `bukti-kpi-${fileSlug}.pdf`,
            mimeType: 'application/pdf',
            fileSize: Math.floor(((pdfDataUrl.split(',')[1] || '').length * 3) / 4),
            dataUrl: pdfDataUrl,
          });
        } catch {
          // Abaikan bila lampiran simulasi ditolak karena pembatasan periode
        }
      });
    } else if (!isUnitMode && simulatedEvidenceItems.length > 0) {
      setLocalEvidenceList((prev) => {
        const nextList = [...prev];
        simulatedEvidenceItems.forEach(({ secCode, item }) => {
          if (!nextList.some((ev) => ev.indicatorId === item.id)) {
            const fileSlug = `${secCode.toLowerCase()}-${String(item.no).toLowerCase()}`;
            const pdfDataUrl = buildValidKpiPdfDataUrl(
              'DOKUMEN BUKTI EVIDEN KPI - PERFORMA ITPLN',
              `Indikator ${secCode}.${item.no} (${formatPicDisplay(item.pics, item.picDisplay) || 'PIC'})`,
            );
            nextList.push({
              id: createId('ev-local'),
              indicatorId: item.id,
              kind: 'file',
              label: `Bukti Capaian ${secCode}.${item.no} (${formatPicDisplay(item.pics, item.picDisplay) || 'PIC'})`,
              fileName: `bukti-kpi-${fileSlug}.pdf`,
              mimeType: 'application/pdf',
              fileSize: Math.floor(((pdfDataUrl.split(',')[1] || '').length * 3) / 4),
              dataUrl: pdfDataUrl,
              status: 'PENDING',
              uploadedAt: new Date().toISOString(),
            });
          }
        });
        return nextList;
      });
    }
    setWorkflow((prev) => ({ ...prev, status: WORKFLOW_STATUS.DRAFT, revisionNote: '' }));
    showToast(
      isUnitMode
        ? `Nilai simulasi, keterangan, dan bukti tautan diterapkan pada ${calculated.picTotalIndicators} indikator PIC Anda.`
        : 'Data simulasi demo diterapkan pada seluruh indikator.',
    );
  };

  const executeReset = () => {
    setValues(emptyDefaults);
    setNotes({});
    setDirtyValueKeys(new Set());
    setDirtyNoteIds(new Set());
    setSubmitValidationError('');
    setLocalEvidenceList([]);
    try {
      localStorage.removeItem(valuesKey);
      localStorage.removeItem(notesKey);
      localStorage.removeItem(workflowKey);
    } catch {
      // Penyimpanan lokal tidak tersedia
    }
    setWorkflow((prev) => ({ ...prev, status: WORKFLOW_STATUS.NOT_STARTED, revisionNote: '' }));
    showToast(
      isAdminPrp && !isUnitMode
        ? 'Seluruh data periode telah direset oleh Admin PRP kembali ke kondisi semula (0,00).'
        : 'Draf isian, keterangan, dan lampiran belum terkirim telah dikosongkan.',
    );
  };

  const handleReset = () => {
    if (readOnly) return;
    if (workflow.status === WORKFLOW_STATUS.SUBMITTED || workflow.status === WORKFLOW_STATUS.APPROVED || workflow.status === 'LOCKED') return;
    if (isUnitMode) {
      setActionConfirmDialog({
        title: 'Kosongkan Draf Isian Unit',
        message: 'Kosongkan seluruh draf angka capaian, catatan/keterangan unit, dan lampiran bukti yang belum terverifikasi pada indikator unit Anda? (Bukti yang sudah berstatus Terverifikasi oleh Admin tetap dipertahankan.)',
        confirmLabel: 'Ya, Kosongkan Draf',
        danger: true,
        onConfirm: async () => {
          clearingDraftRef.current = true;
          if (autosaveTimerRef.current) {
            clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = null;
          }
          if (pendingEvidencePushRef.current) {
            try {
              await pendingEvidencePushRef.current;
            } catch {
              // Lanjutkan pembersihan draf
            }
          }
          userDraftDirtyRef.current = false;
          const cleared = { ...values };
          editableSubKeys.forEach((k) => { cleared[k] = ''; });
          const clearedNotes = { ...notes };
          editableItemIds.forEach((id) => { delete clearedNotes[id]; });
          setValues(cleared);
          setNotes(clearedNotes);
          setDirtyNoteIds(new Set(editableItemIds));
          if (unitForm && unitUser) {
            const latestWorkflow = readKpiWorkflow();
            const latestFormForUnit = latestWorkflow.forms?.find((f) => f.id === unitForm.id)
              || getFormForPeriod(unitForm.period || activeForm?.period || '2026', latestWorkflow)
              || unitForm;
            clearUnitKpiDraft(latestFormForUnit.id, unitUser, { clearPendingEvidence: true });
          }
          try {
            localStorage.removeItem(valuesKey);
            localStorage.removeItem(notesKey);
            localStorage.removeItem(workflowKey);
          } catch {
            // Penyimpanan lokal tidak tersedia
          }
          setWorkflow((prev) => ({
            ...prev,
            status: ['NEEDS_REVISION', 'REJECTED'].includes(prev.status) ? prev.status : WORKFLOW_STATUS.NOT_STARTED,
            revisionNote: ['NEEDS_REVISION', 'REJECTED'].includes(prev.status) ? prev.revisionNote : '',
          }));
          try {
            const pushRes = await flushPendingStorePushNow();
            if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
              showToast('Draf dikosongkan lokal, namun sinkronisasi ke server pusat sedang tertunda. Tunggu sejenak lalu muat ulang.');
            } else {
              showToast('Draf angka capaian, catatan unit, dan bukti belum terverifikasi telah dikosongkan secara permanen.');
            }
          } catch {
            showToast('Draf angka capaian, catatan unit, dan bukti belum terverifikasi telah dikosongkan.');
          } finally {
            clearingDraftRef.current = false;
          }
        },
      });
      return;
    }
    if (isAdminPrp && activeForm?.id) {
      setActionConfirmDialog({
        title: 'Reset Data Periode ke Kondisi Awal',
        message: 'Reset seluruh data isian, submission unit, bukti capaian, dan override pada periode ini kembali ke kondisi awal (0,00)?',
        confirmLabel: 'Ya, Reset Data Periode',
        danger: true,
        onConfirm: () => {
          if (activeForm?.id) {
            resetAllFormKpiData(activeForm.id, unitUser);
          }
          executeReset();
        },
      });
      return;
    }
    executeReset();
  };

  const revealSubmitValidationError = (msg) => {
    setSubmitValidationError(msg);
    showToast(msg);
    window.setTimeout(() => {
      const alertEl = submitAlertRef.current;
      if (!alertEl) return;
      const inDialog = Boolean(containerRef.current?.closest('[role="dialog"], [aria-modal="true"]'));
      if (inDialog) {
        alertEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      } else {
        smoothScrollTo(alertEl, { offset: -96, duration: 0.65, block: 'center' });
      }
      alertEl.focus?.({ preventScroll: true });
    }, 25);
  };

  const executeSubmitNow = async () => {
    if (unitForm && isUnitMode) {
      try {
        // Pastikan push bukti latar belakang yang sedang berjalan selesai sebelum pengiriman final
        if (pendingEvidencePushRef.current) {
          await Promise.race([
            pendingEvidencePushRef.current.catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 6000)),
          ]);
        }
        const sanitized = {};
        editableSubKeys.forEach((k) => { sanitized[k] = effectiveValues[k] ?? ''; });
        const sanitizedNotes = {};
        editableItemIds.forEach((id) => {
          if (String(notes[id] ?? '').trim() !== '') sanitizedNotes[id] = notes[id];
        });
        const latestWorkflow = readKpiWorkflow();
        const latestFormForUnit = latestWorkflow.forms?.find((f) => f.id === unitForm.id)
          || getFormForPeriod(unitForm.period || activeForm?.period || '2026', latestWorkflow)
          || unitForm;
        const submittedRecord = submitUnitKpi(latestFormForUnit.id, unitUser, sanitized, { notes: sanitizedNotes });
        userDraftDirtyRef.current = false;
        setSubmitValidationError('');
        setWorkflow({ ...submittedRecord, history: submittedRecord.history || [] });
        const pushRes = await flushPendingStorePushNow();
        if (getAccessToken() && pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          showToast('Pengajuan tersimpan lokal, namun sinkronisasi ke server pusat sedang mencoba ulang otomatis. Jangan tutup tab sejenak.');
        } else {
          showToast('Capaian, bukti dukung, dan keterangan berhasil terintegrasi ke sistem pusat PRP.');
        }
      } catch (error) {
        revealSubmitValidationError(error.message || 'Gagal mengirim pengajuan KPI ke sistem pusat.');
      }
      return;
    }

    const submittedAt = new Date().toISOString();
    setSubmitValidationError('');
    setWorkflow((prev) => ({
      ...prev,
      status: WORKFLOW_STATUS.SUBMITTED,
      submittedAt,
      revisionNote: '',
      history: [
        ...(prev.history || []),
        { status: WORKFLOW_STATUS.SUBMITTED, at: submittedAt, note: 'Lembar kerja dikirim oleh PIC KPI Unit.' },
      ],
    }));
  };

  const handleSubmit = () => {
    if (readOnly || ['SUBMITTED', 'APPROVED', 'LOCKED'].includes(workflow.status)) return;
    try {
      if (uploadingEvidenceCount > 0) {
        revealSubmitValidationError('Unggahan bukti capaian masih berlangsung. Tunggu beberapa detik hingga kartu bukti selesai tersimpan lalu kirim ulang.');
        return;
      }

      const invalidCount = isUnitMode ? calculated.picInvalidInputs : calculated.totalInvalidInputs;
      const filledCount = isUnitMode ? calculated.picFilledInputs : calculated.totalFilledInputs;
      const requiredCount = isUnitMode ? calculated.picTotalInputs : calculated.totalInputsCount;

      if (isUnitMode && calculated.picTotalIndicators === 0) {
        revealSubmitValidationError('Pengajuan belum dapat dikirim: Akun ini belum memiliki penugasan baris indikator PIC Utama.');
        return;
      }

      // Baca bukti langsung dari workflow store terbaru agar tidak terblokir oleh memo yang belum sempat merender ulang
      let liveMissingEvidenceIndicators = calculated.missingEvidenceIndicators;
      if (isUnitMode && unitForm && unitUser?.email && liveMissingEvidenceIndicators.length > 0) {
        const freshWf = readKpiWorkflow();
        const freshForm = freshWf.forms?.find((f) => f.id === unitForm.id)
          || getFormForPeriod(unitForm.period || activeForm?.period || '2026', freshWf)
          || unitForm;
        const freshEv = readUnitEvidence(freshForm.id, unitUser.email, freshWf);
        const freshEvIds = new Set(freshEv.map((ev) => String(ev?.indicatorId || '')).filter(Boolean));
        const expectedMissingSet = new Set(calculated.missingEvidenceIndicators);
        const freshMissing = [];
        (governedSections || []).forEach((sec) => {
          (sec.items || []).forEach((it) => {
            const code = `${sec.code}.${it.no}`;
            if (editableItemIds.has(it.id) && expectedMissingSet.has(code) && !freshEvIds.has(String(it.id))) {
              freshMissing.push(code);
            }
          });
        });
        liveMissingEvidenceIndicators = freshMissing;
      }

      const problems = [];
      if (invalidCount > 0) {
        const detail = calculated.invalidInputDetails.slice(0, 6).join(', ');
        problems.push(`Format isian tidak valid pada ${invalidCount} sel${detail ? `: ${detail}` : ''}.`);
      }
      if (filledCount < requiredCount) {
        const missingCount = requiredCount - filledCount;
        const detail = calculated.missingInputDetails.slice(0, 6).join(', ');
        const more = calculated.missingInputDetails.length > 6 ? ` (+${calculated.missingInputDetails.length - 6} indikator lainnya)` : '';
        problems.push(`Masih ada ${missingCount} ${showExcelFormulaColumn ? 'sel isian wajib [E]' : 'kolom isian wajib'} yang kosong${detail ? ` pada indikator: ${detail}${more}` : ''}.`);
      }
      if (isUnitMode && calculated.incompleteFormulaIndicators.length > 0) {
        problems.push(`Perhitungan rumus belum terdefinisi (pastikan pembagi tidak nol) pada indikator: ${calculated.incompleteFormulaIndicators.join(', ')}.`);
      }
      if (isUnitMode && liveMissingEvidenceIndicators.length > 0) {
        const evDetail = liveMissingEvidenceIndicators.slice(0, 8).join(', ');
        const evMore = liveMissingEvidenceIndicators.length > 8 ? ` (+${liveMissingEvidenceIndicators.length - 8} lainnya)` : '';
        problems.push(`${showExcelFormulaColumn ? 'Bukti capaian wajib [L]' : 'Bukti capaian wajib'} belum dilampirkan pada indikator: ${evDetail}${evMore}.`);
      }

      if (problems.length > 0) {
        revealSubmitValidationError(`Pengajuan belum dapat dikirim ke Sistem Pusat. ${problems.join(' ')}`);
        return;
      }

      setSubmitValidationError('');
      setActionConfirmDialog({
        title: 'Kirim Pengajuan KPI ke Sistem Pusat',
        message: 'Kirim seluruh capaian dan bukti dukung unit Anda untuk ditinjau serta disahkan oleh Admin? Selama proses review, isian baris akan dikunci sementara.',
        confirmLabel: 'Ya, Submit ke Admin',
        danger: false,
        onConfirm: executeSubmitNow,
      });
    } catch (err) {
      revealSubmitValidationError(err?.message || 'Gagal memvalidasi pengajuan KPI. Periksa kembali isian dan lampiran bukti Anda.');
    }
  };

  const effectiveWorkflow = isUnitMode && submission
    ? { ...submission, history: submission.history || [] }
    : workflow;

  readOnly = readOnly || (!isAdminUnitReview && ['LOCKED'].includes(effectiveWorkflow.status));
  const isLocked = readOnly || (!isAdminUnitReview && (effectiveWorkflow.status === WORKFLOW_STATUS.SUBMITTED || effectiveWorkflow.status === WORKFLOW_STATUS.APPROVED));
  const isReadyToSubmit = isUnitMode
    ? (
      calculated.picTotalIndicators > 0
      && calculated.picFilledInputs === calculated.picTotalInputs
      && calculated.picInvalidInputs === 0
      && calculated.incompleteFormulaIndicators.length === 0
      && calculated.missingEvidenceIndicators.length === 0
    )
    : (calculated.totalFilledInputs === calculated.totalInputsCount && calculated.totalInvalidInputs === 0);

  const workflowStatusLabel = ({ REJECTED: 'Ditolak Admin', LOCKED: 'Dikunci Final' })[effectiveWorkflow.status] || WORKFLOW_LABELS[effectiveWorkflow.status] || WORKFLOW_LABELS[WORKFLOW_STATUS.DRAFT];
  const workflowStatusTone = {
    [WORKFLOW_STATUS.NOT_STARTED]: { color: '#475569', background: '#F7FAFB', border: '#D8E4EA', icon: Clock3 },
    [WORKFLOW_STATUS.DRAFT]: { color: '#094E68', background: '#F7FAFB', border: '#B8CAD4', icon: History },
    [WORKFLOW_STATUS.SUBMITTED]: { color: '#14532D', background: '#F0FDF4', border: '#86EFAC', icon: CheckCircle2 },
    [WORKFLOW_STATUS.NEEDS_REVISION]: { color: '#78350F', background: '#FFFBEB', border: '#FCD34D', icon: AlertTriangle },
    [WORKFLOW_STATUS.APPROVED]: { color: '#094E68', background: '#EDF3F6', border: '#94B8C7', icon: ShieldCheck },
    REJECTED: { color: '#991B1B', background: '#FEF2F2', border: '#FCA5A5', icon: XCircle },
  }[effectiveWorkflow.status] || { color: '#094E68', background: '#F7FAFB', border: '#D8E4EA', icon: History };
  const WorkflowIcon = workflowStatusTone.icon;

  const getItemNotesAndEvidenceForExport = (item, isExcel = false) => {
    const esc = (value) => {
      const raw = String(value ?? '');
      const trimmed = raw.trimStart();
      const isSignedNum = /^-?\d+([.,]\d+)?%?$/.test(trimmed);
      const formulaSafe = isExcel && !isSignedNum && /^[=+\-@]/.test(trimmed) ? `'${raw}` : raw;
      return formulaSafe.replace(/[&<>'"]/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&#39;',
        '"': '&quot;',
      }[ch]));
    };
    const ownEv = ownEvidenceByItem[item.id] || [];
    const sharedEv = !isUnitMode ? (integratedBoard?.evidenceByItem?.[item.id] || []) : [];
    const byId = new Map();
    ownEv.forEach((e) => byId.set(e.id, e));
    sharedEv.forEach((e) => { if (!byId.has(e.id)) byId.set(e.id, e); });
    const evList = [...byId.values()];

    const evSummaryPlain = evList
      .map((e) => `${e.label} (${e.kind === 'file' ? e.fileName || 'Dokumen Terunggah' : e.url})`)
      .join('; ');

    const evSummaryHtml = evList
      .map((e) => {
        if (e.kind !== 'file' && e.url) {
          return `<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer" style="color:#094E68; font-weight:bold; text-decoration:underline;">${esc(e.label)} (${esc(e.url)})</a>`;
        }
        return `${esc(e.label)} [Berkas: ${esc(e.fileName || 'Dokumen')}]`;
      })
      .join('<br/>');

    const noteText = (isUnitMode ? notes[item.id] : (integratedBoard?.notes?.[item.id] || notes[item.id])) || '';
    const itemRev = integratedBoard?.revisions?.items?.[item.id]?.comment || '';

    const partsPlain = [
      evSummaryPlain ? `Bukti: ${evSummaryPlain}` : '',
      noteText ? `Ket: ${noteText}` : '',
      itemRev ? `Revisi Admin: ${itemRev}` : '',
    ].filter(Boolean).join(' | ') || '-';

    const partsHtml = [
      evSummaryHtml ? `<div><strong>Bukti:</strong> ${evSummaryHtml}</div>` : '',
      noteText ? `<div><strong>Ket:</strong> ${esc(noteText)}</div>` : '',
      itemRev ? `<div style="color:#92400E;"><strong>Revisi Admin:</strong> ${esc(itemRev)}</div>` : '',
    ].filter(Boolean).join('') || '-';

    const picRoles = resolveItemPicRoles(item);
    const picLabel = picRoles.primaryPic
      ? (picRoles.coPics.length ? `Utama: ${picRoles.primaryPic} | Co-PIC: ${picRoles.coPics.join(', ')}` : picRoles.primaryPic)
      : (formatPicDisplay(item.pics, item.picDisplay) || '-');

    return {
      picText: picLabel,
      evAndNoteText: partsPlain,
      evAndNoteHtml: isExcel ? partsHtml : esc(partsPlain),
    };
  };

  const exportableSections = useMemo(() => {
    if (!isUnitMode) return calculated.sections;
    return calculated.sections
      .map((sec) => {
        const items = sec.items.filter((item) => item.canEditRow);
        const secScore = items.reduce((sum, it) => sum + (it.weightedScore || 0), 0);
        return {
          ...sec,
          items,
          secScore,
          secCompleted: items.filter((it) => it.ratioPercent !== null).length,
          secTotalItems: items.length,
        };
      })
      .filter((sec) => sec.items.length > 0);
  }, [calculated.sections, isUnitMode]);

  const buildDocumentRowsHtml = (isExcel = true) => {
    let html = '';

    const esc = (value) => {
      const raw = String(value ?? '');
      const trimmed = raw.trimStart();
      const isSignedNum = /^-?\d+([.,]\d+)?%?$/.test(trimmed);
      const formulaSafe = isExcel && !isSignedNum && /^[=+\-@]/.test(trimmed) ? `'${raw}` : raw;
      return formulaSafe.replace(/[&<>'"]/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&#39;',
        '"': '&quot;',
      }[ch]));
    };

    const sectionTitleColSpan = showExcelFormulaColumn ? 4 : 3;
    const footerLabelColSpan = showExcelFormulaColumn ? 5 : 4;
    exportableSections.forEach((sec) => {
      if (isExcel) {
        html += `
          <tr style="background-color: #EDF3F6; font-weight: bold; color: #072534;">
            <td style="border:1px solid #CBD5E1; text-align:center; padding:8px;">${esc(sec.code)}</td>
            <td colspan="${sectionTitleColSpan}" style="border:1px solid #CBD5E1; padding:8px;">${esc(sec.title)}</td>
            <td style="border:1px solid #CBD5E1; text-align:center; padding:8px;">${esc(sec.weightDisplay)}</td>
            <td colspan="6" style="border:1px solid #CBD5E1; padding:8px;"></td>
          </tr>
        `;
      } else {
        html += `
          <tr class="cat-row">
            <td class="center">${esc(sec.code)}</td>
            <td colspan="${sectionTitleColSpan}">${esc(sec.title)}</td>
            <td class="center">${esc(sec.weightDisplay)}</td>
            <td colspan="6"></td>
          </tr>
        `;
      }

      sec.items.forEach((item) => {
        const subCount = item.parsedSubs.length;
        const capMeta = getKpiAchievementMeta(item.ratioPercent, { isPenaltySection: sec.isPenaltySection });
        const capStr =
          item.ratioPercent !== null
            ? `${formatIndonesianNumber(Math.max(0, item.ratioPercent), 2)}%`
            : isExcel
              ? ''
              : '-';
        const skorStr =
          item.weightedScore !== null
            ? formatIndonesianNumber(item.weightedScore, 2)
            : isExcel
              ? ''
              : '-';
        const { picText, evAndNoteHtml } = getItemNotesAndEvidenceForExport(item, isExcel);

        const hasSplitTargets = Array.isArray(item.subrowTargets);
        const effExcelNoRowSpan = isUnitMode ? subCount : (item.excelNoRowSpan || subCount);
        const effIndikatorRowSpan = isUnitMode ? subCount : (item.indikatorRowSpan || subCount);
        const effHideExcelNo = isUnitMode ? false : Boolean(item.hideExcelNo);
        const effHideIndikatorCell = isUnitMode ? false : Boolean(item.hideIndikatorCell);
        const indikatorExportText = !isUnitMode && item.groupBannerTitle
          ? `[${item.groupBannerTitle}] ${item.indikator}`
          : item.indikator;

        item.parsedSubs.forEach((sub, sIdx) => {
          if (sIdx === 0) {
            const firstTargetText = hasSplitTargets
              ? item.subrowTargets[0]
              : item.targetDisplay;
            const targetRowSpan = hasSplitTargets ? 1 : subCount;

            if (isExcel) {
              html += `
                <tr>
                  ${!effHideExcelNo
                  ? `<td rowspan="${effExcelNoRowSpan}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; font-weight:bold; color:#072534;">${esc(item.excelNo || item.no)}</td>`
                  : ''
                }
                  ${!effHideIndikatorCell
                  ? `<td rowspan="${effIndikatorRowSpan}" style="border:1px solid #CBD5E1; vertical-align:middle; padding:7px; font-weight:600; color:#072534;">${esc(indikatorExportText)}</td>`
                  : ''
                }
                  ${showExcelFormulaColumn
                  ? `<td rowspan="${subCount}" style="border:1px solid #CBD5E1; vertical-align:middle; padding:7px; color:#334155;">${esc(item.formula)}</td>`
                  : ''
                }
                  <td style="border:1px solid #CBD5E1; padding:7px; color:#334155;">${esc(sub.label)}</td>
                  <td style="border:1px solid #CBD5E1; text-align:right; padding:7px; font-weight:bold; color:#072534;">${esc(sub.raw || '')}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; font-weight:bold; color:#072534;">${esc(item.bobotDisplay)}</td>
                  <td rowspan="${targetRowSpan}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; color:#072534;">${esc(firstTargetText)}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; color:#475569;">${esc(item.satuan)}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; font-weight:600; color:#094E68;">${esc(picText)}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; font-weight:bold; color:${capMeta.color};">${esc(capStr)}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; font-weight:bold; color:#072534;">${esc(skorStr)}</td>
                  <td rowspan="${subCount}" style="border:1px solid #CBD5E1; vertical-align:middle; padding:7px; color:#334155;">${evAndNoteHtml}</td>
                </tr>
              `;
            } else {
              html += `
                <tr>
                  ${!effHideExcelNo
                  ? `<td rowspan="${effExcelNoRowSpan}" class="center bold">${esc(item.excelNo || item.no)}</td>`
                  : ''
                }
                  ${!effHideIndikatorCell
                  ? `<td rowspan="${effIndikatorRowSpan}" class="bold">${esc(indikatorExportText)}</td>`
                  : ''
                }
                  ${showExcelFormulaColumn ? `<td rowspan="${subCount}">${esc(item.formula)}</td>` : ''}
                  <td>${esc(sub.label)}</td>
                  <td class="right bold">${esc(sub.raw || '-')}</td>
                  <td rowspan="${subCount}" class="center bold">${esc(item.bobotDisplay)}</td>
                  <td rowspan="${targetRowSpan}" class="center">${esc(firstTargetText)}</td>
                  <td rowspan="${subCount}" class="center">${esc(item.satuan)}</td>
                  <td rowspan="${subCount}" class="center bold">${esc(picText)}</td>
                  <td rowspan="${subCount}" class="center bold">${esc(capStr)}</td>
                  <td rowspan="${subCount}" class="center bold">${esc(skorStr)}</td>
                  <td rowspan="${subCount}">${evAndNoteHtml}</td>
                </tr>
              `;
            }
          } else {
            const subTargetCellExcel = hasSplitTargets
              ? `<td style="border:1px solid #CBD5E1; text-align:center; vertical-align:middle; color:#072534;">${esc(item.subrowTargets[sIdx] || '')}</td>`
              : '';
            const subTargetCellPdf = hasSplitTargets
              ? `<td class="center">${esc(item.subrowTargets[sIdx] || '')}</td>`
              : '';

            if (isExcel) {
              html += `
                <tr>
                  <td style="border:1px solid #CBD5E1; padding:7px; color:#334155;">${esc(sub.label)}</td>
                  <td style="border:1px solid #CBD5E1; text-align:right; padding:7px; font-weight:bold; color:#072534;">${esc(sub.raw || '')}</td>
                  ${subTargetCellExcel}
                </tr>
              `;
            } else {
              html += `
                <tr>
                  <td>${esc(sub.label)}</td>
                  <td class="right bold">${esc(sub.raw || '-')}</td>
                  ${subTargetCellPdf}
                </tr>
              `;
            }
          }
        });
      });
    });

    const netFormatted = formatIndonesianNumber(isUnitMode ? calculated.picNetScore : calculated.netTotalScore, 2);
    const posFormatted = formatIndonesianNumber(calculated.positiveScoreABC, 2);
    const penFormatted = formatIndonesianNumber(calculated.penaltyScoreD, 2);
    const footerLabel = isUnitMode
      ? `TOTAL SKOR CAPAIAN KHUSUS UNIT (${userPicCodes.join(', ') || 'PIC'}):`
      : `SKOR AKHIR KPI BERSIH: CAPAIAN (A+B+C: ${posFormatted}) + KEPATUHAN (D: ${penFormatted}):`;

    if (isExcel) {
      html += `
        <tr style="background-color: #F7FAFB; font-weight: bold; color: #072534;">
          <td colspan="${footerLabelColSpan}" style="border:1px solid #CBD5E1; text-align:right; padding:9px;">
            ${esc(footerLabel)}
          </td>
          <td style="border:1px solid #CBD5E1; text-align:center; padding:9px;">${isUnitMode ? '-' : '100'}</td>
          <td colspan="4" style="border:1px solid #CBD5E1;"></td>
          <td style="border:1px solid #CBD5E1; text-align:center; padding:9px;">${netFormatted}</td>
          <td style="border:1px solid #CBD5E1;"></td>
        </tr>
      `;
    } else {
      html += `
        <tr class="cat-row">
          <td colspan="${footerLabelColSpan}" class="right">
            ${esc(footerLabel)}
          </td>
          <td class="center">${isUnitMode ? '-' : '100'}</td>
          <td colspan="4"></td>
          <td class="center">${netFormatted}</td>
          <td></td>
        </tr>
      `;
    }

    return html;
  };

  const resolveExportPayload = (periodTag, titleText) => {
    const resolvedUnitEmail = isAdminUnitReview ? (adminUnitContext?.email || unitEmailOverride) : undefined;
    const effectiveConfirmedOnly = confirmedOnly !== undefined ? Boolean(confirmedOnly) : isSpiMode;
    const scopeLabel = isAdminUnitReview
      ? (adminUnitContext?.unitName || adminUnitPics.join('-') || resolvedUnitEmail || 'Unit-Kerja')
      : spiSelfInputMode
        ? 'Unit-SPI'
        : isUnitMode
          ? (unitUser?.unit || userPicCodes.join('-') || 'Unit-Kerja')
          : isSpiMode
            ? 'Rekapitulasi-Tervalidasi-SPI'
            : 'Rekapitulasi-Konsolidasi-Admin';
    const exportEv = Object.values(ownEvidenceByItem || {}).flat().concat(
      !isUnitMode ? Object.values(integratedBoard?.evidenceByItem || {}).flat() : [],
    );
    return {
      period: periodTag,
      scopeLabel,
      unitLabel: scopeLabel,
      unitEmail: resolvedUnitEmail,
      scope: spiSelfInputMode ? 'own' : undefined,
      confirmedOnly: effectiveConfirmedOnly,
      title: titleText,
      sections: exportableSections,
      columnHeaders: resolvedHeaders,
      values: effectiveValues,
      notes: effectiveNotes,
      evidence: exportEv,
    };
  };

  const handleExportExcel = async () => {
    const periodTag = periodStatusMeta?.year || activeForm?.period || '2026';
    const escapeXmlText = (val) => String(val ?? '').replace(/[&<>'"]/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    }[ch]));
    const clientExcelFallback = () => {
      const tableRowsHtml = buildDocumentRowsHtml(true);

      const excelTemplate = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="UTF-8" />
          <!--[if gte mso 9]>
          <xml>
            <x:ExcelWorkbook>
              <x:ExcelWorksheets>
                <x:ExcelWorksheet>
                  <x:Name>KPI ITPLN ${escapeXmlText(String(periodTag || '').replace(/[\[\]*?:/\\]+/g, ' ').trim().slice(0, 20))}</x:Name>
                  <x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions>
                </x:ExcelWorksheet>
              </x:ExcelWorksheets>
            </x:ExcelWorkbook>
          </xml>
          <![endif]-->
        </head>
        <body style="font-family: Inter, Calibri, Arial, sans-serif; font-size: 10.5pt; color: #0F172A;">
          <table style="border-collapse: collapse; width: 100%;">
            <thead>
              <tr style="background-color: #F8FAFC; font-weight: bold; text-align: center; color: #0F172A;">
                <th style="border:1px solid #CBD5E1; padding:10px; width:45px;">NO</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:200px;">INDIKATOR KINERJA</th>
                ${showExcelFormulaColumn ? '<th style="border:1px solid #CBD5E1; padding:10px; width:240px;">FORMULA</th>' : ''}
                <th style="border:1px solid #CBD5E1; padding:10px; width:240px;">Rumusan Mencapai Capaian</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:125px;">ISIAN</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:70px;">BOBOT</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:110px;">NILAI 100% (TARGET)</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:95px;">SATUAN</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:130px;">PENANGGUNG JAWAB (PIC)</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:105px;">CAPAIAN (%)</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:95px;">SKOR</th>
                <th style="border:1px solid #CBD5E1; padding:10px; width:280px;">BUKTI CAPAIAN (TAUTAN AKTIF) &amp; KETERANGAN</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
        </body>
        </html>
      `;

      const blob = new Blob(['\ufeff', excelTemplate], {
        type: 'application/vnd.ms-excel;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = isUnitMode
        ? `Laporan_KPI_Unit_${(userPicCodes.join('_') || 'PIC')}_ITPLN_${periodTag}.xlsx`
        : isSpiMode
          ? `Laporan_Audit_SPI_KPI_ITPLN_${periodTag}.xlsx`
          : `Laporan_KPI_Lengkap_A_B_C_D_ITPLN_${periodTag}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    };

    const payload = resolveExportPayload(periodTag, `Laporan Evaluasi KPI ITPLN Periode ${periodTag}`);
    const res = await downloadKpiExcelViaBackend(payload, clientExcelFallback);
    if (!res?.ok) {
      showToast(res?.error || 'Gagal mengunduh berkas Excel KPI (.xlsx).');
      return;
    }
    showToast('Berkas Excel KPI (.xlsx) berhasil diunduh.');
  };

  const handleExportPDF = async () => {
    const periodTag = periodStatusMeta?.year || activeForm?.period || '2026';
    let popupBlocked = false;
    const clientPrintFallback = () => {
      const printWin = window.open('', '_blank', 'width=1240,height=880');
      if (!printWin) {
        popupBlocked = true;
        showToast('Pop-up diblokir browser. Izinkan pop-up pada bilah alamat untuk mencetak dokumen PDF.');
        return;
      }

      const escapeHtml = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
      const printNow = new Date();
      const dateStr = printNow.toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Jakarta',
      });
      const timeStr = `${printNow.toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'Asia/Jakarta',
      }).replace(/:/g, '.')} WIB`;
      const printerLabel = escapeHtml(
        `${unitUser?.name || unitUser?.email || 'Sistem PERFORMA ITPLN'} (${isAdminPrp ? 'Admin' : isSpiMode ? 'SPI' : (unitUser?.shortName || userPicCodes[0] || 'Unit')})`,
      );

      const rowsHtml = buildDocumentRowsHtml(false);
      const sectionSummaryHtml = exportableSections.map((sec) => `
            <div class="summary-box">
              <div class="summary-label">Bagian ${escapeHtml(sec.code)} • ${escapeHtml(sec.title)} (${escapeHtml(sec.weightDisplay ?? sec.totalWeight)})</div>
              <div class="summary-val">${formatIndonesianNumber(sec.secScore, 2)} Poin</div>
            </div>`).join('');
      const sectionSubtitle = exportableSections.map((sec) => `${escapeHtml(sec.title)} (${escapeHtml(sec.weightDisplay ?? sec.totalWeight)})`).join(' • ');

      printWin.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Dokumen_Evaluasi_KPI_${isUnitMode ? `Unit_${escapeHtml(userPicCodes.join('_'))}` : 'Lengkap'}_ITPLN_${escapeHtml(periodTag)}</title>
          <style>
            @page { size: A4 landscape; margin: 8mm; }
            body {
              font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif;
              color: #0f172a;
              margin: 0;
              padding: 0;
              font-size: 7.8pt;
            }
            .doc-header {
              display: flex;
              justify-content: space-between;
              align-items: flex-end;
              border-bottom: 1.5px solid #cbd5e1;
              padding-bottom: 8px;
              margin-bottom: 10px;
            }
            .doc-title {
              font-size: 12.5pt;
              font-weight: 800;
              margin: 0 0 2px 0;
              letter-spacing: -0.4px;
              color: #0f172a;
            }
            .doc-sub {
              font-size: 7.8pt;
              color: #475569;
              margin: 0;
            }
            .summary-strip {
              display: flex;
              gap: 10px;
              margin-bottom: 10px;
            }
            .summary-box {
              border: 1px solid #e2e8f0;
              background: #f8fafc;
              padding: 6px 10px;
              border-radius: 6px;
              flex: 1;
            }
            .summary-label {
              font-size: 6.5pt;
              text-transform: uppercase;
              color: #475569;
              font-weight: 700;
              letter-spacing: 0.04em;
            }
            .summary-val {
              font-size: 10.5pt;
              font-weight: 800;
              margin-top: 2px;
              color: #0f172a;
            }
            table {
              width: 100%;
              border-collapse: collapse;
            }
            th, td {
              border: 1px solid #cbd5e1;
              padding: 4px 5px;
              vertical-align: middle;
              line-height: 1.25;
            }
            th {
              background-color: #f8fafc !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
              font-size: 6.4pt;
              font-weight: 800;
              text-transform: uppercase;
              text-align: center;
              color: #334155;
            }
            .cat-row td {
              background-color: #f1f5f9 !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
              font-weight: 800;
              color: #0f172a;
            }
            .center { text-align: center; }
            .right { text-align: right; }
            .bold { font-weight: 700; }
            .doc-footer {
              margin-top: 14px;
              display: flex;
              justify-content: space-between;
              font-size: 7.6pt;
              color: #475569;
              page-break-inside: avoid;
            }
          </style>
        </head>
        <body>
          <div class="doc-header">
            <div>
              <div class="doc-title">LAPORAN EVALUASI CAPAIAN KPI (${isUnitMode ? `KHUSUS UNIT PIC: ${escapeHtml(userPicCodes.join(', '))}` : `REKAPITULASI PENUH PERSPEKTIF ${exportableSections.map((sec) => escapeHtml(sec.code)).join(', ')}`})</div>
              <div class="doc-sub">Institut Teknologi Perusahaan Listrik Negara (ITPLN) • Periode ${escapeHtml(periodTag)} • ${sectionSubtitle}</div>
            </div>
            <div style="text-align: right; font-size: 7.6pt; color: #475569;">
              <div><strong>Tanggal Cetak:</strong> ${dateStr}</div>
              <div><strong>Status Dokumen:</strong> ${isUnitMode ? 'Rekapitulasi Khusus Unit Kerja' : isSpiMode ? 'Salinan Audit SPI' : 'Rekapitulasi Terpusat PRP'}</div>
            </div>
          </div>

          <div class="summary-strip">
  ${sectionSummaryHtml}
            <div class="summary-box">
              <div class="summary-label">${isUnitMode ? 'Total Skor Unit PIC' : 'Skor Akhir KPI Bersih'}</div>
              <div class="summary-val">${formatIndonesianNumber(isUnitMode ? calculated.picNetScore : calculated.netTotalScore, 2)}${isUnitMode ? ' Poin' : ` / ${formatIndonesianNumber(calculated.maxPositiveScore, 0)}`}</div>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 24px;">NO</th>
                <th style="width: 135px;">INDIKATOR KINERJA</th>
                ${showExcelFormulaColumn ? '<th style="width: 165px;">FORMULA</th>' : ''}
                <th style="width: 165px;">Rumusan Mencapai Capaian</th>
                <th style="width: 72px;">ISIAN</th>
                <th style="width: 38px;">BOBOT</th>
                <th style="width: 62px;">TARGET</th>
                <th style="width: 52px;">SATUAN</th>
                <th style="width: 78px;">PIC</th>
                <th style="width: 54px;">CAPAIAN</th>
                <th style="width: 48px;">SKOR</th>
                <th style="width: 155px;">BUKTI &amp; KETERANGAN</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div class="doc-footer" style="border-top: 1px solid #cbd5e1; padding-top: 6px; align-items: center;">
            <div><strong>PERFORMA ITPLN - Dokumen Resmi Evaluasi KPI</strong></div>
            <div style="text-align: right;">
              Dicetak oleh: <strong>${printerLabel}</strong> | Tanggal: <strong>${dateStr}</strong> | Waktu: <strong>${timeStr}</strong>
            </div>
          </div>
        </body>
        </html>
      `);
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

    const payload = resolveExportPayload(periodTag, `Laporan Evaluasi Capaian KPI ITPLN - Periode ${periodTag}`);
    const res = await downloadKpiPdfViaBackend(payload, clientPrintFallback);
    if (popupBlocked) return;
    if (!res?.ok) {
      showToast(res?.error || 'Gagal mengunduh dokumen PDF Laporan KPI.');
      return;
    }
    showToast(res.mode === 'backend-pdf' ? 'Dokumen PDF Laporan KPI berhasil diunduh.' : 'Jendela cetak PDF Laporan KPI dibuka.');
  };

  const visibleSections = useMemo(() => {
    const byTab = activeSectionTab === 'ALL'
      ? calculated.sections
      : calculated.sections.filter((sec) => sec.code === activeSectionTab);
    const base = byTab.length ? byTab : calculated.sections;
    if (isUnitMode && rowScopeFilter === 'CO_PIC') {
      return base
        .map((sec) => {
          const coItems = sec.items.filter((item) => item.isCoPicRow);
          const coWeight = coItems.reduce((sum, it) => sum + (Number(it.bobot) || 0), 0);
          return {
            ...sec,
            items: coItems,
            totalWeight: coWeight,
            weightDisplay: formatIndonesianNumber(coWeight, 2),
            secScore: coItems.reduce((sum, it) => sum + (it.weightedScore || 0), 0),
            secCompleted: coItems.filter((it) => it.ratioPercent !== null).length,
            secTotalItems: coItems.length,
          };
        })
        .filter((sec) => sec.items.length > 0);
    }
    if (isUnitMode || rowScopeFilter === 'MY_PIC') {
      return base
        .map((sec) => {
          const unitItems = sec.items.filter((item) => item.canEditRow);
          const unitWeight = unitItems.reduce((sum, it) => sum + (Number(it.bobot) || 0), 0);
          return {
            ...sec,
            items: unitItems,
            totalWeight: unitWeight,
            weightDisplay: formatIndonesianNumber(unitWeight, 2),
            secScore: unitItems.reduce((sum, it) => sum + (it.weightedScore || 0), 0),
            secCompleted: unitItems.filter((it) => it.ratioPercent !== null).length,
            secTotalItems: unitItems.length,
          };
        })
        .filter((sec) => sec.items.length > 0);
    }
    return base;
  }, [activeSectionTab, calculated.sections, isUnitMode, rowScopeFilter]);

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem', position: 'relative', minWidth: 0, width: '100%', maxWidth: '100%' }}>
      {structureToast && (
        <div className="kpi-structure-toast" role="alert" aria-live="polite">
          <RefreshCcw size={14} />
          <span>{structureToast}</span>
        </div>
      )}
      <style>{`
        .kpi-structure-toast {
          position: fixed;
          right: 1.5rem;
          bottom: 1.5rem;
          z-index: 80;
          max-width: min(440px, calc(100% - 2rem));
          display: flex;
          align-items: center;
          gap: 0.55rem;
          padding: 0.75rem 1rem;
          border-radius: 8px;
          background: #062C3D;
          border: 1px solid #094E68;
          color: #FFFFFF;
          font-size: 0.78rem;
          font-weight: 600;
          box-shadow: 0 14px 32px rgba(7, 37, 52, 0.22);
          animation: kpiToastIn 0.4s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes kpiToastIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .clean-ledger-card {
          width: 100%;
          max-width: 100%;
          min-width: 0;
          background: #FFFFFF;
          border: 1px solid #D8E4EA;
          border-radius: 8px;
          box-shadow: 0 1px 3px rgba(7, 37, 52, 0.03);
          overflow: hidden;
          scroll-margin-top: 1.25rem;
        }
        .clean-section-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1rem;
          padding: 1.15rem 1.4rem;
          background: #F7FAFB;
          border-bottom: 1px solid #D8E4EA;
        }
        .clean-editorial-table {
          width: 100%;
          border-collapse: collapse;
          table-layout: fixed;
          background: #FFFFFF;
          color: #072534;
          font-size: 0.81rem;
        }
        .clean-editorial-table th {
          background: #EDF3F6;
          color: #072534;
          font-family: 'Inter', sans-serif;
          font-size: 0.67rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          padding: 0.8rem 0.85rem;
          border-bottom: 1px solid #D8E4EA;
          border-right: 1px solid #D8E4EA;
          text-align: left;
          vertical-align: middle;
        }
        .clean-editorial-table th:last-child {
          border-right: none;
        }
        .clean-editorial-table td {
          padding: 0.7rem 0.85rem;
          border-bottom: 1px solid #EDF3F6;
          border-right: 1px solid #EDF3F6;
          vertical-align: middle;
          color: #072534;
          line-height: 1.45;
          overflow: hidden;
          overflow-wrap: anywhere;
          word-break: break-word;
        }
        .clean-editorial-table td:last-child {
          border-right: none;
        }
        .kpi-indicator-tbody {
          border-bottom: 1px solid #D8E4EA;
          transition: background-color 0.2s ease;
        }
        .kpi-indicator-tbody:last-child {
          border-bottom: none;
        }
        .kpi-indicator-tbody:hover {
          background-color: #F7FAFB;
        }
        .kpi-indicator-tbody.is-readonly-pic {
          background-color: #FAFDFE;
        }
        .clean-input-cell {
          padding: 0.45rem 0.65rem !important;
          background: #FFFFFF;
          transition: background-color 0.2s ease;
        }
        .clean-input-cell.is-denominator {
          background: #F7FAFB;
        }
        .clean-input-cell.is-focused {
          background: #F7FAFB;
          box-shadow: inset 0 0 0 1.5px #0E7480;
        }
        .clean-input-cell.is-invalid {
          background: #FEF2F2;
          box-shadow: inset 0 0 0 1.5px #B91C1C;
        }
        .clean-sheet-input {
          width: 100%;
          min-height: 44px;
          border: 1px solid #64748B;
          border-radius: 6px;
          background: #FFFFFF;
          padding: 0.45rem 0.65rem;
          font-family: 'JetBrains Mono', 'Outfit', 'Inter', monospace;
          font-size: 0.83rem;
          font-weight: 700;
          color: #072534;
          text-align: right;
          font-variant-numeric: tabular-nums;
          box-sizing: border-box;
          transition: border-color 0.18s ease, background-color 0.18s ease;
        }
        .clean-sheet-input:hover:not(:disabled) {
          border-color: #094E68;
          background: #FFFFFF;
        }
        .clean-sheet-input:focus,
        .clean-sheet-input:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 1px;
          border-color: #094E68;
          background: #FFFFFF;
        }
        .clean-sheet-input:disabled {
          cursor: not-allowed;
          color: #475569;
          background: #EDF3F6;
          border-color: #64748B;
        }
        .clean-sheet-input::placeholder {
          color: #94A3B8;
          font-weight: 400;
          font-style: italic;
          font-size: 0.72rem;
        }
        .clean-row-text-input,
        .clean-row-textarea {
          width: 100%;
          min-height: 44px;
          border: 1px solid #64748B;
          border-radius: 6px;
          background: #FFFFFF;
          padding: 0.4rem 0.55rem;
          font-family: 'Inter', sans-serif;
          font-size: 0.73rem;
          color: #072534;
          box-sizing: border-box;
          transition: border-color 0.18s ease;
        }
        .clean-row-textarea {
          resize: vertical;
          min-height: 50px;
          line-height: 1.4;
        }
        .clean-row-text-input:focus-visible,
        .clean-row-textarea:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 1px;
          border-color: #094E68;
        }
        .clean-mini-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.3rem;
          min-height: 44px;
          padding: 0.25rem 0.65rem;
          border-radius: 5px;
          font-size: 0.69rem;
          font-weight: 600;
          cursor: pointer;
          background: #FFFFFF;
          border: 1px solid #64748B;
          color: #094E68;
          transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease;
        }
        .clean-mini-btn:hover:not(:disabled) {
          background: #EDF3F6;
          border-color: #094E68;
          color: #072534;
        }
        .clean-mini-btn:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 2px;
        }
        .clean-mini-btn-danger {
          color: #7F1D1D;
          border-color: #FCA5A5;
          background: #FEF2F2;
        }
        .clean-mini-btn-danger:hover:not(:disabled) {
          background: #FEE2E2;
          border-color: #B91C1C;
          color: #7F1D1D;
        }
        .clean-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 0.45rem;
          min-height: 44px;
          padding: 0.55rem 0.95rem;
          border-radius: 6px;
          font-size: 0.75rem;
          font-weight: 600;
          cursor: pointer;
          background: #FFFFFF;
          border: 1px solid #64748B;
          color: #072534;
          transition: background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease;
        }
        .clean-btn:hover:not(:disabled) {
          background: #F7FAFB;
          border-color: #094E68;
          color: #094E68;
        }
        .clean-btn:focus-visible {
          outline: 2px solid #0E7480;
          outline-offset: 2px;
        }
        .clean-btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
        .clean-btn-primary {
          background: #094E68;
          border: 1px solid #094E68;
          color: #FFFFFF;
          font-weight: 700;
        }
        .clean-btn-primary:hover:not(:disabled) {
          background: #072534;
          border-color: #072534;
          color: #FFFFFF;
        }
        @media (max-width: 768px), (pointer: coarse) {
          .clean-btn,
          .clean-sheet-input,
          .clean-mini-btn,
          .clean-row-text-input {
            min-height: 44px;
          }
          .clean-section-header {
            padding: 1rem;
          }
          .kpi-sticky-action-bar {
            position: static !important;
            padding: 0.75rem 0.85rem !important;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .kpi-structure-toast,
          .kpi-indicator-tbody,
          .clean-sheet-input,
          .clean-mini-btn,
          .clean-btn {
            animation: none !important;
            transition: none !important;
          }
        }
      `}</style>

      <div
        className="kpi-sheet-hero"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
          padding: '1rem 1.2rem',
          background: isSpiMode ? '#EDF3F6' : workflowStatusTone.background,
          border: `1px solid ${isSpiMode ? '#94B8C7' : workflowStatusTone.border}`,
          borderRadius: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.7rem', minWidth: 0, flex: '1 1 300px' }}>
          <span
            style={{
              color: isSpiMode ? '#094E68' : workflowStatusTone.color,
              flexShrink: 0,
              marginTop: '2px',
            }}
          >
            {isSpiMode ? <Eye size={18} /> : <WorkflowIcon size={18} />}
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <strong style={{ color: isSpiMode ? '#072534' : workflowStatusTone.color, fontSize: '0.86rem' }}>
                {isSpiMode
                  ? 'Rekapitulasi SPI (Hanya Lihat & Unduh Bukti Tervalidasi)'
                  : isAdminUnitReview
                    ? `Mode Review & Edit Unit Admin: ${adminUnitContext.unitName || adminUnitContext.email}`
                    : isAdminPrp && !isUnitMode
                      ? 'Kendali Penuh Admin (Full Access & Override Edit)'
                      : isCoPicOnlyUnit
                        ? 'Unit Co-PIC (Pendukung Kolaborasi)'
                        : spiSelfInputMode
                          ? `Input Mandiri KPI SPI (${workflowStatusLabel})`
                          : workflowStatusLabel}
              </strong>
              {periodStatusMeta && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '0.73rem',
                    fontWeight: 800,
                    color: periodStatusMeta.status === 'Draft'
                      ? '#92400E'
                      : periodStatusMeta.isLocked
                        ? '#B91C1C'
                        : '#166534',
                  }}
                >
                  {periodStatusMeta.status === 'Draft' || periodStatusMeta.isLocked
                    ? <LockKeyhole size={12} aria-hidden="true" />
                    : <CheckCircle2 size={12} aria-hidden="true" />}
                  <span>
                    {`Periode ${formatPeriodDisplayName(periodStatusMeta)}: ${
                      periodStatusMeta.status === 'Draft'
                        ? 'Draft (Belum Aktif)'
                        : periodStatusMeta.isLocked
                          ? 'Tidak Aktif (Terkunci)'
                          : 'Aktif (Terbuka)'
                    }`}
                  </span>
                </span>
              )}
              {isUnitMode && (
                <span
                  style={{
                    fontSize: '0.73rem',
                    fontWeight: 800,
                    color: '#094E68',
                  }}
                >
                  {`· Unit Kerja: ${userPicCodes.join(', ') || 'Belum Ditautkan'}`}
                </span>
              )}
              {isLocked && !isSpiMode && !isAdminPrp && !isAdminUnitReview && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  <LockKeyhole size={12} aria-hidden="true" />
                  <span>Data terkunci</span>
                </span>
              )}
            </div>
            <div style={{ color: '#334155', fontSize: '0.73rem', marginTop: '0.2rem', lineHeight: 1.45 }}>
              {isSpiMode
                ? 'Akun SPI memiliki akses satu halaman tabel KPI terintegrasi (View-Only) beserta akses pratinjau/unduh seluruh dokumen evidence dan ekspor Excel dengan tautan bukti aktif.'
                : isAdminUnitReview
                  ? `Menampilkan khusus ${calculated.picTotalIndicators} indikator tugas unit (${adminUnitPics.join(', ') || 'Semua PIC'}) agar revisi berlangsung fokus tanpa tabel panjang. Admin dapat mengedit langsung nilai, bukti, keterangan, dan catatan revisi per kolom/baris.`
                  : isAdminPrp && !isUnitMode
                    ? `Menampilkan seluruh ${calculated.totalIndicatorsCount} indikator dari semua unit kerja. Admin dapat mengedit langsung nilai/keterangan (Override Edit) dan memberi catatan revisi per baris atau bagian.`
                    : isLocked
                      ? (effectiveWorkflow.status === WORKFLOW_STATUS.LOCKED && (effectiveWorkflow.lockedAt || effectiveWorkflow.reviewedAt || effectiveWorkflow.submittedAt)
                        ? `Terintegrasi dan dikunci final ke sistem pusat pada ${new Date(effectiveWorkflow.lockedAt || effectiveWorkflow.reviewedAt || effectiveWorkflow.submittedAt).toLocaleString('id-ID')}.`
                        : effectiveWorkflow.status === WORKFLOW_STATUS.APPROVED && (effectiveWorkflow.reviewedAt || effectiveWorkflow.submittedAt)
                          ? `Disahkan dan terintegrasi ke sistem pusat pada ${new Date(effectiveWorkflow.reviewedAt || effectiveWorkflow.submittedAt).toLocaleString('id-ID')}.`
                          : effectiveWorkflow.submittedAt
                            ? `Terintegrasi ke sistem pusat pada ${new Date(effectiveWorkflow.submittedAt).toLocaleString('id-ID')}.`
                            : periodStatusMeta?.isLocked
                              ? `Periode evaluasi sedang dikunci (${periodStatusMeta.lockReason || 'Nonaktif'}).`
                              : 'Data pengajuan sedang ditinjau oleh Admin dan terkunci sementara dari pengeditan.')
                      : isCoPicOnlyUnit
                        ? `Unit Anda berperan sebagai Co-PIC (pendukung kolaborasi) pada ${calculated.coPicTotalIndicators} indikator periode ini. Pengisian nilai dan pengajuan resmi dilakukan oleh unit PIC Utama terkait; Anda dapat memantau capaian kolaborasi di bawah ini.`
                        : `Menampilkan khusus ${calculated.picTotalIndicators} indikator kinerja milik unit/PIC Anda (${calculated.picFilledInputs}/${calculated.picTotalInputs} isian terisi). Data antar-unit terisolasi secara penuh.`}
              {isUnitMode && (periodStatusMeta?.deadline || periodStatusMeta?.end) && (
                <span style={{ display: 'block', color: periodStatusMeta?.isLocked ? '#991B1B' : '#094E68', fontWeight: 700, marginTop: '0.18rem' }}>
                  {`Tenggat pengisian periode ${periodStatusMeta?.label || activeForm?.periodLabel || activeForm?.period || ''}: ${(() => {
                    const rawD = periodStatusMeta?.deadline || periodStatusMeta?.end;
                    const parsedD = Date.parse(rawD);
                    return Number.isFinite(parsedD)
                      ? new Date(parsedD).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', ...(String(rawD).includes('T') ? { hour: '2-digit', minute: '2-digit' } : {}) })
                      : rawD;
                  })()}`}
                </span>
              )}
              {!isLocked && isUnitMode && calculated.missingEvidenceIndicators.length > 0 && (
                <span style={{ display: 'block', color: '#78350F', fontWeight: 600, marginTop: '0.15rem' }}>
                  {`Bukti capaian wajib dilengkapi pada ${calculated.missingEvidenceIndicators.length} baris PIC (${calculated.missingEvidenceIndicators.slice(0, 5).join(', ')}${calculated.missingEvidenceIndicators.length > 5 ? '...' : ''}).`}
                </span>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', flexWrap: 'wrap' }}>
          <div style={{ minWidth: '175px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', color: '#475569', fontSize: '0.66rem', fontWeight: 700, marginBottom: '0.3rem' }}>
              <span>{isUnitMode ? 'KELENGKAPAN TUGAS PIC' : 'KELENGKAPAN TABEL'}</span>
              <span>{' '}{Math.round(calculated.completionRatio * 100)}%</span>
            </div>
            <div style={{ height: '5px', background: '#D8E4EA', borderRadius: '3px', overflow: 'hidden' }}>
              <div style={{ width: `${calculated.completionRatio * 100}%`, height: '100%', background: '#0E7480', borderRadius: '3px', transition: 'width 0.3s ease' }} />
            </div>
          </div>
          {isAdminUnitReview ? (
            <button
              type="button"
              onClick={handleSaveAdminUnitChanges}
              className="clean-btn clean-btn-primary"
              style={hasUnsavedUnitEdit ? { background: '#0E7480', borderColor: '#0E7480' } : undefined}
            >
              <Save size={14} />
              <span>{hasUnsavedUnitEdit ? 'Simpan Editan Unit Ini*' : 'Simpan Editan Unit Ini'}</span>
            </button>
          ) : isAdminPrp && !isUnitMode && !readOnly && activeForm?.id && (
            <button
              type="button"
              onClick={handleSaveAdminOverrideManual}
              className="clean-btn clean-btn-primary"
            >
              <Save size={14} />
              <span>Simpan Override Admin</span>
            </button>
          )}
          {!isLocked && isUnitMode && !isCoPicOnlyUnit && (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={uploadingEvidenceCount > 0}
              className="clean-btn clean-btn-primary"
              style={!isReadyToSubmit ? { background: '#0E7480', borderColor: '#0E7480' } : undefined}
            >
              <Send size={14} />
              <span>{uploadingEvidenceCount > 0 ? 'Menyimpan Bukti...' : 'Submit ke Sistem Pusat'}</span>
            </button>
          )}
          {isCoPicOnlyUnit && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.45rem 0.8rem',
                borderRadius: '6px',
                background: '#EDF3F6',
                border: '1px solid #94B8C7',
                color: '#094E68',
                fontSize: '0.73rem',
                fontWeight: 700,
              }}
            >
              <Users size={14} aria-hidden="true" />
              <span>Mode Kolaborasi Co-PIC (Tanpa Pengajuan Mandiri)</span>
            </span>
          )}
          {!isLocked && !isUnitMode && !isAdminPrp && !isSpiMode && (
            <button
              type="button"
              onClick={handleSubmit}
              className="clean-btn clean-btn-primary"
              style={!isReadyToSubmit ? { background: '#0E7480', borderColor: '#0E7480' } : undefined}
            >
              <Send size={14} />
              <span>Submit Lembar Kerja</span>
            </button>
          )}
          {isLocked && !readOnly && !unitForm && !isSpiMode && workflow.status !== WORKFLOW_STATUS.APPROVED && (
            <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#475569' }}>
              Pengajuan terkunci · Hubungi <strong style={{ color: '#094E68' }}>Admin</strong> untuk pembukaan revisi.
            </span>
          )}
        </div>
      </div>

      {['NEEDS_REVISION', 'REJECTED'].includes(workflow.status) && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', padding: '0.8rem 1rem', background: '#FFFBEB', border: '1px solid #FCD34D', borderRadius: '8px', color: '#78350F', fontSize: '0.76rem' }}>
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
          <div><strong>{workflow.status === 'REJECTED' ? 'Pengajuan ditolak untuk diperbaiki:' : 'Perlu perbaikan:'}</strong> {workflow.revisionNote || 'Lembar kerja dibuka kembali oleh Admin untuk diperbaiki.'} Perbarui capaian atau bukti dukung Anda, lalu submit ulang ke sistem pusat.</div>
        </div>
      )}

      {submitValidationError && (
        <div
          ref={submitAlertRef}
          role="alert"
          aria-live="assertive"
          tabIndex={-1}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
            padding: '0.85rem 1.1rem',
            borderRadius: '8px',
            background: '#FEF2F2',
            border: '1px solid #FCA5A5',
            color: '#B91C1C',
            fontSize: '0.79rem',
            fontWeight: 700,
            lineHeight: 1.5,
            outline: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', flex: '1 1 300px', minWidth: 0 }}>
            <AlertTriangle size={17} color="#B91C1C" style={{ flexShrink: 0, marginTop: '2px' }} />
            <span>{submitValidationError}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {!isLocked && (calculated.firstProblemItemId || navigableKeys.length > 0) && (
              <button
                type="button"
                className="clean-btn"
                style={{ minHeight: '44px', borderColor: '#B91C1C', color: '#B91C1C', background: '#FFFFFF' }}
                onClick={() => {
                  if (calculated.missingInputDetails.length > 0 || calculated.invalidInputDetails.length > 0) {
                    handleJumpToNextEmptyInput();
                    return;
                  }
                  if (calculated.firstProblemItemId && containerRef.current) {
                    if (isUnitMode && rowScopeFilter === 'CO_PIC') setRowScopeFilter('MY_PIC');
                    if (activeSectionTab !== 'ALL') setActiveSectionTab('ALL');
                    window.setTimeout(() => {
                      const escapeAttr = (val) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                        ? CSS.escape(String(val ?? ''))
                        : String(val ?? '').replace(/["\\[\]]/g, '\\$&'));
                      const rowEl = containerRef.current?.querySelector(`[data-kpi-row-id="${escapeAttr(calculated.firstProblemItemId)}"]`);
                      if (!rowEl) return;
                      const inDialog = Boolean(containerRef.current?.closest('[role="dialog"], [aria-modal="true"]'));
                      if (inDialog) {
                        rowEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
                      } else {
                        smoothScrollTo(rowEl, { offset: -120, duration: 0.75, block: 'center' });
                      }
                      if (!prefersReducedMotion()) {
                        gsap.fromTo(
                          rowEl,
                          { x: -6 },
                          { x: 0, duration: 0.42, ease: 'expo.out', clearProps: 'transform' },
                        );
                      }
                    }, 45);
                  }
                }}
              >
                <Clock3 size={14} />
                <span>Lompat ke Indikator Belum Lengkap</span>
              </button>
            )}
            <button
              type="button"
              className="clean-btn"
              style={{ minHeight: '44px', borderColor: '#FCA5A5', color: '#B91C1C', background: '#FFFFFF' }}
              onClick={() => setSubmitValidationError('')}
            >
              <X size={14} />
              <span>Tutup</span>
            </button>
          </div>
        </div>
      )}

      <div
        className="kpi-sticky-action-bar"
        style={{
          position: 'relative',
          zIndex: 2,
          background: '#FFFFFF',
          border: '1px solid #D8E4EA',
          borderRadius: '8px',
          padding: '0.85rem 1.15rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.85rem',
          boxShadow: '0 1px 4px rgba(7, 37, 52, 0.04)',
          maxWidth: '100%',
        }}
      >
        <div
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            height: '2px',
            background: '#EDF3F6',
          }}
        >
          <div
            ref={scrollReadBarRef}
            style={{
              width: '100%',
              height: '100%',
              background: '#0E7480',
              transformOrigin: 'left center',
              transform: 'scaleX(0)',
            }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', maxWidth: '100%', minWidth: 0 }}>
          <div style={{ overflowX: 'auto', maxWidth: '100%', WebkitOverflowScrolling: 'touch' }}>
            <div
              role="tablist"
              aria-label="Filter bagian KPI"
              style={{
                position: 'relative',
                display: 'grid',
                gridTemplateColumns: `repeat(${availableSectionsForTabs.length + 1}, 1fr)`,
                background: '#EDF3F6',
                padding: '3px',
                borderRadius: '8px',
                border: '1px solid #D8E4EA',
                minWidth: `${Math.max(240, (availableSectionsForTabs.length + 1) * 116)}px`,
              }}
            >
              <div
                ref={tabPillRef}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: '3px',
                  bottom: '3px',
                  left: '3px',
                  width: `calc((100% - 6px) / ${availableSectionsForTabs.length + 1})`,
                  background: '#FFFFFF',
                  borderRadius: '6px',
                  boxShadow: '0 1px 3px rgba(7, 37, 52, 0.08)',
                  border: '1px solid #D8E4EA',
                  zIndex: 1,
                }}
              />
              {[
                {
                  id: 'ALL',
                  label: isUnitMode ? (rowScopeFilter === 'CO_PIC' ? 'Kolaborasi Co-PIC' : 'Indikator Unit Saya') : 'Semua Bagian',
                  sub: isUnitMode ? (rowScopeFilter === 'CO_PIC' ? `${calculated.coPicTotalIndicators} Butir Co-PIC` : `${calculated.picTotalIndicators} Butir PIC`) : 'Lengkap',
                },
                ...availableSectionsForTabs.map((sec) => ({
                  id: sec.code,
                  label: `Bagian ${sec.code}`,
                  sub: sec.isPenaltySection
                    ? `Penalti (${sec.weightDisplay ?? sec.totalWeight})`
                    : `Bobot ${sec.weightDisplay ?? sec.totalWeight}`,
                })),
              ].map((tab) => {
                const isSelected = activeSectionTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setActiveSectionTab(tab.id)}
                    style={{
                      position: 'relative',
                      zIndex: 2,
                      minHeight: '44px',
                      border: 'none',
                      borderRadius: '6px',
                      background: 'transparent',
                      padding: '0.42rem 0.5rem',
                      cursor: 'pointer',
                      color: isSelected ? '#072534' : '#334155',
                      transition: 'color 0.2s ease',
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px', fontFamily: 'Outfit, sans-serif', fontSize: '0.75rem', fontWeight: 700 }}>
                      <Layers size={12} />
                      <span>{tab.label}</span>
                    </div>
                    <div style={{ fontSize: '0.62rem', color: isSelected ? '#094E68' : '#475569', fontWeight: 600 }}>
                      {tab.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {!isUnitMode ? (
            isAdminUnitReview ? (
              <div
                role="group"
                aria-label="Cakupan tampilan indikator seluruh unit"
                style={{
                  display: 'inline-flex',
                  background: '#EDF3F6',
                  padding: '3px',
                  borderRadius: '8px',
                  border: '1px solid #D8E4EA',
                  gap: '2px',
                }}
              >
                <button
                  type="button"
                  onClick={() => setRowScopeFilter('MY_PIC')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    minHeight: '44px',
                    padding: '0.35rem 0.75rem',
                    borderRadius: '6px',
                    border: rowScopeFilter === 'MY_PIC' ? '1px solid #B8CAD4' : '1px solid transparent',
                    background: rowScopeFilter === 'MY_PIC' ? '#FFFFFF' : 'transparent',
                    color: rowScopeFilter === 'MY_PIC' ? '#072534' : '#334155',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <ShieldCheck size={13} />
                  <span>Indikator PIC Utama ({calculated.picTotalIndicators})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRowScopeFilter('ALL')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    minHeight: '44px',
                    padding: '0.35rem 0.75rem',
                    borderRadius: '6px',
                    border: rowScopeFilter === 'ALL' ? '1px solid #B8CAD4' : '1px solid transparent',
                    background: rowScopeFilter === 'ALL' ? '#FFFFFF' : 'transparent',
                    color: rowScopeFilter === 'ALL' ? '#072534' : '#334155',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Layers size={13} />
                  <span>Semua Indikator ({calculated.totalIndicatorsCount})</span>
                </button>
              </div>
            ) : (
              <strong
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.38rem',
                  fontSize: '0.75rem',
                  fontWeight: 800,
                  color: '#094E68',
                }}
              >
                <Layers size={14} />
                <span>Semua Indikator ({calculated.totalIndicatorsCount})</span>
              </strong>
            )
          ) : calculated.coPicTotalIndicators > 0 ? (
            isCoPicOnlyUnit ? (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  color: '#094E68',
                  fontSize: '0.75rem',
                  fontWeight: 800,
                }}
              >
                <Users size={14} />
                <span>Info Kolaborasi Co-PIC ({calculated.coPicTotalIndicators})</span>
              </span>
            ) : (
            <div
              role="group"
              aria-label="Filter PIC Utama vs Co-PIC"
              style={{
                display: 'inline-flex',
                background: '#EDF3F6',
                padding: '3px',
                borderRadius: '8px',
                border: '1px solid #D8E4EA',
                gap: '2px',
              }}
            >
              <button
                type="button"
                onClick={() => setRowScopeFilter('MY_PIC')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  minHeight: '44px',
                  padding: '0.35rem 0.75rem',
                  borderRadius: '6px',
                  border: rowScopeFilter !== 'CO_PIC' ? '1px solid #B8CAD4' : '1px solid transparent',
                  background: rowScopeFilter !== 'CO_PIC' ? '#FFFFFF' : 'transparent',
                  color: rowScopeFilter !== 'CO_PIC' ? '#166534' : '#334155',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <ShieldCheck size={13} />
                <span>Tugas PIC Utama ({calculated.picTotalIndicators})</span>
              </button>
              <button
                type="button"
                onClick={() => setRowScopeFilter('CO_PIC')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  minHeight: '44px',
                  padding: '0.35rem 0.75rem',
                  borderRadius: '6px',
                  border: rowScopeFilter === 'CO_PIC' ? '1px solid #B8CAD4' : '1px solid transparent',
                  background: rowScopeFilter === 'CO_PIC' ? '#FFFFFF' : 'transparent',
                  color: rowScopeFilter === 'CO_PIC' ? '#094E68' : '#334155',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Users size={13} />
                <span>Info Kolaborasi Co-PIC ({calculated.coPicTotalIndicators})</span>
              </button>
            </div>
            )
          ) : (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                color: '#166534',
                fontSize: '0.75rem',
                fontWeight: 800,
              }}
            >
              <ShieldCheck size={14} />
              <span>Tugas PIC Utama Anda: {calculated.picTotalIndicators} Indikator</span>
            </span>
          )}

          {!isSpiMode && (
            <div style={{ fontSize: '0.72rem', color: '#475569', fontWeight: 600 }}>
              Tersimpan ({lastSaved})
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          {!readOnly && !isSpiMode && (
            <>
              <button
                type="button"
                onClick={handleJumpToNextEmptyInput}
                className="clean-btn"
                disabled={isLocked || navigableKeys.length === 0}
                title="Gulir langsung ke kolom isian PIC berikutnya yang masih kosong"
              >
                <Clock3 size={13} />
                <span>Lompat ke Isian Kosong</span>
              </button>

              {!isUnitMode && isAdminPrp && (
                <button type="button" onClick={handleFillSample} className="clean-btn" disabled={isLocked}>
                  <SlidersHorizontal size={13} />
                  <span>Isi Simulasi</span>
                </button>
              )}

              {!isAdminUnitReview && (
                <button type="button" onClick={handleReset} className="clean-btn" disabled={isLocked}>
                  <RotateCcw size={13} />
                  <span>{isAdminPrp && !isUnitMode ? 'Reset Data Periode' : 'Kosongkan Draf'}</span>
                </button>
              )}
            </>
          )}

          <button type="button" onClick={handleExportExcel} className="clean-btn">
            <FileSpreadsheet size={14} />
            <span>{isUnitMode ? 'Export Excel Unit (.xlsx)' : 'Export Excel (.xlsx)'}</span>
          </button>

          <button type="button" onClick={handleExportPDF} className="clean-btn clean-btn-primary">
            <Printer size={14} />
            <span>{isUnitMode ? 'Export PDF Unit' : 'Export PDF Resmi'}</span>
          </button>
        </div>
      </div>

      <div
        style={{
          width: '100%',
          height: '2px',
          background: '#EDF3F6',
          borderRadius: '2px',
          overflow: 'hidden',
        }}
      >
        <div
          ref={fillProgressRef}
          style={{
            width: '100%',
            height: '100%',
            background: '#0E7480',
            transformOrigin: 'left center',
            transform: 'scaleX(0)',
          }}
        />
      </div>

      {visibleSections.length === 0 && (
        <div className="gov-placeholder">
          Tidak ada baris indikator yang ditugaskan ke PIC ({userPicCodes.join(', ') || '-'}) pada filter bagian yang dipilih.
        </div>
      )}

      {visibleSections.map((sec) => {
        const secRevision = integratedBoard?.revisions?.sections?.[sec.code] || null;
        return (
        <div key={sec.code} data-kpi-section-code={sec.code} className="clean-ledger-card ledger-section-card">
          <div className="clean-section-header">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem' }}>
              <strong
                style={{
                  fontFamily: 'Outfit, sans-serif',
                  fontWeight: 800,
                  fontSize: '1.35rem',
                  color: '#094E68',
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                {sec.code}.
              </strong>
              <div>
                <div
                  style={{
                    fontSize: '0.65rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    color: '#475569',
                    textTransform: 'uppercase',
                  }}
                >
                  {sec.isPenaltySection
                    ? `BAGIAN ${sec.code} • FAKTOR PENGURANG KEPATUHAN (MAKS. PENALTI ${sec.weightDisplay} POIN · 0 = PATUH PENUH)`
                    : `BAGIAN ${sec.code} • BOBOT PERSPEKTIF: ${sec.weightDisplay} POIN`}
                </div>
                <h3
                  style={{
                    fontFamily: 'Outfit, sans-serif',
                    fontSize: '1.08rem',
                    fontWeight: 800,
                    color: '#072534',
                    margin: '1px 0 0',
                    letterSpacing: '-0.3px',
                  }}
                >
                  {sec.title}
                </h3>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.75rem 1rem',
                fontSize: '0.78rem',
                color: '#475569',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>
                {isUnitMode ? 'Indikator Unit Anda:' : 'Terisi Lintas Unit:'}{' '}
                <strong style={{ color: '#072534' }}>
                  {isUnitMode ? `${sec.items.filter((i) => i.ratioPercent !== null).length} / ${sec.items.length}` : `${sec.secCompleted} / ${sec.secTotalItems}`}
                </strong>{' '}
                Butir
              </span>
              <span style={{ color: '#D8E4EA' }} aria-hidden="true">|</span>
              {(() => {
                const displaySecScore = isUnitMode ? sec.items.reduce((s, it) => s + (it.weightedScore || 0), 0) : sec.secScore;
                const displayHasFilled = isUnitMode ? sec.items.some((i) => i.ratioPercent !== null) : sec.secCompleted > 0;
                return (
                  <span
                    style={{
                      color: sec.isPenaltySection
                        ? (displaySecScore < 0 ? '#B91C1C' : displayHasFilled ? '#166534' : '#072534')
                        : '#072534',
                      fontWeight: 800,
                      fontFamily: 'Outfit, sans-serif',
                    }}
                  >
                    {sec.isPenaltySection
                      ? `Penalti Bagian ${sec.code}: ${formatIndonesianNumber(displaySecScore, 2)}${displayHasFilled && displaySecScore === 0 ? ' (Patuh Penuh)' : ` (maks. ${sec.weightDisplay})`}`
                      : `Skor Bagian ${sec.code}: ${formatIndonesianNumber(displaySecScore, 2)} / ${sec.weightDisplay}`}
                  </span>
                );
              })()}
              {isAdminPrp && (adminUnitContext?.formId || activeForm?.id || unitForm?.id) && (
                <button
                  type="button"
                  className="clean-mini-btn"
                  style={{
                    minHeight: '44px',
                    padding: '0.35rem 0.7rem',
                    borderColor: secRevision?.comment ? '#F59E0B' : '#B8CAD4',
                    background: secRevision?.comment ? '#FFFBEB' : '#FFFFFF',
                    color: secRevision?.comment ? '#92400E' : '#094E68',
                  }}
                  onClick={() => setSectionRevComposer((prev) => (prev.code === sec.code
                    ? { code: null, text: '', targetColumn: 'Semua Kolom Baris' }
                    : { code: sec.code, text: secRevision?.comment || '', targetColumn: secRevision?.targetColumn || 'Semua Kolom Baris' }))}
                >
                  <MessageSquareWarning size={13} />
                  <span>{secRevision?.comment ? `Edit Revisi Bagian ${sec.code}` : `Catatan Revisi Bagian ${sec.code}`}</span>
                </button>
              )}
            </div>
          </div>

          {secRevision?.comment && (
            <div style={{ padding: '0.7rem 1.4rem', background: '#FFFBEB', borderBottom: '1px solid #FCD34D', color: '#78350F', fontSize: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <div>
                <strong>
                  <MessageSquareWarning size={13} style={{ verticalAlign: 'middle', marginRight: '4px' }} />
                  CATATAN REVISI ADMIN (BAGIAN {sec.code}{secRevision.targetColumn && secRevision.targetColumn !== 'Semua Kolom Baris' ? ` · ${secRevision.targetColumn}` : ''}):
                </strong>{' '}
                {secRevision.comment}
              </div>
              <span style={{ fontSize: '0.66rem', fontWeight: 700, color: '#92400E', fontFamily: 'JetBrains Mono, monospace' }}>
                <MailCheck size={12} style={{ verticalAlign: 'middle' }} /> Notifikasi In-App &amp; Outbox Audit Email PIC Bagian {sec.code}
              </span>
            </div>
          )}

          {isAdminPrp && sectionRevComposer.code === sec.code && (
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setSectionRevComposer({ code: null, text: '', targetColumn: 'Semua Kolom Baris' });
                }
              }}
              style={{ padding: '0.85rem 1.4rem', background: '#FFFBEB', borderBottom: '1px solid #FCD34D', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
            >
              <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#78350F' }}>
                Kirim Catatan Revisi untuk {isAdminUnitReview ? `${adminUnitContext.unitName || adminUnitContext.email} pada ` : 'Seluruh PIC pada '}Bagian {sec.code} ({sec.title})
              </div>
              <select
                name={`sec_rev_col_${sec.code}`}
                className="clean-row-text-input"
                aria-label={`Sasaran kolom revisi Bagian ${sec.code}`}
                value={sectionRevComposer.targetColumn || 'Semua Kolom Baris'}
                onChange={(e) => setSectionRevComposer((prev) => ({ ...prev, targetColumn: e.target.value }))}
                style={{ maxWidth: '320px', fontSize: '0.72rem', fontWeight: 600 }}
              >
                {REVISION_COLUMN_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>Sasaran Kolom: {opt}</option>
                ))}
              </select>
              <textarea
                name={`sec_rev_text_${sec.code}`}
                aria-label={`Isi catatan revisi Bagian ${sec.code}`}
                rows={2}
                className="clean-row-textarea"
                placeholder={`Tulis catatan evaluasi/revisi untuk Bagian ${sec.code}...`}
                value={sectionRevComposer.text}
                onChange={(e) => setSectionRevComposer((prev) => ({ ...prev, text: e.target.value }))}
              />
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="clean-btn clean-btn-primary"
                  style={{ minHeight: '44px', padding: '0.35rem 0.8rem' }}
                  onClick={() => handleSaveSectionRevision(sec.code, sectionRevComposer.text, false, sectionRevComposer.targetColumn)}
                >
                  <Send size={13} />
                  <span>Kirim Revisi Bagian {sec.code} ke PIC</span>
                </button>
                {secRevision?.comment && (
                  <button
                    type="button"
                    className="clean-btn"
                    style={{ minHeight: '44px', padding: '0.35rem 0.8rem', background: '#F0FDF4', color: '#14532D', borderColor: '#86EFAC' }}
                    onClick={() => handleSaveSectionRevision(sec.code, '', true)}
                  >
                    <CheckCircle2 size={13} />
                    <span>Tandai Selesai</span>
                  </button>
                )}
                <button
                  type="button"
                  className="clean-btn"
                  style={{ minHeight: '44px', padding: '0.35rem 0.8rem' }}
                  onClick={() => setSectionRevComposer({ code: null, text: '', targetColumn: 'Semua Kolom Baris' })}
                >
                  <X size={13} />
                  <span>Batal</span>
                </button>
              </div>
            </div>
          )}

          <HorizontalTableViewport panLabel={`Geser tabel Bagian ${sec.code}`}>
            <table className="clean-editorial-table" style={{ minWidth: showExcelFormulaColumn ? '1480px' : '1265px' }}>
              <colgroup>
                <col style={{ width: '58px' }} />
                <col style={{ width: '190px' }} />
                <col style={{ width: '132px' }} />
                <col style={{ width: '205px' }} />
                <col style={{ width: '148px' }} />
                <col style={{ width: '68px' }} />
                <col style={{ width: '94px' }} />
                <col style={{ width: '80px' }} />
                {showExcelFormulaColumn && <col style={{ width: '215px' }} />}
                <col style={{ width: '136px' }} />
                <col style={{ width: '275px' }} />
              </colgroup>

              <thead>
                <tr>
                  <th style={{ textAlign: 'center' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[A]</span>}
                    {String(resolvedHeaders.A || 'NO').toUpperCase()}
                  </th>
                  <th>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[B]</span>}
                    {String(resolvedHeaders.B || 'INDIKATOR KINERJA').toUpperCase()}
                  </th>
                  <th style={{ textAlign: 'center' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[C]</span>}
                    {resolvedHeaders.C && resolvedHeaders.C !== DEFAULT_KPI_COLUMN_HEADERS.C ? String(resolvedHeaders.C).toUpperCase() : 'PENANGGUNG JAWAB (PIC)'}
                  </th>
                  <th>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[D]</span>}
                    {resolvedHeaders.D && resolvedHeaders.D !== DEFAULT_KPI_COLUMN_HEADERS.D ? String(resolvedHeaders.D).toUpperCase() : 'RUMUSAN CAPAIAN'}
                  </th>
                  <th style={{ textAlign: 'right', background: '#EDF3F6', color: '#072534' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[E]</span>}
                    {resolvedHeaders.E && resolvedHeaders.E !== DEFAULT_KPI_COLUMN_HEADERS.E ? String(resolvedHeaders.E).toUpperCase() : 'ISIAN'}
                  </th>
                  <th style={{ textAlign: 'center' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[F]</span>}
                    {String(resolvedHeaders.F || 'BOBOT').toUpperCase()}
                  </th>
                  <th style={{ textAlign: 'center' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[G]</span>}
                    {String(resolvedHeaders.G || 'TARGET').toUpperCase()}
                  </th>
                  <th style={{ textAlign: 'center' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[H]</span>}
                    {String(resolvedHeaders.H || 'SATUAN').toUpperCase()}
                  </th>
                  {showExcelFormulaColumn && (
                    <th>
                      <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[I]</span>
                      {resolvedHeaders.I && resolvedHeaders.I !== DEFAULT_KPI_COLUMN_HEADERS.I ? String(resolvedHeaders.I).toUpperCase() : 'FORMULA EXCEL'}
                    </th>
                  )}
                  <th style={{ textAlign: 'right', background: '#EDF3F6', color: '#072534' }}>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[J · K]</span>}
                    {`${String(resolvedHeaders.J || 'CAPAIAN').toUpperCase()} & ${String(resolvedHeaders.K || 'SKOR').toUpperCase()}`}
                  </th>
                  <th>
                    {showExcelFormulaColumn && <span style={{ display: 'block', fontFamily: 'JetBrains Mono, monospace', fontSize: '0.6rem', color: '#0E7480' }}>[L]</span>}
                    BUKTI EVIDEN &amp; CATATAN
                  </th>
                </tr>
              </thead>

              {(() => {
                const isSectionUnfiltered = !isUnitMode && rowScopeFilter !== 'MY_PIC' && rowScopeFilter !== 'CO_PIC';

                const renderItemRows = (item, itemIdx) => {
                  const rowCount = item.parsedSubs.length;
                  const mergedUpSet = new Set(Array.isArray(item.mergedUpCols) ? item.mergedUpCols : []);
                  const effHideNo = isSectionUnfiltered && (Boolean(item.hideExcelNo) || mergedUpSet.has('A'));
                  const effNoSpan = isSectionUnfiltered ? (item.colRowSpans?.A || item.excelNoRowSpan || rowCount) : rowCount;
                  const effHideInd = isSectionUnfiltered && (Boolean(item.hideIndikatorCell) || mergedUpSet.has('B'));
                  const effIndSpan = isSectionUnfiltered ? (item.colRowSpans?.B || item.indikatorRowSpan || rowCount) : rowCount;
                  const effHidePic = isSectionUnfiltered && mergedUpSet.has('C');
                  const effPicSpan = isSectionUnfiltered ? (item.colRowSpans?.C || rowCount) : rowCount;
                  const effHideBobot = isSectionUnfiltered && mergedUpSet.has('F');
                  const effBobotSpan = isSectionUnfiltered ? (item.colRowSpans?.F || rowCount) : rowCount;
                  const effHideTarget = isSectionUnfiltered && mergedUpSet.has('G');
                  const effTargetSpan = isSectionUnfiltered ? (item.colRowSpans?.G || rowCount) : rowCount;
                  const effHideSatuan = isSectionUnfiltered && mergedUpSet.has('H');
                  const effSatuanSpan = isSectionUnfiltered ? (item.colRowSpans?.H || rowCount) : rowCount;
                  const effHideRumus = isSectionUnfiltered && mergedUpSet.has('I');
                  const effRumusSpan = isSectionUnfiltered ? (item.colRowSpans?.I || rowCount) : rowCount;
                  const effHideCapSkor = isSectionUnfiltered && mergedUpSet.has('J') && mergedUpSet.has('K');
                  const effCapSkorSpan = isSectionUnfiltered && item.colRowSpans?.J > rowCount && item.colRowSpans?.J === item.colRowSpans?.K
                    ? item.colRowSpans.J
                    : rowCount;
                  const progressPct =
                    item.ratioPercent !== null ? Math.min(100, Math.max(0, item.ratioPercent)) : 0;
                  const capMeta = getKpiAchievementMeta(item.ratioPercent, { isPenaltySection: sec.isPenaltySection });
                  const hasSplitTargets = Array.isArray(item.subrowTargets);
                  const canEditRow = item.canEditRow;
                  const isRowInputDisabled = isLocked || ((isUnitMode || isAdminUnitReview) && !canEditRow);
                  const picRoles = resolveItemPicRoles(item);
                  const rowPics = picRoles.allPics;
                  const picDisplayLabel = formatPicDisplay(rowPics, item.picDisplay) || 'Semua Unit';
                  const isHighlightedForReview = highlightedPicsSet.size > 0
                    && Boolean(picRoles.primaryPic)
                    && highlightedPicsSet.has(picRoles.primaryPic.toLowerCase());
                  const isNewlySyncedRow = newlySyncedItemIds.has(item.id);
                  const contributor = contributorMapOverride?.[item.id] || integratedBoard?.contributorsByItem?.[item.id] || null;
                  const itemExcelMeta = excelRowMap.itemRowInfo.get(item.id);
                  const itemStartRow = itemExcelMeta?.startRow || null;
                  const rawPresetFormula = formatPresetExcelFormula(item.calcType, itemExcelMeta);
                  const itemExcelFormula = item.calcType === 'custom' && item.formulaExpr
                    ? `=${toExcelFormulaExpr(item.formulaExpr, itemExcelMeta, cellDirectory.legacyToExcel)}`
                    : (rawPresetFormula ? `=${rawPresetFormula}` : 'Evaluasi Ketepatan Tanggal Target');

                  return item.parsedSubs.map((sub, sIdx) => {
                    const subExcelRow = itemExcelMeta?.subRows?.[sIdx] || (itemStartRow ? itemStartRow + sIdx : null);
                    const cellCoordE = subExcelRow ? `E${subExcelRow}` : '';
                    const boardContributorEmail = String(integratedBoard?.contributorsByItem?.[item.id]?.email || '').trim().toLowerCase();
                    const currentUnitEmailLower = String(unitUser?.email || '').trim().toLowerCase();
                    const isPeerUnitContribution = Boolean(boardContributorEmail && boardContributorEmail !== currentUnitEmailLower);
                    const coPicValue = isUnitMode && canEditRow && !isLocked && !sub.raw && isPeerUnitContribution
                      ? (integratedBoard?.values?.[sub.key] || '')
                      : '';
                    return (
                      <tr
                        key={sub.key}
                        data-kpi-row-id={isSectionUnfiltered && sIdx === 0 ? item.id : undefined}
                        data-kpi-section-code={isSectionUnfiltered && sIdx === 0 ? sec.code : undefined}
                        style={{
                          ...(isSectionUnfiltered && sIdx === 0 && itemIdx > 0 ? { borderTop: '1px solid #D8E4EA' } : null),
                          ...(isSectionUnfiltered && isNewlySyncedRow ? { backgroundColor: '#F0FDF4' } : null),
                        }}
                      >
                        {sIdx === 0 && (
                          <>
                            {!effHideNo && (
                              <td
                                rowSpan={effNoSpan}
                                style={{
                                  textAlign: 'center',
                                  fontWeight: 700,
                                  fontFamily: 'Outfit, sans-serif',
                                  fontSize: '0.86rem',
                                  color: '#094E68',
                                  background: isHighlightedForReview ? '#F0FDF4' : '#FFFFFF',
                                }}
                              >
                                <div>{effNoSpan > rowCount ? (item.excelNo || item.no) : item.no}</div>
                                {showExcelFormulaColumn && itemStartRow && (
                                  <div style={{ fontSize: '0.58rem', fontFamily: 'JetBrains Mono, monospace', color: '#475569', fontWeight: 700, marginTop: '2px' }}>
                                    Baris {itemStartRow}
                                  </div>
                                )}
                              </td>
                            )}

                            {!effHideInd && (
                              <td
                                rowSpan={effIndSpan}
                                style={{
                                  fontWeight: 600,
                                  color: '#072534',
                                  fontSize: '0.83rem',
                                  background: isHighlightedForReview ? '#F0FDF4' : '#FFFFFF',
                                }}
                              >
                                {item.groupBannerTitle && (
                                  <div
                                    style={{
                                      fontSize: '0.68rem',
                                      fontWeight: 800,
                                      color: '#094E68',
                                      marginBottom: '0.28rem',
                                      paddingBottom: '0.22rem',
                                      borderBottom: '1px solid #D8E4EA',
                                    }}
                                  >
                                    {item.groupBannerTitle}
                                  </div>
                                )}
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                                  <span>{item.indikator}</span>
                                  {isNewlySyncedRow && (
                                    <span
                                      style={{
                                        fontSize: '0.65rem',
                                        fontWeight: 800,
                                        color: '#094E68',
                                      }}
                                    >
                                      · Baru (Realtime Admin)
                                    </span>
                                  )}
                                </div>
                                {item.extraNote && (
                                  <div
                                    style={{
                                      marginTop: '0.35rem',
                                      fontSize: '0.69rem',
                                      fontWeight: 700,
                                      color: '#475569',
                                    }}
                                  >
                                    {item.extraNote}
                                  </div>
                                )}
                              </td>
                            )}

                            {!effHidePic && (
                              <td
                                rowSpan={effPicSpan}
                                style={{
                                  textAlign: 'center',
                                  background: '#FFFFFF',
                                }}
                              >
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.22rem', lineHeight: 1.3 }}>
                                  {picRoles.primaryPic ? (
                                    <>
                                      <strong
                                        style={{
                                          fontSize: '0.73rem',
                                          fontWeight: 800,
                                          color: '#094E68',
                                          fontFamily: 'JetBrains Mono, monospace',
                                        }}
                                      >
                                        Utama: {picRoles.primaryPic}
                                      </strong>
                                      {picRoles.coPics.length > 0 && (
                                        <span
                                          style={{
                                            fontSize: '0.65rem',
                                            fontWeight: 600,
                                            color: '#475569',
                                          }}
                                        >
                                          Co-PIC: {picRoles.coPics.join(', ')}
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    <span style={{ fontSize: '0.68rem', color: '#475569', fontWeight: 700 }}>
                                      {picDisplayLabel}
                                    </span>
                                  )}

                                  {isUnitMode && (
                                    <span
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '3px',
                                        fontSize: '0.65rem',
                                        fontWeight: 800,
                                        color: canEditRow ? '#166534' : item.isCoPicRow ? '#094E68' : '#475569',
                                      }}
                                    >
                                      {!canEditRow && <LockKeyhole size={10} />}
                                      {canEditRow ? 'PIC Utama (Input Aktif)' : item.isCoPicRow ? 'Co-PIC (Kolaborasi Info)' : 'Hanya Lihat'}
                                    </span>
                                  )}

                                  {!isUnitMode && isHighlightedForReview && (
                                    <span
                                      style={{
                                        fontSize: '0.65rem',
                                        fontWeight: 800,
                                        color: '#166534',
                                      }}
                                    >
                                      Tugas PIC Utama Unit Ini
                                    </span>
                                  )}
                                </div>
                              </td>
                            )}
                          </>
                        )}

                        <td
                          style={{
                            fontSize: '0.79rem',
                            fontWeight: sub.isDenominator ? 700 : 500,
                            color: sub.isDenominator ? '#072534' : '#334155',
                            background: sub.isDenominator ? '#F7FAFB' : 'transparent',
                          }}
                        >
                          <div>{sub.label}</div>
                          {showExcelFormulaColumn && cellCoordE && (
                            <span style={{ fontSize: '0.6rem', fontFamily: 'JetBrains Mono, monospace', color: '#0E7480', fontWeight: 700 }}>
                              Sel [{cellCoordE}]
                            </span>
                          )}
                        </td>

                        <td
                          className={`clean-input-cell ${sub.isDenominator ? 'is-denominator' : ''} ${focusedKey === sub.key ? 'is-focused' : ''} ${sub.isInvalid ? 'is-invalid' : ''}`}
                        >
                          <input
                            ref={(el) => { inputRefs.current[sub.key] = el; }}
                            name={sub.key}
                            type="text"
                            inputMode={sub.isTextInput ? 'text' : 'decimal'}
                            aria-label={`${showExcelFormulaColumn && cellCoordE ? `[${cellCoordE}] ` : ''}${sec.code}.${item.no} ${sub.label}${isUnitMode && !canEditRow ? ' (hanya lihat)' : ''}`}
                            aria-invalid={Boolean(sub.isInvalid)}
                            className="clean-sheet-input"
                            value={sub.raw}
                            placeholder={
                              isUnitMode && !canEditRow
                                ? '-'
                                : (sub.placeholder && sub.placeholder !== '0' ? sub.placeholder : 'Isi angka')
                            }
                            onFocus={() => setFocusedKey(sub.key)}
                            onBlur={() => setFocusedKey(null)}
                            onChange={(e) => handleCellChange(sub.key, e.target.value)}
                            onKeyDown={(e) => handleKeyDown(e, sub.key)}
                            disabled={isRowInputDisabled}
                          />
                          {sub.isInvalid && (
                            <div
                              role="alert"
                              style={{
                                marginTop: '0.25rem',
                                fontSize: '0.65rem',
                                fontWeight: 700,
                                color: '#991B1B',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.25rem',
                              }}
                            >
                              <AlertTriangle size={11} style={{ flexShrink: 0 }} />
                              <span>{sub.validationError || 'Format tidak valid'}</span>
                            </div>
                          )}
                          {coPicValue && (
                            <button
                              type="button"
                              className="clean-mini-btn"
                              style={{ marginTop: '0.3rem', width: '100%', fontSize: '0.65rem' }}
                              onClick={() => handleCellChange(sub.key, coPicValue)}
                            >
                              <CheckCircle2 size={11} />
                              <span>Pakai isian rekan PIC ({coPicValue})</span>
                            </button>
                          )}
                        </td>

                        {sIdx === 0 && !effHideBobot && (
                          <td
                            rowSpan={effBobotSpan}
                            style={{
                              textAlign: 'center',
                              fontWeight: 700,
                              fontVariantNumeric: 'tabular-nums',
                              color: '#072534',
                              background: '#FFFFFF',
                            }}
                          >
                            <div>{item.bobotDisplay}</div>
                            {sec.isPenaltySection && (
                              <div style={{ fontSize: '0.57rem', fontWeight: 700, color: '#92400E', marginTop: '1px' }}>
                                Maks. penalti
                              </div>
                            )}
                            {showExcelFormulaColumn && itemStartRow && (
                              <div style={{ fontSize: '0.58rem', fontFamily: 'JetBrains Mono, monospace', color: '#475569' }}>
                                [F{itemStartRow}]
                              </div>
                            )}
                          </td>
                        )}

                        {hasSplitTargets ? (
                          <td
                            style={{
                              textAlign: 'center',
                              fontWeight: 600,
                              fontVariantNumeric: 'tabular-nums',
                              color: '#334155',
                              background: '#FFFFFF',
                            }}
                          >
                            <div>{item.subrowTargets[sIdx] || ''}</div>
                            {showExcelFormulaColumn && subExcelRow && (
                              <div style={{ fontSize: '0.58rem', fontFamily: 'JetBrains Mono, monospace', color: '#475569' }}>
                                [G{subExcelRow}]
                              </div>
                            )}
                          </td>
                        ) : (
                          sIdx === 0 && !effHideTarget && (
                            <td
                              rowSpan={effTargetSpan}
                              style={{
                                textAlign: 'center',
                                fontWeight: 600,
                                fontVariantNumeric: 'tabular-nums',
                                color: '#334155',
                                background: '#FFFFFF',
                              }}
                            >
                              <div>{item.calcType === 'compliance_audit_ratio' ? '0% (Nol temuan)' : item.targetDisplay}</div>
                              {showExcelFormulaColumn && itemStartRow && (
                                <div style={{ fontSize: '0.58rem', fontFamily: 'JetBrains Mono, monospace', color: '#475569' }}>
                                  [G{itemStartRow}]
                                </div>
                              )}
                            </td>
                          )
                        )}

                        {sIdx === 0 && (
                          <>
                            {!effHideSatuan && (
                              <td
                                rowSpan={effSatuanSpan}
                                style={{
                                  textAlign: 'center',
                                  fontSize: '0.75rem',
                                  color: '#475569',
                                  background: '#FFFFFF',
                                }}
                              >
                                {item.satuan}
                              </td>
                            )}

                            {showExcelFormulaColumn && !effHideRumus && (
                              <td
                                rowSpan={effRumusSpan}
                                style={{
                                  color: '#334155',
                                  fontSize: '0.76rem',
                                  background: '#FFFFFF',
                                  overflow: 'hidden',
                                  maxWidth: '215px',
                                }}
                              >
                                <div
                                  style={{
                                    fontFamily: 'JetBrains Mono, monospace',
                                    fontSize: '0.69rem',
                                    fontWeight: 700,
                                    color: '#094E68',
                                    marginBottom: '0.24rem',
                                    lineHeight: 1.38,
                                    overflowWrap: 'anywhere',
                                    wordBreak: 'break-all',
                                    maxWidth: '100%',
                                  }}
                                >
                                  {itemExcelFormula}
                                </div>
                                <div style={{ fontSize: '0.72rem', color: '#475569', overflowWrap: 'anywhere' }}>
                                  {item.formula}
                                </div>
                                {item.calcType === 'custom' && (
                                  <small style={{ display: 'block', marginTop: '.3rem', color: '#475569' }}>
                                    {describeKpiFormula(item.formulaExpr, item.subrows, cellDirectory.labels)}
                                  </small>
                                )}
                              </td>
                            )}

                            {!effHideCapSkor && (
                              <td
                                rowSpan={effCapSkorSpan}
                                style={{
                                  textAlign: 'right',
                                  background: '#F7FAFB',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                              <div
                                style={{
                                  fontFamily: 'Outfit, sans-serif',
                                  fontSize: '1.02rem',
                                  fontWeight: 800,
                                  color: capMeta.color,
                                }}
                              >
                                {item.ratioPercent !== null
                                  ? `${formatIndonesianNumber(Math.max(0, item.ratioPercent), 2)}%`
                                  : '-'}
                              </div>
                              {item.ratioPercent !== null && (
                                <div style={{ fontSize: '0.64rem', fontWeight: 800, color: capMeta.color, marginTop: '1px' }}>
                                  {capMeta.label}
                                </div>
                              )}
                              {showExcelFormulaColumn && itemStartRow && (
                                <div style={{ fontSize: '0.58rem', fontFamily: 'JetBrains Mono, monospace', color: '#475569', marginTop: '2px' }}>
                                  [J{itemStartRow} · K{itemStartRow}]
                                </div>
                              )}

                              <div
                                style={{
                                  width: '100%',
                                  height: '3px',
                                  background: '#D8E4EA',
                                  borderRadius: '2px',
                                  overflow: 'hidden',
                                  margin: '0.35rem 0',
                                }}
                              >
                                <div
                                  style={{
                                    width: `${progressPct}%`,
                                    height: '100%',
                                    background: item.ratioPercent !== null ? capMeta.color : '#0E7480',
                                    transition: 'width 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
                                  }}
                                />
                              </div>

                              <div style={{ fontSize: '0.7rem', color: '#475569', fontWeight: 600 }}>
                                {sec.isPenaltySection ? (
                                  item.weightedScore === null ? (
                                    <span>Maks. penalti: {item.bobotDisplay}</span>
                                  ) : item.weightedScore === 0 ? (
                                    <span style={{ color: '#166534', fontWeight: 800 }}>Penalti: 0 (Patuh Penuh)</span>
                                  ) : (
                                    <span style={{ color: '#B91C1C', fontWeight: 800 }}>
                                      Penalti: {formatIndonesianNumber(item.weightedScore, 2)} (maks. {item.bobotDisplay})
                                    </span>
                                  )
                                ) : (
                                  <>
                                    Skor:{' '}
                                    <strong style={{ color: '#072534' }}>
                                      {item.weightedScore !== null
                                        ? formatIndonesianNumber(item.weightedScore, 2)
                                        : '-'}
                                    </strong>{' '}
                                    / {item.bobotDisplay}
                                  </>
                                )}
                              </div>
                            </td>
                            )}

                            <td
                              rowSpan={rowCount}
                              style={{
                                background: '#FFFFFF',
                                verticalAlign: 'top',
                              }}
                            >
                              <RowEvidenceAndNotesCell
                                key={item.id}
                                sectionCode={sec.code}
                                item={item}
                                canEditRow={canEditRow}
                                isLocked={isLocked}
                                isUnitMode={isUnitMode}
                                isAdminPrp={isAdminPrp}
                                isAdminUnitReview={isAdminUnitReview}
                                itemRevision={integratedBoard?.revisions?.items?.[item.id] || null}
                                onSaveItemRevision={handleSaveItemRevision}
                                ownEvidence={ownEvidenceByItem[item.id] || []}
                                sharedEvidence={integratedBoard?.evidenceByItem?.[item.id] || []}
                                noteValue={notes[item.id] ?? ''}
                                isNoteDirty={dirtyNoteIds.has(item.id)}
                                sharedNoteValue={integratedBoard?.notes?.[item.id] || ''}
                                contributor={contributor}
                                onNoteChange={handleNoteChange}
                                onAddEvidence={handleAddRowEvidence}
                                onUpdateEvidence={isAdminUnitReview ? handleUpdateRowEvidence : null}
                                onReviewEvidence={isAdminUnitReview ? handleReviewRowEvidence : null}
                                onRemoveEvidence={handleRemoveRowEvidence}
                                onPreviewEvidence={setPreviewEvidence}
                                onFileRejectError={(msg) => showToast(msg)}
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  });
                };

                return isSectionUnfiltered ? (
                  <tbody className="kpi-indicator-tbody">
                    {sec.items.map((item, itemIdx) => renderItemRows(item, itemIdx))}
                  </tbody>
                ) : (
                  sec.items.map((item, itemIdx) => (
                    <tbody
                      key={item.id}
                      data-kpi-row-id={item.id}
                      data-kpi-section-code={sec.code}
                      className={`kpi-indicator-tbody ${isUnitMode && !item.canEditRow ? 'is-readonly-pic' : ''}`}
                      style={newlySyncedItemIds.has(item.id) ? { boxShadow: 'inset 4px 0 0 #0E7480', backgroundColor: '#F0FDF4' } : undefined}
                    >
                      {renderItemRows(item, itemIdx)}
                    </tbody>
                  ))
                );
              })()}
            </table>
          </HorizontalTableViewport>
        </div>
        );
      })}

      <div
        className="kpi-sheet-summary-card"
        style={{
          padding: '1rem 1.4rem',
          background: '#FFFFFF',
          border: '1px solid #D8E4EA',
          borderRadius: '8px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          fontSize: '0.78rem',
          color: '#475569',
        }}
      >
        <div>
          Navigasi cepat antar sel PIC aktif menggunakan tombol <code>Enter</code> atau panah <code>↑</code> <code>↓</code>.
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.9rem',
            flexWrap: 'wrap',
            fontWeight: 700,
            color: '#072534',
            fontFamily: 'Outfit, sans-serif',
            fontSize: '0.84rem',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {(isUnitMode ? visibleSections : calculated.sections).map((sec) => (
            <React.Fragment key={sec.code}>
              <span>
                {sec.isPenaltySection
                  ? `${sec.code} (Penalti): ${formatIndonesianNumber(sec.secScore, 2)} (maks. ${sec.weightDisplay ?? formatIndonesianNumber(Number(sec.totalWeight) || 0, 2)})`
                  : `${sec.code}: ${formatIndonesianNumber(sec.secScore, 2)} / ${sec.weightDisplay ?? formatIndonesianNumber(Number(sec.totalWeight) || 0, 2)}`}
              </span>
              <span style={{ color: '#D8E4EA' }} aria-hidden="true">|</span>
            </React.Fragment>
          ))}
          {isUnitMode ? (
            (() => {
              const onlyPenaltyUnit = visibleSections.length > 0 && visibleSections.every((s) => s.isPenaltySection);
              return (
                <span
                  style={{
                    color: onlyPenaltyUnit && calculated.picNetScore === 0 && calculated.picFilledInputs > 0
                      ? '#166534'
                      : onlyPenaltyUnit && calculated.picNetScore < 0
                        ? '#B91C1C'
                        : '#094E68',
                    fontWeight: 800,
                    fontSize: '0.9rem',
                  }}
                >
                  {onlyPenaltyUnit
                    ? `Status Kepatuhan Unit: Penalti ${formatIndonesianNumber(calculated.picNetScore, 2)} Poin${calculated.picNetScore === 0 && calculated.picFilledInputs > 0 ? ' (Patuh Penuh)' : ''}`
                    : `Total Skor Unit PIC Anda: ${formatIndonesianNumber(calculated.picNetScore, 2)} Poin`}
                </span>
              );
            })()
          ) : (
            <span
              style={{
                color: '#094E68',
                fontWeight: 800,
                fontSize: '0.9rem',
              }}
            >
              {`Skor Institusi Terpusat: ${formatIndonesianNumber(calculated.netTotalScore, 2)} / ${formatIndonesianNumber(calculated.maxPositiveScore, 0)} Poin`}
            </span>
          )}
        </div>
      </div>

      <EvidencePreviewModal
        evidence={previewEvidence}
        onClose={() => setPreviewEvidence(null)}
        adminActions={isAdminUnitReview ? {
          onReview: (ev, status, reviewNote) => handleReviewRowEvidence(ev.id, status, reviewNote),
          onUpdate: (ev, metadata) => handleUpdateRowEvidence(ev.id, metadata),
        } : null}
      />

      {actionConfirmDialog && (() => {
        const confirmDialogNode = (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kpi-action-confirm-title"
            data-top-modal="true"
            data-confirm-modal="true"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 10050,
              background: 'rgba(7, 37, 52, 0.58)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget) setActionConfirmDialog(null);
            }}
          >
            <div
              style={{
                width: 'min(440px, 100%)',
                maxHeight: '90dvh',
                overflowY: 'auto',
                background: '#FFFFFF',
                borderRadius: '10px',
                border: '1px solid #64748B',
                boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
                padding: '1.35rem',
              }}
            >
              <h3
                id="kpi-action-confirm-title"
                style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
              >
                {actionConfirmDialog.title}
              </h3>
              <p style={{ margin: '0 0 1.15rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155' }}>
                {actionConfirmDialog.message}
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="clean-btn"
                  style={{ minHeight: '44px' }}
                  onClick={() => setActionConfirmDialog(null)}
                >
                  <X size={14} />
                  <span>Batal</span>
                </button>
                <button
                  type="button"
                  className="clean-btn"
                  style={{
                    minHeight: '44px',
                    background: actionConfirmDialog.danger ? '#991B1B' : '#094E68',
                    borderColor: actionConfirmDialog.danger ? '#991B1B' : '#094E68',
                    color: '#FFFFFF',
                  }}
                  onClick={() => {
                    const fn = actionConfirmDialog.onConfirm;
                    setActionConfirmDialog(null);
                    fn?.();
                  }}
                >
                  {actionConfirmDialog.danger ? <Trash2 size={14} /> : <CheckCircle2 size={14} />}
                  <span>{actionConfirmDialog.confirmLabel}</span>
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(confirmDialogNode, document.body) : confirmDialogNode;
      })()}
    </div>
  );
}