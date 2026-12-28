import './setupEnv.mjs';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TEST_UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-sec-wave1-uploads-'));
process.env.PERFORMA_UPLOADS_DIR = TEST_UPLOADS_DIR;
after(() => {
  try {
    fs.rmSync(TEST_UPLOADS_DIR, { recursive: true, force: true });
  } catch {
    // Abaikan lock sementara di Windows
  }
});

import {
  resolveTokenSecret,
  isValidProductionSecret,
  sanitizePayload,
  signAccessToken,
  signHmacHex,
} from '../backend/src/config/security.js';
import {
  getDatabase,
  closeDatabase,
  listAuditLogs,
  listEvidenceFiles,
  writeKvStore,
} from '../backend/src/services/database.js';
import {
  handleApiRequest,
  normalizeApiPathname,
  isExportReadPath,
  isForceFreshReadPath,
  resolveKpiFormForRequest,
} from '../backend/src/routes/apiRouter.js';
import { createAppServer } from '../backend/src/server.js';
import { validateAndMergeKpiWorkflowForUnit } from '../backend/src/modules/kpi/kpiAccessPolicy.js';
import { classifyEvidenceLink } from '../backend/src/modules/reports/pdfReportGenerator.js';
import { resetRateLimiterForTests } from '../backend/src/middleware/rateLimiter.js';
import {
  resetRemoteSyncCache,
  syncFromRemoteIfNeeded,
  flushDatabaseToRemote,
} from '../backend/src/services/remotePersistence.js';
import {
  resolveProtectedEvidenceBlobUrl,
  downloadProtectedEvidenceFile,
} from '../src/lib/evidenceClient.js';

const TINY_VALID_PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from(
  '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
  'utf8',
).toString('base64')}`;

function invokeApi(method, url, { body = null, token = '', ip = '127.0.0.1', headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = new Readable({
      read() {
        if (bodyBuf) this.push(bodyBuf);
        this.push(null);
      },
    });
    req.method = method;
    req.url = url;
    const normalizedExtra = Object.fromEntries(
      Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v]),
    );
    req.headers = {
      host: 'localhost:8000',
      'content-type': 'application/json',
      'x-forwarded-for': ip,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...normalizedExtra,
    };
    req.socket = { remoteAddress: ip };

    const headers = {};
    let statusCode = 200;
    const chunks = [];
    const res = {
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      removeHeader(k) {
        delete headers[k.toLowerCase()];
      },
      writeHead(code, extra = {}) {
        statusCode = code;
        for (const [k, v] of Object.entries(extra)) {
          headers[k.toLowerCase()] = v;
        }
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: statusCode, headers, buffer, text, json });
      },
    };
    handleApiRequest(req, res).catch(reject);
  });
}

async function loginAs(email) {
  const res = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email, password: process.env.PERFORMA_SEED_PASSWORD || 'uji-lokal-saja' },
  });
  assert.equal(res.status, 200, `Login ${email} gagal: ${res.text}`);
  return res.json.accessToken;
}

beforeEach(() => {
  resetRateLimiterForTests();
  resetRemoteSyncCache();
  closeDatabase();
  getDatabase(':memory:');
});

test('SEC-01: produksi menolak APP_SECRET kosong/pendek/placeholder dan memisahkan kunci JWT vs HMAC via HKDF', () => {
  assert.equal(isValidProductionSecret(''), false);
  assert.equal(isValidProductionSecret('short_16_char_ok'), false);
  assert.equal(isValidProductionSecret('ganti_dengan_64_karakter_hex_acak_kriptografis_untuk_server_alpha'), false);
  assert.equal(isValidProductionSecret('a'.repeat(32)), true);

  assert.throws(
    () => resolveTokenSecret({ NODE_ENV: 'production', APP_SECRET: '' }),
    /FATAL: APP_SECRET/,
  );
  assert.throws(
    () => resolveTokenSecret({ VERCEL: '1', APP_SECRET: 'ganti_dengan_64_karakter_hex_acak_kriptografis_untuk_server_alpha' }),
    /FATAL: APP_SECRET/,
  );
  assert.throws(
    () => resolveTokenSecret({ NODE_ENV: 'production', APP_SECRET: 'terlalu_pendek_20chr' }),
    /FATAL: APP_SECRET/,
  );

  // Uji subproses nyata saat memuat modul security.js pada mode produksi tanpa APP_SECRET valid
  const securityModuleUrl = new URL('../backend/src/config/security.js', import.meta.url).href;
  const prodRun = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import(${JSON.stringify(securityModuleUrl)})`],
    {
      env: { ...process.env, NODE_ENV: 'production', APP_SECRET: '', JWT_SECRET: '' },
      encoding: 'utf8',
    },
  );
  assert.notEqual(prodRun.status, 0, 'Startup produksi tanpa APP_SECRET wajib gagal');
  assert.match(`${prodRun.stderr}${prodRun.stdout}`, /FATAL: APP_SECRET/);

  // Verifikasi pemisahan kunci HKDF antara JWT dan signed evidence HMAC
  const { token } = signAccessToken({ email: 'admin@itpln.ac.id', role: 'superadmin_prp', picCodes: [] });
  const [h, p, jwtSigB64Url] = token.split('.');
  const evidenceSigHex = signHmacHex(`${h}.${p}`);
  const evidenceSigB64Url = Buffer.from(evidenceSigHex, 'hex')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  assert.notEqual(jwtSigB64Url, evidenceSigB64Url, 'Kunci JWT dan kunci signed evidence wajib terpisah via HKDF');
});

