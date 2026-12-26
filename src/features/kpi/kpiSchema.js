/**
 * Skema, master PIC, kalkulasi, validasi struktur, dan penyimpanan konfigurasi tabel KPI.
 * Dipakai bersama oleh lembar kerja operasional unit/PIC dan Desainer Tabel KPI (Superadmin PRP).
 */

import { compileFormula, evaluateKpiFormula, validateKpiFormula } from './formulaEngine.js';
import { readScopedJson, writeScopedJson } from '../../lib/scopedStorage.js';

export const KPI_CONFIG_KEY = 'prp_kpi_config';
export const KPI_DRAFT_KEY = 'prp_kpi_draft';
export const KPI_HISTORY_KEY = 'prp_kpi_history';
export const KPI_LIVE_SYNC_KEY = 'prp_kpi_live_sync';
export const KPI_VALIDATION_RULES_KEY = 'prp_kpi_validation_rules';
export const KPI_CONFIG_EVENT = 'prp-kpi-config-updated';

export const KPI_COLUMN_LETTERS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K']);
export const DEFAULT_KPI_COLUMN_HEADERS = Object.freeze({
  A: 'No',
  B: 'Indikator kinerja',
  C: 'PIC',
  D: 'Rumusan isian',
  E: 'Isian (simulasi)',
  F: 'Bobot',
  G: 'Target',
  H: 'Satuan',
  I: 'Rumus',
  J: 'Capaian',
  K: 'Skor',
});
export const MERGEABLE_VERTICAL_COLS = Object.freeze(['A', 'B', 'C', 'F', 'G', 'H', 'I', 'J', 'K']);
export const MERGEABLE_HORIZONTAL_BLOCKS = Object.freeze([
  Object.freeze(['A', 'B', 'C']),
  Object.freeze(['F', 'G', 'H', 'I', 'J', 'K']),
]);

export function getHorizontalMergeBlockForCols(cols = []) {
  const cleanCols = Array.isArray(cols)
    ? [...new Set(cols.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))]
    : [];
  if (cleanCols.length < 2) return null;
  for (const block of MERGEABLE_HORIZONTAL_BLOCKS) {
    if (cleanCols.every((c) => block.includes(c))) {
      const idxs = cleanCols.map((c) => block.indexOf(c)).sort((a, b) => a - b);
      const contiguous = block.slice(idxs[0], idxs[idxs.length - 1] + 1);
      return {
        block,
        startCol: contiguous[0],
        endCol: contiguous[contiguous.length - 1],
        cols: contiguous,
      };
    }
  }
  return null;
}

export function normalizeItemHorizontalMerges(rawMerges = []) {
  if (!Array.isArray(rawMerges) || rawMerges.length === 0) return [];
  const candidates = [];
  rawMerges.forEach((m) => {
    if (!m || typeof m !== 'object') return;
    const startCol = String(m.startCol || '').trim().toUpperCase();
    const endCol = String(m.endCol || '').trim().toUpperCase();
    if (!startCol || !endCol || startCol === endCol) return;
    const resolved = getHorizontalMergeBlockForCols([startCol, endCol]);
    if (!resolved || resolved.cols.length < 2) return;
    candidates.push({
      startCol: resolved.startCol,
      endCol: resolved.endCol,
      startIdx: KPI_COLUMN_LETTERS.indexOf(resolved.startCol),
      endIdx: KPI_COLUMN_LETTERS.indexOf(resolved.endCol),
    });
  });
  candidates.sort((a, b) => a.startIdx - b.startIdx || b.endIdx - a.endIdx);
  const occupied = new Set();
  const result = [];
  candidates.forEach((c) => {
    for (let idx = c.startIdx; idx <= c.endIdx; idx += 1) {
      if (occupied.has(idx)) return;
    }
    for (let idx = c.startIdx; idx <= c.endIdx; idx += 1) {
      occupied.add(idx);
    }
    result.push({ startCol: c.startCol, endCol: c.endCol });
  });
  return result;
}

export function normalizeKpiTableConfig(rawConfig = null) {
  const srcHeaders = rawConfig?.columnHeaders && typeof rawConfig.columnHeaders === 'object'
    ? rawConfig.columnHeaders
    : {};
  const columnHeaders = {};
  KPI_COLUMN_LETTERS.forEach((letter) => {
    const val = String(srcHeaders[letter] ?? '').trim();
    columnHeaders[letter] = val ? val.slice(0, 64) : DEFAULT_KPI_COLUMN_HEADERS[letter];
  });
  const rawMerges = Array.isArray(rawConfig?.customMerges) ? rawConfig.customMerges : [];
  const seenIds = new Set();
  const customMerges = [];
  rawMerges.forEach((m, idx) => {
    if (!m || typeof m !== 'object') return;
    const startCol = String(m.startCol || '').trim().toUpperCase();
    const endCol = String(m.endCol || '').trim().toUpperCase();
    const c1 = KPI_COLUMN_LETTERS.indexOf(startCol);
    const c2 = KPI_COLUMN_LETTERS.indexOf(endCol);
    if (c1 < 0 || c2 < 0) return;
    const startItemId = String(m.startItemId || '').trim();
    const endItemId = String(m.endItemId || startItemId).trim();
    if (!startItemId) return;
    const id = String(m.id || `mrg_${idx}_${startItemId}_${startCol}_${endCol}`);
    if (seenIds.has(id)) return;
    seenIds.add(id);
    customMerges.push({
      id,
      sectionCode: String(m.sectionCode || '').trim(),
      startItemId,
      endItemId,
      startCol: KPI_COLUMN_LETTERS[Math.min(c1, c2)],
      endCol: KPI_COLUMN_LETTERS[Math.max(c1, c2)],
      label: typeof m.label === 'string' ? m.label : '',
    });
  });
  return { columnHeaders, customMerges };
}

export const MASTER_KPI_PICS = Object.freeze([
  { code: 'PPA', name: 'Pusat Pelayanan Akademik (PPA)', category: 'units' },
  { code: 'BAKT', name: 'Biro Akuntansi (BAKT)', category: 'bureaus' },
  { code: 'BAG', name: 'Biro Anggaran (BAG)', category: 'bureaus' },
  { code: 'BKU', name: 'Biro Keuangan (BKU)', category: 'bureaus' },
  { code: 'PJM', name: 'Pusat Jaminan Mutu (PJM)', category: 'units' },
  { code: 'PRP', name: 'Pusat Perencanaan dan Pengembangan (PRP)', category: 'teams' },
  { code: 'BPKA', name: 'Biro Pengembangan Karir & Alumni (BPKA)', category: 'bureaus' },
  { code: 'BKK', name: 'Biro Kemahasiswaan & Konseling (BKK)', category: 'bureaus' },
  { code: 'BKAI', name: 'Biro Kerja Sama Akademik Internasional (BKAI)', category: 'bureaus' },
  { code: 'BPIK', name: 'Biro Pemasaran, Informasi & Komunikasi (BPIK)', category: 'bureaus' },
  { code: 'BKM', name: 'Biro Kemahasiswaan (BKM)', category: 'bureaus' },
  { code: 'BSAR', name: 'Biro Sarana & Prasarana (BSAR)', category: 'bureaus' },
  { code: 'BPAD', name: 'Biro Pengelolaan Aset & Dukungan (BPAD)', category: 'bureaus' },
  { code: 'FAK', name: 'Fakultas & Program Studi (FAK)', category: 'faculties' },
  { code: 'LPPM', name: 'Lembaga Penelitian & Pengabdian kepada Masyarakat (LPPM)', category: 'units' },
  { code: 'SDM', name: 'Bagian Sumber Daya Manusia (SDM)', category: 'bureaus' },
  { code: 'BSDM', name: 'Biro Sumber Daya Manusia (BSDM)', category: 'bureaus' },
  { code: 'BKAN', name: 'Biro Kerja Sama Akademik Nasional (BKAN)', category: 'bureaus' },
  { code: 'BPTI', name: 'Biro Pengembangan Teknologi Informasi (BPTI)', category: 'bureaus' },
  { code: 'SPI', name: 'Satuan Pengawasan Internal (SPI)', category: 'teams' },
  { code: 'Akuntansi', name: 'Tim Akuntansi & Pelaporan (Akuntansi)', category: 'teams' },
  { code: 'WBS', name: 'Unit Kepatuhan & Whistleblowing System (WBS)', category: 'teams' },
]);

const CANONICAL_PIC_MAP = new Map(MASTER_KPI_PICS.map((entry) => [entry.code.toLowerCase(), entry.code]));

const readJSON = (key, fallback) => readScopedJson(key, fallback);

export function extractPicCodeFromOrgEntry(entryText) {
  const raw = String(entryText ?? '').trim();
  if (!raw) return '';
  const parenMatch = raw.match(/\(([A-Za-z0-9_-]{2,20})\)\s*$/);
  if (parenMatch) {
    const candidate = parenMatch[1].trim();
    return CANONICAL_PIC_MAP.get(candidate.toLowerCase()) || candidate;
  }
  const canonical = CANONICAL_PIC_MAP.get(raw.toLowerCase());
  if (canonical) return canonical;
  if (/^[A-Za-z0-9_-]{2,16}$/.test(raw)) return raw;
  const words = raw.split(/\s+/).filter((word) => /^[A-Za-z]/.test(word) && !/^(dan|&|di|ke|dari|untuk|pada)$/i.test(word));
  if (words.length >= 2) {
    const acronym = words.map((word) => word[0].toUpperCase()).join('').slice(0, 8);
    return CANONICAL_PIC_MAP.get(acronym.toLowerCase()) || acronym;
  }
  return raw.slice(0, 12).toUpperCase();
}

export function readMasterPicCatalog() {
  const map = new Map(MASTER_KPI_PICS.map((entry) => [entry.code.toLowerCase(), { ...entry }]));
  const org = readJSON('prp_organization', { units: [], faculties: [], bureaus: [], teams: [] });
  ['units', 'faculties', 'bureaus', 'teams'].forEach((category) => {
    const list = Array.isArray(org?.[category]) ? org[category] : [];
    list.forEach((rawEntry) => {
      if (rawEntry && typeof rawEntry === 'object') {
        const rawCode = String(rawEntry.code ?? '').trim();
        const rawName = String(rawEntry.name ?? '').trim();
        const code = (rawCode ? (CANONICAL_PIC_MAP.get(rawCode.toLowerCase()) || rawCode) : extractPicCodeFromOrgEntry(rawName));
        if (!code) return;
        const key = code.toLowerCase();
        const existing = map.get(key);
        map.set(key, {
          code: existing?.code || code,
          name: rawName || existing?.name || code,
          category,
          picEmail: rawEntry.picEmail || existing?.picEmail || '',
        });
        return;
      }
      const label = String(rawEntry ?? '').trim();
      const code = extractPicCodeFromOrgEntry(label);
      if (!code) return;
      const key = code.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { code, name: label, category });
      }
    });
  });
  return [...map.values()];
}

