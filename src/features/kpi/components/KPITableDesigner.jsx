/**
 * Desainer Tabel & Formula KPI (Superadmin PRP).
 * Menyediakan pengeditan langsung sel ala spreadsheet, kolom PIC per indikator yang tersinkronisasi
 * dengan master data organisasi, sinkronisasi baris realtime ke formulir seluruh unit kerja,
 * serta konfigurasi aturan validasi struktur oleh Admin PRP.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown, ArrowUp, CalendarPlus, Check, ChevronLeft, ChevronRight, CircleCheck, Copy, Ellipsis, Eraser, Eye, FileSpreadsheet, GitMerge, History, Lock, LockOpen, MousePointerClick,
  PanelRightClose, Plus, Radio, Redo2, RotateCcw, Send, Settings2, Sigma, Split, Table2, Trash2, TriangleAlert, Undo2, Users, X,
} from 'lucide-react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { useAuth } from '../../auth/hooks/useAuth';
import HorizontalTableViewport from '../../../shared/components/HorizontalTableViewport';
import { KPI_SECTIONS_CONFIG } from '../kpiTemplateConfig';
import KPIDataEntrySheet from './KPIDataEntrySheet';
import {
  CALC_TYPES, KPI_DRAFT_KEY, KPI_LIVE_SYNC_KEY, DEFAULT_KPI_VALIDATION_RULES,
  DEFAULT_KPI_COLUMN_HEADERS, KPI_COLUMN_LETTERS, MERGEABLE_VERTICAL_COLS,
  getHorizontalMergeBlockForCols, normalizeItemHorizontalMerges,
  createId, normalizeKpiSections, normalizeKpiTableConfig, buildBlankKpiTableStructure, publishKpiSections, readKpiHistory, readPublishedKpiConfig,
  validateKpiSections, computeKpiItem, formatIndonesianNumber, buildKpiCellDirectory, itemRefPrefix,
  readMasterPicCatalog, normalizePicCode, normalizePicCodes, readKpiValidationRules, saveKpiValidationRules,
  computeKpiExcelRowMap, resolveItemPicRoles, getKpiAchievementMeta, clampInstitutionTotalScore,
  formatPresetExcelFormula, toExcelFormulaExpr, remapFormulasOnStructureChange, remapDuplicatedFormulaExpr, renumberSectionItems,
} from '../kpiSchema';
import { compileFormula, describeKpiFormula, validateKpiFormula } from '../formulaEngine';
import { downloadKpiExcelViaBackend } from '../../../lib/reportClient';
import {
  cancelPendingStorePush,
  flushPendingStorePushNow,
  getAccessToken,
} from '../../../lib/realtimeSync';
import {
  captureWorkflowMutationSnapshot,
  distributeKpiForm,
  restoreWorkflowMutationSnapshot,
  syncActiveKpiFormSections,
  getKpiUnits,
  listKpiPeriodsWithStatus,
  formatPeriodDisplayName,
  syncPeriodMasterTable,
  getFormForPeriod,
  doesFormMatchPeriod,
} from '../kpiWorkflowStore';
import './KPITableDesigner.css';

const clone = (value) => JSON.parse(JSON.stringify(value));
const newSub = (index = 1) => ({ key: createId('input'), label: `Isian ${index}`, placeholder: 'Isi angka' });
const blankItem = (code, no) => ({
  id: createId(code),
  no: String(no),
  excelNo: String(no),
  indikator: 'Indikator baru',
  pics: [],
  picDisplay: '',
  formula: 'Realisasi / Target x 100%',
  formulaExpr: '',
  bobot: 0,
  targetNum: 100,
  targetDisplay: '100',
  satuan: '%',
  calcType: 'single_target',
  hideExcelNo: false,
  subrows: [newSub()],
});
const groupNumber = (item) => Number(String(item.no).match(/^\d+/)?.[0]) || 0;
const nextNumber = (items) => Math.max(0, ...items.map(groupNumber)) + 1;
const letters = (index) => {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(97 + ((n - 1) % 26)) + result;
  }
  return result;
};
const move = (rows, index, direction) => {
  const target = index + direction;
  if (target < 0 || target >= rows.length) return rows;
  const result = [...rows];
  [result[index], result[target]] = [result[target], result[index]];
  return result;
};
const stripEq = (expr) => String(expr ?? '').trim().replace(/^=\s*/, '');
const isDateType = (calcType) => Boolean(CALC_TYPES[calcType]?.needsDeadline);
const visibleExpr = (item, itemExcelMeta = null, legacyToExcelMap = null) => (
  item.calcType === 'custom'
    ? toExcelFormulaExpr(item.formulaExpr ?? '', itemExcelMeta, legacyToExcelMap)
    : formatPresetExcelFormula(item.calcType, itemExcelMeta)
);

function hydrateDefaultPics(sections) {
  const defaultMap = new Map();
  (KPI_SECTIONS_CONFIG || []).forEach((sec) => {
    (sec.items || []).forEach((item) => {
      if (item.id && (item.pics?.length || item.picDisplay)) {
        defaultMap.set(item.id, { pics: item.pics || [], picDisplay: item.picDisplay || '' });
      }
    });
  });

  return (sections || []).map((section) => ({
    ...section,
    items: (section.items || []).map((item) => {
      const hasPic = (Array.isArray(item.pics) && item.pics.length > 0) || Boolean(String(item.picDisplay || '').trim());
      const fallback = !hasPic && !item.picClearedByAdmin ? defaultMap.get(item.id) : null;
      return {
        ...item,
        pics: fallback ? fallback.pics : (item.pics || []),
        picDisplay: fallback ? fallback.picDisplay : (item.picDisplay || ''),
        formulaExpr: item.calcType === 'custom' ? (item.formulaExpr ?? '') : '',
      };
    }),
  }));
}

function migrate(sections) {
  const norm = normalizeKpiSections(hydrateDefaultPics(sections));
  const rowMap = computeKpiExcelRowMap(norm);
  const { legacyToExcel } = buildKpiCellDirectory(norm, {}, { skipDerivedOutputs: true });
  return norm.map((sec) => ({
    ...sec,
    items: sec.items.map((item) => {
      if (item.calcType !== 'custom' || !item.formulaExpr) return item;
      const meta = rowMap.itemRowInfo.get(item.id);
      return {
        ...item,
        formulaExpr: toExcelFormulaExpr(item.formulaExpr, meta, legacyToExcel),
      };
    }),
  }));
}

