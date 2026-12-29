import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderDown,
  Lock,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { runArchitecturalMotion } from '../../../lib/smoothScroll';
import { useAuth } from '../../auth/hooks/useAuth';
import {
  clampInstitutionTotalScore,
  computeKpiExcelRowMap,
  computeKpiItem,
  computeKpiMaxPositiveScore,
  formatIndonesianNumber,
  getKpiAchievementMeta,
  normalizeKpiSections,
  readPublishedKpiConfig,
  resolveItemPicRoles,
} from '../kpiSchema';
import { KPI_SECTIONS_CONFIG } from '../kpiTemplateConfig';
import {
  ensureDefaultKpiDistribution,
  evaluateRenbangValidationStatus,
  getFormForPeriod,
  listKpiPeriodsWithStatus,
  formatPeriodDisplayName,
  readIntegratedKpiBoard,
  readKpiWorkflow,
  readSpiAuditForForm,
  subscribeKpiWorkflow,
  updateSpiInspectionStatusLocally,
} from '../kpiWorkflowStore';
import {
  downloadKpiExcelViaBackend,
  downloadKpiPdfViaBackend,
  verifyEvidenceLinkLocally,
} from '../../../lib/reportClient';
import { getAccessToken, saveSpiInspectionViaBackend } from '../../../lib/realtimeSync';
import {
  downloadProtectedEvidenceFile,
  downloadEvidenceBundleAsZip,
  hasEvidenceBinary,
} from '../../../lib/evidenceClient';
import KPIDataEntrySheet, { EvidencePreviewModal } from './KPIDataEntrySheet';