export function normalizePicCode(token) {
  const cleaned = String(token ?? '').trim();
  if (!cleaned) return '';
  const fromMaster = CANONICAL_PIC_MAP.get(cleaned.toLowerCase());
  if (fromMaster) return fromMaster;
  const dynamicCatalog = readMasterPicCatalog();
  const fromCatalog = dynamicCatalog.find((entry) => entry.code.toLowerCase() === cleaned.toLowerCase());
  if (fromCatalog) return fromCatalog.code;
  return cleaned;
}

export function normalizePicCodes(input) {
  const rawTokens = Array.isArray(input)
    ? input.flatMap((entry) => String(entry ?? '').split(/[,;/+&]|\bdan\b/i))
    : String(input ?? '').split(/[,;/+&]|\bdan\b/i);
  const seen = new Set();
  const result = [];
  rawTokens.forEach((token) => {
    const normalized = normalizePicCode(token);
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    result.push(normalized);
  });
  return result;
}

export function formatPicDisplay(pics, customDisplay = '') {
  const normalized = normalizePicCodes(pics);
  const trimmedCustom = String(customDisplay ?? '').trim();
  if (trimmedCustom) {
    const fromCustom = normalizePicCodes(trimmedCustom);
    const sameLength = fromCustom.length === normalized.length;
    const sameCodes = sameLength && fromCustom.every((code, idx) => code.toLowerCase() === normalized[idx].toLowerCase());
    if (sameCodes) return trimmedCustom;
  }
  return normalized.join(', ');
}

export function resolveItemPicRoles(item) {
  const allFromItem = normalizePicCodes(item?.pics?.length ? item.pics : (item?.picDisplay ?? []));
  const explicitPrimary = normalizePicCode(item?.primaryPic ?? '');
  const primaryPic = explicitPrimary || allFromItem[0] || '';
  const rawCoPics = item?.coPics !== undefined
    ? normalizePicCodes(item.coPics)
    : allFromItem.slice(primaryPic ? 1 : 0);
  const coPics = rawCoPics.filter((code) => code.toLowerCase() !== primaryPic.toLowerCase());
  const allPics = primaryPic ? [primaryPic, ...coPics] : [...coPics];
  const displayLabel = primaryPic
    ? (coPics.length > 0 ? `${primaryPic} (Co-PIC: ${coPics.join(', ')})` : primaryPic)
    : '-';
  return { primaryPic, coPics, allPics, displayLabel };
}

export function getKpiAchievementMeta(ratioPercent, { isPenaltySection = false } = {}) {
  if (ratioPercent === null || ratioPercent === undefined || !Number.isFinite(Number(ratioPercent))) {
    const statusText = 'Belum Terisi';
    return {
      tone: 'empty',
      tier: 'empty',
      color: '#475569',
      statusText,
      label: statusText,
      thresholdLabel: 'Menunggu Isian',
      needsEvaluation: false,
      evaluationNote: 'Menunggu pengisian data realisasi',
    };
  }
  const pct = Number(ratioPercent);
  if (pct >= 100) {
    const statusText = isPenaltySection ? 'Patuh (100%)' : 'Tercapai';
    return {
      tone: 'green',
      tier: 'green',
      color: '#166534',
      statusText,
      label: statusText,
      thresholdLabel: 'Hijau (>= 100% · Memenuhi Target Standar)',
      needsEvaluation: false,
      evaluationNote: 'Memenuhi standar target 100%',
    };
  }
  if (pct >= 90) {
    const statusText = 'Perhatian · Perlu Evaluasi';
    return {
      tone: 'yellow',
      tier: 'yellow',
      color: '#92400E',
      statusText,
      label: statusText,
      thresholdLabel: 'Kuning (90% - 99% · Perlu Evaluasi < 100%)',
      needsEvaluation: true,
      evaluationNote: 'Capaian di bawah target standar 100%, ditandai untuk evaluasi',
    };
  }
  const statusText = isPenaltySection ? 'Kena Penalti · Perlu Evaluasi' : 'Di Bawah Target · Perlu Evaluasi';
  return {
    tone: 'red',
    tier: 'red',
    color: '#B91C1C',
    statusText,
    label: statusText,
    thresholdLabel: 'Merah (< 90% · Perlu Evaluasi < 100%)',
    needsEvaluation: true,
    evaluationNote: 'Capaian di bawah target standar 100%, wajib dievaluasi',
  };
}

export function getUserPicCodes(user) {
  if (!user) return [];
  if (Array.isArray(user.picCodes) && user.picCodes.length > 0) {
    return normalizePicCodes(user.picCodes);
  }
  if (typeof user.picCode === 'string' && user.picCode.trim()) {
    return normalizePicCodes(user.picCode);
  }
  if (typeof user.unit === 'string' && user.unit.trim()) {
    const paren = user.unit.match(/\(([A-Za-z0-9_,\s-]+)\)/);
    if (paren) return normalizePicCodes(paren[1]);
    const direct = CANONICAL_PIC_MAP.get(user.unit.trim().toLowerCase());
    if (direct) return [direct];
  }
  return [];
}

export function canUserEditKpiItem(item, user) {
  if (!user || user.status === 'Nonaktif') return false;
  if (user.role === 'superadmin_prp') return true;
  const { primaryPic } = resolveItemPicRoles(item);
  // Akun SPI hanya berwenang mengisi baris indikator milik unit SPI sendiri (primaryPic === 'SPI') apabila memiliki picCodes SPI.
  if (user.role === 'spi') {
    if (!primaryPic || primaryPic.toLowerCase() !== 'spi') return false;
    const spiPics = new Set((Array.isArray(user.picCodes) ? user.picCodes : []).map((code) => String(code || '').trim().toLowerCase()));
    return spiPics.has('spi');
  }
  const hasKpiAuthority = !user.role || user.role === 'kpi_only' || user.role === 'dual';
  // Baris tanpa penugasan PIC spesifik tetap dapat diisi akun KPI/Dual pada formulir umum.
  if (!primaryPic) return hasKpiAuthority;
  if (!hasKpiAuthority) return false;
  const userPics = new Set(getUserPicCodes(user).map((code) => code.toLowerCase()));
  if (userPics.size === 0) return false;
  // Hanya 1 PIC Utama yang memiliki wewenang pengisian dokumen; Co-PIC bersifat kolaborator informasi.
  return userPics.has(primaryPic.toLowerCase());
}

export function isUserCoPicOnKpiItem(item, user) {
  if (!user || user.status === 'Nonaktif') return false;
  const { coPics } = resolveItemPicRoles(item);
  if (!coPics.length) return false;
  const userPics = new Set(getUserPicCodes(user).map((code) => code.toLowerCase()));
  return coPics.some((code) => userPics.has(code.toLowerCase()));
}

export function parseIndonesianNumber(input) {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  const raw = String(input).trim();
  if (!raw) return null;

  let s = raw.replace(/^rp\.?\s*/i, '').replace(/%\s*$/, '').trim();
  if (!s || /[a-zA-Z]/.test(s)) return null;

  if (s.includes('.') && s.includes(',')) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    const commaCount = (s.match(/,/g) || []).length;
    s = commaCount > 1 ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (s.includes('.')) {
    const dotCount = (s.match(/\./g) || []).length;
    if (dotCount > 1) {
      s = s.replace(/\./g, '');
    }
  }

  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

export function computeKpiMaxPositiveScore(sections = []) {
  if (!Array.isArray(sections) || sections.length === 0) return 100;
  let total = 0;
  for (const sec of sections) {
    if (!sec || sec.isPenaltySection) continue;
    const items = Array.isArray(sec.items) ? sec.items : [];
    const itemSum = items.reduce((sum, it) => {
      const b = Number(it?.bobot);
      return Number.isFinite(b) && b > 0 ? sum + b : sum;
    }, 0);
    if (itemSum > 0) {
      total += itemSum;
    } else {
      const secW = Number(sec.totalWeight);
      if (Number.isFinite(secW) && secW > 0) total += secW;
    }
  }
  const rounded = Number(total.toFixed(2));
  return rounded > 0 ? rounded : 100;
}

export function clampInstitutionTotalScore(rawTotal, maxPositive = 100) {
  const n = Number(rawTotal) || 0;
  const upper = Math.max(100, Number(maxPositive) || 100);
  return Math.min(upper, Math.max(-25, n));
}

const MONTH_MAP = {
  jan: 0, januari: 0, january: 0,
  feb: 1, februari: 1, february: 1,
  mar: 2, maret: 2, march: 2,
  apr: 3, april: 3,
  mei: 4, may: 4,
  jun: 5, juni: 5, june: 5,
  jul: 6, juli: 6, july: 6,
  agu: 7, agustus: 7, aug: 7, august: 7,
  sep: 8, september: 8,
  okt: 9, oktober: 9, oct: 9, october: 9,
  nov: 10, november: 10,
  des: 11, desember: 11, dec: 11, december: 11,
};

function makeStrictDate(year, monthIndex, day) {
  if (!Number.isInteger(year) || !Number.isInteger(monthIndex) || !Number.isInteger(day)) return null;
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
  const dt = new Date(year, monthIndex, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== monthIndex || dt.getDate() !== day) return null;
  return dt;
}

export function parseFlexibleDate(input) {
  if (!input) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) return makeStrictDate(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));

  const textMatch = raw.replace(/,/g, '').match(/^(\d{1,2})[\s\-/]+([a-zA-Z]+)[\s\-/]+(\d{2,4})$/);
  if (textMatch) {
    let year = Number(textMatch[3]);
    if (year < 100) year += 2000;
    const month = MONTH_MAP[textMatch[2].toLowerCase()];
    if (month !== undefined) return makeStrictDate(year, month, Number(textMatch[1]));
  }

  const monthYearMatch = raw.replace(/,/g, '').match(/^([a-zA-Z]+)[\s\-/]+(\d{2,4})$/);
  if (monthYearMatch) {
    let year = Number(monthYearMatch[2]);
    if (year < 100) year += 2000;
    const month = MONTH_MAP[monthYearMatch[1].toLowerCase()];
    if (month !== undefined) return new Date(year, month + 1, 0);
  }

  const dmyMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmyMatch) {
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    return makeStrictDate(year, Number(dmyMatch[2]) - 1, Number(dmyMatch[1]));
  }

  return null;
}

