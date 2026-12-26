import { useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Link } from 'react-router-dom';
import {
  prefersReducedMotion,
  resolveScrollContainer,
  runArchitecturalMotion,
} from '../../../lib/smoothScroll';
import {
  BarChart3,
  Bell,
  Building2,
  Calendar,
  ClipboardCheck,
  Eye,
  FileSpreadsheet,
  Filter,
  History,
  Printer,
  Settings2,
  Table2,
  Users,
} from 'lucide-react';
import { readMergedUsers } from '../../auth/authAccounts';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { readAudit, readSystemConfig } from '../adminStore';
import { readNotifications, subscribeNotifications } from '../notificationStore';
import {
  clampInstitutionTotalScore,
  computeKpiExcelRowMap,
  computeKpiItem,
  formatIndonesianNumber,
  getKpiAchievementMeta,
  normalizeKpiSections,
  readPublishedKpiConfig,
  resolveItemPicRoles,
} from '../../kpi/kpiSchema';
import { KPI_SECTIONS_CONFIG } from '../../kpi/kpiTemplateConfig';
import {
  ensureDefaultKpiDistribution,
  formatPeriodDisplayName,
  getFormForPeriod,
  listKpiPeriodsWithStatus,
  readIntegratedKpiBoard,
  readKpiWorkflow,
} from '../../kpi/kpiWorkflowStore';
import {
  downloadKpiExcelViaBackend,
  downloadKpiPdfViaBackend,
} from '../../../lib/reportClient';

gsap.registerPlugin(ScrollTrigger);

function formatItemExcelCoord(itemExcelMeta) {
  const startRow = itemExcelMeta?.startRow;
  if (!startRow) return '-';
  const endRow =
    itemExcelMeta?.subRows?.[itemExcelMeta.subRows.length - 1]
    ?? itemExcelMeta?.endRow
    ?? startRow;
  return endRow > startRow ? `E${startRow}:E${endRow}` : `E${startRow}`;
}

const formatClock = () =>
  new Date().toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

function LiveClock() {
  const [clock, setClock] = useState(formatClock);
  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span>JAKARTA {clock} WIB</span>;
}