function readPeriodDraftPayload(periodKey = '2026') {
  try {
    const raw = JSON.parse(localStorage.getItem(KPI_DRAFT_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    if (raw.byPeriod && typeof raw.byPeriod === 'object') {
      const cleanKey = String(periodKey || '').trim();
      if (cleanKey && raw.byPeriod[cleanKey]?.sections) {
        return raw.byPeriod[cleanKey];
      }
      if (raw.activePeriod && raw.byPeriod[raw.activePeriod]?.sections && !cleanKey) {
        return raw.byPeriod[raw.activePeriod];
      }
    }
    if (Array.isArray(raw.sections) && (!raw.period || String(raw.period) === String(periodKey))) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

function writePeriodDraftPayload(periodKey, sections, tableConfig, simValues = null) {
  const cleanKey = String(periodKey || '2026').trim() || '2026';
  let prev = {};
  try {
    prev = JSON.parse(localStorage.getItem(KPI_DRAFT_KEY) || '{}') || {};
  } catch {
    prev = {};
  }
  const byPeriod = prev.byPeriod && typeof prev.byPeriod === 'object' ? { ...prev.byPeriod } : {};
  const existingPeriodDraft = byPeriod[cleanKey] && typeof byPeriod[cleanKey] === 'object' ? byPeriod[cleanKey] : {};
  const resolvedSimValues = simValues && typeof simValues === 'object'
    ? simValues
    : (existingPeriodDraft.simValues && typeof existingPeriodDraft.simValues === 'object' ? existingPeriodDraft.simValues : {});
  byPeriod[cleanKey] = {
    period: cleanKey,
    savedAt: new Date().toISOString(),
    sections,
    tableConfig: normalizeKpiTableConfig(tableConfig),
    simValues: resolvedSimValues,
  };
  localStorage.setItem(KPI_DRAFT_KEY, JSON.stringify({
    activePeriod: cleanKey,
    period: cleanKey,
    savedAt: new Date().toISOString(),
    sections,
    tableConfig: normalizeKpiTableConfig(tableConfig),
    simValues: resolvedSimValues,
    byPeriod,
  }));
}

function removePeriodDraftPayload(periodKey) {
  const cleanKey = String(periodKey || '').trim();
  if (!cleanKey) return;
  try {
    const prev = JSON.parse(localStorage.getItem(KPI_DRAFT_KEY) || '{}') || {};
    const byPeriod = prev.byPeriod && typeof prev.byPeriod === 'object' ? { ...prev.byPeriod } : {};
    delete byPeriod[cleanKey];
    const nextPayload = { ...prev, byPeriod };
    if (String(prev.period || '').trim() === cleanKey) {
      delete nextPayload.sections;
      delete nextPayload.tableConfig;
      delete nextPayload.simValues;
    }
    localStorage.setItem(KPI_DRAFT_KEY, JSON.stringify(nextPayload));
  } catch {
    // Abaikan kuota penyimpanan
  }
}

function initialSimValuesFor(periodKey) {
  try {
    const draft = readPeriodDraftPayload(periodKey);
    if (draft?.simValues && typeof draft.simValues === 'object') {
      return { ...draft.simValues };
    }
  } catch {
    // Abaikan
  }
  return {};
}

function initialPeriodKey() {
  try {
    const periods = listKpiPeriodsWithStatus();
    const active = periods.find((p) => p.isOpenForInput || p.status === 'Active');
    if (active) return String(active.year || active.id || '2026');
  } catch {
    // fallback
  }
  return '2026';
}

function isArchivedPeriodWithoutSavedForm(periodKey) {
  try {
    const clean = String(periodKey || '').trim();
    if (!clean) return false;
    const periodForm = getFormForPeriod(clean, undefined, { fallbackToLatest: false });
    if (periodForm?.sections?.length) return false;
    const periods = listKpiPeriodsWithStatus();
    const meta = periods.find(
      (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
    );
    return Boolean(meta && meta.status === 'Archived');
  } catch {
    return false;
  }
}

function initialSectionsFor(periodKey) {
  try {
    if (isArchivedPeriodWithoutSavedForm(periodKey)) return [];
    const periodForm = getFormForPeriod(periodKey, undefined, { fallbackToLatest: false });
    const draft = readPeriodDraftPayload(periodKey);
    if (draft?.sections?.length) return migrate(draft.sections);
    if (periodForm?.sections?.length) return migrate(periodForm.sections);
    return migrate(readPublishedKpiConfig()?.sections || KPI_SECTIONS_CONFIG);
  } catch {
    return migrate(KPI_SECTIONS_CONFIG);
  }
}

function initialTableConfigFor(periodKey) {
  try {
    const draft = readPeriodDraftPayload(periodKey);
    if (draft?.tableConfig) return normalizeKpiTableConfig(draft.tableConfig);
    const periodForm = getFormForPeriod(periodKey, undefined, { fallbackToLatest: false });
    if (periodForm?.tableConfig) return normalizeKpiTableConfig(periodForm.tableConfig);
    const pub = readPublishedKpiConfig();
    if (pub?.byPeriod?.[periodKey]?.tableConfig) return normalizeKpiTableConfig(pub.byPeriod[periodKey].tableConfig);
    if (pub?.tableConfig && (!pub.period || String(pub.period) === String(periodKey))) {
      return normalizeKpiTableConfig(pub.tableConfig);
    }
    return normalizeKpiTableConfig(null);
  } catch {
    return normalizeKpiTableConfig(null);
  }
}

const toFieldName = (text, fallback = 'kpi_cell') => (
  String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || fallback
);

function Cell({ value, onChange, multiline = false, className = '', name, ...props }) {
  const Tag = multiline ? 'textarea' : 'input';
  const resolvedName = name || toFieldName(props['aria-label'], 'kpi_cell');
  return (
    <Tag
      {...props}
      name={resolvedName}
      rows={multiline ? 1 : undefined}
      className={`cell-input ${className}`}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

const OPERATORS = [
  { label: '+', token: '+', title: 'Tambah' },
  { label: '-', token: '-', title: 'Kurang' },
  { label: 'x', token: '*', title: 'Kali' },
  { label: '/', token: '/', title: 'Bagi' },
  { label: '(', token: '(', title: 'Kurung buka' },
  { label: ')', token: ')', title: 'Kurung tutup' },
  { label: 'x100', token: '*100', title: 'Kali 100 (jadikan persen)' },
  { label: ';', token: ';', title: 'Pemisah argumen fungsi' },
];
const FUNCTIONS = ['SUM', 'AVG', 'AVERAGE', 'COUNT', 'MIN', 'MAX', 'ROUND', 'IF', 'IFERROR', 'ABS'];
const COLUMNS = KPI_COLUMN_LETTERS.map((letter) => DEFAULT_KPI_COLUMN_HEADERS[letter]);

export default function KPITableDesigner() {
  const { currentUser } = useAuth();
  const rootRef = useRef(null);
  const formulaRef = useRef(null);
  const sheetScrollRef = useRef(null);
  const noticeTimer = useRef(null);
  const sendingRef = useRef(false);
  const [periodString, setPeriodString] = useState(initialPeriodKey);
  const [sections, setSections] = useState(() => initialSectionsFor(initialPeriodKey()));
  const [missingArchivedTable, setMissingArchivedTable] = useState(() => isArchivedPeriodWithoutSavedForm(initialPeriodKey()));
  const [tableConfig, setTableConfig] = useState(() => initialTableConfigFor(initialPeriodKey()));
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [selectedCell, setSelectedCell] = useState(null);
  const [rangeEndCell, setRangeEndCell] = useState(null);
  const [rangeSelectMode, setRangeSelectMode] = useState(false);
  const [isDraggingGrid, setIsDraggingGrid] = useState(false);
  const dragAnchorRef = useRef(null);
  const isDraggingRangeRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const [stickyPickMode, setStickyPickMode] = useState(false);
  const [lastPickedExcelRef, setLastPickedExcelRef] = useState('');
  const [newPeriodModal, setNewPeriodModal] = useState(null);
  const [picCatalog, setPicCatalog] = useState(readMasterPicCatalog);
  const [validationRules, setValidationRules] = useState(readKpiValidationRules);
  // Default nonaktif (opt-in) agar edit sel & Undo tetap berada di draf lokal hingga Admin menekan Sinkronkan/Buka & Kirim.
  const [liveSync, setLiveSync] = useState(() => localStorage.getItem(KPI_LIVE_SYNC_KEY) === 'true');
  const [selectedId, setSelectedId] = useState(null);
  const [activeCellCoord, setActiveCellCoord] = useState('');
  const [pickMode, setPickMode] = useState(false);
  const hasUserEditedRef = useRef(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [menuFor, setMenuFor] = useState(null);
  const [menuAnchor, setMenuAnchor] = useState(null);
  const [picPickerFor, setPicPickerFor] = useState(null);
  const [picAnchor, setPicAnchor] = useState(null);
  const [picSearch, setPicSearch] = useState('');

  const computePortalAnchor = useCallback((el, width, estHeight, align = 'left') => {
    if (!el || typeof window === 'undefined') return { top: 80, left: 20, maxHeight: 360 };
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const pad = 12;
    const clampedWidth = Math.min(width, vw - pad * 2);
    let left = align === 'right' ? rect.right - clampedWidth : rect.left;
    left = Math.max(pad, Math.min(left, vw - clampedWidth - pad));
    const spaceBelow = vh - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    let top;
    let maxHeight;
    if (spaceBelow >= Math.min(estHeight, 220) || spaceBelow >= spaceAbove) {
      top = Math.min(rect.bottom + 4, vh - 120);
      maxHeight = Math.max(160, vh - top - pad);
    } else {
      maxHeight = Math.max(160, Math.min(estHeight, spaceAbove - 4));
      top = Math.max(pad, rect.top - maxHeight - 4);
    }
    return { top: Math.round(top), left: Math.round(left), maxHeight: Math.round(maxHeight) };
  }, []);
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState(readKpiHistory);
  const [showPreview, setShowPreview] = useState(false);
  const [showPanel, setShowPanel] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const [simValues, setSimValues] = useState(() => initialSimValuesFor(initialPeriodKey()));
  const [periodsList, setPeriodsList] = useState(() => listKpiPeriodsWithStatus());
  const [syncOpenPeriod, setSyncOpenPeriod] = useState(() => {
    const initKey = String(initialPeriodKey() || '').trim();
    const initMeta = listKpiPeriodsWithStatus().find(
      (p) => String(p.id || '') === initKey || String(p.year || '') === initKey || String(p.label || '') === initKey,
    );
    return Boolean(initMeta ? initMeta.isOpenForInput : true);
  });
  const [syncLockPrevious, setSyncLockPrevious] = useState(true);
  const [sending, setSending] = useState(false);

  const selectedPeriodMeta = useMemo(() => {
    const clean = String(periodString || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    return (
      periodsList.find(
        (p) =>
          String(p.id || '').toLowerCase() === lower ||
          String(p.year || '').toLowerCase() === lower ||
          String(p.label || '').toLowerCase() === lower
      ) ||
      periodsList.find(
        (p) =>
          String(p.label || p.name || '').toLowerCase().includes(lower) ||
          String(p.id || '').toLowerCase().includes(lower)
      ) ||
      null
    );
  }, [periodsList, periodString]);

  const selectedPeriodDisplayName = useMemo(() => {
    if (selectedPeriodMeta) return formatPeriodDisplayName(selectedPeriodMeta);
    return String(periodString || '').trim() || '-';
  }, [selectedPeriodMeta, periodString]);

  const isArchivedPeriod = Boolean(
    selectedPeriodMeta && String(selectedPeriodMeta.status || '').trim().toLowerCase() === 'archived',
  );
  const isArchiveReadOnly = isArchivedPeriod || missingArchivedTable;

  const normalized = useMemo(() => normalizeKpiSections(sections), [sections]);
  const excelRowMap = useMemo(() => computeKpiExcelRowMap(normalized), [normalized]);
  const validation = useMemo(() => validateKpiSections(normalized, validationRules), [normalized, validationRules]);
  const directory = useMemo(() => buildKpiCellDirectory(normalized, simValues), [normalized, simValues]);
  const errorCount = validation.issues.filter((issue) => issue.level === 'error').length;
  const warnCount = validation.issues.length - errorCount;
  const hasBlockingError = errorCount > 0;
  const issuesByItem = useMemo(() => {
    const map = new Map();
    validation.issues.forEach((issue) => issue.itemId && map.set(issue.itemId, [...(map.get(issue.itemId) || []), issue]));
    return map;
  }, [validation]);

  const selectedSectionIndex = normalized.findIndex((section) => section.items.some((item) => item.id === selectedId));
  const selectedSection = selectedSectionIndex >= 0 ? normalized[selectedSectionIndex] : undefined;
  const selectedItemIndex = selectedSection ? selectedSection.items.findIndex((item) => item.id === selectedId) : -1;
  const selected = selectedItemIndex >= 0 ? selectedSection.items[selectedItemIndex] : null;
  const selectedExcelMeta = selected ? excelRowMap.itemRowInfo.get(selected.id) : null;
  const selectedPicRoles = useMemo(() => (selected ? resolveItemPicRoles(selected) : { primaryPic: '', coPics: [], allPics: [] }), [selected]);
  const selectedPrefix = selected ? itemRefPrefix(selectedSection.code, selected.no) : '';
  const selectedExpr = selected ? visibleExpr(selected, selectedExcelMeta, directory.legacyToExcel) : '';
  const formulaEditable = Boolean(selected) && !isDateType(selected.calcType);
  const formulaError = selected && formulaEditable
    ? validateKpiFormula(selectedExpr, selected.subrows.length, directory.allowedRefs)
    : null;

  const referencedCells = useMemo(() => {
    if (!selected || !formulaEditable) return new Set();
    const { vars } = compileFormula(stripEq(selectedExpr));
    const refs = new Set();
    const selMeta = excelRowMap.itemRowInfo.get(selected.id);
    vars.forEach((name) => {
      if (/^I(\d+)$/.test(name)) {
        const subIdx = Number(name.slice(1)) - 1;
        refs.add(`${selectedPrefix}_${name}`);
        if (selMeta?.subRows?.[subIdx]) refs.add(`E${selMeta.subRows[subIdx]}`);
      } else if (name === 'B') {
        refs.add(`${selectedPrefix}_B`);
        if (selMeta?.startRow) refs.add(`F${selMeta.startRow}`);
      } else if (name === 'T') {
        refs.add(`${selectedPrefix}_T`);
        if (selMeta?.startRow) refs.add(`G${selMeta.startRow}`);
      } else {
        refs.add(name);
      }
    });
    return refs;
  }, [selected, formulaEditable, selectedExpr, selectedPrefix, excelRowMap]);

  const results = useMemo(() => {
    const map = new Map();
    normalized.forEach((section) => section.items.forEach((item) => {
      map.set(item.id, computeKpiItem(item, simValues, section.isPenaltySection, normalized));
    }));
    return map;
  }, [normalized, simValues]);

  const totalScore = clampInstitutionTotalScore(
    [...results.values()].reduce((sum, result) => sum + (result.weightedScore || 0), 0),
  );
  const totalRows = normalized.reduce((sum, section) => sum + section.items.length, 0);
  const activeUnitCount = useMemo(() => (picCatalog.length >= 0 ? getKpiUnits().length : 0), [picCatalog]);

  const notify = useCallback((message) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 6000);
  }, []);

  useEffect(() => {
    const DESIGNER_STORAGE_KEYS = new Set([
      'prp_organization',
      'prp_users',
      'prp_kpi_validation_rules',
      'prp_periods',
      'prp_kpi_history',
      'prp_kpi_config',
      'prp_kpi_distribution_v1',
    ]);
    const syncMaster = (event) => {
      if (event?.type === 'storage' && event.key && !DESIGNER_STORAGE_KEYS.has(event.key)) {
        return;
      }
      const nextPic = readMasterPicCatalog();
      setPicCatalog((prev) => (JSON.stringify(prev) === JSON.stringify(nextPic) ? prev : nextPic));
      const nextRules = readKpiValidationRules();
      setValidationRules((prev) => (JSON.stringify(prev) === JSON.stringify(nextRules) ? prev : nextRules));
      const nextPeriods = listKpiPeriodsWithStatus();
      setPeriodsList((prev) => (JSON.stringify(prev) === JSON.stringify(nextPeriods) ? prev : nextPeriods));
      const nextHistory = readKpiHistory();
      setHistory((prev) => (JSON.stringify(prev) === JSON.stringify(nextHistory) ? prev : nextHistory));
    };
    window.addEventListener('prp-admin-updated', syncMaster);
    window.addEventListener('prp-kpi-workflow-updated', syncMaster);
    window.addEventListener('prp-kpi-config-updated', syncMaster);
    window.addEventListener('kpi-workflow-updated', syncMaster);
    window.addEventListener('storage', syncMaster);
    return () => {
      window.removeEventListener('prp-admin-updated', syncMaster);
      window.removeEventListener('prp-kpi-workflow-updated', syncMaster);
      window.removeEventListener('prp-kpi-config-updated', syncMaster);
      window.removeEventListener('kpi-workflow-updated', syncMaster);
      window.removeEventListener('storage', syncMaster);
    };
  }, []);

  useEffect(() => {
    if (missingArchivedTable || normalized.length === 0) return undefined;
    const timer = window.setTimeout(() => {
      try {
        writePeriodDraftPayload(periodString, normalized, tableConfig, simValues);
      } catch {
        notify('Draft tidak dapat disimpan. Periksa penyimpanan browser.');
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [normalized, tableConfig, simValues, periodString, notify, missingArchivedTable]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleGlobalMouseUp = () => {
      if (isDraggingRangeRef.current) {
        isDraggingRangeRef.current = false;
        setIsDraggingGrid(false);
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 60);
      }
      dragAnchorRef.current = null;
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    window.addEventListener('blur', handleGlobalMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      window.removeEventListener('blur', handleGlobalMouseUp);
    };
  }, []);

  // Sinkronisasi struktur & baris realtime ke form seluruh unit kerja (KHUSUS periode yang sudah aktif & punya form)
  useEffect(() => {
    if (!liveSync || hasBlockingError || !hasUserEditedRef.current) return undefined;
    const targetPeriod = String(periodString || '').trim();
    const matchedForm = targetPeriod ? getFormForPeriod(targetPeriod, undefined, { fallbackToLatest: false }) : null;
    const isExistingActivePeriod = Boolean(selectedPeriodMeta?.isOpenForInput && matchedForm);
    if (!isExistingActivePeriod) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const actor = currentUser?.email || 'Superadmin PRP';
        publishKpiSections(normalized, {
          actor,
          period: targetPeriod,
          tableConfig,
          note: 'Live sync',
          snapshot: false,
        });
        syncActiveKpiFormSections(normalized, { actor, period: targetPeriod, tableConfig });
        if (getAccessToken()) {
          const pushRes = await flushPendingStorePushNow().catch(() => ({ ok: false }));
          if (!cancelled && pushRes?.ok) {
            hasUserEditedRef.current = false;
            setHasUnsavedChanges(false);
            lastCellUndoRef.current = { key: '', at: 0 };
            setUndoStack([]);
            setRedoStack([]);
          }
        } else if (!cancelled) {
          hasUserEditedRef.current = false;
          setHasUnsavedChanges(false);
          lastCellUndoRef.current = { key: '', at: 0 };
          setUndoStack([]);
          setRedoStack([]);
        }
      } catch {
        if (!cancelled) notify('Live sync gagal menyimpan konfigurasi.');
      }
    }, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalized, tableConfig, liveSync, hasBlockingError, notify, currentUser?.email, periodString, selectedPeriodMeta]);

  useEffect(() => {
    if (!hasUnsavedChanges || typeof window === 'undefined') return undefined;
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedChanges]);

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  useEffect(() => {
    if (!confirmState) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setConfirmState(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirmState]);

  useEffect(() => {
    if (!menuFor && !picPickerFor) return undefined;
    const close = (event) => {
      if (event.type === 'keydown') {
        if (event.key === 'Escape' || event.keyCode === 27) {
          setMenuFor(null);
          setMenuAnchor(null);
          setPicPickerFor(null);
          setPicAnchor(null);
        }
        return;
      }
      if (menuFor && !event.target.closest('.sheet-menu, .kpi-designer-portal-menu')) {
        setMenuFor(null);
        setMenuAnchor(null);
      }
      if (picPickerFor && !event.target.closest('.pic-cell, .kpi-designer-portal-popover')) {
        setPicPickerFor(null);
        setPicAnchor(null);
      }
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, [menuFor, picPickerFor]);

  useGSAP(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    gsap.fromTo('.sheet-shell', { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, ease: 'expo.out', clearProps: 'transform,opacity' });
  }, { scope: rootRef, dependencies: [showPreview] });

  const focusSection = (si) => {
    const el = rootRef.current?.querySelector(`#kpi-section-${si}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 1200);
  };

  const lastCellUndoRef = useRef({ key: '', at: 0 });

  const clearLocalUndoHistory = useCallback(() => {
    lastCellUndoRef.current = { key: '', at: 0 };
    setUndoStack([]);
    setRedoStack([]);
  }, []);

  const recordUndoPoint = useCallback((prevSectionsSnapshot, prevTableCfgSnapshot, prevSimSnapshot = null) => {
    lastCellUndoRef.current = { key: '', at: 0 };
    setUndoStack((stack) => [
      ...stack.slice(-29),
      {
        sections: clone(prevSectionsSnapshot),
        tableConfig: clone(prevTableCfgSnapshot),
        simValues: clone(prevSimSnapshot ?? simValues),
      },
    ]);
    setRedoStack([]);
  }, [simValues]);

  const recordCellEditUndoPoint = useCallback((groupKey) => {
    const now = Date.now();
    const prev = lastCellUndoRef.current;
    if (prev.key === groupKey && now - prev.at < 850) {
      lastCellUndoRef.current = { key: groupKey, at: now };
      return;
    }
    lastCellUndoRef.current = { key: groupKey, at: now };
    setUndoStack((stack) => [
      ...stack.slice(-29),
      {
        sections: clone(sections),
        tableConfig: clone(tableConfig),
        simValues: clone(simValues),
      },
    ]);
    setRedoStack([]);
  }, [sections, tableConfig, simValues]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    lastCellUndoRef.current = { key: '', at: 0 };
    setRedoStack((stack) => [
      ...stack.slice(-29),
      { sections: clone(sections), tableConfig: clone(tableConfig), simValues: clone(simValues) },
    ]);
    setUndoStack((stack) => stack.slice(0, -1));
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections(prev.sections);
    setTableConfig(normalizeKpiTableConfig(prev.tableConfig));
    if (prev.simValues && typeof prev.simValues === 'object') {
      setSimValues(clone(prev.simValues));
    }
    notify('Perubahan draf lokal terakhir dibatalkan (Undo).');
  }, [undoStack, sections, tableConfig, simValues, notify]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    lastCellUndoRef.current = { key: '', at: 0 };
    setUndoStack((stack) => [
      ...stack.slice(-29),
      { sections: clone(sections), tableConfig: clone(tableConfig), simValues: clone(simValues) },
    ]);
    setRedoStack((stack) => stack.slice(0, -1));
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections(next.sections);
    setTableConfig(normalizeKpiTableConfig(next.tableConfig));
    if (next.simValues && typeof next.simValues === 'object') {
      setSimValues(clone(next.simValues));
    }
    notify('Perubahan draf lokal dikembalikan (Redo).');
  }, [redoStack, sections, tableConfig, simValues, notify]);

  useEffect(() => {
    const onShortcut = (event) => {
      const tag = String(event.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        handleUndo();
      } else if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'y' || (event.shiftKey && event.key.toLowerCase() === 'z'))) {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [handleUndo, handleRedo]);

  const applySectionsMutation = (computeNext) => {
    if (isArchiveReadOnly) return;
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    recordUndoPoint(sections, tableConfig);
    setSections((current) => {
      const rawNext = computeNext(current);
      return remapFormulasOnStructureChange(current, rawNext);
    });
  };

  const handleColumnHeaderChange = (colLetter, rawValue) => {
    if (isArchiveReadOnly) return;
    recordCellEditUndoPoint(`colHeader:${colLetter}`);
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setTableConfig((prev) => ({
      ...normalizeKpiTableConfig(prev),
      columnHeaders: {
        ...normalizeKpiTableConfig(prev).columnHeaders,
        [colLetter]: rawValue,
      },
    }));
  };

  const resetColumnHeaders = () => {
    if (isArchiveReadOnly) return;
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    recordUndoPoint(sections, tableConfig);
    setTableConfig((prev) => ({
      ...normalizeKpiTableConfig(prev),
      columnHeaders: { ...DEFAULT_KPI_COLUMN_HEADERS },
    }));
    notify('Nama judul kolom A s.d. K dikembalikan ke standar default.');
  };

  const hasCustomColumnHeaders = useMemo(
    () => KPI_COLUMN_LETTERS.some(
      (letter) => String(tableConfig?.columnHeaders?.[letter] || '').trim() !== DEFAULT_KPI_COLUMN_HEADERS[letter],
    ),
    [tableConfig],
  );

  const effectivePickMode = Boolean((pickMode || stickyPickMode) && formulaEditable);

  const activeSelectionBox = useMemo(() => {
    if (!selectedCell) return null;
    const start = selectedCell;
    const end = rangeEndCell && rangeEndCell.si === start.si ? rangeEndCell : start;
    const minItemIdx = Math.min(start.ii, end.ii);
    const maxItemIdx = Math.max(start.ii, end.ii);
    const c1 = KPI_COLUMN_LETTERS.indexOf(start.col);
    const c2 = KPI_COLUMN_LETTERS.indexOf(end.col);
    if (c1 < 0 || c2 < 0) return null;
    const minColIdx = Math.min(c1, c2);
    const maxColIdx = Math.max(c1, c2);
    const cols = KPI_COLUMN_LETTERS.slice(minColIdx, maxColIdx + 1);
    const mergeableCols = cols.filter((c) => MERGEABLE_VERTICAL_COLS.includes(c));
    return {
      si: start.si,
      minItemIdx,
      maxItemIdx,
      minColIdx,
      maxColIdx,
      cols,
      mergeableCols,
      rowSpanItems: maxItemIdx - minItemIdx + 1,
    };
  }, [selectedCell, rangeEndCell]);

  const selectGridCell = (si, ii, col, itemId, excelRowNum, event = null) => {
    if (effectivePickMode) return;
    if (suppressNextClickRef.current) return;
    setSelectedId(itemId);
    setActiveCellCoord(`${col}${excelRowNum}`);
    const cellPoint = { si, ii, col, itemId, excelRowNum };
    if ((event?.shiftKey || rangeSelectMode) && selectedCell && selectedCell.si === si) {
      setRangeEndCell(cellPoint);
      if (rangeSelectMode) setRangeSelectMode(false);
    } else {
      setSelectedCell(cellPoint);
      setRangeEndCell(null);
    }
  };

  const handleCellMouseDown = (si, ii, col, itemId, excelRowNum, event) => {
    if (effectivePickMode || event.button !== 0) return;
    if (event.target?.closest?.('button, select, [role="dialog"], [role="menu"]')) return;
    if (event.shiftKey || rangeSelectMode) return;
    dragAnchorRef.current = { si, ii, col, itemId, excelRowNum };
    isDraggingRangeRef.current = false;
  };

  const handleCellMouseEnter = (si, ii, col, itemId, excelRowNum) => {
    if (effectivePickMode) return;
    const anchor = dragAnchorRef.current;
    if (!anchor || anchor.si !== si) return;
    if (anchor.ii === ii && anchor.col === col) return;
    if (!isDraggingRangeRef.current) {
      isDraggingRangeRef.current = true;
      setIsDraggingGrid(true);
      setSelectedId(anchor.itemId);
      setSelectedCell(anchor);
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch {
        // Abaikan
      }
    }
    setActiveCellCoord(`${col}${excelRowNum}`);
    setRangeEndCell({ si, ii, col, itemId, excelRowNum });
  };

  const gridCellHandlers = (si, ii, col, itemId, excelRowNum) => (effectivePickMode ? {} : {
    onMouseDown: (ev) => handleCellMouseDown(si, ii, col, itemId, excelRowNum, ev),
    onMouseEnter: () => handleCellMouseEnter(si, ii, col, itemId, excelRowNum),
    onClick: (ev) => selectGridCell(si, ii, col, itemId, excelRowNum, ev),
  });

  const isCellInSelectionRange = (si, ii, col) => {
    if (!activeSelectionBox || activeSelectionBox.si !== si) return false;
    const colIdx = KPI_COLUMN_LETTERS.indexOf(col);
    return ii >= activeSelectionBox.minItemIdx
      && ii <= activeSelectionBox.maxItemIdx
      && colIdx >= activeSelectionBox.minColIdx
      && colIdx <= activeSelectionBox.maxColIdx;
  };

  const horizontalRangeOverlapsCols = (hm, colSet) => {
    const c1 = KPI_COLUMN_LETTERS.indexOf(String(hm?.startCol || '').toUpperCase());
    const c2 = KPI_COLUMN_LETTERS.indexOf(String(hm?.endCol || '').toUpperCase());
    if (c1 < 0 || c2 < 0) return false;
    for (let idx = Math.min(c1, c2); idx <= Math.max(c1, c2); idx += 1) {
      if (colSet.has(KPI_COLUMN_LETTERS[idx])) return true;
    }
    return false;
  };

  const mergeSelectedRange = () => {
    if (!activeSelectionBox) {
      notify('Pilih minimal 2 sel bersebelahan terlebih dahulu (klik & seret / drag mouse, tahan Shift+Klik, atau klik tombol Pilih Rentang) untuk Merge Vertikal maupun Merge Horizontal.');
      return;
    }
    const { si, minItemIdx, maxItemIdx, minColIdx, maxColIdx, cols, mergeableCols } = activeSelectionBox;
    const hasHorizontalSpan = maxColIdx > minColIdx;
    const hasVerticalSpan = maxItemIdx > minItemIdx;

    if (!hasHorizontalSpan && !hasVerticalSpan) {
      notify('Pilih minimal 2 sel bersebelahan terlebih dahulu (seret / drag mouse antar sel, tahan Shift+Klik, atau aktifkan Pilih Rentang) untuk Merge Vertikal antar baris maupun Merge Horizontal antar kolom (blok A-C atau F-K).');
      return;
    }

    if (hasHorizontalSpan) {
      const hBlock = getHorizontalMergeBlockForCols(cols);
      if (!hBlock) {
        notify('Kolom D (Rumusan Isian) dan E (Isian Simulasi) tidak dapat digabung secara horizontal agar sel input rumus tetap 100% akurat. Pilih rentang pada blok kiri (A-C) atau blok kanan (F-K) untuk Merge Horizontal.');
        return;
      }
      const targetColSet = new Set(hBlock.cols);
      editItems(
        si,
        (items) => items.map((entry, idx) => {
          if (idx < minItemIdx || idx > maxItemIdx) return entry;
          const keptHorizontal = (Array.isArray(entry.horizontalMerges) ? entry.horizontalMerges : [])
            .filter((hm) => !horizontalRangeOverlapsCols(hm, targetColSet));
          if (idx === minItemIdx) {
            const nextUpSet = new Set(Array.isArray(entry.mergedUpCols) ? entry.mergedUpCols : []);
            if (entry.hideExcelNo) nextUpSet.add('A');
            if (entry.hideIndikatorCell) nextUpSet.add('B');
            hBlock.cols.forEach((c) => nextUpSet.delete(c));
            return {
              ...entry,
              mergedUpCols: [...nextUpSet],
              hideExcelNo: nextUpSet.has('A'),
              hideIndikatorCell: nextUpSet.has('B'),
              horizontalMerges: normalizeItemHorizontalMerges([
                ...keptHorizontal,
                { startCol: hBlock.startCol, endCol: hBlock.endCol },
              ]),
            };
          }
          const nextUpSet = new Set(Array.isArray(entry.mergedUpCols) ? entry.mergedUpCols : []);
          if (entry.hideExcelNo) nextUpSet.add('A');
          if (entry.hideIndikatorCell) nextUpSet.add('B');
          hBlock.cols.forEach((c) => nextUpSet.add(c));
          return {
            ...entry,
            mergedUpCols: [...nextUpSet],
            hideExcelNo: nextUpSet.has('A'),
            hideIndikatorCell: nextUpSet.has('B'),
            horizontalMerges: keptHorizontal,
          };
        }),
        hasVerticalSpan
          ? `Merge Cell (Vertikal & Horizontal) diterapkan pada kolom ${hBlock.startCol}:${hBlock.endCol} baris indikator ${minItemIdx + 1} s.d. ${maxItemIdx + 1} di Perspektif ${normalized[si]?.code}.`
          : `Merge Horizontal diterapkan pada kolom ${hBlock.startCol}:${hBlock.endCol} baris ${normalized[si]?.code}.${normalized[si]?.items?.[minItemIdx]?.no || minItemIdx + 1}. Rumus dan perhitungan skor tetap akurat.`,
      );
      return;
    }

    if (mergeableCols.length === 0) {
      notify('Kolom D (Rumusan Isian) dan E (Isian Angka) tetap terpisah per baris agar perhitungan rumus 100% akurat. Pilih kolom A, B, C, F, G, H, I, J, atau K untuk Merge Cell.');
      return;
    }
    const colSet = new Set(mergeableCols);
    editItems(
      si,
      (items) => items.map((entry, idx) => {
        if (idx <= minItemIdx || idx > maxItemIdx) return entry;
        const nextSet = new Set(Array.isArray(entry.mergedUpCols) ? entry.mergedUpCols : []);
        if (entry.hideExcelNo) nextSet.add('A');
        if (entry.hideIndikatorCell) nextSet.add('B');
        mergeableCols.forEach((c) => nextSet.add(c));
        const keptHorizontal = (Array.isArray(entry.horizontalMerges) ? entry.horizontalMerges : [])
          .filter((hm) => !horizontalRangeOverlapsCols(hm, colSet));
        return {
          ...entry,
          mergedUpCols: [...nextSet],
          hideExcelNo: nextSet.has('A'),
          hideIndikatorCell: nextSet.has('B'),
          horizontalMerges: keptHorizontal,
        };
      }),
      `Merge Vertikal diterapkan pada kolom ${mergeableCols.join(', ')} (baris indikator ${minItemIdx + 1} s.d. ${maxItemIdx + 1} di Perspektif ${normalized[si]?.code}).`,
    );
  };

  const unmergeColGroupFromAnchor = (si, anchorIdx, colLetter) => {
    const cleanCol = String(colLetter || '').toUpperCase();
    editItems(
      si,
      (items) => {
        const next = [...items];
        const anchorEntry = next[anchorIdx];
        const matchedH = (Array.isArray(anchorEntry?.horizontalMerges) ? anchorEntry.horizontalMerges : [])
          .find((hm) => {
            const c1 = KPI_COLUMN_LETTERS.indexOf(hm.startCol);
            const c2 = KPI_COLUMN_LETTERS.indexOf(hm.endCol);
            const cTarget = KPI_COLUMN_LETTERS.indexOf(cleanCol);
            return c1 >= 0 && c2 >= c1 && cTarget >= c1 && cTarget <= c2;
          });
        const colsToClear = matchedH
          ? KPI_COLUMN_LETTERS.slice(
              KPI_COLUMN_LETTERS.indexOf(matchedH.startCol),
              KPI_COLUMN_LETTERS.indexOf(matchedH.endCol) + 1,
            )
          : [cleanCol];
        const colSet = new Set(colsToClear);
        const removeCols = (entry) => {
          const nextSet = new Set(Array.isArray(entry.mergedUpCols) ? entry.mergedUpCols : []);
          if (entry.hideExcelNo) nextSet.add('A');
          if (entry.hideIndikatorCell) nextSet.add('B');
          colsToClear.forEach((c) => nextSet.delete(c));
          const keptH = (Array.isArray(entry.horizontalMerges) ? entry.horizontalMerges : [])
            .filter((hm) => !horizontalRangeOverlapsCols(hm, colSet));
          return {
            ...entry,
            mergedUpCols: [...nextSet],
            hideExcelNo: nextSet.has('A'),
            hideIndikatorCell: nextSet.has('B'),
            horizontalMerges: keptH,
          };
        };
        next[anchorIdx] = removeCols(next[anchorIdx]);
        for (let j = anchorIdx + 1; j < next.length; j += 1) {
          const hasMerge = colsToClear.some((c) => (
            (Array.isArray(next[j].mergedUpCols) && next[j].mergedUpCols.includes(c))
            || (c === 'A' && next[j].hideExcelNo)
            || (c === 'B' && next[j].hideIndikatorCell)
          ));
          if (!hasMerge) break;
          next[j] = removeCols(next[j]);
        }
        return next;
      },
      `Merge Cell kolom ${cleanCol} mulai baris ${normalized[si]?.code}.${normalized[si]?.items?.[anchorIdx]?.no || anchorIdx + 1} dibatalkan (Unmerge).`,
    );
  };

  const unmergeSelectedRange = () => {
    if (!activeSelectionBox) {
      if (selected && selectedSectionIndex >= 0 && selectedItemIndex >= 0) {
        unmergeRowCells(selectedSectionIndex, selectedItemIndex, selected);
        return;
      }
      notify('Pilih sel yang sedang tergabung (merged) terlebih dahulu untuk membatalkan Merge Cell.');
      return;
    }
    const { si, minItemIdx, maxItemIdx, mergeableCols } = activeSelectionBox;
    const colsToClear = mergeableCols.length > 0 ? mergeableCols : [...MERGEABLE_VERTICAL_COLS];
    const colSet = new Set(colsToClear);
    editItems(
      si,
      (items) => {
        const next = [...items];
        const clearCols = (entry) => {
          const nextSet = new Set(Array.isArray(entry.mergedUpCols) ? entry.mergedUpCols : []);
          if (entry.hideExcelNo) nextSet.add('A');
          if (entry.hideIndikatorCell) nextSet.add('B');
          colsToClear.forEach((c) => nextSet.delete(c));
          const keptH = (Array.isArray(entry.horizontalMerges) ? entry.horizontalMerges : [])
            .filter((hm) => !horizontalRangeOverlapsCols(hm, colSet));
          return {
            ...entry,
            mergedUpCols: [...nextSet],
            hideExcelNo: nextSet.has('A'),
            hideIndikatorCell: nextSet.has('B'),
            horizontalMerges: keptH,
          };
        };
        for (let i = minItemIdx; i <= maxItemIdx; i += 1) {
          if (next[i]) next[i] = clearCols(next[i]);
        }
        for (let j = maxItemIdx + 1; j < next.length; j += 1) {
          const entry = next[j];
          const hasAny = colsToClear.some((c) => (Array.isArray(entry.mergedUpCols) && entry.mergedUpCols.includes(c))
            || (c === 'A' && entry.hideExcelNo)
            || (c === 'B' && entry.hideIndikatorCell));
          if (!hasAny) break;
          next[j] = clearCols(entry);
        }
        return next;
      },
      `Batal Merge Cell (Unmerge) diterapkan pada kolom ${colsToClear.join(', ')} di Perspektif ${normalized[si]?.code}.`,
    );
  };

  const moveSectionOrder = (si, direction) => {
    const target = si + direction;
    if (target < 0 || target >= normalized.length) return;
    applySectionsMutation((current) => move(current, si, direction));
    notify(`Perspektif ${normalized[si]?.code} dipindahkan ${direction < 0 ? 'ke atas' : 'ke bawah'} (koordinat rumus disesuaikan otomatis).`);
  };

  const insertSectionAfter = (si) => {
    applySectionsMutation((current) => {
      let number = current.length;
      let code;
      do { code = letters(number++).toUpperCase(); } while (current.some((section) => section.code === code));
      const newSec = { code, title: `Perspektif Baru ${code}`, totalWeight: 0, isPenaltySection: false, items: [blankItem(code, 1)] };
      const next = [...current];
      next.splice(si + 1, 0, newSec);
      return next;
    });
    notify('Perspektif baru disisipkan dan koordinat rumus diperbarui otomatis.');
  };

  const duplicateSection = (si) => {
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    recordUndoPoint(sections, tableConfig);
    setSections((current) => {
      const src = current[si];
      if (!src) return current;
      let number = current.length;
      let code;
      do { code = letters(number++).toUpperCase(); } while (current.some((section) => section.code === code));
      const duplicatePairs = [];
      const copySec = {
        ...clone(src),
        code,
        title: `${src.title} (Salinan)`,
        items: (src.items || []).map((it) => {
          const newItemId = createId(code);
          const subKeyPairs = [];
          const nextSubrows = (it.subrows || []).map((sr) => {
            const newSubKey = createId('input');
            subKeyPairs.push([sr.key, newSubKey]);
            return { ...clone(sr), key: newSubKey };
          });
          duplicatePairs.push({ sourceItemId: it.id, targetItemId: newItemId, subKeyPairs });
          return {
            ...clone(it),
            id: newItemId,
            subrows: nextSubrows,
          };
        }),
      };
      const next = [...current];
      next.splice(si + 1, 0, copySec);
      const structureRemapped = remapFormulasOnStructureChange(current, next);
      return remapDuplicatedFormulaExpr(current, structureRemapped, duplicatePairs);
    });
    notify(`Perspektif ${normalized[si]?.code} berhasil diduplikasi beserta penyesuaian koordinat rumusnya.`);
  };

  const moveItemToSection = (fromSi, ii, toSi) => {
    const targetSi = Number(toSi);
    if (!Number.isInteger(targetSi) || targetSi === fromSi || targetSi < 0 || targetSi >= normalized.length) return;
    const movedItem = normalized[fromSi]?.items?.[ii];
    if (!movedItem) return;
    applySectionsMutation((current) => {
      const copy = clone(current);
      const [extracted] = copy[fromSi].items.splice(ii, 1);
      if (!extracted) return current;
      extracted.hideExcelNo = false;
      extracted.hideIndikatorCell = false;
      extracted.mergedUpCols = [];
      const nextNo = String(nextNumber(copy[targetSi].items));
      extracted.no = nextNo;
      extracted.excelNo = nextNo;
      copy[fromSi].items = renumberSectionItems(copy[fromSi].items);
      copy[targetSi].items.push(extracted);
      copy[targetSi].items = renumberSectionItems(copy[targetSi].items);
      return copy;
    });
    notify(`Indikator "${movedItem.indikator}" dipindahkan ke Perspektif ${normalized[targetSi]?.code} (koordinat rumus otomatis diperbarui).`);
  };

  const openNewPeriodModal = () => {
    const existingYears = periodsList
      .map((p) => Number(String(p.year || p.id || '').match(/\b(20\d{2})\b/)?.[1] || 0))
      .filter((y) => y >= 2020);
    const nextYear = Math.max(2026, ...existingYears) + 1;
    setNewPeriodModal({
      period: String(nextYear),
      label: `Tahun Akademik ${nextYear - 1}/${nextYear}`,
      sourceMode: 'clone',
      sourcePeriod: periodString || '2026',
      openImmediately: false,
    });
  };

  const handleCreateNewPeriod = async () => {
    if (!newPeriodModal || sendingRef.current) return;
    const cleanPeriod = String(newPeriodModal.period || '').trim();
    const cleanLabel = String(newPeriodModal.label || '').trim() || `Periode Evaluasi KPI ${cleanPeriod}`;
    if (!cleanPeriod) {
      notify('Isi tahun atau kode periode baru terlebih dahulu (contoh: 2027).');
      return;
    }
    let starterSections;
    let starterTableConfig = normalizeKpiTableConfig(null);
    if (newPeriodModal.sourceMode === 'blank') {
      const blankStruct = buildBlankKpiTableStructure();
      starterSections = migrate(clone(blankStruct.sections));
      starterTableConfig = normalizeKpiTableConfig(blankStruct.tableConfig);
    } else if (newPeriodModal.sourceMode === 'default') {
      starterSections = migrate(clone(KPI_SECTIONS_CONFIG));
    } else {
      const srcForm = getFormForPeriod(newPeriodModal.sourcePeriod, undefined, { fallbackToLatest: false });
      const srcPeriodMeta = periodsList.find(
        (p) => String(p.id || '') === String(newPeriodModal.sourcePeriod || '')
          || String(p.year || '') === String(newPeriodModal.sourcePeriod || ''),
      );
      const useDefaultFallback = !srcForm?.sections?.length
        && (
          srcPeriodMeta?.tableTemplate === 'default'
          || String(newPeriodModal.sourcePeriod || '').includes('2026')
          || String(newPeriodModal.sourcePeriod || '').includes('2025')
        );
      starterSections = migrate(clone(
        srcForm?.sections?.length
          ? srcForm.sections
          : (useDefaultFallback ? KPI_SECTIONS_CONFIG : normalized),
      ));
      starterTableConfig = normalizeKpiTableConfig(srcForm?.tableConfig || tableConfig);
    }

    // Simpan draft periode lama sebelum pindah ke periode baru agar edit belum tersimpan tidak hilang
    try {
      writePeriodDraftPayload(periodString, normalized, tableConfig, simValues);
    } catch {
      // Abaikan kuota
    }

    sendingRef.current = true;
    setSending(true);
    const snapshot = captureWorkflowMutationSnapshot();
    try {
      const resolvedTemplateFlag = newPeriodModal.sourceMode === 'blank' ? 'blank' : 'default';
      syncPeriodMasterTable(starterSections, {
        period: cleanPeriod,
        periodId: cleanPeriod,
        periodLabel: cleanLabel,
        actor: currentUser,
        openPeriod: Boolean(newPeriodModal.openImmediately),
        lockPreviousPeriods: Boolean(newPeriodModal.openImmediately),
        tableConfig: starterTableConfig,
        tableTemplate: resolvedTemplateFlag,
        skipNotification: !newPeriodModal.openImmediately,
        allowIncompleteDraft: !newPeriodModal.openImmediately,
        note: `Pembuatan periode baru ${cleanLabel} (${newPeriodModal.sourceMode === 'blank' ? 'Tabel Kustom Kosong' : newPeriodModal.sourceMode === 'default' ? 'Templat Standar' : `Salin dari ${newPeriodModal.sourcePeriod}`})`,
      });
      if (getAccessToken()) {
        const pushRes = await flushPendingStorePushNow();
        if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
          if (pushRes.outcome !== 'conflict') {
            restoreWorkflowMutationSnapshot(snapshot);
          }
          setPeriodsList(listKpiPeriodsWithStatus());
          setHistory(readKpiHistory());
          notify(`Gagal menyimpan periode baru ke server pusat: ${pushRes.error || 'Silakan coba kembali.'}`);
          return;
        }
      }
      hasUserEditedRef.current = false;
      setHasUnsavedChanges(false);
      setPeriodString(cleanPeriod);
      setSections(starterSections);
      setTableConfig(starterTableConfig);
      writePeriodDraftPayload(cleanPeriod, starterSections, starterTableConfig, {});
      setSimValues({});
      setSelectedId(null);
      setSelectedCell(null);
      setRangeEndCell(null);
      clearLocalUndoHistory();
      const updatedPeriods = listKpiPeriodsWithStatus();
      setPeriodsList(updatedPeriods);
      const openedNow = Boolean(newPeriodModal.openImmediately);
      setSyncOpenPeriod(openedNow);
      setHistory(readKpiHistory());
      setNewPeriodModal(null);
      notify(
        `Periode baru "${cleanLabel}" (${openedNow ? 'Status: AKTIF - Terbuka' : 'Status: DRAFT - Belum Aktif'}) berhasil dibuat dan tersimpan ke server (${starterSections.reduce((a, s) => a + s.items.length, 0)} indikator). Data periode sebelumnya tetap utuh 100%.`,
      );
    } catch (err) {
      cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
      restoreWorkflowMutationSnapshot(snapshot);
      setPeriodsList(listKpiPeriodsWithStatus());
      notify(err?.message || 'Gagal membuat periode baru.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const updateSection = (si, patch) => {
    if (isArchiveReadOnly) return;
    const fieldKey = Object.keys(patch || {}).sort().join(',');
    recordCellEditUndoPoint(`sec:${si}:${fieldKey}`);
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections((current) => current.map((section, index) => (
      index === si ? { ...section, ...patch } : section
    )));
  };
  const editItems = (si, transform, immediateSyncNote = '') => {
    if (isArchiveReadOnly) return;
    applySectionsMutation((current) => current.map((section, index) => (
      index === si ? { ...section, items: transform(section.items, section) } : section
    )));
    if (immediateSyncNote) {
      window.queueMicrotask(() => notify(immediateSyncNote));
    }
  };
  const updateItem = (si, ii, patch) => {
    if (isArchiveReadOnly) return;
    const fieldKey = Object.keys(patch || {}).sort().join(',');
    recordCellEditUndoPoint(`item:${si}:${ii}:${fieldKey}`);
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections((current) => current.map((section, sIdx) => (
      sIdx === si
        ? { ...section, items: section.items.map((item, iIdx) => (iIdx === ii ? { ...item, ...patch } : item)) }
        : section
    )));
  };
  const patchItemById = (id, patch) => {
    if (isArchiveReadOnly) return;
    const fieldKey = Object.keys(patch || {}).sort().join(',');
    recordCellEditUndoPoint(`itemId:${id}:${fieldKey}`);
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections((current) => current.map((section) => ({
      ...section,
      items: section.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    })));
  };
  const editSubs = (si, ii, transform) => editItems(si, (items) => items.map((item, index) => (
    index === ii ? { ...item, subrows: transform(item.subrows) } : item
  )));
  const updateSubInline = (si, ii, subi, patch) => {
    if (isArchiveReadOnly) return;
    const fieldKey = Object.keys(patch || {}).sort().join(',');
    recordCellEditUndoPoint(`sub:${si}:${ii}:${subi}:${fieldKey}`);
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    setSections((current) => current.map((section, sIdx) => (
      sIdx === si
        ? {
            ...section,
            items: section.items.map((item, iIdx) => (
              iIdx === ii
                ? { ...item, subrows: item.subrows.map((entry, idx) => (idx === subi ? { ...entry, ...patch } : entry)) }
                : item
            )),
          }
        : section
    )));
  };

  const setItemPrimaryPic = (item, rawPrimaryCode) => {
    const nextPrimary = normalizePicCode(rawPrimaryCode);
    const currentRoles = resolveItemPicRoles(item);
    const nextCoPics = currentRoles.coPics.filter((c) => c.toLowerCase() !== nextPrimary.toLowerCase());
    const nextPics = nextPrimary ? [nextPrimary, ...nextCoPics] : [...nextCoPics];
    patchItemById(item.id, {
      primaryPic: nextPrimary,
      coPics: nextPrimary ? nextCoPics : nextCoPics.slice(1),
      pics: nextPics,
      picDisplay: nextPics.join(', '),
      picClearedByAdmin: nextPics.length === 0,
    });
  };

  const toggleItemCoPic = (item, rawCode) => {
    const code = normalizePicCode(rawCode);
    if (!code) return;
    const currentRoles = resolveItemPicRoles(item);
    if (!currentRoles.primaryPic) {
      patchItemById(item.id, {
        primaryPic: code,
        coPics: [],
        pics: [code],
        picDisplay: code,
        picClearedByAdmin: false,
      });
      return;
    }
    if (currentRoles.primaryPic.toLowerCase() === code.toLowerCase()) {
      notify('PIC Utama dilindungi pada daftar Co-PIC. Gunakan pilihan "1. PIC Utama" untuk mengganti unit penanggung jawab utama.');
      return;
    }
    const exists = currentRoles.coPics.some((c) => c.toLowerCase() === code.toLowerCase());
    const nextCoPics = exists
      ? currentRoles.coPics.filter((c) => c.toLowerCase() !== code.toLowerCase())
      : [...currentRoles.coPics, code];
    const nextPics = [currentRoles.primaryPic, ...nextCoPics];
    patchItemById(item.id, {
      primaryPic: currentRoles.primaryPic,
      coPics: nextCoPics,
      pics: nextPics,
      picDisplay: nextPics.join(', '),
      picClearedByAdmin: false,
    });
  };

  const insertRow = (si, ii, duplicate = false, position = 'below') => {
    let addedId = null;
    const secCode = normalized[si]?.code || 'A';
    hasUserEditedRef.current = true;
    setHasUnsavedChanges(true);
    recordUndoPoint(sections, tableConfig);
    setSections((current) => {
      const duplicatePairs = [];
      const rawNext = current.map((section, index) => {
        if (index !== si) return section;
        const items = section.items;
        const no = String(nextNumber(items));
        let item;
        if (duplicate && items[ii]) {
          const srcItem = items[ii];
          const newItemId = createId(section.code);
          const subKeyPairs = [];
          const nextSubrows = srcItem.subrows.map((sub) => {
            const newSubKey = createId('input');
            subKeyPairs.push([sub.key, newSubKey]);
            return { ...sub, key: newSubKey };
          });
          duplicatePairs.push({ sourceItemId: srcItem.id, targetItemId: newItemId, subKeyPairs });
          item = {
            ...clone(srcItem),
            id: newItemId,
            no,
            excelNo: no,
            hideExcelNo: false,
            subrows: nextSubrows,
          };
        } else {
          item = blankItem(section.code, no);
        }
        delete item.hideIndikatorCell;
        addedId = item.id;
        const result = [...items];
        const insertAt = position === 'above' ? Math.max(0, ii) : ii + 1;
        result.splice(insertAt, 0, item);
        return { ...section, items: renumberSectionItems(result) };
      });
      const structureRemapped = remapFormulasOnStructureChange(current, rawNext);
      return duplicatePairs.length > 0
        ? remapDuplicatedFormulaExpr(current, structureRemapped, duplicatePairs)
        : structureRemapped;
    });
    window.queueMicrotask(() => notify(
      duplicate
        ? `Baris indikator pada Perspektif ${secCode} berhasil diduplikasi beserta penyesuaian koordinat rumusnya.`
        : `Baris indikator baru (${position === 'above' ? 'sisip di atas' : 'sisip di bawah'}) pada Perspektif ${secCode} berhasil disisipkan dan penomoran diurutkan ulang.`,
    ));
    if (addedId) setSelectedId(addedId);
  };

  const deleteRowAt = (si, ii, itemLabel = '') => {
    const secCode = normalized[si]?.code || 'A';
    const targetItem = normalized[si]?.items?.[ii];
    const rowTitle = targetItem?.indikator ? ` (${targetItem.indikator})` : '';
    setConfirmState({
      title: `Hapus Baris Indikator ${secCode}.${itemLabel || ii + 1}`,
      message: `Hapus baris ${secCode}.${itemLabel || ii + 1}${rowTitle}?${liveSync ? ' Karena Live Sync aktif, penghapusan ini akan langsung disinkronkan ke formulir seluruh unit kerja.' : ''}`,
      confirmLabel: 'Ya, Hapus Baris',
      danger: true,
      onConfirm: () => {
        editItems(
          si,
          (items) => renumberSectionItems(items.filter((_, index) => index !== ii)),
          `Baris ${secCode}.${itemLabel || ii + 1} dihapus dan penomoran diurutkan ulang.`,
        );
      },
    });
  };

  const toggleMergeNo = (si, ii, item) => {
    if (ii <= 0) {
      notify('Merge sel ke atas hanya dapat dilakukan mulai dari baris ke-2 pada bagian yang sama.');
      return;
    }
    const nextMerged = !item.hideExcelNo;
    editItems(
      si,
      (items) => items.map((entry, idx) => (idx === ii ? { ...entry, hideExcelNo: nextMerged } : entry)),
      nextMerged
        ? `Sel Nomor pada baris ${normalized[si]?.code}.${item.no} digabung (Merge Cell) dengan baris di atasnya.`
        : `Merge Sel Nomor pada baris ${normalized[si]?.code}.${item.no} dibatalkan (Unmerge).`,
    );
  };

  const toggleMergeIndikator = (si, ii, item) => {
    if (ii <= 0) {
      notify('Merge sel ke atas hanya dapat dilakukan mulai dari baris ke-2 pada bagian yang sama.');
      return;
    }
    const nextMerged = !item.hideIndikatorCell;
    editItems(
      si,
      (items) => items.map((entry, idx) => (idx === ii ? { ...entry, hideIndikatorCell: nextMerged } : entry)),
      nextMerged
        ? `Sel Indikator Kinerja pada baris ${normalized[si]?.code}.${item.no} digabung (Merge Cell) dengan baris di atasnya.`
        : `Merge Sel Indikator pada baris ${normalized[si]?.code}.${item.no} dibatalkan (Unmerge).`,
    );
  };

  const mergeBothCellsAbove = (si, ii, item) => {
    if (ii <= 0) {
      notify('Merge sel ke atas hanya dapat dilakukan mulai dari baris ke-2 pada bagian yang sama.');
      return;
    }
    editItems(
      si,
      (items) => items.map((entry, idx) => (idx === ii ? { ...entry, hideExcelNo: true, hideIndikatorCell: true } : entry)),
      `Sel Nomor & Indikator pada baris ${normalized[si]?.code}.${item.no} digabung (Merge Cell) dengan baris di atasnya.`,
    );
  };

  const unmergeRowCells = (si, ii, item) => {
    editItems(
      si,
      (items) => items.map((entry, idx) => (idx === ii
        ? { ...entry, hideExcelNo: false, hideIndikatorCell: false, mergedUpCols: [], horizontalMerges: [] }
        : entry)),
      `Sel pada baris ${normalized[si]?.code}.${item.no} dipisahkan kembali (Unmerge Cell).`,
    );
  };

  const unmergeNoGroupFromAnchor = (si, anchorIdx) => {
    editItems(
      si,
      (items) => {
        const next = [...items];
        for (let j = anchorIdx + 1; j < next.length; j += 1) {
          if (!next[j].hideExcelNo) break;
          next[j] = { ...next[j], hideExcelNo: false };
        }
        return next;
      },
      `Merge Sel Nomor mulai baris ${normalized[si]?.code}.${normalized[si]?.items?.[anchorIdx]?.no || anchorIdx + 1} dibatalkan (Unmerge).`,
    );
  };

  const unmergeIndikatorGroupFromAnchor = (si, anchorIdx) => {
    editItems(
      si,
      (items) => {
        const next = [...items];
        for (let j = anchorIdx + 1; j < next.length; j += 1) {
          if (!next[j].hideIndikatorCell) break;
          next[j] = { ...next[j], hideIndikatorCell: false };
        }
        return next;
      },
      `Merge Sel Indikator mulai baris ${normalized[si]?.code}.${normalized[si]?.items?.[anchorIdx]?.no || anchorIdx + 1} dibatalkan (Unmerge).`,
    );
  };

  const performLoadPeriodStructure = (clean, { skipSaveCurrentDraft = false } = {}) => {
    // Simpan draft periode sebelumnya secara langsung sebelum pindah kecuali pengguna memilih Buang Perubahan atau sedang di arsip kosong
    if (!skipSaveCurrentDraft && !missingArchivedTable && normalized.length > 0) {
      try {
        if (periodString && String(periodString).trim()) {
          writePeriodDraftPayload(periodString, normalized, tableConfig, simValues);
        }
      } catch {
        // Abaikan kuota penyimpanan
      }
    }
    hasUserEditedRef.current = false;
    setPeriodString(clean);
    setSelectedCell(null);
    setRangeEndCell(null);
    clearLocalUndoHistory();
    const matchedPeriodMeta = periodsList.find(
      (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
    );
    setSyncOpenPeriod(Boolean(matchedPeriodMeta?.isOpenForInput));
    const displayLabel = matchedPeriodMeta ? formatPeriodDisplayName(matchedPeriodMeta) : clean;
    const periodForm = getFormForPeriod(clean, undefined, { fallbackToLatest: false });
    const periodDraft = readPeriodDraftPayload(clean);
    const isArchivedNoForm = Boolean(matchedPeriodMeta?.status === 'Archived' && !periodForm?.sections?.length);
    if (isArchivedNoForm) {
      removePeriodDraftPayload(clean);
      setMissingArchivedTable(true);
      setSections([]);
      setTableConfig(normalizeKpiTableConfig(null));
      setSimValues({});
      setSelectedId(null);
      setHasUnsavedChanges(false);
      notify(`Arsip periode ${displayLabel} tidak memiliki struktur tabel KPI tersimpan. Sistem tidak menampilkan struktur periode berjalan.`);
      return;
    }
    setMissingArchivedTable(false);
    const restoredSimValues = periodDraft?.simValues && typeof periodDraft.simValues === 'object'
      ? { ...periodDraft.simValues }
      : {};
    setSimValues(restoredSimValues);
    const draftMs = Date.parse(periodDraft?.savedAt || '') || 0;
    const formMs = Date.parse(periodForm?.syncedAt || periodForm?.updatedAt || periodForm?.sentAt || '') || 0;
    const migratedFormSections = periodForm?.sections?.length ? migrate(clone(periodForm.sections)) : null;
    const migratedDraftSections = periodDraft?.sections?.length ? migrate(clone(periodDraft.sections)) : null;
    const draftIsNewerAndDifferent = Boolean(
      migratedDraftSections
      && migratedFormSections
      && draftMs > formMs
      && (
        JSON.stringify(migratedDraftSections) !== JSON.stringify(migratedFormSections)
        || JSON.stringify(normalizeKpiTableConfig(periodDraft?.tableConfig)) !== JSON.stringify(normalizeKpiTableConfig(periodForm?.tableConfig))
      ),
    );
    if (draftIsNewerAndDifferent) {
      setSections(migratedDraftSections);
      setTableConfig(normalizeKpiTableConfig(periodDraft.tableConfig || periodForm?.tableConfig || null));
      setHasUnsavedChanges(true);
      notify(`Draft rancangan lokal terbaru untuk periode ${displayLabel} dipulihkan (belum disinkronkan ke server). Tekan "Sinkronkan Master Tabel" atau "Buka & Kirim" untuk menyimpan ke server.`);
    } else if (migratedFormSections) {
      setSections(migratedFormSections);
      setTableConfig(normalizeKpiTableConfig(periodForm.tableConfig || periodDraft?.tableConfig || null));
      setHasUnsavedChanges(false);
      notify(`Struktur master tabel periode ${displayLabel} (${migratedFormSections.reduce((acc, s) => acc + s.items.length, 0)} baris) dimuat ke editor.`);
    } else if (migratedDraftSections) {
      setSections(migratedDraftSections);
      setTableConfig(normalizeKpiTableConfig(periodDraft.tableConfig || null));
      setHasUnsavedChanges(true);
      notify(`Draft rancangan tabel periode ${displayLabel} dimuat ke editor.`);
    } else if (matchedPeriodMeta?.tableTemplate === 'default') {
      const defaultInit = migrate(clone(KPI_SECTIONS_CONFIG));
      setSections(defaultInit);
      setTableConfig(normalizeKpiTableConfig(null));
      setHasUnsavedChanges(true);
      notify(`Periode baru ${displayLabel} dimuat dengan Template Default (${defaultInit.reduce((acc, s) => acc + s.items.length, 0)} indikator). Tekan "Sinkronkan Master Tabel" atau "Buka & Kirim" setelah selesai.`);
    } else if (matchedPeriodMeta?.tableTemplate === 'blank' || matchedPeriodMeta?.status === 'Draft') {
      const blankInit = buildBlankKpiTableStructure();
      setSections(blankInit.sections);
      setTableConfig(blankInit.tableConfig);
      setHasUnsavedChanges(true);
      notify(`Periode baru ${displayLabel} dibuka dengan tabel kosong siap susun (1 perspektif, 1 indikator). Tekan "Sinkronkan Master Tabel" atau "Buka & Kirim" setelah selesai.`);
    } else {
      setMissingArchivedTable(true);
      setSections([]);
      setTableConfig(normalizeKpiTableConfig(null));
      setSimValues({});
      setSelectedId(null);
      setHasUnsavedChanges(false);
      notify(`Periode ${displayLabel} belum memiliki tabel tersendiri. Buat tabel baru atau gunakan tombol "+ Periode / Tahun Baru".`);
    }
  };

  const handleLoadPeriodStructure = (targetPeriod) => {
    const clean = String(targetPeriod || periodString || '').trim();
    if (!clean) return;
    if (clean === String(periodString || '').trim()) {
      performLoadPeriodStructure(clean);
      return;
    }
    if (hasUnsavedChanges) {
      const targetMeta = periodsList.find(
        (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
      );
      const targetDisplay = targetMeta ? formatPeriodDisplayName(targetMeta) : clean;
      setConfirmState({
        title: `Perubahan Belum Disinkronkan (${selectedPeriodDisplayName})`,
        message: [
          `Anda memiliki perubahan struktur tabel pada periode ${selectedPeriodDisplayName} yang belum disinkronkan ke server pusat.`,
          '',
          `Pilih "Simpan Draft Lokal & Pindah" untuk menyimpan sementara rancangan periode ${selectedPeriodDisplayName} agar bisa dilanjutkan lagi nanti, atau "Buang Perubahan & Pindah" untuk menghapus draft lokal yang belum tersinkron.`,
        ].join('\n'),
        confirmLabel: `Simpan Draft Lokal & Pindah ke ${targetDisplay}`,
        secondaryLabel: 'Buang Perubahan & Pindah',
        secondaryDanger: true,
        danger: false,
        onSecondary: () => {
          removePeriodDraftPayload(periodString);
          setHasUnsavedChanges(false);
          performLoadPeriodStructure(clean, { skipSaveCurrentDraft: true });
        },
        onConfirm: () => performLoadPeriodStructure(clean),
      });
      return;
    }
    performLoadPeriodStructure(clean);
  };

  const handlePeriodInputChange = (rawPeriodValue) => {
    if (!missingArchivedTable && normalized.length > 0) {
      try {
        if (periodString && String(periodString).trim()) {
          writePeriodDraftPayload(periodString, normalized, tableConfig, simValues);
        }
      } catch {
        // Abaikan kuota
      }
    }
    hasUserEditedRef.current = false;
    setHasUnsavedChanges(false);
    clearLocalUndoHistory();
    setPeriodString(rawPeriodValue);
    const clean = String(rawPeriodValue || '').trim();
    if (!clean) return;
    const matchedMetaForInput = periodsList.find(
      (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
    );
    if (matchedMetaForInput) {
      setSyncOpenPeriod(Boolean(matchedMetaForInput.isOpenForInput));
    }
    const matchedForm = getFormForPeriod(clean, undefined, { fallbackToLatest: false });
    if (matchedForm && doesFormMatchPeriod(matchedForm, clean) && matchedForm.sections?.length) {
      setMissingArchivedTable(false);
      setSections(migrate(clone(matchedForm.sections)));
      setTableConfig(normalizeKpiTableConfig(matchedForm.tableConfig || null));
    } else if (isArchivedPeriodWithoutSavedForm(clean)) {
      setMissingArchivedTable(true);
      setSections([]);
      setTableConfig(normalizeKpiTableConfig(null));
      setSimValues({});
      setSelectedId(null);
    }
  };

  const executeSyncPeriodMaster = async ({ openPeriodOverride = null } = {}) => {
    if (sendingRef.current) return;
    const clean = String(periodString || '').trim();
    if (!clean || hasBlockingError) {
      notify('Perbaiki error validasi wajib dan pastikan tahun periode terisi sebelum menyinkronkan master tabel.');
      setShowPanel(true);
      return;
    }
    const effectiveOpenPeriod = openPeriodOverride !== null ? Boolean(openPeriodOverride) : Boolean(syncOpenPeriod);
    if (openPeriodOverride !== null && effectiveOpenPeriod !== syncOpenPeriod) {
      setSyncOpenPeriod(effectiveOpenPeriod);
    }
    const priorActivePeriods = effectiveOpenPeriod && syncLockPrevious
      ? listKpiPeriodsWithStatus().filter(
        (p) => p.status === 'Active'
          && String(p.id || '') !== String(selectedPeriodMeta?.id || '')
          && String(p.year || '') !== clean,
      )
      : [];
    sendingRef.current = true;
    setSending(true);
    const snapshot = captureWorkflowMutationSnapshot();
    try {
      syncPeriodMasterTable(normalized, {
        period: clean,
        periodId: selectedPeriodMeta?.id || clean,
        periodLabel: selectedPeriodMeta?.label || `Periode Evaluasi KPI ${clean}`,
        actor: currentUser,
        openPeriod: effectiveOpenPeriod,
        lockPreviousPeriods: syncLockPrevious,
        tableConfig,
        note: `Sinkronisasi Master Tabel Periode ${selectedPeriodDisplayName}`,
      });
      if (getAccessToken()) {
        const pushRes = await flushPendingStorePushNow();
        if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
          if (pushRes.outcome !== 'conflict') {
            restoreWorkflowMutationSnapshot(snapshot);
          }
          setPeriodsList(listKpiPeriodsWithStatus());
          setHistory(readKpiHistory());
          notify(`Sinkronisasi gagal disimpan ke server pusat: ${pushRes.error || 'Silakan coba kembali.'}`);
          return;
        }
      }
      hasUserEditedRef.current = false;
      setHasUnsavedChanges(false);
      clearLocalUndoHistory();
      writePeriodDraftPayload(clean, normalized, tableConfig, simValues);
      const latestConfig = readPublishedKpiConfig();
      setHistory(readKpiHistory());
      setPeriodsList(listKpiPeriodsWithStatus());
      const archivedNote = priorActivePeriods.length > 0
        ? ` Periode aktif sebelumnya (${priorActivePeriods.map(formatPeriodDisplayName).join(', ')}) telah diarsipkan secara utuh.`
        : ' Data historis periode sebelumnya tetap tersimpan utuh.';
      const statusSummary = effectiveOpenPeriod
        ? 'Status periode: AKTIF (Terbuka untuk unit).'
        : `Status periode dipertahankan sebagai ${selectedPeriodMeta?.status === 'Archived' ? 'Arsip' : 'Draft (Belum Aktif)'}.`;
      notify(
        `Master Tabel KPI Periode ${selectedPeriodDisplayName} (v${latestConfig?.version || 1}, ${totalRows} baris) berhasil disinkronkan ke server pusat. ${statusSummary}${archivedNote}`,
      );
    } catch (err) {
      cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
      restoreWorkflowMutationSnapshot(snapshot);
      setPeriodsList(listKpiPeriodsWithStatus());
      notify(err?.message || 'Gagal menyinkronkan master tabel periode.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleSyncPeriodMaster = () => {
    if (sendingRef.current || isArchiveReadOnly) return;
    const clean = String(periodString || '').trim();
    if (!clean || hasBlockingError) {
      notify('Perbaiki error validasi wajib dan pastikan tahun periode terisi sebelum menyinkronkan master tabel.');
      setShowPanel(true);
      return;
    }
    const currentPeriods = listKpiPeriodsWithStatus();
    const currentMeta = currentPeriods.find(
      (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
    ) || selectedPeriodMeta;
    const willActivateNonActive = Boolean(syncOpenPeriod) && (!currentMeta || currentMeta.status !== 'Active');
    const activePeriodsToArchive = Boolean(syncOpenPeriod) && Boolean(syncLockPrevious)
      ? currentPeriods.filter(
        (p) => p.status === 'Active'
          && String(p.id || '') !== String(currentMeta?.id || '')
          && String(p.year || '') !== clean,
      )
      : [];
    if (willActivateNonActive || activePeriodsToArchive.length > 0) {
      const targetName = currentMeta ? formatPeriodDisplayName(currentMeta) : selectedPeriodDisplayName;
      const archivedNames = activePeriodsToArchive.map(formatPeriodDisplayName).join(', ');
      const prevStatusLabel = currentMeta?.status === 'Archived' ? 'Arsip' : 'Draft';
      setConfirmState({
        title: `Konfirmasi Aktivasi Periode (${targetName})`,
        message: [
          `Sinkronisasi dengan opsi "Buka periode saat sync" aktif akan mengubah status periode "${targetName}" menjadi AKTIF (Terbuka untuk pengisian seluruh unit kerja).`,
          ...(activePeriodsToArchive.length > 0
            ? ['', `PERHATIAN: Periode aktif saat ini (${archivedNames}) akan otomatis DIARSIPKAN dan DIKUNCI (read-only) agar data historisnya tetap utuh.`]
            : []),
          '',
          `Jika Anda hanya ingin menyimpan rancangan tabel tanpa mengaktifkan periode "${targetName}", pilih "Simpan Struktur Saja (Tetap ${prevStatusLabel})".`,
        ].join('\n'),
        confirmLabel: 'Ya, Aktifkan & Sinkronkan',
        secondaryLabel: `Simpan Struktur Saja (Tetap ${prevStatusLabel})`,
        secondaryDanger: false,
        danger: false,
        onSecondary: () => {
          executeSyncPeriodMaster({ openPeriodOverride: false });
        },
        onConfirm: () => {
          executeSyncPeriodMaster({ openPeriodOverride: true });
        },
      });
      return;
    }
    executeSyncPeriodMaster();
  };

  const addSubIndicator = (si, ii) => {
    const secCode = normalized[si]?.code || 'A';
    editItems(
      si,
      (items, section) => {
        const group = groupNumber(items[ii]) || nextNumber(items);
        const indexes = items.flatMap((item, index) => (groupNumber(item) === group ? [index] : []));
        if (!indexes.includes(ii)) indexes.push(ii);
        indexes.sort((a, b) => a - b);
        const result = items.map((item, index) => {
          const position = indexes.indexOf(index);
          if (position < 0) return item;
          const no = `${group}${letters(position)}`;
          return { ...item, no, excelNo: no, hideExcelNo: false, hideIndikatorCell: false };
        });
        result.splice(Math.max(...indexes) + 1, 0, blankItem(section.code, `${group}${letters(indexes.length)}`));
        return result;
      },
      `Sub-indikator baru pada Perspektif ${secCode} berhasil disinkronkan realtime ke form seluruh unit.`,
    );
  };

  const changeCalcType = (item, calcType) => {
    const meta = excelRowMap.itemRowInfo.get(item.id);
    patchItemById(item.id, {
      calcType,
      formulaExpr: calcType === 'custom'
        ? visibleExpr(item, meta, directory.legacyToExcel)
        : formatPresetExcelFormula(calcType, meta),
    });
  };

  const addSection = () => applySectionsMutation((current) => {
    let number = current.length;
    let code;
    do { code = letters(number++).toUpperCase(); } while (current.some((section) => section.code === code));
    const next = [...current, { code, title: 'Bagian baru', totalWeight: 0, isPenaltySection: false, items: [blankItem(code, 1)] }];
    window.queueMicrotask(() => notify(`Perspektif baru (${code}) ditambahkan${liveSync ? ' dan disinkronkan ke seluruh unit' : ''}.`));
    return next;
  });

  const setFormula = (expr) => selected && patchItemById(selected.id, { calcType: 'custom', formulaExpr: expr });

  const insertToken = (token) => {
    if (!selected || !formulaEditable) return;
    const input = formulaRef.current;
    const current = selectedExpr;
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? current.length;
    setFormula(current.slice(0, start) + token + current.slice(end));
    window.requestAnimationFrame(() => {
      if (!input) return;
      input.focus();
      const caret = start + token.length;
      input.setSelectionRange(caret, caret);
    });
  };

  const pickHandlers = (excelRef) => (effectivePickMode ? {
    onMouseDown: (event) => {
      event.preventDefault();
    },
    onClick: (event) => {
      event.stopPropagation();
      if (event.shiftKey && lastPickedExcelRef && lastPickedExcelRef[0] === excelRef[0] && lastPickedExcelRef !== excelRef) {
        insertToken(`:${excelRef}`);
      } else {
        insertToken(excelRef);
      }
      setLastPickedExcelRef(excelRef);
    },
    title: `Klik untuk menyisipkan sel ${excelRef} ke rumus (Shift+Klik untuk rentang, mis. E3:E8)`,
  } : {});
  const refClass = (excelRef, legacyRef) => [
    effectivePickMode ? 'pickable' : '',
    referencedCells.has(excelRef) || referencedCells.has(legacyRef) ? 'is-ref' : '',
  ].join(' ');

  const handleExportDesignerExcel = async () => {
    const designerRows = [];
    normalized.forEach((sec) => {
      sec.items.forEach((item) => {
        const itemMeta = excelRowMap.itemRowInfo.get(item.id);
        const picMeta = resolveItemPicRoles(item);
        const res = results.get(item.id);
        const realisasiSummary = item.subrows
          .map((sub, idx) => {
            const coord = `E${itemMeta?.subRows?.[idx] ?? ((itemMeta?.startRow || 3) + idx)}`;
            return `[${coord}] ${simValues[sub.key] ?? '-'} (${sub.label})`;
          })
          .join(' | ');
        designerRows.push({
          excelCoord: `E${itemMeta?.startRow || 3}`,
          sectionCode: sec.code,
          sectionTitle: sec.title,
          code: `${sec.code}.${item.no}`,
          indikator: item.indikator,
          primaryPic: picMeta.primaryPic,
          picLabel: picMeta.displayLabel,
          bobot: item.bobot,
          targetNum: item.targetNum,
          targetLabel: `${item.targetDisplay || formatIndonesianNumber(item.targetNum, 2)}${item.satuan && item.satuan !== '-' ? ` ${item.satuan}` : ''}`,
          realisasiSummary,
          ratioPercent: res?.ratioPercent ?? null,
          weightedScore: res?.weightedScore ?? 0,
          note: isDateType(item.calcType)
            ? CALC_TYPES[item.calcType].label
            : `=${stripEq(visibleExpr(item, itemMeta, directory.legacyToExcel))}`,
          evidences: [],
        });
      });
    });

    const fallbackHtmlExcel = () => {
      const escText = (val) => {
        const raw = String(val ?? '');
        const trimmed = raw.trimStart();
        const isSignedNum = /^-?\d+([.,]\d+)?%?$/.test(trimmed);
        const safe = !isSignedNum && /^[=+\-@]/.test(trimmed) ? `'${raw}` : raw;
        return safe.replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
      };
      const escPlain = (val) => String(val ?? '').replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
      let rowsHtml = '';
      normalized.forEach((sec) => {
        rowsHtml += `<tr style="background:#EDF3F6;font-weight:bold;color:#072534;">
          <td style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${escPlain(sec.code)}</td>
          <td colspan="4" style="border:1px solid #CBD5E1;padding:6px;">${escText(sec.title)}</td>
          <td style="border:1px solid #CBD5E1;text-align:right;padding:6px;">${escPlain(sec.totalWeight)}</td>
          <td colspan="5" style="border:1px solid #CBD5E1;padding:6px;">${sec.isPenaltySection ? 'Bagian Penalti' : ''}</td>
        </tr>`;
        sec.items.forEach((item) => {
          const span = item.subrows.length;
          const noSpan = item.excelNoRowSpan || span;
          const indSpan = item.indikatorRowSpan || span;
          const itemMeta = excelRowMap.itemRowInfo.get(item.id);
          const picMeta = resolveItemPicRoles(item);
          const picText = picMeta.primaryPic
            ? (picMeta.coPics.length ? `Utama: ${picMeta.primaryPic} | Co-PIC: ${picMeta.coPics.join(', ')}` : picMeta.primaryPic)
            : (item.picDisplay || '-');
          const res = results.get(item.id);
          const capStr = res?.ratioPercent == null ? '' : `${formatIndonesianNumber(res.ratioPercent, 2)}%`;
          const skorStr = res?.weightedScore == null ? '' : formatIndonesianNumber(res.weightedScore, 2);
          const formulaStr = isDateType(item.calcType)
            ? CALC_TYPES[item.calcType].label
            : `=${stripEq(visibleExpr(item, itemMeta, directory.legacyToExcel))}`;
          item.subrows.forEach((sub, sIdx) => {
            const simVal = simValues[sub.key] ?? '';
            if (sIdx === 0) {
              rowsHtml += `<tr>
                ${!item.hideExcelNo ? `<td rowspan="${noSpan}" style="border:1px solid #CBD5E1;text-align:center;">${escText(item.no)}</td>` : ''}
                ${!item.hideIndikatorCell ? `<td rowspan="${indSpan}" style="border:1px solid #CBD5E1;padding:6px;">${escText(item.indikator)}</td>` : ''}
                <td rowspan="${span}" style="border:1px solid #CBD5E1;padding:6px;">${escText(picText)}</td>
                <td style="border:1px solid #CBD5E1;padding:6px;">${escText(sub.label)}</td>
                <td style="border:1px solid #CBD5E1;text-align:right;padding:6px;">${escText(simVal)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;">${escPlain(item.bobot)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;">${escPlain(item.targetNum)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;text-align:center;padding:6px;">${escText(item.satuan)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;padding:6px;font-family:Consolas,monospace;mso-number-format:'\\@';">${escPlain(formulaStr)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;">${escPlain(capStr)}</td>
                <td rowspan="${span}" style="border:1px solid #CBD5E1;text-align:right;padding:6px;font-weight:bold;">${escPlain(skorStr)}</td>
              </tr>`;
            } else {
              rowsHtml += `<tr>
                <td style="border:1px solid #CBD5E1;padding:6px;">${escText(sub.label)}</td>
                <td style="border:1px solid #CBD5E1;text-align:right;padding:6px;">${escText(simVal)}</td>
              </tr>`;
            }
          });
        });
      });
      const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
        <head><meta charset="UTF-8" /></head>
        <body style="font-family:Calibri,Arial,sans-serif;font-size:10pt;">
          <table style="border-collapse:collapse;width:100%;">
            <thead>
              <tr style="background:#F8FAFC;font-weight:bold;text-align:center;">
                ${KPI_COLUMN_LETTERS.map((letter) => `<th style="border:1px solid #CBD5E1;padding:8px;">${escText(tableConfig?.columnHeaders?.[letter] || DEFAULT_KPI_COLUMN_HEADERS[letter])}</th>`).join('')}
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </body></html>`;
      const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Template_Desainer_KPI_Excel_A_K_${periodString || '2026'}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    };

    const res = await downloadKpiExcelViaBackend({
      period: selectedPeriodDisplayName || periodString || '2026',
      scopeLabel: 'Template-Desainer-KPI',
      title: `Template Desainer Tabel & Rumus KPI Periode ${selectedPeriodDisplayName || periodString || '2026'}`,
      approvalStatus: 'Rancangan Desainer Admin',
      columnHeaders: tableConfig?.columnHeaders || DEFAULT_KPI_COLUMN_HEADERS,
      rows: designerRows,
    }, fallbackHtmlExcel);
    if (res?.ok) {
      notify(`Template Excel KPI (.xlsx) periode ${selectedPeriodDisplayName || periodString || '2026'} berhasil diunduh.`);
    }
  };

  const handleSaveValidationRules = () => {
    if (isArchiveReadOnly) return;
    const saved = saveKpiValidationRules(validationRules, currentUser?.email || 'Superadmin PRP');
    setValidationRules(saved);
    notify('Pengaturan aturan validasi struktur berhasil disimpan oleh Admin PRP.');
  };

  const handleResetValidationRules = () => {
    if (isArchiveReadOnly) return;
    const reset = saveKpiValidationRules(DEFAULT_KPI_VALIDATION_RULES, currentUser?.email || 'Superadmin PRP');
    setValidationRules(reset);
    notify('Aturan validasi struktur dikembalikan ke standar default.');
  };

  const syncAllSectionWeightsToRows = () => {
    if (isArchiveReadOnly) return;
    applySectionsMutation((current) => current.map((sec, idx) => {
      const sum = validation.sectionSummaries[idx]?.itemSum ?? Math.abs(Number(sec.totalWeight) || 0);
      return { ...sec, totalWeight: sec.isPenaltySection ? -sum : sum };
    }));
    notify('Seluruh bobot bagian disamakan dengan total bobot baris di bagian masing-masing.');
  };

  const handleSyncStructureRealtime = async () => {
    if (sendingRef.current || isArchiveReadOnly) return;
    if (hasBlockingError) {
      notify('Perbaiki error validasi wajib sebelum menyinkronkan struktur ke unit kerja.');
      setShowPanel(true);
      return;
    }
    sendingRef.current = true;
    setSending(true);
    const snapshot = captureWorkflowMutationSnapshot();
    try {
      const actor = currentUser?.email || 'Superadmin PRP';
      const targetPeriod = String(periodString || '').trim();
      const pub = publishKpiSections(normalized, { actor, snapshot: true, period: targetPeriod || undefined, tableConfig, note: `Sinkronisasi struktur realtime (${totalRows} indikator)` });
      const synced = syncActiveKpiFormSections(normalized, { actor, period: targetPeriod || undefined, tableConfig });
      if (getAccessToken()) {
        const pushRes = await flushPendingStorePushNow();
        if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          cancelPendingStorePush(['prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_kpi_validation_rules']);
          if (pushRes.outcome !== 'conflict') {
            restoreWorkflowMutationSnapshot(snapshot);
          }
          setHistory(readKpiHistory());
          notify(`Gagal menyinkronkan struktur ke server pusat: ${pushRes.error || 'Silakan coba kembali.'}`);
          return;
        }
      }
      hasUserEditedRef.current = false;
      setHasUnsavedChanges(false);
      clearLocalUndoHistory();
      writePeriodDraftPayload(targetPeriod || periodString, normalized, tableConfig, simValues);
      setHistory(readKpiHistory());
      notify(
        `Struktur tabel KPI (${totalRows} baris indikator, v${pub.version}) berhasil disinkronkan secara persisten ke ${synced?.units?.length || activeUnitCount} akun unit kerja tanpa menghapus isian unit.`,
      );
    } catch (err) {
      cancelPendingStorePush(['prp_kpi_distribution_v1', 'prp_kpi_config']);
      restoreWorkflowMutationSnapshot(snapshot);
      notify(err?.message || 'Gagal menyinkronkan struktur tabel KPI.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const executeDistribute = async () => {
    if (sendingRef.current) return;
    if (hasBlockingError || !periodString.trim()) {
      notify('Perbaiki error validasi wajib dan isi periode sebelum mendistribusikan ke unit kerja.');
      setShowPanel(true);
      return;
    }
    const clean = String(periodString || '').trim();
    const priorActivePeriods = syncLockPrevious
      ? listKpiPeriodsWithStatus().filter(
        (p) => p.status === 'Active'
          && String(p.id || '') !== String(selectedPeriodMeta?.id || '')
          && String(p.year || '') !== clean,
      )
      : [];
    sendingRef.current = true;
    setSending(true);
    const snapshot = captureWorkflowMutationSnapshot();
    try {
      const result = distributeKpiForm(normalized, {
        period: periodString,
        periodId: selectedPeriodMeta?.id || periodString,
        periodLabel: selectedPeriodMeta?.label || `Periode Evaluasi KPI ${periodString}`,
        actor: currentUser,
        tableConfig,
        syncPeriodRegistry: true,
        lockPreviousPeriods: syncLockPrevious,
      });
      if (getAccessToken()) {
        const pushRes = await flushPendingStorePushNow();
        if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
          cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
          if (pushRes.outcome !== 'conflict') {
            restoreWorkflowMutationSnapshot(snapshot);
          }
          setPeriodsList(listKpiPeriodsWithStatus());
          setHistory(readKpiHistory());
          notify(`Pengiriman & distribusi gagal disimpan ke server pusat: ${pushRes.error || 'Silakan coba kembali.'}`);
          return;
        }
      }
      hasUserEditedRef.current = false;
      setHasUnsavedChanges(false);
      clearLocalUndoHistory();
      setSyncOpenPeriod(true);
      writePeriodDraftPayload(periodString, normalized, tableConfig, simValues);
      setHistory(readKpiHistory());
      setPeriodsList(listKpiPeriodsWithStatus());
      const archivedNote = priorActivePeriods.length > 0
        ? ` Periode aktif sebelumnya (${priorActivePeriods.map(formatPeriodDisplayName).join(', ')}) telah diarsipkan otomatis.`
        : '';
      notify(`Formulir KPI v${result.version} terdistribusi secara persisten ke seluruh akun Unit/PIC untuk periode ${selectedPeriodDisplayName}.${archivedNote} ID: ${result.id}`);
    } catch (error) {
      cancelPendingStorePush(['prp_periods', 'prp_kpi_distribution_v1', 'prp_kpi_config', 'prp_notifications_v1']);
      restoreWorkflowMutationSnapshot(snapshot);
      setPeriodsList(listKpiPeriodsWithStatus());
      notify(`Pengiriman gagal: ${error?.message || 'Silakan coba kembali.'}`);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const distribute = () => {
    if (sendingRef.current || isArchiveReadOnly) return;
    const clean = String(periodString || '').trim();
    if (hasBlockingError || !clean) {
      notify('Perbaiki error validasi wajib dan isi periode sebelum mendistribusikan ke unit kerja.');
      setShowPanel(true);
      return;
    }
    const currentPeriods = listKpiPeriodsWithStatus();
    const currentMeta = currentPeriods.find(
      (p) => String(p.id || '') === clean || String(p.year || '') === clean || String(p.label || '') === clean,
    ) || selectedPeriodMeta;
    const willActivateNonActive = !currentMeta || currentMeta.status !== 'Active';
    const activePeriodsToArchive = Boolean(syncLockPrevious)
      ? currentPeriods.filter(
        (p) => p.status === 'Active'
          && String(p.id || '') !== String(currentMeta?.id || '')
          && String(p.year || '') !== clean,
      )
      : [];
    if (willActivateNonActive || activePeriodsToArchive.length > 0) {
      const targetName = currentMeta ? formatPeriodDisplayName(currentMeta) : selectedPeriodDisplayName;
      const archivedNames = activePeriodsToArchive.map(formatPeriodDisplayName).join(', ');
      setConfirmState({
        title: `Konfirmasi Buka & Distribusikan Periode (${targetName})`,
        message: [
          `Aksi "Buka & Kirim" akan mengaktifkan periode "${targetName}" (status menjadi AKTIF - Terbuka) dan mendistribusikan formulir beserta notifikasi ke seluruh akun Unit/PIC.`,
          ...(activePeriodsToArchive.length > 0
            ? ['', `PERHATIAN: Periode aktif saat ini (${archivedNames}) akan otomatis DIARSIPKAN dan DIKUNCI (read-only) untuk melindungi data historisnya.`]
            : []),
          '',
          'Lanjutkan aktivasi dan distribusi periode ini?',
        ].join('\n'),
        confirmLabel: 'Ya, Aktifkan & Distribusikan',
        danger: false,
        onConfirm: () => {
          executeDistribute();
        },
      });
      return;
    }
    executeDistribute();
  };

  const filteredPicCatalog = useMemo(() => {
    const q = picSearch.trim().toLowerCase();
    if (!q) return picCatalog;
    return picCatalog.filter((entry) => entry.code.toLowerCase().includes(q) || entry.name.toLowerCase().includes(q));
  }, [picCatalog, picSearch]);

  const targetTotal = Number(validationRules.targetPositiveWeight) || 100;

  return (
    <div ref={rootRef} className="kpi-designer-page" aria-busy={sending}>
      <header className="designer-hero">
        <div>
          <div className="designer-kicker"><Table2 size={14} /> ADMIN / DESAINER TABEL DINAMIS KOORDINAT EXCEL (A..K), MERGE SEL, &amp; PIC</div>
          <h1>Desainer Tabel &amp; Formula KPI</h1>
          <p>
            Kelola struktur tabel selaras koordinat Excel (<strong>A..K</strong>, <strong>E3</strong>, <strong>Sisip/Hapus Baris</strong>, <strong>Merge &amp; Unmerge Sel</strong>, bobot, target 100%, rumus <strong>fx</strong>), tetapkan <strong>PIC Penanggung Jawab</strong>, dan sinkronkan periode 2025/2026.
          </p>
        </div>
        <div className="designer-actions" style={{ alignItems: 'center' }}>
          <label className="designer-period" title="Pilih periode evaluasi berjalan (2025/2026)">
            <span>Periode</span>
            <select
              name="designer_period_select"
              aria-label="Pilih periode tersedia"
              value={selectedPeriodMeta ? (selectedPeriodMeta.year || selectedPeriodMeta.id) : ''}
              onChange={(event) => {
                if (event.target.value) handleLoadPeriodStructure(event.target.value);
                else setPeriodString('');
              }}
              style={{ border: 'none', background: 'transparent', fontWeight: 700, color: '#072534', cursor: 'pointer' }}
            >
              <option value="">Kustom...</option>
              {periodsList.map((p) => {
                const pVal = p.year || p.id;
                const pName = formatPeriodDisplayName(p);
                const statusTag = p.status === 'Draft'
                  ? 'DRAFT - Belum Aktif'
                  : (p.isOpenForInput ? 'AKTIF - Terbuka' : 'ARSIP - Terkunci');
                return (
                  <option key={p.id || pVal} value={pVal}>
                    {pName} ({statusTag})
                  </option>
                );
              })}
            </select>
            {!selectedPeriodMeta && (
              <input
                name="designer_period_input"
                aria-label="Ketik tahun atau nama periode kustom"
                placeholder="Mis. 2027"
                value={periodString}
                onChange={(event) => handlePeriodInputChange(event.target.value)}
                style={{ width: '96px' }}
              />
            )}
          </label>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.15rem 0.25rem',
              fontSize: '0.75rem',
              fontWeight: 800,
              letterSpacing: '0.01em',
              color: selectedPeriodMeta
                ? (selectedPeriodMeta.status === 'Draft'
                    ? '#92400E'
                    : (selectedPeriodMeta.isOpenForInput ? '#166534' : '#B91C1C'))
                : '#094E68',
            }}
            title={selectedPeriodMeta ? selectedPeriodMeta.statusLabel : 'Periode Baru (belum disinkronkan)'}
          >
            {selectedPeriodMeta?.isOpenForInput ? <LockOpen size={13} /> : <Lock size={13} />}
            {selectedPeriodMeta
              ? (selectedPeriodMeta.status === 'Draft'
                  ? `Periode ${selectedPeriodDisplayName}: Draft (Belum Aktif)`
                  : (selectedPeriodMeta.isOpenForInput
                      ? `Periode ${selectedPeriodDisplayName}: Aktif (Terbuka)`
                      : `Periode ${selectedPeriodDisplayName}: Arsip (Terkunci · Hanya Lihat)`))
              : `Periode ${selectedPeriodDisplayName}: Siap Buat Baru`}
          </span>
          {hasUnsavedChanges && !isArchiveReadOnly && (
            <span
              role="status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                padding: '0.2rem 0.55rem',
                borderRadius: '4px',
                background: '#FFFBEB',
                border: '1px solid #F59E0B',
                color: '#92400E',
                fontSize: '0.7rem',
                fontWeight: 800,
              }}
            >
              Draft lokal belum disinkronkan
            </span>
          )}
          <button
            type="button"
            onClick={openNewPeriodModal}
            title="Buat periode atau tahun baru (misal 2027) dengan menyalin struktur lama atau membuat tabel baru tanpa mengubah data historis"
          >
            <CalendarPlus size={15} /> + Periode / Tahun Baru
          </button>
          {!isArchiveReadOnly && (
            <button
              type="button"
              className="danger-outline"
              disabled={sending}
              title="Kosongkan isi tabel KPI periode ini dengan tetap menyisakan struktur 11 kolom baku (A..K) dan 1 perspektif awal siap susun"
              onClick={() => {
                if (isArchiveReadOnly) return;
                setConfirmState({
                  title: `Reset & Kosongkan Tabel KPI (${selectedPeriodDisplayName})`,
                  message: [
                    'Aksi ini akan mengosongkan seluruh perspektif lama, daftar indikator, merge sel, dan angka simulasi pada draft periode ini agar Anda bisa menyusun tabel dari nol.',
                    '',
                    'Yang TETAP DISISAKAN (tidak dihapus):',
                    '- Struktur baku 11 kolom Excel (A s.d. K: No, Indikator Kinerja, PIC, Rumusan Isian, Isian Simulasi, Bobot, Target, Satuan, Rumus, Capaian, Skor).',
                    '- 1 baris header Perspektif awal (A) dan 1 baris indikator kosong siap diisi.',
                    '',
                    'Data periode tahun sebelumnya tetap utuh, dan Anda bisa mengembalikan templat standar kapan saja lewat tombol "Balikkan Struktur Default" atau Undo (Ctrl+Z).',
                  ].join('\n'),
                  confirmLabel: 'Ya, Kosongkan Tabel',
                  danger: true,
                  onConfirm: () => {
                    const blank = buildBlankKpiTableStructure();
                    recordUndoPoint(sections, tableConfig);
                    setMissingArchivedTable(false);
                    hasUserEditedRef.current = true;
                    setHasUnsavedChanges(true);
                    setSections(blank.sections);
                    setTableConfig(blank.tableConfig);
                    setSimValues({});
                    setSelectedId(blank.sections[0]?.items?.[0]?.id || null);
                    setSelectedCell(null);
                    setRangeEndCell(null);
                    notify(
                      `Tabel periode ${selectedPeriodDisplayName} berhasil dikosongkan. Struktur kolom baku A..K dan 1 perspektif awal disisakan siap susun. Gunakan "Balikkan Struktur Default" atau Undo (Ctrl+Z) untuk mengembalikan struktur standar ITPLN.`,
                    );
                  },
                });
              }}
            >
              <Eraser size={15} /> Reset Tabel (Kosongkan)
            </button>
          )}
          {!isArchiveReadOnly && (
            <button
              type="button"
              disabled={sending}
              title="Kembalikan seluruh struktur tabel KPI (Perspektif A-D, 30 indikator, bobot 100%, rumus, PIC, dan judul kolom baku A..K) ke templat default ITPLN saat ini"
              onClick={() => {
                if (isArchiveReadOnly) return;
                setConfirmState({
                  title: 'Balikkan ke Struktur Tabel Default ITPLN',
                  message: [
                    `Kembalikan struktur tabel periode ${selectedPeriodDisplayName} ke struktur tabel default resmi ITPLN saat ini (Perspektif A-D, 30 indikator kinerja, total bobot 100%, penalti kepatuhan, pemetaan PIC default, rumus resmi, dan judul kolom baku A..K)?`,
                    '',
                    'Data periode tahun sebelumnya tidak akan terubah, dan aksi ini juga dapat dibatalkan dengan Undo (Ctrl+Z).',
                  ].join('\n'),
                  confirmLabel: 'Ya, Balikkan Struktur Default',
                  danger: false,
                  onConfirm: () => {
                    const defaults = migrate(KPI_SECTIONS_CONFIG);
                    const defaultCfg = normalizeKpiTableConfig(null);
                    recordUndoPoint(sections, tableConfig);
                    setMissingArchivedTable(false);
                    hasUserEditedRef.current = true;
                    setHasUnsavedChanges(true);
                    setSections(defaults);
                    setTableConfig(defaultCfg);
                    setSimValues({});
                    setSelectedId(null);
                    setSelectedCell(null);
                    setRangeEndCell(null);
                    notify(
                      `Struktur tabel periode ${selectedPeriodDisplayName} dikembalikan ke templat default ITPLN di draf lokal (Perspektif A-D, 30 indikator). Tekan "Sinkronkan Master Tabel" atau "Buka & Kirim" untuk menyimpan ke server, atau Undo untuk membatalkan.`,
                    );
                  },
                });
              }}
            >
              <RotateCcw size={15} /> Balikkan Struktur Default
            </button>
          )}
          <button
            type="button"
            disabled={sending || hasBlockingError || !periodString.trim() || isArchiveReadOnly || normalized.length === 0}
            onClick={handleSyncPeriodMaster}
            title={isArchiveReadOnly ? 'Periode arsip bersifat hanya lihat (read-only) dan tidak dapat disinkronkan ulang' : 'Sinkronkan desain master tabel ke periode terpilih dan simpan struktur historis periode sebelumnya secara utuh'}
          >
            <Radio size={15} /> {sending ? 'Menyimpan...' : `Sinkronkan Master Tabel (${selectedPeriodDisplayName})`}
          </button>
          <button
            type="button"
            className="primary"
            disabled={sending || hasBlockingError || !periodString.trim() || isArchiveReadOnly || normalized.length === 0}
            onClick={distribute}
            title={isArchiveReadOnly ? 'Periode arsip bersifat hanya lihat (read-only) dan tidak dapat dibuka ulang dari Desainer' : 'Buka dan distribusikan formulir KPI ke seluruh akun unit kerja'}
          >
            <Send size={15} /> {sending ? 'Mengirim...' : `Buka & Kirim (${selectedPeriodDisplayName})`}
          </button>
        </div>
      </header>

      <div className="designer-toolbar">
        <span className="designer-stats">
          <Table2 size={14} /> <strong>{totalRows}</strong> indikator · <strong>{normalized.length}</strong> bagian ·
          {' '}<strong>{activeUnitCount}</strong> unit terhubung · Total skor simulasi <strong>{formatIndonesianNumber(totalScore)}</strong>
        </span>
        <span className={`designer-weight ${Math.abs(validation.totalDiff) > 0.0001 ? 'warn' : 'ok'}`} title="Total bobot baris seluruh bagian non-penalti">
          Bobot capaian <strong>{formatIndonesianNumber(validation.positiveTotal, 4)}</strong> / {formatIndonesianNumber(targetTotal, 2)}
          {Math.abs(validation.totalDiff) > 0.0001 && <> ({validation.totalDiff > 0 ? '+' : ''}{formatIndonesianNumber(validation.totalDiff, 4)})</>}
          {validation.penaltyTotal > 0 && <> · Penalti maks -{formatIndonesianNumber(validation.penaltyTotal, 4)}</>}
        </span>
        <div className="designer-actions">
          {!isArchiveReadOnly && (
            <>
              <label className="designer-check" title="Saat aktif, penambahan atau perubahan baris otomatis muncul di form unit secara realtime">
                <input
                  type="checkbox"
                  name="designer_live_sync"
                  checked={liveSync}
                  onChange={(event) => {
                    setLiveSync(event.target.checked);
                    localStorage.setItem(KPI_LIVE_SYNC_KEY, String(event.target.checked));
                  }}
                /> Live sync ke unit
              </label>
              <label className="designer-check" title="Buka periode target untuk pengisian unit saat sinkronisasi periode">
                <input
                  type="checkbox"
                  name="designer_sync_open_period"
                  checked={syncOpenPeriod}
                  onChange={(event) => setSyncOpenPeriod(event.target.checked)}
                /> Buka periode saat sync
              </label>
              <label className="designer-check" title="Kunci periode tahun sebelumnya agar data historis tetap utuh dan tidak berubah">
                <input
                  type="checkbox"
                  name="designer_sync_lock_previous"
                  checked={syncLockPrevious}
                  onChange={(event) => setSyncLockPrevious(event.target.checked)}
                /> Kunci periode lama (Arsip utuh)
              </label>
              <button type="button" onClick={handleSyncStructureRealtime} disabled={sending || hasBlockingError || normalized.length === 0}>
                <Radio size={14} /> {sending ? 'Menyimpan...' : 'Sync Baris Aktif'}
              </button>
            </>
          )}
          <button type="button" onClick={handleExportDesignerExcel} disabled={missingArchivedTable || normalized.length === 0} title="Ekspor struktur tabel desainer dengan pemetaan kolom A-K dan baris Excel 1:1">
            <FileSpreadsheet size={14} /> Template Excel (A-K)
          </button>
          {!isArchiveReadOnly && (
            <button type="button" onClick={() => setSimValues({})}><RotateCcw size={14} /> Kosongkan simulasi</button>
          )}
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => sheetScrollRef.current?.scrollBy({ left: -340, behavior: 'smooth' })}
            title="Geser tampilan tabel ke kiri"
          >
            <ChevronLeft size={14} /> Geser Kiri
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => sheetScrollRef.current?.scrollBy({ left: 340, behavior: 'smooth' })}
            title="Geser tampilan tabel ke kanan (kolom Rumus, Capaian, Skor)"
          >
            Geser Kanan <ChevronRight size={14} />
          </button>
          <button type="button" aria-pressed={showPreview} disabled={!showPreview && (missingArchivedTable || normalized.length === 0)} onClick={() => setShowPreview((value) => !value)}>
            <Eye size={14} /> {showPreview ? 'Kembali ke editor' : 'Preview user'}
          </button>
          <button type="button" aria-pressed={showPanel} onClick={() => setShowPanel((value) => !value)} className={errorCount ? 'has-error' : ''}>
            {showPanel ? <PanelRightClose size={14} /> : <Settings2 size={14} />}
            Validasi &amp; Aturan PRP
            {errorCount > 0 && <span className="badge" title={`${errorCount} error (memblokir kirim)`}>{errorCount}</span>}
            {warnCount > 0 && <span className="badge warn" title={`${warnCount} peringatan`}>{warnCount}</span>}
          </button>
        </div>
      </div>
      <div className="designer-notice" role="status" aria-live="polite">{notice}</div>

      {showPreview ? (
        <div className="designer-preview sheet-shell">
          <p className="designer-sim-banner">PRATINJAU SAJA ({selectedPeriodDisplayName}{selectedPeriodMeta?.status ? ` · ${selectedPeriodMeta.status === 'Draft' ? 'Draft (Belum Aktif)' : selectedPeriodMeta.status === 'Active' ? 'Aktif' : 'Arsip'}` : ''}): menampilkan struktur tabel beserta kolom PIC dan bukti per baris tanpa mengubah data unit kerja.</p>
          <KPIDataEntrySheet
            period={periodString}
            periodStatusOverride={selectedPeriodMeta}
            sectionsOverride={normalized}
            tableConfigOverride={tableConfig}
            persist={false}
            readOnly
          />
        </div>
      ) : (
        <div className={`designer-layout ${showPanel ? 'with-panel' : ''}`}>
          <div className="sheet-shell">
            {isArchivedPeriod && !missingArchivedTable && normalized.length > 0 && (
              <div
                role="status"
                data-archive-readonly-banner="true"
                style={{
                  marginBottom: '0.75rem',
                  padding: '0.75rem 1rem',
                  borderRadius: '6px',
                  background: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  color: '#991B1B',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                <Lock size={15} style={{ flexShrink: 0 }} />
                <span>
                  Mode Arsip (Hanya Lihat): struktur tabel historis periode {selectedPeriodDisplayName} bersifat read-only dan tidak dapat diubah, direset, maupun disinkronkan ulang.
                </span>
              </div>
            )}
            {!isArchiveReadOnly && (
              <>
                <div className="merge-toolbar-bar" role="toolbar" aria-label="Toolbar Spreadsheet, Merge Cell, dan Undo Redo">
              <button
                type="button"
                onClick={handleUndo}
                disabled={undoStack.length === 0}
                title="Batalkan perubahan draf lokal sebelum disinkronkan (Ctrl+Z). Riwayat Undo lokal otomatis dikosongkan setelah sinkronisasi; gunakan Riwayat Snapshot untuk versi tersinkron."
              >
                <Undo2 size={13} /> Undo
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={redoStack.length === 0}
                title="Kembalikan perubahan draf lokal sebelum disinkronkan (Ctrl+Y)"
              >
                <Redo2 size={13} /> Redo
              </button>
              <button
                type="button"
                className={rangeSelectMode ? 'active-toggle' : ''}
                aria-pressed={rangeSelectMode}
                onClick={() => {
                  setRangeSelectMode((v) => !v);
                  if (!rangeSelectMode) {
                    notify('Mode Pilih Rentang aktif: klik sel awal lalu klik sel akhir (antar baris atau antar kolom pada blok A-C / F-K), kemudian tekan Merge Cell.');
                  }
                }}
                title="Aktifkan untuk memilih rentang beberapa baris atau kolom sel tanpa menahan Shift (atau langsung klik & seret mouse di tabel)"
              >
                <MousePointerClick size={13} /> {rangeSelectMode ? 'Memilih Rentang...' : 'Pilih Rentang'}
              </button>
              <button
                type="button"
                onClick={mergeSelectedRange}
                title="Gabungkan sel terpilih secara vertikal (antar baris) atau horizontal (antar kolom pada blok A-C atau F-K)"
              >
                <GitMerge size={13} /> Merge Cell
              </button>
              <button
                type="button"
                onClick={unmergeSelectedRange}
                title="Batalkan penggabungan sel vertikal maupun horizontal (Unmerge Cell) pada sel atau rentang terpilih"
              >
                <Split size={13} /> Batal Merge Cell
              </button>
              <button
                type="button"
                className={stickyPickMode ? 'active-toggle' : ''}
                aria-pressed={stickyPickMode}
                disabled={!formulaEditable}
                onClick={() => {
                  setStickyPickMode((v) => !v);
                  if (!stickyPickMode) {
                    formulaRef.current?.focus();
                  }
                }}
                title="Klik sel E, F, G, J, K di tabel untuk menyisipkan referensi sel ke rumus fx (Shift+Klik untuk rentang E3:E8)"
              >
                <Sigma size={13} /> {stickyPickMode ? 'Mode Pilih Sel Rumus: AKTIF' : 'Pilih Sel ke Rumus'}
              </button>
              {hasCustomColumnHeaders && (
                <button type="button" onClick={resetColumnHeaders} title="Kembalikan judul kolom A s.d. K ke nama standar">
                  <RotateCcw size={13} /> Reset Judul Kolom
                </button>
              )}
              <span style={{ marginLeft: 'auto', fontFamily: 'var(--ent-mono)', fontSize: '0.68rem', fontWeight: 700, color: '#094E68' }}>
                {activeSelectionBox && (activeSelectionBox.rowSpanItems > 1 || activeSelectionBox.cols.length > 1)
                  ? `Rentang: ${KPI_COLUMN_LETTERS[activeSelectionBox.minColIdx]}..${KPI_COLUMN_LETTERS[activeSelectionBox.maxColIdx]} (${activeSelectionBox.rowSpanItems} baris x ${activeSelectionBox.cols.length} kolom)`
                  : activeCellCoord
                    ? `Sel Aktif: ${activeCellCoord}`
                    : 'Klik & seret (drag), Shift+Klik, atau Pilih Rentang (baris/kolom)'}
              </span>
            </div>
            <div className={`formula-bar ${effectivePickMode ? 'picking' : ''}`}>
              <div className="formula-row">
                <span className="name-box" title="Alamat sel Excel aktif (Kolom A-K & Nomor Baris)">
                  {activeCellCoord || (selected ? `I${selectedExcelMeta?.startRow || '-'}` : 'A1')}
                </span>
                <select
                  name="designer_calc_type"
                  aria-label="Tipe perhitungan"
                  disabled={!selected}
                  value={selected?.calcType || ''}
                  onChange={(event) => changeCalcType(selected, event.target.value)}
                >
                  {!selected && <option value="">Pilih baris...</option>}
                  {Object.entries(CALC_TYPES).map(([key, type]) => <option key={key} value={key}>{type.label}</option>)}
                </select>
                <span className="fx"><Sigma size={14} /> fx</span>
                <input
                  ref={formulaRef}
                  name="designer_formula_expr"
                  className={`formula-input ${formulaError ? 'invalid' : ''}`}
                  aria-label="Rumus baris terpilih"
                  aria-invalid={Boolean(formulaError)}
                  disabled={!formulaEditable}
                  placeholder={!selected ? 'Klik salah satu sel atau baris di tabel untuk mengedit rumus ala Excel' : isDateType(selected.calcType) ? 'Tipe tanggal memakai batas waktu, bukan rumus' : `=E${selectedExcelMeta?.startRow || 3}/${(selected?.subrows?.length || 1) >= 2 ? `E${(selectedExcelMeta?.startRow || 3) + 1}` : `G${selectedExcelMeta?.startRow || 3}`}*100`}
                  value={formulaEditable ? `=${stripEq(selectedExpr)}` : ''}
                  onChange={(event) => setFormula(stripEq(event.target.value))}
                  onFocus={() => {
                    if (selectedExcelMeta?.startRow) setActiveCellCoord(`I${selectedExcelMeta.startRow}`);
                    setPickMode(true);
                  }}
                  onBlur={() => setPickMode(false)}
                  spellCheck={false}
                />
              </div>
              {selected && (
                <div className="formula-tools">
                  <div className="op-group" role="group" aria-label="Operator">
                    {OPERATORS.map((op) => (
                      <button
                        key={op.label}
                        type="button"
                        title={op.title}
                        disabled={!formulaEditable}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => insertToken(op.token)}
                      >
                        {op.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      title="Rentang sel Excel (misal SUM(E3:E8))"
                      disabled={!formulaEditable}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => insertToken(':')}
                    >
                      :
                    </button>
                  </div>
                  <div className="op-group" role="group" aria-label="Fungsi">
                    {FUNCTIONS.map((name) => (
                      <button
                        key={name}
                        type="button"
                        disabled={!formulaEditable}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => insertToken(`${name}(`)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="op-group" role="group" aria-label="Sel Excel baris terpilih">
                    {selected.subrows.map((sub, index) => {
                      const excelCoord = `E${selectedExcelMeta?.subRows?.[index] || index + 3}`;
                      return (
                        <button
                          key={sub.key}
                          type="button"
                          className="ref-chip"
                          disabled={!formulaEditable}
                          title={`Sel Isian ${excelCoord}: ${sub.label}`}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertToken(excelCoord)}
                        >
                          {excelCoord}
                        </button>
                      );
                    })}
                    {selectedExcelMeta?.startRow && (
                      <>
                        <button
                          type="button"
                          className="ref-chip"
                          disabled={!formulaEditable}
                          title={`Sel Bobot F${selectedExcelMeta.startRow}`}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertToken(`F${selectedExcelMeta.startRow}`)}
                        >
                          F{selectedExcelMeta.startRow}
                        </button>
                        <button
                          type="button"
                          className="ref-chip"
                          disabled={!formulaEditable}
                          title={`Sel Target G${selectedExcelMeta.startRow}`}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertToken(`G${selectedExcelMeta.startRow}`)}
                        >
                          G{selectedExcelMeta.startRow}
                        </button>
                      </>
                    )}
                  </div>
                  {formulaEditable && (
                    <button
                      type="button"
                      className="ghost"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => { setFormula(''); formulaRef.current?.focus(); }}
                    >
                      <Trash2 size={13} /> Kosongkan
                    </button>
                  )}
                </div>
              )}
              {selected && (
                <div className="formula-info">
                  {formulaEditable ? (
                    (() => {
                      const selectedRes = results.get(selected.id);
                      const invalidSimSub = selectedRes?.parsedSubs?.find((s) => s.isInvalid) || null;
                      const combinedError = formulaError || (invalidSimSub ? `Input simulasi tidak valid: ${invalidSimSub.validationError || 'Format salah'}` : '');
                      return (
                        <>
                          <span className={combinedError ? 'error' : 'valid'}>
                            {combinedError ? <TriangleAlert size={13} /> : <CircleCheck size={13} />} {combinedError || 'Rumus valid'}
                          </span>
                          {!combinedError && <span className="desc">= {describeKpiFormula(selectedExpr, selected.subrows, directory.labels)}</span>}
                          <span className="sim">
                            Capaian{' '}
                            <strong style={{ color: getKpiAchievementMeta(selectedRes?.ratioPercent, { isPenaltySection: selectedSection?.isPenaltySection }).color }}>
                              {selectedRes?.ratioPercent == null ? '-' : `${formatIndonesianNumber(selectedRes.ratioPercent)}%`}
                            </strong>
                            {' · '}{selectedSection?.isPenaltySection ? 'Penalti' : 'Skor'} <strong>{formatIndonesianNumber(selectedRes?.weightedScore)}</strong>
                          </span>
                          {selected.calcType !== 'custom' && <span className="hint">Mengetik langsung di kolom fx akan memakai rumus kustom berbasis kolom A-K &amp; baris 1-N (mis. =E3/E4*100 atau =SUM(E3:E8)).</span>}
                        </>
                      );
                    })()
                  ) : (
                    <span className="hint">{CALC_TYPES[selected.calcType]?.expression}</span>
                  )}
                  <span className="hint pick-hint">
                    <MousePointerClick size={13} /> {pickMode && formulaEditable ? 'Mode pilih sel aktif: klik sel di kolom E (Isian), F (Bobot), G (Target), J (Capaian), atau K (Skor) pada baris lain.' : 'Klik kolom fx lalu klik sel di tabel seperti di Excel.'}
                  </span>
                </div>
              )}
              {selected && (
                <div className="formula-detail">
                  <label>
                    <span>Keterangan rumus (tampil ke unit kerja)</span>
                    <input name="designer_formula_desc" value={selected.formula ?? ''} onChange={(event) => patchItemById(selected.id, { formula: event.target.value })} />
                  </label>
                  <label>
                    <span>PIC Utama (1 Unit Penanggung Jawab Input)</span>
                    <select
                      name="designer_primary_pic"
                      value={selectedPicRoles.primaryPic}
                      onChange={(event) => setItemPrimaryPic(selected, event.target.value)}
                    >
                      <option value="">- Pilih PIC Utama -</option>
                      {picCatalog.map((entry) => (
                        <option key={entry.code} value={entry.code}>{entry.code} - {entry.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Co-PIC Kolaborasi (hanya info, pisahkan koma)</span>
                    <input
                      name="designer_co_pics"
                      value={selectedPicRoles.coPics.join(', ')}
                      placeholder="Contoh: BAG, PJM (tanpa input ganda)"
                      onChange={(event) => {
                        const rawCo = normalizePicCodes(event.target.value).filter(
                          (c) => c.toLowerCase() !== selectedPicRoles.primaryPic.toLowerCase(),
                        );
                        const nextPics = selectedPicRoles.primaryPic ? [selectedPicRoles.primaryPic, ...rawCo] : rawCo;
                        patchItemById(selected.id, {
                          primaryPic: selectedPicRoles.primaryPic || rawCo[0] || '',
                          coPics: selectedPicRoles.primaryPic ? rawCo : rawCo.slice(1),
                          pics: nextPics,
                          picDisplay: nextPics.join(', '),
                          picClearedByAdmin: nextPics.length === 0,
                        });
                      }}
                    />
                  </label>
                  <label>
                    <span>Pindah ke Perspektif Lain</span>
                    <select
                      name="designer_move_to_section"
                      value={selectedSectionIndex}
                      onChange={(event) => moveItemToSection(selectedSectionIndex, selectedItemIndex, event.target.value)}
                    >
                      {normalized.map((sec, idx) => (
                        <option key={sec.code} value={idx}>
                          {sec.code}. {sec.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Judul Grup Spanduk di Atas Baris (opsional, ala C.2)</span>
                    <input
                      name="designer_group_banner"
                      value={selected.groupBannerTitle ?? ''}
                      placeholder="Contoh: Klasterisasi Perguruan Tinggi Menuju Mandiri"
                      onChange={(event) => patchItemById(selected.id, { groupBannerTitle: event.target.value })}
                    />
                  </label>
                  {selected.calcType === 'compliance_date_single' && (
                    <label>
                      <span>Batas waktu</span>
                      <input name="designer_deadline_single" type="date" value={selected.deadlineISO ?? ''} onChange={(event) => patchItemById(selected.id, { deadlineISO: event.target.value })} />
                    </label>
                  )}
                  {selected.calcType === 'compliance_date_dual' && [0, 1].map((index) => (
                    <label key={index}>
                      <span>Batas semester {index + 1}</span>
                      <input
                        name={`designer_deadline_sem_${index + 1}`}
                        type="date"
                        value={selected.deadlinesISO?.[index] ?? ''}
                        onChange={(event) => {
                          const deadlinesISO = [...(selected.deadlinesISO || ['', ''])];
                          deadlinesISO[index] = event.target.value;
                          patchItemById(selected.id, { deadlinesISO });
                        }}
                      />
                    </label>
                  ))}
                  <div
                    style={{
                      gridColumn: '1 / -1',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      flexWrap: 'wrap',
                      paddingTop: '0.35rem',
                      borderTop: '1px dashed #D8E4EA',
                    }}
                  >
                    <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#072534', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Kontrol Baris &amp; Merge Sel ({selectedSection.code}.{selected.no}):
                    </span>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => insertRow(selectedSectionIndex, selectedItemIndex, false, 'above')}
                      title="Sisipkan baris indikator baru tepat di atas baris ini"
                    >
                      <Plus size={13} /> Sisip Baris Atas
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => insertRow(selectedSectionIndex, selectedItemIndex, false, 'below')}
                      title="Sisipkan baris indikator baru tepat di bawah baris ini"
                    >
                      <Plus size={13} /> Sisip Baris Bawah
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={selectedItemIndex <= 0}
                      aria-pressed={Boolean(selected.hideExcelNo)}
                      onClick={() => toggleMergeNo(selectedSectionIndex, selectedItemIndex, selected)}
                      title="Gabungkan (Merge) atau pisahkan sel Nomor dengan baris di atasnya"
                    >
                      <GitMerge size={13} /> {selected.hideExcelNo ? 'Unmerge Sel No' : 'Merge Sel No ↑'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={selectedItemIndex <= 0}
                      aria-pressed={Boolean(selected.hideIndikatorCell)}
                      onClick={() => toggleMergeIndikator(selectedSectionIndex, selectedItemIndex, selected)}
                      title="Gabungkan (Merge) atau pisahkan sel Indikator Kinerja dengan baris di atasnya"
                    >
                      <GitMerge size={13} /> {selected.hideIndikatorCell ? 'Unmerge Sel Indikator' : 'Merge Sel Indikator ↑'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={selectedItemIndex <= 0}
                      onClick={() => mergeBothCellsAbove(selectedSectionIndex, selectedItemIndex, selected)}
                      title="Gabungkan sel Nomor sekaligus Indikator dengan baris di atasnya"
                    >
                      <GitMerge size={13} /> Merge No &amp; Indikator ↑
                    </button>
                    {(selected.hideExcelNo || selected.hideIndikatorCell || (selected.mergedUpCols?.length > 0) || (selected.horizontalMerges?.length > 0)) && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => unmergeRowCells(selectedSectionIndex, selectedItemIndex, selected)}
                        title="Batalkan seluruh penggabungan sel vertikal maupun horizontal (Unmerge Cell) pada baris ini"
                        style={{ background: '#FFFBEB', borderColor: '#FCD34D', color: '#78350F', fontWeight: 700 }}
                      >
                        <Split size={13} /> Batalkan Merge Sel (Unmerge)
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost danger"
                      onClick={() => deleteRowAt(selectedSectionIndex, selectedItemIndex, selected.no)}
                      title="Hapus baris indikator ini"
                    >
                      <Trash2 size={13} /> Hapus Baris
                    </button>
                  </div>
                </div>
              )}
            </div>
              </>
            )}

            {missingArchivedTable || normalized.length === 0 ? (
              <div
                role="status"
                data-missing-archive-table="true"
                style={{
                  margin: '1.25rem 0',
                  padding: '2.2rem 1.5rem',
                  borderRadius: '8px',
                  background: '#FFFBEB',
                  border: '1px solid #F59E0B',
                  color: '#78350F',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: '0.75rem',
                }}
              >
                <strong style={{ fontSize: '0.98rem', fontFamily: 'Outfit, sans-serif', color: '#78350F' }}>
                  Tidak Ada Tabel Historis untuk Periode {selectedPeriodDisplayName}
                </strong>
                <p style={{ margin: 0, maxWidth: '620px', fontSize: '0.82rem', lineHeight: 1.6, color: '#92400E' }}>
                  Arsip periode <strong>{selectedPeriodDisplayName}</strong> belum memiliki rekaman struktur tabel KPI tersendiri di basis data.
                  Demi menjaga keutuhan data historis, Desainer tidak menampilkan struktur tabel periode berjalan sebagai pengganti.
                </p>
                <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', justifyContent: 'center', marginTop: '0.25rem' }}>
                  {(() => {
                    const activeChoice = periodsList.find((p) => p.isOpenForInput || p.status === 'Active');
                    if (!activeChoice) return null;
                    return (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => handleLoadPeriodStructure(activeChoice.year || activeChoice.id)}
                      >
                        Kembali ke Periode Aktif ({formatPeriodDisplayName(activeChoice)})
                      </button>
                    );
                  })()}
                  {!isArchivedPeriod && (
                    <button
                      type="button"
                      onClick={() => {
                        const blank = buildBlankKpiTableStructure();
                        setMissingArchivedTable(false);
                        setSections(blank.sections);
                        setTableConfig(blank.tableConfig);
                        setSimValues({});
                        setSelectedId(blank.sections[0]?.items?.[0]?.id || null);
                        hasUserEditedRef.current = true;
                        setHasUnsavedChanges(true);
                        notify(`Tabel kosong dibuat khusus untuk periode ${selectedPeriodDisplayName}. Simpan secara eksplisit bila memang ingin menambahkan struktur.`);
                      }}
                    >
                      Buat Tabel Kosong Khusus Periode Ini
                    </button>
                  )}
                </div>
              </div>
            ) : (
            <HorizontalTableViewport
              scrollRef={sheetScrollRef}
              dragDisabled
              dataLenisPrevent
              panLabel="Geser kolom desainer KPI"
              className={`sheet-scroll ${effectivePickMode ? 'picking' : ''} ${isDraggingGrid ? 'sheet-dragging' : ''}`}
              role="region"
              aria-label="Lembar Desainer KPI"
              tabIndex={0}
            >
              <fieldset disabled={isArchiveReadOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <table className="sheet">
                <colgroup>
                  <col className="c-gutter" />
                  <col className="c-no" />
                  <col className="c-ind" />
                  <col className="c-pic" />
                  <col className="c-sub" />
                  <col className="c-sim" />
                  <col className="c-num" />
                  <col className="c-num" />
                  <col className="c-unit" />
                  <col className="c-formula" />
                  <col className="c-res" />
                  <col className="c-res" />
                  <col className="c-act" />
                </colgroup>
                <thead>
                  <tr className="letters">
                    <th className="corner-cell" aria-label="Baris" />
                    {COLUMNS.map((_, index) => <th key={index}>{String.fromCharCode(65 + index)}</th>)}
                    <th />
                  </tr>
                  <tr className="titles">
                    <th scope="col" className="gutter" title="Baris Excel 1 (Header Kolom - klik judul untuk mengubah nama kolom)">1</th>
                    {KPI_COLUMN_LETTERS.map((letter) => (
                      <th scope="col" key={letter}>
                        <input
                          type="text"
                          name={`col_header_${letter}`}
                          aria-label={`Judul kolom ${letter}`}
                          className="col-header-input"
                          value={tableConfig?.columnHeaders?.[letter] ?? DEFAULT_KPI_COLUMN_HEADERS[letter]}
                          placeholder={DEFAULT_KPI_COLUMN_HEADERS[letter]}
                          title={`Klik untuk mengubah nama kolom ${letter} (struktur kolom ${letter} tetap terjaga)`}
                          onChange={(event) => handleColumnHeaderChange(letter, event.target.value)}
                        />
                      </th>
                    ))}
                    <th scope="col"><span className="sr-only">Aksi</span></th>
                  </tr>
                </thead>
                {normalized.map((section, si) => {
                  const summary = validation.sectionSummaries[si];
                  const itemSum = summary?.itemSum ?? 0;
                  const weightMismatch = summary ? !summary.matches : false;
                  const secExcelRow = excelRowMap.sectionHeaderRow.get(si) || 2;
                  return (
                    <tbody key={`section-${si}`} id={`kpi-section-${si}`} className={`sheet-section ${weightMismatch ? 'has-warn' : ''}`}>
                      <tr className="section-row">
                        <td className="gutter" title={`Baris Excel ${secExcelRow} (Header Bagian ${section.code})`}>{secExcelRow}</td>
                        <td colSpan={COLUMNS.length + 1}>
                          <div className="section-bar">
                            <input name={`section_code_${si}`} aria-label="Kode bagian" className="code" value={section.code} onChange={(event) => updateSection(si, { code: event.target.value.toUpperCase() })} />
                            <input name={`section_title_${si}`} aria-label="Judul bagian" className="title" value={section.title} onChange={(event) => updateSection(si, { title: event.target.value })} />
                            <label className="mini">
                              {section.isPenaltySection ? 'Maks. penalti' : 'Bobot bagian'}
                              <input
                                name={`section_weight_${si}`}
                                type="number"
                                step="any"
                                value={section.isPenaltySection ? -Math.abs(Number(section.totalWeight) || 0) : Math.abs(Number(section.totalWeight) || 0)}
                                onChange={(event) => updateSection(si, { totalWeight: event.target.value })}
                              />
                            </label>
                            <span className={`sum ${weightMismatch ? 'warn' : ''}`} title="Jumlah bobot seluruh baris di bagian ini">
                              Total baris {section.isPenaltySection && itemSum > 0 ? `-${formatIndonesianNumber(itemSum, 4)}` : formatIndonesianNumber(itemSum, 4)}
                              {weightMismatch && <> · selisih {summary.diff > 0 ? '+' : ''}{formatIndonesianNumber(summary.diff, 4)}</>}
                            </span>
                            {weightMismatch && (
                              <button
                                type="button"
                                className="ghost fix"
                                title="Samakan bobot bagian dengan total bobot baris"
                                onClick={() => updateSection(si, { totalWeight: section.isPenaltySection ? -Math.abs(itemSum) : itemSum })}
                              >
                                <Check size={12} /> Samakan = {section.isPenaltySection && itemSum > 0 ? `-${formatIndonesianNumber(itemSum, 4)}` : formatIndonesianNumber(itemSum, 4)}
                              </button>
                            )}
                            <label className="designer-check">
                              <input name={`section_penalty_${si}`} type="checkbox" checked={section.isPenaltySection} onChange={(event) => updateSection(si, { isPenaltySection: event.target.checked })} /> Penalti
                            </label>
                            <button
                              type="button"
                              className="ghost"
                              data-add-row-section={section.code}
                              onClick={() => insertRow(si, section.items.length - 1)}
                            >
                              <Plus size={13} /> Indikator
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={si === 0}
                              title={`Pindahkan Perspektif ${section.code} ke atas`}
                              aria-label={`Pindahkan Perspektif ${section.code} ke atas`}
                              onClick={() => moveSectionOrder(si, -1)}
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={si === normalized.length - 1}
                              title={`Pindahkan Perspektif ${section.code} ke bawah`}
                              aria-label={`Pindahkan Perspektif ${section.code} ke bawah`}
                              onClick={() => moveSectionOrder(si, 1)}
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              title={`Duplikat Perspektif ${section.code}`}
                              aria-label={`Duplikat Perspektif ${section.code}`}
                              onClick={() => duplicateSection(si)}
                            >
                              <Copy size={13} />
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              title={`Sisipkan Perspektif baru di bawah ${section.code}`}
                              onClick={() => insertSectionAfter(si)}
                            >
                              <Plus size={13} /> Bagian
                            </button>
                            <button
                              type="button"
                              className="ghost danger"
                              disabled={normalized.length <= 1}
                              title={`Hapus bagian ${section.code}`}
                              onClick={() =>
                                setConfirmState({
                                  title: `Hapus Bagian ${section.code}`,
                                  message: `Hapus bagian ${section.code} beserta seluruh indikatornya?`,
                                  confirmLabel: 'Ya, Hapus Bagian',
                                  danger: true,
                                  onConfirm: () => applySectionsMutation((current) => current.filter((_, index) => index !== si)),
                                })
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {section.items.map((item, ii) => {
                        const prefix = itemRefPrefix(section.code, item.no);
                        const result = results.get(item.id);
                        const rowIssues = issuesByItem.get(item.id) || [];
                        const hasError = rowIssues.some((issue) => issue.level === 'error');
                        const span = item.subrows.length;
                        const isSelected = item.id === selectedId;
                        const rowClass = `${isSelected ? 'selected' : ''} ${hasError ? 'row-error' : ''}`;
                        const select = () => { if (!pickMode) setSelectedId(item.id); };
                        const itemExcelMeta = excelRowMap.itemRowInfo.get(item.id) || { startRow: 3, subRows: item.subrows.map((_, i) => 3 + i) };
                        const itemStartRow = itemExcelMeta.startRow;
                        const picRoles = resolveItemPicRoles(item);
                        const capMeta = getKpiAchievementMeta(result?.ratioPercent, { isPenaltySection: section.isPenaltySection });

                        return item.subrows.map((sub, subi) => {
                          const subExcelRow = itemExcelMeta.subRows[subi] || (itemStartRow + subi);
                          const patchSub = (patch) => updateSubInline(si, ii, subi, patch);
                          const iRef = `${prefix}_I${subi + 1}`;
                          const excelERef = `E${subExcelRow}`;
                          const excelFRef = `F${itemStartRow}`;
                          const excelGRef = `G${itemStartRow}`;
                          const excelJRef = `J${itemStartRow}`;
                          const excelKRef = `K${itemStartRow}`;
                          const effNoSpan = item.colRowSpans?.A ?? item.excelNoRowSpan ?? span;
                          const effIndSpan = item.colRowSpans?.B ?? item.indikatorRowSpan ?? span;
                          const effPicSpan = item.colRowSpans?.C ?? span;
                          const effBobotSpan = item.colRowSpans?.F ?? span;
                          const effTargetSpan = item.colRowSpans?.G ?? span;
                          const effSatuanSpan = item.colRowSpans?.H ?? span;
                          const effRumusSpan = item.colRowSpans?.I ?? span;
                          const effCapSpan = item.colRowSpans?.J ?? span;
                          const effSkorSpan = item.colRowSpans?.K ?? span;
                          const effColSpan = (colLetter) => item.colSpans?.[colLetter] ?? 1;
                          const hMergeInfo = (colLetter) => (Array.isArray(item.horizontalMerges)
                            ? item.horizontalMerges.find((hm) => hm.startCol === colLetter)
                            : null);
                          const isColMergedUp = (colLetter) => Array.isArray(item.mergedUpCols) && item.mergedUpCols.includes(colLetter);
                          const isColHidden = (colLetter) => isColMergedUp(colLetter) || effColSpan(colLetter) === 0;
                          const cellSelectClass = (colLetter, spanVal) => [
                            isCellInSelectionRange(si, ii, colLetter) ? 'cell-in-range' : '',
                            selectedCell?.si === si && selectedCell?.ii === ii && selectedCell?.col === colLetter ? 'cell-active-focus' : '',
                            spanVal > span || effColSpan(colLetter) > 1 ? 'cell-merged-span' : '',
                            effColSpan(colLetter) > 1 ? 'cell-horizontal-merged' : '',
                          ].filter(Boolean).join(' ');
                          return (
                            <tr key={sub.key} className={`${rowClass} ${subi === 0 ? 'item-start' : ''}`} onFocusCapture={select} onClick={select}>
                              <td className="gutter" title={hasError ? rowIssues.map((issue) => issue.message).join('\n') : `Baris Excel ${subExcelRow}`}>{subExcelRow}</td>
                              {subi === 0 && (
                                <>
                                  {!item.hideExcelNo && !isColHidden('A') && (
                                    <td
                                      rowSpan={effNoSpan}
                                      colSpan={effColSpan('A') > 1 ? effColSpan('A') : undefined}
                                      className={cellSelectClass('A', effNoSpan)}
                                      {...gridCellHandlers(si, ii, 'A', item.id, itemStartRow)}
                                    >
                                      <Cell
                                        aria-label={`Nomor ${section.code}.${item.no}`}
                                        className="center"
                                        value={effNoSpan > span ? (item.excelNo || item.no) : item.no}
                                        onFocus={() => setActiveCellCoord(`A${itemStartRow}`)}
                                        onChange={(value) => updateItem(si, ii, { no: value, excelNo: value, hideExcelNo: false })}
                                      />
                                      {(effNoSpan > span || effColSpan('A') > 1) && (
                                        <button
                                          type="button"
                                          className="ghost merge-unmerge-btn"
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            if (effColSpan('A') > 1) {
                                              unmergeColGroupFromAnchor(si, ii, 'A');
                                            } else {
                                              unmergeNoGroupFromAnchor(si, ii);
                                            }
                                          }}
                                          title={hMergeInfo('A')
                                            ? `Sel digabung horizontal (${hMergeInfo('A').startCol}:${hMergeInfo('A').endCol}). Klik untuk Unmerge.`
                                            : 'Sel Nomor ini digabung (Merge) dengan baris di bawahnya. Klik untuk membatalkan merge (Unmerge).'}
                                        >
                                          <Split size={11} /> {hMergeInfo('A') ? `Merged ${hMergeInfo('A').startCol}:${hMergeInfo('A').endCol} (Unmerge)` : 'Merged (Unmerge)'}
                                        </button>
                                      )}
                                    </td>
                                  )}
                                  {!item.hideIndikatorCell && !isColHidden('B') && (
                                    <td
                                      rowSpan={effIndSpan}
                                      colSpan={effColSpan('B') > 1 ? effColSpan('B') : undefined}
                                      className={cellSelectClass('B', effIndSpan)}
                                      {...gridCellHandlers(si, ii, 'B', item.id, itemStartRow)}
                                    >
                                      {item.groupBannerTitle && (
                                        <div
                                          style={{
                                            fontSize: '0.64rem',
                                            fontWeight: 800,
                                            color: '#094E68',
                                            padding: '2px 6px',
                                            background: '#EDF3F6',
                                            borderBottom: '1px solid #D8E4EA',
                                          }}
                                        >
                                          Grup: {item.groupBannerTitle}
                                        </div>
                                      )}
                                      <Cell
                                        multiline
                                        aria-label={`Indikator ${section.code}.${item.no}`}
                                        value={item.indikator}
                                        onFocus={() => setActiveCellCoord(`B${itemStartRow}`)}
                                        onChange={(value) => updateItem(si, ii, { indikator: value })}
                                      />
                                      {(effIndSpan > span || effColSpan('B') > 1) && (
                                        <button
                                          type="button"
                                          className="ghost merge-unmerge-btn"
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            if (effColSpan('B') > 1) {
                                              unmergeColGroupFromAnchor(si, ii, 'B');
                                            } else {
                                              unmergeIndikatorGroupFromAnchor(si, ii);
                                            }
                                          }}
                                          title={hMergeInfo('B')
                                            ? `Sel digabung horizontal (${hMergeInfo('B').startCol}:${hMergeInfo('B').endCol}). Klik untuk Unmerge.`
                                            : 'Sel Indikator ini digabung (Merge) dengan baris di bawahnya. Klik untuk membatalkan merge (Unmerge).'}
                                        >
                                          <Split size={11} /> {hMergeInfo('B') ? `Merged ${hMergeInfo('B').startCol}:${hMergeInfo('B').endCol} (Unmerge)` : 'Merged (Unmerge)'}
                                        </button>
                                      )}
                                    </td>
                                  )}
                                  {!isColHidden('C') && (
                                  <td
                                    rowSpan={effPicSpan}
                                    colSpan={effColSpan('C') > 1 ? effColSpan('C') : undefined}
                                    className={`pic-cell ${cellSelectClass('C', effPicSpan)}`}
                                    {...gridCellHandlers(si, ii, 'C', item.id, itemStartRow)}
                                  >
                                    <button
                                      type="button"
                                      className="pic-cell-trigger"
                                      aria-label={`Pilih PIC Utama dan Co-PIC untuk indikator ${section.code}.${item.no}`}
                                      aria-haspopup="dialog"
                                      aria-expanded={picPickerFor === item.id}
                                      onClick={(event) => {
                                        setPicCatalog(readMasterPicCatalog());
                                        setPicSearch('');
                                        if (picPickerFor === item.id) {
                                          setPicPickerFor(null);
                                          setPicAnchor(null);
                                        } else {
                                          setMenuFor(null);
                                          setMenuAnchor(null);
                                          setPicAnchor(computePortalAnchor(event.currentTarget, 300, 360, 'left'));
                                          setPicPickerFor(item.id);
                                        }
                                      }}
                                    >
                                      <Users size={12} style={{ flexShrink: 0, color: '#094E68' }} />
                                      {picRoles.primaryPic ? (
                                        <span style={{ display: 'flex', flexDirection: 'column', gap: '1px', lineHeight: 1.25 }}>
                                          <strong style={{ fontSize: '0.69rem', color: '#094E68' }}>Utama: {picRoles.primaryPic}</strong>
                                          {picRoles.coPics.length > 0 && (
                                            <span style={{ fontSize: '0.63rem', color: '#475569', fontWeight: 600 }}>
                                              Co-PIC: {picRoles.coPics.join(', ')}
                                            </span>
                                          )}
                                        </span>
                                      ) : (
                                        <span className="pic-empty">Atur PIC Utama</span>
                                      )}
                                    </button>
                                    {picPickerFor === item.id && typeof document !== 'undefined' && createPortal(
                                      <div
                                        className="pic-popover kpi-designer-portal-popover"
                                        role="dialog"
                                        aria-label={`Pemilih PIC ${section.code}.${item.no}`}
                                        style={{
                                          top: `${picAnchor?.top ?? 96}px`,
                                          left: `${picAnchor?.left ?? 24}px`,
                                          maxHeight: `${picAnchor?.maxHeight ?? 380}px`,
                                        }}
                                        onKeyDown={(event) => {
                                          if (event.key === 'Escape') {
                                            event.stopPropagation();
                                            setPicPickerFor(null);
                                            setPicAnchor(null);
                                          }
                                        }}
                                      >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                                          <strong style={{ fontSize: '0.73rem', color: '#072534' }}>
                                            PIC Utama &amp; Co-PIC ({section.code}.{item.no})
                                          </strong>
                                          <button
                                            type="button"
                                            className="ghost"
                                            aria-label="Tutup pemilih PIC"
                                            onClick={() => { setPicPickerFor(null); setPicAnchor(null); }}
                                            style={{ minHeight: '36px', minWidth: '36px', padding: '0.2rem', border: '1px solid #CBD5E1', borderRadius: '6px', background: '#FFFFFF', color: '#072534', cursor: 'pointer', display: 'inline-grid', placeItems: 'center' }}
                                          >
                                            <X size={13} />
                                          </button>
                                        </div>
                                        <label style={{ display: 'grid', gap: '0.2rem', fontSize: '0.68rem', fontWeight: 700, color: '#072534' }}>
                                          1. PIC Utama (Penanggung Jawab Pengisian)
                                          <select
                                            name={`pic_primary_${item.id}`}
                                            className="pic-popover-display"
                                            aria-label="Pilih PIC Utama"
                                            value={picRoles.primaryPic}
                                            onChange={(event) => setItemPrimaryPic(item, event.target.value)}
                                          >
                                            <option value="">- Belum Ditentukan -</option>
                                            {picCatalog.map((entry) => (
                                              <option key={entry.code} value={entry.code}>{entry.code} - {entry.name}</option>
                                            ))}
                                          </select>
                                        </label>
                                        <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#334155', marginTop: '0.15rem' }}>
                                          2. Co-PIC (Kolaborasi / Informasi Tanpa Akun Ganda)
                                        </div>
                                        <input
                                          name={`pic_search_${item.id}`}
                                          className="pic-popover-search"
                                          placeholder="Cari unit Co-PIC (mis. BAG, PJM)..."
                                          aria-label="Cari kode Co-PIC"
                                          value={picSearch}
                                          onChange={(event) => setPicSearch(event.target.value)}
                                        />
                                        <div className="pic-popover-list">
                                          {filteredPicCatalog.map((entry) => {
                                            const isPrimary = picRoles.primaryPic.toLowerCase() === entry.code.toLowerCase();
                                            const isCo = picRoles.coPics.some((c) => c.toLowerCase() === entry.code.toLowerCase());
                                            return (
                                              <button
                                                key={entry.code}
                                                type="button"
                                                disabled={isPrimary}
                                                aria-pressed={isPrimary || isCo}
                                                title={isPrimary ? `${entry.name} (PIC Utama saat ini - ubah melalui dropdown 1. PIC Utama di atas)` : entry.name}
                                                className={`pic-option ${isPrimary || isCo ? 'active' : ''}`}
                                                style={isPrimary ? { background: '#166534', borderColor: '#166534', color: '#FFFFFF', opacity: 1, cursor: 'default' } : undefined}
                                                onClick={() => toggleItemCoPic(item, entry.code)}
                                              >
                                                {isPrimary ? <Lock size={11} /> : isCo ? <Check size={11} /> : <Plus size={11} />}
                                                {entry.code}{isPrimary ? ' (Utama)' : ''}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      </div>,
                                      document.body,
                                    )}
                                    {(effPicSpan > span || effColSpan('C') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => {
                                          ev.stopPropagation();
                                          unmergeColGroupFromAnchor(si, ii, 'C');
                                        }}
                                        title={hMergeInfo('C')
                                          ? `Sel digabung horizontal (${hMergeInfo('C').startCol}:${hMergeInfo('C').endCol}). Klik untuk Unmerge.`
                                          : 'Sel PIC ini digabung (Merge) dengan baris di bawahnya. Klik untuk membatalkan merge.'}
                                      >
                                        <Split size={11} /> {hMergeInfo('C') ? `Merged ${hMergeInfo('C').startCol}:${hMergeInfo('C').endCol} (Unmerge)` : 'Merged (Unmerge)'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                </>
                              )}
                              <td
                                className={`sub-cell ${cellSelectClass('D', span)}`}
                                {...gridCellHandlers(si, ii, 'D', item.id, subExcelRow)}
                              >
                                <div className="sub-wrap">
                                  <Cell multiline aria-label={`Rumusan isian ${subi + 1} ${section.code}.${item.no}`} value={sub.label} onChange={(value) => patchSub({ label: value })} />
                                  <div className="sub-actions">
                                    <button
                                      type="button"
                                      title="Isian teks atau tanggal"
                                      aria-pressed={Boolean(sub.isTextInput)}
                                      className={sub.isTextInput ? 'on' : ''}
                                      onClick={() => patchSub({ isTextInput: !sub.isTextInput })}
                                    >
                                      <Settings2 size={11} /> Aa
                                    </button>
                                    <button type="button" title="Naikkan" disabled={subi === 0} onClick={() => editSubs(si, ii, (subs) => move(subs, subi, -1))}><ArrowUp size={12} /></button>
                                    <button type="button" title="Turunkan" disabled={subi === span - 1} onClick={() => editSubs(si, ii, (subs) => move(subs, subi, 1))}><ArrowDown size={12} /></button>
                                    <button
                                      type="button"
                                      title="Sisipkan isian di atas"
                                      onClick={() => editSubs(si, ii, (subs) => [...subs.slice(0, subi), newSub(subs.length + 1), ...subs.slice(subi)])}
                                    >
                                      <Plus size={12} />↑
                                    </button>
                                    <button
                                      type="button"
                                      title="Sisipkan isian di bawah"
                                      onClick={() => editSubs(si, ii, (subs) => [...subs.slice(0, subi + 1), newSub(subs.length + 1), ...subs.slice(subi + 1)])}
                                    >
                                      <Plus size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      title="Hapus isian"
                                      disabled={span <= 1}
                                      onClick={() => editSubs(si, ii, (subs) => subs.filter((_, index) => index !== subi))}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </div>
                                </div>
                              </td>
                              <td
                                className={`ref-cell sim ${refClass(excelERef, iRef)} ${result?.parsedSubs?.[subi]?.isInvalid ? 'sim-invalid' : ''} ${cellSelectClass('E', span)}`}
                                title={result?.parsedSubs?.[subi]?.validationError || `Sel ${excelERef}`}
                                {...(effectivePickMode ? pickHandlers(excelERef) : gridCellHandlers(si, ii, 'E', item.id, subExcelRow))}
                              >
                                <Cell
                                  aria-label={`Simulasi ${excelERef}`}
                                  aria-invalid={Boolean(result?.parsedSubs?.[subi]?.isInvalid)}
                                  className="right"
                                  value={simValues[sub.key]}
                                  placeholder={sub.placeholder && sub.placeholder !== '0' ? sub.placeholder : 'Isi angka'}
                                  onFocus={() => setActiveCellCoord(excelERef)}
                                  onChange={(value) => {
                                    recordCellEditUndoPoint(`sim:${sub.key}`);
                                    setSimValues((current) => ({ ...current, [sub.key]: value }));
                                  }}
                                />
                                {result?.parsedSubs?.[subi]?.isInvalid && (
                                  <div role="alert" className="sim-error-hint">
                                    {result.parsedSubs[subi].validationError || 'Format angka tidak valid'}
                                  </div>
                                )}
                              </td>
                              {subi === 0 && (
                                <>
                                  {!isColHidden('F') && (
                                  <td
                                    rowSpan={effBobotSpan}
                                    colSpan={effColSpan('F') > 1 ? effColSpan('F') : undefined}
                                    className={`ref-cell ${refClass(excelFRef, `${prefix}_B`)} ${cellSelectClass('F', effBobotSpan)}`}
                                    title={`Sel ${excelFRef}`}
                                    {...(effectivePickMode ? pickHandlers(excelFRef) : gridCellHandlers(si, ii, 'F', item.id, itemStartRow))}
                                  >
                                    <Cell
                                      type="number"
                                      min={section.isPenaltySection ? undefined : '0'}
                                      step="any"
                                      className="right"
                                      aria-label={`Bobot ${excelFRef}`}
                                      value={section.isPenaltySection ? -Math.abs(Number(item.bobot) || 0) : Math.abs(Number(item.bobot) || 0)}
                                      onFocus={() => setActiveCellCoord(excelFRef)}
                                      onChange={(value) => updateItem(si, ii, { bobot: value })}
                                    />
                                    {(effBobotSpan > span || effColSpan('F') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'F'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('F') ? `Unmerge ${hMergeInfo('F').startCol}:${hMergeInfo('F').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  {!isColHidden('G') && (
                                  <td
                                    rowSpan={effTargetSpan}
                                    colSpan={effColSpan('G') > 1 ? effColSpan('G') : undefined}
                                    className={`ref-cell ${refClass(excelGRef, `${prefix}_T`)} ${cellSelectClass('G', effTargetSpan)}`}
                                    title={`Sel ${excelGRef}`}
                                    {...(effectivePickMode ? pickHandlers(excelGRef) : gridCellHandlers(si, ii, 'G', item.id, itemStartRow))}
                                  >
                                    <Cell
                                      type="number"
                                      min="0"
                                      step="any"
                                      className="right"
                                      aria-label={`Target ${excelGRef}`}
                                      value={item.targetNum}
                                      onFocus={() => setActiveCellCoord(excelGRef)}
                                      onChange={(value) => updateItem(si, ii, { targetNum: value, targetDisplay: value === '' ? '' : formatIndonesianNumber(Number(value)) })}
                                    />
                                    {(effTargetSpan > span || effColSpan('G') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'G'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('G') ? `Unmerge ${hMergeInfo('G').startCol}:${hMergeInfo('G').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  {!isColHidden('H') && (
                                  <td
                                    rowSpan={effSatuanSpan}
                                    colSpan={effColSpan('H') > 1 ? effColSpan('H') : undefined}
                                    className={cellSelectClass('H', effSatuanSpan)}
                                    {...gridCellHandlers(si, ii, 'H', item.id, itemStartRow)}
                                  >
                                    <Cell
                                      aria-label={`Satuan ${section.code}.${item.no}`}
                                      className="center"
                                      value={item.satuan}
                                      onFocus={() => setActiveCellCoord(`H${itemStartRow}`)}
                                      onChange={(value) => updateItem(si, ii, { satuan: value })}
                                    />
                                    {(effSatuanSpan > span || effColSpan('H') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'H'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('H') ? `Unmerge ${hMergeInfo('H').startCol}:${hMergeInfo('H').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  {!isColHidden('I') && (
                                  <td
                                    rowSpan={effRumusSpan}
                                    colSpan={effColSpan('I') > 1 ? effColSpan('I') : undefined}
                                    className={`formula-cell ${cellSelectClass('I', effRumusSpan)}`}
                                    title={`Sel I${itemStartRow} · Klik untuk edit rumus di fx`}
                                    {...gridCellHandlers(si, ii, 'I', item.id, itemStartRow)}
                                  >
                                    <button
                                      type="button"
                                      className={`formula-preview ${hasError ? 'error' : ''}`}
                                      onClick={(ev) => {
                                        if (ev.shiftKey || rangeSelectMode) {
                                          selectGridCell(si, ii, 'I', item.id, itemStartRow, ev);
                                          return;
                                        }
                                        setSelectedId(item.id);
                                        setActiveCellCoord(`I${itemStartRow}`);
                                        window.requestAnimationFrame(() => formulaRef.current?.focus());
                                      }}
                                    >
                                      <span>
                                        {isDateType(item.calcType)
                                          ? CALC_TYPES[item.calcType].label
                                          : `=${stripEq(visibleExpr(item, itemExcelMeta, directory.legacyToExcel)) || '...'}`}
                                      </span>
                                    </button>
                                    {(effRumusSpan > span || effColSpan('I') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'I'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('I') ? `Unmerge ${hMergeInfo('I').startCol}:${hMergeInfo('I').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  {!isColHidden('J') && (
                                  <td
                                    rowSpan={effCapSpan}
                                    colSpan={effColSpan('J') > 1 ? effColSpan('J') : undefined}
                                    className={`result ref-cell ${effectivePickMode && !isSelected ? 'pickable' : ''} ${referencedCells.has(excelJRef) ? 'is-ref' : ''} ${cellSelectClass('J', effCapSpan)}`}
                                    style={{ color: capMeta.color }}
                                    title={`Sel ${excelJRef} (Capaian %)`}
                                    {...(effectivePickMode && !isSelected ? pickHandlers(excelJRef) : gridCellHandlers(si, ii, 'J', item.id, itemStartRow))}
                                  >
                                    {result?.ratioPercent == null ? '-' : `${formatIndonesianNumber(result.ratioPercent)}%`}
                                    {result?.ratioPercent != null && (
                                      <small style={{ color: capMeta.color, fontWeight: 700, textAlign: 'right' }}>{capMeta.label}</small>
                                    )}
                                    {(effCapSpan > span || effColSpan('J') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'J'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('J') ? `Unmerge ${hMergeInfo('J').startCol}:${hMergeInfo('J').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  {!isColHidden('K') && (
                                  <td
                                    rowSpan={effSkorSpan}
                                    colSpan={effColSpan('K') > 1 ? effColSpan('K') : undefined}
                                    className={`result ref-cell ${effectivePickMode && !isSelected ? 'pickable' : ''} ${referencedCells.has(excelKRef) ? 'is-ref' : ''} ${cellSelectClass('K', effSkorSpan)}`}
                                    title={`Sel ${excelKRef} (Skor Terbobot)`}
                                    {...(effectivePickMode && !isSelected ? pickHandlers(excelKRef) : gridCellHandlers(si, ii, 'K', item.id, itemStartRow))}
                                  >
                                    {formatIndonesianNumber(result?.weightedScore)}
                                    {result?.extraNote && <small title={result.extraNote}>{result.extraNote}</small>}
                                    {(effSkorSpan > span || effColSpan('K') > 1) && (
                                      <button
                                        type="button"
                                        className="ghost merge-unmerge-btn"
                                        onClick={(ev) => { ev.stopPropagation(); unmergeColGroupFromAnchor(si, ii, 'K'); }}
                                      >
                                        <Split size={11} /> {hMergeInfo('K') ? `Unmerge ${hMergeInfo('K').startCol}:${hMergeInfo('K').endCol}` : 'Unmerge'}
                                      </button>
                                    )}
                                  </td>
                                  )}
                                  <td rowSpan={span} className="act-cell">
                                    <div className="sheet-menu">
                                      <button
                                        type="button"
                                        className="ghost"
                                        aria-haspopup="menu"
                                        aria-expanded={menuFor === item.id}
                                        aria-label={`Aksi baris ${section.code}.${item.no}`}
                                        onClick={(event) => {
                                          if (menuFor === item.id) {
                                            setMenuFor(null);
                                            setMenuAnchor(null);
                                          } else {
                                            setPicPickerFor(null);
                                            setPicAnchor(null);
                                            setMenuAnchor(computePortalAnchor(event.currentTarget, 260, 420, 'right'));
                                            setMenuFor(item.id);
                                          }
                                        }}
                                      >
                                        <Ellipsis size={15} />
                                      </button>
                                      {menuFor === item.id && typeof document !== 'undefined' && createPortal(
                                        <div
                                          className="menu kpi-designer-portal-menu"
                                          role="menu"
                                          aria-label={`Menu aksi baris ${section.code}.${item.no}`}
                                          style={{
                                            top: `${menuAnchor?.top ?? 96}px`,
                                            left: `${menuAnchor?.left ?? 24}px`,
                                            maxHeight: `${menuAnchor?.maxHeight ?? 420}px`,
                                          }}
                                        >
                                          {[
                                            { icon: Plus, label: 'Sisipkan indikator di atas', run: () => insertRow(si, ii, false, 'above') },
                                            { icon: Plus, label: 'Sisipkan indikator di bawah', run: () => insertRow(si, ii, false, 'below') },
                                            { icon: Plus, label: 'Tambah sub-indikator (1a, 1b...)', run: () => addSubIndicator(si, ii) },
                                            { icon: Plus, label: 'Tambah isian', run: () => editSubs(si, ii, (subs) => [...subs, newSub(subs.length + 1)]) },
                                            {
                                              icon: GitMerge,
                                              label: item.hideExcelNo ? 'Unmerge Sel Nomor' : 'Merge Sel Nomor dg Baris Atas ↑',
                                              run: () => toggleMergeNo(si, ii, item),
                                              disabled: ii === 0,
                                            },
                                            {
                                              icon: GitMerge,
                                              label: item.hideIndikatorCell ? 'Unmerge Sel Indikator' : 'Merge Sel Indikator dg Baris Atas ↑',
                                              run: () => toggleMergeIndikator(si, ii, item),
                                              disabled: ii === 0,
                                            },
                                            {
                                              icon: Split,
                                              label: 'Batalkan Semua Merge Sel (Unmerge)',
                                              run: () => unmergeRowCells(si, ii, item),
                                              disabled: !item.hideExcelNo && !item.hideIndikatorCell && !(item.mergedUpCols?.length > 0) && !(item.horizontalMerges?.length > 0),
                                            },
                                            { icon: Copy, label: 'Duplikat baris', run: () => insertRow(si, ii, true) },
                                            { icon: ArrowUp, label: 'Pindah ke atas', run: () => editItems(si, (items) => renumberSectionItems(move(items, ii, -1))), disabled: ii === 0 },
                                            { icon: ArrowDown, label: 'Pindah ke bawah', run: () => editItems(si, (items) => renumberSectionItems(move(items, ii, 1))), disabled: ii === section.items.length - 1 },
                                            {
                                              icon: Trash2,
                                              label: 'Hapus baris',
                                              danger: true,
                                              run: () => deleteRowAt(si, ii, item.no),
                                            },
                                          ].map(({ icon: Icon, label, run, disabled, danger }) => (
                                            <button
                                              key={label}
                                              type="button"
                                              role="menuitem"
                                              disabled={disabled}
                                              className={danger ? 'danger' : ''}
                                              onClick={() => { run(); setMenuFor(null); setMenuAnchor(null); }}
                                            >
                                              <Icon size={13} /> {label}
                                            </button>
                                          ))}
                                        </div>,
                                        document.body,
                                      )}
                                    </div>
                                  </td>
                                </>
                              )}
                            </tr>
                          );
                        });
                      })}
                    </tbody>
                  );
                })}
                <tfoot>
                  <tr>
                    <td className="gutter">{excelRowMap.totalRows + 1}</td>
                    <td colSpan={COLUMNS.length - 1} className="total-label">Total skor simulasi</td>
                    <td className="result total">{formatIndonesianNumber(totalScore)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
              </fieldset>
            </HorizontalTableViewport>
            )}
            {!(isArchiveReadOnly || normalized.length === 0) && (
              <button type="button" className="designer-add" onClick={addSection}><Plus size={15} /> Tambah bagian KPI</button>
            )}
          </div>

          {showPanel && (
            <aside className="designer-aside" aria-label="Validasi, aturan PRP, dan riwayat" data-lenis-prevent>
              <section className="designer-panel">
                <h2><TriangleAlert size={15} /> Hasil Validasi Struktur</h2>
                <p>
                  <strong className="count-error">{errorCount} error wajib</strong> (memblokir kirim) ·{' '}
                  <strong className="count-warn">{warnCount} peringatan</strong> (tetap bisa dikirim).
                </p>
                {validation.issues.length ? (
                  <ul>
                    {validation.issues.map((issue, index) => {
                      const sectionIndex = issue.sectionCode ? normalized.findIndex((s) => s.code === issue.sectionCode) : -1;
                      const summary = sectionIndex >= 0 ? validation.sectionSummaries[sectionIndex] : null;
                      return (
                        <li key={`${issue.level}-${index}-${issue.message}`} className={issue.level}>
                          <span className="issue-tag">{issue.level === 'error' ? 'Error:' : 'Peringatan:'}</span>
                          {issue.itemId ? (
                            <button type="button" className="link" onClick={() => setSelectedId(issue.itemId)}><MousePointerClick size={12} /> {issue.message}</button>
                          ) : sectionIndex >= 0 ? (
                            <button type="button" className="link" onClick={() => focusSection(sectionIndex)}><MousePointerClick size={12} /> {issue.message}</button>
                          ) : issue.message}
                          {!isArchiveReadOnly && summary && !summary.matches && (
                            <button type="button" className="ghost fix" onClick={() => updateSection(sectionIndex, { totalWeight: summary.itemSum })}>
                              <Check size={12} /> Set bobot {issue.sectionCode} = {formatIndonesianNumber(summary.itemSum, 4)}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="valid"><CircleCheck size={13} /> Seluruh aturan struktur terpenuhi.</p>}
              </section>

              <section className="designer-panel">
                <h2><Settings2 size={15} /> Pengaturan Validasi Struktur (Admin PRP)</h2>
                <div className="rule-guide">
                  <strong>Cara kerja validasi:</strong> sistem memeriksa sintaks rumus <code>fx</code>, jumlah minimum isian, duplikasi kode, kesesuaian bobot bagian dan total, serta kelengkapan PIC. Admin PRP dapat mengatur apakah setiap aturan bersifat <strong>Peringatan</strong>, <strong>Wajib (Blokir Distribusi)</strong>, atau <strong>Nonaktif</strong>.
                </div>
                {isArchiveReadOnly && (
                  <p role="note">
                    Periode arsip hanya bisa dilihat. Pilih periode aktif atau draf untuk mengubah aturan validasi, karena aturan ini berlaku untuk semua periode.
                  </p>
                )}
                <fieldset disabled={isArchiveReadOnly} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
                <div className="rule-grid">
                  <label className="rule-field">
                    <span>Target Total Bobot Capaian Positif</span>
                    <input
                      name="rule_target_positive_weight"
                      type="number"
                      step="any"
                      min="1"
                      value={validationRules.targetPositiveWeight}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, targetPositiveWeight: e.target.value }))}
                    />
                  </label>
                  <label className="rule-field">
                    <span>Kebijakan Selisih Total Bobot</span>
                    <select
                      name="rule_total_weight_policy"
                      value={validationRules.totalWeightPolicy}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, totalWeightPolicy: e.target.value }))}
                    >
                      <option value="warn">Peringatan (Tetap Bisa Kirim)</option>
                      <option value="error">Wajib Tepat (Blokir Kirim)</option>
                      <option value="off">Nonaktif</option>
                    </select>
                  </label>
                  <label className="rule-field">
                    <span>Kebijakan Bobot Bagian vs Total Baris</span>
                    <select
                      name="rule_section_weight_policy"
                      value={validationRules.sectionWeightPolicy}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, sectionWeightPolicy: e.target.value }))}
                    >
                      <option value="warn">Peringatan (Tetap Bisa Kirim)</option>
                      <option value="error">Wajib Sama (Blokir Kirim)</option>
                      <option value="off">Nonaktif</option>
                    </select>
                  </label>
                  <button type="button" onClick={syncAllSectionWeightsToRows} style={{ width: '100%' }}>
                    <Check size={14} /> Samakan Semua Bobot Bagian ke Total Baris
                  </button>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                    <label className="rule-field">
                      <span>Maks. Bobot Penalti</span>
                      <input
                        name="rule_max_penalty_weight"
                        type="number"
                        step="any"
                        min="0"
                        value={validationRules.maxPenaltyWeight}
                        onChange={(e) => setValidationRules((prev) => ({ ...prev, maxPenaltyWeight: e.target.value }))}
                      />
                    </label>
                    <label className="rule-field">
                      <span>Kebijakan Penalti</span>
                      <select
                        name="rule_penalty_weight_policy"
                        value={validationRules.penaltyWeightPolicy}
                        onChange={(e) => setValidationRules((prev) => ({ ...prev, penaltyWeightPolicy: e.target.value }))}
                      >
                        <option value="off">Nonaktif</option>
                        <option value="warn">Peringatan</option>
                        <option value="error">Wajib (Blokir)</option>
                      </select>
                    </label>
                  </div>
                  <label className="rule-field">
                    <span>Kebijakan Kelengkapan PIC per Baris</span>
                    <select
                      name="rule_require_pic_policy"
                      value={validationRules.requirePicPolicy}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, requirePicPolicy: e.target.value }))}
                    >
                      <option value="off">Opsional (Tanpa Peringatan)</option>
                      <option value="warn">Peringatan bila PIC Kosong</option>
                      <option value="error">Wajib Ada PIC (Blokir Kirim)</option>
                    </select>
                  </label>
                  <label className="designer-check" style={{ marginTop: '0.15rem' }}>
                    <input
                      name="rule_require_evidence"
                      type="checkbox"
                      checked={Boolean(validationRules.requireEvidenceOnSubmit)}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, requireEvidenceOnSubmit: e.target.checked }))}
                    />
                    Wajib bukti capaian per baris saat unit submit
                  </label>
                  <label className="designer-check">
                    <input
                      name="rule_require_formula_text"
                      type="checkbox"
                      checked={Boolean(validationRules.requireFormulaText)}
                      onChange={(e) => setValidationRules((prev) => ({ ...prev, requireFormulaText: e.target.checked }))}
                    />
                    Peringatkan jika narasi rumusan kosong
                  </label>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
                    <button type="button" className="primary" onClick={handleSaveValidationRules} style={{ flex: '1 1 150px' }}>
                      <Check size={14} /> Simpan Aturan PRP
                    </button>
                    <button type="button" onClick={handleResetValidationRules}>
                      <RotateCcw size={14} /> Reset
                    </button>
                  </div>
                </div>
                </fieldset>
              </section>

              <section className="designer-panel">
                <h2><History size={15} /> Riwayat Snapshot Konfigurasi</h2>
                {history.length ? history.map((snapshot, index) => (
                  <div className="designer-history" key={`${snapshot.version}-${index}`}>
                    <span>v{snapshot.version}<small>{new Date(snapshot.publishedAt).toLocaleString('id-ID')}</small></span>
                    <button
                      type="button"
                      className="ghost"
                      title={isArchiveReadOnly ? 'Periode arsip bersifat hanya lihat (read-only)' : `Pulihkan v${snapshot.version} ke draft`}
                      disabled={!snapshot.sections || isArchiveReadOnly}
                      onClick={() => {
                        setConfirmState({
                          title: `Pulihkan Snapshot Konfigurasi v${snapshot.version}`,
                          message: `Pulihkan struktur tabel ke snapshot v${snapshot.version} (${new Date(snapshot.publishedAt).toLocaleString('id-ID')})? Perubahan draft saat ini akan digantikan oleh snapshot tersebut.`,
                          confirmLabel: 'Ya, Pulihkan Snapshot',
                          danger: false,
                          onConfirm: () => {
                            recordUndoPoint(sections, tableConfig);
                            const restored = migrate(clone(snapshot.sections));
                            hasUserEditedRef.current = true;
                            setHasUnsavedChanges(true);
                            setSections(restored);
                            setSimValues({});
                            notify(`Snapshot v${snapshot.version} dipulihkan ke draf lokal. Tekan "Sinkronkan Master Tabel" atau "Sync Baris Aktif" untuk menerapkan ke server, atau Undo untuk membatalkan.`);
                          },
                        });
                      }}
                    >
                      <RotateCcw size={14} /> Pulihkan
                    </button>
                  </div>
                )) : <p>Belum ada snapshot terpublikasi.</p>}
              </section>
            </aside>
          )}
        </div>
      )}

      {newPeriodModal && (() => {
        const modalNode = (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kpi-new-period-title"
            data-top-modal="true"
            onClick={(event) => {
              if (event.target === event.currentTarget) setNewPeriodModal(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1460,
              background: 'rgba(6, 44, 61, 0.56)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
          >
            <div
              style={{
                width: 'min(520px, 100%)',
                background: '#FFFFFF',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                boxShadow: '0 24px 48px rgba(7, 37, 52, 0.24)',
                padding: '1.4rem',
                display: 'grid',
                gap: '0.85rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <h3 id="kpi-new-period-title" style={{ margin: 0, fontSize: '1.08rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}>
                  Buat Periode / Tahun Evaluasi KPI Baru
                </h3>
                <button
                  type="button"
                  className="ghost"
                  aria-label="Tutup dialog periode baru"
                  onClick={() => setNewPeriodModal(null)}
                >
                  <X size={16} />
                </button>
              </div>
              <p style={{ margin: 0, fontSize: '0.79rem', color: '#334155', lineHeight: 1.5 }}>
                Struktur tabel periode baru bersifat <strong>independen</strong> (boleh sama atau berbeda sepenuhnya dari tahun sebelumnya) tanpa mengubah maupun menghapus data periode historis.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: '0.65rem' }}>
                <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.73rem', fontWeight: 700, color: '#072534' }}>
                  Tahun / Kode Periode
                  <input
                    name="new_period_code"
                    className="ent-input"
                    style={{ minHeight: '42px' }}
                    placeholder="Contoh: 2027"
                    value={newPeriodModal.period}
                    onChange={(e) => setNewPeriodModal((prev) => ({ ...prev, period: e.target.value }))}
                  />
                </label>
                <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.73rem', fontWeight: 700, color: '#072534' }}>
                  Nama / Label Periode
                  <input
                    name="new_period_label"
                    className="ent-input"
                    style={{ minHeight: '42px' }}
                    placeholder="Contoh: Tahun Akademik 2026/2027"
                    value={newPeriodModal.label}
                    onChange={(e) => setNewPeriodModal((prev) => ({ ...prev, label: e.target.value }))}
                  />
                </label>
              </div>
              <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.73rem', fontWeight: 700, color: '#072534' }}>
                Sumber Struktur Tabel Awal
                <select
                  name="new_period_source_mode"
                  className="ent-select"
                  style={{ minHeight: '42px' }}
                  value={newPeriodModal.sourceMode}
                  onChange={(e) => setNewPeriodModal((prev) => ({ ...prev, sourceMode: e.target.value }))}
                >
                  <option value="clone">Salin Struktur Excel dari Periode Sebelumnya (bisa diubah bebas setelah disalin)</option>
                  <option value="default">Mulai dari Templat Standar ITPLN</option>
                  <option value="blank">Mulai dari Tabel Kosong Fleksibel (1 Perspektif, 1 Baris)</option>
                </select>
              </label>
              {newPeriodModal.sourceMode === 'clone' && (
                <label style={{ display: 'grid', gap: '0.25rem', fontSize: '0.73rem', fontWeight: 700, color: '#072534' }}>
                  Salin dari Periode
                  <select
                    name="new_period_source_period"
                    className="ent-select"
                    style={{ minHeight: '42px' }}
                    value={newPeriodModal.sourcePeriod}
                    onChange={(e) => setNewPeriodModal((prev) => ({ ...prev, sourcePeriod: e.target.value }))}
                  >
                    {periodsList.map((p) => {
                      const val = p.year || p.id;
                      const pName = formatPeriodDisplayName(p);
                      const yrHint = String(p.end || p.start || '').match(/\b(20\d{2})\b/)?.[1] || '';
                      return (
                        <option key={p.id || val} value={val}>
                          {yrHint && !pName.includes(yrHint) ? `${pName} (${yrHint})` : pName}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
              <label className="designer-check">
                <input
                  type="checkbox"
                  name="new_period_open_now"
                  checked={Boolean(newPeriodModal.openImmediately)}
                  onChange={(e) => setNewPeriodModal((prev) => ({ ...prev, openImmediately: e.target.checked }))}
                />
                Langsung buka periode ini untuk input unit (arsipkan periode aktif lama secara otomatis)
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
                <button
                  type="button"
                  className="ghost"
                  style={{ minHeight: '42px', padding: '0.4rem 0.9rem', border: '1px solid #B8CAD4', borderRadius: '6px' }}
                  onClick={() => setNewPeriodModal(null)}
                >
                  <X size={14} /> Batal
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={sending}
                  style={{ minHeight: '42px', padding: '0.4rem 0.95rem', borderRadius: '6px' }}
                  onClick={handleCreateNewPeriod}
                >
                  <CalendarPlus size={14} /> {sending ? 'Menyimpan ke Server...' : 'Buat & Buka di Desainer'}
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
      })()}

      {confirmState && (() => {
        const confirmNode = (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kpi-designer-confirm-title"
            data-top-modal="true"
            onClick={(event) => {
              if (event.target === event.currentTarget) setConfirmState(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1450,
              background: 'rgba(6, 44, 61, 0.56)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
          >
            <div
              style={{
                width: 'min(520px, 100%)',
                background: '#FFFFFF',
                borderRadius: '10px',
                border: '1px solid #D8E4EA',
                boxShadow: '0 24px 48px rgba(7, 37, 52, 0.22)',
                padding: '1.35rem',
              }}
            >
              <h3
                id="kpi-designer-confirm-title"
                style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontFamily: 'Outfit, sans-serif', color: '#072534' }}
              >
                {confirmState.title}
              </h3>
              <p style={{ margin: '0 0 1.15rem', fontSize: '0.84rem', lineHeight: 1.55, color: '#334155', whiteSpace: 'pre-line' }}>
                {confirmState.message}
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="ghost"
                  style={{ minHeight: '44px', padding: '0.45rem 0.9rem', border: '1px solid #B8CAD4', borderRadius: '6px' }}
                  onClick={() => setConfirmState(null)}
                >
                  <X size={14} /> Batal
                </button>
                {confirmState.secondaryLabel && (
                  <button
                    type="button"
                    className={confirmState.secondaryDanger ? 'danger-outline' : 'ghost'}
                    style={{
                      minHeight: '44px',
                      padding: '0.45rem 0.9rem',
                      borderRadius: '6px',
                      border: confirmState.secondaryDanger ? '1px solid #FCA5A5' : '1px solid #B8CAD4',
                      background: confirmState.secondaryDanger ? '#FEF2F2' : '#FFFFFF',
                      color: confirmState.secondaryDanger ? '#991B1B' : '#072534',
                      fontWeight: 700,
                    }}
                    onClick={() => {
                      const fn = confirmState.onSecondary;
                      setConfirmState(null);
                      fn?.();
                    }}
                  >
                    {confirmState.secondaryDanger ? <Trash2 size={14} /> : <RotateCcw size={14} />}
                    {confirmState.secondaryLabel}
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  style={{
                    minHeight: '44px',
                    padding: '0.45rem 0.95rem',
                    borderRadius: '6px',
                    background: confirmState.danger ? '#991B1B' : '#094E68',
                    borderColor: confirmState.danger ? '#991B1B' : '#094E68',
                    color: '#FFFFFF',
                  }}
                  onClick={() => {
                    const fn = confirmState.onConfirm;
                    setConfirmState(null);
                    fn?.();
                  }}
                >
                  {confirmState.danger ? <Trash2 size={14} /> : <Check size={14} />}
                  {confirmState.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(confirmNode, document.body) : confirmNode;
      })()}
    </div>
  );
}
