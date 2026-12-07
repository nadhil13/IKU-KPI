/**
 * Generator Workbook Excel OOXML (.xlsx) Asli tanpa dependensi eksternal (murni Node 24 zlib + ZIP).
 * Menghasilkan berkas application/vnd.openxmlformats-officedocument.spreadsheetml.sheet valid dengan:
 * - Sheet 1 ("Rekap KPI"): Metadata konteks dashboard (skor/maksimum, indikator terisi, rata-rata capaian),
 *   sel bertipe numerik asli (Bobot, Target, Capaian %, Skor), rumus Excel asli (=SUMIF / =SUM),
 *   status evaluasi, status pemeriksaan SPI, dan hyperlink aktif ke bukti eviden.
 * - Sheet 2 ("Manifest Eviden"): Indeks lengkap seluruh berkas & tautan eviden beserta SHA-256 & hyperlink aktif.
 */
import zlib from 'node:zlib';

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len
    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0, 14); // mod date
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function stripIllegalXmlChars(str) {
  const raw = String(str ?? '');
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08)
      || code === 0x0b
      || code === 0x0c
      || (code >= 0x0e && code <= 0x1f)
      || code === 0x7f
    ) {
      out += ' ';
    } else {
      out += raw[i];
    }
  }
  return out;
}

function sanitizeFormulaText(raw) {
  const str = stripIllegalXmlChars(raw);
  const trimmed = str.trimStart();
  if (!trimmed || trimmed === '-') return str;
  if (/^[=+@]/.test(trimmed)) return `'${str}`;
  if (trimmed.startsWith('-') && !/^-\d/.test(trimmed)) return `'${str}`;
  return str;
}