export function formatIndonesianNumber(num, maxDecimals = 2) {
  if (num === null || num === undefined || !Number.isFinite(num)) return '-';
  return num.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: maxDecimals });
}

export const CALC_TYPES = {
  custom: {
    label: 'Rumus bebas (ala Excel)',
    expression: 'Tulis sesuai kolom & baris Excel, mis. =E3/E4*100, =E15/G15*100, atau =SUM(E18:E23)/E24*100',
    minInputs: 1,
  },
  single_target: {
    label: 'Realisasi / Target (E / G)',
    expression: 'Capaian = Sel Isian (E) / Sel Target (G) x 100%',
    minInputs: 1,
    needsTarget: true,
  },
  ratio_two: {
    label: 'Rasio dua baris isian (E1 / E2)',
    expression: 'Capaian = Sel Isian Atas (E) / Sel Isian Bawah (E) x 100%',
    minInputs: 2,
  },
  ratio_target_pct: {
    label: 'Rasio isian terhadap target %',
    expression: 'Capaian = (Sel Isian Atas / Sel Isian Bawah x 100%) / Sel Target (G) x 100%',
    minInputs: 2,
    needsTarget: true,
  },
  ratio_inverse_target_pct: {
    label: 'Efisiensi rasio terhadap batas target % (makin rendah makin baik)',
    expression: 'Capaian = 100% jika Rasio <= Target (G); atau (Target / Rasio) x 100%',
    minInputs: 2,
    needsTarget: true,
  },
  sum_two_target: {
    label: 'Jumlah dua isian / Target',
    expression: 'Capaian = (Sel Isian Atas + Sel Isian Bawah) / Sel Target (G) x 100%',
    minInputs: 2,
    needsTarget: true,
  },
  tracer_study: {
    label: 'Tracer study (6 komponen + responden)',
    expression: 'Capaian = (SUM 6 Sel Isian / Sel Responden) / Sel Target (G) x 100%',
    minInputs: 7,
    needsTarget: true,
  },
  primary_with_meta: {
    label: 'Isian utama + keterangan',
    expression: 'Capaian = Sel Isian Utama (E) / Sel Target (G) x 100%',
    minInputs: 2,
    needsTarget: true,
  },
  compliance_date_single: {
    label: 'Kepatuhan tanggal (1 batas waktu)',
    expression: 'Penalti penuh jika tanggal isian melewati batas waktu',
    minInputs: 1,
    needsDeadline: 1,
    penalty: true,
    textInput: true,
  },
  compliance_date_dual: {
    label: 'Kepatuhan tanggal (2 semester)',
    expression: 'Penalti setengah bobot untuk setiap semester yang terlambat',
    minInputs: 2,
    needsDeadline: 2,
    penalty: true,
    textInput: true,
  },
  compliance_integration_pct: {
    label: 'Kepatuhan persentase (target 100%)',
    expression: 'Penalti = (100% - Sel Isian E) x Bobot (F)',
    minInputs: 1,
    penalty: true,
  },
  compliance_audit_ratio: {
    label: 'Rasio temuan audit belum ditindaklanjuti',
    expression: 'Penalti = (Sel Isian Atas / Sel Isian Bawah) x Bobot (F)',
    minInputs: 2,
    penalty: true,
  },
};

/**
 * Rumus ekuivalen untuk preset non-tanggal agar PRP dapat beralih ke rumus bebas tanpa menulis dari nol.
 */
export const PRESET_FORMULA_EXPR = {
  single_target: 'I1/T*100',
  ratio_two: 'I1/I2*100',
  ratio_target_pct: '(I1/I2*100)/T*100',
  ratio_inverse_target_pct: 'IF(I1/I2*100<=T;100;T/(I1/I2*100)*100)',
  sum_two_target: '(I1+I2)/T*100',
  tracer_study: 'SUM(I1;I2;I3;I4;I5;I6)/I7*100/T*100',
  primary_with_meta: 'I1/T*100',
  compliance_integration_pct: 'I1',
  compliance_audit_ratio: '100-I1/I2*100',
};

/**
 * Menghasilkan ekspresi rumus dalam koordinat kolom & baris Excel murni (E, F, G)
 * sesuai posisi baris indikator pada tabel (mis. E3/E4*100 atau E25/G25*100).
 */
export function formatPresetExcelFormula(calcType, itemExcelMeta = null) {
  const startRow = itemExcelMeta?.startRow || 3;
  const subRows = itemExcelMeta?.subRows?.length ? itemExcelMeta.subRows : [startRow, startRow + 1];
  const r = (idx) => subRows[idx] ?? (startRow + idx);
  const g = `G${startRow}`;

  switch (calcType) {
    case 'single_target':
    case 'primary_with_meta':
      return `E${r(0)}/${g}*100`;
    case 'ratio_two':
      return `E${r(0)}/E${r(1)}*100`;
    case 'ratio_target_pct':
      return `(E${r(0)}/E${r(1)}*100)/${g}*100`;
    case 'ratio_inverse_target_pct':
      return `IF(E${r(0)}/E${r(1)}*100<=${g};100;${g}/(E${r(0)}/E${r(1)}*100)*100)`;
    case 'sum_two_target':
      return `(E${r(0)}+E${r(1)})/${g}*100`;
    case 'tracer_study':
      return `SUM(E${r(0)}:E${r(5)})/E${r(6)}*100/${g}*100`;
    case 'compliance_integration_pct':
      return `MIN(100;MAX(0;E${r(0)}))`;
    case 'compliance_audit_ratio':
      return `100-E${r(0)}/E${r(1)}*100`;
    default:
      return '';
  }
}

/**
 * Menerjemahkan token lama (I1, I2, T, B, atau A1A_I1) menjadi koordinat sel Excel murni (E3, E4, G3, F3).
 */
export function toExcelFormulaExpr(expr, itemExcelMeta = null, legacyToExcelMap = null) {
  const raw = String(expr ?? '').trim().replace(/^=\s*/, '');
  if (!raw) return '';
  const startRow = itemExcelMeta?.startRow || 3;
  const subRows = itemExcelMeta?.subRows?.length ? itemExcelMeta.subRows : [startRow];

  // Ekspansi rentang lokal lama seperti I1:I6 menjadi E18:E23
  const rangeExpanded = raw.replace(/\bI(\d+)\s*:\s*I(\d+)\b/gi, (_, a, b) => {
    const rA = subRows[Number(a) - 1] ?? (startRow + Number(a) - 1);
    const rB = subRows[Number(b) - 1] ?? (startRow + Number(b) - 1);
    return `E${rA}:E${rB}`;
  });

  return rangeExpanded.replace(/\b([A-Za-z][A-Za-z0-9_]*)\b/g, (token) => {
    const upper = token.toUpperCase();
    if (legacyToExcelMap && legacyToExcelMap.has(upper)) {
      return legacyToExcelMap.get(upper);
    }
    const localMatch = /^I(\d+)$/.exec(upper);
    if (localMatch) {
      const idx = Number(localMatch[1]) - 1;
      const targetRow = subRows[idx];
      return targetRow ? `E${targetRow}` : token;
    }
    if (upper === 'T') return `G${startRow}`;
    if (upper === 'B') return `F${startRow}`;
    return token;
  });
}

/**
 * Menomori ulang baris indikator dalam satu bagian secara berurutan (1, 2, 3, ...)
 * sambil menjaga keutuhan kelompok sub-indikator (mis. 1a, 1b -> 2a, 2b) dan baris ter-merge.
 */
export function renumberSectionItems(items = []) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const parseNoToken = (item) => {
    const raw = String(item?.no ?? item?.excelNo ?? '').trim();
    const m = raw.match(/^(\d+)([a-z]*)$/i);
    if (!m) return { numeric: false, group: null, suffix: '', raw };
    return { numeric: true, group: Number(m[1]), suffix: m[2].toLowerCase(), raw };
  };

  let nextGroup = 0;
  let prevOrigGroup = null;
  let prevHadSuffix = false;
  let currentGroup = 0;

  return items.map((item, idx) => {
    const parsed = parseNoToken(item);
    if (!parsed.numeric) return item;

    const isMergedContinuation = idx > 0 && Boolean(item.hideExcelNo);
    const isSameSubGroup = Boolean(
      parsed.suffix
      && prevHadSuffix
      && prevOrigGroup !== null
      && parsed.group === prevOrigGroup,
    );

    if (isMergedContinuation && currentGroup > 0) {
      // Baris merge sel nomor mempertahankan grup baris induk di atasnya
      const nextNo = parsed.suffix ? `${currentGroup}${parsed.suffix}` : String(currentGroup);
      return { ...item, no: nextNo, excelNo: nextNo };
    }

    if (isSameSubGroup) {
      const nextNo = `${currentGroup}${parsed.suffix}`;
      return { ...item, no: nextNo, excelNo: nextNo };
    }

    nextGroup += 1;
    currentGroup = nextGroup;
    prevOrigGroup = parsed.group;
    prevHadSuffix = Boolean(parsed.suffix);
    const nextNo = parsed.suffix ? `${currentGroup}${parsed.suffix}` : String(currentGroup);
    return { ...item, no: nextNo, excelNo: nextNo };
  });
}

/**
 * Menyesuaikan koordinat sel Excel (E, F, G, J, K) dan referensi simbolik lama secara otomatis
 * saat baris/sub-baris disisipkan, dihapus, diurutkan ulang, atau dipindah di Desainer Tabel KPI.
 */