function escapeHtml(value, isExcel = false) {
  const raw = String(value ?? '');
  const safe = isExcel && /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeCsvCell(value) {
  const raw = String(value ?? '');
  const safe = /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

const SPI_STATUS_META = Object.freeze({
  BELUM_DIPERIKSA: {
    code: 'BELUM_DIPERIKSA',
    label: 'Belum Diperiksa',
    color: '#334155',
    bg: '#F1F5F9',
    border: '#CBD5E1',
  },
  SESUAI_BUKTI: {
    code: 'SESUAI_BUKTI',
    label: 'Sesuai Bukti',
    color: '#14532D',
    bg: '#F0FDF4',
    border: '#86EFAC',
  },
  PERLU_KLARIFIKASI: {
    code: 'PERLU_KLARIFIKASI',
    label: 'Perlu Klarifikasi',
    color: '#92400E',
    bg: '#FFFBEB',
    border: '#FCD34D',
  },
  TEMUAN_AUDIT: {
    code: 'TEMUAN_AUDIT',
    label: 'Temuan Audit',
    color: '#7F1D1D',
    bg: '#FEF2F2',
    border: '#FCA5A5',
  },
  MENUNGGU_ADMIN: {
    code: 'MENUNGGU_ADMIN',
    label: 'Menunggu Admin',
    color: '#64748B',
    bg: '#F8FAFC',
    border: '#E2E8F0',
  },
});

function resolveSpiStatusMeta(rawStatus, isFilled) {
  const key = String(rawStatus || '').trim().toUpperCase();
  if (key && SPI_STATUS_META[key]) return SPI_STATUS_META[key];
  return isFilled ? SPI_STATUS_META.BELUM_DIPERIKSA : SPI_STATUS_META.MENUNGGU_ADMIN;
}

function triggerEvidenceDownload(ev, onEmptyError = null) {
  if (!ev) return false;
  if (ev.kind === 'file' || hasEvidenceBinary(ev)) {
    if (!hasEvidenceBinary(ev)) {
      onEmptyError?.(`Berkas "${ev.label || ev.fileName || 'Bukti'}" tidak tersedia pada penyimpanan server.`);
      return false;
    }
    downloadProtectedEvidenceFile(ev).catch((err) => {
      onEmptyError?.(err?.message || `Gagal mengunduh berkas "${ev.label || ev.fileName || 'Bukti'}".`);
    });
    return true;
  }
  if (ev.url && /^https?:\/\//i.test(ev.url)) {
    window.open(ev.url, '_blank', 'noopener,noreferrer');
    return true;
  }
  onEmptyError?.(`Tautan bukti "${ev.label || 'Bukti'}" tidak tersedia.`);
  return false;
}

export default function SPIAuditWorkspace({ period = '2026', isPeriodOpen = true, onPeriodChange }) {
  const { currentUser } = useAuth();
  const rootRef = useRef(null);
  const [tick, setTick] = useState(0);
  const [periodOverride, setPeriodOverride] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [picFilter, setPicFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showFullSheet, setShowFullSheet] = useState(false);
  const [previewEvidence, setPreviewEvidence] = useState(null);
  const handleClosePreview = useCallback(() => setPreviewEvidence(null), []);
  const [actionNotice, setActionNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [savingSpiIndicatorId, setSavingSpiIndicatorId] = useState('');
  const [editingSpiNoteRowId, setEditingSpiNoteRowId] = useState('');
  const [spiNoteDraft, setSpiNoteDraft] = useState('');
  const [zipDownloadLabel, setZipDownloadLabel] = useState('');

  const localPeriod = onPeriodChange
    ? String(period || '2026')
    : String(periodOverride ?? period ?? '2026');

  useEffect(() => {
    const cleanP = String(localPeriod || '2026').trim();
    const matchedMeta = listKpiPeriodsWithStatus().find(
      (p) => String(p.id || '') === cleanP || String(p.year || '') === cleanP || String(p.label || '') === cleanP,
    );
    if (!matchedMeta || matchedMeta.status === 'Active') {
      const pub = readPublishedKpiConfig();
      const canUsePub = pub?.sections?.length && (!pub.period || String(pub.period).trim() === cleanP);
      const baseSections = canUsePub ? pub.sections : normalizeKpiSections(KPI_SECTIONS_CONFIG);
      ensureDefaultKpiDistribution(baseSections, cleanP, { silent: true });
    }
    const unsubKpi = subscribeKpiWorkflow(() => setTick((t) => t + 1));
    return () => {
      unsubKpi();
    };
  }, [localPeriod]);

  const periods = useMemo(() => {
    void tick;
    const all = listKpiPeriodsWithStatus();
    if (currentUser?.role === 'superadmin_prp') return all;
    return all.filter((p) => String(p.status || '').trim().toLowerCase() !== 'draft');
  }, [tick, currentUser?.role]);

  const selectedPeriodMeta = useMemo(
    () => periods.find(
      (p) => String(p.id || '') === String(localPeriod)
        || String(p.year || '') === String(localPeriod)
        || String(p.label || '') === String(localPeriod),
    ) || null,
    [periods, localPeriod],
  );

  const workflow = useMemo(() => {
    void tick;
    return readKpiWorkflow();
  }, [tick]);

  const exactPeriodForm = useMemo(
    () => getFormForPeriod(localPeriod, workflow, { fallbackToLatest: false }),
    [localPeriod, workflow],
  );

  const isArchivedWithoutTable = Boolean(selectedPeriodMeta?.status === 'Archived' && !exactPeriodForm?.sections?.length);

  const periodForm = useMemo(() => {
    if (exactPeriodForm) return exactPeriodForm;
    if (isArchivedWithoutTable) return null;
    return getFormForPeriod(localPeriod, workflow, { fallbackToLatest: true })
      || workflow.forms[workflow.forms.length - 1]
      || null;
  }, [exactPeriodForm, isArchivedWithoutTable, localPeriod, workflow]);

  const renbangValidation = useMemo(
    () => (periodForm
      ? evaluateRenbangValidationStatus(periodForm.id, workflow)
      : {
          validatedUnits: 0,
          totalUnits: 0,
          progressPercent: 0,
          isFullyValidated: false,
          renbangExplicitlyLocked: false,
        }),
    [periodForm, workflow],
  );

  // Penyembunyian Data Sebelum Validasi: SPI hanya membaca data yang telah disahkan Admin (confirmedOnly: true).
  const integratedBoard = useMemo(() => {
    if (!periodForm) {
      return {
        form: null,
        values: {},
        notes: {},
        evidenceByItem: {},
        contributorsByItem: {},
        unitStatuses: [],
      };
    }
    return readIntegratedKpiBoard(periodForm.id, workflow, {
      confirmedOnly: true,
    });
  }, [periodForm, workflow]);

  const allBoardEvidence = useMemo(
    () => Object.values(integratedBoard.evidenceByItem || {}).flat(),
    [integratedBoard.evidenceByItem],
  );

  const sections = useMemo(() => {
    if (isArchivedWithoutTable) return [];
    if (periodForm?.sections?.length) {
      return normalizeKpiSections(periodForm.sections);
    }
    const pub = readPublishedKpiConfig();
    if (pub?.sections?.length && (!pub.period || String(pub.period).trim() === String(localPeriod).trim())) {
      return normalizeKpiSections(pub.sections);
    }
    return normalizeKpiSections(KPI_SECTIONS_CONFIG);
  }, [isArchivedWithoutTable, periodForm, localPeriod]);

  const spiAuditRecord = useMemo(
    () => (periodForm ? readSpiAuditForForm(periodForm.id, workflow) : null),
    [periodForm, workflow],
  );

  const excelRowMap = useMemo(() => computeKpiExcelRowMap(sections), [sections]);

  const kpiRows = useMemo(() => {
    const evMap = integratedBoard.evidenceByItem || {};
    const spiItemsMap = spiAuditRecord?.items || {};

    const rows = sections.flatMap((sec) => {
      const secCode = sec.code || 'A';
      return (sec.items || []).map((item) => {
        const computed = computeKpiItem(item, integratedBoard.values || {}, Boolean(sec.isPenaltySection), sections);
        const { primaryPic, coPics } = resolveItemPicRoles(item);
        const itemEvidences = evMap[item.id] || [];
        const parsedSubs = computed.parsedSubs || [];
        const hasFilledSubRow = parsedSubs.some((sr) => sr.isFilled);
        const isFilled = hasFilledSubRow && computed.ratioPercent !== null && Number.isFinite(computed.ratioPercent);
        const itemExcelMeta = excelRowMap.itemRowInfo.get(item.id);
        const endRow = itemExcelMeta
          ? (itemExcelMeta.subRows?.[itemExcelMeta.subRows.length - 1] ?? itemExcelMeta.endRow ?? itemExcelMeta.startRow)
          : null;
        const excelCoord = itemExcelMeta
          ? (itemExcelMeta.startRow === endRow ? `E${itemExcelMeta.startRow}` : `E${itemExcelMeta.startRow}:E${endRow}`)
          : '-';

        const meta = isFilled
          ? getKpiAchievementMeta(computed.ratioPercent, { isPenaltySection: Boolean(sec.isPenaltySection) })
          : { tier: 'empty', label: 'Menunggu Pengesahan Admin', color: '#475569', needsEvaluation: false };

        const subRowSummary = isFilled
          ? parsedSubs
              .map((sr) => {
                const valText = !sr.isFilled
                  ? '-'
                  : sr.isTextInput
                    ? String(sr.raw)
                    : sr.num !== null
                      ? formatIndonesianNumber(sr.num, 2)
                      : String(sr.raw);
                return `${sr.label || sr.key}: ${valText}`;
              })
              .join(' | ')
          : 'Belum disahkan Admin';

        const unitSuffix = item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : '';
        const spiItemAudit = spiItemsMap[item.id] || null;
        const spiStatusMeta = resolveSpiStatusMeta(spiItemAudit?.verificationStatus, isFilled);
        const contributor = integratedBoard.contributorsByItem?.[item.id] || null;
        const contributorStatus = contributor?.status || '';
        const isUnitLocked = contributorStatus === 'LOCKED';
        const isInspectionLocked = !isPeriodOpen || Boolean(periodForm?.renbangExplicitlyLocked) || isUnitLocked;
        const inspectionLockReason = !isPeriodOpen
          ? 'Terkunci (Periode Arsip)'
          : periodForm?.renbangExplicitlyLocked
            ? 'Terkunci (Rekapitulasi Dibuka Kembali)'
            : isUnitLocked
              ? 'Terkunci Final (Unit LOCKED)'
              : '';

        return {
          id: item.id,
          sectionCode: secCode,
          sectionTitle: sec.title,
          isPenaltySection: Boolean(sec.isPenaltySection),
          code: `${secCode}.${item.no}`,
          excelCoord,
          indikator: item.indikator,
          formulaText: item.formula || item.formulaExpr || '',
          primaryPic,
          coPics,
          allPics: [primaryPic, ...coPics].filter(Boolean),
          bobot: item.bobot,
          targetLabel: `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${unitSuffix}`,
          subRowSummary,
          ratioPercent: isFilled ? computed.ratioPercent : null,
          weightedScore: isFilled ? (computed.weightedScore || 0) : 0,
          note: isFilled ? ((integratedBoard.notes || {})[item.id] || '') : '',
          evidences: itemEvidences,
          isFilled,
          meta,
          spiStatusMeta,
          spiAuditNote: String(spiItemAudit?.auditNote || '').trim(),
          contributorStatus,
          isUnitLocked,
          isInspectionLocked,
          inspectionLockReason,
        };
      });
    });

    const positiveScore = rows
      .filter((r) => !r.isPenaltySection && r.isFilled)
      .reduce((acc, r) => acc + (r.weightedScore || 0), 0);
    const penaltyScore = rows
      .filter((r) => r.isPenaltySection && r.isFilled)
      .reduce((acc, r) => acc + (r.weightedScore || 0), 0);
    const filledRows = rows.filter((r) => r.isFilled && r.ratioPercent !== null);
    const belowTargetRows = filledRows.filter((r) => r.ratioPercent < 100);
    const belowTargetCount = belowTargetRows.length;
    const belowTargetCoreCount = belowTargetRows.filter((r) => !r.isPenaltySection).length;
    const belowTargetPenaltyCount = belowTargetRows.filter((r) => r.isPenaltySection).length;
    const maxPositiveScore = computeKpiMaxPositiveScore(sections);
    const institutionScore = clampInstitutionTotalScore(Number((positiveScore + penaltyScore).toFixed(2)), maxPositiveScore);
    const avgRatio = filledRows.length
      ? filledRows.reduce((acc, r) => acc + r.ratioPercent, 0) / filledRows.length
      : null;
    const inspectedCount = filledRows.filter((r) => r.spiStatusMeta?.code && r.spiStatusMeta.code !== 'BELUM_DIPERIKSA' && r.spiStatusMeta.code !== 'MENUNGGU_ADMIN').length;

    return {
      rows,
      institutionScore,
      maxPositiveScore,
      positiveScore,
      penaltyScore,
      filledCount: filledRows.length,
      inspectedCount,
      belowTargetCount,
      belowTargetCoreCount,
      belowTargetPenaltyCount,
      avgRatio,
      avgMeta: avgRatio !== null ? getKpiAchievementMeta(avgRatio) : null,
    };
  }, [sections, integratedBoard, excelRowMap, spiAuditRecord, isPeriodOpen, periodForm?.renbangExplicitlyLocked]);

  const availablePicCodes = useMemo(() => {
    const set = new Set();
    kpiRows.rows.forEach((r) => r.allPics.forEach((p) => set.add(p)));
    return [...set].sort();
  }, [kpiRows.rows]);

  const filteredKpiRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return kpiRows.rows.filter((row) => {
      const matchPic =
        picFilter === 'ALL'
        || row.allPics.some((code) => code.toLowerCase() === picFilter.toLowerCase());
      const rowSpiCode = row.spiStatusMeta?.code
        || (row.isFilled ? 'BELUM_DIPERIKSA' : 'MENUNGGU_ADMIN');
      const matchStatus =
        statusFilter === 'ALL'
        || rowSpiCode === statusFilter;
      const matchQuery =
        !q
        || `${row.code} ${row.excelCoord} ${row.indikator} ${row.primaryPic} ${row.coPics.join(' ')} ${row.note} ${row.subRowSummary}`
          .toLowerCase()
          .includes(q);
      return matchPic && matchStatus && matchQuery;
    });
  }, [kpiRows.rows, picFilter, statusFilter, searchQuery]);

  const filteredBoardEvidence = useMemo(() => {
    const seenIds = new Set();
    const list = [];
    filteredKpiRows.forEach((row) => {
      (row.evidences || []).forEach((ev) => {
        if (!ev) return;
        const dedupeKey = ev.id ? String(ev.id) : `${row.id}:${ev.fileId || ev.url || ev.label || ''}`;
        if (seenIds.has(dedupeKey)) return;
        seenIds.add(dedupeKey);
        list.push(ev);
      });
    });
    return list;
  }, [filteredKpiRows]);

  const downloadableFiles = useMemo(
    () => filteredBoardEvidence.filter((ev) => hasEvidenceBinary(ev)),
    [filteredBoardEvidence],
  );

  const handleSelectPeriod = (nextPeriod) => {
    setPeriodOverride(nextPeriod);
    setPicFilter('ALL');
    setStatusFilter('ALL');
    setSearchQuery('');
    if (typeof onPeriodChange === 'function') {
      onPeriodChange(nextPeriod);
    }
  };

  const handleUpdateSpiInspection = async (row, nextStatus, nextNote = row?.spiAuditNote || '', { noteOnly = false } = {}) => {
    if (!row || !periodForm) return false;
    if (currentUser?.role !== 'spi') {
      setActionError('Hanya akun Auditor SPI yang berwenang menetapkan Status Pemeriksaan SPI.');
      return false;
    }
    if (row.isInspectionLocked) {
      setActionError(
        row.inspectionLockReason
          ? `Status pemeriksaan SPI indikator ${row.code} tidak dapat diubah: ${row.inspectionLockReason}.`
          : `Status pemeriksaan SPI indikator ${row.code} sedang terkunci.`,
      );
      return false;
    }
    setActionError('');
    setActionNotice('');
    setSavingSpiIndicatorId(row.id);
    try {
      const effectiveStatus = nextStatus === 'MENUNGGU_ADMIN' ? 'BELUM_DIPERIKSA' : nextStatus;
      const statusLabel = SPI_STATUS_META[effectiveStatus]?.label || effectiveStatus;
      if (getAccessToken()) {
        const res = await saveSpiInspectionViaBackend({
          formId: periodForm.id,
          period: periodForm.period || localPeriod,
          indicatorId: row.id,
          verificationStatus: effectiveStatus,
          auditNote: nextNote,
        });
        if (!res?.ok) {
          throw new Error(res?.error || 'Gagal menyimpan Status Pemeriksaan SPI ke server.');
        }
      } else {
        updateSpiInspectionStatusLocally(
          periodForm.id,
          periodForm.period || localPeriod,
          row.id,
          { verificationStatus: effectiveStatus, auditNote: nextNote },
          currentUser,
        );
      }
      setTick((t) => t + 1);
      setEditingSpiNoteRowId('');
      if (noteOnly) {
        const cleanNote = String(nextNote || '').trim();
        setActionNotice(
          cleanNote
            ? `Catatan pemeriksaan SPI indikator ${row.code} berhasil disimpan (status tetap "${statusLabel}").`
            : `Catatan pemeriksaan SPI indikator ${row.code} berhasil dihapus (status tetap "${statusLabel}").`,
        );
      } else {
        setActionNotice(`Status pemeriksaan SPI indikator ${row.code} ditetapkan menjadi "${statusLabel}".`);
      }
      return true;
    } catch (err) {
      setActionError(err?.message || 'Gagal memperbarui Status Pemeriksaan SPI.');
      return false;
    } finally {
      setSavingSpiIndicatorId('');
    }
  };

  const buildSpiTableRowsHtml = (isExcel = true) =>
    filteredKpiRows
      .map((row) => {
        const evSummary = row.evidences.length
          ? row.evidences
              .map((ev) => `${ev.label || ev.fileName || 'Bukti'} (${ev.kind === 'file' ? ev.fileName || 'Berkas' : ev.url || '-'}) [${ev.status || 'VERIFIED'}]`)
              .join('; ')
          : 'Menunggu pengesahan Admin';
        return `<tr>
          <td>${escapeHtml(row.code, isExcel)}</td>
          <td>${escapeHtml(row.excelCoord, isExcel)}</td>
          <td>${escapeHtml(row.indikator, isExcel)}</td>
          <td>${escapeHtml(row.primaryPic || '-', isExcel)}</td>
          <td>${escapeHtml(row.coPics.join(', ') || '-', isExcel)}</td>
          <td>${escapeHtml(row.subRowSummary, isExcel)}</td>
          <td style="text-align:right;">${escapeHtml(formatIndonesianNumber(row.bobot, 2))}</td>
          <td style="text-align:right;">${escapeHtml(row.targetLabel, isExcel)}</td>
          <td style="text-align:right;font-weight:700;color:${row.meta.color};">${row.ratioPercent !== null ? escapeHtml(`${formatIndonesianNumber(row.ratioPercent, 2)}%`) : '-'}</td>
          <td style="font-weight:700;color:${row.meta.color};">${escapeHtml(row.meta.label, isExcel)}</td>
          <td style="text-align:right;font-weight:700;">${row.isFilled ? escapeHtml(formatIndonesianNumber(row.weightedScore, 2)) : '-'}</td>
          <td style="font-weight:700;color:${row.spiStatusMeta.color};">${escapeHtml(row.spiStatusMeta.label, isExcel)}</td>
          <td>${escapeHtml(row.note || '-', isExcel)}</td>
          <td>${escapeHtml(evSummary, isExcel)}</td>
        </tr>`;
      })
      .join('');

  const handleExportExcel = async () => {
    setActionError('');
    const clientExcelFallback = () => {
      const rowsHtml = buildSpiTableRowsHtml(true);
      const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Rekapitulasi SPI KPI ITPLN Periode ${escapeHtml(localPeriod)}</title>
  <style>
    body { font-family: Arial, sans-serif; font-size: 11px; color: #072534; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #94A3B8; padding: 6px 8px; vertical-align: top; }
    th { background: #094E68; color: #FFFFFF; font-weight: bold; }
  </style>
</head>
<body>
  <h2>REKAPITULASI CAPAIAN &amp; EVIDEN TERVALIDASI (SPI) - PORTAL KPI ITPLN</h2>
  <p><strong>Periode Evaluasi:</strong> ${escapeHtml(localPeriod)} | <strong>Skor Tervalidasi:</strong> ${escapeHtml(formatIndonesianNumber(kpiRows.institutionScore, 2))} / ${escapeHtml(formatIndonesianNumber(kpiRows.maxPositiveScore, 0))} Poin | <strong>Indikator Terisi:</strong> ${kpiRows.filledCount}/${kpiRows.rows.length} | <strong>Cakupan:</strong> Khusus Data Disahkan Admin</p>
  <table>
    <thead>
      <tr>
        <th>Kode</th>
        <th>Sel Excel</th>
        <th>Indikator Kinerja</th>
        <th>PIC Utama</th>
        <th>Co-PIC</th>
        <th>Rincian Angka Isian</th>
        <th>Bobot</th>
        <th>Target</th>
        <th>Capaian Riil (%)</th>
        <th>Status Evaluasi</th>
        <th>Skor Terbobot</th>
        <th>Status Pemeriksaan SPI</th>
        <th>Keterangan Unit</th>
        <th>Dokumen Bukti Tervalidasi</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;

      const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Rekapitulasi-SPI-KPI-ITPLN-${localPeriod}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    };

    const matchedSpiPeriod = periods.find(
      (p) => String(p.id || '') === String(localPeriod) || String(p.year || '') === String(localPeriod),
    ) || periodForm || localPeriod;
    const spiPeriodLabel = formatPeriodDisplayName(matchedSpiPeriod);

    const res = await downloadKpiExcelViaBackend({
      period: localPeriod,
      scopeLabel: 'Rekapitulasi-SPI-Tervalidasi',
      unitLabel: 'Rekapitulasi Seluruh Unit Tervalidasi Admin (SPI)',
      confirmedOnly: true,
      title: `Rekapitulasi Hasil Capaian KPI Tervalidasi SPI Periode ${spiPeriodLabel}`,
      sections,
      values: integratedBoard.values,
      notes: integratedBoard.notes,
      evidence: allBoardEvidence,
    }, clientExcelFallback);

    if (!res?.ok) {
      setActionError(res?.error || 'Gagal mengekspor berkas Excel.');
      return;
    }
    setActionNotice(`Rekapitulasi Excel SPI periode ${spiPeriodLabel} berhasil diunduh.`);
  };

  const handleExportPdf = async () => {
    setActionError('');
    const matchedSpiPeriod = periods.find(
      (p) => String(p.id || '') === String(localPeriod) || String(p.year || '') === String(localPeriod),
    ) || periodForm || localPeriod;
    const spiPeriodLabel = formatPeriodDisplayName(matchedSpiPeriod);
    let popupBlocked = false;
    const clientPrintFallback = () => {
      const printWin = window.open('', '_blank', 'width=1240,height=880');
      if (!printWin) {
        popupBlocked = true;
        setActionError('Pop-up diblokir browser. Izinkan pop-up pada bilah alamat untuk mencetak laporan PDF.');
        return;
      }
      const rowsHtml = buildSpiTableRowsHtml(false);
      printWin.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Laporan Rekapitulasi SPI KPI ITPLN Periode ${escapeHtml(spiPeriodLabel)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    body { font-family: Inter, Arial, sans-serif; font-size: 8pt; color: #072534; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #94A3B8; padding: 4px 6px; vertical-align: top; }
    th { background: #094E68; color: #FFFFFF; font-weight: bold; }
  </style>
</head>
<body>
  <h2 style="margin:0 0 4px;">LAPORAN REKAPITULASI CAPAIAN &amp; EVIDEN TERVALIDASI (SPI) - PORTAL KPI ITPLN</h2>
  <p style="margin:0 0 10px;"><strong>Periode Evaluasi:</strong> ${escapeHtml(spiPeriodLabel)} | <strong>Skor Tervalidasi:</strong> ${escapeHtml(formatIndonesianNumber(kpiRows.institutionScore, 2))} / ${escapeHtml(formatIndonesianNumber(kpiRows.maxPositiveScore, 0))} Poin | <strong>Indikator Terisi:</strong> ${kpiRows.filledCount}/${kpiRows.rows.length} | <strong>Cakupan:</strong> Khusus Data Disahkan Admin</p>
  <table>
    <thead>
      <tr>
        <th>Kode</th>
        <th>Sel Excel</th>
        <th>Indikator Kinerja</th>
        <th>PIC Utama</th>
        <th>Co-PIC</th>
        <th>Rincian Angka Isian</th>
        <th>Bobot</th>
        <th>Target</th>
        <th>Capaian Riil (%)</th>
        <th>Status Evaluasi</th>
        <th>Skor Terbobot</th>
        <th>Status Pemeriksaan SPI</th>
        <th>Keterangan Unit</th>
        <th>Dokumen Bukti Tervalidasi</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`);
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
      period: localPeriod,
      scopeLabel: 'Rekapitulasi-SPI-Tervalidasi',
      unitLabel: 'Rekapitulasi Seluruh Unit Tervalidasi Admin (SPI)',
      confirmedOnly: true,
      title: `Laporan Rekapitulasi Capaian & Eviden KPI Tervalidasi (SPI) - Periode ${spiPeriodLabel}`,
      sections,
      values: integratedBoard.values,
      notes: integratedBoard.notes,
      evidence: allBoardEvidence,
    }, clientPrintFallback);

    if (popupBlocked) return;
    if (!res?.ok) {
      setActionError(res?.error || 'Gagal mengekspor dokumen PDF.');
      return;
    }
    setActionNotice(
      res.mode === 'backend-pdf'
        ? `Dokumen PDF Rekapitulasi SPI periode ${spiPeriodLabel} berhasil diunduh.`
        : `Jendela cetak laporan PDF Rekapitulasi SPI periode ${spiPeriodLabel} dibuka.`,
    );
  };

  const handleDownloadEvidenceCsv = () => {
    setActionError('');
    try {
      const header = [
        'periode',
        'kode_indikator',
        'koordinat_excel',
        'unit_atau_pic_utama',
        'status_pemeriksaan_spi',
        'jenis_bukti',
        'judul_bukti',
        'nama_berkas_atau_url',
        'status_verifikasi_admin',
      ];
      const matchedSpiCsvPeriod = periods.find(
        (p) => String(p.id || '') === String(localPeriod)
          || String(p.year || '') === String(localPeriod)
          || (periodForm && (String(p.id || '') === String(periodForm.periodId || '') || String(p.year || '') === String(periodForm.period || ''))),
      ) || periodForm || localPeriod;
      const spiCsvPeriodLabel = formatPeriodDisplayName(matchedSpiCsvPeriod);
      const hasExplicitSpiFilter = picFilter !== 'ALL' || statusFilter !== 'ALL' || Boolean(searchQuery.trim());
      const rowsForCsv = hasExplicitSpiFilter ? filteredKpiRows : kpiRows.rows;
      const kpiEvLines = rowsForCsv.flatMap((row) => {
        if (row.evidences.length > 0) {
          return row.evidences.map((ev) =>
            [
              spiCsvPeriodLabel,
              row.code,
              row.excelCoord,
              ev.unitName || ev.ownerUnit || row.primaryPic || '-',
              row.spiStatusMeta?.label || 'Belum Diperiksa',
              ev.kind || 'link',
              ev.label || ev.fileName || 'Bukti KPI',
              ev.kind === 'file' ? ev.fileName || 'berkas-lokal' : ev.url || '-',
              ev.status || 'VERIFIED',
            ]
              .map(escapeCsvCell)
              .join(','),
          );
        }
        const hasSpiVerdict = Boolean(
          row.spiStatusMeta?.code
          && !['BELUM_DIPERIKSA', 'MENUNGGU_ADMIN'].includes(row.spiStatusMeta.code),
        );
        if (row.isFilled || hasSpiVerdict) {
          return [
            [
              spiCsvPeriodLabel,
              row.code,
              row.excelCoord,
              row.primaryPic || '-',
              row.spiStatusMeta?.label || 'Belum Diperiksa',
              '-',
              'Tanpa lampiran bukti (disahkan Admin)',
              '-',
              '-',
            ]
              .map(escapeCsvCell)
              .join(','),
          ];
        }
        return [];
      });

      const csvContent = '\ufeff' + [header.join(','), ...kpiEvLines].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const safePeriodSlug = String(spiCsvPeriodLabel || localPeriod || '2026').replace(/[^a-zA-Z0-9_-]+/g, '-');
      const a = document.createElement('a');
      a.href = url;
      a.download = `Manifest-Eviden-Tervalidasi-SPI-${safePeriodSlug}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setActionNotice(
        kpiEvLines.length > 0
          ? `Daftar manifest eviden tervalidasi (${kpiEvLines.length} entri) berhasil diunduh dalam format CSV.`
          : `Manifest eviden CSV berhasil diunduh (0 entri eviden yang disahkan Admin pada periode ${spiCsvPeriodLabel}).`,
      );
    } catch (err) {
      setActionError(err?.message || 'Gagal membuat berkas CSV manifest eviden SPI.');
    }
  };

  const handleDownloadAllEvidenceFiles = async () => {
    if (zipDownloadLabel) return;
    if (!downloadableFiles.length) {
      setActionNotice(
        'Belum ada berkas PDF atau gambar unggahan lokal dari unit yang telah disahkan Admin pada periode ini.',
      );
      return;
    }
    setActionError('');
    setZipDownloadLabel(`Mengemas ${downloadableFiles.length} berkas ke arsip ZIP...`);
    try {
      const activeSearchIndicatorIds = searchQuery.trim()
        ? filteredKpiRows.map((r) => r.id).filter(Boolean)
        : [];
      const matchedSpiZipPeriod = periods.find(
        (p) => String(p.id || '') === String(localPeriod)
          || String(p.year || '') === String(localPeriod)
          || (periodForm && (String(p.id || '') === String(periodForm.periodId || '') || String(p.year || '') === String(periodForm.period || ''))),
      ) || periodForm || localPeriod;
      const resolvedSpiZipPeriod = formatPeriodDisplayName(matchedSpiZipPeriod);
      const res = await downloadEvidenceBundleAsZip({
        files: downloadableFiles,
        allEvidence: filteredBoardEvidence,
        formId: periodForm?.id || '',
        period: resolvedSpiZipPeriod || periodForm?.periodLabel || periodForm?.period || localPeriod || '2026',
        scopeLabel: picFilter !== 'ALL' ? `SPI-Eviden-${picFilter}` : 'SPI-Eviden-Tervalidasi',
        filters: {
          picCode: picFilter || 'ALL',
          indicatorIds: activeSearchIndicatorIds,
        },
        onProgress: (p) => {
          if (p?.label) setZipDownloadLabel(p.label);
        },
      });
      setActionNotice(
        `Arsip ZIP "${res.filename}" berhasil diunduh (${res.fileCount} berkas bukti tervalidasi + MANIFEST_EVIDEN.csv).`,
      );
    } catch (err) {
      setActionError(err?.message || 'Gagal mengemas berkas eviden ke dalam arsip ZIP.');
    } finally {
      setZipDownloadLabel('');
    }
  };

  useEffect(() => {
    if (!rootRef.current) return undefined;
    return runArchitecturalMotion(rootRef.current, {
      heroSelector: '.spi-anim-hero',
      revealGroups: [
        { selector: '.spi-anim-card', stagger: 0.05 },
        { selector: '.spi-anim-block', stagger: 0.06 },
      ],
      instantVisible: true,
    });
  }, [localPeriod]);

  return (
    <section ref={rootRef} aria-label="Dashboard Rekapitulasi Capaian & Eviden Seluruh Unit" style={{ display: 'flex', flexDirection: 'column', gap: '1.2rem' }}>
      <div
        className="spi-anim-hero"
        style={{
          padding: '1.15rem 1.35rem',
          borderRadius: '8px',
          border: '1px solid #CBD5E1',
          background: '#F7FAFB',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', minWidth: 0, flex: '1 1 320px' }}>
          <ShieldCheck size={20} color="#094E68" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <strong style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.05rem', fontWeight: 800, color: '#072534' }}>
                Dashboard Rekapitulasi Capaian &amp; Eviden Seluruh Unit (SPI)
              </strong>
              <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 800, color: '#094E68' }}>
                KHUSUS DATA DISAHKAN ADMIN
              </strong>
            </div>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: '#334155', lineHeight: 1.55 }}>
              Data capaian serta berkas eviden unit kerja hanya ditampilkan setelah disahkan/divalidasi oleh Admin. Data yang belum disahkan atau dibatalkan pengesahannya (Batal Sahkan) disembunyikan otomatis.
            </p>
            <div style={{ marginTop: '0.45rem', fontSize: '0.74rem', color: '#475569', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span>
                Status siklus:{' '}
                <strong style={{ color: isPeriodOpen ? '#166534' : '#B91C1C', fontWeight: 800 }}>
                  {isPeriodOpen ? 'AKTIF' : 'ARSIP HISTORIS'}
                </strong>
              </span>
              <span>·</span>
              <span>
                Pengesahan Admin:{' '}
                <strong style={{ color: renbangValidation.renbangExplicitlyLocked ? '#92400E' : (renbangValidation.validatedUnits > 0 ? '#166534' : '#92400E'), fontWeight: 800 }}>
                  {renbangValidation.renbangExplicitlyLocked
                    ? `0/${renbangValidation.totalUnits} UNIT DISAHKAN (0% · Rekap Dikunci Admin)`
                    : `${renbangValidation.validatedUnits}/${renbangValidation.totalUnits} UNIT DISAHKAN (${renbangValidation.progressPercent}%)`}
                </strong>
              </span>
              <span>·</span>
              <span>
                Pemeriksaan SPI:{' '}
                <strong style={{ color: '#094E68', fontWeight: 800 }}>
                  {kpiRows.inspectedCount}/{kpiRows.filledCount} INDIKATOR DIPERIKSA
                </strong>
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="ent-btn ent-btn-primary" style={{ minHeight: '44px' }} onClick={handleExportExcel}>
            <FileSpreadsheet size={15} />
            <span>Ekspor Excel (.xlsx)</span>
          </button>
          <button type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={handleExportPdf}>
            <Printer size={15} />
            <span>Ekspor PDF (.pdf)</span>
          </button>
          <button type="button" className="ent-btn" style={{ minHeight: '44px' }} onClick={handleDownloadEvidenceCsv}>
            <Download size={15} />
            <span>Manifest Eviden (.csv)</span>
          </button>
          <button
            type="button"
            className="ent-btn"
            style={{ minHeight: '44px' }}
            disabled={Boolean(zipDownloadLabel)}
            onClick={handleDownloadAllEvidenceFiles}
          >
            <FolderDown size={15} />
            <span>{zipDownloadLabel || `Unduh Berkas Eviden (.zip · ${downloadableFiles.length})`}</span>
          </button>
        </div>
      </div>

      {isArchivedWithoutTable && (
        <div
          role="status"
          style={{
            padding: '0.9rem 1.1rem',
            borderRadius: '8px',
            border: '1px solid #FCD34D',
            background: '#FFFBEB',
            color: '#92400E',
            fontSize: '0.82rem',
            fontWeight: 700,
            lineHeight: 1.55,
          }}
        >
          Arsip periode {formatPeriodDisplayName(selectedPeriodMeta || localPeriod)} tidak memiliki struktur tabel KPI tersimpan. Sistem tidak menampilkan struktur maupun skor periode berjalan agar data historis tidak tertukar.
        </div>
      )}

      {actionNotice && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: '0.7rem 1rem',
            borderRadius: '6px',
            border: '1px solid #86EFAC',
            background: '#F0FDF4',
            color: '#14532D',
            fontSize: '0.79rem',
            fontWeight: 700,
          }}
        >
          {actionNotice}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            padding: '0.7rem 1rem',
            borderRadius: '6px',
            border: '1px solid #FCA5A5',
            background: '#FEF2F2',
            color: '#7F1D1D',
            fontSize: '0.79rem',
            fontWeight: 700,
          }}
        >
          {actionError}
        </div>
      )}

      {kpiRows.filledCount === 0 && (
        <div
          role="status"
          className="spi-anim-block"
          style={{
            padding: '0.95rem 1.2rem',
            borderRadius: '8px',
            background: '#FFFBEB',
            border: '1px solid #F59E0B',
            color: '#78350F',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.85rem',
            fontSize: '0.8rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem', flex: '1 1 300px' }}>
            <Lock size={17} color="#92400E" style={{ flexShrink: 0, marginTop: '2px' }} />
            <div style={{ lineHeight: 1.5 }}>
              <strong>Belum ada data unit kerja yang disahkan Admin pada Periode {formatPeriodDisplayName(periods.find((p) => String(p.year || p.id) === String(localPeriod)) || periodForm || localPeriod)}.</strong>{' '}
              Sesuai kebijakan tata kelola, pengajuan unit yang masih berstatus Draft, Menunggu Review, atau Perlu Revisi belum ditampilkan di akun SPI sampai disahkan oleh Admin.
            </div>
          </div>
          {currentUser?.role === 'spi' && (
            <Link to="/internal/spi-kpi" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none', background: '#FFFFFF' }}>
              <FileText size={14} />
              <span>Buka Input Mandiri KPI SPI</span>
            </Link>
          )}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
          border: '1px solid #CBD5E1',
          borderRadius: '8px',
          background: '#FFFFFF',
          overflow: 'hidden',
        }}
      >
        <div className="spi-anim-card" style={{ padding: '1rem 1.15rem', borderRight: '1px solid #E2E8F0' }}>
          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
            SKOR TERVALIDASI ADMIN
          </span>
          <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.85rem', fontWeight: 800, color: '#072534', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
            {formatIndonesianNumber(kpiRows.institutionScore, 2)}
            <span style={{ fontSize: '0.88rem', fontWeight: 600, color: '#475569', marginLeft: '0.28rem' }}>
              / {formatIndonesianNumber(kpiRows.maxPositiveScore, 0)} poin
            </span>
          </div>
          <span style={{ fontSize: '0.73rem', color: '#475569' }}>
            Positif {formatIndonesianNumber(kpiRows.positiveScore, 2)} · Penalti {formatIndonesianNumber(kpiRows.penaltyScore, 2)}
          </span>
        </div>

        <div className="spi-anim-card" style={{ padding: '1rem 1.15rem', borderRight: '1px solid #E2E8F0' }}>
          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
            RATA-RATA CAPAIAN DISAHKAN
          </span>
          <div
            style={{
              fontFamily: 'Outfit, sans-serif',
              fontSize: '1.85rem',
              fontWeight: 800,
              color: kpiRows.avgMeta ? kpiRows.avgMeta.color : '#475569',
              marginTop: '0.2rem',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {kpiRows.avgRatio !== null ? `${formatIndonesianNumber(kpiRows.avgRatio, 2)}%` : '-'}
          </div>
          <strong style={{ fontSize: '0.72rem', color: kpiRows.avgMeta ? kpiRows.avgMeta.color : '#475569', fontWeight: 800 }}>
            {kpiRows.avgMeta ? kpiRows.avgMeta.label : 'Menunggu Pengesahan'}
          </strong>
        </div>

        <div className="spi-anim-card" style={{ padding: '1rem 1.15rem', borderRight: '1px solid #E2E8F0' }}>
          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
            INDIKATOR &amp; BERKAS EVIDEN SAH
          </span>
          <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.85rem', fontWeight: 800, color: '#094E68', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
            {kpiRows.filledCount}/{kpiRows.rows.length}
          </div>
          <span style={{ fontSize: '0.73rem', color: '#475569' }}>
            {`${allBoardEvidence.length} berkas/tautan eviden telah disahkan`}
          </span>
        </div>

        <div className="spi-anim-card" style={{ padding: '1rem 1.15rem' }}>
          <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
            INDIKATOR PERLU EVALUASI (&lt;100%)
          </span>
          <div
            style={{
              fontFamily: 'Outfit, sans-serif',
              fontSize: '1.85rem',
              fontWeight: 800,
              color: kpiRows.belowTargetCount > 0 ? '#B91C1C' : '#166534',
              marginTop: '0.2rem',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {kpiRows.belowTargetCount}
          </div>
          <span style={{ fontSize: '0.73rem', color: '#475569' }}>
            {kpiRows.belowTargetCount > 0
              ? `Cakupan A-D: ${kpiRows.belowTargetCoreCount} Bag. A-C · ${kpiRows.belowTargetPenaltyCount} Kepatuhan D`
              : 'Cakupan A-D · Standar target 100%'}
          </span>
        </div>
      </div>

      <div
        className="spi-anim-block"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.75rem',
          paddingBottom: '0.75rem',
          borderBottom: '2px solid #094E68',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <CheckCircle2 size={16} color="#166534" />
          <strong style={{ fontSize: '0.84rem', color: '#072534' }}>
            Rekapitulasi Indikator &amp; Dokumen Eviden Tervalidasi ({filteredKpiRows.length} Baris)
          </strong>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.74rem', fontWeight: 700, color: '#072534' }}>
            <Calendar size={14} color="#094E68" />
            <span>Periode:</span>
            <select
              name="spi_period_filter"
              aria-label="Filter periode pada Rekapitulasi SPI"
              className="ent-select"
              style={{ minHeight: '44px', minWidth: '180px', fontWeight: 700 }}
              value={localPeriod}
              onChange={(e) => handleSelectPeriod(e.target.value)}
            >
              {periods.map((p) => {
                const pVal = p.year || p.id;
                const openFlag = Boolean(p.isOpenForInput ?? p.inputOpen ?? p.status === 'Active');
                return (
                  <option key={p.id || pVal} value={pVal}>
                    {formatPeriodDisplayName(p)} ({openFlag ? 'Aktif' : 'Historis'})
                  </option>
                );
              })}
            </select>
          </label>

          <button
            type="button"
            className="ent-btn"
            style={{ minHeight: '44px' }}
            onClick={() => setShowFullSheet((prev) => !prev)}
          >
            <Eye size={14} />
            <span>{showFullSheet ? 'Tabel Pemeriksaan Eviden' : 'Format Lembar Kerja Utuh'}</span>
          </button>
        </div>
      </div>

      {showFullSheet ? (
        <KPIDataEntrySheet
          key={`spi-full:${periodForm?.id || localPeriod}:${periodForm?.resetAt || ''}`}
          sectionsOverride={sections}
          tableConfigOverride={periodForm?.tableConfig || null}
          valuesOverride={integratedBoard.values}
          notesOverride={integratedBoard.notes}
          evidenceOverride={allBoardEvidence}
          contributorMapOverride={integratedBoard.contributorsByItem}
          integratedBoardOverride={integratedBoard}
          period={localPeriod}
          confirmedOnly
          readOnly
          persist={false}
        />
      ) : (
        <div className="spi-anim-block" style={{ border: '1px solid #CBD5E1', borderRadius: '8px', background: '#FFFFFF', overflow: 'hidden' }}>
          <div
            style={{
              padding: '0.9rem 1.15rem',
              background: '#F7FAFB',
              borderBottom: '1px solid #CBD5E1',
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ position: 'relative', flex: '1 1 260px', minWidth: 0 }}>
              <Search
                size={15}
                color="#475569"
                style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
              />
              <input
                name="spi_search_query"
                type="search"
                className="ent-input"
                aria-label="Cari indikator KPI atau bukti dukung"
                placeholder="Cari kode indikator, koordinat sel Excel (misal E3), nama KPI, atau PIC..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ paddingLeft: '2.2rem', minHeight: '44px' }}
              />
            </div>

            <select
              name="spi_pic_filter"
              aria-label="Filter kode PIC pada Rekapitulasi SPI"
              className="ent-select"
              style={{ minHeight: '44px', minWidth: '185px', fontWeight: 700 }}
              value={picFilter}
              onChange={(e) => setPicFilter(e.target.value)}
            >
              <option value="ALL">Semua Unit Kerja / PIC</option>
              {availablePicCodes.map((code) => (
                <option key={code} value={code}>
                  Unit / PIC: {code}
                </option>
              ))}
            </select>

            <select
              name="spi_status_filter"
              aria-label="Filter status pemeriksaan SPI"
              className="ent-select"
              style={{ minHeight: '44px', minWidth: '205px', fontWeight: 700 }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="ALL">Semua Status Pemeriksaan</option>
              <option value="SESUAI_BUKTI">Sesuai Bukti</option>
              <option value="PERLU_KLARIFIKASI">Perlu Klarifikasi</option>
              <option value="TEMUAN_AUDIT">Temuan Audit</option>
              <option value="BELUM_DIPERIKSA">Belum Diperiksa (Disahkan Admin)</option>
              <option value="MENUNGGU_ADMIN">Menunggu Pengesahan Admin</option>
            </select>

            {(searchQuery || picFilter !== 'ALL' || statusFilter !== 'ALL') && (
              <button
                type="button"
                className="ent-btn"
                style={{ minHeight: '44px' }}
                onClick={() => {
                  setSearchQuery('');
                  setPicFilter('ALL');
                  setStatusFilter('ALL');
                }}
              >
                <RotateCcw size={14} />
                <span>Reset Filter</span>
              </button>
            )}
          </div>

          <HorizontalTableViewport panLabel="Geser tabel Rekapitulasi SPI KPI dan Eviden">
            <table style={{ width: '100%', minWidth: '1150px', borderCollapse: 'collapse', fontSize: '0.77rem' }}>
              <thead>
                <tr style={{ background: '#EDF3F6', borderBottom: '1px solid #64748B', color: '#334155', textAlign: 'left' }}>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>Kode / Sel</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>Indikator Kinerja</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>PIC Utama &amp; Co-PIC</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>Rincian Isian Tervalidasi</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase', textAlign: 'right' }}>Bobot</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase', textAlign: 'right' }}>Target 100%</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase', textAlign: 'right' }}>Capaian (%)</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase', textAlign: 'right' }}>Skor</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>Status Pemeriksaan SPI</th>
                  <th style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textTransform: 'uppercase' }}>Berkas Eviden Disahkan</th>
                </tr>
              </thead>
              <tbody>
                {filteredKpiRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} style={{ padding: '2.25rem 1rem', textAlign: 'center', color: '#475569' }}>
                      Tidak ada baris indikator KPI yang sesuai dengan filter pencarian.
                    </td>
                  </tr>
                ) : (
                  filteredKpiRows.map((row) => (
                    <tr key={row.id} style={{ borderBottom: '1px solid #E2E8F0', verticalAlign: 'top' }}>
                      <td style={{ padding: '0.75rem 0.8rem', fontFamily: 'var(--ent-mono)', whiteSpace: 'nowrap' }}>
                        <strong style={{ color: '#094E68', fontWeight: 800, display: 'block' }}>{row.code}</strong>
                        <span style={{ fontSize: '0.65rem', color: '#475569', fontWeight: 700 }}>[{row.excelCoord}]</span>
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', minWidth: '230px' }}>
                        <div style={{ fontWeight: 700, color: '#072534', lineHeight: 1.45 }}>{row.indikator}</div>
                        {row.note && (
                          <div style={{ marginTop: '0.28rem', fontSize: '0.72rem', color: '#334155' }}>
                            <strong>Catatan Unit:</strong> {row.note}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', minWidth: '155px', fontSize: '0.74rem', lineHeight: 1.45 }}>
                        <strong style={{ color: '#094E68', display: 'block', fontWeight: 800 }}>
                          Utama: {row.primaryPic || '-'}
                        </strong>
                        {row.coPics.length > 0 && (
                          <span style={{ color: '#475569', fontWeight: 600 }}>
                            Co-PIC: {row.coPics.join(', ')}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', minWidth: '195px', fontSize: '0.73rem', color: row.isFilled ? '#334155' : '#64748B', lineHeight: 1.48 }}>
                        {row.subRowSummary}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums' }}>
                        {formatIndonesianNumber(row.bobot, 2)}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {row.targetLabel}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <strong style={{ fontFamily: 'var(--ent-mono)', fontWeight: 800, color: row.meta.color, display: 'block' }}>
                          {row.ratioPercent !== null ? `${formatIndonesianNumber(row.ratioPercent, 2)}%` : '-'}
                        </strong>
                        <span style={{ fontSize: '0.66rem', fontWeight: 800, color: row.meta.color }}>
                          {row.meta.label}
                        </span>
                      </td>
                      <td
                        style={{
                          padding: '0.75rem 0.8rem',
                          textAlign: 'right',
                          fontFamily: 'var(--ent-mono)',
                          fontWeight: 800,
                          color: row.weightedScore < 0 ? '#B91C1C' : '#072534',
                        }}
                      >
                        {row.isFilled ? formatIndonesianNumber(row.weightedScore, 2) : '-'}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', minWidth: '175px' }}>
                        {row.isFilled && currentUser?.role === 'spi' ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            <select
                              name={`spi_inspection_status_${row.id}`}
                              aria-label={`Status pemeriksaan SPI untuk ${row.code} ${row.indikator}`}
                              data-spi-status={row.spiStatusMeta.code}
                              data-spi-locked={row.isInspectionLocked ? 'true' : 'false'}
                              disabled={savingSpiIndicatorId === row.id || row.isInspectionLocked}
                              title={row.inspectionLockReason || ''}
                              value={row.spiStatusMeta.code}
                              onChange={(e) => handleUpdateSpiInspection(row, e.target.value, row.spiAuditNote)}
                              style={{
                                minHeight: '36px',
                                padding: '0.25rem 0.5rem',
                                borderRadius: '5px',
                                border: `1px solid ${row.spiStatusMeta.border}`,
                                background: row.isInspectionLocked ? '#F1F5F9' : row.spiStatusMeta.bg,
                                color: row.isInspectionLocked ? '#475569' : row.spiStatusMeta.color,
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                cursor: savingSpiIndicatorId === row.id ? 'wait' : (row.isInspectionLocked ? 'not-allowed' : 'pointer'),
                                opacity: row.isInspectionLocked ? 0.85 : 1,
                                width: '100%',
                              }}
                            >
                              <option value="BELUM_DIPERIKSA">Belum Diperiksa</option>
                              <option value="SESUAI_BUKTI">Sesuai Bukti</option>
                              <option value="PERLU_KLARIFIKASI">Perlu Klarifikasi</option>
                              <option value="TEMUAN_AUDIT">Temuan Audit</option>
                            </select>
                            {row.isInspectionLocked && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.25rem',
                                  fontSize: '0.64rem',
                                  fontWeight: 700,
                                  color: '#475569',
                                }}
                              >
                                <Lock size={11} />
                                <span>{row.inspectionLockReason}</span>
                              </span>
                            )}
                            {!row.isInspectionLocked && editingSpiNoteRowId === row.id ? (
                              <div
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setEditingSpiNoteRowId('');
                                  }
                                }}
                                style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}
                              >
                                <textarea
                                  name={`spi_note_${row.id}`}
                                  aria-label={`Catatan pemeriksaan SPI ${row.code}`}
                                  rows={2}
                                  value={spiNoteDraft}
                                  onChange={(e) => setSpiNoteDraft(e.target.value)}
                                  placeholder="Catatan pemeriksaan SPI (opsional)..."
                                  style={{
                                    width: '100%',
                                    padding: '0.35rem 0.45rem',
                                    borderRadius: '4px',
                                    border: '1px solid #94B8C7',
                                    fontSize: '0.69rem',
                                    fontFamily: 'inherit',
                                    color: '#072534',
                                    boxSizing: 'border-box',
                                  }}
                                />
                                <div style={{ display: 'flex', gap: '0.3rem' }}>
                                  <button
                                    type="button"
                                    className="ent-btn ent-btn-primary"
                                    style={{ minHeight: '32px', padding: '0.2rem 0.55rem', fontSize: '0.67rem' }}
                                    disabled={savingSpiIndicatorId === row.id}
                                    onClick={() => handleUpdateSpiInspection(
                                      row,
                                      row.spiStatusMeta.code === 'MENUNGGU_ADMIN' ? 'BELUM_DIPERIKSA' : row.spiStatusMeta.code,
                                      spiNoteDraft,
                                      { noteOnly: true },
                                    )}
                                  >
                                    Simpan
                                  </button>
                                  <button
                                    type="button"
                                    className="ent-btn"
                                    style={{ minHeight: '32px', padding: '0.2rem 0.5rem', fontSize: '0.67rem' }}
                                    onClick={() => setEditingSpiNoteRowId('')}
                                  >
                                    Batal
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                {row.spiAuditNote && (
                                  <div style={{ fontSize: '0.69rem', color: '#334155', lineHeight: 1.4 }}>
                                    {row.spiAuditNote}
                                  </div>
                                )}
                                {!row.isInspectionLocked && (
                                  <button
                                    type="button"
                                    className="ent-btn"
                                    style={{ minHeight: '30px', padding: '0.18rem 0.45rem', fontSize: '0.66rem', alignSelf: 'flex-start' }}
                                    onClick={() => {
                                      setSpiNoteDraft(row.spiAuditNote || '');
                                      setEditingSpiNoteRowId(row.id);
                                    }}
                                  >
                                    {row.spiAuditNote ? 'Ubah Catatan SPI' : '+ Catatan SPI'}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        ) : (
                          <>
                            <span
                              data-spi-status={row.spiStatusMeta.code}
                              style={{
                                display: 'inline-block',
                                padding: '0.24rem 0.55rem',
                                borderRadius: '4px',
                                border: `1px solid ${row.spiStatusMeta.border}`,
                                background: row.spiStatusMeta.bg,
                                color: row.spiStatusMeta.color,
                                fontSize: '0.67rem',
                                fontWeight: 800,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {row.spiStatusMeta.label}
                            </span>
                            {row.spiAuditNote && (
                              <div style={{ marginTop: '0.25rem', fontSize: '0.69rem', color: '#475569', lineHeight: 1.4 }}>
                                {row.spiAuditNote}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.8rem', minWidth: '250px' }}>
                        {row.evidences.length === 0 ? (
                          <span style={{ fontSize: '0.73rem', color: '#64748B', fontWeight: 600 }}>
                            {row.isFilled ? 'Tidak ada lampiran' : 'Disembunyikan sebelum pengesahan'}
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                            {row.evidences.map((ev) => {
                              const linkCheck = ev.kind !== 'file' && ev.url ? verifyEvidenceLinkLocally(ev.url) : null;
                              return (
                                <div
                                  key={ev.id}
                                  style={{
                                    padding: '0.45rem 0.6rem',
                                    borderRadius: '6px',
                                    border: '1px solid #D8E4EA',
                                    background: '#F7FAFB',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '0.35rem',
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '0.4rem', flexWrap: 'wrap' }}>
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                                      <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 800, padding: '1px 5px', borderRadius: '4px', background: '#EDF3F6', border: '1px solid #B8CAD4', color: '#094E68' }}>
                                        {row.code}
                                      </span>
                                      <strong style={{ fontSize: '0.73rem', color: '#072534', wordBreak: 'break-word' }}>
                                        {ev.label || ev.fileName || 'Dokumen Bukti'}
                                      </strong>
                                    </div>
                                    <strong
                                      style={{
                                        fontFamily: 'var(--ent-mono)',
                                        fontSize: '0.62rem',
                                        fontWeight: 800,
                                        color: '#166534',
                                      }}
                                    >
                                      DISAHKAN
                                    </strong>
                                  </div>
                                  {ev.folderPath && (
                                    <div style={{ fontSize: '0.62rem', color: '#094E68', fontFamily: 'JetBrains Mono, monospace', overflowWrap: 'anywhere' }}>
                                      uploads/{ev.folderPath}
                                    </div>
                                  )}
                                  {linkCheck && (
                                    <div style={{ fontSize: '0.65rem', color: linkCheck.valid ? '#0E7480' : '#B91C1C', fontWeight: 700 }}>
                                      {linkCheck.provider} · {linkCheck.valid ? 'Tautan HTTPS Valid' : linkCheck.reason}
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="ent-btn"
                                      aria-label={`Pratinjau ${row.code} ${ev.label || ev.fileName || 'Dokumen Bukti'}`}
                                      style={{ minHeight: '44px', padding: '0.35rem 0.65rem', fontSize: '0.7rem' }}
                                      onClick={() => setPreviewEvidence({ ...ev, indicatorLabel: `${row.code} ${row.indikator}` })}
                                    >
                                      <Eye size={13} />
                                      <span>Pratinjau</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="ent-btn"
                                      aria-label={`${ev.kind === 'file' ? 'Unduh' : 'Buka'} ${row.code} ${ev.label || ev.fileName || 'Dokumen Bukti'}`}
                                      disabled={ev.kind === 'file' && !hasEvidenceBinary(ev)}
                                      style={{ minHeight: '44px', padding: '0.35rem 0.65rem', fontSize: '0.7rem' }}
                                      onClick={() => triggerEvidenceDownload(ev, (msg) => setActionError(msg))}
                                    >
                                      {ev.kind === 'file' ? <Download size={13} /> : <ExternalLink size={13} />}
                                      <span>{ev.kind === 'file' ? 'Unduh Berkas' : 'Buka Eviden'}</span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </HorizontalTableViewport>
        </div>
      )}

      {previewEvidence && (() => {
        const matchedSpiRow = kpiRows.rows.find((r) => r.id === previewEvidence.indicatorId) || null;
        return (
          <EvidencePreviewModal
            evidence={previewEvidence}
            onClose={handleClosePreview}
            adminActions={null}
            spiActions={currentUser?.role === 'spi' && matchedSpiRow?.isFilled && !matchedSpiRow?.isInspectionLocked ? {
              indicatorCode: matchedSpiRow.code,
              currentStatusLabel: matchedSpiRow.spiStatusMeta?.label || 'Belum Diperiksa',
              saving: savingSpiIndicatorId === matchedSpiRow.id,
              onSetStatus: async (nextStatus) => {
                const ok = await handleUpdateSpiInspection(matchedSpiRow, nextStatus, matchedSpiRow.spiAuditNote);
                if (!ok) {
                  throw new Error('Gagal memperbarui status pemeriksaan SPI.');
                }
              },
            } : null}
          />
        );
      })()}
    </section>
  );
}