function escapeXml(value) {
  return stripIllegalXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdx1Based) {
  let n = colIdx1Based;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function cellStr(ref, value, styleIdx = 4, { preventFormula = true } = {}) {
  const safeVal = preventFormula ? sanitizeFormulaText(value) : stripIllegalXmlChars(value);
  return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${escapeXml(safeVal)}</t></is></c>`;
}

function cellNum(ref, numVal, styleIdx = 5) {
  const n = Number(numVal);
  if (numVal === null || numVal === undefined || numVal === '' || !Number.isFinite(n)) {
    return cellStr(ref, '-', styleIdx === 8 ? 7 : 4, { preventFormula: false });
  }
  return `<c r="${ref}" t="n" s="${styleIdx}"><v>${Number(n.toFixed(4))}</v></c>`;
}

function cellFormula(ref, formulaExpr, cachedValue, styleIdx = 12) {
  const n = Number(cachedValue);
  const cachedXml = Number.isFinite(n) ? `<v>${Number(n.toFixed(4))}</v>` : '';
  return `<c r="${ref}" s="${styleIdx}"><f>${escapeXml(formulaExpr)}</f>${cachedXml}</c>`;
}

function fmtIdNum(val, decimals = 2) {
  const n = Number(val);
  if (val === null || val === undefined || val === '' || !Number.isFinite(n)) return '-';
  return n.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

function resolveClickUrl(ev) {
  const signed = String(ev?.signedUrl || '').trim();
  if (/^https?:\/\//i.test(signed)) return signed;
  const ext = String(ev?.url || '').trim();
  if (/^https?:\/\//i.test(ext)) return ext;
  return '';
}

function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
    <numFmt numFmtId="165" formatCode="0.00&quot;%&quot;"/>
  </numFmts>
  <fonts count="7">
    <font><sz val="10"/><color rgb="FF072534"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF072534"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF92400E"/><name val="Calibri"/></font>
    <font><u/><sz val="10"/><color rgb="FF0E7480"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF094E68"/><name val="Calibri"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF094E68"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF7FAFB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEDF3F6"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="14">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="165" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="165" fontId="4" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="6" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;
}

function buildSheetRelsXml(links) {
  const rels = links
    .map(
      (lnk) =>
        `  <Relationship Id="${escapeXml(lnk.rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(lnk.url)}" TargetMode="External"/>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels}
</Relationships>`;
}

/**
 * Menghasilkan Buffer Workbook OOXML (.xlsx) asli dengan 2 sheet:
 * 1) Rekap KPI (sel numerik, rumus Excel =SUMIF & =SUM, konteks dashboard, hyperlink eviden)
 * 2) Manifest Eviden (daftar berkas/tautan eviden, folder privat, SHA-256, status SPI, hyperlink aktif)
 */
export function generateKpiXlsxBuffer(reportPayload = {}) {
  const title = String(reportPayload.title || 'REKAPITULASI CAPAIAN KEY PERFORMANCE INDICATOR (KPI) - PERFORMA ITPLN');
  const period = String(reportPayload.period || '2025/2026');
  const scopeLabel = String(reportPayload.scopeLabel || 'Seluruh Unit Kerja ITPLN');
  const approvalStatus = String(reportPayload.approvalStatus || 'Belum Mengirim');
  const generatedBy = String(reportPayload.generatedBy || 'Sistem PERFORMA ITPLN');
  const generatedAt = String(reportPayload.generatedAt || new Date().toLocaleString('id-ID'));
  const rows = Array.isArray(reportPayload.rows) ? reportPayload.rows : [];

  const maxPositiveScore = Number(reportPayload.maxPositiveScore) > 0
    ? Number(reportPayload.maxPositiveScore)
    : (() => {
        const sumPos = rows.reduce((acc, r) => {
          const b = Number(r?.bobot);
          return Number.isFinite(b) && b > 0 ? acc + b : acc;
        }, 0);
        return sumPos > 0 ? Number(sumPos.toFixed(2)) : 100;
      })();

  const filledIndicatorCount = Number.isFinite(Number(reportPayload.filledIndicatorCount))
    ? Number(reportPayload.filledIndicatorCount)
    : rows.filter((r) => r.ratioPercent !== null && r.ratioPercent !== undefined && Number.isFinite(Number(r.ratioPercent))).length;
  const totalIndicatorCount = Number.isFinite(Number(reportPayload.totalIndicatorCount))
    ? Number(reportPayload.totalIndicatorCount)
    : rows.length;
  const avgRatioPercent = reportPayload.avgRatioPercent !== undefined && reportPayload.avgRatioPercent !== null && Number.isFinite(Number(reportPayload.avgRatioPercent))
    ? Number(reportPayload.avgRatioPercent)
    : (() => {
        const filled = rows.filter((r) => r.ratioPercent !== null && r.ratioPercent !== undefined && Number.isFinite(Number(r.ratioPercent)));
        if (filled.length === 0) return null;
        return Number((filled.reduce((s, r) => s + Number(r.ratioPercent), 0) / filled.length).toFixed(2));
      })();
  const totalScoreNum = Number.isFinite(Number(reportPayload.totalScore))
    ? Number(reportPayload.totalScore)
    : Number(rows.reduce((s, r) => s + (Number(r.weightedScore) || 0), 0).toFixed(2));

  // ---------- SHEET 1: REKAP KPI ----------
  const sheet1Rows = [];
  const sheet1Links = [];
  const sheet1Merges = ['A1:M1', 'A2:M2', 'A3:C3', 'D3:F3', 'G3:I3', 'J3:M3'];

  sheet1Rows.push(
    `<row r="1" ht="28" customHeight="1">${cellStr('A1', title, 1, { preventFormula: false })}</row>`,
  );
  sheet1Rows.push(
    `<row r="2" ht="20" customHeight="1">${cellStr(
      'A2',
      `Periode: ${period} | Cakupan: ${scopeLabel} | Status: ${approvalStatus} | Dicetak: ${generatedAt} | Oleh: ${generatedBy}`,
      2,
      { preventFormula: false },
    )}</row>`,
  );
  sheet1Rows.push(
    `<row r="3" ht="22" customHeight="1">${[
      cellStr('A3', `Skor Capaian KPI: ${fmtIdNum(totalScoreNum, 2)} / ${fmtIdNum(maxPositiveScore, 0)} Poin`, 11, { preventFormula: false }),
      cellStr('D3', `Indikator Terisi: ${filledIndicatorCount}/${totalIndicatorCount}`, 11, { preventFormula: false }),
      cellStr('G3', `Rata-rata Capaian Riil: ${avgRatioPercent !== null ? `${fmtIdNum(avgRatioPercent, 2)}%` : '-'}`, 11, { preventFormula: false }),
      cellStr('J3', 'Standar Target: 100% (< 100% Ditandai Evaluasi)', 2, { preventFormula: false }),
    ].join('')}</row>`,
  );
  sheet1Rows.push('<row r="4" ht="8" customHeight="1"/>');

  const sheet1Headers = [
    'Sel Excel',
    'Kode',
    'Indikator Kinerja KPI',
    'PIC Utama & Co-PIC',
    'Bobot (F)',
    'Target 100% (G)',
    'Satuan / Label Target',
    'Isian Realisasi (E)',
    'Capaian % (J)',
    'Status Evaluasi',
    'Skor (K)',
    'Status Pemeriksaan SPI',
    'Catatan & Bukti Eviden',
  ];
  sheet1Rows.push(
    `<row r="5" ht="26" customHeight="1">${sheet1Headers.map((h, i) => cellStr(`${colLetter(i + 1)}5`, h, 3, { preventFormula: false })).join('')}</row>`,
  );

  const firstDataRow = 6;
  let curRow = firstDataRow;
  let positiveWeightTotal = 0;
  let rawWeightedSum = 0;
  const manifestRows = [];

  for (const row of rows) {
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

    const bobotNum = Number(row.bobot);
    if (Number.isFinite(bobotNum) && bobotNum > 0) positiveWeightTotal += bobotNum;
    const scoreNum = hasRatio && Number.isFinite(Number(row.weightedScore)) ? Number(row.weightedScore) : 0;
    rawWeightedSum += scoreNum;

    const evList = Array.isArray(row.evidences) ? row.evidences : [];
    let firstClickUrl = '';
    const evSummaries = [];
    evList.forEach((ev) => {
      const clickUrl = resolveClickUrl(ev);
      if (!firstClickUrl && clickUrl) firstClickUrl = clickUrl;
      const evTitle = String(ev?.label || ev?.fileName || 'Bukti Eviden');
      const kindTag = ev?.kind === 'file' ? (ev?.fileName || 'Berkas Server') : (ev?.url || 'Tautan HTTPS');
      evSummaries.push(`${evTitle} (${kindTag})`);
      manifestRows.push({
        code: row.code || '-',
        excelCoord: row.excelCoord || '-',
        indikator: row.indikator || '-',
        unitOrPic: ev?.unitName || ev?.ownerUnit || row.primaryPic || '-',
        kind: ev?.kind === 'file' ? 'Berkas Terunggah' : 'Tautan HTTPS',
        label: evTitle,
        refName: ev?.kind === 'file' ? (ev?.fileName || 'Dokumen') : (ev?.url || '-'),
        folderPath: ev?.folderPath ? `uploads/${ev.folderPath}` : '-',
        sha256: ev?.sha256 || '-',
        verifyStatus: ev?.status || 'VERIFIED',
        spiStatus: row.spiStatusLabel || (hasRatio ? 'Belum Diperiksa' : 'Menunggu Admin'),
        clickUrl,
      });
    });

    const noteAndEvText = [
      row.note ? `Catatan: ${row.note}` : '',
      evSummaries.length > 0 ? `Bukti (${evSummaries.length}): ${evSummaries.join('; ')}` : 'Belum ada bukti',
    ]
      .filter(Boolean)
      .join(' | ');

    const txtStyle = needsEval ? 7 : 4;
    const numStyle = needsEval ? 8 : 5;
    const pctStyle = needsEval ? 9 : 6;
    const evStyle = firstClickUrl ? 10 : txtStyle;

    if (firstClickUrl) {
      const rId = `rIdHl${sheet1Links.length + 1}`;
      sheet1Links.push({ ref: `M${curRow}`, rId, url: firstClickUrl });
    }

    const spiStatusText = row.spiStatusLabel || (hasRatio ? 'Belum Diperiksa' : 'Menunggu Admin');
    const targetNumVal = row.targetNum !== null && row.targetNum !== undefined && row.targetNum !== '' && Number.isFinite(Number(row.targetNum))
      ? Number(row.targetNum)
      : null;

    const cellsXml = [
      cellStr(`A${curRow}`, row.excelCoord || '-', txtStyle),
      cellStr(`B${curRow}`, row.code || '-', txtStyle),
      cellStr(`C${curRow}`, row.indikator || '-', txtStyle),
      cellStr(`D${curRow}`, row.picLabel || row.primaryPic || '-', txtStyle),
      cellNum(`E${curRow}`, Number.isFinite(bobotNum) ? bobotNum : null, numStyle),
      targetNumVal !== null ? cellNum(`F${curRow}`, targetNumVal, numStyle) : cellStr(`F${curRow}`, row.targetLabel || '-', txtStyle),
      cellStr(`G${curRow}`, row.targetLabel || '-', txtStyle),
      cellStr(`H${curRow}`, row.realisasiSummary || '-', txtStyle),
      hasRatio ? cellNum(`I${curRow}`, ratioNum, pctStyle) : cellStr(`I${curRow}`, '-', txtStyle, { preventFormula: false }),
      cellStr(`J${curRow}`, statusText, txtStyle),
      cellNum(`K${curRow}`, scoreNum, numStyle),
      cellStr(`L${curRow}`, spiStatusText, txtStyle),
      cellStr(`M${curRow}`, noteAndEvText, evStyle),
    ].join('');

    sheet1Rows.push(`<row r="${curRow}">${cellsXml}</row>`);
    curRow += 1;
  }

  const lastDataRow = Math.max(firstDataRow, curRow - 1);
  const totalRowNum = curRow;
  sheet1Merges.push(`A${totalRowNum}:D${totalRowNum}`);

  if (rows.length > 0) {
    const clampedCachedScore = Number(Math.min(Math.max(100, maxPositiveScore), Math.max(-25, rawWeightedSum)).toFixed(2));
    sheet1Rows.push(
      `<row r="${totalRowNum}" ht="24" customHeight="1">${[
        cellStr(`A${totalRowNum}`, `TOTAL CAPAIAN KPI (${filledIndicatorCount}/${totalIndicatorCount} INDIKATOR TERISI)`, 11, { preventFormula: false }),
        cellFormula(`E${totalRowNum}`, `SUMIF(E${firstDataRow}:E${lastDataRow},">0")`, Number(positiveWeightTotal.toFixed(2)), 12),
        cellStr(`F${totalRowNum}`, '', 11, { preventFormula: false }),
        cellStr(`G${totalRowNum}`, `Maks. ${fmtIdNum(maxPositiveScore, 0)} Poin`, 11, { preventFormula: false }),
        cellStr(`H${totalRowNum}`, '', 11, { preventFormula: false }),
        cellStr(`I${totalRowNum}`, avgRatioPercent !== null ? `${fmtIdNum(avgRatioPercent, 2)}%` : '-', 11, { preventFormula: false }),
        cellStr(`J${totalRowNum}`, approvalStatus, 11, { preventFormula: false }),
        cellFormula(`K${totalRowNum}`, `SUM(K${firstDataRow}:K${lastDataRow})`, clampedCachedScore, 12),
        cellStr(`L${totalRowNum}`, '', 11, { preventFormula: false }),
        cellStr(`M${totalRowNum}`, `Total Eviden: ${manifestRows.length} dokumen/tautan (lihat sheet Manifest Eviden)`, 11, { preventFormula: false }),
      ].join('')}</row>`,
    );
  } else {
    sheet1Rows.push(
      `<row r="${totalRowNum}" ht="22" customHeight="1">${cellStr(`A${totalRowNum}`, 'Belum ada baris data KPI yang tersedia pada cakupan laporan ini.', 11, { preventFormula: false })}</row>`,
    );
  }

  const sheet1Cols = [11, 10, 44, 24, 11, 13, 18, 30, 14, 24, 12, 22, 46];
  const sheet1ColsXml = sheet1Cols
    .map((w, idx) => `    <col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('\n');
  const sheet1HyperlinksXml = sheet1Links.length > 0
    ? `\n  <hyperlinks>\n${sheet1Links.map((l) => `    <hyperlink ref="${l.ref}" r:id="${l.rId}"/>`).join('\n')}\n  </hyperlinks>`
    : '';
  const sheet1AutoFilterXml = rows.length > 0
    ? `\n  <autoFilter ref="A5:M${lastDataRow}"/>`
    : '';

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews>
    <sheetView tabSelected="1" workbookViewId="0">
      <pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>
${sheet1ColsXml}
  </cols>
  <sheetData>
${sheet1Rows.join('\n')}
  </sheetData>${sheet1AutoFilterXml}
  <mergeCells count="${sheet1Merges.length}">
${sheet1Merges.map((m) => `    <mergeCell ref="${m}"/>`).join('\n')}
  </mergeCells>${sheet1HyperlinksXml}
  <pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
  <pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;

  // ---------- SHEET 2: MANIFEST EVIDEN ----------
  const sheet2Rows = [];
  const sheet2Links = [];
  const sheet2Merges = ['A1:M1', 'A2:M2'];

  sheet2Rows.push(
    `<row r="1" ht="26" customHeight="1">${cellStr('A1', `MANIFEST BERKAS & TAUTAN BUKTI DUKUNG (EVIDEN) - PERIODE ${period}`, 1, { preventFormula: false })}</row>`,
  );
  sheet2Rows.push(
    `<row r="2" ht="20" customHeight="1">${cellStr(
      'A2',
      `Cakupan: ${scopeLabel} | Total Bukti: ${manifestRows.length} | Status: ${approvalStatus} | Dilindungi SHA-256 & Tautan HMAC-SHA256`,
      2,
      { preventFormula: false },
    )}</row>`,
  );
  sheet2Rows.push('<row r="3" ht="8" customHeight="1"/>');

  const sheet2Headers = [
    'No',
    'Kode Indikator',
    'Sel Excel',
    'Indikator Kinerja',
    'Unit / PIC',
    'Jenis Bukti',
    'Judul Dokumen',
    'Nama Berkas / URL',
    'Folder Privat Server',
    'Hash SHA-256',
    'Status Verifikasi Admin',
    'Status Pemeriksaan SPI',
    'Tautan Aktif (Klik)',
  ];
  sheet2Rows.push(
    `<row r="4" ht="24" customHeight="1">${sheet2Headers.map((h, i) => cellStr(`${colLetter(i + 1)}4`, h, 3, { preventFormula: false })).join('')}</row>`,
  );

  let evRowNum = 5;
  if (manifestRows.length === 0) {
    sheet2Merges.push('A5:M5');
    sheet2Rows.push(
      `<row r="5" ht="22" customHeight="1">${cellStr('A5', 'Belum ada berkas atau tautan bukti dukung pada cakupan laporan ini.', 11, { preventFormula: false })}</row>`,
    );
  } else {
    manifestRows.forEach((ev, idx) => {
      let linkCell;
      if (ev.clickUrl) {
        const rId = `rIdEv${sheet2Links.length + 1}`;
        sheet2Links.push({ ref: `M${evRowNum}`, rId, url: ev.clickUrl });
        linkCell = cellStr(`M${evRowNum}`, `Buka Bukti (${ev.label})`, 10);
      } else {
        linkCell = cellStr(`M${evRowNum}`, '-', 4, { preventFormula: false });
      }
      sheet2Rows.push(
        `<row r="${evRowNum}">${[
          cellNum(`A${evRowNum}`, idx + 1, 5),
          cellStr(`B${evRowNum}`, ev.code, 4),
          cellStr(`C${evRowNum}`, ev.excelCoord, 4),
          cellStr(`D${evRowNum}`, ev.indikator, 4),
          cellStr(`E${evRowNum}`, ev.unitOrPic, 4),
          cellStr(`F${evRowNum}`, ev.kind, 4),
          cellStr(`G${evRowNum}`, ev.label, 4),
          cellStr(`H${evRowNum}`, ev.refName, 4),
          cellStr(`I${evRowNum}`, ev.folderPath, 4),
          cellStr(`J${evRowNum}`, ev.sha256, 4),
          cellStr(`K${evRowNum}`, ev.verifyStatus, 4),
          cellStr(`L${evRowNum}`, ev.spiStatus, 4),
          linkCell,
        ].join('')}</row>`,
      );
      evRowNum += 1;
    });
  }

  const sheet2Cols = [6, 14, 11, 36, 22, 18, 28, 34, 30, 26, 18, 22, 30];
  const sheet2ColsXml = sheet2Cols
    .map((w, idx) => `    <col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('\n');
  const sheet2HyperlinksXml = sheet2Links.length > 0
    ? `\n  <hyperlinks>\n${sheet2Links.map((l) => `    <hyperlink ref="${l.ref}" r:id="${l.rId}"/>`).join('\n')}\n  </hyperlinks>`
    : '';
  const sheet2AutoFilterXml = manifestRows.length > 0
    ? `\n  <autoFilter ref="A4:M${evRowNum - 1}"/>`
    : '';

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>
${sheet2ColsXml}
  </cols>
  <sheetData>
${sheet2Rows.join('\n')}
  </sheetData>${sheet2AutoFilterXml}
  <mergeCells count="${sheet2Merges.length}">
${sheet2Merges.map((m) => `    <mergeCell ref="${m}"/>`).join('\n')}
  </mergeCells>${sheet2HyperlinksXml}
  <pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
  <pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Rekap KPI" sheetId="1" r:id="rId1"/>
    <sheet name="Manifest Eviden" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const zipEntries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: buildStylesXml() },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2Xml },
  ];
  if (sheet1Links.length > 0) {
    zipEntries.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: buildSheetRelsXml(sheet1Links) });
  }
  if (sheet2Links.length > 0) {
    zipEntries.push({ name: 'xl/worksheets/_rels/sheet2.xml.rels', data: buildSheetRelsXml(sheet2Links) });
  }

  return buildZipBuffer(zipEntries);
}