test('SEC-02: sanitizePayload menahan skema aktif ber-C0/tab, sync/push menolak fileDataUrl & dataUrl non-PDF/gambar, dan klien menolak raw anchor', async () => {
  const sanitized = sanitizePayload({
    tabbed: 'java\tscript:alert(1)',
    ctrl: '\x01javascript:alert(1)',
    htmlData: 'data:text/html;base64,PHNjcmlwdD4=',
    svgData: 'data:image/svg+xml;base64,PHN2Zz4=',
    multilineNote: 'Baris 1\nBaris 2\tOK',
  });
  assert.equal(sanitized.tabbed, '');
  assert.equal(sanitized.ctrl, '');
  assert.equal(sanitized.htmlData, '');
  assert.equal(sanitized.svgData, '');
  assert.equal(sanitized.multilineNote, 'Baris 1\nBaris 2\tOK');

  const adminToken = await loginAs('admin@itpln.ac.id');
  const ppaToken = await loginAs('ppa@itpln.ac.id');
  const form = {
    id: 'form_sec02',
    period: '2026',
    periodId: '2026',
    periodLabel: 'Tahun Akademik 2025/2026',
    sections: [
      {
        code: 'A',
        items: [
          { id: 'A_1a', no: '1a', primaryPic: 'PPA', pics: ['PPA'], bobot: 100, targetNum: 100, subrows: [{ key: 'a1_v', label: 'Realisasi' }] },
        ],
      },
    ],
    units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
  };
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_kpi_distribution_v1: { activeFormId: form.id, forms: [form], submissions: {}, drafts: {}, evidence: {} } } },
  });

  // Tolak ev.fileDataUrl
  const fileDataUrlRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form],
          evidence: {
            'form_sec02:ppa@itpln.ac.id': [
              { id: 'ev_bad1', indicatorId: 'A_1a', kind: 'file', fileId: '', fileDataUrl: TINY_VALID_PDF_DATA_URL, label: 'Bad' },
            ],
          },
        },
      },
    },
  });
  assert.equal(fileDataUrlRes.status, 400);

  // Tolak ev.dataUrl non-PDF/gambar (mis. text/plain base64)
  const nonPdfDataUrlRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form],
          evidence: {
            'form_sec02:ppa@itpln.ac.id': [
              {
                id: 'ev_bad2',
                indicatorId: 'A_1a',
                kind: 'file',
                fileId: '',
                dataUrl: `data:text/plain;base64,${Buffer.from('plain').toString('base64')}`,
                label: 'BadText',
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(nonPdfDataUrlRes.status, 400);

  // Verifikasi klien evidenceClient.js menolak fileDataUrl dan dataUrl non-PDF/gambar
  const blockedPreview = await resolveProtectedEvidenceBlobUrl({
    fileDataUrl: 'data:text/html;base64,PGgxPkJhZDwvaDE+',
    mimeType: 'text/html',
  });
  assert.equal(blockedPreview.url, '');
  await assert.rejects(
    () => downloadProtectedEvidenceFile({ dataUrl: 'data:text/html;base64,PGgxPkJhZDwvaDE+', fileName: 'x.html' }),
    /tidak didukung|tidak valid/i,
  );
});

test('SEC-06: anti penghapusan nilai & catatan lintas unit, anti mass assignment submission, anti ev.signedUrl & bypass allowlist', async () => {
  // 1. classifyEvidenceLink menolak data: untuk kind='link'
  assert.equal(classifyEvidenceLink('data:text/html;base64,abc', 'link').valid, false);
  assert.equal(classifyEvidenceLink(TINY_VALID_PDF_DATA_URL, 'link').valid, false);
  assert.equal(classifyEvidenceLink(TINY_VALID_PDF_DATA_URL, 'file', 'bukti.pdf').valid, true);

  const adminToken = await loginAs('admin@itpln.ac.id');
  const ppaToken = await loginAs('ppa@itpln.ac.id');
  const bpkaToken = await loginAs('bpka@itpln.ac.id');

  const form = {
    id: 'form_sec06',
    period: '2026',
    periodId: '2026',
    periodLabel: 'Tahun Akademik 2025/2026',
    sections: [
      {
        code: 'A',
        title: 'Perspektif Uji',
        totalWeight: 100,
        items: [
          { id: 'A_1', no: '1', indikator: 'Indikator PPA', primaryPic: 'PPA', pics: ['PPA'], bobot: 50, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'ppa_k1', label: 'Realisasi PPA' }] },
          { id: 'A_2', no: '2', indikator: 'Indikator BPKA', primaryPic: 'BPKA', pics: ['BPKA'], bobot: 50, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'bpka_k1', label: 'Realisasi BPKA' }] },
        ],
      },
    ],
    units: [
      { email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] },
      { email: 'bpka@itpln.ac.id', unit: 'BPKA', picCodes: ['BPKA'] },
    ],
  };

  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          activeFormId: form.id,
          forms: [form],
          submissions: {
            'form_sec06:ppa@itpln.ac.id': {
              formId: form.id,
              email: 'ppa@itpln.ac.id',
              unit: 'PPA',
              picCodes: ['PPA'],
              status: 'APPROVED',
              values: { ppa_k1: '80' },
              notes: { A_1: 'Catatan Resmi PPA' },
            },
          },
          drafts: {},
          evidence: {},
        },
      },
    },
  });

  // 2. BPKA mencoba bypass allowlist dengan kind='external' + dataUrl='x' + url tak resmi -> wajib ditolak 400
  const bypassLinkRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: bpkaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form],
          evidence: {
            'form_sec06:bpka@itpln.ac.id': [
              { id: 'ev_ext', indicatorId: 'A_2', kind: 'external', dataUrl: 'x', url: 'https://example.com/unapproved.pdf' },
            ],
          },
        },
      },
    },
  });
  assert.equal(bypassLinkRes.status, 400);

  // 3. BPKA mencoba menghapus nilai PPA via "", menimpa catatan PPA, spoofing unit/reviewedAt/lockedAt/status/signedUrl
  const tamperSubRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: bpkaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form],
          evidence: {
            'form_sec06:bpka@itpln.ac.id': [
              {
                id: 'ev_bpka_ok',
                indicatorId: 'A_2',
                kind: 'link',
                label: 'Bukti Dropbox',
                url: 'https://www.dropbox.com/s/test/bukti.pdf',
                signedUrl: 'https://unapproved.example/spoofed',
              },
            ],
          },
          submissions: {
            'form_sec06:bpka@itpln.ac.id': {
              status: 'CUSTOM_ARBITRARY',
              unit: 'PPA',
              reviewedAt: '2099-01-01T00:00:00.000Z',
              lockedAt: '2099-01-01T00:00:00.000Z',
              values: { ppa_k1: '', bpka_k1: '90' },
              notes: { A_1: 'Catatan Palsu Dari BPKA', A_2: 'Catatan Sah BPKA' },
            },
          },
        },
      },
    },
  });
  assert.equal(tamperSubRes.status, 200);
  const storedSub = tamperSubRes.json.stores.prp_kpi_distribution_v1.submissions['form_sec06:bpka@itpln.ac.id'];
  const storedEv = tamperSubRes.json.stores.prp_kpi_distribution_v1.evidence['form_sec06:bpka@itpln.ac.id'][0];
  assert.equal(storedSub.status, 'DRAFT', 'Status arbitrer wajib dikoersi ke DRAFT');
  assert.equal(Object.prototype.hasOwnProperty.call(storedSub.values, 'ppa_k1'), false, 'Key non-PIC "" wajib dibuang');
  assert.equal(Object.prototype.hasOwnProperty.call(storedSub.notes, 'A_1'), false, 'Catatan lintas PIC wajib dibuang');
  assert.notEqual(storedSub.unit, 'PPA', 'Unit tidak boleh dipalsukan dari input klien');
  assert.equal(storedSub.reviewedAt, undefined);
  assert.equal(storedSub.lockedAt, undefined);
  assert.equal(storedEv.signedUrl, undefined, 'signedUrl dari klien wajib dibuang');

  // 4. Ekspor PDF konsolidasi Admin tetap menjaga nilai & catatan PPA dan bebas tautan palsu
  const pdfRes = await invokeApi('POST', '/api/v1/reports/kpi/pdf', {
    token: adminToken,
    body: { period: '2026' },
  });
  assert.equal(pdfRes.status, 200);
  const pdfLatin = pdfRes.buffer.toString('latin1');
  assert.ok(pdfLatin.includes('80'), 'Nilai realisasi PPA harus tetap utuh di PDF');
  assert.equal(pdfLatin.includes('Catatan Palsu Dari BPKA'), false);
  assert.equal(pdfLatin.includes('unapproved.example'), false);

  // Pastikan ppaToken tetap valid (anti-regresi)
  assert.ok(ppaToken);
});

