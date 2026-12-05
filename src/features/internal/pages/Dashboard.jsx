import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  FileText,
  PenLine,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { useAuth } from '../../auth/hooks/useAuth';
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
import KPIDataEntrySheet, { EvidencePreviewModal } from '../../kpi/components/KPIDataEntrySheet';
import SPIAuditWorkspace from '../../kpi/components/SPIAuditWorkspace';

gsap.registerPlugin(ScrollTrigger);

const STATUS_LABELS = {
  EMPTY: 'Belum Mengirim',
  DRAFT: 'Sedang Dikerjakan (Draft)',
  SUBMITTED: 'Menunggu Review Admin',
  NEEDS_REVISION: 'Perlu Revisi',
  APPROVED: 'Disahkan Admin',
  REJECTED: 'Ditolak',
  LOCKED: 'Dikunci Final',
};

export default function Dashboard({ mode = 'unit-dashboard' }) {
  const { currentUser } = useAuth();
  const [tick, setTick] = useState(0);
  const [previewEv, setPreviewEv] = useState(null);
  const [exportNotice, setExportNotice] = useState('');
  const dashRef = useRef(null);

  const periods = useMemo(() => {
    void tick;
    return listKpiPeriodsWithStatus().filter((p) => !/\b2027\b/.test(String(p.year || p.id || '')));
  }, [tick]);

  const activePeriod = useMemo(
    () =>
      periods.find((period) => Boolean(period.inputOpen ?? period.isOpenForInput))
      || periods.find((period) => period.status === 'Active')
      || periods[0],
    [periods],
  );

  const [selectedYear, setSelectedYear] = useState(() => activePeriod?.year || activePeriod?.id || '2026');
  const [kpiLiveMetrics, setKpiLiveMetrics] = useState(null);

  useEffect(() => {
    ensureDefaultKpiDistribution(KPI_SECTIONS_CONFIG, '2026', { silent: true });
    const offKpi = subscribeKpiWorkflow(() => setTick((n) => n + 1));
    const onAdmin = () => setTick((n) => n + 1);
    window.addEventListener('prp-admin-updated', onAdmin);
    return () => {
      offKpi();
      window.removeEventListener('prp-admin-updated', onAdmin);
    };
  }, []);

  const effectiveYear =
    periods.length && !periods.some((period) => String(period.year) === String(selectedYear) || String(period.id) === String(selectedYear))
      ? activePeriod?.year || activePeriod?.id || selectedYear
      : selectedYear;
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
    const form = getUnitKpiForm(currentUser.email, wf, effectiveYear)
      || getFormForPeriod(effectiveYear, wf, { fallbackToLatest: true });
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
        const excelCoord = rowExcel
          ? (rowExcel.startRow === rowExcel.endRow ? `E${rowExcel.startRow}` : `E${rowExcel.startRow}:E${rowExcel.endRow}`)
          : '-';
        const picRoles = resolveItemPicRoles(item);
        const rowEv = [
          ...evidence.filter((e) => e.indicatorId === item.id),
          ...((board?.evidenceByItem?.[item.id] || []).filter((e) => !evidence.some((own) => own.id === e.id))),
        ];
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
          targetLabel: `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : ''}`,
          ratioPercent: isFilled ? computed.ratioPercent : null,
          weightedScore: isFilled ? (computed.weightedScore || 0) : null,
          achMeta,
          evidences: rowEv,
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
    const filledPrimary = primaryRows.filter((r) => r.ratioPercent !== null);
    const onTargetCount = filledPrimary.filter((r) => !r.isPenaltySection && r.ratioPercent >= 100).length;
    const needsEvalCount = filledPrimary.filter((r) => !r.isPenaltySection && r.ratioPercent < 100).length;
    const totalScore = primaryRows.reduce((sum, r) => sum + (r.weightedScore || 0), 0);
    const effectiveStatus = sub?.status || (draft || evidence.length > 0 ? 'DRAFT' : 'EMPTY');
    const activeRevisions = assignedRows.filter((r) => r.revComment);

    return {
      form,
      sections,
      mergedValues,
      mergedNotes,
      evidence,
      effectiveStatus,
      revisionNote: sub?.revisionNote || '',
      activeRevisions,
      assignedRows,
      primaryRows,
      filledCount: filledPrimary.length,
      onTargetCount,
      needsEvalCount,
      totalScore,
      sectionSummary,
    };
  }, [currentUser, effectiveYear, resolvedMode, tick]);

  useGSAP(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    gsap.fromTo(
      '.dash-header-anim',
      { y: 10, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.45, stagger: 0.04, ease: 'expo.out', clearProps: 'transform' },
    );
  }, { dependencies: [resolvedMode, effectiveYear], scope: dashRef });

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
      ? 'Satuan Pengawasan Intern (SPI).'
      : `${currentUser?.unit || 'Unit Kerja Anda'}.`;

  return (
    <div ref={dashRef} style={{ display: 'flex', flexDirection: 'column', paddingBottom: '3rem', color: '#072534' }}>
      <div
        className="dash-header-anim"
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          <strong style={{ color: '#094E68' }}>
            {isSpi
              ? (resolvedMode === 'spi-input' ? 'INPUT MANDIRI KPI UNIT SPI' : 'REKAPITULASI TERVALIDASI ADMIN (SPI)')
              : `UNIT KERJA PIC: ${picLabel}`}
          </strong>
          <span>·</span>
          <span>STANDAR TARGET CAPAIAN 100% · PERIODE 2025/2026</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Calendar size={14} color="#0E7480" aria-hidden="true" />
            <select
              aria-label="Pilih periode evaluasi KPI"
              value={effectiveYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              style={{
                minHeight: '44px',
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
                  return (
                    <option key={period.id || period.year} value={period.year || period.id}>
                      {period.label || `Periode ${period.year || period.id}`} [{openFlag ? 'AKTIF · Terbuka' : 'TERKUNCI · Arsip'}]
                    </option>
                  );
                })
              ) : (
                <option value="2026">Periode Evaluasi 2026 [AKTIF · Terbuka]</option>
              )}
            </select>
          </div>
          <strong style={{ fontSize: '0.7rem', color: isPeriodOpen ? '#166534' : '#B91C1C' }}>
            {isPeriodOpen ? 'STATUS PERIODE: AKTIF' : 'STATUS PERIODE: TERKUNCI'}
          </strong>
        </div>
      </div>

      <div
        className="dash-header-anim"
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
            <span style={{ display: 'block' }}>{titlePrimary}</span>
            <span style={{ display: 'block', color: '#094E68' }}>{titleSecondary}</span>
          </h1>
          <p style={{ margin: '0.65rem 0 0', fontSize: '0.88rem', color: '#334155', maxWidth: '680px', lineHeight: 1.6 }}>
            {resolvedMode === 'spi-rekap'
              ? 'Menampilkan rekapitulasi capaian kinerja dan berkas eviden seluruh unit kerja yang telah disahkan oleh Admin beserta ekspor Excel dan PDF.'
              : resolvedMode === 'spi-input'
                ? 'Ruang penginputan mandiri target indikator kinerja khusus unit Satuan Pengawasan Intern (SPI) beserta unggahan bukti dukung resmi.'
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
            <Link to="/internal/dashboard" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
              <ShieldCheck size={15} />
              <span>Dashboard KPI Unit</span>
            </Link>
          )}
          {resolvedMode === 'spi-input' && (
            <Link to="/internal/spi-rekap" className="ent-btn" style={{ minHeight: '44px', textDecoration: 'none' }}>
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
            onPeriodChange={setSelectedYear}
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
              {(kpiLiveMetrics.sectionScores || []).map((sec) => (
                <div key={sec.code} style={{ padding: '1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: '#0E7480' }}>
                    BAGIAN {sec.code}
                  </span>
                  <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.75rem', fontWeight: 800, color: '#072534', margin: '0.35rem 0 0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                    {formatIndonesianNumber(sec.score || 0, 2)}
                  </div>
                  <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                    {sec.completed}/{sec.total} butir · Bobot {sec.weightDisplay}
                  </div>
                </div>
              ))}
              <div style={{ padding: '1rem 1.2rem' }}>
                <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: '#094E68' }}>
                  TOTAL SKOR UNIT
                </span>
                <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.75rem', fontWeight: 800, color: '#094E68', margin: '0.35rem 0 0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                  {formatIndonesianNumber(kpiLiveMetrics.totalScore || 0, 2)}
                </div>
                <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                  Terisi {kpiLiveMetrics.filledCount}/{kpiLiveMetrics.totalCount} indikator PIC
                </div>
              </div>
            </div>
          )}
        </div>
      ) : unitAnalytics ? (
        <div style={{ marginTop: '1.35rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {(unitAnalytics.effectiveStatus === 'NEEDS_REVISION' || unitAnalytics.activeRevisions.length > 0) && (
            <div
              role="alert"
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

          {exportNotice && (
            <div role="status" style={{ padding: '0.7rem 1rem', borderRadius: '6px', background: '#F0FDF4', border: '1px solid #86EFAC', color: '#14532D', fontSize: '0.78rem', fontWeight: 700 }}>
              {exportNotice}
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
            <div style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#0E7480' }}>
                STATUS PENGAJUAN UNIT
              </span>
              <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.25rem', fontWeight: 800, color: '#072534', marginTop: '0.35rem' }}>
                {STATUS_LABELS[unitAnalytics.effectiveStatus] || unitAnalytics.effectiveStatus}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569', marginTop: '0.2rem' }}>
                {unitAnalytics.evidence.length} berkas/tautan eviden dilampirkan
              </div>
            </div>

            <div style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.63rem', fontWeight: 700, color: '#0E7480' }}>
                SKOR CAPAIAN INTERNAL UNIT
              </span>
              <div style={{ fontFamily: 'Outfit, sans-serif', fontSize: '1.9rem', fontWeight: 800, color: '#094E68', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                {formatIndonesianNumber(unitAnalytics.totalScore, 2)}
              </div>
              <div style={{ fontSize: '0.73rem', color: '#475569' }}>
                Terisi {unitAnalytics.filledCount}/{unitAnalytics.primaryRows.length} indikator PIC Utama
              </div>
            </div>

            <div style={{ padding: '1.1rem 1.2rem', borderRight: '1px solid #D8E4EA' }}>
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

            <div style={{ padding: '1.1rem 1.2rem' }}>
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

          <section className="gov-table" aria-label="Ringkasan Indikator KPI Unit">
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
                    await downloadKpiExcelViaBackend({
                      period: effectiveYear,
                      title: `Laporan KPI Unit ${currentUser?.unit || picLabel} Periode ${effectiveYear}`,
                      unitLabel: currentUser?.unit || picLabel,
                      sections: unitAnalytics.sections,
                      values: unitAnalytics.mergedValues,
                      notes: unitAnalytics.mergedNotes,
                      evidence: unitAnalytics.evidence,
                    });
                    setExportNotice('Berkas Excel KPI Unit berhasil diunduh.');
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
                    await downloadKpiPdfViaBackend({
                      period: effectiveYear,
                      title: `Laporan Evaluasi KPI Unit ${currentUser?.unit || picLabel} - Periode ${effectiveYear}`,
                      unitLabel: currentUser?.unit || picLabel,
                      sections: unitAnalytics.sections,
                      values: unitAnalytics.mergedValues,
                      notes: unitAnalytics.mergedNotes,
                      evidence: unitAnalytics.evidence,
                    });
                    setExportNotice('Dokumen PDF Laporan KPI Unit berhasil diunduh.');
                  }}
                >
                  <Printer size={14} />
                  <span>Cetak PDF Unit</span>
                </button>
              </div>
            </div>

            <HorizontalTableViewport panLabel="Geser matriks pemantauan KPI unit">
              <table style={{ width: '100%', minWidth: '880px', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                <thead>
                  <tr style={{ background: '#EDF3F6', borderBottom: '1px solid #64748B', textAlign: 'left', color: '#072534' }}>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>KODE / SEL</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>INDIKATOR KINERJA</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>PERAN PIC</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>BOBOT</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>TARGET 100%</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>CAPAIAN (%)</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', textAlign: 'right' }}>SKOR</th>
                    <th style={{ padding: '0.68rem 0.8rem', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>BUKTI &amp; REVISI</th>
                  </tr>
                </thead>
                <tbody>
                  {unitAnalytics.assignedRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: '2rem 1rem', textAlign: 'center', color: '#475569' }}>
                        Belum ada indikator KPI yang ditugaskan ke kode PIC unit ini pada periode {effectiveYear}.
                      </td>
                    </tr>
                  ) : (
                    unitAnalytics.assignedRows.map((row) => (
                      <tr key={row.id} style={{ borderTop: '1px solid #D8E4EA', background: row.revComment ? '#FFFBEB' : '#FFFFFF' }}>
                        <td style={{ padding: '0.7rem 0.8rem', fontFamily: 'var(--ent-mono)', whiteSpace: 'nowrap' }}>
                          <strong style={{ color: '#094E68', display: 'block' }}>{row.code}</strong>
                          <span style={{ fontSize: '0.65rem', color: '#475569', fontWeight: 700 }}>[{row.excelCoord}]</span>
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
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums' }}>
                          {formatIndonesianNumber(row.bobot, 2)}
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
                        <td style={{ padding: '0.7rem 0.8rem', textAlign: 'right', fontFamily: 'var(--ent-mono)', fontWeight: 800 }}>
                          {row.weightedScore !== null ? formatIndonesianNumber(row.weightedScore, 2) : '-'}
                        </td>
                        <td style={{ padding: '0.7rem 0.8rem', minWidth: '200px' }}>
                          {row.revComment && (
                            <div style={{ fontSize: '0.69rem', fontWeight: 700, color: '#92400E', marginBottom: '0.3rem' }}>
                              Revisi Admin: {row.revComment}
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
                            <span style={{ fontSize: '0.71rem', color: row.isPrimary ? '#B91C1C' : '#64748B', fontWeight: 600 }}>
                              {row.isPrimary ? 'Belum ada bukti' : 'Menunggu PIC Utama'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </HorizontalTableViewport>
          </section>
        </div>
      ) : null}

      <EvidencePreviewModal
        evidence={previewEv}
        onClose={() => setPreviewEv(null)}
        adminActions={null}
      />
    </div>
  );
}