export function remapFormulasOnStructureChange(prevSections = [], nextSections = []) {
  const prevNorm = normalizeKpiSections(prevSections);
  const nextNorm = normalizeKpiSections(nextSections);
  const prevMap = computeKpiExcelRowMap(prevNorm);
  const nextMap = computeKpiExcelRowMap(nextNorm);

  const coordTranslation = new Map();
  const legacyPrefixTranslation = new Map();

  // Peta perubahan prefix lama (mis. A2_ -> A3_) berdasarkan item.id ketika penomoran diurutkan ulang
  const prevPrefixById = new Map();
  prevNorm.forEach((sec) => {
    (sec.items || []).forEach((it) => {
      if (it?.id) prevPrefixById.set(it.id, itemRefPrefix(sec.code, it.no));
    });
  });
  nextNorm.forEach((sec) => {
    (sec.items || []).forEach((it) => {
      if (!it?.id) return;
      const oldPref = prevPrefixById.get(it.id);
      const newPref = itemRefPrefix(sec.code, it.no);
      if (oldPref && newPref && oldPref !== newPref) {
        legacyPrefixTranslation.set(oldPref, newPref);
      }
    });
  });

  // Peta perpindahan baris E berdasarkan subrow.key
  prevMap.subrowRows.forEach((oldRow, subKey) => {
    const newRow = nextMap.subrowRows.get(subKey);
    if (newRow && newRow !== oldRow) {
      coordTranslation.set(`E${oldRow}`, `E${newRow}`);
    }
  });

  // Peta perpindahan baris F, G, J, K berdasarkan item.id
  prevMap.itemRowInfo.forEach((oldInfo, itemId) => {
    const newInfo = nextMap.itemRowInfo.get(itemId);
    if (!newInfo) return;
    if (newInfo.startRow !== oldInfo.startRow) {
      ['F', 'G', 'J', 'K'].forEach((col) => {
        coordTranslation.set(`${col}${oldInfo.startRow}`, `${col}${newInfo.startRow}`);
      });
    }
    oldInfo.subRows.forEach((oldSubRow, idx) => {
      const newSubRow = newInfo.subRows[idx] ?? newInfo.startRow;
      if (newSubRow !== oldSubRow) {
        ['F', 'G', 'J', 'K'].forEach((col) => {
          if (!coordTranslation.has(`${col}${oldSubRow}`)) {
            coordTranslation.set(`${col}${oldSubRow}`, `${col}${newSubRow}`);
          }
        });
      }
    });
  });

  if (coordTranslation.size === 0 && legacyPrefixTranslation.size === 0) return nextSections;

  return nextSections.map((sec) => ({
    ...sec,
    items: (sec.items || []).map((item) => {
      if (item.calcType !== 'custom' || !item.formulaExpr) return item;
      let updatedExpr = String(item.formulaExpr);
      if (coordTranslation.size > 0) {
        updatedExpr = updatedExpr.replace(/\b([EFGJK]\d+)\b/gi, (match) => {
          const upper = match.toUpperCase();
          return coordTranslation.get(upper) || match;
        });
      }
      if (legacyPrefixTranslation.size > 0) {
        updatedExpr = updatedExpr.replace(/\b([A-Z]+\d+[A-Z]*)_(I\d+|B|T|C|S)\b/gi, (match, pref, suffix) => {
          const mapped = legacyPrefixTranslation.get(String(pref).toUpperCase());
          return mapped ? `${mapped}_${suffix.toUpperCase()}` : match;
        });
      }
      return updatedExpr === item.formulaExpr ? item : { ...item, formulaExpr: updatedExpr };
    }),
  }));
}

/**
 * Menggeser koordinat sel Excel (E, F, G, J, K) dan prefix simbolik lama pada item hasil duplikasi
 * (Duplikat Bagian atau Duplikat Baris) agar rumusnya menunjuk ke baris barunya sendiri, bukan baris asal.
 */
export function remapDuplicatedFormulaExpr(prevSections = [], nextSections = [], duplicatePairs = []) {
  if (!Array.isArray(duplicatePairs) || duplicatePairs.length === 0) return nextSections;
  const prevNorm = normalizeKpiSections(prevSections);
  const nextNorm = normalizeKpiSections(nextSections);
  const prevMap = computeKpiExcelRowMap(prevNorm);
  const nextMap = computeKpiExcelRowMap(nextNorm);

  const prevPrefixById = new Map();
  prevNorm.forEach((sec) => {
    (sec.items || []).forEach((it) => {
      if (it?.id) prevPrefixById.set(it.id, itemRefPrefix(sec.code, it.no));
    });
  });
  const nextPrefixById = new Map();
  nextNorm.forEach((sec) => {
    (sec.items || []).forEach((it) => {
      if (it?.id) nextPrefixById.set(it.id, itemRefPrefix(sec.code, it.no));
    });
  });

  // Peta global seluruh pasangan duplikasi (untuk menangani referensi silang antar-indikator dalam bagian yang diduplikasi)
  const groupCoordMap = new Map();
  const groupPrefixMap = new Map();
  const pairByTargetId = new Map();

  duplicatePairs.forEach((pair) => {
    if (!pair?.sourceItemId || !pair?.targetItemId) return;
    pairByTargetId.set(pair.targetItemId, pair);
    const oldInfo = prevMap.itemRowInfo.get(pair.sourceItemId);
    const newInfo = nextMap.itemRowInfo.get(pair.targetItemId);
    if (oldInfo && newInfo) {
      if (oldInfo.startRow !== newInfo.startRow) {
        ['F', 'G', 'J', 'K'].forEach((col) => {
          groupCoordMap.set(`${col}${oldInfo.startRow}`, `${col}${newInfo.startRow}`);
        });
      }
      oldInfo.subRows.forEach((oldSubRow, idx) => {
        const newSubRow = newInfo.subRows[idx] ?? newInfo.startRow;
        if (oldSubRow !== newSubRow) {
          groupCoordMap.set(`E${oldSubRow}`, `E${newSubRow}`);
          ['F', 'G', 'J', 'K'].forEach((col) => {
            if (!groupCoordMap.has(`${col}${oldSubRow}`)) {
              groupCoordMap.set(`${col}${oldSubRow}`, `${col}${newSubRow}`);
            }
          });
        }
      });
    }
    (pair.subKeyPairs || []).forEach(([oldKey, newKey]) => {
      const oldSubRow = prevMap.subrowRows.get(oldKey);
      const newSubRow = nextMap.subrowRows.get(newKey);
      if (oldSubRow && newSubRow && oldSubRow !== newSubRow) {
        groupCoordMap.set(`E${oldSubRow}`, `E${newSubRow}`);
      }
    });
    const oldPref = prevPrefixById.get(pair.sourceItemId);
    const newPref = nextPrefixById.get(pair.targetItemId);
    if (oldPref && newPref && oldPref !== newPref) {
      groupPrefixMap.set(oldPref, newPref);
    }
  });

  if (groupCoordMap.size === 0 && groupPrefixMap.size === 0) return nextSections;

  return nextSections.map((sec) => ({
    ...sec,
    items: (sec.items || []).map((item) => {
      if (!pairByTargetId.has(item.id)) return item;
      if (item.calcType !== 'custom' || !item.formulaExpr) return item;
      let updatedExpr = String(item.formulaExpr);
      if (groupCoordMap.size > 0) {
        updatedExpr = updatedExpr.replace(/\b([EFGJK]\d+)\b/gi, (match) => {
          const upper = match.toUpperCase();
          return groupCoordMap.get(upper) || match;
        });
      }
      if (groupPrefixMap.size > 0) {
        updatedExpr = updatedExpr.replace(/\b([A-Z]+\d+[A-Z]*)_(I\d+|B|T|C|S)\b/gi, (match, pref, suffix) => {
          const mapped = groupPrefixMap.get(String(pref).toUpperCase());
          return mapped ? `${mapped}_${suffix.toUpperCase()}` : match;
        });
      }
      return updatedExpr === item.formulaExpr ? item : { ...item, formulaExpr: updatedExpr };
    }),
  }));
}

const toDeadline = (iso) => (iso ? new Date(`${iso}T23:59:59`) : null);

export const cleanRefCode = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
export const itemRefPrefix = (sectionCode, itemNo) => `${cleanRefCode(sectionCode || 'A')}${cleanRefCode(itemNo || '1')}`;

/**
 * Menghitung pemetaan nomor baris spreadsheet Excel (1-based) secara deterministik:
 * Baris 1 = Header kolom (A=No, B=Indikator, C=PIC, D=Rumusan, E=Isian, F=Bobot, G=Target, H=Satuan, I=Rumus, J=Capaian, K=Skor).
 * Setiap baris spanduk bagian (section) dan sub-baris isian memiliki nomor baris unik yang selaras dengan koordinat Excel E/F/G.
 */
export function computeKpiExcelRowMap(sections = []) {
  const sectionRows = new Map();
  const itemStartRows = new Map();
  const itemRowInfo = new Map();
  const itemSubRowsById = new Map();
  const subrowRows = new Map();
  let currentRow = 2;

  (sections || []).forEach((section, sIdx) => {
    const secKey = section.code || String(sIdx);
    sectionRows.set(secKey, currentRow);
    sectionRows.set(sIdx, currentRow);
    if (section.id) sectionRows.set(section.id, currentRow);
    currentRow += 1;

    (section.items || []).forEach((item) => {
      const subs = item.subrows || item.inputs || [];
      const startRow = currentRow;
      const count = Math.max(1, subs.length);
      const subRowNums = Array.from({ length: count }, (_, idx) => startRow + idx);
      const endRow = subRowNums[subRowNums.length - 1] ?? startRow;
      if (item.id) {
        itemStartRows.set(item.id, startRow);
        itemRowInfo.set(item.id, { startRow, endRow, subRows: subRowNums });
        itemSubRowsById.set(item.id, subRowNums);
      }
      subs.forEach((sub, subIdx) => {
        if (sub?.key) subrowRows.set(sub.key, startRow + subIdx);
      });
      currentRow += count;
    });
  });

  const totalExcelRows = currentRow - 1;
  return {
    headerRow: 1,
    sectionRows,
    sectionHeaderRow: sectionRows,
    sectionRowById: sectionRows,
    itemStartRows,
    itemStartRowById: itemStartRows,
    itemRowInfo,
    itemSubRowsById,
    subrowRows,
    totalExcelRows,
    totalRows: totalExcelRows,
  };
}

/**
 * Membangun peta referensi sel ala Excel untuk seluruh tabel KPI:
 * - Koordinat Excel standar: E{row} (Isian), F{row} (Bobot), G{row} (Target), J{row} (Capaian %), K{row} (Skor)
 * - Baris header bagian terdaftar sebagai sel struktural kosong agar rentang lintas bagian SUM(E3:E25) tetap valid
 * - Referensi semantik lintas baris: A1A_I1, A1A_B, A1A_T (kompatibilitas penuh).
 */