test('SEC-05: blokir 4 jalur bypass periode Archived, Draft, dan Past-Deadline pada sync/push dan evidence/upload', async () => {
  const adminToken = await loginAs('admin@itpln.ac.id');
  const ppaToken = await loginAs('ppa@itpln.ac.id');

  const archivedForm = {
    id: 'form_2024_2025',
    period: '2024/2025',
    periodId: '2024/2025',
    periodLabel: 'Tahun Akademik 2024/2025',
    sections: [{ code: 'A', items: [{ id: 'A_1a', no: '1a', primaryPic: 'PPA', pics: ['PPA'], subrows: [{ key: 'a1', label: 'V' }] }] }],
    units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
  };
  const draftForm = {
    id: 'form_draft_2027',
    period: '2027',
    periodId: 'PER-2027',
    periodLabel: 'Tahun Akademik 2026/2027',
    sections: [{ code: 'A', items: [{ id: 'A_1a', no: '1a', primaryPic: 'PPA', pics: ['PPA'], subrows: [{ key: 'a1', label: 'V' }] }] }],
    units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
  };

  writeKvStore('prp_periods', [
    { id: '2024/2025', label: 'Tahun Akademik 2024/2025', status: 'Archived', inputOpen: false },
    { id: 'PER-2027', label: 'Tahun Akademik 2026/2027', status: 'Draft', inputOpen: true },
  ], 'admin@itpln.ac.id');
  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: archivedForm.id,
    forms: [archivedForm, draftForm],
    drafts: { 'form_2024_2025:ppa@itpln.ac.id': { values: { a1: '50' }, notes: {} } },
    submissions: {},
    evidence: { 'form_2024_2025:ppa@itpln.ac.id': [{ id: 'ev1', indicatorId: 'A_1a', kind: 'link', url: 'https://www.dropbox.com/s/1/a.pdf', status: 'PENDING' }] },
  }, 'admin@itpln.ac.id');

  // 1) Bypass alias formId pada periode Archived -> 403
  const aliasRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [{ id: 'alias_arch', period: '2024/2025' }],
          drafts: { 'alias_arch:ppa@itpln.ac.id': { values: { a1: '99' }, notes: {} } },
        },
      },
    },
  });
  assert.equal(aliasRes.status, 403);

  // 2) Bypass kapitalisasi email pada periode Archived -> 403
  const upperRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [archivedForm],
          drafts: { 'form_2024_2025:PPA@ITPLN.AC.ID': { values: { a1: '88' }, notes: {} } },
        },
      },
    },
  });
  assert.equal(upperRes.status, 403);

  // 3) Bypass hapus via _clearedDraftKeys & _clearedEvidenceKeys pada periode Archived -> 403
  const clearDraftRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [archivedForm],
          _clearedDraftKeys: ['form_2024_2025:ppa@itpln.ac.id'],
        },
      },
    },
  });
  assert.equal(clearDraftRes.status, 403);

  const clearEvRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [archivedForm],
          _clearedEvidenceKeys: ['form_2024_2025:ppa@itpln.ac.id'],
        },
      },
    },
  });
  assert.equal(clearEvRes.status, 403);

  // 4) Bypass status Draft (PER-2027) -> 403
  const draftPeriodRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [draftForm],
          drafts: { 'form_draft_2027:ppa@itpln.ac.id': { values: { a1: '77' }, notes: {} } },
        },
      },
    },
  });
  assert.equal(draftPeriodRes.status, 403);

  // 5) POST /api/v1/evidence/upload dengan period string tak dikenal ('form_kpi_2026') -> 403
  const uploadBypassRes = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaToken,
    body: {
      period: 'form_kpi_2026',
      indicatorId: 'A_1a',
      fileName: 'uji.pdf',
      dataUrl: TINY_VALID_PDF_DATA_URL,
    },
  });
  assert.equal(uploadBypassRes.status, 403);
  assert.ok(adminToken);
});

