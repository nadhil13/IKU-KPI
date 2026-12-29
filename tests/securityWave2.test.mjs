import './setupEnv.mjs';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TEST_UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-sec-wave2-uploads-'));
process.env.PERFORMA_UPLOADS_DIR = TEST_UPLOADS_DIR;
after(() => {
  closeAllSseClients();
  try {
    fs.rmSync(TEST_UPLOADS_DIR, { recursive: true, force: true });
  } catch {
    // Abaikan lock sementara di Windows
  }
});

import {
  PBKDF2_ITERATIONS,
  computeSha256,
  needsSpreadsheetEscape,
  isTrustedOrigin,
  getClientIp,
  signAccessToken,
} from '../backend/src/config/security.js';
import {
  getDatabase,
  closeDatabase,
  findUserByEmail,
  createSessionRecord,
  isSessionActive,
  revokeSessionRecord,
  writeKvStore,
  appendAuditLog,
  verifyAuditChain,
} from '../backend/src/services/database.js';
import {
  resolveRemoteKeyNamespace,
  isTrustedVercelBlobUrl,
  getRemotePersistenceConfig,
  resetRemoteSyncCache,
  decodeSnapshotPayload,
  flushDatabaseToRemote,
  markRemoteSessionRevoked,
  isRemoteSessionRevoked,
  isRemoteSessionHeartbeatAlive,
} from '../backend/src/services/remotePersistence.js';
import { escapeCsvCell } from '../src/lib/evidenceClient.js';
import { closeAllSseClients } from '../backend/src/services/realtimeHub.js';
import { handleApiRequest } from '../backend/src/routes/apiRouter.js';
import {
  canCallerEditKpiRow,
  filterKpiWorkflowForCaller,
} from '../backend/src/modules/kpi/kpiAccessPolicy.js';
import { resetRateLimiterForTests } from '../backend/src/middleware/rateLimiter.js';
import {
  FORMULA_LIMITS,
  evaluateKpiFormula,
  validateKpiFormula,
} from '../src/features/kpi/formulaEngine.js';