export function buildKpiCellDirectory(sections = [], values = {}, { skipDerivedOutputs = false } = {}) {
  const cells = {};
  const labels = {};
  const allowedRefs = new Set();
  const excelCoordsByItem = new Map();
  const legacyToExcel = new Map();
  const itemEntries = [];
  let currentRow = 2;

  (sections || []).forEach((section, sIdx) => {
    const secCode = cleanRefCode(section.code || String.fromCharCode(65 + sIdx));
    // Daftarkan baris header bagian sebagai sel kosong agar rentang SUM(E3:E25) melintasi bagian tanpa error
    ['E', 'F', 'G', 'J', 'K'].forEach((col) => {
      const secCell = `${col}${currentRow}`;
      cells[secCell] = null;
      allowedRefs.add(secCell);
      labels[secCell] = `${secCell} (Header Bagian ${section.code || secCode})`;
    });
    currentRow += 1;

    (section.items || []).forEach((item, iIdx) => {
      const prefix = itemRefPrefix(secCode, item.no ?? (iIdx + 1));
      const targetVal = Number(item.targetNum) || 0;
      const bobotVal = Math.abs(Number(item.bobot) || 0);
      const rawSubs = item.subrows || item.inputs || [];
      const subs = rawSubs.length > 0 ? rawSubs : [{ key: `${item.id || prefix}_1`, label: 'Isian 1' }];
      const itemStartRow = currentRow;

      const tRef = `${prefix}_T`;
      const bRef = `${prefix}_B`;
      const excelBRef = `F${itemStartRow}`;
      const excelTRef = `G${itemStartRow}`;
      const excelJRef = `J${itemStartRow}`;
      const excelKRef = `K${itemStartRow}`;

      cells[tRef] = targetVal;
      cells[bRef] = bobotVal;
      cells[excelTRef] = targetVal;
      cells[excelBRef] = bobotVal;
      cells[excelJRef] = null;
      cells[excelKRef] = null;
      allowedRefs.add(tRef);
      allowedRefs.add(bRef);
      allowedRefs.add(excelTRef);
      allowedRefs.add(excelBRef);
      allowedRefs.add(excelJRef);
      allowedRefs.add(excelKRef);
      legacyToExcel.set(tRef, excelTRef);
      legacyToExcel.set(bRef, excelBRef);
      labels[tRef] = `${section.code}.${item.no} Target`;
      labels[bRef] = `${section.code}.${item.no} Bobot`;
      labels[excelTRef] = `${excelTRef} (${section.code}.${item.no} Target)`;
      labels[excelBRef] = `${excelBRef} (${section.code}.${item.no} Bobot)`;
      labels[excelJRef] = `${excelJRef} (${section.code}.${item.no} Capaian %)`;
      labels[excelKRef] = `${excelKRef} (${section.code}.${item.no} Skor)`;

      const subExcelRefs = [];
      const subRowNums = [];
      subs.forEach((sub, subIdx) => {
        const rowNum = itemStartRow + subIdx;
        subRowNums.push(rowNum);
        const iRef = `${prefix}_I${subIdx + 1}`;
        const excelIRef = `E${rowNum}`;
        const parsed = parseIndonesianNumber(values?.[sub.key] ?? '');

        cells[iRef] = parsed;
        cells[excelIRef] = parsed;
        allowedRefs.add(iRef);
        allowedRefs.add(excelIRef);
        legacyToExcel.set(iRef, excelIRef);
        labels[iRef] = `${section.code}.${item.no} ${sub.label || `Isian ${subIdx + 1}`}`;
        labels[excelIRef] = `${excelIRef} (${section.code}.${item.no} ${sub.label || `Isian ${subIdx + 1}`})`;
        subExcelRefs.push(excelIRef);

        // Sel Bobot (F), Target (G), Capaian (J), dan Skor (K) ter-merge sepanjang sub-baris indikator
        if (subIdx > 0) {
          const mergedF = `F${rowNum}`;
          const mergedG = `G${rowNum}`;
          const mergedJ = `J${rowNum}`;
          const mergedK = `K${rowNum}`;
          cells[mergedF] = bobotVal;
          cells[mergedG] = targetVal;
          cells[mergedJ] = null;
          cells[mergedK] = null;
          allowedRefs.add(mergedF);
          allowedRefs.add(mergedG);
          allowedRefs.add(mergedJ);
          allowedRefs.add(mergedK);
          labels[mergedF] = `${mergedF} (${section.code}.${item.no} Bobot)`;
          labels[mergedG] = `${mergedG} (${section.code}.${item.no} Target)`;
          labels[mergedJ] = `${mergedJ} (${section.code}.${item.no} Capaian %)`;
          labels[mergedK] = `${mergedK} (${section.code}.${item.no} Skor)`;
        }
      });

      if (item.id) {
        excelCoordsByItem.set(item.id, {
          startRow: itemStartRow,
          endRow: itemStartRow + subs.length - 1,
          subRows: subRowNums,
          bobotCell: excelBRef,
          targetCell: excelTRef,
          capaianCell: excelJRef,
          skorCell: excelKRef,
          inputCells: subExcelRefs,
        });
      }

      itemEntries.push({
        section,
        item,
        subRowNums,
      });

      currentRow += subs.length;
    });
  });

  // Hitung nilai kolom J (Capaian %) dan K (Skor) termasuk pass ke-2 untuk referensi maju (forward reference) antar rumus custom
  if (!skipDerivedOutputs) {
    const presetEntries = itemEntries.filter((e) => e.item.calcType !== 'custom');
    const customEntries = itemEntries.filter((e) => e.item.calcType === 'custom');
    const evaluateEntry = ({ section, item, subRowNums }) => {
      subRowNums.forEach((rNum) => {
        cells[`J${rNum}`] = null;
        cells[`K${rNum}`] = null;
      });
      const res = computeKpiItem(item, values, Boolean(section.isPenaltySection), null, cells);
      subRowNums.forEach((rNum) => {
        cells[`J${rNum}`] = res.ratioPercent;
        cells[`K${rNum}`] = res.weightedScore;
      });
    };
    presetEntries.forEach(evaluateEntry);
    const maxPasses = Math.min(Math.max(2, customEntries.length), 6);
    for (let pass = 0; pass < maxPasses; pass += 1) {
      customEntries.forEach(evaluateEntry);
    }
  }

  return { cells, labels, allowedRefs, excelCoordsByItem, legacyToExcel };
}

export const MAX_SAFE_KPI_NUMBER = 1_000_000_000;

export function validateKpiSubrowValue(item, sub, raw) {
  const trimmed = String(raw ?? '').trim();
  const isDateCalcType = item?.calcType === 'compliance_date_single' || item?.calcType === 'compliance_date_dual';
  if (!trimmed) {
    return { valid: true, error: '' };
  }
  if (isDateCalcType) {
    const dateObj = parseFlexibleDate(trimmed);
    return dateObj
      ? { valid: true, error: '' }
      : { valid: false, error: 'Format tanggal tidak valid (contoh: 28-Nov-26).' };
  }
  if (sub?.isTextInput) {
    const dateObj = parseFlexibleDate(trimmed);
    const num = parseIndonesianNumber(trimmed);
    return (dateObj || num !== null)
      ? { valid: true, error: '' }
      : { valid: false, error: 'Format angka atau tanggal tidak valid.' };
  }
  if (/^-?[1-9]\d{0,2}\.\d{3}$/.test(trimmed)) {
    return {
      valid: false,
      error: `Angka ${trimmed} bisa dibaca dua cara. Tulis ${trimmed.replace('.', '')} untuk ribuan atau ${trimmed.replace('.', ',')} untuk desimal.`,
    };
  }
  const num = parseIndonesianNumber(trimmed);
  if (num === null || !Number.isFinite(num)) {
    return { valid: false, error: 'Masukkan angka yang valid (contoh: 95 atau 3,5).' };
  }
  if (num < 0) {
    return { valid: false, error: 'Nilai realisasi tidak boleh negatif.' };
  }
  if (num > MAX_SAFE_KPI_NUMBER) {
    return { valid: false, error: 'Nilai melebihi batas kewajaran maksimum (1.000.000.000).' };
  }

  const itemId = String(item?.id || '').toUpperCase();
  const satuan = String(item?.satuan || '').trim().toLowerCase();
  const targetNum = Number(item?.targetNum) || 0;

  if (itemId === 'B_3' && num > 4) {
    return { valid: false, error: 'Indeks EDOM harus berada pada skala 0 sampai 4.' };
  }
  if (itemId === 'B_4' && num > 5) {
    return { valid: false, error: 'Indeks kepuasan layanan harus berada pada skala 0 sampai 5.' };
  }
  if (
    (item?.calcType === 'compliance_integration_pct'
      || (item?.calcType === 'single_target' && satuan === '%' && targetNum === 100))
    && num > 100
  ) {
    return { valid: false, error: 'Persentase wajib berada pada rentang 0% sampai 100%.' };
  }
  if (
    targetNum > 0
    && (item?.calcType === 'single_target' || item?.calcType === 'sum_two_target' || item?.calcType === 'primary_with_meta')
    && !sub?.isDenominator
    && num > Math.max(1_000_000, targetNum * 100)
  ) {
    return { valid: false, error: `Nilai melebihi batas kewajaran terhadap target (${formatIndonesianNumber(targetNum, 2)}).` };
  }

  return { valid: true, error: '' };
}

/**
 * Menghitung satu baris indikator KPI.
 * Persentase capaian riil (ratioPercent) tidak dikunci di 100% (dapat >100% sesuai realisasi lapangan),
 * sedangkan skor tertimbang (weightedScore) tetap proporsional dan terjaga terhadap bobot baris.
 */