test('KPI-01 & KPI-06: pemilih formulir ekspor ketat (404 tak ditemukan, 409 ambigu, aktif saat kosong) dan filter indicatorId pada /evidence/files', async () => {
  const adminToken = await loginAs('admin@itpln.ac.id');
  const ppaToken = await loginAs('ppa@itpln.ac.id');

  const mkForm = (id, period, marker) => ({
    id,
    period,
    periodId: period,
    periodLabel: `Periode ${period}`,
    sections: [
      {
        code: 'A',
        title: `Perspektif ${marker}`,
        totalWeight: 100,
        items: [
          { id: 'A_1', no: '1', indikator: marker, primaryPic: 'PPA', pics: ['PPA'], bobot: 100, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'k1', label: 'Val' }] },
          { id: 'B_2', no: '2', indikator: `${marker} B2`, primaryPic: 'PPA', pics: ['PPA'], bobot: 0, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'k2', label: 'Val 2' }] },
        ],
      },
    ],
    units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
  });

  const f1 = mkForm('f1', 'T1', 'MARKERT1');
  const f2 = mkForm('f2', 'T2', 'MARKERT2A');
  const f3 = mkForm('f3', 'T2', 'MARKERT2B');

  writeKvStore('prp_periods', [
    { id: 'T1', label: 'Periode T1', status: 'Active', inputOpen: true },
    { id: 'T2', label: 'Periode T2', status: 'Archived', inputOpen: false },
  ], 'admin@itpln.ac.id');

  // Unggah 2 file untuk PPA pada 2 indikator berbeda (KPI-06)
  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: 'f1',
    forms: [f1, f2, f3],
    submissions: {},
    drafts: {},
    evidence: {},
  }, 'admin@itpln.ac.id');

  const up1 = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaToken,
    body: { period: 'T1', indicatorId: 'A_1', fileName: 'satu.pdf', dataUrl: TINY_VALID_PDF_DATA_URL },
  });
  assert.equal(up1.status, 201);
  const up2 = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaToken,
    body: { period: 'T1', indicatorId: 'B_2', fileName: 'dua.pdf', dataUrl: TINY_VALID_PDF_DATA_URL },
  });
  assert.equal(up2.status, 201);

  // KPI-06: filter indicatorId bekerja di SQLite & API
  assert.equal(listEvidenceFiles({ ownerEmail: 'ppa@itpln.ac.id', indicatorId: 'A_1' }).length, 1);
  const filesFiltered = await invokeApi('GET', '/api/v1/evidence/files?indicatorId=A_1', { token: ppaToken });
  assert.equal(filesFiltered.status, 200);
  assert.equal(filesFiltered.json.total, 1);
  assert.equal(filesFiltered.json.files[0].indicatorId, 'A_1');
  assert.equal(filesFiltered.json.folderSummary.T1.PPA, 1);

  const filesAll = await invokeApi('GET', '/api/v1/evidence/files', { token: ppaToken });
  assert.equal(filesAll.json.total, 2);

  // Pasang bukti up1 pada f1 agar ZIP bisa diuji
  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: 'f1',
    forms: [f1, f2, f3],
    submissions: {},
    drafts: {},
    evidence: {
      'f1:ppa@itpln.ac.id': [{ id: 'ev_f1', indicatorId: 'A_1', kind: 'file', fileId: up1.json.file.fileId, fileName: 'satu.pdf' }],
    },
  }, 'admin@itpln.ac.id');

  // KPI-01: T3 (tidak ada) -> 404 pada PDF, Excel, dan ZIP
  const pdfT3 = await invokeApi('POST', '/api/v1/reports/kpi/pdf', { token: adminToken, body: { period: 'T3' } });
  const xlsxT3 = await invokeApi('POST', '/api/v1/reports/kpi/excel', { token: adminToken, body: { period: 'T3' } });
  const zipT3 = await invokeApi('GET', '/api/v1/evidence/archive?period=T3', { token: adminToken });
  assert.equal(pdfT3.status, 404);
  assert.equal(xlsxT3.status, 404);
  assert.equal(zipT3.status, 404);

  // KPI-01: T2 ambigu (f2 & f3, activeFormId=f1) -> 409 pada PDF, Excel, dan ZIP
  const pdfT2Amb = await invokeApi('POST', '/api/v1/reports/kpi/pdf', { token: adminToken, body: { period: 'T2' } });
  const xlsxT2Amb = await invokeApi('POST', '/api/v1/reports/kpi/excel', { token: adminToken, body: { period: 'T2' } });
  const zipT2Amb = await invokeApi('GET', '/api/v1/evidence/archive?period=T2', { token: adminToken });
  assert.equal(pdfT2Amb.status, 409);
  assert.equal(xlsxT2Amb.status, 409);
  assert.equal(zipT2Amb.status, 409);

  // KPI-01: Tanpa parameter periode -> memilih activeFormId (f1)
  const pdfDefault = await invokeApi('POST', '/api/v1/reports/kpi/pdf', { token: adminToken, body: {} });
  assert.equal(pdfDefault.status, 200);
  assert.ok(pdfDefault.buffer.toString('latin1').includes('MARKERT1'));
  const zipDefault = await invokeApi('GET', '/api/v1/evidence/archive', { token: adminToken });
  assert.equal(zipDefault.status, 200);

  // KPI-01: Eksplisit formId=f2 + period=T2 -> 200 (tidak ambigu)
  const pdfF2 = await invokeApi('POST', '/api/v1/reports/kpi/pdf', { token: adminToken, body: { formId: 'f2', period: 'T2' } });
  assert.equal(pdfF2.status, 200);
  assert.ok(pdfF2.buffer.toString('latin1').includes('MARKERT2A'));
  assert.equal(resolveKpiFormForRequest([f1, f2, f3], { formId: 'f2', period: 'T2', activeFormId: 'f1' }).id, 'f2');
});

