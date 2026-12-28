import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  PenLine,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import gsap from 'gsap';
import { useAuth } from '../../auth/hooks/useAuth';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';
import {
  resolveProtectedEvidenceBlobUrl,
  downloadProtectedEvidenceFile,
  hasEvidenceBinary,
  isServerStoredEvidence,
} from '../../../lib/evidenceClient';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { KPI_SECTIONS_CONFIG } from '../../kpi/kpiTemplateConfig';
import {
  canUserEditKpiItem,
  computeKpiExcelRowMap,
  computeKpiItem,
  formatIndonesianNumber,
  getKpiAchievementMeta,
  isUserCoPicOnKpiItem,
  normalizeKpiSections,
  resolveItemPicRoles,
} from '../../kpi/kpiSchema';
import {
  ensureDefaultKpiDistribution,
  formatPeriodDisplayName,
  getFormForPeriod,
  getUnitKpiForm,
  listKpiPeriodsWithStatus,
  readIntegratedKpiBoard,
  readKpiRevisions,
  readKpiWorkflow,
  readUnitDraft,
  readUnitEvidence,
  readUnitSubmission,
  subscribeKpiWorkflow,
} from '../../kpi/kpiWorkflowStore';
import {
  downloadKpiExcelViaBackend,
  downloadKpiPdfViaBackend,
} from '../../../lib/reportClient';
import {
  getAccessToken,
  isBootstrapHydratedForCurrentTab,
  subscribeRealtimeStatus,
} from '../../../lib/realtimeSync';
import KPIDataEntrySheet from '../../kpi/components/KPIDataEntrySheet';
import SPIAuditWorkspace from '../../kpi/components/SPIAuditWorkspace';

function formatItemExcelCoord(itemExcelMeta) {
  const startRow = itemExcelMeta?.startRow;
  if (!startRow) return '-';
  const endRow =
    itemExcelMeta?.subRows?.[itemExcelMeta.subRows.length - 1]
    ?? itemExcelMeta?.endRow
    ?? startRow;
  return endRow > startRow ? `E${startRow}:E${endRow}` : `E${startRow}`;
}

function resolveMatchingPeriodYear(rawPeriod, periodList) {
  if (!rawPeriod) return '';
  const trimmed = String(rawPeriod).trim();
  if (!trimmed) return '';
  const exact = periodList.find(
    (p) => String(p.year || '') === trimmed || String(p.id || '') === trimmed,
  );
  if (exact) return String(exact.year || exact.id);
  const slashSuffix = periodList.find(
    (p) => String(p.year || '').endsWith(`/${trimmed}`) || String(p.id || '').endsWith(`/${trimmed}`),
  );
  return slashSuffix ? String(slashSuffix.year || slashSuffix.id) : trimmed;
}

