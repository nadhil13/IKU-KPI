/**
 * Generator Laporan PDF 1.4 & Excel Backend tanpa ketergantungan pustaka eksternal.
 * Menghasilkan dokumen biner application/pdf A4 Landscape berstandar ISO 32000-1
 * lengkap dengan anotasi tautan klik langsung (/URI) untuk bukti pendukung (eviden).
 */
import {
  UNSUPPORTED_EVIDENCE_PROVIDER,
  UNSUPPORTED_EVIDENCE_REASON,
  resolveApprovedEvidenceProvider,
} from '../../../../src/lib/evidenceLinkPolicy.js';

function toAsciiSafe(input) {
  return String(input ?? '')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00F7/g, '/')
    .replace(/\u2212/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\u00B7/g, '|')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(text) {
  return toAsciiSafe(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function encodePdfUri(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  let asciiUri = trimmed;
  try {
    asciiUri = new URL(trimmed).toString();
  } catch {
    asciiUri = encodeURI(trimmed);
  }
  return asciiUri
    .replace(/[^\x21-\x7E]/g, (ch) => encodeURIComponent(ch))
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function isExcelFormulaInjection(raw) {
  const trimmed = raw.trimStart();
  if (!trimmed || trimmed === '-') return false;
  if (/^[=+@]/.test(trimmed)) return true;
  if (trimmed.startsWith('-')) {
    return !/^-\d/.test(trimmed);
  }
  return false;
}

function escapeHtml(value, isExcel = false) {
  const raw = String(value ?? '');
  const safe = isExcel && isExcelFormulaInjection(raw) ? `'${raw}` : raw;
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapText(text, maxCharsPerLine = 40, maxLines = 4) {
  const clean = toAsciiSafe(text);
  if (!clean) return ['-'];
  const capChars = Math.max(4, Number(maxCharsPerLine) || 40);
  const capLines = Math.max(1, Number(maxLines) || 4);

  const tokens = [];
  for (const word of clean.split(' ')) {
    if (!word) continue;
    if (word.length <= capChars) {
      tokens.push(word);
    } else {
      for (let i = 0; i < word.length; i += capChars) {
        tokens.push(word.slice(i, i + capChars));
      }
    }
  }
  if (tokens.length === 0) return ['-'];

  const allLines = [];
  let current = '';
  for (const token of tokens) {
    if (!current) {
      current = token;
    } else if (current.length + 1 + token.length <= capChars) {
      current += ` ${token}`;
    } else {
      allLines.push(current);
      current = token;
    }
  }
  if (current) {
    allLines.push(current);
  }

  if (allLines.length <= capLines) {
    return allLines;
  }

  const visible = allLines.slice(0, capLines);
  const lastIdx = capLines - 1;
  const lastLine = visible[lastIdx];
  visible[lastIdx] = lastLine.length + 3 <= capChars
    ? `${lastLine}...`
    : `${lastLine.slice(0, Math.max(1, capChars - 3)).trimEnd()}...`;
  return visible;
}

function estimateHelveticaWidth(text, fontSize = 7.2) {
  const safe = toAsciiSafe(text);
  let units = 0;
  for (let i = 0; i < safe.length; i += 1) {
    const ch = safe[i];
    if ('ilI|!:;.,\'` '.includes(ch)) units += 0.28;
    else if ('fjrt()[]/\\-'.includes(ch)) units += 0.34;
    else if ('WM@%&'.includes(ch)) units += 0.86;
    else if (ch >= 'A' && ch <= 'Z') units += 0.66;
    else if (ch >= '0' && ch <= '9') units += 0.56;
    else units += 0.52;
  }
  return units * fontSize;
}

function fmtNum(val, decimals = 2) {
  const n = Number(val);
  if (val === null || val === undefined || val === '' || !Number.isFinite(n)) return '-';
  return n.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

export function classifyEvidenceLink(rawUrl = '', kind = 'link', fileName = '') {
  const resolvedKind = typeof kind === 'string' ? kind : 'link';
  const trimmed = String(rawUrl || '').trim();
  const isAllowedInlineData = /^data:(application\/pdf|image\/(png|jpeg|jpg|webp));base64,/i.test(trimmed);
  if (
    resolvedKind === 'file'
    && (fileName || isAllowedInlineData || trimmed.startsWith('/api/v1/evidence/file/'))
  ) {
    return {
      valid: true,
      https: true,
      category: 'Berkas Unggahan Server Terenkripsi',
      provider: 'Berkas Unggahan Server',
      domain: 'internal.performa.itpln',
      statusLabel: 'Berkas Terverifikasi Server',
      reachable: true,
      probeNote: 'Berkas bukti tersimpan terstruktur pada penyimpanan privat server dengan verifikasi SHA-256.',
      normalizedUrl: trimmed.startsWith('/api/v1/evidence/file/') ? trimmed : '',
      canOpenDirectly: true,
    };
  }
  if (!trimmed) {
    return {
      valid: false,
      https: false,
      category: 'Kosong',
      provider: 'Kosong',
      domain: '',
      statusLabel: 'Tautan Kosong',
      reachable: false,
      probeNote: 'Tautan bukti belum diisi.',
      normalizedUrl: '',
      canOpenDirectly: false,
      reason: 'Tautan bukti belum diisi.',
    };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      https: false,
      category: 'Format Tidak Valid',
      provider: 'Format Tidak Valid',
      domain: '',
      statusLabel: 'URL Tidak Valid',
      reachable: false,
      probeNote: 'Format URL tidak valid. Gunakan awalan https://.',
      normalizedUrl: '',
      canOpenDirectly: false,
      reason: 'Format URL tidak valid. Gunakan awalan https://.',
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return {
      valid: false,
      https: false,
      category: 'Protokol Ditolak',
      provider: 'Protokol Ditolak',
      domain: host,
      statusLabel: parsed.protocol === 'http:' ? 'Wajib HTTPS (HTTP Ditolak)' : 'Protokol Ditolak',
      reachable: false,
      probeNote: 'Hanya tautan HTTPS resmi tanpa kredensial yang diizinkan.',
      normalizedUrl: '',
      canOpenDirectly: false,
      reason: 'Hanya tautan HTTPS resmi tanpa kredensial yang diizinkan.',
    };
  }

  const isGoogleDriveHost = host === 'drive.google.com' || host === 'drive.usercontent.google.com';
  const isGoogleDocsHost = host === 'docs.google.com' || host === 'sheets.google.com' || host === 'slides.google.com';

  if (isGoogleDriveHost || isGoogleDocsHost) {
    const pathname = parsed.pathname || '';
    const pathIdMatch = pathname.match(
      /^\/(?:file|document|spreadsheets|presentation|forms)\/d\/([^/]+)/i,
    ) || pathname.match(
      /^\/drive\/(?:u\/\d+\/)?folders\/([^/]+)/i,
    ) || pathname.match(
      /^\/folders\/([^/]+)/i,
    );
    const queryId = (pathname === '/open' || pathname === '/uc' || pathname === '/file')
      ? String(parsed.searchParams.get('id') || '').trim()
      : '';
    const driveId = String(pathIdMatch?.[1] || queryId || '').trim();
    const uniqueChars = new Set(driveId.toLowerCase().replace(/[^a-z0-9]/g, '')).size;
    const isObviousFakeId = /(fake|dummy|contoh|placeholder|invalid|palsu|testid|1234567890|abcdefg|qwerty)/i.test(driveId);
    const hasValidDriveIdShape = Boolean(
      driveId
      && /^[A-Za-z0-9_-]{25,120}$/.test(driveId)
      && uniqueChars >= 6
      && !isObviousFakeId,
    );
    if (!hasValidDriveIdShape) {
      const reason = !driveId
        ? 'Tautan Google Drive/Docs tidak memiliki ID berkas atau folder yang valid. Salin tautan berbagi lengkap (contoh: https://drive.google.com/file/d/<ID_BERKAS>/view).'
        : 'Format ID Google Drive tidak valid atau terindikasi ID contoh/palsu (ID resmi Google Drive minimal 25 karakter acak). Salin tautan berbagi asli dari Google Drive.';
      return {
        valid: false,
        https: true,
        category: 'Google Drive / Docs',
        provider: 'Google Drive / Docs',
        domain: host,
        driveId,
        driveIdValid: false,
        statusLabel: 'ID Google Drive Tidak Valid',
        reachable: false,
        probeNote: reason,
        normalizedUrl: '',
        canOpenDirectly: false,
        reason,
      };
    }
    return {
      valid: true,
      https: true,
      category: 'Google Drive / Docs',
      provider: 'Google Drive / Docs',
      domain: host,
      driveId,
      driveIdValid: true,
      statusLabel: 'Format ID Google Drive Valid',
      reachable: null,
      probeNote: 'Format tautan & ID Google Drive valid. Pastikan izin berbagi dokumen disetel "Siapa saja yang memiliki link dapat melihat" agar dapat diperiksa Admin/SPI.',
      normalizedUrl: parsed.toString(),
      canOpenDirectly: true,
    };
  }

  const provider = resolveApprovedEvidenceProvider(host);
  if (!provider) {
    return {
      valid: false,
      https: true,
      category: UNSUPPORTED_EVIDENCE_PROVIDER,
      provider: UNSUPPORTED_EVIDENCE_PROVIDER,
      domain: host,
      statusLabel: 'Layanan Tidak Didukung',
      reachable: false,
      probeNote: UNSUPPORTED_EVIDENCE_REASON,
      reason: UNSUPPORTED_EVIDENCE_REASON,
      normalizedUrl: '',
      canOpenDirectly: false,
    };
  }

  return {
    valid: true,
    https: true,
    category: provider,
    provider,
    domain: host,
    statusLabel: 'Format HTTPS Valid',
    reachable: null,
    probeNote: `Format tautan HTTPS tervalidasi (${provider}). Pastikan tautan dapat diakses oleh peninjau Admin dan SPI.`,
    normalizedUrl: parsed.toString(),
    canOpenDirectly: true,
  };
}

/**
 * Menghasilkan Buffer PDF 1.4 A4 Landscape (841.89 x 595.28 pt).
 */
export function generateKpiPdfBuffer(reportPayload = {}) {
  const PAGE_W = 841.89;
  const PAGE_H = 595.28;
  const MARGIN_X = 28;
  const TABLE_W = PAGE_W - MARGIN_X * 2; // ~785.89 pt

  const title = reportPayload.title || 'LAPORAN CAPAIAN KEY PERFORMANCE INDICATOR (KPI)';
  const institution = reportPayload.institution || 'INSTITUT TEKNOLOGI PLN - PERFORMA ITPLN';
  const period = String(reportPayload.period || '2025/2026');
  const scopeLabel = reportPayload.scopeLabel || 'Unit Kerja';
  const generatedBy = reportPayload.generatedBy || 'Sistem PERFORMA ITPLN';
  const nowFallback = new Date();
  const printedDate = reportPayload.printedDate || nowFallback.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
  const printedTime = reportPayload.printedTime || `${nowFallback.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jakarta',
  }).replace(/:/g, '.')} WIB`;
  const printedBy = reportPayload.printedBy || generatedBy;
  const generatedAt = reportPayload.generatedAt || `${printedDate}, ${printedTime}`;
  const totalScore = reportPayload.totalScore !== undefined ? fmtNum(reportPayload.totalScore, 2) : '-';
  const approvalStatus = reportPayload.approvalStatus || 'Belum Mengirim';
  const rows = Array.isArray(reportPayload.rows) ? reportPayload.rows : [];
  const maxPositiveScore = Number(reportPayload.maxPositiveScore) > 0
    ? Number(reportPayload.maxPositiveScore)
    : (() => {
        const s = rows.reduce((acc, r) => acc + (Number(r?.bobot) > 0 ? Number(r.bobot) : 0), 0);
        return s > 0 ? Number(s.toFixed(2)) : 100;
      })();
  const filledIndicatorCount = Number.isFinite(Number(reportPayload.filledIndicatorCount))
    ? Number(reportPayload.filledIndicatorCount)
    : rows.filter((r) => r.ratioPercent !== null && r.ratioPercent !== undefined && Number.isFinite(Number(r.ratioPercent))).length;
  const totalIndicatorCount = Number.isFinite(Number(reportPayload.totalIndicatorCount))
    ? Number(reportPayload.totalIndicatorCount)
    : rows.length;
  const avgRatioText = reportPayload.avgRatioPercent !== undefined && reportPayload.avgRatioPercent !== null && Number.isFinite(Number(reportPayload.avgRatioPercent))
    ? ` | Rata-rata Capaian: ${fmtNum(reportPayload.avgRatioPercent, 2)}%`
    : '';

  // Definisi kolom tabel A4 Landscape (total = 785.89 pt), menghormati custom columnHeaders bila tersedia
  const colHdr = reportPayload.columnHeaders && typeof reportPayload.columnHeaders === 'object'
    ? reportPayload.columnHeaders
    : {};
  const customColLabel = (letter, fallback) => {
    const val = String(colHdr[letter] || '').trim();
    return val ? val.slice(0, 22) : fallback;
  };
  const cols = [
    { key: 'coord', label: 'Sel', w: 34, chars: 6 },
    { key: 'code', label: customColLabel('A', 'Kode'), w: 38, chars: 7 },
    { key: 'indikator', label: customColLabel('B', 'Indikator Kinerja KPI'), w: 180, chars: 34 },
    { key: 'pic', label: customColLabel('C', 'PIC'), w: 54, chars: 10 },
    { key: 'bobot', label: customColLabel('F', 'Bobot'), w: 38, chars: 7 },
    { key: 'target', label: customColLabel('G', 'Target (100%)'), w: 64, chars: 12 },
    { key: 'realisasi', label: customColLabel('E', 'Isian Realisasi'), w: 94, chars: 17 },
    { key: 'capaian', label: customColLabel('J', 'Capaian (%)'), w: 56, chars: 10 },
    { key: 'evaluasi', label: 'Status Evaluasi', w: 80, chars: 18 },
    { key: 'skor', label: customColLabel('K', 'Skor'), w: 38, chars: 7 },
    { key: 'eviden', label: 'Bukti Eviden (Klik)', w: 109.89, chars: 21 },
  ];

  const pages = [];
  let currentOps = [];
  let currentLinks = [];
  let cursorY = 0;

  const drawHeaderOnNewPage = (isFirstPage) => {
    currentOps = [];
    currentLinks = [];

    // Banner atas Prussian Petrol Navy (#094E68 -> 0.035, 0.306, 0.408)
    currentOps.push('0.035 0.306 0.408 rg');
    currentOps.push(`${MARGIN_X} ${PAGE_H - 64} ${TABLE_W.toFixed(2)} 40 re f`);

    currentOps.push('BT /F2 12 Tf 1 1 1 rg');
    currentOps.push(`${MARGIN_X + 12} ${PAGE_H - 42} Td (${escapePdfLiteral(title)}) Tj ET`);

    currentOps.push('BT /F1 8 Tf 0.77 0.87 0.91 rg');
    currentOps.push(`${MARGIN_X + 12} ${PAGE_H - 55} Td (${escapePdfLiteral(`${institution} | Periode: ${period} | Dicetak: ${generatedAt}`)}) Tj ET`);

    cursorY = PAGE_H - 76;

    if (isFirstPage) {
      // Strip ringkasan metadata laporan (mencantumkan konteks dashboard lengkap: skor/maksimum, indikator terisi, rata-rata capaian)
      const summaryLine = `Cakupan: ${scopeLabel} | Status: ${approvalStatus} | Skor KPI: ${totalScore} / ${fmtNum(maxPositiveScore, 0)} Poin | Indikator Terisi: ${filledIndicatorCount}/${totalIndicatorCount}${avgRatioText} | Standar Target: 100% | Oleh: ${generatedBy}`;
      const summaryLines = wrapText(summaryLine, 142, 2);
      const summaryBoxH = summaryLines.length > 1 ? 32 : 24;
      currentOps.push('0.969 0.980 0.984 rg');
      currentOps.push(`${MARGIN_X} ${(cursorY - summaryBoxH - 2).toFixed(2)} ${TABLE_W.toFixed(2)} ${summaryBoxH} re f`);
      currentOps.push('0.796 0.835 0.882 RG 0.6 w');
      currentOps.push(`${MARGIN_X} ${(cursorY - summaryBoxH - 2).toFixed(2)} ${TABLE_W.toFixed(2)} ${summaryBoxH} re S`);

      summaryLines.forEach((sLine, idx) => {
        const lineY = cursorY - 13 - idx * 10;
        currentOps.push('BT /F2 7.6 Tf 0.027 0.145 0.204 rg');
        currentOps.push(`${MARGIN_X + 8} ${lineY.toFixed(2)} Td (${escapePdfLiteral(sLine)}) Tj ET`);
      });
      cursorY -= summaryBoxH + 10;
    }

    // Header Kolom Tabel
    const headerH = 20;
    currentOps.push('0.929 0.953 0.965 rg');
    currentOps.push(`${MARGIN_X} ${cursorY - headerH} ${TABLE_W.toFixed(2)} ${headerH} re f`);
    currentOps.push('0.392 0.455 0.545 RG 0.7 w');
    currentOps.push(`${MARGIN_X} ${cursorY - headerH} ${TABLE_W.toFixed(2)} ${headerH} re S`);

    let colX = MARGIN_X;
    for (const col of cols) {
      currentOps.push('BT /F2 7.2 Tf 0.027 0.145 0.204 rg');
      currentOps.push(`${(colX + 3).toFixed(2)} ${(cursorY - 13).toFixed(2)} Td (${escapePdfLiteral(col.label)}) Tj ET`);
      colX += col.w;
      currentOps.push('0.796 0.835 0.882 RG 0.5 w');
      currentOps.push(`${colX.toFixed(2)} ${(cursorY - headerH).toFixed(2)} m ${colX.toFixed(2)} ${cursorY.toFixed(2)} l S`);
    }
    cursorY -= headerH;
  };

  const commitPage = () => {
    pages.push({ ops: currentOps, links: currentLinks });
  };

  drawHeaderOnNewPage(true);

  if (rows.length === 0) {
    currentOps.push('BT /F1 9 Tf 0.278 0.333 0.412 rg');
    currentOps.push(`${MARGIN_X + 12} ${cursorY - 24} Td (Belum ada baris data KPI yang tersedia atau disahkan pada cakupan laporan ini.) Tj ET`);
  } else {
    let lastSection = '';
    for (const row of rows) {
      const sectionHeader = row.sectionCode ? `PERSPEKTIF ${row.sectionCode}: ${row.sectionTitle || ''}` : '';
      if (sectionHeader && sectionHeader !== lastSection) {
        if (cursorY - 22 < 42) {
          commitPage();
          drawHeaderOnNewPage(false);
        }
        const secH = 16;
        currentOps.push('0.035 0.306 0.408 rg');
        currentOps.push(`${MARGIN_X} ${(cursorY - secH).toFixed(2)} ${TABLE_W.toFixed(2)} ${secH} re f`);
        currentOps.push('BT /F2 7.5 Tf 1 1 1 rg');
        currentOps.push(`${MARGIN_X + 6} ${(cursorY - 11).toFixed(2)} Td (${escapePdfLiteral(sectionHeader)}) Tj ET`);
        cursorY -= secH;
        lastSection = sectionHeader;
      }

      const ratioNum = row.ratioPercent !== null && row.ratioPercent !== undefined && row.ratioPercent !== ''
        ? Number(row.ratioPercent)
        : null;
      const hasRatio = ratioNum !== null && Number.isFinite(ratioNum);
      const needsEval = hasRatio && ratioNum < 100;
      const evalBaseText = !hasRatio
        ? 'Belum Diisi'
        : needsEval
          ? 'Perlu Evaluasi (<100%)'
          : 'Tercapai (>=100%)';
      const evalLines = wrapText(evalBaseText, cols[8].chars, 2);
      if (row.spiStatusLabel && row.spiStatusCode && row.spiStatusCode !== 'MENUNGGU_ADMIN') {
        if (row.spiStatusCode === 'BELUM_DIPERIKSA' && row.adminValidated) {
          evalLines.push(...wrapText('Admin: Disahkan', cols[8].chars, 1));
        }
        evalLines.push(...wrapText(`SPI: ${row.spiStatusLabel}`, cols[8].chars, 2));
      }

      const evList = Array.isArray(row.evidences) ? row.evidences : [];
      const resolveEvClickUrl = (ev) => {
        const signed = String(ev?.signedUrl || '').trim();
        if (/^https?:\/\//i.test(signed)) return signed;
        const ext = String(ev?.url || '').trim();
        if (/^https?:\/\//i.test(ext)) return ext;
        return '';
      };
      const resolveEvShortTag = (ev, clickUrl) => {
        const mime = String(ev?.mimeType || '').toLowerCase();
        const fname = String(ev?.fileName || '').toLowerCase();
        if (mime.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(fname)) return '[IMG]';
        if (mime === 'application/pdf' || /\.pdf$/i.test(fname)) return '[PDF]';
        if (clickUrl) return '[LINK]';
        return '[FILE]';
      };

      const evidenEntries = [];
      if (evList.length === 0) {
        evidenEntries.push({ text: 'Belum ada', url: '' });
      } else {
        const maxDisplayEv = evList.length > 4 ? 3 : 4;
        evList.slice(0, maxDisplayEv).forEach((ev) => {
          const clickUrl = resolveEvClickUrl(ev);
          const tag = resolveEvShortTag(ev, clickUrl);
          const rawName = toAsciiSafe(ev?.label || ev?.fileName || 'Bukti');
          const budget = Math.max(6, cols[10].chars - tag.length - 1);
          const shortName = rawName.length <= budget
            ? rawName
            : `${rawName.slice(0, Math.max(3, budget - 2)).trimEnd()}..`;
          evidenEntries.push({ text: `${tag} ${shortName}`, url: clickUrl });
        });
        if (evList.length > maxDisplayEv) {
          evidenEntries.push({ text: `+${evList.length - maxDisplayEv} bukti lainnya`, url: '' });
        }
      }

      const cellLines = {
        coord: [row.excelCoord || '-'],
        code: [row.code || '-'],
        indikator: wrapText(row.indikator || '-', cols[2].chars, 4),
        pic: wrapText(row.picLabel || row.primaryPic || '-', cols[3].chars, 3),
        bobot: [fmtNum(row.bobot, 2)],
        target: wrapText(row.targetLabel || fmtNum(row.targetNum, 2), cols[5].chars, 2),
        realisasi: wrapText(row.realisasiSummary || '-', cols[6].chars, 3),
        capaian: [hasRatio ? `${fmtNum(ratioNum, 2)}%` : '-'],
        evaluasi: evalLines,
        skor: [fmtNum(row.weightedScore, 2)],
        eviden: evidenEntries.map((entry) => entry.text),
      };

      const maxLines = Math.max(...Object.values(cellLines).map((arr) => arr.length), 1);
      const rowH = Math.max(18, maxLines * 9.5 + 7);

      if (cursorY - rowH < 38) {
        commitPage();
        drawHeaderOnNewPage(false);
      }

      if (needsEval) {
        // Latar tipis penanda evaluasi (<100%)
        currentOps.push('1 0.984 0.922 rg');
        currentOps.push(`${MARGIN_X} ${(cursorY - rowH).toFixed(2)} ${TABLE_W.toFixed(2)} ${rowH.toFixed(2)} re f`);
      }

      currentOps.push('0.847 0.894 0.918 RG 0.45 w');
      currentOps.push(`${MARGIN_X} ${(cursorY - rowH).toFixed(2)} ${TABLE_W.toFixed(2)} ${rowH.toFixed(2)} re S`);

      let colX = MARGIN_X;
      for (const col of cols) {
        const lines = cellLines[col.key] || ['-'];
        let rgb = '0.027 0.145 0.204';
        let font = '/F1';
        if (col.key === 'coord' || col.key === 'code') {
          font = '/F3';
          rgb = '0.035 0.306 0.408';
        } else if (col.key === 'capaian' || col.key === 'evaluasi') {
          font = '/F2';
          if (hasRatio) {
            rgb = ratioNum >= 100
              ? '0.086 0.396 0.204'
              : ratioNum >= 90
                ? '0.573 0.251 0.055'
                : '0.725 0.110 0.110';
          } else {
            rgb = '0.278 0.333 0.412';
          }
        } else if (col.key === 'eviden') {
          evidenEntries.forEach((entry, idx) => {
            const textY = cursorY - 10 - idx * 9.2;
            const isClickable = Boolean(entry.url);
            const entryFont = isClickable ? '/F2' : '/F1';
            const entryRgb = isClickable ? '0.055 0.455 0.502' : '0.278 0.333 0.412';
            currentOps.push(`BT ${entryFont} 6.8 Tf ${entryRgb} rg`);
            currentOps.push(`${(colX + 3).toFixed(2)} ${textY.toFixed(2)} Td (${escapePdfLiteral(entry.text)}) Tj ET`);
            if (isClickable) {
              const approxTextW = Math.min(col.w - 6, Math.max(24, entry.text.length * 3.7));
              currentOps.push('0.055 0.455 0.502 RG 0.4 w');
              currentOps.push(
                `${(colX + 3).toFixed(2)} ${(textY - 1.4).toFixed(2)} m ${(colX + 3 + approxTextW).toFixed(2)} ${(textY - 1.4).toFixed(2)} l S`,
              );
              currentLinks.push({
                rect: [colX + 1.5, textY - 2.2, colX + col.w - 1.5, textY + 7.2],
                url: entry.url,
              });
            }
          });
          colX += col.w;
          currentOps.push('0.886 0.910 0.941 RG 0.35 w');
          currentOps.push(`${colX.toFixed(2)} ${(cursorY - rowH).toFixed(2)} m ${colX.toFixed(2)} ${cursorY.toFixed(2)} l S`);
          continue;
        }

        lines.forEach((ln, idx) => {
          const textY = cursorY - 10 - idx * 9.2;
          currentOps.push(`BT ${font} 7 Tf ${rgb} rg`);
          currentOps.push(`${(colX + 3).toFixed(2)} ${textY.toFixed(2)} Td (${escapePdfLiteral(ln)}) Tj ET`);
        });

        colX += col.w;
        currentOps.push('0.886 0.910 0.941 RG 0.35 w');
        currentOps.push(`${colX.toFixed(2)} ${(cursorY - rowH).toFixed(2)} m ${colX.toFixed(2)} ${cursorY.toFixed(2)} l S`);
      }

      cursorY -= rowH;
    }
  }

  commitPage();

  // Rakitan objek PDF 1.4
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const fontMonoId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');

  const pagesRootPlaceholderIndex = objects.length;
  const pagesRootId = addObj(''); // diisi setelah seluruh halaman selesai dibuat
  const pageIds = [];

  const safePrintedByClean = toAsciiSafe(printedBy);
  const compactPrintedBy = safePrintedByClean.length > 52
    ? `${safePrintedByClean.slice(0, 49).trimEnd()}...`
    : safePrintedByClean;
  const rightFooterLine = `Dicetak oleh: ${compactPrintedBy} | Tanggal: ${toAsciiSafe(printedDate)} | Waktu: ${toAsciiSafe(printedTime)}`;
  const rightFooterW = estimateHelveticaWidth(rightFooterLine, 7.2);
  const rightFooterX = Math.max(MARGIN_X + 275, PAGE_W - MARGIN_X - rightFooterW);

  pages.forEach((pg, pageIdx) => {
    const footerLine = `PERFORMA ITPLN - Dokumen Resmi Evaluasi KPI | Halaman ${pageIdx + 1} dari ${pages.length}`;
    const fullStream = [
      ...pg.ops,
      '0.847 0.894 0.918 RG 0.45 w',
      `${MARGIN_X} 29 m ${(PAGE_W - MARGIN_X).toFixed(2)} 29 l S`,
      'BT /F1 7.2 Tf 0.278 0.333 0.412 rg',
      `${MARGIN_X} 18 Td (${escapePdfLiteral(footerLine)}) Tj ET`,
      'BT /F1 7.2 Tf 0.278 0.333 0.412 rg',
      `${rightFooterX.toFixed(2)} 18 Td (${escapePdfLiteral(rightFooterLine)}) Tj ET`,
    ].join('\n');
    const streamBytes = Buffer.byteLength(fullStream, 'latin1');
    const contentId = addObj(`<< /Length ${streamBytes} >>\nstream\n${fullStream}\nendstream`);

    const annotIds = pg.links.map((lnk) => {
      const [x1, y1, x2, y2] = lnk.rect.map((n) => n.toFixed(2));
      const safeUri = encodePdfUri(lnk.url);
      return addObj(
        `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /S /URI /URI (${safeUri}) >> >>`,
      );
    });

    const annotsEntry = annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(' ')}]` : '';
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesRootId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R /F3 ${fontMonoId} 0 R >> >> /Contents ${contentId} 0 R${annotsEntry} >>`,
    );
    pageIds.push(pageId);
  });

  objects[pagesRootPlaceholderIndex] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesRootId} 0 R >>`);
  const infoId = addObj(
    `<< /Title (${escapePdfLiteral(title)}) /Creator (PERFORMA ITPLN Backend PDF Engine) /Producer (PERFORMA ITPLN Node PDF 1.4) >>`,
  );

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary')];
  let byteOffset = chunks[0].length;
  const offsets = [0];

  objects.forEach((body, i) => {
    offsets.push(byteOffset);
    const objStr = `${i + 1} 0 obj\n${body}\nendobj\n`;
    const buf = Buffer.from(objStr, 'latin1');
    chunks.push(buf);
    byteOffset += buf.length;
  });

  const xrefOffset = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f `];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
  }
  const trailer = `${xrefLines.join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));

  return Buffer.concat(chunks);
}

/**
 * Menghasilkan dokumen Excel (.xls) terformat dari backend lengkap dengan koordinat sel Excel dan tautan klik bukti.
 */
export function generateKpiExcelBuffer(reportPayload = {}) {
  const title = reportPayload.title || 'REKAPITULASI CAPAIAN KEY PERFORMANCE INDICATOR (KPI) - PERFORMA ITPLN';
  const period = String(reportPayload.period || '2025/2026');
  const scopeLabel = reportPayload.scopeLabel || 'Seluruh Unit Disahkan';
  const totalScore = reportPayload.totalScore !== undefined ? fmtNum(reportPayload.totalScore, 2) : '-';
  const approvalStatus = reportPayload.approvalStatus || 'Disahkan Admin';
  const rows = Array.isArray(reportPayload.rows) ? reportPayload.rows : [];

  const bodyHtml = rows
    .map((row) => {
      const ratioNum = row.ratioPercent !== null && row.ratioPercent !== undefined && row.ratioPercent !== ''
        ? Number(row.ratioPercent)
        : null;
      const hasRatio = ratioNum !== null && Number.isFinite(ratioNum);
      const needsEval = hasRatio && ratioNum < 100;
      const statusText = !hasRatio
        ? 'Belum Diisi'
        : needsEval
          ? 'Perlu Evaluasi (< 100%)'
          : 'Tercapai (>= 100%)';
      const color = !hasRatio ? '#475569' : ratioNum >= 100 ? '#166534' : ratioNum >= 90 ? '#92400E' : '#B91C1C';
      const evLinks = (Array.isArray(row.evidences) ? row.evidences : [])
        .map((ev) => {
          const lbl = escapeHtml(ev.label || ev.fileName || 'Bukti Eviden', true);
          const signedUrl = String(ev.signedUrl || '').trim();
          const extUrl = String(ev.url || '').trim();
          const clickUrl = /^https?:\/\//i.test(signedUrl)
            ? signedUrl
            : (/^https?:\/\//i.test(extUrl) ? extUrl : '');
          const mime = String(ev.mimeType || '').toLowerCase();
          const fname = String(ev.fileName || '').toLowerCase();
          const typeTag = mime.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(fname)
            ? 'GAMBAR'
            : (mime === 'application/pdf' || /\.pdf$/i.test(fname)
                ? 'PDF'
                : (clickUrl ? 'TAUTAN' : 'BERKAS'));
          const folderHint = ev.folderPath ? ` <span style="color:#64748B;font-size:10px;">[${escapeHtml(ev.folderPath, true)}]</span>` : '';
          if (clickUrl) {
            return `<a href="${escapeHtml(clickUrl)}" target="_blank" style="color:#0E7480;font-weight:bold;text-decoration:underline;">[${typeTag}] ${lbl}</a>${folderHint}`;
          }
          return `[${typeTag}] ${lbl} (${escapeHtml(ev.fileName || 'Berkas Lokal', true)})${folderHint}`;
        })
        .join('<br/>');

      return `<tr style="${needsEval ? 'background:#FFFBEB;' : ''}">
        <td style="font-family:Consolas,monospace;font-weight:bold;">${escapeHtml(row.excelCoord || '-', true)}</td>
        <td style="font-family:Consolas,monospace;font-weight:bold;">${escapeHtml(row.code || '-', true)}</td>
        <td>${escapeHtml(row.indikator || '-', true)}</td>
        <td>${escapeHtml(row.picLabel || row.primaryPic || '-', true)}</td>
        <td style="text-align:right;">${escapeHtml(fmtNum(row.bobot, 2))}</td>
        <td style="text-align:right;">${escapeHtml(row.targetLabel || fmtNum(row.targetNum, 2), true)}</td>
        <td>${escapeHtml(row.realisasiSummary || '-', true)}</td>
        <td style="text-align:right;font-weight:bold;color:${color};">${hasRatio ? escapeHtml(`${fmtNum(ratioNum, 2)}%`) : '-'}</td>
        <td style="font-weight:bold;color:${color};">${escapeHtml(statusText, true)}</td>
        <td style="text-align:right;font-weight:bold;">${escapeHtml(fmtNum(row.weightedScore, 2))}</td>
        <td>${escapeHtml(row.note || '-', true)}</td>
        <td>${evLinks || 'Belum ada bukti'}</td>
      </tr>`;
    })
    .join('');

  const html = `\ufeff<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: Arial, sans-serif; font-size: 11px; color: #072534; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #94A3B8; padding: 6px 8px; vertical-align: top; }
    th { background: #094E68; color: #FFFFFF; font-weight: bold; }
  </style>
</head>
<body>
  <h2>${escapeHtml(title)}</h2>
  <p><strong>Periode:</strong> ${escapeHtml(period)} | <strong>Cakupan:</strong> ${escapeHtml(scopeLabel)} | <strong>Status:</strong> ${escapeHtml(approvalStatus)} | <strong>Skor KPI:</strong> ${escapeHtml(totalScore)}</p>
  <p style="font-size:10px;color:#475569;margin-top:0;">Klik langsung tautan bukti [GAMBAR], [PDF], atau [TAUTAN] di bawah untuk membuka berkas. Berkas server dilindungi tanda tangan kriptografi HMAC-SHA256 &amp; integritas SHA-256.</p>
  <table>
    <thead>
      <tr>
        <th>Koordinat Sel Excel</th>
        <th>Kode</th>
        <th>Indikator Kinerja KPI</th>
        <th>PIC Utama &amp; Co-PIC</th>
        <th>Bobot (F)</th>
        <th>Target 100% (G)</th>
        <th>Isian Realisasi (E)</th>
        <th>Capaian % (J)</th>
        <th>Status Evaluasi</th>
        <th>Skor (K)</th>
        <th>Catatan / Koreksi</th>
        <th>Tautan &amp; Berkas Eviden</th>
      </tr>
    </thead>
    <tbody>${bodyHtml}</tbody>
  </table>
</body>
</html>`;

  return Buffer.from(html, 'utf8');
}