export function computeKpiItem(item, values, isPenaltySection, allSections = null, prebuiltCells = null) {
  const bobot = Number(item.bobot) || 0;
  const targetNum = Number(item.targetNum) || 0;
  const isDateCalcType = item.calcType === 'compliance_date_single' || item.calcType === 'compliance_date_dual';

  const parsedSubs = (item.subrows || []).map((sub) => {
    const raw = values?.[sub.key] ?? '';
    const trimmed = String(raw).trim();
    const num = parseIndonesianNumber(raw);
    const dateObj = (sub.isTextInput || isDateCalcType) ? parseFlexibleDate(raw) : null;
    const check = validateKpiSubrowValue(item, sub, raw);
    const isInvalid = !check.valid;
    const validationError = check.error;
    const isFilled = isDateCalcType
      ? trimmed !== '' && !isInvalid && dateObj !== null
      : (sub.isTextInput ? trimmed !== '' && !isInvalid && (dateObj !== null || num !== null) : !isInvalid && num !== null);
    return { ...sub, raw, num, dateObj, isFilled, isInvalid, validationError };
  });

  // Validasi silang antar sub-baris (pembagi nol dan pembilang audit > total rekomendasi)
  if (item.calcType === 'compliance_audit_ratio') {
    const sUn = parsedSubs[0];
    const sTot = parsedSubs[1];
    if (sUn && sTot && !sUn.isInvalid && !sTot.isInvalid && sUn.num !== null && sTot.num !== null) {
      if (sTot.num <= 0 && sUn.num > 0) {
        sTot.isInvalid = true;
        sTot.isFilled = false;
        sTot.validationError = 'Total rekomendasi harus lebih besar dari 0 jika ada temuan.';
      } else if (sUn.num > sTot.num) {
        sUn.isInvalid = true;
        sUn.isFilled = false;
        sUn.validationError = 'Jumlah belum ditindaklanjuti tidak boleh melebihi total rekomendasi.';
      }
    }
  } else if (['ratio_two', 'ratio_target_pct', 'ratio_inverse_target_pct'].includes(item.calcType)) {
    const sDen = parsedSubs[1];
    if (sDen && !sDen.isInvalid && sDen.num !== null && sDen.num <= 0) {
      sDen.isInvalid = true;
      sDen.isFilled = false;
      sDen.validationError = 'Nilai pembagi harus lebih besar dari 0.';
    }
  } else if (item.calcType === 'tracer_study') {
    const sResp = parsedSubs[6];
    if (sResp && !sResp.isInvalid && sResp.num !== null && sResp.num <= 0) {
      sResp.isInvalid = true;
      sResp.isFilled = false;
      sResp.validationError = 'Jumlah responden harus lebih besar dari 0.';
    }
  }

  const firstInvalidSub = parsedSubs.find((sub) => sub.isInvalid);
  if (firstInvalidSub) {
    return {
      parsedSubs,
      ratioPercent: null,
      weightedScore: null,
      hasValidationError: true,
      extraNote: firstInvalidSub.validationError || 'Input tidak valid.',
    };
  }

  const n = (index) => parsedSubs[index]?.num ?? null;
  const computePresetScore = (pct) => (
    isPenaltySection && bobot < 0
      ? ((100 - Math.min(100, Math.max(0, pct))) / 100) * bobot
      : (pct / 100) * bobot
  );
  let ratioPercent = null;
  let weightedScore = null;
  let extraNote = null;

  switch (item.calcType) {
    case 'custom': {
      const effectiveSections = allSections || [{ code: 'A', items: [item] }];
      const globalCells = prebuiltCells || buildKpiCellDirectory(effectiveSections, values, { skipDerivedOutputs: !allSections }).cells;
      const result = evaluateKpiFormula(item.formulaExpr, {
        inputs: parsedSubs.map((sub) => sub.num),
        target: targetNum,
        bobot,
        cells: globalCells,
      });
      if (result.error) {
        extraNote = `Rumus error: ${result.error}`;
      } else if (result.value !== null) {
        const pct = Math.max(0, result.value);
        ratioPercent = pct;
        weightedScore = isPenaltySection
          ? ((100 - Math.min(100, pct)) / 100) * bobot
          : (pct / 100) * bobot;
      }
      break;
    }
    case 'ratio_two': {
      if (n(0) !== null && n(1) !== null && n(1) !== 0) {
        ratioPercent = (n(0) / n(1)) * 100;
        weightedScore = computePresetScore(ratioPercent);
      }
      break;
    }
    case 'ratio_target_pct': {
      if (n(0) !== null && n(1) !== null && n(1) !== 0 && targetNum > 0) {
        const actualPct = (n(0) / n(1)) * 100;
        ratioPercent = (actualPct / targetNum) * 100;
        weightedScore = computePresetScore(ratioPercent);
        extraNote = `Rasio aktual: ${formatIndonesianNumber(actualPct, 2)}% (Target: ${item.targetDisplay}%)`;
      }
      break;
    }
    case 'ratio_inverse_target_pct': {
      if (n(0) !== null && n(1) !== null && n(1) > 0 && targetNum > 0 && n(0) >= 0) {
        const actualPct = (n(0) / n(1)) * 100;
        ratioPercent = actualPct <= targetNum
          ? 100
          : (actualPct > 0 ? (targetNum / actualPct) * 100 : 100);
        weightedScore = computePresetScore(ratioPercent);
        extraNote = `Rasio efisiensi: ${formatIndonesianNumber(actualPct, 2)}% (Batas maks: ${item.targetDisplay}%)`;
      }
      break;
    }
    case 'sum_two_target': {
      if ((n(0) !== null || n(1) !== null) && targetNum > 0) {
        const total = (n(0) || 0) + (n(1) || 0);
        ratioPercent = (total / targetNum) * 100;
        weightedScore = computePresetScore(ratioPercent);
        extraNote = `Total: ${formatIndonesianNumber(total, 0)} dari ${item.targetDisplay}`;
      }
      break;
    }
    case 'tracer_study': {
      const components = parsedSubs.slice(0, 6).map((sub) => sub.num);
      const respondents = n(6);
      if (components.some((value) => value !== null) && respondents !== null && respondents > 0 && targetNum > 0) {
        const sum = components.reduce((acc, value) => acc + (value || 0), 0);
        const tracerPct = (sum / respondents) * 100;
        ratioPercent = (tracerPct / targetNum) * 100;
        weightedScore = computePresetScore(ratioPercent);
        extraNote = `Serapan tracer: ${formatIndonesianNumber(tracerPct, 2)}% (${formatIndonesianNumber(sum, 0)} / ${formatIndonesianNumber(respondents, 0)} responden)`;
      }
      break;
    }
    case 'primary_with_meta': {
      if (n(0) !== null && targetNum > 0) {
        ratioPercent = (n(0) / targetNum) * 100;
        weightedScore = computePresetScore(ratioPercent);
        if (n(1) !== null) extraNote = `${formatIndonesianNumber(n(1), 0)} ${parsedSubs[1]?.label || 'keterangan'}`;
      }
      break;
    }
    case 'compliance_date_single': {
      const sub = parsedSubs[0];
      const deadline = toDeadline(item.deadlineISO);
      if (sub?.isInvalid) {
        ratioPercent = null;
        weightedScore = null;
      } else if (sub?.dateObj && deadline) {
        const onTime = sub.dateObj.getTime() <= deadline.getTime();
        ratioPercent = onTime ? 100 : 0;
        weightedScore = onTime ? 0 : bobot;
        extraNote = onTime ? 'Tepat waktu (penalti 0)' : `Melewati batas waktu (${formatIndonesianNumber(bobot, 2)})`;
      }
      break;
    }
    case 'compliance_date_dual': {
      const [s1, s2] = parsedSubs;
      if (s1?.isInvalid || s2?.isInvalid) {
        ratioPercent = null;
        weightedScore = null;
        break;
      }
      const [d1, d2] = (item.deadlinesISO || []).map(toDeadline);
      const has1 = Boolean(s1?.dateObj);
      const has2 = Boolean(s2?.dateObj);
      if (has1 || has2) {
        const ok1 = has1 ? (d1 ? s1.dateObj.getTime() <= d1.getTime() : true) : true;
        const ok2 = has2 ? (d2 ? s2.dateObj.getTime() <= d2.getTime() : true) : true;
        const filled = (has1 ? 1 : 0) + (has2 ? 1 : 0);
        const onTime = (has1 && ok1 ? 1 : 0) + (has2 && ok2 ? 1 : 0);
        const late = (has1 && !ok1 ? 1 : 0) + (has2 && !ok2 ? 1 : 0);
        ratioPercent = (onTime / filled) * 100;
        weightedScore = (late / 2) * bobot;
        extraNote = late === 0 ? 'Semesteran tepat waktu (penalti 0)' : `${late} semester terlambat (${formatIndonesianNumber(weightedScore, 2)})`;
      }
      break;
    }
    case 'compliance_integration_pct': {
      if (n(0) !== null) {
        const clamped = Math.min(100, Math.max(0, n(0)));
        ratioPercent = clamped;
        weightedScore = ((100 - clamped) / 100) * bobot;
      }
      break;
    }
    case 'compliance_audit_ratio': {
      if (n(0) !== null && n(1) !== null && n(1) > 0) {
        const unRatio = Math.min(1, Math.max(0, n(0) / n(1)));
        ratioPercent = Math.max(0, 100 - unRatio * 100);
        weightedScore = unRatio * bobot;
        extraNote = `Belum ditindaklanjuti: ${formatIndonesianNumber(unRatio * 100, 2)}%`;
      }
      break;
    }
    default: {
      if (n(0) !== null && targetNum > 0) {
        ratioPercent = (n(0) / targetNum) * 100;
        weightedScore = computePresetScore(ratioPercent);
      }
    }
  }

  if (ratioPercent !== null) {
    ratioPercent = Math.round(Math.max(0, ratioPercent) * 1e6) / 1e6;
  }
  if (weightedScore !== null) {
    const limit = Math.abs(bobot);
    weightedScore = isPenaltySection ? Math.max(-limit, Math.min(0, weightedScore)) : Math.min(limit, Math.max(0, weightedScore));
    if (Math.abs(weightedScore) < 1e-9) weightedScore = 0;
  }

  return { parsedSubs, ratioPercent, weightedScore, hasValidationError: false, extraNote };
}

const toDisplay = (value) => formatIndonesianNumber(Number(value) || 0, 2);
const slug = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export const createId = (prefix = 'kpi') => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/**
 * Menyeragamkan struktur sebelum dipublikasikan: angka valid, PIC ternormalisasi, key isian unik, dan rowSpan ekspor dihitung otomatis.
 */