function DashboardEvidencePreviewModal({ evidence, onClose }) {
  const dialogRef = useRef(null);
  const iframeRef = useRef(null);
  const evidenceKey = evidence ? `${evidence.id || ''}:${evidence.fileId || ''}:${evidence.fileUrl || ''}` : '';
  const [serverState, setServerState] = useState({ key: '', url: '', error: '' });
  const [downloadError, setDownloadError] = useState('');

  const isServerFile = isServerStoredEvidence(evidence);
  const serverPreviewSrc = serverState.key === evidenceKey ? serverState.url : '';
  const previewLoading = Boolean(evidence && isServerFile && serverState.key !== evidenceKey);
  const previewError = downloadError || (serverState.key === evidenceKey ? serverState.error : '');
  const rawSrc = evidence?.dataUrl || evidence?.url || evidence?.href || '';
  const safeExternalUrl = /^https?:\/\//i.test(String(evidence?.url || evidence?.href || '').trim())
    ? String(evidence?.url || evidence?.href || '').trim()
    : '';
  const nameHint = `${evidence?.fileName || ''} ${evidence?.label || ''} ${rawSrc}`;
  const isPdf = Boolean(
    evidence
    && (
      evidence.mimeType === 'application/pdf'
      || /^data:application\/pdf;base64,/i.test(rawSrc)
      || /\.pdf(\?|#|$)/i.test(nameHint)
    ),
  );
  const isImage = Boolean(
    evidence
    && !isPdf
    && (
      /^image\/(png|jpeg|jpg|webp)$/i.test(evidence.mimeType || '')
      || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(rawSrc)
      || /\.(png|jpe?g|webp)(\?|#|$)/i.test(nameHint)
    ),
  );

  useEffect(() => {
    if (!evidence || !isServerFile) return undefined;
    const controller = new AbortController();
    let revokeFn = null;
    let active = true;
    resolveProtectedEvidenceBlobUrl(evidence, controller.signal)
      .then((res) => {
        if (!active) {
          res.revoke?.();
          return;
        }
        revokeFn = res.revoke;
        setServerState({ key: evidenceKey, url: res.url || '', error: '' });
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        setServerState({
          key: evidenceKey,
          url: '',
          error: err?.message || 'Gagal memuat berkas bukti dari penyimpanan privat server.',
        });
      });
    return () => {
      active = false;
      controller.abort();
      if (revokeFn) revokeFn();
    };
  }, [evidence, isServerFile, evidenceKey]);

  const localResolvedSrc = useMemo(() => {
    if (!evidence || !rawSrc || isServerFile) return '';
    if (isPdf && /^data:application\/pdf;base64,/i.test(rawSrc)) {
      try {
        const base64Part = rawSrc.split(',')[1] || '';
        const binary = window.atob(base64Part);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: 'application/pdf' });
        return URL.createObjectURL(blob);
      } catch {
        return '';
      }
    }
    if (isImage && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(rawSrc)) {
      return rawSrc;
    }
    return '';
  }, [evidence, rawSrc, isPdf, isImage, isServerFile]);

  const resolvedSrc = isServerFile ? serverPreviewSrc : localResolvedSrc;
  const safeBlobPdfSrc = typeof resolvedSrc === 'string' && resolvedSrc.startsWith('blob:') ? resolvedSrc : '';
  const safePreviewImageSrc = (typeof resolvedSrc === 'string' && (resolvedSrc.startsWith('blob:') || /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(resolvedSrc)))
    ? resolvedSrc
    : '';

  useEffect(() => {
    if (!localResolvedSrc || !localResolvedSrc.startsWith('blob:')) return undefined;
    return () => {
      URL.revokeObjectURL(localResolvedSrc);
    };
  }, [localResolvedSrc]);

  useEffect(() => {
    if (!evidence) return undefined;
    const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusDialog = () => {
      dialogRef.current?.focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(focusDialog);

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown, true);
      if (prevActive && typeof prevActive.focus === 'function') {
        prevActive.focus({ preventScroll: true });
      }
    };
  }, [evidence, onClose]);

  if (!evidence || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1600,
        background: 'rgba(6, 44, 61, 0.56)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dash-ev-preview-title"
        tabIndex={-1}
        style={{
          width: 'min(920px, 100%)',
          maxHeight: '90dvh',
          background: '#FFFFFF',
          border: '1px solid #094E68',
          borderRadius: '8px',
          boxShadow: '0 24px 48px rgba(7, 37, 52, 0.24)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          color: '#072534',
        }}
      >
        <div
          style={{
            padding: '0.95rem 1.2rem',
            borderBottom: '1px solid #CBD5E1',
            background: '#F7FAFB',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 800, color: '#094E68', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              PRATINJAU BUKTI CAPAIAN KPI · {evidence.status === 'VERIFIED' ? 'TERVERIFIKASI' : 'DOKUMEN EVIDEN'}
            </div>
            <h2
              id="dash-ev-preview-title"
              style={{
                margin: '0.2rem 0 0',
                fontFamily: 'Outfit, sans-serif',
                fontSize: '1.02rem',
                fontWeight: 800,
                color: '#072534',
                overflowWrap: 'anywhere',
              }}
            >
              {evidence.label || evidence.fileName || 'Dokumen Bukti Eviden'}
            </h2>
            {evidence.folderPath && (
              <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', color: '#094E68', marginTop: '0.18rem', overflowWrap: 'anywhere' }}>
                Folder Privat: uploads/{evidence.folderPath}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {hasEvidenceBinary(evidence) ? (
              <button
                type="button"
                className="gov-button"
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setDownloadError('');
                  downloadProtectedEvidenceFile(evidence).catch((err) => {
                    setDownloadError(err?.message || 'Gagal mengunduh berkas bukti.');
                  });
                }}
              >
                <Download size={14} />
                <span>Unduh Berkas</span>
              </button>
            ) : safeExternalUrl ? (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="gov-button"
                style={{ minHeight: '44px', textDecoration: 'none' }}
              >
                <ExternalLink size={14} />
                <span>Buka Tautan</span>
              </a>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="gov-button"
              aria-label="Tutup pratinjau bukti"
              style={{ minHeight: '44px' }}
            >
              <X size={15} />
              <span>Tutup (Esc)</span>
            </button>
          </div>
        </div>

        <div style={{ padding: '1rem', overflowY: 'auto', flex: 1, background: '#EDF3F6', minHeight: '320px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {evidence.adminComment && (
            <div style={{ padding: '0.65rem 0.85rem', borderRadius: '6px', background: '#FFFBEB', border: '1px solid #D97706', color: '#78350F', fontSize: '0.76rem', fontWeight: 600 }}>
              Catatan Admin: {evidence.adminComment}
            </div>
          )}

          {previewLoading ? (
            <div style={{ padding: '2rem 1.25rem', background: '#FFFFFF', borderRadius: '6px', border: '1px solid #CBD5E1', textAlign: 'center', color: '#094E68', fontSize: '0.84rem', fontWeight: 700 }}>
              Memverifikasi SHA-256 &amp; memuat pratinjau berkas dari server privat...
            </div>
          ) : previewError ? (
            <div role="alert" style={{ padding: '1.25rem', background: '#FEF2F2', borderRadius: '6px', border: '1px solid #FCA5A5', textAlign: 'center', color: '#7F1D1D', fontSize: '0.82rem', fontWeight: 700 }}>
              {previewError}
            </div>
          ) : isImage && safePreviewImageSrc ? (
            <div style={{ background: '#FFFFFF', borderRadius: '6px', border: '1px solid #CBD5E1', padding: '0.75rem', display: 'grid', placeItems: 'center' }}>
              <img
                src={safePreviewImageSrc}
                alt={evidence.label || 'Pratinjau bukti gambar'}
                style={{ maxHeight: '66dvh', width: 'auto', maxWidth: '100%', objectFit: 'contain' }}
              />
            </div>
          ) : isPdf && safeBlobPdfSrc ? (
            <iframe
              ref={iframeRef}
              title={`Pratinjau PDF ${evidence.label || 'Bukti KPI'}`}
              src={safeBlobPdfSrc}
              tabIndex={-1}
              onLoad={() => {
                if (document.activeElement === iframeRef.current) {
                  dialogRef.current?.focus({ preventScroll: true });
                }
              }}
              style={{
                width: '100%',
                height: '66dvh',
                border: '1px solid #CBD5E1',
                borderRadius: '6px',
                background: '#FFFFFF',
              }}
            />
          ) : safeExternalUrl ? (
            <div style={{ padding: '2rem 1.25rem', background: '#FFFFFF', borderRadius: '6px', border: '1px solid #CBD5E1', textAlign: 'center' }}>
              <p style={{ margin: '0 0 0.85rem', fontSize: '0.84rem', color: '#334155', overflowWrap: 'anywhere' }}>
                Tautan bukti eksternal: <strong>{safeExternalUrl}</strong>
              </p>
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ent-btn ent-btn-primary"
                style={{ minHeight: '44px', textDecoration: 'none' }}
              >
                <ExternalLink size={14} />
                <span>Buka Dokumen di Tab Baru</span>
              </a>
            </div>
          ) : (
            <div style={{ padding: '2rem 1.25rem', background: '#FFFFFF', borderRadius: '6px', border: '1px solid #CBD5E1', textAlign: 'center', color: '#475569', fontSize: '0.84rem' }}>
              Berkas pratinjau tidak tersedia pada rekaman ini.
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const STATUS_LABELS = {
  EMPTY: 'Belum Mengirim',
  COPIC_ONLY: 'Unit Co-PIC (Kolaborasi)',
  DRAFT: 'Sedang Dikerjakan (Draft)',
  SUBMITTED: 'Menunggu Review Admin',
  NEEDS_REVISION: 'Perlu Revisi',
  APPROVED: 'Disahkan Admin',
  REJECTED: 'Ditolak',
  LOCKED: 'Dikunci Final',
};

export default function Dashboard({ mode = 'unit-dashboard' }) {
  const { currentUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPeriod = searchParams.get('period');
  const [tick, setTick] = useState(0);
  const [previewEv, setPreviewEv] = useState(null);
  const [exportStatus, setExportStatus] = useState(null);
  const [unitSearch, setUnitSearch] = useState('');
  const [unitPerspectiveFilter, setUnitPerspectiveFilter] = useState('ALL');
  const [unitStatusFilter, setUnitStatusFilter] = useState('ALL');
  const [unitRoleFilter, setUnitRoleFilter] = useState('ALL');
  const [unitViewMode, setUnitViewMode] = useState('detail');
  const dashRef = useRef(null);

  const periods = useMemo(() => {
    void tick;
    const all = listKpiPeriodsWithStatus();
    if (currentUser?.role === 'superadmin_prp') return all;
    return all.filter((p) => p.status !== 'Draft');
  }, [tick, currentUser?.role]);

  const activePeriod = useMemo(
    () =>
      periods.find((period) => Boolean(period.inputOpen ?? period.isOpenForInput))
      || periods.find((period) => period.status === 'Active')
      || periods[0],
    [periods],
  );

  const matchedUrlYear = useMemo(
    () => resolveMatchingPeriodYear(urlPeriod, periods),
    [urlPeriod, periods],
  );
  const [manualSelectedYear, setManualSelectedYear] = useState(
    () => activePeriod?.year || activePeriod?.id || '2026',
  );
  const userManuallyPickedArchiveRef = useRef(false);
  const prevActivePeriodKeyRef = useRef(String(activePeriod?.year || activePeriod?.id || ''));
  const selectedYear = matchedUrlYear || manualSelectedYear;
  const [kpiLiveMetrics, setKpiLiveMetrics] = useState(null);

  const handlePeriodChange = (nextPeriod) => {
    const pickedMeta = periods.find(
      (p) => String(p.year) === String(nextPeriod) || String(p.id) === String(nextPeriod),
    );
    userManuallyPickedArchiveRef.current = Boolean(pickedMeta && pickedMeta.status !== 'Active');
    setManualSelectedYear(nextPeriod);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('period', nextPeriod);
        return next;
      },
      { replace: true },
    );
  };

  // Saat Admin mengaktifkan periode baru secara realtime (via SSE/digest), alihkan tampilan PIC otomatis
  // ke periode aktif terbaru apabila pengguna tidak sengaja membuka arsip lama.
  useEffect(() => {
    const currentActiveKey = String(activePeriod?.year || activePeriod?.id || '').trim();
    if (!currentActiveKey) return;
    const prevActiveKey = prevActivePeriodKeyRef.current;
    if (prevActiveKey && prevActiveKey !== currentActiveKey) {
      prevActivePeriodKeyRef.current = currentActiveKey;
      const curSelectedMeta = periods.find(
        (p) => String(p.year) === String(selectedYear) || String(p.id) === String(selectedYear),
      );
      const wasViewingPreviousActive = String(selectedYear) === prevActiveKey;
      const shouldAutoFollow = wasViewingPreviousActive
        || !userManuallyPickedArchiveRef.current
        || !curSelectedMeta;
      if (shouldAutoFollow) {
        userManuallyPickedArchiveRef.current = false;
        setManualSelectedYear(currentActiveKey);
        if (urlPeriod) {
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.set('period', currentActiveKey);
              return next;
            },
            { replace: true },
          );
        }
      }
    } else if (!prevActiveKey) {
      prevActivePeriodKeyRef.current = currentActiveKey;
    }
  }, [activePeriod?.id, activePeriod?.year, periods, selectedYear, urlPeriod, setSearchParams]);

  useEffect(() => {
    ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG, '2026', { silent: true });
    const offKpi = subscribeKpiWorkflow(() => setTick((n) => n + 1));
    const offRealtime = subscribeRealtimeStatus(() => setTick((n) => n + 1));
    const onAdmin = () => setTick((n) => n + 1);
    window.addEventListener('prp-admin-updated', onAdmin);
    return () => {
      offKpi();
      offRealtime();
      window.removeEventListener('prp-admin-updated', onAdmin);
    };
  }, []);

  const effectiveYear =
    periods.length && !periods.some((period) => String(period.year) === String(selectedYear) || String(period.id) === String(selectedYear))
      ? activePeriod?.year || activePeriod?.id || selectedYear
      : selectedYear;

  // Bersihkan parameter URL ?period= yang basi apabila periode terkait sudah dihapus oleh Admin
  useEffect(() => {
    if (!periods.length || !urlPeriod) return;
    const urlStillValid = Boolean(resolveMatchingPeriodYear(urlPeriod, periods));
    if (!urlStillValid && effectiveYear) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('period', effectiveYear);
          return next;
        },
        { replace: true },
      );
    }
  }, [periods, urlPeriod, effectiveYear, setSearchParams]);

  const isHydratingInitialServerState = useMemo(() => {
    void tick;
    return Boolean(getAccessToken()) && !isBootstrapHydratedForCurrentTab();
  }, [tick]);
  const selectedPeriod =
    periods.find((period) => String(period.year) === String(effectiveYear) || String(period.id) === String(effectiveYear))
    || activePeriod;
  const isPeriodOpen = selectedPeriod ? Boolean(selectedPeriod.inputOpen ?? selectedPeriod.isOpenForInput) : true;

  const isSpi = currentUser?.role === 'spi';
  const resolvedMode = isSpi && mode === 'unit-dashboard' ? 'spi-rekap' : mode;

  const unitAnalytics = useMemo(() => {
    void tick;
    if (!currentUser || resolvedMode !== 'unit-dashboard') return null;
    const wf = readKpiWorkflow();
    const form = getUnitKpiForm(currentUser.email, wf, effectiveYear, { fallbackToLatest: false })
      || getFormForPeriod(effectiveYear, wf, { fallbackToLatest: false });
    const hasPeriodSnapshot = Boolean(form);
    const sections = normalizeKpiSections(form?.sections || KPI_SECTIONS_CONFIG);
    const excelRowMap = computeKpiExcelRowMap(sections);
    const sub = form ? readUnitSubmission(form.id, currentUser.email, wf) : null;
    const draft = form ? readUnitDraft(form.id, currentUser.email, wf) : null;
    const evidence = form ? readUnitEvidence(form.id, currentUser.email, wf) : [];
    const board = form ? readIntegratedKpiBoard(form.id, wf, { confirmedOnly: false }) : null;
    const revisions = form ? readKpiRevisions(form.id, wf) : { items: {}, sections: {} };

    const mergedValues = {
      ...(board?.values || {}),
      ...(sub?.values || {}),
      ...(draft?.values || {}),
    };
    const mergedNotes = {
      ...(board?.notes || {}),
      ...(sub?.notes || {}),
      ...(draft?.notes || {}),
    };

    const assignedRows = [];
    const sectionSummary = [];

    sections.forEach((sec) => {
      let secScore = 0;
      let secWeight = 0;
      let secTotal = 0;
      let secFilled = 0;

      (sec.items || []).forEach((item) => {
        const isPrimary = canUserEditKpiItem(item, currentUser);
        const isCoPic = !isPrimary && isUserCoPicOnKpiItem(item, currentUser);
        if (!isPrimary && !isCoPic) return;

        const computed = computeKpiItem(item, mergedValues, Boolean(sec.isPenaltySection), sections);
        const isFilled = computed.ratioPercent !== null && Number.isFinite(computed.ratioPercent);
        const achMeta = isFilled
          ? getKpiAchievementMeta(computed.ratioPercent, { isPenaltySection: Boolean(sec.isPenaltySection) })
          : { tier: 'empty', label: 'Belum Diisi', color: '#475569', needsEvaluation: false };
        const rowExcel = excelRowMap.itemRowInfo.get(item.id);
        const excelCoord = formatItemExcelCoord(rowExcel);
        const picRoles = resolveItemPicRoles(item);
        const rowEv = [
          ...evidence.filter((e) => String(e.indicatorId || e.itemId || '') === item.id),
          ...((board?.evidenceByItem?.[item.id] || []).filter((e) => !evidence.some((own) => own.id === e.id))),
        ];
        const contributor = board?.contributorsByItem?.[item.id] || null;
        const revComment = revisions.items?.[item.id]?.comment || '';

        if (isPrimary) {
          secTotal += 1;
          secWeight += Number(item.bobot) || 0;
          if (isFilled) {
            secFilled += 1;
            secScore += computed.weightedScore || 0;
          }
        }

        assignedRows.push({
          id: item.id,
          code: `${sec.code}.${item.no}`,
          sectionCode: sec.code,
          isPenaltySection: Boolean(sec.isPenaltySection),
          excelCoord,
          indikator: item.indikator,
          isPrimary,
          isCoPic,
          primaryPic: picRoles.primaryPic,
          coPics: picRoles.coPics,
          bobot: item.bobot,
          targetLabel: item.calcType === 'compliance_audit_ratio'
            ? '0% (Nol temuan)'
            : `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : ''}`,
          ratioPercent: isFilled ? computed.ratioPercent : null,
          weightedScore: isFilled ? (computed.weightedScore || 0) : null,
          achMeta,
          evidences: rowEv,
          contributor,
          note: mergedNotes[item.id] || '',
          revComment,
        });
      });

      if (secTotal > 0) {
        sectionSummary.push({
          code: sec.code,
          title: sec.title,
          isPenaltySection: Boolean(sec.isPenaltySection),
          weight: secWeight,
          score: secScore,
          filled: secFilled,
          total: secTotal,
        });
      }
    });

    const primaryRows = assignedRows.filter((r) => r.isPrimary);
    const coPicRows = assignedRows.filter((r) => !r.isPrimary);
    const isCoPicOnlyUnit = primaryRows.length === 0 && coPicRows.length > 0;
    const filledPrimary = primaryRows.filter((r) => r.ratioPercent !== null);
    const onTargetCount = filledPrimary.filter((r) => r.ratioPercent >= 100).length;
    const needsEvalCount = filledPrimary.filter((r) => r.ratioPercent < 100).length;
    const isPenaltyOnlyUnit = primaryRows.length > 0 && primaryRows.every((r) => r.isPenaltySection);
    const totalScore = primaryRows.reduce((sum, r) => sum + (r.weightedScore || 0), 0);
    const effectiveStatus = sub?.status
      || (draft || evidence.length > 0 ? 'DRAFT' : (isCoPicOnlyUnit ? 'COPIC_ONLY' : 'EMPTY'));
    const activeRevisions = assignedRows.filter((r) => r.revComment);

    return {
      form,
      hasPeriodSnapshot,
      sections,
      mergedValues,
      mergedNotes,
      evidence,
      effectiveStatus,
      revisionNote: sub?.revisionNote || '',
      activeRevisions,
      assignedRows,
      primaryRows,
      coPicRows,
      isCoPicOnlyUnit,
      filledCount: filledPrimary.length,
      onTargetCount,
      needsEvalCount,
      isPenaltyOnlyUnit,
      totalScore,
      sectionSummary,
    };
  }, [currentUser, effectiveYear, resolvedMode, tick]);

  const filteredUnitRows = useMemo(() => {
    if (!unitAnalytics) return [];
    const q = unitSearch.trim().toLowerCase();
    return unitAnalytics.assignedRows.filter((row) => {
      if (unitPerspectiveFilter !== 'ALL' && String(row.sectionCode || '').toUpperCase() !== unitPerspectiveFilter) {
        return false;
      }
      if (unitRoleFilter === 'PRIMARY' && !row.isPrimary) return false;
      if (unitRoleFilter === 'COPIC' && row.isPrimary) return false;
      if (unitStatusFilter !== 'ALL') {
        if (unitStatusFilter === 'EMPTY' && row.ratioPercent !== null) return false;
        if (unitStatusFilter === 'GREEN' && (row.ratioPercent === null || row.ratioPercent < 100)) return false;
        if (unitStatusFilter === 'YELLOW' && (row.ratioPercent === null || row.ratioPercent < 90 || row.ratioPercent >= 100)) return false;
        if (unitStatusFilter === 'RED' && (row.ratioPercent === null || row.ratioPercent >= 90)) return false;
        if (unitStatusFilter === 'REVISION' && !row.revComment) return false;
      }
      if (q) {
        const hay = `${row.code} ${row.excelCoord} ${row.indikator} ${row.primaryPic} ${row.note || ''} ${row.revComment || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [unitAnalytics, unitSearch, unitPerspectiveFilter, unitStatusFilter, unitRoleFilter]);

  const hasActiveUnitFilter = Boolean(
    unitSearch.trim()
    || unitPerspectiveFilter !== 'ALL'
    || unitStatusFilter !== 'ALL'
    || unitRoleFilter !== 'ALL',
  );

  const hasUnitAnalytics = Boolean(unitAnalytics);
  useEffect(() => {
    const root = dashRef.current;
    if (!root) return undefined;
    if (resolvedMode !== 'unit-dashboard') {
      const heads = gsap.utils.toArray('.dash-anim-head', root);
      if (heads.length) {
        gsap.set(heads, { opacity: 1, clearProps: 'transform' });
      }
      return undefined;
    }
    return runArchitecturalMotion(root, {
      maskRevealSelector: '.dash-title-line',
      heroSelector: '.dash-anim-head',
      revealGroups: [
        { selector: '.dash-anim-card', stagger: 0.055 },
        { selector: '.dash-anim-section', stagger: 0.06 },
      ],
      instantVisible: true,
    });
  }, [resolvedMode, effectiveYear, hasUnitAnalytics]);

  const picLabel = (currentUser?.picCodes || []).join(', ') || currentUser?.unit || 'KPI';

  const titlePrimary = resolvedMode === 'spi-rekap'
    ? 'Rekapitulasi Tervalidasi'
    : resolvedMode === 'spi-input'
      ? 'Input Mandiri KPI'
      : resolvedMode === 'unit-input'
        ? 'Lembar Inputan KPI'
        : 'Dashboard Capaian KPI';

  const titleSecondary = resolvedMode === 'spi-rekap'
    ? 'Capaian & Eviden Seluruh Unit.'
    : resolvedMode === 'spi-input'
      ? 'Satuan Pengawasan Internal (SPI).'
      : `${currentUser?.unit || 'Unit Kerja Anda'}.`;

  return (
    <div ref={dashRef} style={{ display: 'flex', flexDirection: 'column', paddingBottom: '3rem', color: '#072534' }}>
      <div
        className="dash-header-anim dash-anim-head"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          paddingBottom: '0.85rem',
          borderBottom: '1px solid #D8E4EA',
          fontFamily: 'var(--ent-mono)',
          fontSize: '0.66rem',
          color: '#475569',
          letterSpacing: '0.07em',
          textTransform: 'uppercase',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', minWidth: 0 }}>
          <strong style={{ color: '#094E68' }}>
            {isSpi
              ? (resolvedMode === 'spi-input' ? 'INPUT MANDIRI KPI UNIT SPI' : 'REKAPITULASI TERVALIDASI ADMIN (SPI)')
              : `UNIT KERJA PIC: ${picLabel}`}
          </strong>
          <span aria-hidden="true">·</span>
          <span>
            {`STANDAR CAPAIAN 100% · ${String(selectedPeriod?.label || `Periode ${effectiveYear}`).toUpperCase()}`}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', maxWidth: '100%', minWidth: 0 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', maxWidth: '100%', minWidth: 0 }}>
            <Calendar size={14} color="#0E7480" aria-hidden="true" style={{ flexShrink: 0 }} />
            <select
              name="dashboard_period_filter"
              aria-label="Pilih periode evaluasi KPI"
              value={effectiveYear}
              onChange={(e) => handlePeriodChange(e.target.value)}
              style={{
                minHeight: '44px',
                maxWidth: '100%',
                padding: '0.35rem 0.65rem',
                borderRadius: '6px',
                background: '#F7FAFB',
                border: '1px solid #64748B',
                color: '#072534',
                fontFamily: 'var(--ent-mono)',
                fontSize: '0.7rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {periods.length ? (
                periods.map((period) => {
                  const openFlag = Boolean(period.inputOpen ?? period.isOpenForInput);
                  const statusBadge = openFlag
                    ? 'AKTIF · Terbuka'
                    : period.status === 'Active'
                      ? 'AKTIF · Terkunci'
                      : period.status === 'Draft'
                        ? 'DRAFT · Belum Dibuka'
                        : 'TERKUNCI · Arsip';
                  return (
                    <option key={period.id || period.year} value={period.year || period.id}>
                      {`${period.label || `Periode ${period.year || period.id}`} [${statusBadge}]`}
                    </option>
                  );
                })
              ) : (
                <option value="2026">Periode Evaluasi 2026 [AKTIF · Terbuka]</option>
              )}
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <strong
              style={{
                fontSize: '0.7rem',
                color: isPeriodOpen ? '#166534' : '#B91C1C',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {isPeriodOpen
                ? 'STATUS PERIODE: AKTIF'
                : (selectedPeriod?.status === 'Active'
                    ? `STATUS PERIODE: TERKUNCI (${selectedPeriod?.lockReason || 'Ditutup'})`
                    : selectedPeriod?.status === 'Draft'
                      ? 'STATUS PERIODE: DRAFT'
                      : 'STATUS PERIODE: ARSIP TERKUNCI')}
            </strong>
            {(selectedPeriod?.deadline || selectedPeriod?.end) && (
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  color: '#094E68',
                  whiteSpace: 'nowrap',
                }}
              >
                {`Tenggat: ${(() => {
                  const rawD = selectedPeriod.deadline || selectedPeriod.end;
                  const parsedD = Date.parse(rawD);
                  return Number.isFinite(parsedD)
                    ? new Date(parsedD).toLocaleString('id-ID', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        ...(String(rawD).includes('T') ? { hour: '2-digit', minute: '2-digit' } : {}),
                      })
                    : rawD;
                })()}`}
              </span>
            )}
          </div>
        </div>
      </div>

      <div
        className="dash-header-anim dash-anim-head"
        style={{
          padding: '1.5rem 0 1.35rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          gap: '1.25rem',
          borderBottom: '2px solid #094E68',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontFamily: 'Outfit, sans-serif',
              fontSize: 'clamp(1.85rem, 3.4vw, 2.75rem)',
              fontWeight: 800,
              lineHeight: 1.08,
              letterSpacing: '-0.035em',
              color: '#072534',
            }}
          >
            <span className="dash-title-line" style={{ display: 'block' }}>{titlePrimary}</span>
            <span className="dash-title-line" style={{ display: 'block', color: '#094E68' }}>{titleSecondary}</span>
          </h1>
          <p style={{ margin: '0.65rem 0 0', fontSize: '0.88rem', color: '#334155', maxWidth: '680px', lineHeight: 1.6 }}>
            {resolvedMode === 'spi-rekap'
              ? 'Menampilkan rekapitulasi capaian kinerja dan berkas eviden seluruh unit kerja yang telah disahkan oleh Admin beserta ekspor Excel dan PDF.'
              : resolvedMode === 'spi-input'
                ? 'Ruang penginputan mandiri target indikator kinerja khusus unit Satuan Pengawasan Internal (SPI) beserta unggahan bukti dukung resmi.'
                : resolvedMode === 'unit-input'
                  ? `Isi angka capaian sel Excel pada indikator PIC Utama (${picLabel}), lampirkan berkas bukti dukung, lalu kirim ke Admin untuk disahkan.`
                  : `Ringkasan pemantauan capaian internal unit (${picLabel}), status pengesahan Admin, evaluasi target 100%, dan kelengkapan berkas eviden.`}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {resolvedMode === 'unit-dashboard' && (
            <>
              <Link to={`/internal/kpi?period=${encodeURIComponent(effectiveYear)}`} className="ent-btn ent-btn-primary" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <PenLine size={15} />
                <span>Buka Inputan KPI</span>
              </Link>
              <Link to="/internal/guide" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
                <BookOpen size={15} />
                <span>Buku Panduan</span>
              </Link>
            </>
          )}
          {resolvedMode === 'unit-input' && !isSpi && (
            <Link to={`/internal/dashboard?period=${encodeURIComponent(effectiveYear)}`} className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
              <ShieldCheck size={15} />
              <span>Dashboard KPI Unit</span>
            </Link>
          )}
          {resolvedMode === 'spi-input' && (
            <Link to={`/internal/spi-rekap?period=${encodeURIComponent(effectiveYear)}`} className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
              <FileText size={15} />
              <span>Rekapitulasi Seluruh Unit</span>
            </Link>
          )}
        </div>
      </div>

      {resolvedMode === 'spi-rekap' ? (
        <div style={{ marginTop: '1.25rem' }}>
          <SPIAuditWorkspace
            period={effectiveYear}
            isPeriodOpen={isPeriodOpen}
            onPeriodChange={handlePeriodChange}
          />
        </div>
      ) : resolvedMode === 'spi-input' || resolvedMode === 'unit-input' ? (
        <div style={{ marginTop: '1.25rem' }}>
          <KPIDataEntrySheet
            period={effectiveYear}
            spiSelfInputMode={resolvedMode === 'spi-input'}
            onMetricsUpdate={setKpiLiveMetrics}
            readOnly={!isPeriodOpen && currentUser?.role !== 'superadmin_prp'}
          />
          {kpiLiveMetrics && (
            <div
              style={{
                marginTop: '1.5rem',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 205px), 1fr))',
                border: '1px solid #D8E4EA',
                borderRadius: '8px',
                background: '#FFFFFF',
                overflow: 'hidden',
              }}
            >
              {(kpiLiveMetrics.sectionScores || []).map((sec) => {
                const isPenaltySec = sec.code === 'D' || Number(sec.weight) < 0;
                return (
                <div key={sec.code} style={{ padding: '1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: isPenaltySec ? '#92400E' : '#0E7480' }}>
                    {isPenaltySec ? `BAGIAN ${sec.code} (PENALTI)` : `BAGIAN ${sec.code}`}
                  </span>
                  <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.75rem', fontWeight: 800, color: Number(sec.score) < 0 ? '#B91C1C' : '#072534', margin: '0.35rem 0 0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                    {formatIndonesianNumber(sec.score || 0, 2)}
                  </div>
                  <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                    {`${sec.completed}/${sec.total} butir · ${isPenaltySec ? `Maks. penalti ${sec.weightDisplay}` : `Bobot ${sec.weightDisplay}`}`}
                  </div>
                </div>
                );
              })}
              <div style={{ padding: '1rem 1.2rem' }}>
                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: '#094E68' }}>
                  TOTAL SKOR UNIT
                </span>
                <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.75rem', fontWeight: 800, color: '#094E68', margin: '0.35rem 0 0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                  {formatIndonesianNumber(kpiLiveMetrics.totalScore || 0, 2)}
                </div>
                <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                  {`Terisi ${kpiLiveMetrics.filledCount}/${kpiLiveMetrics.totalCount} indikator PIC`}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : isHydratingInitialServerState ? (
        <div
          role="status"
          style={{
            marginTop: '1.35rem',
            padding: '1.15rem 1.3rem',
            borderRadius: '8px',
            background: '#F7FAFB',
            border: '1px solid #D8E4EA',
            color: '#094E68',
            fontSize: '0.84rem',
            fontWeight: 700,
          }}
        >
          Menyinkronkan data capaian KPI terbaru dari server pusat...
        </div>
      ) : unitAnalytics ? (
        <div style={{ marginTop: '1.35rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {!unitAnalytics.hasPeriodSnapshot && (
            <div
              role="status"
              style={{
                padding: '0.9rem 1.15rem',
                borderRadius: '8px',
                background: '#FFFBEB',
                border: '1px solid #F59E0B',
                color: '#78350F',
                fontSize: '0.8rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.75rem',
              }}
            >
              <span>
                {selectedPeriod?.status === 'Active'
                  ? `Periode aktif ${selectedPeriod?.label || effectiveYear} sedang menyinkronkan distribusi formulir KPI untuk unit ini. Muat ulang halaman atau buka menu Inputan KPI.`
                  : `Periode arsip ${selectedPeriod?.label || effectiveYear} terkunci dan belum memiliki rekaman distribusi pengajuan KPI untuk unit ini. Menampilkan kerangka indikator standar dengan nilai kosong (hanya lihat).`}
              </span>
              {activePeriod && String(activePeriod.year || activePeriod.id) !== String(effectiveYear) && (
                <button
                  type="button"
                  className="ent-btn"
                  style={{ minHeight: '40px', background: '#FFFFFF' }}
                  onClick={() => handlePeriodChange(activePeriod.year || activePeriod.id)}
                >
                  {`Kembali ke ${activePeriod.label || 'Periode Aktif'}`}
                </button>
              )}
            </div>
          )}
          {(unitAnalytics.effectiveStatus === 'NEEDS_REVISION' || unitAnalytics.activeRevisions.length > 0) && (
            <div
              role="alert"
              className="dash-anim-section"
              style={{
                padding: '1rem 1.2rem',
                borderRadius: '8px',
                background: '#FFFBEB',
                border: '1px solid #F59E0B',
                color: '#78350F',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.85rem',
              }}
            >
              <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-start', flex: '1 1 280px' }}>
                <AlertTriangle size={18} color="#92400E" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div style={{ fontSize: '0.8rem', lineHeight: 1.5 }}>
                  <strong style={{ display: 'block', fontSize: '0.84rem' }}>
                    Terdapat Catatan Perbaikan dari Admin pada Pengajuan KPI Unit Anda
                  </strong>
                  <span>
                    {unitAnalytics.revisionNote || unitAnalytics.activeRevisions[0]?.revComment || 'Silakan periksa kembali berkas bukti dukung dan angka realisasi unit Anda.'}
                  </span>
                </div>
              </div>
              <Link
                to={`/internal/kpi?period=${encodeURIComponent(effectiveYear)}`}
                className="ent-btn ent-btn-primary"
                style={{ minHeight: '44px', textDecoration: 'none', background: '#92400E', borderColor: '#92400E' }}
              >
                <PenLine size={14} />
                <span>Perbaiki di Inputan KPI</span>
              </Link>
            </div>
          )}

          {exportStatus && (
            <div
              role={exportStatus.ok ? 'status' : 'alert'}
              style={{
                padding: '0.7rem 1rem',
                borderRadius: '6px',
                background: exportStatus.ok ? '#F0FDF4' : '#FEF2F2',
                border: `1px solid ${exportStatus.ok ? '#166534' : '#B91C1C'}`,
                color: exportStatus.ok ? '#14532D' : '#7F1D1D',
                fontSize: '0.78rem',
                fontWeight: 700,
              }}
            >
              {exportStatus.message}
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
              border: '1px solid #D8E4EA',
              borderRadius: '8px',
              background: '#FFFFFF',
              overflow: 'hidden',
            }}
          >
            <div className="dash-anim-card" style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#0E7480' }}>
                STATUS PENGAJUAN UNIT
              </span>
              <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.25rem', fontWeight: 800, color: '#072534', marginTop: '0.35rem' }}>
                {STATUS_LABELS[unitAnalytics.effectiveStatus] || unitAnalytics.effectiveStatus}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569', marginTop: '0.2rem' }}>
                {unitAnalytics.isCoPicOnlyUnit
                  ? `Unit pendukung kolaborasi pada ${unitAnalytics.coPicRows.length} indikator (pengajuan resmi oleh PIC Utama)`
                  : `${unitAnalytics.evidence.length} berkas/tautan eviden dilampirkan`}
              </div>
            </div>

            <div className="dash-anim-card" style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: unitAnalytics.isPenaltyOnlyUnit ? '#92400E' : '#0E7480' }}>
                {unitAnalytics.isCoPicOnlyUnit
                  ? 'PERAN KOLABORASI CO-PIC'
                  : unitAnalytics.isPenaltyOnlyUnit
                    ? 'PENALTI KEPATUHAN UNIT (D)'
                    : 'SKOR CAPAIAN INTERNAL UNIT'}
              </span>
              <div
                className="dash-unit-odometer"
                data-target={Number(unitAnalytics.totalScore || 0)}
                data-decimals="2"
                style={{
                  fontFamily: 'Outfit, sans-serif',
                  fontSize: '1.9rem',
                  fontWeight: 800,
                  color: unitAnalytics.totalScore < 0 ? '#B91C1C' : (unitAnalytics.isPenaltyOnlyUnit && unitAnalytics.filledCount > 0 ? '#166534' : '#094E68'),
                  marginTop: '0.2rem',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {unitAnalytics.isCoPicOnlyUnit ? `${unitAnalytics.coPicRows.length} Ind.` : formatIndonesianNumber(unitAnalytics.totalScore, 2)}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                {unitAnalytics.isCoPicOnlyUnit
                  ? 'Tidak memiliki beban pengisian mandiri PIC Utama'
                  : unitAnalytics.isPenaltyOnlyUnit
                    ? (unitAnalytics.filledCount > 0 && unitAnalytics.totalScore === 0
                        ? `Patuh penuh tanpa potongan · ${unitAnalytics.filledCount}/${unitAnalytics.primaryRows.length} indikator`
                        : `Terisi ${unitAnalytics.filledCount}/${unitAnalytics.primaryRows.length} indikator kepatuhan`)
                    : `Terisi ${unitAnalytics.filledCount}/${unitAnalytics.primaryRows.length} indikator PIC Utama`}
              </div>
            </div>

            <div className="dash-anim-card" style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#166534' }}>
                MEMENUHI TARGET (&gt;=100%)
              </span>
              <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.9rem', fontWeight: 800, color: '#166534', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {unitAnalytics.onTargetCount}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                Indikator mencapai standar 100%
              </div>
            </div>

            <div className="dash-anim-card" style={{ padding: '1.1rem 1.2rem' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#B91C1C' }}>
                PERLU EVALUASI (&lt;100%)
              </span>
              <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.9rem', fontWeight: 800, color: unitAnalytics.needsEvalCount > 0 ? '#B91C1C' : '#072534', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {unitAnalytics.needsEvalCount}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                Indikator di bawah target 100%
              </div>
            </div>
          </div>

          <section className="gov-table dash-anim-section" aria-label="Ringkasan Indikator KPI Unit">
            <div className="gov-table-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <h2>Matriks Pemantauan Indikator KPI Unit ({picLabel})</h2>
                <span>Daftar indikator tanggung jawab PIC Utama dan kolaborasi Co-PIC beserta koordinat sel Excel dan status eviden</span>
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ent-btn"
                  style={{ minHeight: '44px' }}
                  onClick={async () => {
                    try {
                      const scope = currentUser?.unit || picLabel;
                      const periodLabel = formatPeriodDisplayName(selectedPeriod, effectiveYear);
                      const res = await downloadKpiExcelViaBackend({
                        period: effectiveYear,
                        title: `Laporan KPI Unit ${scope} - ${periodLabel}`,
                        unitLabel: scope,
                        scopeLabel: scope,
                        sections: unitAnalytics.sections,
                        values: unitAnalytics.mergedValues,
                        notes: unitAnalytics.mergedNotes,
                        evidence: unitAnalytics.evidence,
                      });
                      if (res?.ok) {
                        setExportStatus({
                          ok: true,
                          message: 'Berkas Excel KPI Unit berhasil diunduh.',
                        });
                      } else {
                        setExportStatus({
                          ok: false,
                          message: res?.error || 'Gagal mengunduh berkas laporan Excel.',
                        });
                      }
                    } catch (err) {
                      setExportStatus({
                        ok: false,
                        message: err?.message || 'Gagal mengunduh berkas laporan Excel.',
                      });
                    }
                  }}
                >
                  <FileSpreadsheet size={14} />
                  <span>Unduh Excel Unit</span>
                </button>
                <button
                  type="button"
                  className="ent-btn ent-btn-primary"
                  style={{ minHeight: '44px' }}
                  onClick={async () => {
                    try {
                      const scope = currentUser?.unit || picLabel;
                      const periodLabel = formatPeriodDisplayName(selectedPeriod, effectiveYear);
                      const res = await downloadKpiPdfViaBackend({
                        period: effectiveYear,
                        title: `Laporan Evaluasi KPI Unit ${scope} - ${periodLabel}`,
                        unitLabel: scope,
                        scopeLabel: scope,
                        sections: unitAnalytics.sections,
                        values: unitAnalytics.mergedValues,
                        notes: unitAnalytics.mergedNotes,
                        evidence: unitAnalytics.evidence,
                      });
                      if (res?.ok) {
                        setExportStatus({
                          ok: true,
                          message: 'Dokumen PDF Laporan KPI Unit berhasil diunduh.',
                        });
                      } else {
                        setExportStatus({
                          ok: false,
                          message: `${res?.error || 'Gagal mengunduh berkas laporan PDF.'} Membuka dialog cetak peramban sebagai cadangan.`,
                        });
                        if (typeof window !== 'undefined' && typeof window.print === 'function') {
                          window.print();
                        }
                      }
                    } catch (err) {
                      setExportStatus({
                        ok: false,
                        message: `${err?.message || 'Gagal mengunduh berkas laporan PDF.'} Membuka dialog cetak peramban sebagai cadangan.`,
                      });
                      if (typeof window !== 'undefined' && typeof window.print === 'function') {
                        window.print();
                      }
                    }
                  }}
                >
                  <Printer size={14} />
                  <span>Cetak PDF Unit</span>
                </button>
              </div>
            </div>

            <div
              style={{
                padding: '0.85rem 1.15rem',
                background: '#F7FAFB',
                borderBottom: '1px solid #D8E4EA',
                display: 'flex',
                alignItems: 'center',
                gap: '0.65rem',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 0 }}>
                <Search
                  size={15}
                  color="#475569"
                  style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                />
                <input
                  type="search"
                  name="unit_dashboard_search"
                  className="ent-input"
                  aria-label="Cari indikator KPI unit"
                  placeholder="Cari kode indikator, sel Excel, atau nama indikator..."
                  value={unitSearch}
                  onChange={(e) => setUnitSearch(e.target.value)}
                  style={{ paddingLeft: '2.2rem', minHeight: '44px' }}
                />
              </div>

              <select
                name="unit_dashboard_perspective"
                aria-label="Filter perspektif KPI"
                className="ent-select"
                value={unitPerspectiveFilter}
                onChange={(e) => setUnitPerspectiveFilter(e.target.value)}
                style={{ minHeight: '44px', minWidth: '160px', fontWeight: 700 }}
              >
                <option value="ALL">Semua Perspektif</option>
                {unitAnalytics.sectionSummary.map((sec) => (
                  <option key={sec.code} value={sec.code}>
                    Bagian {sec.code} ({sec.total})
                  </option>
                ))}
              </select>

              <select
                name="unit_dashboard_status"
                aria-label="Filter status capaian indikator"
                className="ent-select"
                value={unitStatusFilter}
                onChange={(e) => setUnitStatusFilter(e.target.value)}
                style={{ minHeight: '44px', minWidth: '175px', fontWeight: 700 }}
              >
                <option value="ALL">Semua Status Capaian</option>
                <option value="GREEN">Hijau (Tercapai &gt;=100%)</option>
                <option value="YELLOW">Kuning (Perhatian 90-99%)</option>
                <option value="RED">Merah (Di Bawah 90%)</option>
                <option value="EMPTY">Belum Diisi</option>
                <option value="REVISION">Ada Catatan Revisi</option>
              </select>

              {unitAnalytics.primaryRows.length > 0 && unitAnalytics.coPicRows.length > 0 && (
                <select
                  name="unit_dashboard_role"
                  aria-label="Filter peran PIC unit"
                  className="ent-select"
                  value={unitRoleFilter}
                  onChange={(e) => setUnitRoleFilter(e.target.value)}
                  style={{ minHeight: '44px', minWidth: '150px', fontWeight: 700 }}
                >
                  <option value="ALL">Semua Peran PIC</option>
                  <option value="PRIMARY">PIC Utama ({unitAnalytics.primaryRows.length})</option>
                  <option value="COPIC">Co-PIC ({unitAnalytics.coPicRows.length})</option>
                </select>
              )}

              <div
                role="group"
                aria-label="Mode tampilan dashboard unit"
                style={{
                  display: 'inline-flex',
                  background: '#EDF3F6',
                  border: '1px solid #CBD5E1',
                  borderRadius: '6px',
                  padding: '2px',
                  gap: '2px',
                }}
              >
                <button
                  type="button"
                  aria-pressed={unitViewMode === 'detail'}
                  onClick={() => setUnitViewMode('detail')}
                  style={{
                    minHeight: '38px',
                    padding: '0.3rem 0.65rem',
                    borderRadius: '4px',
                    border: 'none',
                    background: unitViewMode === 'detail' ? '#FFFFFF' : 'transparent',
                    color: unitViewMode === 'detail' ? '#094E68' : '#475569',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Tabel Detail
                </button>
                <button
                  type="button"
                  aria-pressed={unitViewMode === 'summary'}
                  onClick={() => setUnitViewMode('summary')}
                  style={{
                    minHeight: '38px',
                    padding: '0.3rem 0.65rem',
                    borderRadius: '4px',
                    border: 'none',
                    background: unitViewMode === 'summary' ? '#FFFFFF' : 'transparent',
                    color: unitViewMode === 'summary' ? '#094E68' : '#475569',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <Layers size={13} />
                  <span>Ringkas Perspektif</span>
                </button>
              </div>

              {hasActiveUnitFilter && (
                <button
                  type="button"
                  className="ent-btn"
                  style={{ minHeight: '44px' }}
                  onClick={() => {
                    setUnitSearch('');
                    setUnitPerspectiveFilter('ALL');
                    setUnitStatusFilter('ALL');
                    setUnitRoleFilter('ALL');
                  }}
                >
                  <RotateCcw size={14} />
                  <span>Reset Filter</span>
                </button>
              )}
            </div>

            {unitViewMode === 'summary' ? (
              <div
                style={{
                  padding: '1.15rem',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
                  gap: '0.85rem',
                }}
              >
                {unitAnalytics.sectionSummary.length === 0 ? (
                  <div style={{ padding: '1.5rem', textAlign: 'center', color: '#475569', fontSize: '0.8rem' }}>
                    Belum ada ringkasan perspektif pada periode {effectiveYear}.
                  </div>
                ) : (
                  unitAnalytics.sectionSummary
                    .filter((sec) => unitPerspectiveFilter === 'ALL' || sec.code === unitPerspectiveFilter)
                    .map((sec) => (
                      <div
                        key={sec.code}
                        style={{
                          padding: '1rem 1.1rem',
                          borderRadius: '8px',
                          border: '1px solid #D8E4EA',
                          background: '#FFFFFF',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.5rem',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', fontWeight: 800, color: '#0E7480' }}>
                            BAGIAN {sec.code}
                          </span>
                          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, color: '#475569' }}>
                            Terisi {sec.filled}/{sec.total}
                          </span>
                        </div>
                        <strong style={{ fontFamily: 'Outfit, sans-serif', fontSize: '0.95rem', color: '#072534' }}>
                          {sec.title}
                        </strong>
                        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: '0.25rem' }}>
                          <span style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.45rem', fontWeight: 800, color: sec.score < 0 ? '#B91C1C' : '#094E68', fontVariantNumeric: 'tabular-nums' }}>
                            {formatIndonesianNumber(sec.score, 2)}
                          </span>
                          <span style={{ fontSize: '0.72rem', color: '#475569' }}>
                            {sec.isPenaltySection ? `Maks. penalti ${formatIndonesianNumber(sec.weight, 2)}` : `dari bobot ${formatIndonesianNumber(sec.weight, 2)}`}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="ent-btn"
                          style={{ minHeight: '38px', marginTop: '0.25rem', justifyContent: 'center' }}
                          onClick={() => {
                            setUnitPerspectiveFilter(sec.code);
                            setUnitViewMode('detail');
                          }}
                        >
                          Lihat Rincian Bagian {sec.code}
                        </button>
                      </div>
                    ))
                )}
              </div>
            ) : (
            <HorizontalTableViewport panLabel="Geser matriks pemantauan KPI unit">
              <table style={{ width: '100%', minWidth: '880px', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                <thead>
                  <tr style={{ background: '#EDF3F6', borderBottom: '1px solid #64748B', textAlign: 'left', color: '#072534' }}>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>KODE / SEL</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>INDIKATOR KINERJA</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>PERAN PIC</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>BOBOT</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>TARGET</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>CAPAIAN (%)</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>SKOR</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>BUKTI &amp; REVISI</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUnitRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: '2rem 1rem', textAlign: 'center', color: '#475569' }}>
                        {hasActiveUnitFilter
                          ? 'Tidak ada indikator unit yang cocok dengan pencarian atau filter aktif.'
                          : `Belum ada indikator KPI yang ditugaskan ke kode PIC unit ini pada periode ${effectiveYear}.`}
                      </td>
                    </tr>
                  ) : (
                    filteredUnitRows.map((row) => (
                      <tr key={row.id} style={{ borderTop: '1px solid #D8E4EA', background: row.revComment ? '#FFFBEB' : '#FFFFFF' }}>
                        <td style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', whiteSpace: 'nowrap' }}>
                          <strong style={{ color: '#094E68', display: 'block' }}>{row.code}</strong>
                          <span style={{ fontSize: '0.65rem', color: '#475569', fontWeight: 700 }}>
                            {row.excelCoord === '-' ? '-' : `[${row.excelCoord}]`}
                          </span>
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', minWidth: '220px' }}>
                          <div style={{ fontWeight: 700, color: '#072534', lineHeight: 1.45 }}>{row.indikator}</div>
                          {row.note && (
                            <div style={{ fontSize: '0.7rem', color: '#475569', marginTop: '0.2rem' }}>Ket: {row.note}</div>
                          )}
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', whiteSpace: 'nowrap' }}>
                          <strong style={{ fontSize: '0.7rem', color: row.isPrimary ? '#166534' : '#094E68', display: 'block' }}>
                            {row.isPrimary ? `PIC Utama (${row.primaryPic})` : `Co-PIC (Utama: ${row.primaryPic})`}
                          </strong>
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {row.isPenaltySection
                            ? `Maks. ${formatIndonesianNumber(row.bobot, 2)}`
                            : formatIndonesianNumber(row.bobot, 2)}
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {row.targetLabel}
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <strong style={{ fontFamily: 'var(--ent-mono)', color: row.achMeta.color, display: 'block' }}>
                            {row.ratioPercent !== null ? `${formatIndonesianNumber(row.ratioPercent, 2)}%` : '-'}
                          </strong>
                          <span style={{ fontSize: '0.65rem', fontWeight: 800, color: row.achMeta.color }}>
                            {row.achMeta.label}
                          </span>
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontWeight: 800, whiteSpace: 'nowrap', color: Number(row.weightedScore) < 0 ? '#B91C1C' : (row.isPenaltySection && row.ratioPercent !== null ? '#166534' : '#072534') }}>
                          {row.weightedScore !== null
                            ? (row.isPenaltySection && row.weightedScore === 0
                                ? '0 (Patuh)'
                                : formatIndonesianNumber(row.weightedScore, 2))
                            : '-'}
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', minWidth: '200px' }}>
                          {row.revComment && (
                            <div style={{ fontSize: '0.69rem', fontWeight: 700, color: '#92400E', marginBottom: '0.3rem' }}>
                              Revisi Admin: {row.revComment}
                            </div>
                          )}
                          {row.isCoPic && row.contributor && (
                            <div style={{ fontSize: '0.68rem', fontWeight: 700, color: ['APPROVED', 'LOCKED'].includes(row.contributor.status) ? '#166534' : '#094E68', marginBottom: '0.28rem' }}>
                              PIC Utama ({row.contributor.unit || row.primaryPic}):{' '}
                              {row.contributor.status === 'LOCKED'
                                ? 'Dikunci Final'
                                : row.contributor.status === 'APPROVED'
                                  ? 'Disahkan Admin'
                                  : row.contributor.status === 'SUBMITTED'
                                    ? 'Menunggu Review Admin'
                                    : row.contributor.status === 'NEEDS_REVISION'
                                      ? 'Perlu Revisi'
                                      : 'Draft PIC'}
                            </div>
                          )}
                          {row.evidences.length > 0 ? (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                              {row.evidences.map((ev) => (
                                <button
                                  key={ev.id}
                                  type="button"
                                  className="gov-button"
                                  style={{ minHeight: '44px', fontSize: '0.69rem', padding: '0.3rem 0.55rem' }}
                                  onClick={() => setPreviewEv(ev)}
                                >
                                  {ev.status === 'VERIFIED' ? <CheckCircle2 size={12} color="#166534" /> : <Eye size={12} />}
                                  <span>{ev.label}</span>
                                </button>
                              ))}
                            </div>
                          ) : (
                            <span style={{ fontSize: '0.71rem', color: row.isPrimary ? '#B91C1C' : (row.contributor && ['APPROVED', 'LOCKED'].includes(row.contributor.status) ? '#166534' : '#64748B'), fontWeight: 600 }}>
                              {row.isPrimary
                                ? 'Belum ada bukti'
                                : (row.contributor && ['APPROVED', 'LOCKED'].includes(row.contributor.status))
                                  ? `${row.contributor.status === 'LOCKED' ? 'Dikunci Final' : 'Disahkan Admin'} (tanpa berkas lampiran)`
                                  : (row.ratioPercent !== null ? 'Sudah diisi PIC Utama' : 'Menunggu PIC Utama')}
                            </span>
                          )}
                          {row.note && (
                            <div style={{ fontSize: '0.69rem', color: '#334155', marginTop: '0.28rem', lineHeight: 1.4, whiteSpace: 'pre-wrap' }}>
                              Catatan: {row.note}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </HorizontalTableViewport>
            )}
          </section>
        </div>
      ) : null}

      <DashboardEvidencePreviewModal
        evidence={previewEv}
        onClose={() => setPreviewEv(null)}
      />
    </div>
  );
}