test('SEC-10, SEC-11, KPI-07: mutasi anonim nol lock/flush/audit, split-audit error fail-closed, dan Web Push hanya terkirim pasca-commit', async () => {
  const kvStore = new Map();
  let lockRequests = 0;
  let writeOps = 0;
  let failAuditGet = false;
  let failCasWrite = false;

  const kvServer = http.createServer((req, res) => {
    let bodyStr = '';
    req.on('data', (chunk) => { bodyStr += chunk; });
    req.on('end', () => {
      const runCmd = (cmd) => {
        const op = String(cmd[0] || '').toUpperCase();
        const key = String(cmd[1] || '');
        if (key === 'performa:itpln:write_lock:v1' && op === 'SET') lockRequests += 1;
        if (op === 'GET' && key === 'performa:itpln:audit_logs:v1' && failAuditGet) {
          throw new Error('SIMULATED_AUDIT_KEY_TIMEOUT');
        }
        if (op === 'GET') return kvStore.has(key) ? kvStore.get(key) : null;
        if (op === 'SET') {
          writeOps += 1;
          const hasNx = cmd.some((arg) => String(arg).toUpperCase() === 'NX');
          if (hasNx && kvStore.has(key)) return null;
          kvStore.set(key, String(cmd[2] ?? ''));
          return 'OK';
        }
        if (op === 'DEL') {
          let n = 0;
          for (let i = 1; i < cmd.length; i += 1) {
            if (kvStore.delete(String(cmd[i]))) n += 1;
          }
          return n;
        }
        if (op === 'EVAL') {
          writeOps += 1;
          const numKeys = Number(cmd[2] || 0);
          const keys = cmd.slice(3, 3 + numKeys).map(String);
          const argv = cmd.slice(3 + numKeys).map(String);
          if (keys.length === 1) {
            if (kvStore.get(keys[0]) === argv[0]) {
              kvStore.delete(keys[0]);
              return 1;
            }
            return 0;
          }
          if (failCasWrite) {
            return 'REV_MISMATCH:simulated_conflict';
          }
          const [lockKey, revKey, stateKey, auditKey] = keys;
          const [lockToken, expectedRev, stateVal, newRev, auditVal] = argv;
          if (lockToken && kvStore.get(lockKey) !== lockToken) return 'LOCK_LOST';
          const curRev = kvStore.get(revKey) || '';
          if (expectedRev && curRev !== expectedRev) return `REV_MISMATCH:${curRev}`;
          kvStore.set(stateKey, stateVal);
          if (auditKey && auditVal) kvStore.set(auditKey, auditVal);
          kvStore.set(revKey, newRev);
          if (lockToken) kvStore.delete(lockKey);
          return 'OK';
        }
        return null;
      };
      try {
        const parsed = JSON.parse(bodyStr || '[]');
        const result = req.url === '/pipeline'
          ? parsed.map((cmd) => ({ result: runCmd(cmd) }))
          : { result: runCmd(parsed) };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const { port } = kvServer.address();
  const prevUrl = process.env.KV_REST_API_URL;
  const prevTok = process.env.KV_REST_API_TOKEN;
  const prevFetch = globalThis.fetch;

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${port}`;
    process.env.KV_REST_API_TOKEN = 'test-token';
    resetRemoteSyncCache();

    // Seed awal remote snapshot beserta audit log
    const adminToken = await loginAs('admin@itpln.ac.id');
    const flushSeed = await flushDatabaseToRemote(getDatabase());
    assert.equal(flushSeed.flushed, true);
    const auditCountBefore = listAuditLogs(500).length;
    lockRequests = 0;
    writeOps = 0;

    // SEC-10: POST /api/v1/broadcasts dan /api/v1/unknown tanpa token -> 0 lock, 0 flush, 0 audit baru
    const unauthBc = await invokeApi('POST', '/api/v1/broadcasts', { body: { title: 'x', message: 'y' } });
    assert.equal(unauthBc.status, 401);
    const unauthUnknown = await invokeApi('POST', '/api/v1/nonexistent', { body: {} });
    assert.equal(unauthUnknown.status, 404);
    assert.equal(lockRequests, 0, 'Mutasi anonim tidak boleh mengambil remote write lock');
    assert.equal(writeOps, 0, 'Mutasi anonim tidak boleh menulis ke penyimpanan remote');
    assert.equal(listAuditLogs(500).length, auditCountBefore, 'Mutasi anonim tidak boleh membanjiri audit_logs');

    // SEC-11: kegagalan membaca split audit_logs wajib fail-closed (synced: false)
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    failAuditGet = true;
    const failedAuditSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, includeAudit: true });
    assert.equal(failedAuditSync.synced, false, 'Kegagalan fetch split audit wajib fail-closed');
    failAuditGet = false;

    // Sinkronkan ulang sukses
    const okSync = await syncFromRemoteIfNeeded(getDatabase(), { force: true, includeAudit: true });
    assert.equal(okSync.synced, true);

    // KPI-07: siapkan subscription push valid & pastikan tidak dikirim saat commit remote gagal (503)
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const validP256dh = ecdh.getPublicKey().toString('base64url');
    const validAuth = crypto.randomBytes(16).toString('base64url');
    const subRes = await invokeApi('POST', '/api/v1/push/subscribe', {
      token: adminToken,
      body: {
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/test-wave1-kpi07',
          keys: { p256dh: validP256dh, auth: validAuth },
        },
      },
    });
    assert.equal(subRes.status, 201);

    let pushCalls = 0;
    globalThis.fetch = async (url, opts) => {
      if (String(url).startsWith('https://fcm.googleapis.com/')) {
        pushCalls += 1;
        return new Response('', { status: 201 });
      }
      return prevFetch(url, opts);
    };

    failCasWrite = true;
    const failedBc = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminToken,
      body: { title: 'Gagal Commit', message: 'Harus tidak memicu Web Push' },
    });
    assert.equal(failedBc.status, 503);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(pushCalls, 0, 'Web Push tidak boleh terkirim saat commit remote gagal');

    failCasWrite = false;
    const okBc = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminToken,
      body: { title: 'Sukses Commit', message: 'Harus memicu Web Push pasca-commit' },
    });
    assert.equal(okBc.status, 201);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(pushCalls >= 1, 'Web Push wajib terkirim setelah commit remote sukses');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevTok === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevTok;
    resetRemoteSyncCache();
    await new Promise((resolve) => kvServer.close(resolve));
  }
});

test('SEC-13, SEC-26, KPI-10: access log bebas query string, %00 ditolak 400, timeout server aktif, dan normalisasi path ekspor konsisten', async () => {
  assert.equal(normalizeApiPathname('//api/v1/evidence/archive/'), '/api/v1/evidence/archive');
  assert.equal(isExportReadPath('/api/v1/evidence/archive/'), true);
  assert.equal(isExportReadPath('/api/v1/evidence/zip'), false);
  assert.equal(isForceFreshReadPath('/api/v1/reports/kpi/pdf'), true);
  assert.equal(isForceFreshReadPath('/api/v1/reports/kpi/excel'), true);
  assert.equal(isForceFreshReadPath('/api/v1/evidence/archive'), true);

  const server = createAppServer({ serveStaticDist: true, enableAccessLog: true });
  assert.equal(server.headersTimeout, 15_000);
  assert.equal(server.requestTimeout, 30_000);
  assert.equal(server.keepAliveTimeout, 5_000);

  const loggedLines = [];
  const origConsoleLog = console.log;
  console.log = (...args) => {
    loggedLines.push(args.join(' '));
  };

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    // Request dengan ?token= rahasia tidak boleh tercatat pada access log
    const resToken = await fetch(`http://127.0.0.1:${port}/api/v1/health?token=RAHASIA_JWT_WAVE1&sig=RAHASIA_SIG`);
    assert.equal(resToken.status, 200);
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(loggedLines.length > 0);
    assert.equal(loggedLines.some((line) => line.includes('RAHASIA_JWT_WAVE1') || line.includes('RAHASIA_SIG')), false);
    assert.ok(loggedLines.some((line) => line.includes('"/api/v1/health"')));

    // %00 ditolak 400 tanpa membocorkan path disk
    const resNull = await fetch(`http://127.0.0.1:${port}/%00`);
    assert.equal(resNull.status, 400);
    const bodyNull = await resNull.text();
    assert.equal(bodyNull.includes(REPO_ROOT), false);
  } finally {
    console.log = origConsoleLog;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Anti-regresi: validateAndMergeKpiWorkflowForUnit tetap kompatibel saat dipanggil langsung tanpa options', () => {
  const user = { email: 'ppa@itpln.ac.id', role: 'kpi_only', unit: 'PPA', name: 'PPA', picCodes: ['PPA'] };
  const form = {
    id: 'f_direct',
    period: '2026',
    sections: [{ code: 'A', items: [{ id: 'A_1', no: '1', primaryPic: 'PPA', pics: ['PPA'], subrows: [{ key: 'k1', label: 'Val' }] }] }],
  };
  const base = { forms: [form], submissions: {}, drafts: {}, evidence: {} };
  const merged = validateAndMergeKpiWorkflowForUnit(
    base,
    { ...base, drafts: { 'f_direct:ppa@itpln.ac.id': { values: { k1: '55' }, notes: { A_1: 'ok' } } } },
    user,
    '127.0.0.1',
  );
  assert.equal(merged.drafts['f_direct:ppa@itpln.ac.id'].values.k1, '55');
});