export function normalizeKpiSections(sections) {
  const usedKeys = new Set();

  const normalized = (sections || []).map((section, sectionIndex) => {
    const code = String(section.code || String.fromCharCode(65 + sectionIndex)).trim();
    const items = (section.items || []).map((item, itemIndex) => {
      const meta = CALC_TYPES[item.calcType] || CALC_TYPES.single_target;
      const rawBobot = Math.abs(Number(item.bobot) || 0);
      const bobot = section.isPenaltySection ? -rawBobot : rawBobot;
      const targetNum = Number(item.targetNum) || 0;
      const rawSubrows = item.subrows?.length ? item.subrows : [{ label: 'Nilai realisasi' }];
      const subrows = rawSubrows.map((sub, subIndex) => {
        const base = slug(sub.key) || `${slug(code)}_${itemIndex + 1}_${subIndex + 1}`;
        let key = base;
        let counter = 1;
        while (usedKeys.has(key)) key = `${base}_${counter++}`;
        usedKeys.add(key);
        return { ...sub, key, label: sub.label || `Isian ${subIndex + 1}`, isTextInput: meta.textInput ? true : Boolean(sub.isTextInput) };
      });
      const { primaryPic, coPics, allPics } = resolveItemPicRoles(item);
      const pics = allPics;
      const picDisplay = formatPicDisplay(pics, item.picDisplay);

      const rawMergedUp = Array.isArray(item.mergedUpCols)
        ? item.mergedUpCols.map((c) => String(c || '').trim().toUpperCase()).filter((c) => MERGEABLE_VERTICAL_COLS.includes(c))
        : [];
      const mergedUpSet = new Set(itemIndex > 0 ? rawMergedUp : []);
      if (itemIndex > 0 && Boolean(item.hideExcelNo)) mergedUpSet.add('A');
      if (itemIndex > 0 && Boolean(item.hideIndikatorCell)) mergedUpSet.add('B');
      if (item.hideExcelNo === false) mergedUpSet.delete('A');
      if (item.hideIndikatorCell === false) mergedUpSet.delete('B');
      const mergedUpCols = [...mergedUpSet];
      const horizontalMerges = normalizeItemHorizontalMerges(item.horizontalMerges);

      return {
        ...item,
        id: item.id || createId(code),
        no: String(item.no ?? itemIndex + 1),
        excelNo: String(item.excelNo ?? item.no ?? itemIndex + 1),
        indikator: item.indikator || 'Indikator baru',
        formula: item.formula || '',
        primaryPic,
        coPics,
        pics,
        picDisplay,
        bobot,
        bobotDisplay: toDisplay(bobot),
        targetNum,
        targetDisplay: item.targetDisplay?.toString().trim() ? String(item.targetDisplay) : toDisplay(targetNum),
        satuan: item.satuan || '-',
        calcType: CALC_TYPES[item.calcType] ? item.calcType : 'single_target',
        hideExcelNo: itemIndex > 0 && mergedUpSet.has('A'),
        hideIndikatorCell: itemIndex > 0 && mergedUpSet.has('B'),
        mergedUpCols,
        horizontalMerges,
        subrows,
      };
    });

    items.forEach((item, index) => {
      const colRowSpans = {};
      MERGEABLE_VERTICAL_COLS.forEach((colLetter) => {
        const isMergedUp = Array.isArray(item.mergedUpCols) && item.mergedUpCols.includes(colLetter);
        if (!isMergedUp) {
          let span = 0;
          for (let j = index; j < items.length; j += 1) {
            if (j > index && !(Array.isArray(items[j].mergedUpCols) && items[j].mergedUpCols.includes(colLetter))) break;
            span += items[j].subrows.length;
          }
          colRowSpans[colLetter] = span;
        } else {
          colRowSpans[colLetter] = 0;
        }
      });
      const colSpans = {};
      MERGEABLE_VERTICAL_COLS.forEach((colLetter) => {
        colSpans[colLetter] = 1;
      });
      const safeHorizontalMerges = [];
      (item.horizontalMerges || []).forEach((hm) => {
        const c1 = KPI_COLUMN_LETTERS.indexOf(hm.startCol);
        const c2 = KPI_COLUMN_LETTERS.indexOf(hm.endCol);
        if (c1 < 0 || c2 <= c1) return;
        const spanCols = KPI_COLUMN_LETTERS.slice(c1, c2 + 1);
        const anchorRowSpan = colRowSpans[hm.startCol] || 0;
        if (anchorRowSpan <= 0) return;
        const verticalCompatible = spanCols.every((c) => colRowSpans[c] === anchorRowSpan);
        if (!verticalCompatible) return;
        safeHorizontalMerges.push({ startCol: hm.startCol, endCol: hm.endCol });
        colSpans[hm.startCol] = spanCols.length;
        spanCols.slice(1).forEach((absorbed) => {
          colSpans[absorbed] = 0;
        });
      });
      item.horizontalMerges = safeHorizontalMerges;
      item.colSpans = colSpans;
      item.colRowSpans = colRowSpans;
      item.excelNoRowSpan = colRowSpans.A;
      item.indikatorRowSpan = colRowSpans.B;
    });

    const rawTotal = Math.abs(Number(section.totalWeight) || 0);
    const totalWeight = section.isPenaltySection ? -rawTotal : rawTotal;
    return {
      ...section,
      code,
      title: section.title || `Bagian ${code}`,
      totalWeight,
      weightDisplay: toDisplay(totalWeight),
      isPenaltySection: Boolean(section.isPenaltySection),
      items,
    };
  });

  return normalized;
}

const roundWeight = (value) => Math.round((Number(value) || 0) * 1e6) / 1e6;
const WEIGHT_TOLERANCE = 0.0001;
export const TARGET_TOTAL_WEIGHT = 100;

export const DEFAULT_KPI_VALIDATION_RULES = Object.freeze({
  targetPositiveWeight: TARGET_TOTAL_WEIGHT,
  totalWeightPolicy: 'warn',
  sectionWeightPolicy: 'warn',
  maxPenaltyWeight: 15,
  penaltyWeightPolicy: 'off',
  requirePicPolicy: 'off',
  requireFormulaText: false,
  requireEvidenceOnSubmit: true,
});

const sanitizePolicy = (value, fallback) => (['error', 'warn', 'off'].includes(value) ? value : fallback);

export function readKpiValidationRules() {
  const stored = readJSON(KPI_VALIDATION_RULES_KEY, null);
  if (!stored || typeof stored !== 'object') return { ...DEFAULT_KPI_VALIDATION_RULES };
  const targetPositiveWeight = Number(stored.targetPositiveWeight);
  const maxPenaltyWeight = Number(stored.maxPenaltyWeight);
  return {
    targetPositiveWeight: Number.isFinite(targetPositiveWeight) && targetPositiveWeight > 0 ? targetPositiveWeight : DEFAULT_KPI_VALIDATION_RULES.targetPositiveWeight,
    totalWeightPolicy: sanitizePolicy(stored.totalWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.totalWeightPolicy),
    sectionWeightPolicy: sanitizePolicy(stored.sectionWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.sectionWeightPolicy),
    maxPenaltyWeight: Number.isFinite(maxPenaltyWeight) && maxPenaltyWeight >= 0 ? maxPenaltyWeight : DEFAULT_KPI_VALIDATION_RULES.maxPenaltyWeight,
    penaltyWeightPolicy: sanitizePolicy(stored.penaltyWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.penaltyWeightPolicy),
    requirePicPolicy: sanitizePolicy(stored.requirePicPolicy, DEFAULT_KPI_VALIDATION_RULES.requirePicPolicy),
    requireFormulaText: Boolean(stored.requireFormulaText),
    requireEvidenceOnSubmit: stored.requireEvidenceOnSubmit === undefined ? DEFAULT_KPI_VALIDATION_RULES.requireEvidenceOnSubmit : Boolean(stored.requireEvidenceOnSubmit),
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedBy || null,
  };
}

export function saveKpiValidationRules(patch = {}, actor = 'Superadmin PRP') {
  const current = readKpiValidationRules();
  const merged = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  };
  const sanitized = {
    targetPositiveWeight: Number.isFinite(Number(merged.targetPositiveWeight)) && Number(merged.targetPositiveWeight) > 0
      ? Number(merged.targetPositiveWeight)
      : DEFAULT_KPI_VALIDATION_RULES.targetPositiveWeight,
    totalWeightPolicy: sanitizePolicy(merged.totalWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.totalWeightPolicy),
    sectionWeightPolicy: sanitizePolicy(merged.sectionWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.sectionWeightPolicy),
    maxPenaltyWeight: Number.isFinite(Number(merged.maxPenaltyWeight)) && Number(merged.maxPenaltyWeight) >= 0
      ? Number(merged.maxPenaltyWeight)
      : DEFAULT_KPI_VALIDATION_RULES.maxPenaltyWeight,
    penaltyWeightPolicy: sanitizePolicy(merged.penaltyWeightPolicy, DEFAULT_KPI_VALIDATION_RULES.penaltyWeightPolicy),
    requirePicPolicy: sanitizePolicy(merged.requirePicPolicy, DEFAULT_KPI_VALIDATION_RULES.requirePicPolicy),
    requireFormulaText: Boolean(merged.requireFormulaText),
    requireEvidenceOnSubmit: merged.requireEvidenceOnSubmit === undefined ? true : Boolean(merged.requireEvidenceOnSubmit),
    updatedAt: merged.updatedAt,
    updatedBy: merged.updatedBy,
  };
  writeScopedJson(KPI_VALIDATION_RULES_KEY, sanitized);
  const audits = readJSON('prp_audit', []);
  const auditEntry = {
    id: createId('audit'),
    action: 'ATURAN_VALIDASI_KPI',
    detail: `Aturan validasi struktur diperbarui (target bobot ${sanitized.targetPositiveWeight}, kebijakan bobot ${sanitized.totalWeightPolicy}, kebijakan PIC ${sanitized.requirePicPolicy})`,
    actor,
    at: sanitized.updatedAt,
  };
  writeScopedJson('prp_audit', [auditEntry, ...audits].slice(0, 500));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(KPI_CONFIG_EVENT, { detail: { validationRules: sanitized } }));
    window.dispatchEvent(new Event('prp-admin-updated'));
  }
  return sanitized;
}

/**
 * Validasi struktur tabel KPI berdasarkan aturan teknis rumus dan kebijakan tata kelola Admin PRP.
 */