export default function AdminPRPDashboard({ executiveOnly = false } = {}) {
  const { currentUser } = useAuth();
  const isPimpinanView = Boolean(executiveOnly || currentUser?.role === 'pimpinan');
  const pageRef = useRef(null);
  const [tick, refresh] = useState(0);
  const [exportStatus, setExportStatus] = useState(null);

  useEffect(() => {
    if (!isPimpinanView) {
      const sections = readPublishedKpiConfig()?.sections || normalizeKpiSections(KPI_SECTIONS_CONFIG);
      ensureDefaultKpiDistribution(sections, '2026', { silent: true });
    }
    const RELEVANT_KEYS = new Set([
      'prp_kpi_distribution_v1',
      'prp_kpi_config',
      'prp_periods',
      'prp_users',
      'prp_system_config',
      'prp_notifications_v1',
      'prp_audit',
    ]);
    const update = () => refresh((value) => value + 1);
    const onStorage = (event) => {
      if (!event?.key || RELEVANT_KEYS.has(event.key)) {
        update();
      }
    };
    const events = [
      'prp-admin-updated',
      'prp-kpi-workflow-updated',
      'prp-kpi-config-updated',
    ];
    events.forEach((event) => window.addEventListener(event, update));
    window.addEventListener('storage', onStorage);
    const offNotif = subscribeNotifications(update);
    return () => {
      events.forEach((event) => window.removeEventListener(event, update));
      window.removeEventListener('storage', onStorage);
      offNotif();
    };
  }, [isPimpinanView]);

  const kpiPeriods = useMemo(() => {
    void tick;
    const all = listKpiPeriodsWithStatus();
    if (isPimpinanView) {
      return all.filter((p) => String(p.status || '').trim().toLowerCase() !== 'draft');
    }
    return all;
  }, [tick, isPimpinanView]);

  const defaultActivePeriodId = useMemo(() => {
    const openOrActive = kpiPeriods.find((p) => p.isOpenForInput || p.status === 'Active');
    return openOrActive?.id || openOrActive?.year || kpiPeriods[0]?.id || '2026';
  }, [kpiPeriods]);

  const [userSelectedPeriod, setUserSelectedPeriod] = useState('');
  const [perspectiveFilter, setPerspectiveFilter] = useState('ALL');
  const [statusTierFilter, setStatusTierFilter] = useState('ALL');
  const [showIndicatorRows, setShowIndicatorRows] = useState(true);

  const selectedPeriodId = useMemo(() => {
    if (
      userSelectedPeriod
      && kpiPeriods.some((p) => String(p.id || p.year) === String(userSelectedPeriod))
    ) {
      return userSelectedPeriod;
    }
    return defaultActivePeriodId;
  }, [userSelectedPeriod, kpiPeriods, defaultActivePeriodId]);

  const selectedPeriodMeta = useMemo(
    () =>
      kpiPeriods.find((p) => String(p.id || p.year) === String(selectedPeriodId)) || {
        id: selectedPeriodId,
        year: selectedPeriodId,
        label: `Periode ${selectedPeriodId}`,
        status: 'Active',
        isOpenForInput: true,
      },
    [kpiPeriods, selectedPeriodId],
  );

  const users = readMergedUsers();
  const kpi = readKpiWorkflow();
  const globalNotifs = readNotifications();
  const selectedPeriodForm = getFormForPeriod(selectedPeriodId, kpi, { fallbackToLatest: false });
  const selectedPeriodSubmissions = selectedPeriodForm
    ? Object.values(kpi.submissions || {}).filter((record) => String(record?.formId || '') === String(selectedPeriodForm.id))
    : [];
  const kpiPending = selectedPeriodSubmissions.filter((record) => record.status === 'SUBMITTED').length;
  const kpiApproved = selectedPeriodSubmissions.filter((record) => record.status === 'APPROVED' || record.status === 'LOCKED').length;
  const active = users.filter((user) => user.status === 'Aktif').length;
  const sysConfig = readSystemConfig();
  const selectedPeriodDisplay = formatPeriodDisplayName(selectedPeriodMeta, selectedPeriodId);
  const activePeriodObj = kpiPeriods.find((p) => p.isOpenForInput || p.status === 'Active') || kpiPeriods[0];
  const activePeriodLabel = formatPeriodDisplayName(activePeriodObj, defaultActivePeriodId);

  const execDashboard = useMemo(() => {
    void tick;
    const currentWorkflow = readKpiWorkflow();
    const fallbackSections =
      readPublishedKpiConfig()?.sections || normalizeKpiSections(KPI_SECTIONS_CONFIG);
    const periodForm = getFormForPeriod(selectedPeriodId, currentWorkflow, { fallbackToLatest: false });

    // Jalur snapshot server khusus Pimpinan (tanpa detail angka realisasi mentah maupun berkas eviden)
    if (periodForm?.executiveSnapshot && Array.isArray(periodForm.executiveSnapshot.perspectiveSummaries)) {
      const snap = periodForm.executiveSnapshot;
      const perspectiveSummaries = snap.perspectiveSummaries.map((sec) => {
        const rows = (sec.rows || []).map((row) => {
          const isFilled = Boolean(row.isFilled && row.ratioPercent !== null && Number.isFinite(Number(row.ratioPercent)));
          const ratioNum = isFilled ? Number(row.ratioPercent) : null;
          const meta = isFilled
            ? getKpiAchievementMeta(ratioNum, { isPenaltySection: Boolean(sec.isPenaltySection) })
            : { tier: 'empty', label: 'Belum Diisi', color: '#475569' };
          return {
            ...row,
            excelCoord: '-',
            targetNum: 0,
            targetLabel: '-',
            actualDisplay: '-',
            primaryNumericActual: 0,
            ratioPercent: ratioNum,
            weightedScore: Number(row.weightedScore) || 0,
            isFilled,
            meta,
          };
        });
        const avgRatio = sec.avgRatio !== null && sec.avgRatio !== undefined && Number.isFinite(Number(sec.avgRatio))
          ? Number(sec.avgRatio)
          : null;
        return {
          ...sec,
          avgRatio,
          avgMeta: avgRatio !== null
            ? getKpiAchievementMeta(avgRatio, { isPenaltySection: Boolean(sec.isPenaltySection) })
            : null,
          rows,
        };
      });
      const allRows = perspectiveSummaries.flatMap((s) => s.rows);
      const filledRows = allRows.filter((r) => r.isFilled && r.ratioPercent !== null);
      const avgRatioPercent = snap.avgRatioPercent !== null && snap.avgRatioPercent !== undefined && Number.isFinite(Number(snap.avgRatioPercent))
        ? Number(snap.avgRatioPercent)
        : null;
      const baseRows = perspectiveFilter === 'ALL'
        ? allRows
        : allRows.filter((r) => String(r.sectionId) === String(perspectiveFilter));
      const filteredRows = statusTierFilter === 'ALL'
        ? baseRows
        : baseRows.filter((r) => r.meta?.tier === statusTierFilter);
      return {
        hasSnapshot: true,
        renbangExplicitlyLocked: Boolean(periodForm?.renbangExplicitlyLocked),
        formVersion: periodForm?.version || null,
        sections: Array.isArray(periodForm.sections) ? periodForm.sections : fallbackSections,
        board: { values: {}, notes: {}, evidenceByItem: {}, unitStatuses: [] },
        contributingUnitCount: Number(snap.contributingUnitCount) || 0,
        institutionScore: Number(snap.institutionScore) || 0,
        positiveScore: Number(snap.positiveScore) || 0,
        penaltyScore: Number(snap.penaltyScore) || 0,
        totalWeightPositive: Number(snap.totalWeightPositive) || 100,
        totalIndicators: allRows.length,
        filledCount: filledRows.length,
        greenCount: filledRows.filter((r) => r.meta.tier === 'green').length,
        yellowCount: filledRows.filter((r) => r.meta.tier === 'yellow').length,
        redCount: filledRows.filter((r) => r.meta.tier === 'red').length,
        belowTargetCount: filledRows.filter((r) => r.ratioPercent < 100).length,
        belowTargetCoreCount: filledRows.filter((r) => !r.isPenaltySection && r.ratioPercent < 100).length,
        belowTargetPenaltyCount: filledRows.filter((r) => r.isPenaltySection && r.ratioPercent < 100).length,
        emptyCount: allRows.length - filledRows.length,
        totalActualSum: 0,
        totalTargetSum: 0,
        avgRatioPercent,
        avgMeta: avgRatioPercent !== null ? getKpiAchievementMeta(avgRatioPercent) : null,
        perspectiveSummaries,
        allRows,
        filteredRows,
      };
    }

    const sections = periodForm?.sections?.length
      ? normalizeKpiSections(periodForm.sections)
      : [];

    const board = periodForm
      ? readIntegratedKpiBoard(periodForm.id, currentWorkflow, { confirmedOnly: false })
      : { values: {}, notes: {}, evidenceByItem: {}, unitStatuses: [] };
    const values = board?.values || {};
    const excelRowMap = computeKpiExcelRowMap(sections);

    const perspectiveSummaries = sections.map((sec) => {
      const secCode = sec.code || 'A';
      const rows = (sec.items || []).map((item) => {
        const computed = computeKpiItem(item, values, Boolean(sec.isPenaltySection), sections);
        const { primaryPic, coPics } = resolveItemPicRoles(item);
        const rowExcel = excelRowMap.itemRowInfo.get(item.id);
        const excelCoord = formatItemExcelCoord(rowExcel);
        const parsedSubs = computed.parsedSubs || [];
        const hasFilledSubRow = parsedSubs.some((sr) => sr.isFilled);
        const isFilled = hasFilledSubRow && computed.ratioPercent !== null && Number.isFinite(computed.ratioPercent);

        const numericSubValues = parsedSubs
          .filter((sr) => !sr.isTextInput && sr.num !== null && Number.isFinite(sr.num))
          .map((sr) => sr.num);
        const primaryNumericActual =
          numericSubValues.length && hasFilledSubRow
            ? numericSubValues.reduce((acc, v) => acc + v, 0)
            : 0;

        const meta = isFilled
          ? getKpiAchievementMeta(computed.ratioPercent, { isPenaltySection: Boolean(sec.isPenaltySection) })
          : { tier: 'empty', label: 'Belum Diisi', color: '#475569' };

        const compactActualLabel = parsedSubs
          .map((sr) => {
            if (!sr.isFilled) return null;
            if (sr.isTextInput) return String(sr.raw);
            return sr.num !== null ? formatIndonesianNumber(sr.num, 2) : String(sr.raw);
          })
          .filter(Boolean)
          .join(' / ');

        const unitSuffix = item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : '';

        return {
          id: item.id,
          sectionId: secCode,
          sectionCode: secCode,
          isPenaltySection: Boolean(sec.isPenaltySection),
          code: `${secCode}.${item.no}`,
          excelCoord,
          indikator: item.indikator,
          primaryPic,
          coPics,
          bobot: item.bobot,
          targetNum: Number(item.targetNum) || 0,
          targetLabel: item.calcType === 'compliance_audit_ratio'
            ? '0% (Nol temuan)'
            : `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${unitSuffix}`,
          actualDisplay: compactActualLabel || '-',
          primaryNumericActual,
          ratioPercent: isFilled ? computed.ratioPercent : null,
          weightedScore: computed.weightedScore || 0,
          isFilled,
          meta,
        };
      });

      const secTotalWeight = rows.reduce((acc, r) => acc + (r.bobot || 0), 0);
      const secTotalScore = rows.reduce((acc, r) => acc + (r.weightedScore || 0), 0);
      const filledSecRows = rows.filter((r) => r.isFilled && r.ratioPercent !== null);
      const secAvgRatio = filledSecRows.length
        ? filledSecRows.reduce((acc, r) => acc + r.ratioPercent, 0) / filledSecRows.length
        : null;

      return {
        id: secCode,
        code: secCode,
        title: sec.title,
        isPenaltySection: Boolean(sec.isPenaltySection),
        totalItems: rows.length,
        filledItems: filledSecRows.length,
        totalWeight: secTotalWeight,
        totalScore: secTotalScore,
        avgRatio: secAvgRatio,
        avgMeta:
          secAvgRatio !== null
            ? getKpiAchievementMeta(secAvgRatio, { isPenaltySection: Boolean(sec.isPenaltySection) })
            : null,
        rows,
      };
    });

    const allRows = perspectiveSummaries.flatMap((s) => s.rows);
    const positiveScore = allRows
      .filter((r) => !r.isPenaltySection)
      .reduce((acc, r) => acc + (r.weightedScore || 0), 0);
    const penaltyScore = allRows
      .filter((r) => r.isPenaltySection)
      .reduce((acc, r) => acc + (r.weightedScore || 0), 0);
    const totalWeightPositive = allRows
      .filter((r) => !r.isPenaltySection && r.bobot > 0)
      .reduce((acc, r) => acc + r.bobot, 0);
    const filledRows = allRows.filter((r) => r.isFilled && r.ratioPercent !== null);
    const totalActualSum = allRows.reduce((acc, r) => acc + r.primaryNumericActual, 0);
    const totalTargetSum = allRows
      .filter((r) => !r.isPenaltySection)
      .reduce((acc, r) => acc + r.targetNum, 0);

    const institutionScore = Number(
      clampInstitutionTotalScore(positiveScore + penaltyScore, totalWeightPositive || 100).toFixed(2),
    );
    const avgRatioPercent = filledRows.length
      ? filledRows.reduce((acc, r) => acc + r.ratioPercent, 0) / filledRows.length
      : null;

    const contributingUnitCount = Array.isArray(board?.unitStatuses)
      ? board.unitStatuses.filter(
          (u) => u.status && !['BELUM_MENGISI', 'COPIC_ONLY', 'EMPTY'].includes(u.status),
        ).length
      : 0;

    return {
      hasSnapshot: Boolean(periodForm),
      renbangExplicitlyLocked: Boolean(periodForm?.renbangExplicitlyLocked),
      formVersion: periodForm?.version || null,
      sections,
      board,
      contributingUnitCount,
      institutionScore,
      positiveScore,
      penaltyScore,
      totalWeightPositive,
      totalIndicators: allRows.length,
      filledCount: filledRows.length,
      greenCount: filledRows.filter((r) => r.meta.tier === 'green').length,
      yellowCount: filledRows.filter((r) => r.meta.tier === 'yellow').length,
      redCount: filledRows.filter((r) => r.meta.tier === 'red').length,
      belowTargetCount: filledRows.filter((r) => r.ratioPercent < 100).length,
      belowTargetCoreCount: filledRows.filter((r) => !r.isPenaltySection && r.ratioPercent < 100).length,
      belowTargetPenaltyCount: filledRows.filter((r) => r.isPenaltySection && r.ratioPercent < 100).length,
      emptyCount: allRows.length - filledRows.length,
      totalActualSum,
      totalTargetSum,
      avgRatioPercent,
      avgMeta: avgRatioPercent !== null ? getKpiAchievementMeta(avgRatioPercent) : null,
      perspectiveSummaries,
      allRows,
      filteredRows: (() => {
        const byPersp = perspectiveFilter === 'ALL'
          ? allRows
          : allRows.filter((r) => String(r.sectionId) === String(perspectiveFilter));
        return statusTierFilter === 'ALL'
          ? byPersp
          : byPersp.filter((r) => r.meta?.tier === statusTierFilter);
      })(),
    };
  }, [selectedPeriodId, perspectiveFilter, statusTierFilter, tick]);

  const controlLedger = [
    {
      idx: '01',
      code: 'QUEUE.REV',
      label: 'Pengajuan Menunggu Review',
      value: kpiPending,
      meta: execDashboard.renbangExplicitlyLocked
        ? `${kpiApproved} unit disetujui (rekap SPI dikunci)`
        : `${kpiApproved} unit telah disahkan ke SPI`,
      to: '/internal/admin/governance?tab=submissions',
    },
    {
      idx: '02',
      code: 'NOTIF.GLB',
      label: 'Panel Notifikasi Global',
      value: globalNotifs.length,
      meta: 'Riwayat submit unit & catatan revisi',
      to: '/internal/admin/governance?tab=notifications',
    },
    {
      idx: '03',
      code: 'AUTH.USR',
      label: 'Akun Portal KPI Terdaftar',
      value: users.length,
      meta: `${active} aktif · Admin, Pimpinan, SPI, & Unit`,
      to: '/internal/users',
    },
    {
      idx: '04',
      code: 'EVAL.100',
      label: 'Indikator Perlu Evaluasi (<100%)',
      value: execDashboard.belowTargetCount,
      meta: execDashboard.belowTargetCount > 0
        ? `Cakupan A-D: ${execDashboard.belowTargetCoreCount} Bag. A-C · ${execDashboard.belowTargetPenaltyCount} Kepatuhan D`
        : 'Cakupan A-D · Standar target 100%',
      to: '/internal/admin/governance?tab=submissions',
    },
  ];

  const commandModules = [
    {
      idx: '01',
      title: 'Desainer Tabel & Rumus Excel KPI',
      sub: 'Sinkronisasi koordinat sel Excel (A..K, E3) dan publikasi versi',
      to: '/internal/admin/governance?tab=kpi-builder',
      icon: Table2,
    },
    {
      idx: '02',
      title: 'Pusat Review, Sahkan, & Batal Sahkan',
      sub: 'Verifikasi bukti dukung, pengesahan ke SPI, dan pembatalan status sah',
      to: '/internal/admin/governance?tab=submissions',
      icon: ClipboardCheck,
    },
    {
      idx: '03',
      title: 'Panel Notifikasi Global',
      sub: 'Riwayat terpusat pengajuan data unit dan catatan revisi eviden',
      to: '/internal/admin/governance?tab=notifications',
      icon: Bell,
    },
    {
      idx: '04',
      title: 'Manajemen Organisasi Unit & PIC',
      sub: 'Hierarki rektorat, fakultas, direktorat, dan kode unit PIC',
      to: '/internal/team',
      icon: Building2,
    },
    {
      idx: '05',
      title: 'Manajemen Pengguna & Log Login',
      sub: 'Pengaturan akses Admin, Unit PRP, SPI, serta timestamp login terakhir',
      to: '/internal/users',
      icon: Users,
    },
    {
      idx: '06',
      title: 'Kebijakan Sistem (Maintenance Mode)',
      sub: 'Aktifkan mode pemeliharaan saat pembaruan web berlangsung',
      to: '/internal/admin/governance?tab=settings',
      icon: Settings2,
    },
  ];

  const activity = (() => {
    const targetFormId = selectedPeriodForm?.id ? String(selectedPeriodForm.id) : '';
    const periodTokens = [
      selectedPeriodMeta?.id,
      selectedPeriodMeta?.label,
      selectedPeriodMeta?.year,
      selectedPeriodForm?.period,
      selectedPeriodForm?.periodLabel,
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const otherPeriodTokens = kpiPeriods
      .filter((p) => String(p.id || '') !== String(selectedPeriodMeta?.id || '') && String(p.year || '') !== String(selectedPeriodMeta?.year || ''))
      .flatMap((p) => [p.id, p.label, p.year])
      .map((v) => String(v || '').trim().toLowerCase())
      .filter((tok) => tok && !periodTokens.includes(tok));

    const startMs = selectedPeriodMeta?.start ? Date.parse(`${selectedPeriodMeta.start}T00:00:00`) : Number.NaN;
    const endMs = selectedPeriodMeta?.end ? Date.parse(`${selectedPeriodMeta.end}T23:59:59.999`) : Number.NaN;
    const isArchivedView = selectedPeriodMeta?.status === 'Archived';

    const auditMatchesPeriod = (entry) => {
      const text = `${entry?.action || ''} ${entry?.detail || ''}`.toLowerCase();
      if (targetFormId && text.includes(targetFormId.toLowerCase())) return true;
      if (periodTokens.some((tok) => tok.length >= 4 && text.includes(tok))) return true;
      if (otherPeriodTokens.some((tok) => tok.length >= 4 && text.includes(tok))) return false;
      const atMs = Date.parse(entry?.at || '');
      if (Number.isFinite(atMs) && Number.isFinite(startMs) && Number.isFinite(endMs)) {
        return atMs >= startMs && atMs <= endMs;
      }
      return !isArchivedView;
    };

    return [
      ...readAudit()
        .filter(auditMatchesPeriod)
        .map((entry) => ({
          at: entry.at,
          title: entry.action,
          detail: `${entry.detail} (${entry.actor})`,
          status: 'AUDIT',
          tone: 'audit',
        })),
      ...selectedPeriodSubmissions.flatMap((record) =>
        (record.history || []).map((entry) => ({
          at: entry.at,
          title: 'SUBMISSION_KPI_UNIT',
          detail: `${record.unit || record.email}${entry.note ? `: ${entry.note}` : ''}`,
          status: entry.status,
          tone: entry.status === 'APPROVED' || entry.status === 'LOCKED' ? 'ok' : entry.status === 'SUBMITTED' ? 'pending' : 'neutral',
        })),
      ),
    ]
      .filter((entry) => entry.at)
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .slice(0, 8)
      .map((entry) => ({
        ...entry,
        time: new Date(entry.at).toLocaleString('id-ID', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }),
      }));
  })();

  useEffect(() => {
    if (!pageRef.current) return undefined;
    return runArchitecturalMotion(pageRef.current, {
      maskRevealSelector: '.prp-title-line',
      heroSelector: '.prp-meta-strip, .prp-mast-sub',
      lineSelector: '.prp-keyline',
      revealGroups: [{ selector: '.exec-anim-block', stagger: 0.055 }],
      instantVisible: true,
    });
  }, [selectedPeriodId]);

  useEffect(() => {
    const root = pageRef.current;
    if (!root) return undefined;
    const bars = gsap.utils.toArray('.prp-persp-bar-fill', root);
    if (!bars.length) return undefined;

    if (prefersReducedMotion()) {
      gsap.set(bars, { scaleX: 1, clearProps: 'transform' });
      return undefined;
    }

    const scroller = resolveScrollContainer(root);
    const viewportBottom =
      scroller && scroller !== window && scroller instanceof Element
        ? scroller.getBoundingClientRect().bottom
        : window.innerHeight || document.documentElement.clientHeight || 800;

    const animateBars = () =>
      gsap.fromTo(
        bars,
        { scaleX: 0, transformOrigin: 'left center' },
        {
          scaleX: 1,
          duration: 0.65,
          stagger: 0.045,
          ease: 'expo.out',
          clearProps: 'transform',
          overwrite: 'auto',
        },
      );

    const firstRect = bars[0].getBoundingClientRect();
    if (firstRect.top <= viewportBottom * 0.96) {
      const tween = animateBars();
      return () => {
        tween.kill();
      };
    }

    gsap.set(bars, { scaleX: 0, transformOrigin: 'left center' });
    const trigger = ScrollTrigger.create({
      trigger: bars[0],
      scroller,
      start: 'top 93%',
      once: true,
      onEnter: () => {
        animateBars();
      },
    });

    return () => {
      trigger.kill();
    };
  }, [selectedPeriodId, perspectiveFilter]);

  const isSelectedPeriodActive = Boolean(
    selectedPeriodMeta.isOpenForInput ?? selectedPeriodMeta.inputOpen ?? selectedPeriodMeta.status === 'Active',
  );

  return (
    <section ref={pageRef} className="prp-arch-page">
      <style>{`
        .prp-arch-page {
          max-width: 1480px;
          width: 100%;
          min-width: 0;
          margin: 0 auto;
          padding: 0 0 4rem;
          color: #072534;
        }
        .prp-meta-strip {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 0.75rem;
          padding-bottom: 0.95rem;
          border-bottom: 1px solid #D8E4EA;
          font-family: var(--ent-mono);
          font-size: 0.68rem;
          color: #475569;
          letter-spacing: 0.06em;
          text-transform: uppercase;
        }
        .prp-masthead {
          padding: 1.65rem 0 1.5rem;
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1.5rem;
        }
        .prp-display-h1 {
          margin: 0;
          font-family: Outfit, sans-serif;
          font-size: clamp(2rem, 3.8vw, 3.1rem);
          font-weight: 800;
          line-height: 1.05;
          letter-spacing: -0.04em;
          color: #072534;
        }
        .prp-title-mask {
          display: block;
          padding-bottom: 0.05em;
        }
        .prp-title-line {
          display: block;
        }
        .prp-mast-lede {
          margin: 0.75rem 0 0;
          max-width: 660px;
          font-size: 0.9rem;
          line-height: 1.62;
          color: #334155;
        }
        .prp-keyline {
          width: 100%;
          height: 2px;
          background: #094E68;
        }
        .prp-exec-panel {
          margin-top: 1.5rem;
          border: 1px solid #CBD5E1;
          border-radius: 8px;
          background: #FFFFFF;
          overflow: hidden;
        }
        .prp-exec-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1rem;
          padding: 1.1rem 1.3rem;
          background: #F7FAFB;
          border-bottom: 1px solid #CBD5E1;
        }
        .prp-exec-kpi-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          border-bottom: 1px solid #CBD5E1;
          background: #FFFFFF;
        }
        .prp-exec-kpi-card {
          padding: 1.3rem 1.25rem;
          border-right: 1px solid #D8E4EA;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 0.55rem;
          min-width: 0;
        }
        .prp-exec-kpi-card:last-child {
          border-right: none;
        }
        .prp-exec-persp-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          border-bottom: 1px solid #CBD5E1;
          background: #F7FAFB;
        }
        .prp-exec-persp-cell {
          padding: 0.95rem 1.2rem;
          border-right: 1px solid #D8E4EA;
          min-width: 0;
        }
        .prp-exec-persp-cell:last-child {
          border-right: none;
        }
        .prp-exec-table {
          width: 100%;
          min-width: 780px;
          border-collapse: collapse;
          font-size: 0.78rem;
        }
        .prp-exec-table th {
          padding: 0.7rem 0.85rem;
          background: #EDF3F6;
          border-bottom: 1px solid #64748B;
          font-family: var(--ent-mono);
          font-size: 0.64rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: #334155;
          text-align: left;
          white-space: nowrap;
        }
        .prp-exec-table td {
          padding: 0.72rem 0.85rem;
          border-bottom: 1px solid #E2E8F0;
          vertical-align: top;
          color: #072534;
        }
        .prp-exec-table tbody tr:hover {
          background: #F7FAFB;
        }
        .prp-ledger-grid {
          margin-top: 2rem;
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          border-top: 2px solid #094E68;
          border-bottom: 1px solid #D8E4EA;
          background: #ffffff;
        }
        .prp-ledger-cell {
          position: relative;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          min-height: 162px;
          padding: 1.3rem 1.25rem;
          border-right: 1px solid #D8E4EA;
          text-decoration: none;
          color: inherit;
          background: #ffffff;
          transition: background-color 0.2s ease;
        }
        .prp-ledger-cell:last-child {
          border-right: none;
        }
        .prp-odometer {
          display: block;
          margin: 0.55rem 0 0.35rem;
          font-family: Outfit, sans-serif;
          font-size: clamp(2.1rem, 3.2vw, 2.85rem);
          font-weight: 800;
          line-height: 0.95;
          letter-spacing: -0.045em;
          color: #072534;
          font-variant-numeric: tabular-nums;
        }
        .prp-lower-grid {
          margin-top: 2.25rem;
          display: grid;
          grid-template-columns: minmax(0, 1.3fr) minmax(0, 0.7fr);
          gap: 2.1rem;
          align-items: start;
          width: 100%;
          min-width: 0;
        }
        .prp-block-head {
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          gap: 1rem;
          padding-bottom: 0.85rem;
          border-bottom: 2px solid #094E68;
        }
        .prp-block-head h2 {
          margin: 0.25rem 0 0;
          font-family: Outfit, sans-serif;
          font-size: 1.15rem;
          font-weight: 800;
          letter-spacing: -0.02em;
          color: #072534;
        }
        .prp-audit-row {
          position: relative;
          display: grid;
          grid-template-columns: 112px minmax(0, 1fr) auto;
          gap: 1rem;
          align-items: center;
          padding: 0.9rem 0.7rem;
          border-bottom: 1px solid #D8E4EA;
        }
        .prp-audit-row > * {
          min-width: 0;
          overflow-wrap: anywhere;
        }
        .prp-mod-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 0.85rem;
          min-height: 56px;
          padding: 0.85rem 0.65rem;
          border-bottom: 1px solid #D8E4EA;
          text-decoration: none;
          color: #072534;
          transition: background-color 0.18s ease;
        }
        .prp-mod-idx {
          width: 32px;
          height: 32px;
          display: grid;
          place-items: center;
          border-radius: 6px;
          border: 1px solid #CBD5E1;
          color: #094E68;
          background: #F7FAFB;
          flex-shrink: 0;
        }
        @media (hover: hover) {
          .prp-ledger-cell:hover,
          .prp-audit-row:hover,
          .prp-mod-row:hover {
            background: #F7FAFB;
          }
          .prp-mod-row:hover .prp-mod-idx {
            background: #094E68;
            border-color: #094E68;
            color: #ffffff;
          }
        }
        @media (max-width: 1200px) {
          .prp-exec-kpi-grid,
          .prp-exec-persp-grid,
          .prp-ledger-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .prp-exec-kpi-card:nth-child(2),
          .prp-exec-persp-cell:nth-child(2),
          .prp-ledger-cell:nth-child(2) {
            border-right: none;
          }
          .prp-exec-kpi-card:nth-child(1),
          .prp-exec-kpi-card:nth-child(2),
          .prp-exec-persp-cell:nth-child(1),
          .prp-exec-persp-cell:nth-child(2),
          .prp-ledger-cell:nth-child(1),
          .prp-ledger-cell:nth-child(2) {
            border-bottom: 1px solid #D8E4EA;
          }
          .prp-lower-grid {
            grid-template-columns: 1fr;
          }
        }
        @media (max-width: 640px) {
          .prp-exec-kpi-grid,
          .prp-exec-persp-grid,
          .prp-ledger-grid {
            grid-template-columns: 1fr;
          }
          .prp-exec-kpi-card,
          .prp-exec-persp-cell,
          .prp-ledger-cell {
            border-right: none !important;
            border-bottom: 1px solid #D8E4EA;
          }
          .prp-audit-row {
            grid-template-columns: 1fr;
            gap: 0.4rem;
          }
        }
      `}</style>

      {/* Top System Metadata Strip: Information as plain bold thematic text */}
      <div className="prp-meta-strip">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <strong style={{ color: '#094E68', fontWeight: 800 }}>
            {isPimpinanView
              ? `DASHBOARD EKSEKUTIF KPI · PEMANTAUAN PIMPINAN (${currentUser?.shortName || currentUser?.name || 'REKTORAT'})`
              : 'DASHBOARD EKSEKUTIF KPI · OTORITAS ADMIN'}
          </strong>
          <span>·</span>
          <span>SIKLUS AKTIF {activePeriodLabel}</span>
          {sysConfig.maintenanceMode && (
            <>
              <span>·</span>
              <strong style={{ color: '#B91C1C', fontWeight: 800 }}>MODE PEMELIHARAAN AKTIF</strong>
            </>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <LiveClock />
          <strong style={{ color: isPimpinanView ? '#094E68' : '#166534', fontWeight: 800 }}>
            {isPimpinanView ? 'STATUS: HANYA LIHAT (VIEW-ONLY)' : 'STATUS: ADMIN'}
          </strong>
        </div>
      </div>

      {/* Editorial Masthead */}
      <div className="prp-masthead">
        <div>
          <h1 className="prp-display-h1">
            <span className="prp-title-mask">
              <span className="prp-title-line">Dashboard Eksekutif KPI</span>
            </span>
            <span className="prp-title-mask">
              <span className="prp-title-line" style={{ fontWeight: 700, color: '#094E68' }}>
                Capaian &amp; Skor Institusi.
              </span>
            </span>
          </h1>
          <p className="prp-mast-lede prp-mast-sub">
            {isPimpinanView
              ? `Pemantauan eksekutif bagi ${currentUser?.name || 'Jajaran Pimpinan / Rektorat'} untuk melihat skor institusi, progres capaian per perspektif, serta status indikator Hijau, Kuning, dan Merah secara langsung tanpa rincian isian maupun berkas eviden.`
              : 'Pemantauan terpusat seluruh indikator KPI unit kerja Institut Teknologi PLN, status pengesahan ke SPI, penanda indikator di bawah standar 100% (Perlu Evaluasi), serta ekspor dokumen laporan PDF dan Excel.'}
          </p>
        </div>

        {!isPimpinanView && (
        <div className="prp-mast-sub" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ent-btn"
            style={{ minHeight: '44px' }}
            onClick={async () => {
              try {
                const res = await downloadKpiExcelViaBackend({
                  period: selectedPeriodId,
                  title: `Laporan Eksekutif KPI ITPLN - ${selectedPeriodDisplay}`,
                  unitLabel: 'Rekapitulasi Konsolidasi Admin',
                  scopeLabel: 'Rekapitulasi Konsolidasi Admin',
                  sections: execDashboard.sections,
                  values: execDashboard.board?.values || {},
                  notes: execDashboard.board?.notes || {},
                  evidence: Object.values(execDashboard.board?.evidenceByItem || {}).flat(),
                });
                if (res?.ok) {
                  setExportStatus({
                    ok: true,
                    message: 'Rekapitulasi Excel Eksekutif berhasil diunduh.',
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
            <FileSpreadsheet size={15} />
            <span>Ekspor Excel</span>
          </button>
          <button
            type="button"
            className="ent-btn"
            style={{ minHeight: '44px' }}
            onClick={async () => {
              try {
                const res = await downloadKpiPdfViaBackend({
                  period: selectedPeriodId,
                  title: `Laporan Eksekutif KPI ITPLN - ${selectedPeriodDisplay}`,
                  unitLabel: 'Rekapitulasi Konsolidasi Admin',
                  scopeLabel: 'Rekapitulasi Konsolidasi Admin',
                  sections: execDashboard.sections,
                  values: execDashboard.board?.values || {},
                  notes: execDashboard.board?.notes || {},
                  evidence: Object.values(execDashboard.board?.evidenceByItem || {}).flat(),
                });
                if (res?.ok) {
                  setExportStatus({
                    ok: true,
                    message: 'Lembar Laporan PDF Eksekutif berhasil diunduh dari server.',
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
            <Printer size={15} />
            <span>Ekspor PDF</span>
          </button>
          <Link className="ent-btn" to="/internal/admin/governance?tab=submissions" style={{ minHeight: '44px' }}>
            <ClipboardCheck size={15} />
            <span>Pusat Review ({kpiPending})</span>
          </Link>
          <Link className="ent-btn ent-btn-primary" to="/internal/admin/governance?tab=kpi-builder" style={{ minHeight: '44px' }}>
            <Table2 size={15} />
            <span>Desainer KPI</span>
          </Link>
        </div>
        )}
      </div>

      {exportStatus && (
        <div
          role={exportStatus.ok ? 'status' : 'alert'}
          style={{
            marginBottom: '1rem',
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

      <div className="prp-keyline" />

      {/* Dedicated Executive KPI Dashboard Panel */}
      <div className="prp-exec-panel" aria-label="Modul Dashboard Eksekutif KPI">
        <div className="prp-exec-toolbar exec-anim-block">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <BarChart3 size={18} color="#094E68" aria-hidden="true" />
            <div>
              <h2 style={{ margin: 0, fontFamily: 'Outfit, sans-serif', fontSize: '1.08rem', fontWeight: 800, color: '#072534' }}>
                Ringkasan Eksekutif Kinerja KPI Institusi
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap', marginTop: '0.2rem', fontSize: '0.76rem', color: '#475569' }}>
                <span>Status siklus terpilih:</span>
                <strong style={{ color: isSelectedPeriodActive ? '#166534' : '#B91C1C', fontWeight: 800 }}>
                  {isSelectedPeriodActive ? 'PERIODE AKTIF (BERJALAN)' : 'DATA HISTORIS / ARSIP TERKUNCI'}
                </strong>
                {execDashboard.formVersion && (
                  <span>· Skema v{execDashboard.formVersion}</span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
              <Calendar size={14} color="#094E68" aria-hidden="true" />
              <span>Periode / Tahun:</span>
              <select
                id="exec-kpi-period-filter"
                aria-label="Filter Periode dan Tahun Dashboard Eksekutif KPI"
                className="ent-select"
                style={{ minHeight: '44px', minWidth: '215px', fontWeight: 700 }}
                value={selectedPeriodId}
                onChange={(e) => setUserSelectedPeriod(e.target.value)}
              >
                {kpiPeriods.map((p) => {
                  const pid = p.id || p.year;
                  const openFlag = Boolean(p.isOpenForInput ?? p.inputOpen ?? p.status === 'Active');
                  const statusLabel = p.status === 'Draft' ? 'Draft' : (openFlag ? 'Aktif' : 'Historis');
                  return (
                    <option key={pid} value={pid}>
                      {formatPeriodDisplayName(p, pid)} ({statusLabel})
                    </option>
                  );
                })}
              </select>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
              <Filter size={14} color="#094E68" aria-hidden="true" />
              <span>Perspektif:</span>
              <select
                name="exec_perspective_filter"
                aria-label="Filter Perspektif KPI Eksekutif"
                className="ent-select"
                style={{ minHeight: '44px', minWidth: '175px', fontWeight: 700 }}
                value={perspectiveFilter}
                onChange={(e) => setPerspectiveFilter(e.target.value)}
              >
                <option value="ALL">Semua Perspektif (A-D)</option>
                {execDashboard.perspectiveSummaries.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.code}. {sec.title}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.75rem', fontWeight: 700, color: '#072534' }}>
              <span>Status Warna:</span>
              <select
                name="exec_status_tier_filter"
                aria-label="Filter Status Warna Indikator KPI"
                className="ent-select"
                style={{ minHeight: '44px', minWidth: '165px', fontWeight: 700 }}
                value={statusTierFilter}
                onChange={(e) => setStatusTierFilter(e.target.value)}
              >
                <option value="ALL">Semua Status</option>
                <option value="green">Hijau (&gt;= 100%)</option>
                <option value="yellow">Kuning (90% - 99%)</option>
                <option value="red">Merah (&lt; 90%)</option>
                <option value="empty">Belum Diisi</option>
              </select>
            </label>

            <div
              role="group"
              aria-label="Mode tampilan tabel dashboard eksekutif"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                border: '1px solid #94A3B8',
                borderRadius: '6px',
                overflow: 'hidden',
                background: '#FFFFFF',
                minHeight: '44px',
              }}
            >
              <button
                type="button"
                aria-pressed={showIndicatorRows}
                onClick={() => setShowIndicatorRows(true)}
                style={{
                  minHeight: '44px',
                  padding: '0.45rem 0.85rem',
                  border: 'none',
                  borderRight: '1px solid #CBD5E1',
                  background: showIndicatorRows ? '#094E68' : '#FFFFFF',
                  color: showIndicatorRows ? '#FFFFFF' : '#072534',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
              >
                <Eye size={14} aria-hidden="true" />
                <span>Matriks Indikator ({execDashboard.filteredRows.length})</span>
              </button>
              <button
                type="button"
                aria-pressed={!showIndicatorRows}
                onClick={() => setShowIndicatorRows(false)}
                style={{
                  minHeight: '44px',
                  padding: '0.45rem 0.85rem',
                  border: 'none',
                  background: !showIndicatorRows ? '#094E68' : '#FFFFFF',
                  color: !showIndicatorRows ? '#FFFFFF' : '#072534',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                }}
              >
                <span>Ringkasan Agregat</span>
              </button>
            </div>
          </div>
        </div>

        {/* 4 Aggregate Executive Metrics */}
        <div className="prp-exec-kpi-grid exec-anim-block">
          <div className="prp-exec-kpi-card">
            <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              01 · SKOR INSTITUSI
            </span>
            <div>
              <strong
                className="prp-exec-odometer"
                data-target={Number(execDashboard.institutionScore || 0)}
                data-decimals="2"
                style={{ fontFamily: 'Outfit, sans-serif', fontSize: '2.35rem', fontWeight: 800, color: '#072534', letterSpacing: '-0.04em', fontVariantNumeric: 'tabular-nums' }}
              >
                {formatIndonesianNumber(execDashboard.institutionScore, 2)}
              </strong>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#475569', marginLeft: '0.35rem' }}>
                / {formatIndonesianNumber(execDashboard.totalWeightPositive, 0)} poin
              </span>
            </div>
            <div style={{ fontSize: '0.75rem', color: '#334155', lineHeight: 1.45 }}>
              Positif (A-C): <strong>{formatIndonesianNumber(execDashboard.positiveScore, 2)}</strong> · Penalti (D):{' '}
              <strong style={{ color: execDashboard.penaltyScore < 0 ? '#B91C1C' : '#334155' }}>
                {formatIndonesianNumber(execDashboard.penaltyScore, 2)}
              </strong>
              {execDashboard.renbangExplicitlyLocked && (
                <span style={{ display: 'block', marginTop: '0.2rem', color: '#92400E', fontWeight: 700, fontSize: '0.7rem' }}>
                  Progres per-unit · Rekapitulasi SPI sedang dikunci Admin
                </span>
              )}
            </div>
          </div>

          <div className="prp-exec-kpi-card">
            <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              02 · RATA-RATA CAPAIAN RIIL
            </span>
            <div>
              <strong
                className={execDashboard.avgRatioPercent !== null ? 'prp-exec-odometer' : undefined}
                data-target={execDashboard.avgRatioPercent !== null ? Number(execDashboard.avgRatioPercent) : undefined}
                data-decimals="2"
                data-suffix="%"
                style={{
                  fontFamily: 'Outfit, sans-serif',
                  fontSize: '2.35rem',
                  fontWeight: 800,
                  color: execDashboard.avgMeta ? execDashboard.avgMeta.color : '#475569',
                  letterSpacing: '-0.04em',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {execDashboard.avgRatioPercent !== null
                  ? `${formatIndonesianNumber(execDashboard.avgRatioPercent, 2)}%`
                  : '-'}
              </strong>
            </div>
            <div style={{ fontSize: '0.75rem', color: '#334155', lineHeight: 1.45 }}>
              Status rata-rata:{' '}
              <strong style={{ color: execDashboard.avgMeta ? execDashboard.avgMeta.color : '#475569', fontWeight: 800 }}>
                {execDashboard.avgMeta ? execDashboard.avgMeta.label.toUpperCase() : 'BELUM ADA ISIAN'}
              </strong>{' '}
              (tanpa batas plafon 100%)
            </div>
          </div>

          <div className="prp-exec-kpi-card">
            <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              {isPimpinanView ? '03 · PROGRES KETERISIAN INDIKATOR' : '03 · TOTAL ANGKA & CAKUPAN'}
            </span>
            <div>
              <strong style={{ fontFamily: 'Outfit, sans-serif', fontSize: '2.35rem', fontWeight: 800, color: '#094E68', letterSpacing: '-0.04em', fontVariantNumeric: 'tabular-nums' }}>
                {execDashboard.filledCount}/{execDashboard.totalIndicators}
              </strong>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#475569', marginLeft: '0.35rem' }}>
                indikator terisi
              </span>
            </div>
            <div style={{ fontSize: '0.75rem', color: '#334155', lineHeight: 1.45 }}>
              {isPimpinanView ? (
                <>
                  Progres keterisian:{' '}
                  <strong>
                    {execDashboard.totalIndicators > 0
                      ? `${formatIndonesianNumber((execDashboard.filledCount / execDashboard.totalIndicators) * 100, 1)}%`
                      : '0%'}
                  </strong>{' '}
                  · <strong>{execDashboard.contributingUnitCount}</strong> unit kerja melapor
                </>
              ) : (
                <>
                  Total angka realisasi: <strong>{formatIndonesianNumber(execDashboard.totalActualSum, 2)}</strong> ·{' '}
                  <strong>{execDashboard.contributingUnitCount}</strong> unit kerja melapor
                </>
              )}
            </div>
          </div>

          <div className="prp-exec-kpi-card">
            <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.64rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
              04 · DISTRIBUSI STATUS CAPAIAN
            </span>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem 0.75rem', fontSize: '0.77rem' }}>
              <div>
                <strong style={{ color: '#166534', fontWeight: 800 }}>Hijau (&gt;= 100%): {execDashboard.greenCount}</strong>
              </div>
              <div>
                <strong style={{ color: '#92400E', fontWeight: 800 }}>Kuning (90-99%): {execDashboard.yellowCount}</strong>
              </div>
              <div>
                <strong style={{ color: '#B91C1C', fontWeight: 800 }}>Merah (&lt; 90%): {execDashboard.redCount}</strong>
              </div>
              <div>
                <strong style={{ color: '#475569', fontWeight: 700 }}>Belum Diisi: {execDashboard.emptyCount}</strong>
              </div>
            </div>
            <div style={{ fontSize: '0.73rem', color: '#475569' }}>
              Ambang batas sesuai ketetapan rapat evaluasi pimpinan
            </div>
          </div>
        </div>

        {/* Perspective Breakdown */}
        <div className="prp-exec-persp-grid">
          {execDashboard.perspectiveSummaries.map((sec) => {
            const barPct = sec.avgRatio !== null ? Math.min(100, Math.max(0, sec.avgRatio)) : 0;
            const barColor = sec.avgMeta ? sec.avgMeta.color : '#0E7480';
            const isSelectedPersp = perspectiveFilter === sec.id && showIndicatorRows;
            const drillDownPerspective = () => {
              setPerspectiveFilter((prev) => (prev === sec.id && showIndicatorRows ? 'ALL' : sec.id));
              setShowIndicatorRows(true);
            };
            return (
              <div
                key={sec.id}
                role="button"
                tabIndex={0}
                aria-pressed={isSelectedPersp}
                onClick={drillDownPerspective}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    drillDownPerspective();
                  }
                }}
                title={`Klik untuk melihat rincian indikator Perspektif ${sec.code}`}
                className="prp-exec-persp-cell exec-anim-block"
                style={{
                  cursor: 'pointer',
                  ...(isSelectedPersp ? { boxShadow: 'inset 0 -3px 0 #094E68', background: '#F7FAFB' } : null),
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '0.5rem' }}>
                  <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', color: '#094E68', fontWeight: 800 }}>
                    PERSPEKTIF {sec.code}
                  </strong>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.66rem', color: sec.isPenaltySection ? '#92400E' : '#475569', fontWeight: 700 }}>
                    {sec.isPenaltySection
                      ? `Maks. Penalti ${formatIndonesianNumber(sec.totalWeight, 1)}`
                      : `Bobot ${formatIndonesianNumber(sec.totalWeight, 1)}`}
                  </span>
                </div>
                <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#072534', marginTop: '0.2rem' }}>
                  {sec.title}
                </div>
                <div
                  aria-hidden="true"
                  style={{
                    marginTop: '0.55rem',
                    width: '100%',
                    height: '4px',
                    borderRadius: '2px',
                    background: '#D8E4EA',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    className="prp-persp-bar-fill"
                    style={{
                      width: `${barPct}%`,
                      height: '100%',
                      borderRadius: '2px',
                      background: barColor,
                      transformOrigin: 'left center',
                    }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.45rem', fontSize: '0.75rem' }}>
                  <span>
                    {sec.isPenaltySection ? (
                      <>
                        Penalti:{' '}
                        <strong style={{ color: sec.totalScore < 0 ? '#B91C1C' : '#166534' }}>
                          {formatIndonesianNumber(sec.totalScore, 2)}
                          {sec.avgRatio !== null && sec.totalScore === 0 ? ' (Patuh)' : ''}
                        </strong>
                      </>
                    ) : (
                      <>
                        Skor: <strong style={{ color: '#072534' }}>{formatIndonesianNumber(sec.totalScore, 2)}</strong>
                      </>
                    )}
                  </span>
                  <strong style={{ color: sec.avgMeta ? sec.avgMeta.color : '#475569', fontWeight: 800 }}>
                    {sec.avgRatio !== null ? `Capaian ${formatIndonesianNumber(sec.avgRatio, 1)}%` : 'Belum terisi'}
                  </strong>
                </div>
              </div>
            );
          })}
        </div>

        {!execDashboard.hasSnapshot && (
          <div
            role="status"
            className="exec-anim-block"
            style={{
              padding: '0.9rem 1.3rem',
              background: '#FFFBEB',
              borderBottom: '1px solid #FDE68A',
              color: '#92400E',
              fontSize: '0.79rem',
              fontWeight: 700,
            }}
          >
            Arsip periode {selectedPeriodMeta.label} tidak memiliki rekaman struktur tabel maupun distribusi formulir KPI tersimpan. Sistem tidak menampilkan indikator periode berjalan untuk menjaga integritas data historis.
          </div>
        )}

        {/* Aggregate Indicator Summary Table WITHOUT Evidence Attachments */}
        {showIndicatorRows ? (
          <HorizontalTableViewport panLabel="Geser tabel ringkasan eksekutif indikator KPI">
            <table className="prp-exec-table">
              <thead>
                <tr>
                  <th>{isPimpinanView ? 'Kode' : 'Kode / Sel'}</th>
                  <th>Indikator Kinerja</th>
                  <th>PIC Utama &amp; Co-PIC</th>
                  <th style={{ textAlign: 'right' }}>Bobot / Penalti</th>
                  {!isPimpinanView && <th style={{ textAlign: 'right' }}>Target</th>}
                  {!isPimpinanView && <th style={{ textAlign: 'right' }}>Angka Realisasi</th>}
                  <th style={{ textAlign: 'right' }}>Capaian (%)</th>
                  {isPimpinanView && <th>Status Warna</th>}
                  <th style={{ textAlign: 'right' }}>Skor / Penalti</th>
                </tr>
              </thead>
              <tbody>
                {execDashboard.filteredRows.map((row) => {
                  const tierBg = row.meta.tier === 'green'
                    ? '#ECFDF5'
                    : row.meta.tier === 'yellow'
                      ? '#FFFBEB'
                      : row.meta.tier === 'red'
                        ? '#FEF2F2'
                        : '#F1F5F9';
                  const tierBorder = row.meta.tier === 'green'
                    ? '#86EFAC'
                    : row.meta.tier === 'yellow'
                      ? '#FCD34D'
                      : row.meta.tier === 'red'
                        ? '#FCA5A5'
                        : '#CBD5E1';
                  const tierLabel = row.meta.tier === 'green'
                    ? 'HIJAU · TERCAPAI'
                    : row.meta.tier === 'yellow'
                      ? 'KUNING · PERHATIAN'
                      : row.meta.tier === 'red'
                        ? 'MERAH · DI BAWAH TARGET'
                        : 'BELUM DIISI';
                  return (
                  <tr key={row.id}>
                    <td style={{ fontFamily: 'var(--ent-mono)', fontWeight: 800, color: '#094E68', whiteSpace: 'nowrap' }}>
                      <div>{row.code}</div>
                      {!isPimpinanView && (
                        <span style={{ fontSize: '0.64rem', color: '#475569', fontWeight: 700 }}>
                          {row.excelCoord === '-' ? '-' : `[${row.excelCoord}]`}
                        </span>
                      )}
                    </td>
                    <td style={{ minWidth: '240px', fontWeight: 600, lineHeight: 1.45 }}>
                      {row.indikator}
                    </td>
                    <td style={{ minWidth: '155px', fontSize: '0.74rem', lineHeight: 1.45 }}>
                      <strong style={{ color: '#072534', display: 'block' }}>
                        Utama: {row.primaryPic || '-'}
                      </strong>
                      {row.coPics.length > 0 && (
                        <span style={{ color: '#475569', fontWeight: 600 }}>
                          Co-PIC: {row.coPics.join(', ')}
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                      {row.isPenaltySection
                        ? `Maks. ${formatIndonesianNumber(row.bobot, 2)}`
                        : formatIndonesianNumber(row.bobot, 2)}
                    </td>
                    {!isPimpinanView && (
                      <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {row.targetLabel}
                      </td>
                    )}
                    {!isPimpinanView && (
                      <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
                        {row.actualDisplay}
                      </td>
                    )}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <strong
                        style={{
                          fontFamily: 'var(--ent-mono)',
                          fontSize: '0.79rem',
                          fontWeight: 800,
                          color: row.meta.color,
                          fontVariantNumeric: 'tabular-nums',
                          display: 'block',
                        }}
                      >
                        {row.ratioPercent !== null ? `${formatIndonesianNumber(row.ratioPercent, 2)}%` : '-'}
                      </strong>
                      {!isPimpinanView && (
                        <span style={{ fontSize: '0.66rem', fontWeight: 800, color: row.meta.color }}>
                          {row.meta.label}
                        </span>
                      )}
                    </td>
                    {isPimpinanView && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                            padding: '0.22rem 0.55rem',
                            borderRadius: '999px',
                            background: tierBg,
                            border: `1px solid ${tierBorder}`,
                            color: row.meta.color,
                            fontFamily: 'var(--ent-mono)',
                            fontSize: '0.64rem',
                            fontWeight: 800,
                            letterSpacing: '0.03em',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background: row.meta.color,
                            }}
                          />
                          {tierLabel}
                        </span>
                      </td>
                    )}
                    <td
                      style={{
                        textAlign: 'right',
                        fontFamily: 'var(--ent-mono)',
                        fontWeight: 800,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        color: row.weightedScore < 0 ? '#B91C1C' : (row.isPenaltySection && row.ratioPercent !== null ? '#166534' : '#072534'),
                      }}
                    >
                      {row.isPenaltySection
                        ? (row.ratioPercent === null
                            ? '-'
                            : (row.weightedScore === 0 ? '0 (Patuh)' : formatIndonesianNumber(row.weightedScore, 2)))
                        : formatIndonesianNumber(row.weightedScore, 2)}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </HorizontalTableViewport>
        ) : (
          <HorizontalTableViewport panLabel="Geser tabel ringkasan agregat per perspektif KPI">
            <table className="prp-exec-table" aria-label="Tabel Ringkasan Agregat Perspektif KPI">
              <thead>
                <tr>
                  <th>Perspektif</th>
                  <th>Cakupan Indikator</th>
                  <th style={{ textAlign: 'right' }}>Rata-rata Capaian (%)</th>
                  <th style={{ textAlign: 'right' }}>Bobot / Maks. Penalti</th>
                  <th style={{ textAlign: 'right' }}>Skor / Penalti</th>
                </tr>
              </thead>
              <tbody>
                {execDashboard.perspectiveSummaries
                  .filter((sec) => perspectiveFilter === 'ALL' || sec.id === perspectiveFilter)
                  .map((sec) => {
                    const secRows = Array.isArray(sec.rows) ? sec.rows : [];
                    const secFilled = Number.isFinite(sec.filledItems)
                      ? sec.filledItems
                      : secRows.filter((r) => r.ratioPercent !== null).length;
                    return (
                      <tr
                        key={sec.id}
                        role="button"
                        tabIndex={0}
                        style={{ cursor: 'pointer' }}
                        title={`Klik untuk membuka matriks indikator Perspektif ${sec.code}`}
                        onClick={() => {
                          setPerspectiveFilter(sec.id);
                          setShowIndicatorRows(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPerspectiveFilter(sec.id);
                            setShowIndicatorRows(true);
                          }
                        }}
                      >
                        <td>
                          <strong style={{ fontFamily: 'var(--ent-mono)', color: '#094E68', marginRight: '0.45rem' }}>
                            {sec.code}.
                          </strong>
                          <strong style={{ color: '#072534' }}>{sec.title}</strong>
                          <span style={{ display: 'inline-block', marginLeft: '0.45rem', fontSize: '0.67rem', fontWeight: 700, color: '#0E7480' }}>
                            Lihat rincian &rarr;
                          </span>
                          {sec.isPenaltySection && (
                            <span style={{ display: 'block', fontSize: '0.7rem', color: '#92400E', marginTop: '0.15rem' }}>
                              Pengurang kepatuhan (0 berarti patuh penuh tanpa potongan)
                            </span>
                          )}
                        </td>
                        <td style={{ fontFamily: 'var(--ent-mono)', fontWeight: 700, color: '#334155' }}>
                          {secFilled}/{secRows.length} indikator terisi
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontWeight: 800, color: sec.avgMeta ? sec.avgMeta.color : '#475569' }}>
                          {sec.avgRatio !== null ? `${formatIndonesianNumber(sec.avgRatio, 2)}%` : 'Belum terisi'}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontVariantNumeric: 'tabular-nums' }}>
                          {sec.isPenaltySection
                            ? `Maks. ${formatIndonesianNumber(sec.totalWeight, 1)}`
                            : formatIndonesianNumber(sec.totalWeight, 1)}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--ent-mono)', fontWeight: 800, color: sec.totalScore < 0 ? '#B91C1C' : (sec.isPenaltySection && sec.avgRatio !== null ? '#166534' : '#072534') }}>
                          {sec.isPenaltySection
                            ? (sec.avgRatio === null
                                ? '0,00'
                                : (sec.totalScore === 0 ? '0,00 (Patuh)' : formatIndonesianNumber(sec.totalScore, 2)))
                            : formatIndonesianNumber(sec.totalScore, 2)}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </HorizontalTableViewport>
        )}
      </div>

      {/* Operational Control Ledger & Lower Governance Panels (Khusus Admin, tersembunyi pada akun Pimpinan) */}
      {!isPimpinanView && (
      <>
      <div className="prp-ledger-grid exec-anim-block">
        {controlLedger.map((item) => (
          <Link className="prp-ledger-cell" key={item.idx} to={item.to}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.66rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.08em',
                }}
              >
                {item.idx} · {item.code}
              </span>
              <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.62rem', fontWeight: 700, color: '#094E68' }}>
                KELOLA
              </span>
            </div>

            <div>
              <span className="prp-odometer">{String(item.value).padStart(2, '0')}</span>
              <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#072534', letterSpacing: '-0.01em' }}>
                {item.label}
              </div>
              <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: '0.2rem' }}>{item.meta}</div>
            </div>
          </Link>
        ))}
      </div>

      {/* Lower 2-Column Ledger: Audit Stream & Module Index */}
      <div className="prp-lower-grid">
        <div className="prp-scroll-block exec-anim-block">
          <div className="prp-block-head">
            <div>
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.64rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.1em',
                }}
              >
                05 · JURNAL KRONOLOGIS · {String(selectedPeriodMeta?.label || selectedPeriodId || '').toUpperCase()}
              </span>
              <h2>Aliran Aktivitas &amp; Audit Sistem</h2>
            </div>
            <Link
              className="ent-btn"
              to="/internal/admin/governance?tab=audit"
              style={{ minHeight: '44px', padding: '0.45rem 0.85rem', fontSize: '0.74rem' }}
            >
              <History size={14} />
              <span>Log Lengkap</span>
            </Link>
          </div>

          <div>
            {activity.length > 0 ? (
              activity.map((item, idx) => (
                <div className="prp-audit-row" key={`${item.at}-${item.title}-${idx}`}>
                  <span style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.7rem', color: '#475569' }}>
                    {item.time}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.74rem', fontWeight: 700, color: '#072534' }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#334155', marginTop: '2px', lineHeight: 1.48 }}>
                      {item.detail}
                    </div>
                  </div>
                  <span
                    className={
                      item.tone === 'ok'
                        ? 'ent-badge ent-badge-approved'
                        : item.tone === 'pending'
                          ? 'ent-badge ent-badge-submitted'
                          : 'ent-badge'
                    }
                  >
                    {item.status}
                  </span>
                </div>
              ))
            ) : (
              <div
                style={{
                  padding: '2.5rem 1rem',
                  borderBottom: '1px solid #D8E4EA',
                  color: '#475569',
                  fontSize: '0.84rem',
                  lineHeight: 1.6,
                }}
              >
                Belum ada rekaman aktivitas atau pengajuan KPI tercatat pada periode {selectedPeriodMeta?.label || selectedPeriodId}. Setiap perubahan struktur formula, pengajuan unit, maupun audit periode terkait akan tercatat di sini.
              </div>
            )}
          </div>
        </div>

        <div className="prp-scroll-block exec-anim-block">
          <div className="prp-block-head">
            <div>
              <span
                style={{
                  fontFamily: 'var(--ent-mono)',
                  fontSize: '0.64rem',
                  fontWeight: 700,
                  color: '#0E7480',
                  letterSpacing: '0.1em',
                }}
              >
                06 · INDEKS MODUL
              </span>
              <h2>Pintasan Tata Kelola</h2>
            </div>
          </div>

          <div>
            {commandModules.map((mod) => {
              const IconComp = mod.icon || Settings2;
              return (
                <Link className="prp-mod-row" key={mod.idx} to={mod.to}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0 }}>
                    <span className="prp-mod-idx">
                      <IconComp size={15} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#072534' }}>{mod.title}</div>
                      <div style={{ fontSize: '0.74rem', color: '#475569', marginTop: '2px' }}>{mod.sub}</div>
                    </div>
                  </div>
                  <span
                    style={{
                      fontFamily: 'var(--ent-mono)',
                      fontSize: '0.64rem',
                      fontWeight: 800,
                      color: '#094E68',
                      flexShrink: 0,
                    }}
                  >
                    {mod.idx}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
      </>
      )}
    </section>
  );
}