const TINY_VALID_PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from(
  '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
  'utf8',
).toString('base64')}`;

function invokeApi(
  method,
  url,
  { body = null, rawBody = null, token = '', ip = '127.0.0.1', headers: extraHeaders = {} } = {},
) {
  return new Promise((resolve, reject) => {
    const bodyBuf = rawBody !== null
      ? Buffer.from(String(rawBody), 'utf8')
      : (body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null);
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
      ...(body !== null && !('content-type' in normalizedExtra) ? { 'content-type': 'application/json' } : {}),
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

function mintSessionFor(email, ip = '127.0.0.1') {
  const user = findUserByEmail(email);
  assert.ok(user, `Akun seed ${email} tidak ditemukan`);
  const { token, payload } = signAccessToken(user);
  createSessionRecord({
    jti: payload.jti,
    email: user.email,
    role: user.role,
    ip,
    userAgent: 'Wave2Test/1.0',
    expiresAt: payload.exp,
  });
  return { token, payload, user };
}

function buildTwoUnitForm(formId = 'form_w2', period = '2026', periodLabel = 'Tahun Akademik 2025/2026') {
  return {
    id: formId,
    period,
    periodId: period,
    periodLabel,
    units: [
      { email: 'ppa@itpln.ac.id', name: 'PPA', picCodes: ['PPA'] },
      { email: 'bku@itpln.ac.id', name: 'BKU', picCodes: ['BKU'] },
    ],
    sections: [
      {
        code: 'A',
        name: 'Perspektif A',
        items: [
          {
            id: 'A_1a',
            no: '1a',
            indikator: 'Indikator PPA',
            primaryPic: 'PPA',
            pics: ['PPA'],
            coPics: ['BKU'],
            bobot: 50,
            targetNum: 100,
            subrows: [{ key: 'a1_v', label: 'Realisasi' }],
          },
          {
            id: 'B_1',
            no: '2',
            indikator: 'Indikator BKU',
            primaryPic: 'BKU',
            pics: ['BKU'],
            bobot: 50,
            targetNum: 100,
            subrows: [{ key: 'b1_v', label: 'Realisasi' }],
          },
        ],
      },
    ],
  };
}

beforeEach(() => {
  closeAllSseClients();
  resetRateLimiterForTests();
  resetRemoteSyncCache();
  closeDatabase();
  getDatabase(':memory:');
});

test('SEC-03 & SEC-04: IDOR fileUrl ditolak 403, /evidence/archive menandai owner mismatch, dan SPI/Co-PIC terisolasi ketat', async () => {
  const { token: adminToken } = mintSessionFor('admin@itpln.ac.id');
  const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');
  const { token: bkuToken } = mintSessionFor('bku@itpln.ac.id');
  const { token: spiToken } = mintSessionFor('spi@itpln.ac.id');

  const formPrev = buildTwoUnitForm('form_2025_2026', '2025/2026', 'Tahun Akademik 2025/2026');
  const formCurr = buildTwoUnitForm('form_2026', '2026', 'Tahun Akademik 2026');

  writeKvStore('prp_periods', [
    { id: '2025/2026', name: 'Tahun Akademik 2025/2026', status: 'Active', startDate: '2025-08-01', endDate: '2026-12-31' },
    { id: '2026', name: 'Tahun Akademik 2026', status: 'Active', startDate: '2026-01-01', endDate: '2026-12-31' },
  ], 'admin@itpln.ac.id');

  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: 'form_2026',
    forms: [formPrev, formCurr],
    drafts: {},
    evidence: {},
    submissions: {
      // PPA sudah APPROVED di form_2025_2026 (tahun overlap 2026), tapi BELUM di form_2026
      'form_2025_2026:ppa@itpln.ac.id': {
        status: 'APPROVED',
        values: { a1_v: '100' },
        notes: {},
        approvedAt: new Date().toISOString(),
      },
    },
  }, 'admin@itpln.ac.id');

  const upPpa = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaToken,
    body: {
      formId: 'form_2026',
      period: '2026',
      indicatorId: 'A_1a',
      fileName: 'rahasia-ppa.pdf',
      dataUrl: TINY_VALID_PDF_DATA_URL,
    },
  });
  assert.equal(upPpa.status, 201, upPpa.text);
  const ppaFileId = upPpa.json.file.fileId;

  // SEC-03a: BKU menyisipkan fileId milik PPA hanya lewat ev.fileUrl tanpa ev.fileId wajib ditolak 403
  const bkuIdor = await invokeApi('POST', '/api/v1/sync/push', {
    token: bkuToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          evidence: {
            'form_2026:bku@itpln.ac.id': [
              {
                id: 'ev_idor',
                indicatorId: 'B_1',
                kind: 'file',
                name: 'curi.pdf',
                fileUrl: `/api/v1/evidence/file/${ppaFileId}`,
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(bkuIdor.status, 403, `IDOR via ev.fileUrl harus ditolak 403, aktual: ${bkuIdor.status} ${bkuIdor.text}`);

  // SEC-04a: Sebelum PPA APPROVED pada form_2026, SPI dan Co-PIC (BKU) wajib ditolak 403 meski form lain overlap tahun
  const spiPre = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: spiToken });
  assert.equal(spiPre.status, 403, 'SPI tidak boleh mengunduh berkas unit yang belum disahkan pada form yang tepat');
  const copicPre = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: bkuToken });
  assert.equal(copicPre.status, 403, 'Co-PIC tidak boleh mengunduh berkas unit sebelum disahkan');

  // Lampirkan berkas PPA dan sahkan pada form_2026
  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: 'form_2026',
    forms: [formPrev, formCurr],
    drafts: {},
    evidence: {
      'form_2026:ppa@itpln.ac.id': [
        { id: 'ev_ok', indicatorId: 'A_1a', kind: 'file', name: 'rahasia-ppa.pdf', fileId: ppaFileId, fileUrl: `/api/v1/evidence/file/${ppaFileId}` },
      ],
      // Simulasikan kontaminasi lintas pemilik pada bukti BKU untuk menguji verifikasi /evidence/archive
      'form_2026:bku@itpln.ac.id': [
        { id: 'ev_spoof_arch', indicatorId: 'B_1', kind: 'file', name: 'curi.pdf', fileId: ppaFileId, fileUrl: `/api/v1/evidence/file/${ppaFileId}` },
      ],
    },
    submissions: {
      'form_2026:ppa@itpln.ac.id': { status: 'APPROVED', values: { a1_v: '100' }, notes: {} },
      'form_2026:bku@itpln.ac.id': { status: 'APPROVED', values: { b1_v: '90' }, notes: {} },
    },
  }, 'admin@itpln.ac.id');

  const spiPost = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: spiToken });
  assert.equal(spiPost.status, 200, 'SPI harus dapat membaca berkas yang tertaut aktif dan disahkan');
  const copicPost = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: bkuToken });
  assert.equal(copicPost.status, 200, 'Co-PIC harus tetap dapat membaca berkas pasca-APPROVED');

  // SEC-03b: /evidence/archive harus menandai entri BKU yang menunjuk file milik PPA sebagai BERKAS_TIDAK_SAH
  const arch = await invokeApi('GET', '/api/v1/evidence/archive?formId=form_2026', { token: adminToken });
  assert.equal(arch.status, 200);
  const zipAscii = arch.buffer.toString('utf8');
  assert.match(zipAscii, /BERKAS_TIDAK_SAH/, 'Manifest ZIP wajib menandai berkas dengan ownerEmail tidak cocok');

  // SEC-04b: Jika berkas dicopot dari wf.evidence PPA (yatim), SPI wajib kembali ditolak 403
  writeKvStore('prp_kpi_distribution_v1', {
    activeFormId: 'form_2026',
    forms: [formPrev, formCurr],
    drafts: {},
    evidence: {},
    submissions: {
      'form_2026:ppa@itpln.ac.id': { status: 'APPROVED', values: { a1_v: '100' }, notes: {} },
    },
  }, 'admin@itpln.ac.id');
  const spiDetached = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: spiToken });
  assert.equal(spiDetached.status, 403, 'Berkas yang sudah tidak tertaut di wf.evidence wajib ditolak untuk SPI');
});

test('SEC-07 & SEC-08: notifikasi bypass includeSuperadmin & actionUrl eksternal ditolak 403, allowlist Web Push ketat, dan sw.js aman', async () => {
  const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');

  const spoofAdmin = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_notifications_v1: [
          {
            id: 'notif_bypass_1',
            kind: 'SYSTEM_ALERT',
            title: 'Palsu',
            message: 'Percobaan bypass includeSuperadmin ke semua unit',
            targetType: 'ALL',
            targetValue: '',
            includeSuperadmin: true,
          },
        ],
      },
    },
  });
  assert.equal(spoofAdmin.status, 403, `Bypass includeSuperadmin wajib ditolak 403: ${spoofAdmin.text}`);

  const extAction = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_notifications_v1: [
          {
            id: 'notif_redir_1',
            kind: 'KPI_SUBMITTED',
            title: 'Pengajuan',
            message: 'Klik tautan eksternal',
            targetType: 'ROLE',
            targetValue: 'superadmin_prp',
            actionUrl: 'https://evil.example/phish',
          },
        ],
      },
    },
  });
  assert.equal(extAction.status, 403, `actionUrl eksternal wajib ditolak 403: ${extAction.text}`);

  const dummyKeys = {
    p256dh: crypto.randomBytes(65).toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };

  const trailingDot = await invokeApi('POST', '/api/v1/push/subscribe', {
    token: ppaToken,
    body: { subscription: { endpoint: 'https://fcm.googleapis.com./fcm/send/abc123', keys: dummyKeys } },
  });
  assert.equal(trailingDot.status, 400, 'Endpoint Web Push dengan trailing dot wajib ditolak 400');

  const nonVendor = await invokeApi('POST', '/api/v1/push/subscribe', {
    token: ppaToken,
    body: { subscription: { endpoint: 'https://push.evil.example/send/abc123', keys: dummyKeys } },
  });
  assert.equal(nonVendor.status, 400, 'Endpoint Web Push non-vendor resmi wajib ditolak 400');

  const validVendor = await invokeApi('POST', '/api/v1/push/subscribe', {
    token: ppaToken,
    body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/valid_token_w2', keys: dummyKeys } },
  });
  assert.equal(validVendor.status, 201, validVendor.text);

  const swSource = fs.readFileSync(path.join(REPO_ROOT, 'public/sw.js'), 'utf8');
  assert.match(swSource, /\^\\\/\(\?!\\\/\)/, 'public/sw.js wajib memvalidasi targetUrl hanya path relatif /...');
});

test('SEC-09, SEC-20, SEC-21 & KPI-04: sesi fail-closed, PBKDF2 210k + salt unik + rehash, lockout ip:email + IP spray, anti-oracle, dan rotasi sandi', async () => {
  // SEC-09: fail-closed pada jti tak dikenal dan tombstone saat revokasi
  assert.equal(isSessionActive('jti_tidak_pernah_dibuat'), false);
  revokeSessionRecord('jti_tombstone_w2', { email: 'ppa@itpln.ac.id', role: 'kpi_only', ip: '127.0.0.1' });
  assert.equal(isSessionActive('jti_tombstone_w2'), false);
  const db = getDatabase();
  const tomb = db.prepare('SELECT revoked_at FROM sessions WHERE jti = ?').get('jti_tombstone_w2');
  assert.ok(Boolean(tomb?.revoked_at), 'revokeSessionRecord wajib menyimpan tombstone revoked_at');

  // SEC-21 / KPI-04: PBKDF2 210.000 iterasi & salt unik per akun seed
  assert.equal(PBKDF2_ITERATIONS, 210_000);
  const hashRows = db.prepare('SELECT email, password_hash FROM users').all();
  const salts = new Set();
  for (const r of hashRows) {
    const parts = String(r.password_hash || '').split('$');
    assert.equal(parts.length, 4, `Format hash tidak valid untuk ${r.email}`);
    assert.equal(parts[0], 'pbkdf2_sha512');
    assert.equal(Number(parts[1]), 210_000, `Iterasi seed ${r.email} wajib 210.000`);
    salts.add(parts[2]);
  }
  assert.equal(salts.size, hashRows.length, 'Setiap akun seed wajib memiliki salt unik');

  // Transparent rehash dari hash legacy 120.000 iterasi ke 210.000 saat login sukses
  const legacySalt = crypto.randomBytes(16).toString('hex');
  const legacyDigest = crypto.pbkdf2Sync('uji-lokal-saja', legacySalt, 120_000, 64, 'sha512').toString('hex');
  db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(`pbkdf2_sha512$120000$${legacySalt}$${legacyDigest}`, 'ppa@itpln.ac.id');

  const rehashLogin = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '198.51.100.2',
    body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(rehashLogin.status, 200, rehashLogin.text);
  const upgradedRow = db.prepare('SELECT password_hash FROM users WHERE email = ?').get('ppa@itpln.ac.id');
  assert.ok(String(upgradedRow.password_hash).startsWith('pbkdf2_sha512$210000$'), 'Login dengan hash 120k wajib otomatis rehash ke 210k');

  // SEC-20a: Lockout ip:email tidak boleh memblokir IP sah lain
  for (let i = 0; i < 5; i += 1) {
    const bad = await invokeApi('POST', '/api/v1/auth/login', {
      ip: '198.51.100.10',
      body: { email: 'admin@itpln.ac.id', password: 'salah-password-123' },
    });
    assert.ok(bad.status === 401 || bad.status === 429);
  }
  const lockedAttacker = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '198.51.100.10',
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(lockedAttacker.status, 429, 'IP penyerang harus terkunci 429');

  const legitAdmin = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '203.0.113.5',
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(legitAdmin.status, 200, 'Admin dari IP sah lain tidak boleh ikut ter-DoS oleh brute-force IP penyerang');

  // SEC-20b: Batas per-IP spray lintas akun
  let sprayBlocked = false;
  for (let i = 0; i < 22; i += 1) {
    const sprayRes = await invokeApi('POST', '/api/v1/auth/login', {
      ip: '198.51.100.77',
      body: { email: `spray${i}@itpln.ac.id`, password: 'salah-password-123' },
    });
    if (sprayRes.status === 429) {
      sprayBlocked = true;
      break;
    }
  }
  assert.equal(sprayBlocked, true, 'Serangan spray lintas akun dari satu IP wajib diblokir 429');

  // SEC-20c: Anti-oracle akun nonaktif: sandi salah -> 401, sandi benar -> 403
  db.prepare('UPDATE users SET status = ? WHERE email = ?').run('Nonaktif', 'bku@itpln.ac.id');
  const inactiveWrongPw = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '203.0.113.9',
    body: { email: 'bku@itpln.ac.id', password: 'salah-password-123' },
  });
  assert.equal(inactiveWrongPw.status, 401, 'Akun nonaktif dengan sandi salah wajib mengembalikan 401, bukan 403');
  const inactiveRightPw = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '203.0.113.9',
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(inactiveRightPw.status, 403, 'Akun nonaktif dengan sandi benar baru boleh mengembalikan 403');

  // SEC-20d: /auth/password menolak spasi saja & merotasi jti aktif
  const oldPpaToken = rehashLogin.json.accessToken;
  const wsPw = await invokeApi('POST', '/api/v1/auth/password', {
    token: oldPpaToken,
    body: { currentPassword: 'uji-lokal-saja', newPassword: '          ' },
  });
  assert.equal(wsPw.status, 400, 'Kata sandi hanya spasi wajib ditolak 400');

  const okPw = await invokeApi('POST', '/api/v1/auth/password', {
    token: oldPpaToken,
    body: { currentPassword: 'uji-lokal-saja', newPassword: 'SandiBaruKuat2026!' },
  });
  assert.equal(okPw.status, 200, okPw.text);
  assert.ok(okPw.json.accessToken && okPw.json.accessToken !== oldPpaToken, 'Ganti sandi wajib menerbitkan token jti baru');

  const oldMe = await invokeApi('GET', '/api/v1/auth/me', { token: oldPpaToken });
  assert.equal(oldMe.status, 401, 'Token lama wajib dicabut setelah ganti kata sandi');
  const newMe = await invokeApi('GET', '/api/v1/auth/me', { token: okPw.json.accessToken });
  assert.equal(newMe.status, 200, 'Token hasil rotasi wajib langsung aktif');
});

test('SEC-12, SEC-15 & SEC-16: isolasi revisions/audit/ack, blokir draft pasca-lock, !primaryPic, kebijakan pimpinan, push IDOR, role dual, dan maintenance terpusat', async () => {
  const { token: adminToken } = mintSessionFor('admin@itpln.ac.id');
  const { token: ppaToken, user: ppaUser } = mintSessionFor('ppa@itpln.ac.id');
  const { token: bkuToken } = mintSessionFor('bku@itpln.ac.id');
  const { token: spiToken, user: spiUser } = mintSessionFor('spi@itpln.ac.id');
  const { token: pimpinanToken } = mintSessionFor('rektor@itpln.ac.id');

  const form = buildTwoUnitForm('form_sec12', '2026', 'Tahun Akademik 2025/2026');
  writeKvStore('prp_periods', [
    { id: '2026', name: 'Tahun Akademik 2025/2026', status: 'Active', startDate: '2025-08-01', endDate: '2026-12-31' },
  ], 'admin@itpln.ac.id');

  const wf = {
    activeFormId: 'form_sec12',
    forms: [form],
    drafts: {},
    evidence: {},
    revisions: {
      form_sec12: {
        items: {
          A_1a: { note: 'Revisi PPA rahasia', targetEmail: 'ppa@itpln.ac.id' },
          B_1: { note: 'Revisi BKU disahkan', targetEmail: 'bku@itpln.ac.id' },
        },
        sections: {},
      },
    },
    submissions: {
      'form_sec12:ppa@itpln.ac.id': { status: 'SUBMITTED', values: { a1_v: '80' }, notes: {}, picCodes: ['PPA'] },
      'form_sec12:bku@itpln.ac.id': { status: 'APPROVED', values: { b1_v: '95' }, notes: {}, picCodes: ['BKU'] },
    },
  };
  writeKvStore('prp_kpi_distribution_v1', wf, 'admin@itpln.ac.id');

  // SEC-12a: Isolasi workflow.revisions untuk unit & SPI
  const filteredPpa = filterKpiWorkflowForCaller(wf, ppaUser);
  assert.ok(filteredPpa.revisions.form_sec12?.items?.A_1a);
  assert.equal(filteredPpa.revisions.form_sec12?.items?.B_1, undefined, 'Unit tidak boleh melihat revisions milik unit lain');
  const filteredSpi = filterKpiWorkflowForCaller(wf, spiUser);
  assert.equal(filteredSpi.revisions.form_sec12?.items?.A_1a, undefined, 'SPI tidak boleh melihat revisions unit belum disahkan');
  assert.ok(filteredSpi.revisions.form_sec12?.items?.B_1, 'SPI boleh melihat revisions unit yang sudah disahkan');

  // SEC-12b: Redaksi audit EVIDENCE_FILE_UPLOADED untuk SPI & blokir oracle ?q=
  appendAuditLog(
    'EVIDENCE_FILE_UPLOADED',
    'Unggah berkas bukti [evf_secret9999] dokumen-rahasia-ppa.pdf untuk indikator A_1a',
    'ppa@itpln.ac.id',
    '127.0.0.1',
  );
  const spiAudit = await invokeApi('GET', '/api/v1/audit?action=EVIDENCE_FILE_UPLOADED', { token: spiToken });
  assert.equal(spiAudit.status, 200);
  assert.ok(spiAudit.json.entries.length >= 1);
  assert.doesNotMatch(spiAudit.json.entries[0].detail, /evf_secret9999|dokumen-rahasia-ppa/, 'SPI tidak boleh melihat fileId/nama berkas pra-pengesahan di audit');

  const spiOracle = await invokeApi('GET', '/api/v1/audit?q=evf_secret9999', { token: spiToken });
  assert.equal(spiOracle.status, 200);
  assert.equal(spiOracle.json.entries.length, 0, 'Pencarian ?q= SPI tidak boleh menjadi oracle atas detail yang sudah disamarkan');

  // SEC-12c: broadcast acknowledgements tersaring untuk non-Superadmin
  const bcCreate = await invokeApi('POST', '/api/v1/broadcasts', {
    token: adminToken,
    body: { title: 'Siaran W2', message: 'Uji ack scoping', targetType: 'ALL' },
  });
  assert.equal(bcCreate.status, 201, bcCreate.text);
  const bcId = bcCreate.json.broadcast.id;
  assert.equal((await invokeApi('POST', `/api/v1/broadcasts/${bcId}/ack`, { token: ppaToken, body: {} })).status, 200);
  assert.equal((await invokeApi('POST', `/api/v1/broadcasts/${bcId}/ack`, { token: bkuToken, body: {} })).status, 200);

  const ppaBc = await invokeApi('GET', '/api/v1/broadcasts', { token: ppaToken });
  assert.equal(ppaBc.status, 200);
  const foundBc = ppaBc.json.broadcasts.find((b) => b.id === bcId);
  assert.equal(foundBc.acknowledgements.length, 1);
  assert.equal(foundBc.acknowledgements[0].email, 'ppa@itpln.ac.id', 'Non-Admin hanya boleh melihat ack miliknya sendiri');

  // SEC-15: mutasi drafts pasca-SUBMITTED ditolak 403 & baris tanpa primaryPic non-editable
  assert.equal(canCallerEditKpiRow({ id: 'X_1', primaryPic: '', pics: [] }, ppaUser), false);
  const postSubmitDraft = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          drafts: {
            'form_sec12:ppa@itpln.ac.id': { values: { a1_v: '999' }, notes: {} },
          },
        },
      },
    },
  });
  assert.equal(postSubmitDraft.status, 403, 'Mutasi drafts setelah status SUBMITTED/APPROVED/LOCKED wajib ditolak 403');

  // SEC-16a: Matriks RBAC pimpinan
  assert.equal((await invokeApi('POST', '/api/v1/auth/profile', { token: pimpinanToken, body: { name: 'Ubah' } })).status, 403);
  assert.equal((await invokeApi('POST', '/api/v1/broadcasts/' + bcId + '/ack', { token: pimpinanToken, body: {} })).status, 403);
  assert.equal(
    (await invokeApi('POST', '/api/v1/push/subscribe', {
      token: pimpinanToken,
      body: { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/pimp1', keys: { p256dh: 'a', auth: 'b' } } },
    })).status,
    403,
  );
  assert.equal(
    (await invokeApi('POST', '/api/v1/push/unsubscribe', {
      token: pimpinanToken,
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/pimp1' },
    })).status,
    403,
  );
  // Pimpinan tetap diizinkan mengamankan sandi dan sesinya sendiri
  assert.equal((await invokeApi('POST', '/api/v1/auth/sessions/revoke-others', { token: pimpinanToken, body: {} })).status, 200);
  const pimpPw = await invokeApi('POST', '/api/v1/auth/password', {
    token: pimpinanToken,
    body: { currentPassword: 'uji-lokal-saja', newPassword: 'PimpinanAman2026!' },
  });
  assert.equal(pimpPw.status, 200, 'Pimpinan wajib tetap diizinkan mengubah kata sandi akunnya sendiri');

  // SEC-16b: Push unsubscribe IDOR ditolak 403
  const subKeys = {
    p256dh: crypto.randomBytes(65).toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
  const ppaEndpoint = 'https://fcm.googleapis.com/fcm/send/owned_by_ppa_w2';
  assert.equal(
    (await invokeApi('POST', '/api/v1/push/subscribe', {
      token: ppaToken,
      body: { subscription: { endpoint: ppaEndpoint, keys: subKeys } },
    })).status,
    201,
  );
  const unsubIdor = await invokeApi('POST', '/api/v1/push/unsubscribe', {
    token: bkuToken,
    body: { endpoint: ppaEndpoint },
  });
  assert.equal(unsubIdor.status, 403, 'Menghapus langganan Web Push milik akun lain wajib ditolak 403');

  // SEC-16c: Pembuatan akun baru dengan role dual ditolak 400
  const dualCreate = await invokeApi('POST', '/api/v1/users', {
    token: adminToken,
    body: {
      email: 'dualbaru@itpln.ac.id',
      name: 'Akun Dual',
      role: 'dual',
      password: 'PasswordKuat123!',
    },
  });
  assert.equal(dualCreate.status, 400, 'Pembuatan akun baru dengan role dual wajib ditolak 400');

  // SEC-16d: Maintenance mode terpusat memblokir rute yang sebelumnya terlewat untuk non-Admin
  writeKvStore('prp_system_config', { maintenanceMode: true, maintenanceMessage: 'Pemeliharaan W2' }, 'admin@itpln.ac.id');
  assert.equal((await invokeApi('GET', '/api/v1/evidence/files', { token: ppaToken })).status, 503);
  assert.equal((await invokeApi('GET', '/api/v1/reports/kpi/pdf?formId=form_sec12', { token: ppaToken })).status, 503);
  assert.equal((await invokeApi('POST', '/api/v1/auth/profile', { token: ppaToken, body: { name: 'X' } })).status, 503);
  assert.equal((await invokeApi('GET', '/api/v1/auth/me', { token: adminToken })).status, 200);
});

test('SEC-13: tiket SSE sekali pakai 30 detik (POST /realtime/ticket) dan penolakan ?token= di /realtime/stream', async () => {
  const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');

  const queryTokenRes = await invokeApi('GET', `/api/v1/realtime/stream?token=${encodeURIComponent(ppaToken)}`);
  assert.equal(queryTokenRes.status, 401);
  assert.equal(queryTokenRes.json?.code, 'SSE_QUERY_TOKEN_FORBIDDEN');

  const ticketRes = await invokeApi('POST', '/api/v1/realtime/ticket', { token: ppaToken, body: {} });
  assert.equal(ticketRes.status, 200, ticketRes.text);
  assert.ok(typeof ticketRes.json.ticket === 'string' && ticketRes.json.ticket.length >= 24);
  assert.equal(ticketRes.json.expiresInSec, 30);

  // Buka SSE dengan tiket pertama (harus 200 text/event-stream)
  const openRes = await new Promise((resolve, reject) => {
    const req = new Readable({ read() {} });
    req.method = 'GET';
    req.url = `/api/v1/realtime/stream?ticket=${encodeURIComponent(ticketRes.json.ticket)}`;
    req.headers = { host: 'localhost:8000', 'x-forwarded-for': '127.0.0.1' };
    req.socket = { remoteAddress: '127.0.0.1' };
    const headers = {};
    let statusCode = 0;
    const listeners = {};
    const res = {
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      removeHeader(k) { delete headers[k.toLowerCase()]; },
      on(ev, fn) { listeners[ev] = fn; },
      writeHead(code, extra = {}) {
        statusCode = code;
        for (const [k, v] of Object.entries(extra)) headers[k.toLowerCase()] = v;
        resolve({ status: statusCode, headers });
      },
      write() {},
      end() {
        if (!statusCode) resolve({ status: statusCode || 200, headers });
      },
    };
    handleApiRequest(req, res).catch(reject);
  });
  assert.equal(openRes.status, 200);
  assert.match(String(openRes.headers['content-type'] || ''), /text\/event-stream/);
  closeAllSseClients();

  // Replay tiket yang sama wajib ditolak 401
  const replayRes = await invokeApi('GET', `/api/v1/realtime/stream?ticket=${encodeURIComponent(ticketRes.json.ticket)}`);
  assert.equal(replayRes.status, 401);
  assert.equal(replayRes.json?.code, 'SSE_TICKET_INVALID');
});

test('SEC-18 & SEC-19: getClientIp rightmost hop, CORS ketat + Vary: Origin, CSRF Origin cookie, Content-Type 415, dan pembatasan openapi.json di produksi', async () => {
  // SEC-18: rightmost hop saat TRUST_PROXY=1 & x-vercel-forwarded-for saat VERCEL=1
  const origTrust = process.env.TRUST_PROXY;
  const origHops = process.env.TRUST_PROXY_HOPS;
  const origVercel = process.env.VERCEL;
  const origNodeEnv = process.env.NODE_ENV;
  try {
    delete process.env.VERCEL;
    process.env.TRUST_PROXY = '1';
    process.env.TRUST_PROXY_HOPS = '1';
    const reqXff = {
      headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.9' },
      socket: { remoteAddress: '10.0.0.1' },
    };
    assert.equal(getClientIp(reqXff), '198.51.100.9', 'Wajib mengambil rightmost proxy hop, bukan IP spoof di kiri');

    process.env.VERCEL = '1';
    const reqVercel = {
      headers: { 'x-vercel-forwarded-for': '203.0.113.44', 'x-forwarded-for': '1.2.3.4' },
      socket: { remoteAddress: '10.0.0.1' },
    };
    assert.equal(getClientIp(reqVercel), '203.0.113.44');

    // SEC-19a: isTrustedOrigin menolak wildcard preview palsu dan localhost di produksi
    delete process.env.VERCEL;
    process.env.NODE_ENV = 'production';
    assert.equal(isTrustedOrigin('https://iku-kpi-evil.vercel.app'), false);
    assert.equal(isTrustedOrigin('http://localhost:5173'), false);

    // SEC-19b: GET /api/v1/openapi.json di produksi dibatasi hanya Superadmin PRP
    const { token: adminToken } = mintSessionFor('admin@itpln.ac.id');
    const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');
    assert.equal((await invokeApi('GET', '/api/v1/openapi.json')).status, 401);
    assert.equal((await invokeApi('GET', '/api/v1/openapi.json', { token: ppaToken })).status, 403);
    assert.equal((await invokeApi('GET', '/api/v1/openapi.json', { token: adminToken })).status, 200);
  } finally {
    if (origTrust === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = origTrust;
    if (origHops === undefined) delete process.env.TRUST_PROXY_HOPS; else process.env.TRUST_PROXY_HOPS = origHops;
    if (origVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = origVercel;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
  }

  // SEC-19c: Vary: Origin selalu disetel, Content-Type non-JSON ditolak 415, dan mutasi cookie tanpa Origin tepercaya ditolak 403
  const health = await invokeApi('GET', '/api/v1/health');
  assert.equal(health.headers.vary, 'Origin');

  const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');
  const badCt = await invokeApi('POST', '/api/v1/auth/profile', {
    token: ppaToken,
    rawBody: 'name=Test',
    headers: { 'content-type': 'text/plain' },
  });
  assert.equal(badCt.status, 415, 'Mutasi JSON dengan Content-Type text/plain wajib ditolak 415');

  const csrfBlocked = await invokeApi('POST', '/api/v1/auth/profile', {
    body: { name: 'CSRF' },
    headers: {
      cookie: `performa_access_token=${encodeURIComponent(ppaToken)}`,
      origin: 'https://evil.example',
    },
  });
  assert.equal(csrfBlocked.status, 403);
  assert.equal(csrfBlocked.json?.code, 'CSRF_ORIGIN_REJECTED');

  const csrfAllowed = await invokeApi('POST', '/api/v1/auth/profile', {
    body: { name: 'PPA Valid' },
    headers: {
      cookie: `performa_access_token=${encodeURIComponent(ppaToken)}`,
      origin: 'http://localhost:5173',
    },
  });
  assert.equal(csrfAllowed.status, 200, csrfAllowed.text);
});

test('SEC-22, SEC-23, SEC-24, SEC-25, SEC-27, SEC-28, KPI-08 & KPI-11: CSP, namespace/TLS/Blob, formula escape, HMAC+legacy audit, formulaEngine caps, gzip cap, OpenAPI 45-op, dan three terhapus', async () => {
  // SEC-22: vercel.json memuat CSP SPA & aturan X-Frame-Options: SAMEORIGIN khusus /api/v1/evidence/file/(.*)
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vercel.json'), 'utf8'));
  const rootHeaderBlock = vercelCfg.headers.find((h) => h.source === '/(.*)');
  const evidenceHeaderBlock = vercelCfg.headers.find((h) => h.source === '/api/v1/evidence/file/(.*)');
  assert.ok(rootHeaderBlock?.headers?.some((h) => h.key === 'Content-Security-Policy' && h.value.includes("script-src 'self'")));
  assert.ok(evidenceHeaderBlock?.headers?.some((h) => h.key === 'X-Frame-Options' && h.value === 'SAMEORIGIN'));

  // SEC-23: namespace prefix backward-compatible, pinning URL Vercel Blob, dan blokir Turso plaintext di produksi
  assert.equal(resolveRemoteKeyNamespace({ VERCEL_ENV: 'production' }), '');
  assert.equal(resolveRemoteKeyNamespace({ VERCEL_ENV: 'preview' }), 'preview:');
  assert.equal(resolveRemoteKeyNamespace({ VERCEL_ENV: 'development' }), 'dev:');
  assert.equal(resolveRemoteKeyNamespace({ REMOTE_KEY_PREFIX: 'staging' }), 'staging:');
  assert.equal(isTrustedVercelBlobUrl('https://abc.public.blob.vercel-storage.com/item.bin'), true);
  assert.equal(isTrustedVercelBlobUrl('http://abc.public.blob.vercel-storage.com/item.bin'), false);
  assert.equal(isTrustedVercelBlobUrl('https://evil.example/blob.vercel-storage.com'), false);
  assert.equal(isTrustedVercelBlobUrl('https://u:p@abc.blob.vercel-storage.com/item.bin'), false);

  const origTursoUrl = process.env.TURSO_DATABASE_URL;
  const origTursoTok = process.env.TURSO_AUTH_TOKEN;
  const origNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    process.env.TURSO_DATABASE_URL = 'http://insecure.turso.io';
    process.env.TURSO_AUTH_TOKEN = 'dummy-token';
    assert.throws(() => getRemotePersistenceConfig(), /plaintext ws:\/\/ atau http:\/\//);
  } finally {
    if (origTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL; else process.env.TURSO_DATABASE_URL = origTursoUrl;
    if (origTursoTok === undefined) delete process.env.TURSO_AUTH_TOKEN; else process.env.TURSO_AUTH_TOKEN = origTursoTok;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
  }

  // SEC-24: deteksi spreadsheet formula injection dengan awalan whitespace/tab/CR, sambil mengizinkan angka negatif
  assert.equal(needsSpreadsheetEscape('=SUM(A1)'), true);
  assert.equal(needsSpreadsheetEscape('\t=CMD()'), true);
  assert.equal(needsSpreadsheetEscape('\r+1'), true);
  assert.equal(needsSpreadsheetEscape('-1+HYPERLINK("https://evil.example")'), true);
  assert.equal(needsSpreadsheetEscape('@SUM(1)'), true);
  assert.equal(needsSpreadsheetEscape('-2.5'), false);
  assert.equal(needsSpreadsheetEscape('-2,5%'), false);
  assert.equal(needsSpreadsheetEscape('Teks biasa'), false);

  // SEC-25: rantai audit HKDF HMAC + kompatibilitas baris SHA-256 legacy + deteksi tamper kolom ip
  const db = getDatabase();
  db.prepare('DELETE FROM audit_logs').run();
  const legacyPrev = 'GENESIS_PERFORMA_ITPLN_2026';
  const legacyAt = '2026-01-01T00:00:00.000Z';
  const legacyHash = computeSha256(`${legacyPrev}|aud_legacy_1|LEGACY_ACT|Catatan lama|admin@itpln.ac.id|${legacyAt}`);
  db.prepare(
    'INSERT INTO audit_logs (id, action, detail, actor, ip, at, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('aud_legacy_1', 'LEGACY_ACT', 'Catatan lama', 'admin@itpln.ac.id', '127.0.0.1', legacyAt, legacyPrev, legacyHash);

  const appended = appendAuditLog('HMAC_ACT', 'Catatan baru', 'admin@itpln.ac.id', '10.1.2.3');
  assert.ok(String(appended.entryHash).startsWith('hmac_sha256:'), 'Baris audit baru wajib memakai prefix hmac_sha256:');
  assert.equal(verifyAuditChain().valid, true, 'Verifikasi rantai gabungan legacy SHA-256 + baru HMAC wajib valid');

  db.prepare('UPDATE audit_logs SET ip = ? WHERE id = ?').run('9.9.9.9', appended.id);
  assert.equal(verifyAuditChain().valid, false, 'Manipulasi kolom ip pada baris HMAC wajib terdeteksi tidak valid');

  // SEC-27: batas panjang, token, AST depth, dan ukuran range di formulaEngine + MIN/MAX iteratif
  assert.equal(FORMULA_LIMITS.maxLength, 512);
  assert.ok(typeof validateKpiFormula(`=${'1+'.repeat(260)}1`, 1) === 'string');
  assert.ok(typeof validateKpiFormula(`=${'('.repeat(35)}1${')'.repeat(35)}`, 1) === 'string');
  assert.ok(typeof validateKpiFormula('=SUM(E1:E200, E1:E200, E1:E200)', 1) === 'string');
  const minMax = evaluateKpiFormula('=MAX(10, 42, 7) - MIN(10, 42, 7)', {});
  assert.equal(minMax.error, null);
  assert.equal(minMax.value, 35);

  // SEC-28a: batas gunzip 32 MB mencegah decompression bomb pada decodeSnapshotPayload
  const hugeZeros = Buffer.alloc(34 * 1024 * 1024, 0x20);
  const gzBomb = `gz:${zlib.gzipSync(hugeZeros).toString('base64')}`;
  assert.throws(() => decodeSnapshotPayload(gzBomb), /ERR_BUFFER_TOO_LARGE|33554432|maxOutputLength/i);

  // SEC-28b: /evidence/upload memvalidasi indicatorId secara ketat terhadap editableItemIds
  const { token: ppaToken } = mintSessionFor('ppa@itpln.ac.id');
  const form = buildTwoUnitForm('form_sec28', '2026', 'Tahun Akademik 2025/2026');
  writeKvStore('prp_periods', [
    { id: '2026', name: 'Tahun Akademik 2025/2026', status: 'Active', startDate: '2025-08-01', endDate: '2026-12-31' },
  ], 'admin@itpln.ac.id');
  writeKvStore('prp_kpi_distribution_v1', { activeFormId: 'form_sec28', forms: [form], drafts: {}, evidence: {}, submissions: {} }, 'admin@itpln.ac.id');
  const wrongIndicator = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaToken,
    body: {
      formId: 'form_sec28',
      period: '2026',
      indicatorId: 'B_1',
      fileName: 'salah-indikator.pdf',
      dataUrl: TINY_VALID_PDF_DATA_URL,
    },
  });
  assert.equal(wrongIndicator.status, 403, 'Unit tidak boleh mengunggah berkas ke indicatorId milik unit lain');

  // KPI-08: paritas penuh 45 operasi apiRouter.js <-> backend/openapi.json
  const routerSrc = fs.readFileSync(path.join(REPO_ROOT, 'backend/src/routes/apiRouter.js'), 'utf8');
  const routerOps = new Set();
  for (const m of routerSrc.matchAll(/if\s*\(\s*pathname\s*===\s*'(\/api\/v1\/[^']+)'\s*&&\s*req\.method\s*===\s*'([A-Z]+)'/g)) {
    routerOps.add(`${m[2]} ${m[1].replace(/^\/api\/v1/, '')}`);
  }
  for (const m of routerSrc.matchAll(/if\s*\(\s*pathname\s*===\s*'(\/api\/v1\/[^']+)'\s*&&\s*\(req\.method\s*===\s*'([A-Z]+)'\s*\|\|\s*req\.method\s*===\s*'([A-Z]+)'\)/g)) {
    routerOps.add(`${m[2]} ${m[1].replace(/^\/api\/v1/, '')}`);
    routerOps.add(`${m[3]} ${m[1].replace(/^\/api\/v1/, '')}`);
  }
  const regexRouteSpecs = [
    { pattern: '/^\\/api\\/v1\\/evidence\\/file\\/([^/]+)$/', op: 'GET /evidence/file/{param}' },
    { pattern: '/^\\/api\\/v1\\/broadcasts\\/([^/]+)\\/ack$/', op: 'POST /broadcasts/{param}/ack' },
    { pattern: '/^\\/api\\/v1\\/broadcasts\\/([^/]+)$/', op: 'DELETE /broadcasts/{param}' },
    { pattern: '/^\\/api\\/v1\\/users\\/([^/]+)$/', op: 'DELETE /users/{param}' },
  ];
  for (const r of regexRouteSpecs) {
    assert.ok(routerSrc.includes(r.pattern), `Rute dinamis ${r.op} tidak ditemukan di apiRouter.js`);
    routerOps.add(r.op);
  }

  const openapi = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'backend/openapi.json'), 'utf8'));
  const openapiOps = new Set();
  for (const [p, methodsObj] of Object.entries(openapi.paths || {})) {
    const normPath = p.replace(/\{[^}]+\}/g, '{param}');
    for (const method of Object.keys(methodsObj || {})) {
      if (['get', 'post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) {
        openapiOps.add(`${method.toUpperCase()} ${normPath}`);
      }
    }
  }
  assert.equal(routerOps.size, 45, `Jumlah operasi router aktual ${routerOps.size}, seharusnya 45`);
  assert.deepEqual([...openapiOps].sort(), [...routerOps].sort(), 'OpenAPI wajib sinkron 100% dengan seluruh rute apiRouter.js');
  assert.equal(openapi.paths['/spi/audit']?.post?.deprecated, true, 'POST /spi/audit wajib ditandai deprecated: true');

  // KPI-11: dependensi unused `three` sudah dicabut dari package.json
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies?.three, undefined);
  assert.equal(pkg.devDependencies?.three, undefined);
});

test('SEC-09 (Opsi A), SEC-22 & SEC-24: revokasi remote bebas-lock + fallback heartbeat lintas kontainer, fallback cetak bebas inline script, dan escapeCsvCell klien', async () => {
  // SEC-22: ketiga fallback cetak browser tidak boleh menyisipkan inline <script> (diblokir CSP script-src 'self')
  const printFiles = [
    'src/features/kpi/components/KPIDataEntrySheet.jsx',
    'src/features/kpi/components/KPISubmissionInbox.jsx',
    'src/features/kpi/components/SPIAuditWorkspace.jsx',
  ];
  for (const relPath of printFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /<script>[\s\S]*?window\.print\(\)/i, `${relPath} tidak boleh menyisipkan inline <script> pada printWin`);
    assert.match(src, /printWin\.print\(\)/, `${relPath} wajib memanggil printWin.print() dari window opener`);
  }

  // SEC-24: escapeCsvCell fallback ZIP klien wajib selaras dengan needsSpreadsheetEscape server
  assert.equal(escapeCsvCell('\t=CMD()'), `"'` + '\t=CMD()"');
  assert.equal(escapeCsvCell('\r+1'), `"'` + '\r+1"');
  assert.equal(escapeCsvCell('  =SUM(A1)'), `"'  =SUM(A1)"`);
  assert.equal(escapeCsvCell('-1+HYPERLINK("x")'), `"'` + '-1+HYPERLINK(""x"")"');
  assert.equal(escapeCsvCell('@SUM(1)'), `"'@SUM(1)"`);
  assert.equal(escapeCsvCell('-2.5'), '"-2.5"');
  assert.equal(escapeCsvCell('-2,5%'), '"-2,5%"');
  assert.equal(escapeCsvCell('-'), '"-"');

  // SEC-09 Opsi A: login saat write_lock sibuk tetap sah lintas kontainer via heartbeat,
  // dan logout/revokasi langsung menolak token 401 lintas kontainer tanpa menunggu write_lock
  const kvStore = new Map();
  let holdLockForever = false;
  const kvServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const runCmd = (cmd) => {
        const op = String(cmd[0] || '').toUpperCase();
        const key = String(cmd[1] || '');
        if (op === 'GET') return kvStore.has(key) ? kvStore.get(key) : null;
        if (op === 'MGET') return cmd.slice(1).map((k) => (kvStore.has(String(k)) ? kvStore.get(String(k)) : null));
        if (op === 'SET') {
          const hasNx = cmd.slice(3).some((x) => String(x).toUpperCase() === 'NX');
          if (hasNx && key.includes('write_lock') && (holdLockForever || kvStore.has(key))) {
            return null;
          }
          kvStore.set(key, String(cmd[2] ?? ''));
          return 'OK';
        }
        if (op === 'DEL') return kvStore.delete(key) ? 1 : 0;
        return 'OK';
      };
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.url === '/pipeline' && Array.isArray(parsed)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(parsed.map((c) => ({ result: runCmd(c) }))));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: runCmd(parsed) }));
    });
  });
  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;

  const origKvUrl = process.env.KV_REST_API_URL;
  const origKvTok = process.env.KV_REST_API_TOKEN;
  const origPrefix = process.env.REMOTE_KEY_PREFIX;
  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'w3-test-token';
    process.env.REMOTE_KEY_PREFIX = 'w3test';
    resetRemoteSyncCache();

    // Seed baseline remote snapshot saat lock bebas
    const seedFlush = await flushDatabaseToRemote(getDatabase());
    assert.equal(seedFlush.flushed, true);

    // Simulasikan kontensi write_lock penuh (snapshot sessions gagal di-flush saat login & logout)
    holdLockForever = true;

    const loginRes = await invokeApi('POST', '/api/v1/auth/login', {
      ip: '203.0.113.88',
      body: { email: 'ppa@itpln.ac.id', password: process.env.PERFORMA_SEED_PASSWORD || 'uji-lokal-saja' },
    });
    assert.equal(loginRes.status, 200, `Login saat write_lock sibuk harus tetap 200: ${loginRes.text}`);
    const ppaToken = loginRes.json.accessToken;
    const jti = JSON.parse(Buffer.from(ppaToken.split('.')[1], 'base64url').toString('utf8')).jti;
    assert.equal(await isRemoteSessionHeartbeatAlive(jti), true, 'Heartbeat remote sesi baru wajib aktif');
    assert.equal(await isRemoteSessionRevoked(jti), false);

    // Pindah ke Container B dingin (DB lokal tidak memiliki baris sessions jti karena login tidak ter-flush)
    closeDatabase();
    getDatabase(':memory:');
    resetRemoteSyncCache();

    const meContainerB = await invokeApi('GET', '/api/v1/auth/me', { token: ppaToken });
    assert.equal(meContainerB.status, 200, `User sah di Container B wajib tetap 200 via fallback heartbeat: ${meContainerB.text}`);

    // Logout saat write_lock masih sibuk -> wajib menandai sess_revoked bebas-lock
    const logoutRes = await invokeApi('POST', '/api/v1/auth/logout', { token: ppaToken });
    assert.equal(logoutRes.status, 200, logoutRes.text);
    assert.equal(await isRemoteSessionRevoked(jti), true, 'Logout wajib menandai kunci sess_revoked remote secara langsung');
    assert.ok(kvStore.has(`w3test:performa:itpln:sess_revoked:v1:${jti}`), 'Kunci revokasi wajib menghormati namespace prefix');

    // Pindah ke Container C dingin -> token yang sudah logout wajib langsung ditolak 401
    closeDatabase();
    getDatabase(':memory:');
    resetRemoteSyncCache();

    const meAfterLogout = await invokeApi('GET', '/api/v1/auth/me', { token: ppaToken });
    assert.equal(meAfterLogout.status, 401, 'Token pasca-logout wajib langsung ditolak 401 lintas kontainer meski write_lock sibuk');

    const mutAfterLogout = await invokeApi('POST', '/api/v1/auth/profile', {
      token: ppaToken,
      body: { name: 'Harus Ditolak' },
    });
    assert.equal(mutAfterLogout.status, 401, 'Mutasi dengan token yang dicabut wajib ditolak 401 sebelum write_lock');

    // Uji helper langsung markRemoteSessionRevoked pada jti acak
    const marked = await markRemoteSessionRevoked('sess_direct_check', 300);
    assert.equal(marked, true);
    assert.equal(await isRemoteSessionRevoked('sess_direct_check'), true);
  } finally {
    if (origKvUrl === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = origKvUrl;
    if (origKvTok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = origKvTok;
    if (origPrefix === undefined) delete process.env.REMOTE_KEY_PREFIX; else process.env.REMOTE_KEY_PREFIX = origPrefix;
    resetRemoteSyncCache();
    await new Promise((resolve) => kvServer.close(resolve));
  }
});