export function validateKpiSections(sections, rulesOverride = null) {
  const rules = rulesOverride
    ? { ...readKpiValidationRules(), ...rulesOverride }
    : readKpiValidationRules();
  const issues = [];
  const keys = new Map();
  const codes = new Set();
  const sectionSummaries = [];
  const { allowedRefs } = buildKpiCellDirectory(sections, {}, { skipDerivedOutputs: true });
  const fmt = (value) => formatIndonesianNumber(value, 4);
  let currentExcelRow = 2;

  sections.forEach((section) => {
    currentExcelRow += 1;
    if (codes.has(section.code)) {
      issues.push({ level: 'error', sectionCode: section.code, message: `Kode bagian "${section.code}" dipakai lebih dari satu kali.` });
    }
    codes.add(section.code);
    if (!section.items.length) {
      issues.push({ level: 'warn', sectionCode: section.code, message: `Bagian ${section.code} belum memiliki baris indikator.` });
    }

    const itemSum = roundWeight(section.items.reduce((acc, item) => acc + Math.abs(Number(item.bobot) || 0), 0));
    const sectionWeight = roundWeight(Math.abs(Number(section.totalWeight) || 0));
    const diff = roundWeight(itemSum - sectionWeight);
    sectionSummaries.push({
      code: section.code,
      title: section.title,
      isPenaltySection: Boolean(section.isPenaltySection),
      itemCount: section.items.length,
      itemSum,
      sectionWeight,
      diff,
      matches: Math.abs(diff) <= WEIGHT_TOLERANCE,
    });
    if (Math.abs(diff) > WEIGHT_TOLERANCE && rules.sectionWeightPolicy !== 'off') {
      issues.push({
        level: rules.sectionWeightPolicy,
        sectionCode: section.code,
        message: `Bagian ${section.code}: total bobot baris ${fmt(itemSum)} tidak sama dengan bobot bagian ${fmt(sectionWeight)} (selisih ${diff > 0 ? '+' : ''}${fmt(diff)}). `
          + `Ubah bobot bagian menjadi ${fmt(itemSum)} atau ${diff > 0 ? 'kurangi' : 'tambah'} bobot baris sebanyak ${fmt(Math.abs(diff))}.`,
      });
    }
    section.items.forEach((item) => {
      const meta = CALC_TYPES[item.calcType] || CALC_TYPES.single_target;
      const rowSubrows = item.subrows || item.inputs || [];
      const startRow = currentExcelRow;
      const subCount = Math.max(1, rowSubrows.length);
      const itemSubRows = Array.from({ length: subCount }, (_, idx) => startRow + idx);
      currentExcelRow += subCount;

      if (rowSubrows.length < meta.minInputs) {
        issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no} ${item.indikator || item.label || ''}: rumus "${meta.label}" butuh minimal ${meta.minInputs} isian.` });
      }
      if (item.calcType === 'custom') {
        const rawExpr = String(item.formulaExpr || '');
        const cleanExpr = rawExpr.trim().replace(/^=\s*/, '');
        const formulaError = validateKpiFormula(rawExpr, rowSubrows.length, allowedRefs);
        if (formulaError) issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no}: ${formulaError}` });
        const compiled = cleanExpr ? compileFormula(cleanExpr) : { vars: new Set() };
        const usesTargetCell = /\bT\b/i.test(rawExpr)
          || compiled.vars.has('T')
          || itemSubRows.some((r) => compiled.vars.has(`G${r}`) || new RegExp(`\\bG${r}\\b`, 'i').test(rawExpr));
        if (usesTargetCell && !(Number(item.targetNum) > 0)) {
          issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no}: rumus memakai Target (G${startRow}/T), target numerik harus > 0.` });
        }
        const selfRefRow = itemSubRows.find(
          (r) => compiled.vars.has(`J${r}`) || compiled.vars.has(`K${r}`) || new RegExp(`\\b[JK]${r}\\b`, 'i').test(rawExpr),
        );
        if (selfRefRow) {
          issues.push({
            level: 'error',
            itemId: item.id,
            message: `${section.code}.${item.no}: rumus tidak boleh mereferensikan sel hasil baris sendiri (J${selfRefRow}/K${selfRefRow}).`,
          });
        }
      }
      if (meta.needsTarget && item.calcType && !(Number(item.targetNum) > 0)) {
        issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no}: target numerik harus > 0.` });
      }
      if (meta.needsDeadline === 1 && !item.deadlineISO) {
        issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no}: batas waktu belum diisi.` });
      }
      if (meta.needsDeadline === 2 && !(item.deadlinesISO?.[0] && item.deadlinesISO?.[1])) {
        issues.push({ level: 'error', itemId: item.id, message: `${section.code}.${item.no}: dua batas waktu semester belum lengkap.` });
      }
      if (meta.penalty && !section.isPenaltySection) {
        issues.push({ level: 'warn', itemId: item.id, message: `${section.code}.${item.no}: rumus kepatuhan sebaiknya berada di bagian penalti.` });
      }
      if (rules.requirePicPolicy !== 'off') {
        const rowPics = normalizePicCodes(item.pics ?? item.picDisplay ?? []);
        if (rowPics.length === 0) {
          issues.push({
            level: rules.requirePicPolicy,
            itemId: item.id,
            message: `${section.code}.${item.no} ${item.indikator || ''}: PIC penanggung jawab belum ditetapkan.`,
          });
        }
      }
      if (rules.requireFormulaText && !String(item.formula ?? '').trim()) {
        issues.push({
          level: 'warn',
          itemId: item.id,
          message: `${section.code}.${item.no} ${item.indikator || ''}: narasi rumusan indikator masih kosong.`,
        });
      }
      (item.subrows || []).forEach((sub) => {
        if (sub.key && keys.has(sub.key)) issues.push({ level: 'error', itemId: item.id, message: `Key isian "${sub.key}" dipakai lebih dari satu kali.` });
        keys.set(sub.key, true);
      });
    });
  });

  const positiveTotal = roundWeight(sectionSummaries.filter((s) => !s.isPenaltySection).reduce((acc, s) => acc + s.itemSum, 0));
  const penaltyTotal = roundWeight(sectionSummaries.filter((s) => s.isPenaltySection).reduce((acc, s) => acc + s.itemSum, 0));
  const targetWeight = Number(rules.targetPositiveWeight) || TARGET_TOTAL_WEIGHT;
  const totalDiff = roundWeight(positiveTotal - targetWeight);
  if (Math.abs(totalDiff) > WEIGHT_TOLERANCE && rules.totalWeightPolicy !== 'off') {
    const breakdown = sectionSummaries.filter((s) => !s.isPenaltySection).map((s) => `${s.code} ${fmt(s.itemSum)}`).join(' + ');
    issues.unshift({
      level: rules.totalWeightPolicy,
      message: `Total bobot capaian (non-penalti) = ${breakdown || '0'} = ${fmt(positiveTotal)}; target struktur ${fmt(targetWeight)} `
        + `(${totalDiff > 0 ? 'kelebihan' : 'kurang'} ${fmt(Math.abs(totalDiff))}).`,
    });
  }
  if (rules.penaltyWeightPolicy !== 'off') {
    const maxPenalty = Number(rules.maxPenaltyWeight) || 0;
    const penaltyDiff = roundWeight(penaltyTotal - maxPenalty);
    if (penaltyDiff > WEIGHT_TOLERANCE) {
      issues.push({
        level: rules.penaltyWeightPolicy,
        message: `Total bobot penalti bagian kepatuhan ${fmt(penaltyTotal)} melebihi batas maksimal ${fmt(maxPenalty)} (kelebihan +${fmt(penaltyDiff)}).`,
      });
    }
  }

  return { issues, positiveTotal, penaltyTotal, totalDiff, sectionSummaries, rules };
}

export const readPublishedKpiConfig = () => readJSON(KPI_CONFIG_KEY, null);
export const readKpiHistory = () => readJSON(KPI_HISTORY_KEY, []);

export function publishKpiSections(
  sections,
  { actor = 'Superadmin PRP', note = '', snapshot = false, period = null, tableConfig = null } = {},
) {
  const normalized = normalizeKpiSections(sections);
  const previous = readPublishedKpiConfig();
  const cleanPeriod = period !== null && period !== undefined && String(period).trim() !== ''
    ? String(period).trim()
    : undefined;
  const resolvedTableConfig = tableConfig
    ? normalizeKpiTableConfig(tableConfig)
    : (previous?.tableConfig ? normalizeKpiTableConfig(previous.tableConfig) : normalizeKpiTableConfig(null));
  const prevByPeriod = previous?.byPeriod && typeof previous.byPeriod === 'object' ? { ...previous.byPeriod } : {};
  if (cleanPeriod) {
    prevByPeriod[cleanPeriod] = {
      sections: normalized,
      tableConfig: resolvedTableConfig,
      publishedAt: new Date().toISOString(),
      publishedBy: actor,
    };
  }
  const config = {
    version: (previous?.version && previous.version < 1e9 ? previous.version : 0) + 1,
    publishedAt: new Date().toISOString(),
    publishedBy: actor,
    ...(cleanPeriod ? { period: cleanPeriod } : {}),
    tableConfig: resolvedTableConfig,
    byPeriod: prevByPeriod,
    sections: normalized,
  };
  writeScopedJson(KPI_CONFIG_KEY, config);

  if (snapshot && typeof localStorage !== 'undefined') {
    const history = [{ ...config, note }, ...readKpiHistory()].slice(0, 15);
    localStorage.setItem(KPI_HISTORY_KEY, JSON.stringify(history));
  }

  window.dispatchEvent(new CustomEvent(KPI_CONFIG_EVENT, { detail: config }));
  return config;
}

export function buildBlankKpiTableStructure() {
  const starterSections = normalizeKpiSections([
    {
      code: 'A',
      title: 'PERSPEKTIF KINERJA',
      totalWeight: 0,
      isPenaltySection: false,
      items: [
        {
          id: createId('A'),
          no: '1',
          excelNo: '1',
          indikator: 'Indikator kinerja baru',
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
          hideIndikatorCell: false,
          mergedUpCols: [],
          subrows: [{ key: createId('input'), label: 'Isian 1', placeholder: 'Isi angka' }],
        },
      ],
    },
  ]);
  return {
    sections: starterSections,
    tableConfig: normalizeKpiTableConfig(null),
  };
}

export function subscribeKpiConfig(callback) {
  const onStorage = (event) => {
    if (!event.key || event.key === KPI_CONFIG_KEY || event.key === KPI_VALIDATION_RULES_KEY) callback();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(KPI_CONFIG_EVENT, callback);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(KPI_CONFIG_EVENT, callback);
  };
}
