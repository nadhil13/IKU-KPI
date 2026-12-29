import './setupEnv.mjs';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

function unzipXlsxEntries(buf) {
  assert.ok(Buffer.isBuffer(buf) && buf.length > 30, 'Buffer .xlsx harus valid');
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'Berkas .xlsx wajib dimulai dengan signature ZIP PK\\x03\\x04');
  // Temukan End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP EOCD header harus ditemukan pada berkas .xlsx');
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const files = new Map();
  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(buf.readUInt32LE(cdOffset), 0x02014b50);
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const rawData = method === 8 ? zlib.inflateRawSync(compData) : compData;
    files.set(name, rawData.toString('utf8'));
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const DEFAULT_TEST_UPLOADS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-backend-test-uploads-'));
process.env.PERFORMA_UPLOADS_DIR = DEFAULT_TEST_UPLOADS_DIR;
after(() => {
  try {
    fs.rmSync(DEFAULT_TEST_UPLOADS_DIR, { recursive: true, force: true });
  } catch {
    // Abaikan lock sementara di Windows
  }
});
import {
  hashPassword,
  verifyPassword,
  signAccessToken,
  verifyAccessToken,
  sanitizePayload,
} from '../backend/src/config/security.js';
import {
  acquireRequestSlot,
  resetRateLimiterForTests,
  RATE_LIMIT_CONFIG,
} from '../backend/src/middleware/rateLimiter.js';
import {
  getDatabase,
  closeDatabase,
  verifyAuditChain,
  doesBroadcastMatchUser,
} from '../backend/src/services/database.js';
import { handleApiRequest } from '../backend/src/routes/apiRouter.js';
import {
  doesSyncNotificationMatchUser,
  notifyMatchingRemoteNotifications,
} from '../src/lib/realtimeSync.js';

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
        const raw = buffer.toString('utf8');
        let json = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }
        resolve({ status: statusCode, headers, raw, buffer, json });
      },
    };

    handleApiRequest(req, res).catch(reject);
  });
}

beforeEach(() => {
  process.env.PERFORMA_DB_PATH = ':memory:';
  getDatabase(':memory:');
  resetRateLimiterForTests();
});

test('PBKDF2-SHA512 password hashing, JWT HMAC-SHA256 verification, and prototype-pollution sanitizer', () => {
  const hash = hashPassword('SandiKuat#2026');
  assert.equal(verifyPassword('SandiKuat#2026', hash), true);
  assert.equal(verifyPassword('SalahSandi', hash), false);

  const { token } = signAccessToken({
    email: 'bakt@itpln.ac.id',
    role: 'kpi_only',
    name: 'PIC BAKT',
    picCodes: ['BAKT'],
  });
  const verified = verifyAccessToken(token);
  assert.equal(verified.sub, 'bakt@itpln.ac.id');
  assert.deepEqual(verified.picCodes, ['BAKT']);

  // Token yang dimanipulasi wajib ditolak
  const tampered = `${token.slice(0, -4)}xxxx`;
  assert.equal(verifyAccessToken(tampered), null);

  // Sanitizer menolak __proto__ dan javascript: URI
  const dirty = JSON.parse('{"__proto__":{"polluted":true},"url":"javascript:alert(1)","safe":"ok"}');
  const clean = sanitizePayload(dirty);
  assert.equal(clean.safe, 'ok');
  assert.equal(clean.url, '');
  assert.equal(({}).polluted, undefined);
});

test('Anti-brute-force login lockout dan Anti-Overload concurrency shield', async () => {
  // 4 percobaan gagal pertama menghasilkan HTTP 401 dengan sisa percobaan monotonik 4 -> 3 -> 2 -> 1;
  // percobaan gagal ke-5 langsung mengunci akun dengan HTTP 429 + Retry-After
  for (let i = 1; i <= 4; i += 1) {
    const failRes = await invokeApi('POST', '/api/v1/auth/login', {
      ip: '10.0.0.77',
      body: { email: 'bakt@itpln.ac.id', password: 'salah-password' },
    });
    assert.equal(failRes.status, 401);
    assert.equal(failRes.json.remainingAttempts, 5 - i);
  }
  const fifthFailLock = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.0.0.77',
    body: { email: 'bakt@itpln.ac.id', password: 'salah-password' },
  });
  assert.equal(fifthFailLock.status, 429);
  assert.equal(fifthFailLock.json.remainingAttempts, 0);
  assert.ok(fifthFailLock.headers['retry-after']);

  const lockedRes = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.0.0.77',
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(lockedRes.status, 429);
  assert.ok(lockedRes.headers['retry-after']);

  // Anti-Overload: tahan lonjakan melebihi maxPerIpInFlight dengan HTTP 503
  const slots = [];
  for (let i = 0; i < RATE_LIMIT_CONFIG.maxPerIpInFlight; i += 1) {
    const s = acquireRequestSlot('10.0.0.88', false);
    assert.equal(s.allowed, true);
    slots.push(s);
  }
  const overloaded = acquireRequestSlot('10.0.0.88', false);
  assert.equal(overloaded.allowed, false);
  assert.equal(overloaded.status, 503);
  slots.forEach((s) => s.release());
});

test('Otorisasi server ketat per baris PIC KPI, proteksi lintas unit, dan rantai hash audit anti-manipulasi', async () => {
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(baktLogin.status, 200);
  const baktToken = baktLogin.json.accessToken;

  // Superadmin mendistribusikan form KPI dengan baris A_1a (PIC: PPA) dan A_1b (PIC: BAKT, BAG)
  const sampleWorkflow = {
    forms: [
      {
        id: 'form_2026',
        version: 1,
        period: '2026',
        sections: [
          {
            code: 'A',
            title: 'Perspektif Keberlanjutan',
            totalWeight: 20,
            items: [
              {
                id: 'A_1a',
                no: '1a',
                indikator: 'Mahasiswa Baru',
                pics: ['PPA'],
                subrows: [{ key: 'a_1a_num', label: 'Realisasi Maba' }],
              },
              {
                id: 'A_1b',
                no: '1b',
                indikator: 'Pendapatan Mahasiswa',
                pics: ['BAKT', 'BAG'],
                subrows: [{ key: 'a_1b_num', label: 'Realisasi Pendapatan' }],
              },
            ],
          },
        ],
        units: [
          { email: 'ppa@itpln.ac.id', picCodes: ['PPA'] },
          { email: 'bakt@itpln.ac.id', picCodes: ['BAKT'] },
        ],
      },
    ],
    submissions: {},
    evidence: {},
    drafts: {},
  };

  const distRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_kpi_distribution_v1: sampleWorkflow } },
  });
  assert.equal(distRes.status, 200);

  // 1. BAKT dilarang mengubah konfigurasi struktur tabel KPI milik Superadmin
  const illegalConfigPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: baktToken,
    body: { stores: { prp_kpi_config: { hacked: true } } },
  });
  assert.equal(illegalConfigPush.status, 403);

  // 2. BAKT dilarang mengisi nilai pada sub-baris A_1a milik PPA
  const illegalRowPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: baktToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...sampleWorkflow,
          drafts: {
            'form_2026:bakt@itpln.ac.id': {
              values: { a_1a_num: '1900', a_1b_num: '95' },
              notes: {},
            },
          },
        },
      },
    },
  });
  assert.equal(illegalRowPush.status, 403);

  // 2b. Co-PIC (BAG pada A_1b, di mana primaryPic adalah BAKT) dilarang menginput angka A_1b (403)
  const bagLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bag@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bagLogin.status, 200);
  const bagCoPicPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: bagLogin.json.accessToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...sampleWorkflow,
          drafts: {
            'form_2026:bag@itpln.ac.id': {
              values: { a_1b_num: '88' },
              notes: {},
            },
          },
        },
      },
    },
  });
  assert.equal(bagCoPicPush.status, 403);

  // 3. BAKT (PIC Utama A_1b) berhasil menyimpan draf & bukti resmi pada baris A_1b miliknya sendiri
  const validBaktPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: baktToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...sampleWorkflow,
          drafts: {
            'form_2026:bakt@itpln.ac.id': {
              values: { a_1b_num: '95' },
              notes: { A_1b: 'Terealisasi 95 Miliar' },
            },
          },
          evidence: {
            'form_2026:bakt@itpln.ac.id': [
              {
                id: 'ev_1',
                indicatorId: 'A_1b',
                kind: 'link',
                label: 'Rekap Pendapatan BAKT',
                url: 'https://drive.itpln.ac.id/bakt',
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(validBaktPush.status, 200);
  assert.equal(
    validBaktPush.json.stores.prp_kpi_distribution_v1.drafts['form_2026:bakt@itpln.ac.id'].values.a_1b_num,
    '95',
  );

  // 4. Rantai hash audit valid secara kriptografis
  const chainStatus = verifyAuditChain();
  assert.equal(chainStatus.valid, true);
  assert.ok(chainStatus.totalEntries >= 5);
});

test('Broadcast Realtime Superadmin PRP: penargetan ALL, ROLE, PIC, USER serta konfirmasi baca', async () => {
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const adminToken = adminLogin.json.accessToken;

  const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const baktToken = baktLogin.json.accessToken;
  const baktUser = baktLogin.json.user;

  const ppaLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const ppaUser = ppaLogin.json.user;

  // Non-superadmin dilarang mengirim broadcast
  const deniedBc = await invokeApi('POST', '/api/v1/broadcasts', {
    token: baktToken,
    body: { title: 'Palsu', message: 'Tidak boleh' },
  });
  assert.equal(deniedBc.status, 403);

  // Superadmin mengirim broadcast khusus ke PIC: BAKT
  const createBc = await invokeApi('POST', '/api/v1/broadcasts', {
    token: adminToken,
    body: {
      title: 'Segera Input Realisasi Pendapatan BAKT',
      message: 'Mohon selesaikan pengisian indikator 1b s.d. 4 Bagian A sebelum pukul 17.00 WIB.',
      priority: 'URGENT',
      targetType: 'PIC',
      targetValue: 'BAKT',
    },
  });
  assert.equal(createBc.status, 201);
  const bc = createBc.json.broadcast;

  assert.equal(doesBroadcastMatchUser(bc, baktUser), true);
  assert.equal(doesBroadcastMatchUser(bc, ppaUser), false);

  // BAKT mengonfirmasi telah membaca instruksi
  const ackRes = await invokeApi('POST', `/api/v1/broadcasts/${bc.id}/ack`, {
    token: baktToken,
  });
  assert.equal(ackRes.status, 200);
  assert.equal(ackRes.json.broadcast.acknowledgements.length, 1);
  assert.equal(ackRes.json.broadcast.acknowledgements[0].email, 'bakt@itpln.ac.id');

  // Siapkan form_2026 dan draf BAKT awal pada instance DB pengujian ini sebelum menguji sinkronisasi prp_kpi_config
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [
            {
              id: 'form_2026',
              period: '2026',
              sections: [
                {
                  code: 'A',
                  title: 'PERSPEKTIF KEBERLANJUTAN',
                  items: [
                    {
                      id: 'A_1a',
                      no: '1',
                      indikator: 'Pendapatan Vertikal',
                      pics: ['PPA'],
                      subrows: [{ key: 'a_1a_num', label: 'Realisasi Maba' }],
                    },
                    {
                      id: 'A_1b',
                      no: '1b',
                      indikator: 'Pendapatan Mahasiswa',
                      pics: ['BAKT', 'BAG'],
                      subrows: [{ key: 'a_1b_num', label: 'Realisasi Pendapatan' }],
                    },
                  ],
                },
              ],
            },
          ],
          submissions: {},
          evidence: {},
          drafts: {
            'form_2026:bakt@itpln.ac.id': {
              formId: 'form_2026',
              email: 'bakt@itpln.ac.id',
              picCodes: ['BAKT'],
              values: { a_1b_num: '95' },
              notes: {},
            },
          },
        },
      },
    },
  });

  // Superadmin menambah baris indikator baru di prp_kpi_config -> otomatis tersinkron ke form aktif prp_kpi_distribution_v1
  const configSyncRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_config: {
          version: 3,
          publishedAt: new Date().toISOString(),
          publishedBy: 'admin@itpln.ac.id',
          sections: [
            {
              code: 'A',
              title: 'PERSPEKTIF KEBERLANJUTAN',
              items: [
                {
                  id: 'A_1a',
                  no: '1',
                  indikator: 'Pendapatan Vertikal',
                  pics: ['PPA'],
                  subrows: [{ key: 'a_1a_num', label: 'Realisasi Maba' }],
                },
                {
                  id: 'A_1b',
                  no: '1b',
                  indikator: 'Pendapatan Mahasiswa',
                  pics: ['BAKT', 'BAG'],
                  subrows: [{ key: 'a_1b_num', label: 'Realisasi Pendapatan' }],
                },
                {
                  id: 'A_new_rt',
                  no: '2',
                  indikator: 'Indikator Baru Realtime',
                  pics: ['BAKT'],
                  subrows: [{ key: 'a_new_rt_val', label: 'Realisasi Baru' }],
                },
              ],
            },
          ],
        },
      },
    },
  });
  assert.equal(configSyncRes.status, 200);
  const syncedDist = configSyncRes.json.stores.prp_kpi_distribution_v1;
  assert.equal(syncedDist.forms[0].sections[0].items.length, 3);
  assert.equal(syncedDist.forms[0].sections[0].items[2].id, 'A_new_rt');
  // Draf BAKT pada A_1b tetap terjaga utuh
  assert.equal(syncedDist.drafts['form_2026:bakt@itpln.ac.id'].values.a_1b_num, '95');
});

test('Hosting Production Gate: Vercel Serverless Gateway, PWA Manifest & Service Worker Notifikasi HP, dan SPA Deep Links', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const vercelHandler = (await import('../api/v1/[...route].js')).default;
  const { syncActiveFormWithPublishedSections } = await import('../backend/src/modules/kpi/kpiAccessPolicy.js');
  const { generateKpiPdfBuffer, generateKpiExcelBuffer } = await import('../backend/src/modules/reports/index.js');

  assert.equal(typeof vercelHandler, 'function');
  assert.equal(typeof syncActiveFormWithPublishedSections, 'function');
  assert.equal(typeof generateKpiPdfBuffer, 'function');
  assert.equal(typeof generateKpiExcelBuffer, 'function');

  // 1. Verifikasi manifest.json untuk instalasi PWA di Android & iPhone (standalone + shortcuts + maskable icon)
  const manifestRaw = fs.readFileSync(path.resolve('public/manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/internal');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.some((i) => i.purpose === 'maskable'));
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 2);

  // 2. Verifikasi Service Worker (sw.js) untuk notifikasi layar kunci HP & push handler
  const swSource = fs.readFileSync(path.resolve('public/sw.js'), 'utf8');
  assert.ok(swSource.includes('SHOW_OS_NOTIFICATION'));
  assert.ok(swSource.includes("self.addEventListener('push'"));
  assert.ok(swSource.includes("self.addEventListener('notificationclick'"));

  // 3. Verifikasi vercel.json mendukung API /api/v1/* dan SPA fallback tanpa 404 saat buka di tab baru
  const vercelConfig = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
  assert.ok(Array.isArray(vercelConfig.rewrites) && vercelConfig.rewrites.length >= 2);
  assert.equal(vercelConfig.rewrites[0].source, '/api/v1/(.*)');
});

test('Keamanan Profil, Kata Sandi, Hapus User, Isolasi Role dual, dan Sanitasi Bootstrap prp_users', async () => {
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(baktLogin.status, 200);
  const baktToken = baktLogin.json.accessToken;

  // 1. Update profil & ganti kata sandi sendiri oleh user aktif
  const profileRes = await invokeApi('POST', '/api/v1/auth/profile', {
    token: baktToken,
    body: { name: 'Operator BAKT Terbarui', unit: 'Biro Akuntansi Keuangan' },
  });
  assert.equal(profileRes.status, 200);
  assert.equal(profileRes.json.user.name, 'Operator BAKT Terbarui');

  const pwRes = await invokeApi('POST', '/api/v1/auth/password', {
    token: baktToken,
    body: { currentPassword: 'uji-lokal-saja', newPassword: 'BaktBaru#2026' },
  });
  assert.equal(pwRes.status, 200);

  const oldPwLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(oldPwLogin.status, 401);

  const newPwLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'BaktBaru#2026' },
  });
  assert.equal(newPwLogin.status, 200);

  // 2. Admin mendaftarkan akun unit kpi_only baru & prp_users harus tersanitasi (tanpa plaintext password) saat bootstrap
  const syncUsersRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_users: [
          {
            email: 'unit.test@itpln.ac.id',
            name: 'Akun Unit KPI Uji',
            unit: 'Unit Penguji KPI',
            role: 'kpi_only',
            status: 'Aktif',
            picCodes: ['BAKT'],
            password: 'RahasiaUnit#2026',
          },
        ],
        prp_kpi_distribution_v1: {
          forms: [
            {
              id: 'form_unit_test',
              period: '2026',
              sections: [
                {
                  code: 'A',
                  items: [
                    { id: 'A_1a', no: '1a', pics: ['PPA'], subrows: [{ key: 'a_1a_num', label: 'PPA' }] },
                    { id: 'A_1b', no: '1b', pics: ['BAKT'], subrows: [{ key: 'a_1b_num', label: 'BAKT' }] },
                  ],
                },
              ],
            },
          ],
          drafts: {},
          submissions: {},
          evidence: {},
        },
      },
    },
  });
  assert.equal(syncUsersRes.status, 200);
  const storedUsers = syncUsersRes.json.stores.prp_users || [];
  const savedUnit = storedUsers.find((u) => u.email === 'unit.test@itpln.ac.id');
  assert.ok(savedUnit);
  assert.equal(savedUnit.password, undefined);

  const bootstrapRes = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
  assert.equal(bootstrapRes.status, 200);
  const bootUnit = (bootstrapRes.json.stores.prp_users || []).find((u) => u.email === 'unit.test@itpln.ac.id');
  assert.ok(bootUnit);
  assert.equal(bootUnit.password, undefined);

  // 3. Login akun kpi_only: boleh isi baris BAKT, ditolak 403 saat menyentuh baris PPA
  const unitLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'unit.test@itpln.ac.id', password: 'RahasiaUnit#2026' },
  });
  assert.equal(unitLogin.status, 200);
  const unitToken = unitLogin.json.accessToken;

  const unitForbiddenPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: unitToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...syncUsersRes.json.stores.prp_kpi_distribution_v1,
          drafts: {
            'form_unit_test:unit.test@itpln.ac.id': { values: { a_1a_num: '88' }, notes: {} },
          },
        },
      },
    },
  });
  assert.equal(unitForbiddenPush.status, 403);

  const unitAllowedPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: unitToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...syncUsersRes.json.stores.prp_kpi_distribution_v1,
          drafts: {
            'form_unit_test:unit.test@itpln.ac.id': { values: { a_1b_num: '91' }, notes: {} },
          },
        },
      },
    },
  });
  assert.equal(unitAllowedPush.status, 200);

  // 4. Hapus user hanya oleh Admin & tidak boleh hapus akun sendiri
  const nonAdminDel = await invokeApi('DELETE', '/api/v1/users/unit.test@itpln.ac.id', { token: unitToken });
  assert.equal(nonAdminDel.status, 403);

  const selfDel = await invokeApi('DELETE', '/api/v1/users/admin@itpln.ac.id', { token: adminToken });
  assert.equal(selfDel.status, 400);

  const validDel = await invokeApi('DELETE', '/api/v1/users/unit.test@itpln.ac.id', { token: adminToken });
  assert.equal(validDel.status, 200);
});

test('Isolasi Privasi Data Antar-Unit (Unit Data Privacy), Otoritas Read-Only Auditor SPI, serta Sinkronisasi Notifikasi & Email Audit', async () => {
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const ppaLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(ppaLogin.status, 200);
  const ppaToken = ppaLogin.json.accessToken;

  const bpkaLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bpka@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bpkaLogin.status, 200);
  const bpkaToken = bpkaLogin.json.accessToken;

  const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(spiLogin.status, 200);
  assert.equal(spiLogin.json.user.role, 'spi');
  const spiToken = spiLogin.json.accessToken;

  // 1. Admin PRP mendistribusikan form dengan isian dari PPA dan BPKA
  const seedWorkflow = {
    activeFormId: 'form_privacy_2026',
    forms: [
      {
        id: 'form_privacy_2026',
        period: '2026 / 2027',
        sections: [
          {
            code: 'A',
            items: [
              { id: 'A_1a', no: '1', pics: ['PPA'], subrows: [{ key: 'ppa_val', label: 'Maba PPA' }] },
            ],
          },
          {
            code: 'B',
            items: [
              { id: 'B_1a', no: '1a', pics: ['BPKA'], subrows: [{ key: 'bpka_val', label: 'Tracer BPKA' }] },
            ],
          },
        ],
      },
    ],
    drafts: {
      'form_privacy_2026:ppa@itpln.ac.id': { values: { ppa_val: '1850' }, notes: { A_1a: 'Rahasia PPA' } },
      'form_privacy_2026:bpka@itpln.ac.id': { values: { bpka_val: '72' }, notes: { B_1a: 'Rahasia BPKA' } },
    },
    submissions: {
      'form_privacy_2026:ppa@itpln.ac.id': { status: 'SUBMITTED', values: { ppa_val: '1850' }, notes: { A_1a: 'Rahasia PPA' } },
      'form_privacy_2026:bpka@itpln.ac.id': { status: 'SUBMITTED', values: { bpka_val: '72' }, notes: { B_1a: 'Rahasia BPKA' } },
    },
    evidence: {
      'form_privacy_2026:ppa@itpln.ac.id': [{ id: 'ev_ppa', itemId: 'A_1a', label: 'SK PPA', url: 'https://drive.google.com/ppa' }],
      'form_privacy_2026:bpka@itpln.ac.id': [{ id: 'ev_bpka', itemId: 'B_1a', label: 'SK BPKA', url: 'https://drive.google.com/bpka' }],
    },
  };

  const pushSeed = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: seedWorkflow,
      },
    },
  });
  assert.equal(pushSeed.status, 200);

  // 2. Saat BPKA memanggil bootstrap, BPKA HANYA melihat data milik BPKA sendiri (data PPA disembunyikan penuh)
  const bpkaBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: bpkaToken });
  assert.equal(bpkaBoot.status, 200);
  const bpkaDist = bpkaBoot.json.stores.prp_kpi_distribution_v1;
  assert.ok(bpkaDist.submissions['form_privacy_2026:bpka@itpln.ac.id']);
  assert.equal(bpkaDist.submissions['form_privacy_2026:ppa@itpln.ac.id'], undefined);
  assert.equal(bpkaDist.drafts['form_privacy_2026:ppa@itpln.ac.id'], undefined);
  assert.equal(bpkaDist.evidence['form_privacy_2026:ppa@itpln.ac.id'], undefined);

  // 3. Saat PPA memanggil bootstrap, PPA HANYA melihat data milik PPA sendiri (data BPKA disembunyikan penuh)
  const ppaBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: ppaToken });
  assert.equal(ppaBoot.status, 200);
  const ppaDist = ppaBoot.json.stores.prp_kpi_distribution_v1;
  assert.ok(ppaDist.submissions['form_privacy_2026:ppa@itpln.ac.id']);
  assert.equal(ppaDist.submissions['form_privacy_2026:bpka@itpln.ac.id'], undefined);

  // 4. Penyembunyian Data Sebelum Validasi di SPI:
  //    Saat PPA dan BPKA masih SUBMITTED (belum disahkan Admin), SPI TIDAK boleh melihat submission maupun eviden unit lain!
  const spiBootInitial = await invokeApi('GET', '/api/v1/bootstrap', { token: spiToken });
  assert.equal(spiBootInitial.status, 200);
  const spiDistInitial = spiBootInitial.json.stores.prp_kpi_distribution_v1;
  assert.equal(spiDistInitial.forms[0].renbangValidationSummary.isValidated100, false);
  assert.equal(spiDistInitial.submissions['form_privacy_2026:ppa@itpln.ac.id'], undefined);
  assert.equal(spiDistInitial.submissions['form_privacy_2026:bpka@itpln.ac.id'], undefined);
  assert.equal(spiDistInitial.evidence['form_privacy_2026:ppa@itpln.ac.id'], undefined);
  assert.equal(spiDistInitial.evidence['form_privacy_2026:bpka@itpln.ac.id'], undefined);

  // 4b. Setelah Admin mengesahkan PPA (APPROVED), SPI HANYA melihat data & eviden PPA, sedangkan BPKA (SUBMITTED) tetap disembunyikan
  const halfValidatedWorkflow = {
    ...seedWorkflow,
    forms: [
      {
        ...seedWorkflow.forms[0],
        sections: [
          ...seedWorkflow.forms[0].sections,
          {
            code: 'D',
            items: [
              { id: 'D_6', no: '6', pics: ['SPI'], subrows: [{ key: 'd_6_done', label: 'PKPT SPI' }] },
            ],
          },
        ],
      },
    ],
    submissions: {
      ...seedWorkflow.submissions,
      'form_privacy_2026:ppa@itpln.ac.id': {
        ...seedWorkflow.submissions['form_privacy_2026:ppa@itpln.ac.id'],
        status: 'APPROVED',
      },
    },
  };
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_kpi_distribution_v1: halfValidatedWorkflow } },
  });
  const spiBootHalf = await invokeApi('GET', '/api/v1/bootstrap', { token: spiToken });
  const spiDistHalf = spiBootHalf.json.stores.prp_kpi_distribution_v1;
  assert.equal(spiDistHalf.forms[0].renbangValidationSummary.isValidated100, false);
  assert.equal(spiDistHalf.forms[0].renbangValidationSummary.progressPercent, 50);
  assert.ok(spiDistHalf.submissions['form_privacy_2026:ppa@itpln.ac.id']);
  assert.ok(spiDistHalf.evidence['form_privacy_2026:ppa@itpln.ac.id']);
  assert.equal(spiDistHalf.submissions['form_privacy_2026:bpka@itpln.ac.id'], undefined);
  assert.equal(spiDistHalf.evidence['form_privacy_2026:bpka@itpln.ac.id'], undefined);

  // 4c. Setelah seluruh unit disahkan Admin (APPROVED), SPI dapat melihat dan mengunduh seluruh rekapitulasi
  const fullValidatedWorkflow = {
    ...halfValidatedWorkflow,
    submissions: {
      'form_privacy_2026:ppa@itpln.ac.id': {
        ...seedWorkflow.submissions['form_privacy_2026:ppa@itpln.ac.id'],
        status: 'APPROVED',
      },
      'form_privacy_2026:bpka@itpln.ac.id': {
        ...seedWorkflow.submissions['form_privacy_2026:bpka@itpln.ac.id'],
        status: 'APPROVED',
      },
    },
  };
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_kpi_distribution_v1: fullValidatedWorkflow } },
  });

  const spiBootUnlocked = await invokeApi('GET', '/api/v1/bootstrap', { token: spiToken });
  assert.equal(spiBootUnlocked.status, 200);
  const spiDistUnlocked = spiBootUnlocked.json.stores.prp_kpi_distribution_v1;
  assert.equal(spiDistUnlocked.forms[0].renbangValidationSummary.isValidated100, true);
  assert.equal(spiDistUnlocked.forms[0].renbangValidationSummary.progressPercent, 100);
  assert.ok(spiDistUnlocked.submissions['form_privacy_2026:ppa@itpln.ac.id']);
  assert.ok(spiDistUnlocked.submissions['form_privacy_2026:bpka@itpln.ac.id']);

  // 4d. SPI diizinkan menginput KPI mandirinya sendiri (D_6), tetapi ditolak keras (403) saat mengubah data milik unit lain
  const spiSelfAllowed = await invokeApi('POST', '/api/v1/sync/push', {
    token: spiToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...spiDistUnlocked,
          drafts: {
            'form_privacy_2026:spi@itpln.ac.id': {
              values: { d_6_done: '12' },
              notes: { D_6: 'PKPT SPI selesai' },
            },
          },
          submissions: {
            'form_privacy_2026:spi@itpln.ac.id': {
              status: 'SUBMITTED',
              values: { d_6_done: '12' },
              notes: { D_6: 'PKPT SPI selesai' },
            },
          },
        },
      },
    },
  });
  assert.equal(spiSelfAllowed.status, 200);
  assert.ok(spiSelfAllowed.json.stores.prp_kpi_distribution_v1.submissions['form_privacy_2026:spi@itpln.ac.id']);

  const spiForeignMutateAttempt = await invokeApi('POST', '/api/v1/sync/push', {
    token: spiToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...spiDistUnlocked,
          drafts: {
            'form_privacy_2026:spi@itpln.ac.id': {
              values: { ppa_val: '9999' },
              notes: {},
            },
          },
        },
      },
    },
  });
  assert.equal(spiForeignMutateAttempt.status, 403);

  const spiAuditFeedbackAttempt = await invokeApi('POST', '/api/v1/spi/audit', {
    token: spiToken,
    body: {
      formId: 'form_privacy_2026',
      period: '2026 / 2027',
      items: {
        D_5: {
          indicatorId: 'D_5',
          unfollowedCount: '0',
          totalRecommendations: '12',
          auditNote: 'Umpan balik SPI kini ditutup ketat Read-Only',
        },
      },
    },
  });
  assert.equal(spiAuditFeedbackAttempt.status, 403);

  const adminWriteSpiAttempt = await invokeApi('POST', '/api/v1/spi/audit', {
    token: adminToken,
    body: {
      formId: 'form_privacy_2026',
      items: { D_5: { indicatorId: 'D_5', unfollowedCount: '2' } },
    },
  });
  assert.equal(adminWriteSpiAttempt.status, 403);

  // 5. Sinkronisasi Notifikasi In-App & Log Email Audit Trail
  const notifSync = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_notifications_v1: [
          {
            id: 'notif-rev-bpka-1',
            kind: 'REVISION',
            title: 'Catatan Revisi PRP • Baris B.1a',
            message: 'Mohon lengkapi tautan bukti Tracer Study',
            targetType: 'PIC',
            targetValue: 'BPKA',
            actionUrl: '/internal?period=2026%20%2F%202027&section=B&item=B_1a',
            readBy: [],
            createdAt: new Date().toISOString(),
          },
        ],
        prp_email_outbox_v1: [
          {
            id: 'email-rev-bpka-1',
            kind: 'REVISION',
            toEmails: ['bpka@itpln.ac.id'],
            subject: '[PERFORMA ITPLN] Catatan Revisi KPI B.1a',
            status: 'TERKIRIM_TERCATAT',
            sentAt: new Date().toISOString(),
          },
        ],
      },
    },
  });
  assert.equal(notifSync.status, 200);
  // 1 notifikasi otomatis dari submit D_6 SPI + 1 notifikasi revisi dari Admin = 2
  assert.ok(notifSync.json.stores.prp_notifications_v1.length >= 1);
  assert.ok(notifSync.json.stores.prp_notifications_v1.some((n) => n.id === 'notif-rev-bpka-1'));
  assert.equal(notifSync.json.stores.prp_email_outbox_v1.length, 1);
});

test('Digest realtime stateless & endpoint audit email merespons instan serta memicu notifikasi target unit', async () => {
  // 1. Digest wajib autentikasi
  const unauthDigest = await invokeApi('GET', '/api/v1/realtime/digest');
  assert.equal(unauthDigest.status, 401);

  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const bpkaLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bpka@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bpkaLogin.status, 200);
  const bpkaToken = bpkaLogin.json.accessToken;

  // 2. Digest awal berhasil & mengembalikan hash + header anti-cache
  const digestBefore = await invokeApi('GET', '/api/v1/realtime/digest', { token: bpkaToken });
  assert.equal(digestBefore.status, 200);
  assert.equal(digestBefore.json.ok, true);
  assert.ok(digestBefore.json.digestHash);
  assert.match(digestBefore.headers['cache-control'] || '', /no-store/);

  // 3. Push notifikasi revisi untuk BPKA -> digestHash langsung berubah
  const revPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_notifications_v1: [
          {
            id: 'notif-digest-bpka-1',
            kind: 'REVISION',
            title: 'Revisi Bukti BPKA',
            message: 'Unggah ulang bukti Tracer Study',
            targetType: 'PIC',
            targetValue: 'BPKA',
            actionUrl: '/internal',
            readBy: [],
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
  });
  assert.equal(revPush.status, 200);

  const digestAfter = await invokeApi('GET', '/api/v1/realtime/digest', { token: bpkaToken });
  assert.equal(digestAfter.status, 200);
  assert.notEqual(digestAfter.json.digestHash, digestBefore.json.digestHash);
  assert.ok(digestAfter.json.kvVersions.prp_notifications_v1);

  // 4. Endpoint audit pengiriman email resmi (/api/v1/notifications/email) berjalan tanpa 404
  const emailRes = await invokeApi('POST', '/api/v1/notifications/email', {
    token: adminToken,
    body: {
      id: 'mail-bpka-1',
      toEmails: ['bpka@itpln.ac.id'],
      subject: '[PERFORMA ITPLN] Revisi BPKA',
    },
  });
  assert.equal(emailRes.status, 200);
  assert.equal(emailRes.json.ok, true);
  assert.deepEqual(emailRes.json.recipients, ['bpka@itpln.ac.id']);
  assert.equal(verifyAuditChain().valid, true);

  // 5. Pencocokan notifikasi jarak jauh & pemicu OS notification tanpa duplikasi maupun bocor lintas unit
  const bpkaUser = { email: 'bpka@itpln.ac.id', role: 'kpi_only', picCodes: ['BPKA'] };
  const ppaUser = { email: 'ppa@itpln.ac.id', role: 'kpi_only', picCodes: ['PPA'] };
  const incomingList = [
    {
      id: 'n-bpka-new',
      kind: 'REVISION',
      title: 'Revisi Bukti Tracer',
      message: 'Silakan perbaiki lampiran PDF.',
      targetType: 'PIC',
      targetValue: 'BPKA',
      readBy: [],
      createdAt: new Date().toISOString(),
    },
    {
      id: 'n-bpka-already-read',
      kind: 'INFO',
      title: 'Sudah Dibaca',
      message: 'Tidak perlu popup ulang',
      targetType: 'USER',
      targetValue: 'bpka@itpln.ac.id',
      readBy: ['bpka@itpln.ac.id'],
      createdAt: new Date().toISOString(),
    },
    {
      id: 'n-old-seen',
      kind: 'INFO',
      title: 'Lama',
      message: 'Sudah ada sebelumnya',
      targetType: 'ALL',
      readBy: [],
      createdAt: new Date().toISOString(),
    },
  ];
  const prior = JSON.stringify([{ id: 'n-old-seen', title: 'Lama' }]);
  assert.equal(doesSyncNotificationMatchUser(incomingList[0], bpkaUser), true);
  assert.equal(doesSyncNotificationMatchUser(incomingList[0], ppaUser), false);
  const bpkaDispatched = notifyMatchingRemoteNotifications(incomingList, prior, bpkaUser);
  assert.deepEqual(bpkaDispatched, ['n-bpka-new']);
  const ppaDispatched = notifyMatchingRemoteNotifications(incomingList, prior, ppaUser);
  assert.deepEqual(ppaDispatched, []);
});


test('Proteksi endpoint /api/v1/bootstrap & SSE tanpa login (401), wajib currentPassword saat ganti sandi (400), serta blokir tulis notifikasi/email bagi Auditor SPI (403)', async () => {
  const assert = (await import('node:assert/strict')).default;
  const { Readable } = await import('node:stream');
  const { handleApiRequest } = await import('../backend/src/routes/apiRouter.js');
  const { signAccessToken, ACCESS_TOKEN_TTL_SECONDS } = await import('../backend/src/config/security.js');

  async function callApi(method, url, { token = '', body = null } = {}) {
    const rawBody = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = Readable.from(rawBody ? [rawBody] : []);
    req.method = method;
    req.url = url;
    req.headers = {
      host: 'localhost:5173',
      ...(rawBody ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
    req.socket = { remoteAddress: '127.0.0.1' };

    let statusCode = 200;
    const chunks = [];
    const res = {
      setHeader() {},
      writeHead(code) {
        statusCode = code;
      },
      write(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      },
      on() {},
    };

    await handleApiRequest(req, res);
    const text = Buffer.concat(chunks).toString('utf8');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: statusCode, json };
  }

  const { createSessionRecord } = await import('../backend/src/services/database.js');
  function mintSessionToken(email, role) {
    const signed = signAccessToken(
      { sub: email, email, role },
      { ttlSeconds: ACCESS_TOKEN_TTL_SECONDS },
    );
    if (signed && typeof signed === 'object' && signed.payload?.jti) {
      createSessionRecord({
        jti: signed.payload.jti,
        email,
        role,
        ip: '127.0.0.1',
        userAgent: 'test-runner',
        expiresAt: signed.payload.exp,
      });
      return signed.token;
    }
    return signed;
  }

  const anonBootstrap = await callApi('GET', '/api/v1/bootstrap');
  assert.equal(anonBootstrap.status, 401);

  const anonStream = await callApi('GET', '/api/v1/realtime/stream');
  assert.equal(anonStream.status, 401);

  const bptiToken = mintSessionToken('bpti@itpln.ac.id', 'kpi_only');
  const missingCurrentPass = await callApi('POST', '/api/v1/auth/password', {
    token: bptiToken,
    body: {
      currentPassword: '',
      newPassword: 'PasswordBaru123!',
    },
  });
  assert.equal(missingCurrentPass.status, 400);

  const spiToken = mintSessionToken('spi@itpln.ac.id', 'spi');
  const spiPushNotif = await callApi('POST', '/api/v1/sync/push', {
    token: spiToken,
    body: {
      stores: {
        prp_notifications_v1: [{ id: 'notif-illegal', title: 'Illegal SPI write' }],
      },
    },
  });
  assert.equal(spiPushNotif.status, 403);

  const spiSendEmail = await callApi('POST', '/api/v1/notifications/email', {
    token: spiToken,
    body: {
      toEmails: ['bpti@itpln.ac.id'],
      subject: 'Illegal SPI email',
      body: 'Should be blocked',
    },
  });
  assert.equal(spiSendEmail.status, 403);

  const vapidRes = await callApi('GET', '/api/v1/push/vapid-public-key');
  assert.equal(vapidRes.status, 200);
  assert.equal(vapidRes.json?.ok, true);
  assert.ok(typeof vapidRes.json?.publicKey === 'string' && vapidRes.json.publicKey.length >= 80);

  const { createECDH, randomBytes } = await import('node:crypto');
  const { encryptWebPushPayload, createVapidAuthHeader } = await import('../backend/src/services/webPushService.js');
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const auth = randomBytes(16).toString('base64url');

  const subRes = await callApi('POST', '/api/v1/push/subscribe', {
    token: bptiToken,
    body: {
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/fake-endpoint-bpti',
        keys: { p256dh, auth },
      },
    },
  });
  assert.equal(subRes.status, 201);
  assert.equal(subRes.json?.ok, true);

  const encrypted = encryptWebPushPayload({ title: 'Uji Push', body: 'Payload terenkripsi RFC 8291' }, { p256dh, auth });
  assert.ok(Buffer.isBuffer(encrypted.body) && encrypted.body.length > 86);
  const vapidHeader = createVapidAuthHeader('https://fcm.googleapis.com/fcm/send/fake-endpoint-bpti');
  assert.ok(vapidHeader.authorization.startsWith('vapid t='));
});

test('Deteksi Login Sesi Ganda Realtime, Pemutusan Sesi Lain (revoke-others), Ekspor PDF/Excel Backend, dan Verifikasi Tautan Eviden', async () => {
  // 1. Login Admin di Tab A dan Unit BPTI di Tab B (dua akun berbeda tidak saling menendang)
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.json.user.name, 'Admin');
  assert.equal(adminLogin.json.user.roleTitle, 'Admin');
  assert.ok(adminLogin.json.user.lastLoginAt);
  const adminToken = adminLogin.json.accessToken;

  const bptiSession1 = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bpti@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bptiSession1.status, 200);
  assert.equal(bptiSession1.json.concurrentSessions.detected, false);
  const bptiToken1 = bptiSession1.json.accessToken;

  // 2. BPTI login kedua kali di sesi/perangkat lain -> langsung terdeteksi sesi ganda secara realtime
  const bptiSession2 = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bpti@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bptiSession2.status, 200);
  assert.equal(bptiSession2.json.concurrentSessions.detected, true);
  assert.ok(bptiSession2.json.concurrentSessions.count >= 2);
  const bptiToken2 = bptiSession2.json.accessToken;

  const meCheck1 = await invokeApi('GET', '/api/v1/auth/me', { token: bptiToken1 });
  assert.equal(meCheck1.status, 200);
  assert.ok(meCheck1.json.activeSessionsCount >= 2);

  // Sesi Admin tetap aktif penuh dan tidak terdampak
  const adminMeCheck = await invokeApi('GET', '/api/v1/auth/me', { token: adminToken });
  assert.equal(adminMeCheck.status, 200);

  // 3. BPTI pada sesi 2 memutus sesi lain (revoke-others) -> bptiToken1 dicabut (401), bptiToken2 & adminToken tetap aktif (200)
  const revokeRes = await invokeApi('POST', '/api/v1/auth/sessions/revoke-others', { token: bptiToken2 });
  assert.equal(revokeRes.status, 200);
  assert.ok(revokeRes.json.revokedCount >= 1);

  const meRevoked = await invokeApi('GET', '/api/v1/auth/me', { token: bptiToken1 });
  assert.equal(meRevoked.status, 401);

  const meStillActive = await invokeApi('GET', '/api/v1/auth/me', { token: bptiToken2 });
  assert.equal(meStillActive.status, 200);
  assert.equal(meStillActive.json.activeSessionsCount, 1);

  // 4. Siapkan form KPI dengan 1 unit APPROVED (PPA) dan 1 unit SUBMITTED (BPTI) untuk menguji Ekspor PDF & Excel Backend
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          activeFormId: 'form_report_2026',
          forms: [
            {
              id: 'form_report_2026',
              period: '2026',
              sections: [
                {
                  id: 'S_A',
                  code: 'A',
                  title: 'PERSPEKTIF KEBERLANJUTAN',
                  totalWeight: 50,
                  items: [
                    {
                      id: 'A_1',
                      no: '1',
                      indikator: 'Mahasiswa Baru Reguler',
                      bobot: 50,
                      targetNum: 100,
                      primaryPic: 'PPA',
                      pics: ['PPA'],
                      picDisplay: 'PPA',
                      calcType: 'single_target',
                      subrows: [{ key: 'ppa_num', label: 'Realisasi Maba' }],
                    },
                  ],
                },
                {
                  id: 'S_C',
                  code: 'C',
                  title: 'PERSPEKTIF PROSES BISNIS INTERNAL',
                  totalWeight: 50,
                  items: [
                    {
                      id: 'C_1',
                      no: '1',
                      indikator: 'Uptime Layanan Sistem Informasi',
                      bobot: 50,
                      targetNum: 100,
                      primaryPic: 'BPTI',
                      pics: ['BPTI'],
                      picDisplay: 'BPTI',
                      calcType: 'single_target',
                      subrows: [{ key: 'bpti_num', label: 'Uptime BPTI' }],
                    },
                  ],
                },
              ],
            },
          ],
          drafts: {},
          submissions: {
            'form_report_2026:ppa@itpln.ac.id': { status: 'APPROVED', values: { ppa_num: '100' }, notes: { A_1: 'Tercapai 100%' } },
            'form_report_2026:bpti@itpln.ac.id': { status: 'SUBMITTED', values: { bpti_num: '75' }, notes: { C_1: 'Masih 75%' } },
          },
          evidence: {
            'form_report_2026:ppa@itpln.ac.id': [
              { id: 'ev_ppa_pdf', indicatorId: 'A_1', kind: 'link', label: 'SK Maba PPA', url: 'https://drive.itpln.ac.id/sk-ppa-2026', status: 'VERIFIED' },
            ],
            'form_report_2026:bpti@itpln.ac.id': [
              { id: 'ev_bpti_pdf', indicatorId: 'C_1', kind: 'link', label: 'Log Uptime BPTI', url: 'https://drive.itpln.ac.id/uptime-bpti-2026', status: 'PENDING' },
            ],
          },
        },
      },
    },
  });

  const pdfAdminRes = await invokeApi('GET', '/api/v1/reports/kpi/pdf?period=2026', { token: adminToken });
  assert.equal(pdfAdminRes.status, 200);
  assert.match(pdfAdminRes.headers['content-type'] || '', /application\/pdf/);
  assert.equal(pdfAdminRes.buffer.subarray(0, 8).toString('ascii'), '%PDF-1.4');
  assert.ok(pdfAdminRes.raw.includes('%%EOF'));
  assert.ok(pdfAdminRes.raw.includes('https://drive.itpln.ac.id/sk-ppa-2026'));

  // SPI mengunduh Excel & PDF: hanya boleh memuat data unit yang sudah APPROVED (PPA), bukan BPTI yang masih SUBMITTED
  const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const spiToken = spiLogin.json.accessToken;

  const excelSpiRes = await invokeApi('GET', '/api/v1/reports/kpi/excel?period=2026', { token: spiToken });
  assert.equal(excelSpiRes.status, 200);
  assert.match(excelSpiRes.headers['content-type'] || '', /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  assert.match(excelSpiRes.headers['content-disposition'] || '', /\.xlsx"/);
  const spiXlsxFiles = unzipXlsxEntries(excelSpiRes.buffer);
  const spiXlsxCombined = [...spiXlsxFiles.values()].join('\n');
  assert.ok(spiXlsxFiles.has('xl/worksheets/sheet1.xml'));
  assert.ok(spiXlsxFiles.has('xl/worksheets/sheet2.xml'));
  assert.ok(spiXlsxCombined.includes('https://drive.itpln.ac.id/sk-ppa-2026'));
  assert.equal(spiXlsxCombined.includes('https://drive.itpln.ac.id/uptime-bpti-2026'), false);

  // 5. Endpoint Verifikasi Tautan & Berkas Eviden (/api/v1/evidence/verify-link)
  const badHttpVerify = await invokeApi('POST', '/api/v1/evidence/verify-link', {
    token: adminToken,
    body: { url: 'http://insecure.example.com/doc.pdf' },
  });
  assert.equal(badHttpVerify.status, 400);
  assert.equal(badHttpVerify.json.valid, false);

  const inlinePdfVerify = await invokeApi('POST', '/api/v1/evidence/verify-link', {
    token: adminToken,
    body: { dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 bukti').toString('base64')}` },
  });
  assert.equal(inlinePdfVerify.status, 200);
  assert.equal(inlinePdfVerify.json.valid, true);

  // 6. Regresi keamanan token logout tidak hidup kembali setelah login berikutnya, CORS X-Tab-Isolated, & confirmedOnly pada ekspor Admin
  const corsCheck = await invokeApi('OPTIONS', '/api/v1/reports/kpi/pdf', {
    headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
  });
  assert.match(corsCheck.headers['access-control-allow-headers'] || '', /X-Tab-Isolated/i);

  const confirmedExcelAdmin = await invokeApi('POST', '/api/v1/reports/kpi/excel', {
    token: adminToken,
    body: { period: '2026', confirmedOnly: true, scopeLabel: 'Final Terkonfirmasi' },
  });
  assert.equal(confirmedExcelAdmin.status, 200);
  assert.match(confirmedExcelAdmin.headers['content-type'] || '', /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  const confirmedXlsxFiles = unzipXlsxEntries(confirmedExcelAdmin.buffer);
  const confirmedXlsxAll = [...confirmedXlsxFiles.values()].join('\n');
  assert.ok(confirmedXlsxAll.includes('https://drive.itpln.ac.id/sk-ppa-2026'));
  assert.equal(confirmedXlsxAll.includes('https://drive.itpln.ac.id/uptime-bpti-2026'), false);
  assert.equal(confirmedXlsxAll.includes("'-"), false);

  const tempLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bag@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const revokedToken = tempLogin.json.accessToken;
  await invokeApi('POST', '/api/v1/auth/logout', { token: revokedToken });
  // Login akun lain tidak boleh menghapus catatan pencabutan token yang belum kedaluwarsa
  await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const useRevokedAfterLogin = await invokeApi('GET', '/api/v1/bootstrap', { token: revokedToken });
  assert.equal(useRevokedAfterLogin.status, 401);

  // 7. Realtime PWA auto-update version metadata pada /api/v1/health dan /api/v1/realtime/digest
  const healthRes = await invokeApi('GET', '/api/v1/health');
  assert.equal(healthRes.status, 200);
  assert.match(healthRes.headers['cache-control'] || '', /no-store/i);
  assert.ok(healthRes.json.appVersion && typeof healthRes.json.appVersion.buildId === 'string' && healthRes.json.appVersion.buildId.length > 0);

  const digestRes = await invokeApi('GET', '/api/v1/realtime/digest', { token: adminToken });
  assert.equal(digestRes.status, 200);
  assert.match(digestRes.headers['cache-control'] || '', /no-store/i);
  assert.equal(digestRes.json.appVersion?.buildId, healthRes.json.appVersion.buildId);
  assert.equal(healthRes.json.database?.integrityOk, true);
  assert.ok(healthRes.json.database?.tables?.users >= 18);

  // 8. Endpoint publik /api/v1/public/meta, diagnostik Admin /api/v1/system/status & checkpoint, dan persistensi lintas restart DB
  const publicMetaRes = await invokeApi('GET', '/api/v1/public/meta');
  assert.equal(publicMetaRes.status, 200);
  assert.equal(publicMetaRes.json.ok, true);
  assert.ok(publicMetaRes.json.accountCount >= 18);
  assert.ok(Array.isArray(publicMetaRes.json.units) && publicMetaRes.json.units.length >= 18);
  assert.equal(publicMetaRes.json.units.some((u) => 'password' in u || 'password_hash' in u), false);
  assert.equal(publicMetaRes.json.database?.ready, true);

  const unauthStatus = await invokeApi('GET', '/api/v1/system/status');
  assert.equal(unauthStatus.status, 401);

  const spiStatus = await invokeApi('GET', '/api/v1/system/status', { token: spiToken });
  assert.equal(spiStatus.status, 403);

  const adminStatus = await invokeApi('GET', '/api/v1/system/status', { token: adminToken });
  assert.equal(adminStatus.status, 200);
  assert.equal(adminStatus.json.ok, true);
  assert.equal(adminStatus.json.database?.integrityOk, true);
  assert.equal(adminStatus.json.auditChain?.valid, true);

  const checkpointRes = await invokeApi('POST', '/api/v1/system/checkpoint', { token: adminToken });
  assert.equal(checkpointRes.status, 200);
  assert.equal(checkpointRes.json.ok, true);
  assert.equal(checkpointRes.json.integrity, 'ok');
  assert.equal(checkpointRes.json.auditChain?.valid, true);
});

test('Fullstack Alpha Readiness: Persistensi SQLite WAL di Disk Lintas Restart Server & Hydrasi /api/v1/public/meta', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-alpha-db-'));
  const diskDbPath = path.join(tmpDir, 'performa_alpha.sqlite');
  try {
    closeDatabase();
    getDatabase(diskDbPath);

    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const persistMarker = `ALPHA_DISK_${Date.now()}`;
    const pushRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_system_config: {
            institutionName: `Institut Teknologi PLN (${persistMarker})`,
            evidenceRequired: true,
            maintenanceMode: false,
            minimumPasswordLength: 8,
          },
        },
      },
    });
    assert.equal(pushRes.status, 200);

    const cp = await invokeApi('POST', '/api/v1/system/checkpoint', { token: adminToken });
    assert.equal(cp.status, 200);
    assert.equal(cp.json.database?.integrityOk, true);

    // Simulasikan restart penuh server Node.js: tutup database dan buka kembali file SQLite yang sama dari disk
    closeDatabase();
    getDatabase(diskDbPath);

    const metaAfterRestart = await invokeApi('GET', '/api/v1/public/meta');
    assert.equal(metaAfterRestart.status, 200);
    assert.equal(metaAfterRestart.json.ok, true);
    assert.ok(metaAfterRestart.json.institutionName.includes(persistMarker));
    assert.ok(metaAfterRestart.json.accountCount >= 18);
    assert.equal(metaAfterRestart.json.activePeriod?.status, 'Active');
    assert.equal(verifyAuditChain().valid, true);
  } finally {
    closeDatabase();
    getDatabase(':memory:');
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Abaikan file lock sementara di Windows
    }
  }
});

test('Keamanan & Penyimpanan Berkas Privat Terstruktur (<periode>/<UNIT>/<INDIKATOR>) + Tautan Klik Langsung PDF/Excel HMAC-SHA256', async () => {
  const prevUploadsDir = process.env.PERFORMA_UPLOADS_DIR;
  const tmpUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-uploads-sec-'));
  process.env.PERFORMA_UPLOADS_DIR = tmpUploadsDir;

  try {
    closeDatabase();
    getDatabase(':memory:');

    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    const ppaLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(ppaLogin.status, 200);
    assert.equal(baktLogin.status, 200);
    assert.equal(spiLogin.status, 200);

    const adminToken = adminLogin.json.accessToken;
    const ppaToken = ppaLogin.json.accessToken;
    const baktToken = baktLogin.json.accessToken;
    const spiToken = spiLogin.json.accessToken;

    // 1. Siapkan formulir KPI aktif untuk periode 2026
    const wfInit = {
      forms: [
        {
          id: 'form_ev_2026',
          period: '2026',
          title: 'KPI ITPLN 2026',
          units: [
            { email: 'ppa@itpln.ac.id', name: 'Unit PPA', picCodes: ['PPA'] },
            { email: 'bakt@itpln.ac.id', name: 'Unit BAKT', picCodes: ['BAKT'] },
          ],
          sections: [
            {
              code: 'A',
              title: 'Perspektif Keuangan & Pasar',
              isPenaltySection: false,
              items: [
                {
                  id: 'A_1a',
                  no: '1a',
                  indikator: 'Jumlah Mahasiswa Baru Terdaftar',
                  primaryPic: 'PPA',
                  pics: ['PPA'],
                  bobot: 10,
                  targetNum: 1000,
                  satuan: 'Mhs',
                  calcType: 'ratio',
                  subrows: [{ key: 'maba_real', label: 'Realisasi Maba' }],
                },
                {
                  id: 'A_1b',
                  no: '1b',
                  indikator: 'Realisasi Pendapatan Usaha',
                  primaryPic: 'BAKT',
                  pics: ['BAKT'],
                  bobot: 10,
                  targetNum: 100,
                  satuan: 'Miliar',
                  calcType: 'ratio',
                  subrows: [{ key: 'rev_real', label: 'Realisasi Pendapatan' }],
                },
              ],
            },
          ],
        },
      ],
      drafts: {},
      submissions: {},
      evidence: {},
    };
    const pushForm = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: { stores: { prp_kpi_distribution_v1: wfInit } },
    });
    assert.equal(pushForm.status, 200);

    // 2. Uji Anti-Spoofing Magic Bytes: HTML/XSS disamarkan sebagai .pdf dan .png HARUS ditolak 400
    const spoofedHtmlPdf = `data:application/pdf;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`;
    const spoofRes = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: {
        dataUrl: spoofedHtmlPdf,
        fileName: 'sk-palsu.pdf',
        period: '2026',
        indicatorId: 'A_1a',
      },
    });
    assert.equal(spoofRes.status, 400);
    assert.match(spoofRes.json.error || '', /magic|sah|bukan dokumen/i);

    // 3. Uji RBAC Unggah: PPA dilarang mengunggah ke indikator milik BAKT (A_1b) atau mengatasnamakan BAKT
    const validPngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
      0xde, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
      0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
      0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      0x42, 0x60, 0x82,
    ]);
    const validPngDataUrl = `data:image/png;base64,${validPngBytes.toString('base64')}`;
    const validPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'ascii');
    const validPdfDataUrl = `data:application/pdf;base64,${validPdfBytes.toString('base64')}`;

    const wrongPicUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: { dataUrl: validPngDataUrl, fileName: 'ilegal.png', period: '2026', indicatorId: 'A_1b' },
    });
    assert.equal(wrongPicUpload.status, 403);

    const impersonateUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: { dataUrl: validPngDataUrl, fileName: 'ilegal.png', period: '2026', indicatorId: 'A_1a', ownerEmail: 'bakt@itpln.ac.id' },
    });
    assert.equal(impersonateUpload.status, 403);

    // 4. Unggah PNG & PDF sah oleh PPA + uji sanitasi anti Path Traversal
    const uploadPng = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: {
        dataUrl: validPngDataUrl,
        fileName: '../../../foto-rapat-maba.png',
        period: '2026',
        indicatorId: 'A_1a',
      },
    });
    assert.equal(uploadPng.status, 201);
    assert.equal(uploadPng.json.ok, true);
    assert.equal(uploadPng.json.file.folderPath, '2026/PPA/A_1a');
    assert.equal(uploadPng.json.file.mimeType, 'image/png');
    assert.match(uploadPng.json.file.fileId, /^evf_[a-f0-9]{32}$/);

    const uploadPdf = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: {
        dataUrl: validPdfDataUrl,
        fileName: 'SK-Maba-2026.pdf',
        period: '2026',
        indicatorId: 'A_1a',
      },
    });
    assert.equal(uploadPdf.status, 201);
    assert.equal(uploadPdf.json.file.folderPath, '2026/PPA/A_1a');
    assert.equal(uploadPdf.json.file.mimeType, 'application/pdf');

    // Verifikasi struktur fisik folder disk <tmpUploadsDir>/2026/PPA/A_1a/<file>
    const expectedDiskDir = path.join(tmpUploadsDir, '2026', 'PPA', 'A_1a');
    assert.equal(fs.existsSync(expectedDiskDir), true);
    const savedFiles = fs.readdirSync(expectedDiskDir);
    assert.equal(savedFiles.length, 2);
    assert.ok(savedFiles.some((f) => f.endsWith('_foto-rapat-maba.png')));
    assert.ok(savedFiles.some((f) => f.endsWith('_sk-maba-2026.pdf')));

    // Uji sanitasi anti path-traversal untuk Admin dengan input jahat
    const traversalUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: adminToken,
      body: {
        dataUrl: validPdfDataUrl,
        fileName: '..\\..\\etc\\passwd.pdf',
        period: '../../escape',
        unitCode: '../root',
        indicatorId: '../../pwn',
      },
    });
    assert.equal(traversalUpload.status, 201);
    assert.equal(traversalUpload.json.file.folderPath.includes('..'), false);
    const resolvedTraversal = path.resolve(tmpUploadsDir, traversalUpload.json.file.folderPath, traversalUpload.json.file.safeName);
    assert.equal(resolvedTraversal.startsWith(tmpUploadsDir + path.sep), true);
    assert.equal(fs.existsSync(resolvedTraversal), true);

    // 5. Uji RBAC Unduh & Anti Pencurian fileId
    const pngFileId = uploadPng.json.file.fileId;
    const pdfFileId = uploadPdf.json.file.fileId;

    const unauthDownload = await invokeApi('GET', `/api/v1/evidence/file/${pngFileId}`);
    assert.equal(unauthDownload.status, 401);

    const crossUnitDownload = await invokeApi('GET', `/api/v1/evidence/file/${pngFileId}`, { token: baktToken });
    assert.equal(crossUnitDownload.status, 403);

    const spiBeforeApprove = await invokeApi('GET', `/api/v1/evidence/file/${pngFileId}`, { token: spiToken });
    assert.equal(spiBeforeApprove.status, 403);

    // BAKT mencoba mencuri fileId milik PPA melalui sync/push -> HARUS ditolak 403
    const hijackPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: baktToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...wfInit,
            evidence: {
              'form_ev_2026:bakt@itpln.ac.id': [
                {
                  id: 'ev_hijack',
                  indicatorId: 'A_1b',
                  kind: 'file',
                  label: 'Curi Berkas PPA',
                  fileId: pngFileId,
                  fileUrl: `/api/v1/evidence/file/${pngFileId}`,
                  fileName: 'curi.png',
                  mimeType: 'image/png',
                },
              ],
            },
          },
        },
      },
    });
    assert.equal(hijackPush.status, 403);

    // Pemilik (PPA) dan Admin boleh mengunduh dengan header keamanan ketat
    const ownDownload = await invokeApi('GET', `/api/v1/evidence/file/${pngFileId}`, { token: ppaToken });
    assert.equal(ownDownload.status, 200);
    assert.equal(ownDownload.headers['content-type'], 'image/png');
    assert.equal(ownDownload.headers['x-content-type-options'], 'nosniff');
    assert.match(ownDownload.headers['content-security-policy'] || '', /script-src 'none'/i);
    assert.match(ownDownload.headers['cache-control'] || '', /no-store/i);
    assert.equal(Buffer.compare(ownDownload.buffer, validPngBytes), 0);

    // 6. Tautkan ketiga jenis bukti (PNG server, PDF server, & tautan Google Drive) + uji auto-migrasi Base64 BAKT, lalu sahkan PPA
    const pushWithEv = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...wfInit,
            submissions: {
              'form_ev_2026:ppa@itpln.ac.id': {
                status: 'APPROVED',
                values: { maba_real: '1050' },
                notes: { A_1a: 'Terlampaui 105%' },
              },
              'form_ev_2026:bakt@itpln.ac.id': {
                status: 'SUBMITTED',
                values: { rev_real: '92' },
                notes: { A_1b: 'Realisasi 92 Miliar' },
              },
            },
            evidence: {
              'form_ev_2026:ppa@itpln.ac.id': [
                {
                  id: 'ev_ppa_img',
                  indicatorId: 'A_1a',
                  kind: 'file',
                  label: 'Foto Rapat Maba',
                  fileId: pngFileId,
                  fileUrl: `/api/v1/evidence/file/${pngFileId}`,
                  folderPath: '2026/PPA/A_1a',
                  fileName: 'foto-rapat-maba.png',
                  mimeType: 'image/png',
                  status: 'VERIFIED',
                },
                {
                  id: 'ev_ppa_pdf',
                  indicatorId: 'A_1a',
                  kind: 'file',
                  label: 'SK Maba 2026',
                  fileId: pdfFileId,
                  fileUrl: `/api/v1/evidence/file/${pdfFileId}`,
                  folderPath: '2026/PPA/A_1a',
                  fileName: 'SK-Maba-2026.pdf',
                  mimeType: 'application/pdf',
                  status: 'VERIFIED',
                },
                {
                  id: 'ev_ppa_drive',
                  indicatorId: 'A_1a',
                  kind: 'link',
                  label: 'Drive Rekap Maba',
                  url: 'https://drive.google.com/file/d/performa-itpln-2026/view',
                  status: 'VERIFIED',
                },
              ],
              'form_ev_2026:bakt@itpln.ac.id': [
                {
                  id: 'ev_bakt_legacy',
                  indicatorId: 'A_1b',
                  kind: 'file',
                  label: 'Laporan Keuangan BAKT Legacy',
                  fileName: 'keuangan-bakt.pdf',
                  mimeType: 'application/pdf',
                  dataUrl: validPdfDataUrl,
                  status: 'PENDING',
                },
              ],
            },
          },
        },
      },
    });
    assert.equal(pushWithEv.status, 200);
    // Pastikan bukti legacy Base64 BAKT otomatis dimigrasi ke folder 2026/BAKT/A_1b
    const migratedBaktEv = pushWithEv.json.stores.prp_kpi_distribution_v1.evidence['form_ev_2026:bakt@itpln.ac.id'][0];
    assert.match(migratedBaktEv.fileId || '', /^evf_/);
    assert.equal(migratedBaktEv.folderPath, '2026/BAKT/A_1b');
    assert.equal(migratedBaktEv.dataUrl, '');
    assert.equal(fs.existsSync(path.join(tmpUploadsDir, '2026', 'BAKT', 'A_1b')), true);

    // SPI kini boleh mengakses berkas PPA karena submission PPA sudah APPROVED, tapi tetap dilarang akses berkas BAKT (SUBMITTED)
    const spiAfterApprove = await invokeApi('GET', `/api/v1/evidence/file/${pngFileId}`, { token: spiToken });
    assert.equal(spiAfterApprove.status, 200);
    const spiDeniedBakt = await invokeApi('GET', `/api/v1/evidence/file/${migratedBaktEv.fileId}`, { token: spiToken });
    assert.equal(spiDeniedBakt.status, 403);

    // Indeks folder terstruktur (/api/v1/evidence/files)
    const filesIndexRes = await invokeApi('GET', '/api/v1/evidence/files?period=2026', { token: adminToken });
    assert.equal(filesIndexRes.status, 200);
    assert.equal(filesIndexRes.json.folderSummary?.['2026']?.PPA, 2);
    assert.equal(filesIndexRes.json.folderSummary?.['2026']?.BAKT, 1);

    // 7. Ekspor PDF & Excel Admin: ketiga bukti (PNG, PDF, & Drive) wajib memiliki tautan klik langsung bertanda tangan HMAC-SHA256!
    const adminPdfRes = await invokeApi('GET', '/api/v1/reports/kpi/pdf?period=2026', {
      token: adminToken,
      headers: { host: 'localhost:8000' },
    });
    assert.equal(adminPdfRes.status, 200);
    assert.equal(adminPdfRes.buffer.subarray(0, 8).toString('ascii'), '%PDF-1.4');
    assert.ok(adminPdfRes.raw.includes('https://drive.google.com/file/d/performa-itpln-2026/view'));

    const pdfPngUriMatch = adminPdfRes.raw.match(new RegExp(`http://localhost:8000(/api/v1/evidence/file/${pngFileId}\\?exp=\\d+&scope=[a-z0-9_-]+&sig=[a-f0-9]{64})`));
    const pdfDocUriMatch = adminPdfRes.raw.match(new RegExp(`http://localhost:8000(/api/v1/evidence/file/${pdfFileId}\\?exp=\\d+&scope=[a-z0-9_-]+&sig=[a-f0-9]{64})`));
    assert.ok(pdfPngUriMatch, 'PDF harus memuat anotasi tautan bertanda tangan HMAC untuk bukti gambar PNG');
    assert.ok(pdfDocUriMatch, 'PDF harus memuat anotasi tautan bertanda tangan HMAC untuk bukti dokumen PDF');

    const adminExcelRes = await invokeApi('GET', '/api/v1/reports/kpi/excel?period=2026', {
      token: adminToken,
      headers: { host: 'localhost:8000' },
    });
    assert.equal(adminExcelRes.status, 200);
    assert.match(adminExcelRes.headers['content-type'] || '', /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
    const adminXlsxFiles = unzipXlsxEntries(adminExcelRes.buffer);
    const adminSheet1 = adminXlsxFiles.get('xl/worksheets/sheet1.xml') || '';
    const adminSheet2 = adminXlsxFiles.get('xl/worksheets/sheet2.xml') || '';
    const adminRelsAll = `${adminXlsxFiles.get('xl/worksheets/_rels/sheet1.xml.rels') || ''}\n${adminXlsxFiles.get('xl/worksheets/_rels/sheet2.xml.rels') || ''}`;
    assert.ok(adminSheet2.includes('Foto Rapat Maba'));
    assert.ok(adminSheet2.includes('SK Maba 2026'));
    assert.ok(adminSheet2.includes('Drive Rekap Maba'));
    assert.ok(adminSheet2.includes('uploads/2026/PPA/A_1a'));
    assert.ok(adminSheet1.includes('<f>SUM('), 'Sheet 1 wajib memuat rumus Excel SUM asli');
    assert.ok(adminRelsAll.includes(pdfPngUriMatch[1].replace(/&/g, '&amp;')));

    // 8. Klik langsung tautan bertanda tangan TANPA Bearer token (simulasi klik dari Adobe Acrobat / Microsoft Excel) -> HARUS 200 OK & biner identik!
    const clickSignedPng = await invokeApi('GET', pdfPngUriMatch[1]);
    assert.equal(clickSignedPng.status, 200);
    assert.equal(clickSignedPng.headers['content-type'], 'image/png');
    assert.equal(Buffer.compare(clickSignedPng.buffer, validPngBytes), 0);

    const clickSignedPdf = await invokeApi('GET', pdfDocUriMatch[1]);
    assert.equal(clickSignedPdf.status, 200);
    assert.equal(clickSignedPdf.headers['content-type'], 'application/pdf');
    assert.equal(Buffer.compare(clickSignedPdf.buffer, validPdfBytes), 0);

    // 9. Anti-Tamper Tautan Bertanda Tangan: ubah 1 karakter sig atau exp -> HARUS 403 Forbidden!
    const forgedSigPath = `${pdfPngUriMatch[1].slice(0, -1)}${pdfPngUriMatch[1].endsWith('a') ? 'b' : 'a'}`;
    const forgedSigRes = await invokeApi('GET', forgedSigPath);
    assert.equal(forgedSigRes.status, 403);

    const expiredPath = pdfPngUriMatch[1].replace(/exp=\d+/, 'exp=1000000000');
    const expiredRes = await invokeApi('GET', expiredPath);
    assert.equal(expiredRes.status, 403);

    // 10. Anti-Tamper Disk SHA-256: ubah 1 byte berkas di disk -> HARUS 409 Conflict!
    const targetPngOnDisk = path.join(expectedDiskDir, uploadPng.json.file.safeName);
    fs.appendFileSync(targetPngOnDisk, Buffer.from('TAMPERED'));
    const tamperedDiskRes = await invokeApi('GET', pdfPngUriMatch[1]);
    assert.equal(tamperedDiskRes.status, 409);

    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevUploadsDir === undefined) {
      delete process.env.PERFORMA_UPLOADS_DIR;
    } else {
      process.env.PERFORMA_UPLOADS_DIR = prevUploadsDir;
    }
    closeDatabase();
    getDatabase(':memory:');
    try {
      fs.rmSync(tmpUploadsDir, { recursive: true, force: true });
    } catch {
      // Abaikan file lock sementara di Windows
    }
  }
});


test('Regresi Putaran 1 & 2 (B1-B8, Temuan 1-6): Multi-unit bukti PNG/PDF/Drive, remap form.id, nol false SECURITY_VIOLATION, persistensi APPROVED/LOCKED, override Admin terlihat unit, validasi rentang server, & GET /api/v1/audit lengkap', async () => {
  const tmpUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-regresi-p1p2-'));
  const prevUploadsDir = process.env.PERFORMA_UPLOADS_DIR;
  process.env.PERFORMA_UPLOADS_DIR = tmpUploadsDir;
  closeDatabase();
  getDatabase(':memory:');

  try {
    // 1. Verifikasi 23 akun (1 Admin + 22 entitas Master PIC) aktif 1-to-1 termasuk 5 akun baru (BKM, BSAR, BPAD, BSDM, Akuntansi)
    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const ppaLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(ppaLogin.status, 200);
    const ppaToken = ppaLogin.json.accessToken;

    const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(baktLogin.status, 200);
    const baktToken = baktLogin.json.accessToken;

    const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(spiLogin.status, 200);
    const spiToken = spiLogin.json.accessToken;

    const bkmLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bkm@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(bkmLogin.status, 200);
    assert.deepEqual(bkmLogin.json.user.picCodes, ['BKM']);

    // 2. Pastikan kanonis prp_kpi_distribution_v1 sudah ter-seed otomatis di server (form_kpi_2026)
    const adminBoot0 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal(adminBoot0.status, 200);
    const canonicalFormId = adminBoot0.json.stores.prp_kpi_distribution_v1?.forms?.[0]?.id;
    assert.equal(canonicalFormId, 'form_kpi_2026');

    // 3. PPA unggah PNG ke server + lampirkan tautan Drive lalu kirim menggunakan form.id lokal yang berbeda (simulasi form.id drift)
    const validPngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000000050001e226059b0000000049454e44ae426082',
      'hex',
    );
    const validPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');

    const ppaUploadPng = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: ppaToken,
      body: {
        period: '2026',
        indicatorId: 'A_1a',
        fileName: 'rekap-pmb-ppa.png',
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${validPngBytes.toString('base64')}`,
      },
    });
    assert.equal(ppaUploadPng.status, 201);
    const ppaPngFileId = ppaUploadPng.json.file.fileId;

    const ppaLocalFormId = 'form_local_drift_ppa';
    const ppaSubmitPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: ppaToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            forms: [{ id: ppaLocalFormId, period: '2026', sections: [] }],
            evidence: {
              [`${ppaLocalFormId}:ppa@itpln.ac.id`]: [
                {
                  id: 'ev_ppa_png',
                  indicatorId: 'A_1a',
                  kind: 'file',
                  label: 'Bukti PNG PMB PPA',
                  fileId: ppaPngFileId,
                  fileName: 'rekap-pmb-ppa.png',
                  mimeType: 'image/png',
                  status: 'PENDING',
                },
                {
                  id: 'ev_ppa_drive',
                  indicatorId: 'A_1a',
                  kind: 'link',
                  label: 'Tautan Drive PMB PPA',
                  url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74PpaPmb26/view',
                  status: 'PENDING',
                },
              ],
            },
            submissions: {
              [`${ppaLocalFormId}:ppa@itpln.ac.id`]: {
                formId: ppaLocalFormId,
                email: 'ppa@itpln.ac.id',
                unit: 'Pusat Pelayanan Akademik (PPA)',
                picCodes: ['PPA'],
                status: 'SUBMITTED',
                values: { a_1a_num: '2000', a_1a_den: '2000' },
                submittedAt: new Date().toISOString(),
              },
            },
          },
        },
      },
    });
    assert.equal(ppaSubmitPush.status, 200, 'Pengiriman PPA wajib sukses 200 meskipun form.id lokal sempat berbeda');

    // 4. BAKT unggah PDF + kirim SETELAH PPA sudah punya fileId server -> WAJIB 200 (tidak boleh 403 SECURITY_VIOLATION!)
    const baktUploadPdf = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: baktToken,
      body: {
        period: '2026',
        indicatorId: 'A_1b',
        fileName: 'laporan-pendapatan-bakt.pdf',
        mimeType: 'application/pdf',
        dataUrl: `data:application/pdf;base64,${validPdfBytes.toString('base64')}`,
      },
    });
    assert.equal(baktUploadPdf.status, 201);
    const baktPdfFileId = baktUploadPdf.json.file.fileId;

    // 4a. Uji validasi rentang ekstrem di server: angka 999999999999 wajib ditolak 400
    const baktBadRange = await invokeApi('POST', '/api/v1/sync/push', {
      token: baktToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            submissions: {
              'form_kpi_2026:bakt@itpln.ac.id': {
                formId: 'form_kpi_2026',
                email: 'bakt@itpln.ac.id',
                status: 'SUBMITTED',
                values: { a_1b_num: '99999999999999', a_1b_den: '100' },
              },
            },
          },
        },
      },
    });
    assert.equal(baktBadRange.status, 400, 'Angka ekstrem di luar batas wajar wajib ditolak server dengan 400');

    // 4b. BAKT kirim nilai valid + PDF bukti + notifikasi pengajuan ke Admin
    const baktSubmitPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: baktToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            evidence: {
              'form_kpi_2026:bakt@itpln.ac.id': [
                {
                  id: 'ev_bakt_pdf',
                  indicatorId: 'A_1b',
                  kind: 'file',
                  label: 'SK Laporan Keuangan BAKT',
                  fileId: baktPdfFileId,
                  fileName: 'laporan-pendapatan-bakt.pdf',
                  mimeType: 'application/pdf',
                  status: 'PENDING',
                },
              ],
            },
            submissions: {
              'form_kpi_2026:bakt@itpln.ac.id': {
                formId: 'form_kpi_2026',
                email: 'bakt@itpln.ac.id',
                unit: 'Biro Akuntansi (BAKT)',
                picCodes: ['BAKT'],
                status: 'SUBMITTED',
                values: { a_1b_num: '85', a_1b_den: '100' },
                submittedAt: new Date().toISOString(),
              },
            },
          },
          prp_notifications_v1: [
            {
              id: 'notif-bakt-submit-valid',
              kind: 'SUBMISSION_STATUS',
              title: 'Pengajuan KPI BAKT',
              message: 'BAKT mengirim data KPI',
              targetType: 'ROLE',
              targetValue: 'superadmin_prp',
              includeSuperadmin: true,
              actorEmail: 'bakt@itpln.ac.id',
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    });
    assert.equal(baktSubmitPush.status, 200, 'Pengiriman BAKT wajib sukses 200 tanpa false SECURITY_VIOLATION');

    // 5. SPI kirim indikator D_6 = 90 + tautan Drive -> WAJIB 200 dan sampai ke antrean Admin
    const spiSubmitPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: spiToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            evidence: {
              'form_kpi_2026:spi@itpln.ac.id': [
                {
                  id: 'ev_spi_drive',
                  indicatorId: 'D_6',
                  kind: 'link',
                  label: 'PKPT SPI 2026',
                  url: 'https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74SpiPkpt2/view',
                  status: 'PENDING',
                },
              ],
            },
            submissions: {
              'form_kpi_2026:spi@itpln.ac.id': {
                formId: 'form_kpi_2026',
                email: 'spi@itpln.ac.id',
                unit: 'Satuan Pengawasan Internal (SPI)',
                picCodes: ['SPI'],
                status: 'SUBMITTED',
                values: { d_6_spi_val: '90' },
                submittedAt: new Date().toISOString(),
              },
            },
          },
        },
      },
    });
    assert.equal(spiSubmitPush.status, 200);

    // 6. Admin cek bootstrap: KETIGA unit (PPA, BAKT, SPI) WAJIB ada sebagai SUBMITTED lengkap dengan semua buktinya
    const adminBoot1 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    const adminWf = adminBoot1.json.stores.prp_kpi_distribution_v1;
    assert.equal(adminWf.submissions['form_kpi_2026:ppa@itpln.ac.id']?.status, 'SUBMITTED');
    assert.equal(adminWf.evidence['form_kpi_2026:ppa@itpln.ac.id']?.length, 2);
    assert.equal(adminWf.submissions['form_kpi_2026:bakt@itpln.ac.id']?.status, 'SUBMITTED');
    assert.equal(adminWf.evidence['form_kpi_2026:bakt@itpln.ac.id']?.length, 1);
    assert.equal(adminWf.submissions['form_kpi_2026:spi@itpln.ac.id']?.status, 'SUBMITTED');

    // 7. Admin menetapkan override untuk BAKT & mengesahkan + mengunci BAKT (LOCKED)
    const adminApproveBakt = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...adminWf,
            adminOverrides: {
              form_kpi_2026: {
                values: { a_1b_num: '92', a_1b_den: '100', a_1a_num: '1999' },
                notes: { A_1b: 'Penyesuaian verifikasi Admin' },
              },
            },
            submissions: {
              ...adminWf.submissions,
              'form_kpi_2026:bakt@itpln.ac.id': {
                ...adminWf.submissions['form_kpi_2026:bakt@itpln.ac.id'],
                status: 'LOCKED',
                reviewedAt: new Date().toISOString(),
              },
            },
          },
        },
      },
    });
    assert.equal(adminApproveBakt.status, 200);

    // 7a. BAKT bootstrap: wajib melihat override Admin untuk indikator miliknya (a_1b_num), tapi TIDAK boleh melihat override PPA (a_1a_num)
    const baktBootAfterOvr = await invokeApi('GET', '/api/v1/bootstrap', { token: baktToken });
    const baktScopedOvr = baktBootAfterOvr.json.stores.prp_kpi_distribution_v1.adminOverrides?.form_kpi_2026?.values || {};
    assert.equal(baktScopedOvr.a_1b_num, '92');
    assert.equal(baktScopedOvr.a_1a_num, undefined);

    // 8. Perlindungan B8 (anti-kehilangan LOCKED/APPROVED): push Admin basi yang kehilangan kunci BAKT TIDAK BOLEH menghapus BAKT LOCKED
    const staleAdminPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            forms: adminWf.forms,
            submissions: {
              'form_kpi_2026:ppa@itpln.ac.id': adminWf.submissions['form_kpi_2026:ppa@itpln.ac.id'],
            },
            evidence: {
              'form_kpi_2026:ppa@itpln.ac.id': adminWf.evidence['form_kpi_2026:ppa@itpln.ac.id'],
            },
            drafts: {},
          },
        },
      },
    });
    assert.equal(staleAdminPush.status, 200);
    const adminBoot2 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal(
      adminBoot2.json.stores.prp_kpi_distribution_v1.submissions['form_kpi_2026:bakt@itpln.ac.id']?.status,
      'LOCKED',
      'Catatan BAKT yang sudah LOCKED tidak boleh terhapus oleh push Admin yang tidak membawa _deletedUnitKeys',
    );

    // 9. Verifikasi GET /api/v1/audit: nol false SECURITY_VIOLATION dari alur sah, loginSummary memuat seluruh 28 akun (1 Admin + 22 Unit/SPI + 5 Pimpinan) dengan lastLoginAt akurat
    const auditAll = await invokeApi('GET', '/api/v1/audit?limit=500', { token: adminToken });
    assert.equal(auditAll.status, 200);
    assert.equal(auditAll.json.ok, true);
    assert.equal(auditAll.json.loginSummary.length, 28);
    const loggedInEmails = new Set(
      auditAll.json.loginSummary.filter((row) => Boolean(row.lastLoginAt)).map((row) => row.email),
    );
    assert.ok(loggedInEmails.has('admin@itpln.ac.id'));
    assert.ok(loggedInEmails.has('ppa@itpln.ac.id'));
    assert.ok(loggedInEmails.has('bakt@itpln.ac.id'));
    assert.ok(loggedInEmails.has('spi@itpln.ac.id'));
    assert.ok(loggedInEmails.has('bkm@itpln.ac.id'));

    const secViolationsBefore = await invokeApi('GET', '/api/v1/audit?action=SECURITY_VIOLATION', { token: adminToken });
    assert.equal(secViolationsBefore.status, 200);
    assert.equal(secViolationsBefore.json.entries.length, 0, 'Alur pengiriman sah PPA, BAKT, & SPI tidak boleh menimbulkan 1 pun SECURITY_VIOLATION');

    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevUploadsDir === undefined) {
      delete process.env.PERFORMA_UPLOADS_DIR;
    } else {
      process.env.PERFORMA_UPLOADS_DIR = prevUploadsDir;
    }
    closeDatabase();
    getDatabase(':memory:');
    try {
      fs.rmSync(tmpUploadsDir, { recursive: true, force: true });
    } catch {
      // Abaikan file lock sementara di Windows
    }
  }
});


test('Regresi Revisi A1-A3, C2, C5, D5: anti-reseed login, persistensi POST /api/v1/users + monogram QAT + lifecycle akun, hapus orphan form.units, & pratinjau SPI tanpa X-Frame-Options: DENY', async () => {
  const { KPI_SECTIONS_CONFIG } = await import('../src/features/kpi/kpiTemplateConfig.js');
  const tmpUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-qa-rev-'));
  const prevUploadsDir = process.env.PERFORMA_UPLOADS_DIR;
  process.env.PERFORMA_UPLOADS_DIR = tmpUploadsDir;
  closeDatabase();
  getDatabase(':memory:');

  const loginToken = async (email, password = 'uji-lokal-saja') => {
    const res = await invokeApi('POST', '/api/v1/auth/login', { body: { email, password } });
    assert.equal(res.status, 200, `Login ${email} gagal: ${JSON.stringify(res.json)}`);
    return res.json.accessToken;
  };

  try {
    const adminToken = await loginToken('admin@itpln.ac.id');
    const bkuToken = await loginToken('bku@itpln.ac.id');
    const bagToken = await loginToken('bag@itpln.ac.id');
    const spiToken = await loginToken('spi@itpln.ac.id');

    // 1. Seed formulir kanonis form_mw9mskoq_d481h (2026) + unggah PDF BKU dengan periode "2025/2026"
    const pdfPayload = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64')}`;
    const bkuUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: bkuToken,
      body: {
        dataUrl: pdfPayload,
        fileName: 'bukti-bku-a5.pdf',
        period: '2025/2026',
        unitCode: 'BKU',
        indicatorId: 'A_5',
      },
    });
    assert.equal(bkuUpload.status, 201);
    const bkuFileId = bkuUpload.json.file.fileId;

    const canonicalFormId = 'form_mw9mskoq_d481h';
    const seedRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            forms: [{
              id: canonicalFormId,
              version: 1,
              period: '2026',
              sections: KPI_SECTIONS_CONFIG,
              units: [
                { email: 'bku@itpln.ac.id', name: 'Biro Keuangan', picCodes: ['BKU'] },
                { email: 'bag@itpln.ac.id', name: 'Biro Anggaran', picCodes: ['BAG'] },
                { email: 'prp.unit@itpln.ac.id', name: 'Unit PRP', picCodes: ['PRP'] },
                { email: 'spi@itpln.ac.id', name: 'SPI', picCodes: ['SPI'] },
              ],
            }],
            submissions: {
              [`${canonicalFormId}:bku@itpln.ac.id`]: {
                formId: canonicalFormId,
                email: 'bku@itpln.ac.id',
                unit: 'Biro Keuangan',
                picCodes: ['BKU'],
                status: 'LOCKED',
                values: { a_5_num: '89', a_5_den: '100' },
                totalScore: 2,
                reviewedAt: new Date().toISOString(),
                history: [{ from: 'APPROVED', status: 'LOCKED', at: new Date().toISOString(), note: 'Kunci final BKU' }],
              },
            },
            evidence: {
              [`${canonicalFormId}:bku@itpln.ac.id`]: [{
                id: 'ev_bku_a5',
                indicatorId: 'A_5',
                kind: 'file',
                label: 'Bukti A.5 BKU',
                fileId: bkuFileId,
                fileUrl: `/api/v1/evidence/file/${bkuFileId}`,
                fileName: 'bukti-bku-a5.pdf',
                mimeType: 'application/pdf',
                status: 'VERIFIED',
              }],
            },
            drafts: {
              [`${canonicalFormId}:bag@itpln.ac.id`]: {
                formId: canonicalFormId,
                email: 'bag@itpln.ac.id',
                values: { d_1_date: '2026-12-01' },
                notes: {},
                updatedAt: new Date().toISOString(),
              },
            },
            adminOverrides: {
              [canonicalFormId]: { formId: canonicalFormId, values: { a_5_num: '89' }, notes: {} },
            },
            revisions: {},
          },
        },
      },
    });
    assert.equal(seedRes.status, 200);

    // 2. A1: Cold-start seed push form_kpi_2026 dari Admin dan push kosong dari BAG/PRP TIDAK BOLEH menghapus BKU LOCKED atau draf BAG
    const coldAdminSeedPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            forms: [{
              id: 'form_kpi_2026',
              version: 1,
              period: '2026',
              sections: KPI_SECTIONS_CONFIG,
              units: [{ email: 'bku@itpln.ac.id', name: 'Biro Keuangan', picCodes: ['BKU'] }],
            }],
            submissions: {},
            evidence: {},
            drafts: {},
          },
        },
      },
    });
    assert.equal(coldAdminSeedPush.status, 200);

    const bagColdEmptyPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: bagToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            forms: [{ id: canonicalFormId, period: '2026', sections: KPI_SECTIONS_CONFIG }],
            submissions: {},
            evidence: {},
            drafts: {},
          },
        },
      },
    });
    assert.equal(bagColdEmptyPush.status, 200);

    // Login berulang sebagai BAG, PRP, SPI, Admin -> BKU wajib tetap LOCKED di form_mw9mskoq_d481h
    await loginToken('bag@itpln.ac.id');
    await loginToken('prp.unit@itpln.ac.id');
    await loginToken('spi@itpln.ac.id');
    const freshAdminToken = await loginToken('admin@itpln.ac.id');
    const adminBootAfterLogins = await invokeApi('GET', '/api/v1/bootstrap', { token: freshAdminToken });
    const persistedWf = adminBootAfterLogins.json.stores.prp_kpi_distribution_v1;
    assert.equal(persistedWf.forms[0].id, canonicalFormId);
    assert.equal(persistedWf.submissions[`${canonicalFormId}:bku@itpln.ac.id`]?.status, 'LOCKED');
    assert.equal(persistedWf.evidence[`${canonicalFormId}:bku@itpln.ac.id`]?.length, 1);
    assert.equal(persistedWf.drafts[`${canonicalFormId}:bag@itpln.ac.id`]?.values?.d_1_date, '2026-12-01');
    assert.equal(persistedWf.adminOverrides?.[canonicalFormId]?.values?.a_5_num, '89');

    // 3. C2: SPI mempratinjau PDF bukti BKU yang sudah LOCKED (periode 2025/2026 vs 2026) -> 200 OK & tanpa X-Frame-Options: DENY
    const spiPreviewRes = await invokeApi('GET', `/api/v1/evidence/file/${bkuFileId}`, { token: spiToken });
    assert.equal(spiPreviewRes.status, 200);
    assert.ok(String(spiPreviewRes.headers['content-type'] || '').includes('application/pdf'));
    assert.notEqual(String(spiPreviewRes.headers['x-frame-options'] || '').toUpperCase(), 'DENY');

    // 4. A2 + D5 + C5: Admin membuat akun qatest@itpln.ac.id (PIC QAT) via POST /api/v1/users -> monogram QAT, login, ganti sandi, nonaktif, aktifkan, hapus & pangkas orphan form.units
    const createQaUser = await invokeApi('POST', '/api/v1/users', {
      token: freshAdminToken,
      body: {
        name: 'Unit QA Test',
        unit: 'Unit Pengujian QA',
        email: 'qatest@itpln.ac.id',
        password: 'QaPassword123!',
        role: 'kpi_only',
        picCodes: ['QAT'],
        status: 'Aktif',
        avatar: 'PIC',
      },
    });
    assert.equal(createQaUser.status, 201);
    assert.equal(createQaUser.json.ok, true);
    assert.equal(createQaUser.json.created, true);
    assert.equal(createQaUser.json.user.avatar, 'QAT', 'D5: Monogram akun baru harus otomatis diturunkan dari kode PIC (QAT), bukan PIC');

    // Tersedia langsung di /api/v1/public/meta (halaman login)
    const metaAfterCreate = await invokeApi('GET', '/api/v1/public/meta');
    assert.equal(metaAfterCreate.status, 200);
    assert.ok(metaAfterCreate.json.units.some((u) => u.email === 'qatest@itpln.ac.id' && u.avatar === 'QAT'));

    // Login berhasil memakai qatest@itpln.ac.id
    const qaToken = await loginToken('qatest@itpln.ac.id', 'QaPassword123!');
    assert.ok(qaToken);

    // Ganti sandi sendiri -> sandi baru berhasil, sandi lama gagal 401
    const changePwRes = await invokeApi('POST', '/api/v1/auth/password', {
      token: qaToken,
      body: { currentPassword: 'QaPassword123!', newPassword: 'QaNewPassword456!' },
    });
    assert.equal(changePwRes.status, 200);
    const oldPwLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest@itpln.ac.id', password: 'QaPassword123!' },
    });
    assert.equal(oldPwLogin.status, 401);
    const newPwLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest@itpln.ac.id', password: 'QaNewPassword456!' },
    });
    assert.equal(newPwLogin.status, 200);

    // Nonaktifkan akun -> login ditolak 401, lalu aktifkan kembali -> login berhasil 200
    const deactivateRes = await invokeApi('POST', '/api/v1/users', {
      token: freshAdminToken,
      body: { email: 'qatest@itpln.ac.id', name: 'Unit QA Test', unit: 'Unit Pengujian QA', role: 'kpi_only', picCodes: ['QAT'], status: 'Nonaktif' },
    });
    assert.equal(deactivateRes.status, 200);
    const blockedLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest@itpln.ac.id', password: 'QaNewPassword456!' },
    });
    assert.equal(blockedLogin.status, 403);

    const reactivateRes = await invokeApi('POST', '/api/v1/users', {
      token: freshAdminToken,
      body: { email: 'qatest@itpln.ac.id', name: 'Unit QA Test', unit: 'Unit Pengujian QA', role: 'kpi_only', picCodes: ['QAT'], status: 'Aktif' },
    });
    assert.equal(reactivateRes.status, 200);
    const restoredLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest@itpln.ac.id', password: 'QaNewPassword456!' },
    });
    assert.equal(restoredLogin.status, 200);

    // Hapus akun qatest@itpln.ac.id -> hilang dari users & terpangkas dari form.units (nol entitas yatim C5)
    const deleteQaRes = await invokeApi('DELETE', '/api/v1/users/qatest@itpln.ac.id', { token: freshAdminToken });
    assert.equal(deleteQaRes.status, 200);
    const adminBootAfterDelete = await invokeApi('GET', '/api/v1/bootstrap', { token: freshAdminToken });
    const unitsAfterDelete = adminBootAfterDelete.json.stores.prp_kpi_distribution_v1.forms[0].units || [];
    assert.equal(unitsAfterDelete.some((u) => u.email === 'qatest@itpln.ac.id'), false, 'C5: Akun QAT terhapus wajib terpangkas dari form.units');
    assert.equal(adminBootAfterDelete.json.users.some((u) => u.email === 'qatest@itpln.ac.id'), false);

    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevUploadsDir === undefined) {
      delete process.env.PERFORMA_UPLOADS_DIR;
    } else {
      process.env.PERFORMA_UPLOADS_DIR = prevUploadsDir;
    }
    closeDatabase();
    getDatabase(':memory:');
    try {
      fs.rmSync(tmpUploadsDir, { recursive: true, force: true });
    } catch {
      // Abaikan file lock sementara di Windows
    }
  }
});

test('Regresi Batch 3 (R1, R3, R9): Persistensi antar-kontainer Serverless via Remote KV Sync (BKU LOCKED, qatest3, reset sandi, berkas eviden & broadcast)', async () => {
  const { default: http } = await import('node:http');
  const { resetRemoteSyncCache } = await import('../backend/src/services/remotePersistence.js');
  const loginToken = async (email, password = 'uji-lokal-saja') => {
    const res = await invokeApi('POST', '/api/v1/auth/login', { body: { email, password } });
    assert.equal(res.status, 200, `Login ${email} gagal: ${JSON.stringify(res.json)}`);
    return res.json.accessToken;
  };
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-container-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-container-b-'));
  const dbPathA = path.join(tmpDirA, 'state_a.sqlite');
  const dbPathB = path.join(tmpDirB, 'state_b.sqlite');
  const uploadsA = path.join(tmpDirA, 'uploads');
  const uploadsB = path.join(tmpDirB, 'uploads');

  const kvMemory = new Map();
  const kvServer = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth !== 'Bearer test-remote-kv-secret') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try {
        const cmd = JSON.parse(raw || '[]');
        const op = String(cmd[0] || '').toUpperCase();
        if (op === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: kvMemory.has(cmd[1]) ? kvMemory.get(cmd[1]) : null }));
          return;
        }
        if (op === 'SET') {
          kvMemory.set(cmd[1], cmd[2]);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: 'OK' }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unsupported op' }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;

  const prevEnv = {
    KV_REST_API_URL: process.env.KV_REST_API_URL,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
    PERFORMA_UPLOADS_DIR: process.env.PERFORMA_UPLOADS_DIR,
  };

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'test-remote-kv-secret';
    process.env.PERFORMA_UPLOADS_DIR = uploadsA;
    resetRemoteSyncCache();

    // === KONTAINER A ===
    closeDatabase();
    getDatabase(dbPathA);

    const adminTokenA = await loginToken('admin@itpln.ac.id', 'uji-lokal-saja');
    assert.ok(adminTokenA);

    // 1. Admin membuat akun qatest3@itpln.ac.id di Kontainer A
    const createQa3 = await invokeApi('POST', '/api/v1/users', {
      token: adminTokenA,
      body: {
        email: 'qatest3@itpln.ac.id',
        password: 'Qa3InitialPassword!',
        name: 'Unit QA Batch 3',
        unit: 'Unit QA Batch 3',
        role: 'kpi_only',
        picCodes: ['QAT3'],
        status: 'Aktif',
      },
    });
    assert.equal(createQa3.status, 201);

    // 2. BKU unggah bukti PNG & kirim pengajuan di Kontainer A, lalu Admin kunci final (LOCKED)
    const bkuTokenA = await loginToken('bku@itpln.ac.id', 'uji-lokal-saja');
    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      'base64',
    );
    const upRes = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: bkuTokenA,
      body: {
        dataUrl: `data:image/png;base64,${validPng.toString('base64')}`,
        fileName: 'bukti-bku-cross-container.png',
        period: '2026',
        indicatorId: 'A_5',
      },
    });
    assert.equal(upRes.status, 201);
    const uploadedFileId = upRes.json.file.fileId;

    const bkuBootA = await invokeApi('GET', '/api/v1/bootstrap', { token: bkuTokenA });
    const wfBku = bkuBootA.json.stores.prp_kpi_distribution_v1;
    const formId = wfBku.forms[0].id;
    const bkuKey = `${formId}:bku@itpln.ac.id`;

    const submitBkuA = await invokeApi('POST', '/api/v1/sync/push', {
      token: bkuTokenA,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...wfBku,
            evidence: {
              [bkuKey]: [{
                id: 'ev-bku-cc-1',
                indicatorId: 'A_5',
                kind: 'file',
                label: 'Bukti Arus Kas BKU',
                fileId: uploadedFileId,
                fileUrl: upRes.json.file.fileUrl,
                fileName: upRes.json.file.fileName,
                mimeType: 'image/png',
                storageMode: 'server-file',
              }],
            },
            submissions: {
              [bkuKey]: {
                formId,
                email: 'bku@itpln.ac.id',
                status: 'SUBMITTED',
                values: { a_5_num: '89', a_5_den: '100' },
                notes: { A_5: 'Terpenuhi 100%' },
                submittedAt: new Date().toISOString(),
              },
            },
          },
        },
      },
    });
    assert.equal(submitBkuA.status, 200);

    const adminBootA = await invokeApi('GET', '/api/v1/bootstrap', { token: adminTokenA });
    const adminWfA = adminBootA.json.stores.prp_kpi_distribution_v1;
    const lockBkuA = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminTokenA,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...adminWfA,
            submissions: {
              ...adminWfA.submissions,
              [bkuKey]: {
                ...adminWfA.submissions[bkuKey],
                status: 'LOCKED',
                reviewedAt: new Date().toISOString(),
                reviewedBy: 'admin@itpln.ac.id',
              },
            },
          },
        },
      },
    });
    assert.equal(lockBkuA.status, 200);

    // 3. Admin kirim broadcast di Kontainer A
    const bcA = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminTokenA,
      body: { title: 'Siaran Lintas Kontainer', message: 'Harus bertahan di Kontainer B', targetType: 'ALL' },
    });
    assert.equal(bcA.status, 201);

    // === SIMULASI PINDAH KE KONTAINER B (Cold-start DB & folder uploads benar-benar kosong!) ===
    closeDatabase();
    resetRemoteSyncCache();
    process.env.PERFORMA_UPLOADS_DIR = uploadsB;
    getDatabase(dbPathB);

    // 4. qatest3 langsung login di Kontainer B -> HARUS 200 OK (bukan USER_NOT_FOUND!)
    const qa3LoginB = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest3@itpln.ac.id', password: 'Qa3InitialPassword!' },
    });
    assert.equal(qa3LoginB.status, 200, 'R3: Akun buatan Admin harus langsung bisa login dari kontainer/sesi berbeda');
    assert.equal(qa3LoginB.json.ok, true);

    // 5. Admin bootstrap di Kontainer B -> BKU tetap LOCKED, 24 akun bertahan, broadcast bertahan!
    const adminTokenB = await loginToken('admin@itpln.ac.id', 'uji-lokal-saja');
    const adminBootB = await invokeApi('GET', '/api/v1/bootstrap', { token: adminTokenB });
    assert.equal(adminBootB.status, 200);
    assert.equal(adminBootB.json.stores.prp_kpi_distribution_v1.submissions[bkuKey]?.status, 'LOCKED', 'R1: Status LOCKED BKU harus bertahan antar-kontainer/sesi');
    assert.ok(adminBootB.json.users.some((u) => u.email === 'qatest3@itpln.ac.id'), 'R3: qatest3 wajib bertahan pada daftar pengguna');
    assert.ok(adminBootB.json.broadcasts.some((b) => b.title === 'Siaran Lintas Kontainer'), 'R1: Broadcast wajib bertahan antar-kontainer');

    // 6. Unduh berkas eviden PNG yang diunggah di Kontainer A dari Kontainer B (folder uploadsB awal kosong!)
    const fileFetchB = await invokeApi('GET', `/api/v1/evidence/file/${uploadedFileId}`, { token: adminTokenB });
    assert.equal(fileFetchB.status, 200, 'Berkas eviden harus dapat dibuka dari kontainer lain melalui remote blob fallback');
    assert.equal(fileFetchB.buffer.equals(validPng), true);

    // 7. Admin reset kata sandi qatest3 di Kontainer B -> login sandi sementara berhasil, sandi lama ditolak
    const resetRes = await invokeApi('POST', '/api/v1/users', {
      token: adminTokenB,
      body: {
        email: 'qatest3@itpln.ac.id',
        name: 'Unit QA Batch 3',
        unit: 'Unit QA Batch 3',
        role: 'kpi_only',
        picCodes: ['QAT3'],
        status: 'Aktif',
        password: 'TempResetPassword789!',
        mustChangePassword: true,
        passwordUpdatedByAdmin: true,
      },
    });
    assert.equal(resetRes.status, 200);

    const oldPwFail = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest3@itpln.ac.id', password: 'Qa3InitialPassword!' },
    });
    assert.equal(oldPwFail.status, 401);
    const tempPwOk = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'qatest3@itpln.ac.id', password: 'TempResetPassword789!' },
    });
    assert.equal(tempPwOk.status, 200);
  } finally {
    if (prevEnv.KV_REST_API_URL === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevEnv.KV_REST_API_URL;
    if (prevEnv.KV_REST_API_TOKEN === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevEnv.KV_REST_API_TOKEN;
    if (prevEnv.PERFORMA_UPLOADS_DIR === undefined) delete process.env.PERFORMA_UPLOADS_DIR;
    else process.env.PERFORMA_UPLOADS_DIR = prevEnv.PERFORMA_UPLOADS_DIR;
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    await new Promise((resolve) => kvServer.close(resolve));
    for (const dir of [tmpDirA, tmpDirB]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Abaikan lock sementara */ }
    }
  }
});

test('Audit Keamanan Anti-Jebol (Batch 3): Zero leak VAPID/Push/Outbox/Notif, blokir ?token= non-SSE, blokir periode arsip/tenggat, blokir .txt & self-demotion', async () => {
  const loginToken = async (email, password = 'uji-lokal-saja') => {
    const res = await invokeApi('POST', '/api/v1/auth/login', { body: { email, password } });
    assert.equal(res.status, 200, `Login ${email} gagal: ${JSON.stringify(res.json)}`);
    return res.json.accessToken;
  };
  closeDatabase();
  getDatabase(':memory:');
  const tmpSecUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-sec-b3-'));
  const prevUploads = process.env.PERFORMA_UPLOADS_DIR;
  process.env.PERFORMA_UPLOADS_DIR = tmpSecUploads;

  try {
    const adminToken = await loginToken('admin@itpln.ac.id', 'uji-lokal-saja');
    const bkuToken = await loginToken('bku@itpln.ac.id', 'uji-lokal-saja');
    const ppaToken = await loginToken('ppa@itpln.ac.id', 'uji-lokal-saja');

    // Paksa pembuatan VAPID key di kv_store
    const vapidRes = await invokeApi('GET', '/api/v1/push/vapid-public-key');
    assert.equal(vapidRes.status, 200);

    // 1. /api/v1/bootstrap TIDAK BOLEH membocorkan prp_vapid_keys_v1 atau prp_web_push_subscriptions_v1
    const unitBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: bkuToken });
    assert.equal(unitBoot.status, 200);
    assert.equal('prp_vapid_keys_v1' in (unitBoot.json.stores || {}), false, 'Kunci privat VAPID tidak boleh bocor ke unit');
    assert.equal('prp_web_push_subscriptions_v1' in (unitBoot.json.stores || {}), false, 'Data push subscription tidak boleh bocor ke unit');
    const adminBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal('prp_vapid_keys_v1' in (adminBoot.json.stores || {}), false, 'Kunci privat VAPID tidak boleh dikirim melalui API bootstrap');

    // 2. Isolasi notifikasi & outbox email lintas unit di /api/v1/bootstrap
    await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_notifications_v1: [{
            id: 'notif-private-ppa-1',
            kind: 'REVISION',
            title: 'Revisi Rahasia PPA',
            message: 'Khusus PPA',
            targetType: 'USER',
            targetValue: 'ppa@itpln.ac.id',
            actorEmail: 'admin@itpln.ac.id',
            createdAt: new Date().toISOString(),
          }],
        },
      },
    });
    const bkuBootAfterNotif = await invokeApi('GET', '/api/v1/bootstrap', { token: bkuToken });
    const bkuNotifs = bkuBootAfterNotif.json.stores?.prp_notifications_v1 || [];
    assert.equal(bkuNotifs.some((n) => n.id === 'notif-private-ppa-1'), false, 'Notifikasi privat PPA tidak boleh terbaca oleh BKU');

    // 3. Query string ?token= WAJIB ditolak (401) pada endpoint REST non-SSE
    const queryTokenAttempt = await invokeApi('GET', `/api/v1/bootstrap?token=${encodeURIComponent(adminToken)}`);
    assert.equal(queryTokenAttempt.status, 401, 'Token di query string wajib ditolak pada endpoint REST non-SSE');

    // 4. /api/v1/health publik TIDAK BOLEH membocorkan path filesystem uploadsDir atau activeSessions
    const healthRes = await invokeApi('GET', '/api/v1/health');
    assert.equal(healthRes.status, 200);
    assert.equal('storage' in healthRes.json, false, '/api/v1/health publik tidak boleh membocorkan uploadsDir');
    assert.equal('rateLimiter' in healthRes.json, false);
    assert.equal('dbFileName' in (healthRes.json.database || {}), false);

    // 5. Non-admin unit dilarang mengirim email ke unit lain via /api/v1/notifications/email (403)
    const crossUnitEmail = await invokeApi('POST', '/api/v1/notifications/email', {
      token: bkuToken,
      body: { toEmails: ['ppa@itpln.ac.id'], subject: 'Spam Lintas Unit', body: 'Tidak boleh lolos' },
    });
    assert.equal(crossUnitEmail.status, 403);

    // 6. Non-admin unit dilarang mengonfirmasi broadcast yang hanya ditujukan ke unit lain (403)
    const ppaBroadcast = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminToken,
      body: { title: 'Instruksi Khusus PPA', message: 'Rahasia PPA', targetType: 'USER', targetValue: 'ppa@itpln.ac.id' },
    });
    assert.equal(ppaBroadcast.status, 201);
    const foreignAck = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(ppaBroadcast.json.broadcast.id)}/ack`, {
      token: bkuToken,
    });
    assert.equal(foreignAck.status, 403, 'Unit lain tidak boleh mengonfirmasi siaran privat unit lain');

    // 7. Unggah berkas .txt palsu ditolak server (400 + SECURITY_VIOLATION)
    const txtUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: bkuToken,
      body: {
        dataUrl: `data:text/plain;base64,${Buffer.from('plain text payload').toString('base64')}`,
        fileName: 'catatan.txt',
        period: '2026',
        indicatorId: 'A_5',
      },
    });
    assert.equal(txtUpload.status, 400);

    // 8. Blokir server-side untuk unggah/tulis pada periode Arsip (2024/2025) & periode tenggat lampau
    const archivedUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: bkuToken,
      body: {
        dataUrl: `data:image/png;base64,${Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=', 'base64').toString('base64')}`,
        fileName: 'bypass-arsip.png',
        period: '2024/2025',
        indicatorId: 'A_5',
      },
    });
    assert.equal(archivedUpload.status, 403, 'Server wajib memblokir unggahan unit ke periode Arsip 2024/2025');

    // 9. Admin dilarang menurunkan peran/menonaktifkan dirinya sendiri lewat API
    const selfDemote = await invokeApi('POST', '/api/v1/users', {
      token: adminToken,
      body: { email: 'admin@itpln.ac.id', name: 'Admin', role: 'kpi_only', status: 'Nonaktif', picCodes: ['BKU'] },
    });
    assert.equal(selfDemote.status, 400);

    // 10. Cek bahwa PPA tetap bisa membaca notifikasi miliknya sendiri
    const ppaBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: ppaToken });
    assert.ok((ppaBoot.json.stores?.prp_notifications_v1 || []).some((n) => n.id === 'notif-private-ppa-1'));

    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevUploads === undefined) delete process.env.PERFORMA_UPLOADS_DIR;
    else process.env.PERFORMA_UPLOADS_DIR = prevUploads;
    closeDatabase();
    getDatabase(':memory:');
    try { fs.rmSync(tmpSecUploads, { recursive: true, force: true }); } catch { /* Abaikan lock sementara */ }
  }
});

test('Regresi Batch 4 (#1 Kritis, #3 SPI, #4-#6 .xlsx/Konteks/Skor 102, #9 Sesi Ganda Basi)', async () => {
  const http = await import('node:http');
  const { resetRemoteSyncCache } = await import('../backend/src/services/remotePersistence.js');
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b4-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b4-b-'));
  const dbPathA = path.join(tmpDirA, 'performa_a.sqlite');
  const dbPathB = path.join(tmpDirB, 'performa_b.sqlite');

  // Mock Upstash Redis ketat mendukung SET NX PX, SET EX, GET, DEL, EVAL + injeksi kegagalan flush
  const kvStore = new Map();
  let failStateSet = false;
  let lockAcquireCount = 0;

  const isExpired = (entry) => entry && entry.expAt > 0 && Date.now() > entry.expAt;
  const kvGet = (k) => {
    const e = kvStore.get(k);
    if (!e || isExpired(e)) {
      kvStore.delete(k);
      return null;
    }
    return e.val;
  };

  const kvServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try {
        const cmd = JSON.parse(raw || '[]');
        const op = String(cmd[0] || '').toUpperCase();
        if (op === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: kvGet(cmd[1]) }));
          return;
        }
        if (op === 'DEL') {
          const existed = kvStore.delete(cmd[1]) ? 1 : 0;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: existed }));
          return;
        }
        if (op === 'EVAL') {
          const key = cmd[3];
          const expected = cmd[4];
          const cur = kvGet(key);
          const deleted = cur === expected && kvStore.delete(key) ? 1 : 0;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: deleted }));
          return;
        }
        if (op === 'SET') {
          const key = cmd[1];
          const val = cmd[2];
          if (failStateSet && key.includes('state_snapshot')) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Simulated Redis write outage' }));
            return;
          }
          const flags = cmd.slice(3).map((x) => String(x).toUpperCase());
          const hasNx = flags.includes('NX');
          if (hasNx && kvGet(key) !== null) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ result: null }));
            return;
          }
          let expAt = 0;
          const pxIdx = flags.indexOf('PX');
          const exIdx = flags.indexOf('EX');
          if (pxIdx >= 0) expAt = Date.now() + Number(cmd[3 + pxIdx + 1] || 0);
          else if (exIdx >= 0) expAt = Date.now() + Number(cmd[3 + exIdx + 1] || 0) * 1000;
          if (hasNx && key.includes('write_lock')) lockAcquireCount += 1;
          kvStore.set(key, { val, expAt });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: 'OK' }));
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unsupported ${op}` }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;
  const prevEnv = {
    KV_REST_API_URL: process.env.KV_REST_API_URL,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  };

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'b4-test-secret';
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(dbPathA);

    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(baktLogin.status, 200);
    assert.equal(spiLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;
    const baktToken = baktLogin.json.accessToken;
    const spiToken = spiLogin.json.accessToken;

    // 1. Cek #6 konsistensi istilah "Belum Mengirim" (bukan "Draft Unit") untuk unit kosong di ekspor .xlsx & .pdf
    const bagLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bag@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(bagLogin.status, 200);
    const emptyUnitXlsx = await invokeApi('GET', '/api/v1/reports/kpi/excel?period=2026', { token: bagLogin.json.accessToken });
    assert.equal(emptyUnitXlsx.status, 200);
    const emptyUnitEntries = unzipXlsxEntries(emptyUnitXlsx.buffer);
    const emptySheet1 = emptyUnitEntries.get('xl/worksheets/sheet1.xml') || '';
    assert.ok(emptySheet1.includes('Belum Mengirim'), 'Ekspor unit kosong harus menulis "Belum Mengirim"');
    assert.equal(emptySheet1.includes('Draft Unit'), false, 'Istilah "Draft Unit" tidak boleh muncul saat unit belum mengisi');

    // 2. Uji #1 KRITIS: Kunci Final bersamaan dengan POST /api/v1/notifications/email di bawah Redis write lock -> ZERO lost update!
    const adminBoot0 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    const baseWf = adminBoot0.json.stores.prp_kpi_distribution_v1;
    const form0 = baseWf.forms[0];
    // Tambah 1 indikator uji bobot 2 (total bobot positif menjadi 102 untuk menguji #5 & #6!)
    const extraItem = {
      id: 'A_UJI_B4',
      no: '99',
      indikator: 'Indikator Uji Batch 4 (Bobot 2)',
      primaryPic: 'BAKT',
      pics: ['BAKT'],
      picDisplay: 'BAKT',
      bobot: 2,
      bobotDisplay: '2',
      targetNum: 10,
      targetDisplay: '10',
      satuan: 'Dokumen',
      calcType: 'single_target',
      subrows: [{ key: 'b4_uji_real', label: 'Realisasi Uji B4' }],
    };
    const sectionsWith102 = form0.sections.map((sec) =>
      sec.code === 'A' ? { ...sec, totalWeight: (Number(sec.totalWeight) || 0) + 2, items: [...(sec.items || []), extraItem] } : sec,
    );
    const baktKey = `${form0.id}:bakt@itpln.ac.id`;
    const wfLocked = {
      ...baseWf,
      forms: [{ ...form0, renbangExplicitlyLocked: false, sections: sectionsWith102 }],
      submissions: {
        ...(baseWf.submissions || {}),
        [baktKey]: {
          formId: form0.id,
          email: 'bakt@itpln.ac.id',
          unit: 'Biro Akuntansi (BAKT)',
          picCodes: ['BAKT'],
          status: 'LOCKED',
          values: { b4_uji_real: '10' },
          notes: { A_UJI_B4: 'Tercapai 100% uji Batch 4' },
          submittedAt: new Date().toISOString(),
          reviewedAt: new Date().toISOString(),
          reviewedBy: 'admin@itpln.ac.id',
        },
      },
    };

    const [lockPushRes, emailPushRes] = await Promise.all([
      invokeApi('POST', '/api/v1/sync/push', {
        token: adminToken,
        body: { stores: { prp_kpi_distribution_v1: wfLocked } },
      }),
      invokeApi('POST', '/api/v1/notifications/email', {
        token: adminToken,
        body: {
          id: 'mail-lock-b4',
          toEmails: ['bakt@itpln.ac.id'],
          subject: '[PORTAL KPI ITPLN] Status Evaluasi KPI Unit BAKT: Dikunci Permanen (Locked)',
          body: 'Unit BAKT dikunci final.',
        },
      }),
    ]);
    assert.equal(lockPushRes.status, 200);
    assert.equal(emailPushRes.status, 200);
    assert.ok(lockAcquireCount >= 2, 'Setiap mutasi harus memperoleh Redis distributed write lock');

    // Simulasi gangguan tulis Redis -> server WAJIB menolak 503 (TIDAK boleh mengembalikan 200 OK semu!)
    failStateSet = true;
    const failedLockRes = await invokeApi('POST', '/api/v1/notifications/email', {
      token: adminToken,
      body: { toEmails: ['bakt@itpln.ac.id'], subject: 'Harus gagal 503', body: 'Redis sedang down' },
    });
    assert.equal(failedLockRes.status, 503, 'Kegagalan flush Redis wajib mengembalikan 503 bukan 200 OK semu');
    assert.equal(failedLockRes.json.ok, false);
    failStateSet = false;

    // 3. Pindah ke Kontainer B (fresh SQLite) -> pastikan LOCKED + KPI_WORKFLOW_PRP + EMAIL_AUDIT_DISPATCH SEMUA bertahan!
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(dbPathB);

    const adminBootB = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal(adminBootB.status, 200);
    assert.equal(adminBootB.json.stores.prp_kpi_distribution_v1.submissions[baktKey]?.status, 'LOCKED');
    const auditActionsB = (adminBootB.json.audit || []).map((e) => e.action);
    assert.ok(auditActionsB.includes('KPI_WORKFLOW_PRP'), 'Audit KPI_WORKFLOW_PRP untuk Kunci Final wajib bertahan');
    assert.ok(auditActionsB.includes('EMAIL_AUDIT_DISPATCH'), 'Audit EMAIL_AUDIT_DISPATCH wajib bertahan');

    // 4. Uji #3: SPI menandai Status Pemeriksaan SPI via POST /api/v1/spi/inspection
    // - Non-SPI (Admin & BAKT) ditolak 403
    const adminTrySpi = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: adminToken,
      body: { formId: form0.id, period: '2026', indicatorId: 'A_UJI_B4', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(adminTrySpi.status, 403);
    const baktTrySpi = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: baktToken,
      body: { formId: form0.id, period: '2026', indicatorId: 'A_UJI_B4', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(baktTrySpi.status, 403);

    // - SPI menandai indikator yang BELUM disahkan Admin -> ditolak 403
    const spiUnapproved = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiToken,
      body: { formId: form0.id, period: '2026', indicatorId: 'A_1a', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(spiUnapproved.status, 403);

    // - SPI menandai indikator A_UJI_B4 yang sudah LOCKED (dikunci final) -> ditolak 403 (Batch 7 #1)
    const spiOnLocked = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiToken,
      body: {
        formId: form0.id,
        period: '2026',
        indicatorId: 'A_UJI_B4',
        verificationStatus: 'SESUAI_BUKTI',
        auditNote: 'Harus ditolak karena LOCKED',
      },
    });
    assert.equal(spiOnLocked.status, 403, 'Indikator berstatus LOCKED tidak boleh diubah status pemeriksaan SPI-nya');

    // - Buka kunci sementara ke APPROVED -> SPI menandai SESUAI_BUKTI + catatan -> 200 OK, lalu kunci ulang LOCKED
    const wfApproveForSpi = {
      ...wfLocked,
      submissions: {
        ...wfLocked.submissions,
        [baktKey]: { ...wfLocked.submissions[baktKey], status: 'APPROVED', reviewedAt: new Date().toISOString() },
      },
    };
    const unlockPushRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: { stores: { prp_kpi_distribution_v1: wfApproveForSpi } },
    });
    assert.equal(unlockPushRes.status, 200);

    const spiInspectOk = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiToken,
      body: {
        formId: form0.id,
        period: '2026',
        indicatorId: 'A_UJI_B4',
        verificationStatus: 'SESUAI_BUKTI',
        auditNote: 'Dokumen uji terverifikasi lengkap oleh SPI',
      },
    });
    assert.equal(spiInspectOk.status, 200);
    assert.equal(spiInspectOk.json.record.items.A_UJI_B4.verificationStatus, 'SESUAI_BUKTI');

    const relockPushRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            ...wfApproveForSpi,
            submissions: {
              ...wfApproveForSpi.submissions,
              [baktKey]: { ...wfApproveForSpi.submissions[baktKey], status: 'LOCKED', reviewedAt: new Date().toISOString() },
            },
          },
        },
      },
    });
    assert.equal(relockPushRes.status, 200);

    // - Endpoint legacy POST /api/v1/spi/audit tetap 403 Read-Only
    const legacySpiAudit = await invokeApi('POST', '/api/v1/spi/audit', {
      token: spiToken,
      body: { formId: form0.id, items: { A_UJI_B4: { verificationStatus: 'TEMUAN_AUDIT' } } },
    });
    assert.equal(legacySpiAudit.status, 403);

    // 5. Uji #4, #5, #6: Ekspor .xlsx & .pdf SPI membawa konteks lengkap (102 poin, indikator terisi, rumus SUM, & Sesuai Bukti!)
    const spiXlsxRes = await invokeApi('GET', '/api/v1/reports/kpi/excel?period=2026', { token: spiToken });
    assert.equal(spiXlsxRes.status, 200);
    assert.match(spiXlsxRes.headers['content-type'] || '', /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
    const spiXlsxMap = unzipXlsxEntries(spiXlsxRes.buffer);
    const spiSheet1 = spiXlsxMap.get('xl/worksheets/sheet1.xml') || '';
    assert.ok(spiSheet1.includes('/ 102 Poin'), 'Ekspor .xlsx wajib mencantumkan skor maksimum dinamis 102 Poin');
    assert.ok(spiSheet1.includes('Indikator Terisi: 1/'), 'Ekspor .xlsx wajib mencantumkan jumlah indikator terisi');
    assert.ok(spiSheet1.includes('Sesuai Bukti'), 'Status Pemeriksaan SPI yang diperbarui harus tercetak pada .xlsx');
    assert.ok(spiSheet1.includes('<f>SUMIF(') && spiSheet1.includes('<f>SUM('), 'Sheet 1 wajib memiliki rumus Excel asli');

    const spiPdfRes = await invokeApi('GET', '/api/v1/reports/kpi/pdf?period=2026', { token: spiToken });
    assert.equal(spiPdfRes.status, 200);
    assert.ok(spiPdfRes.raw.includes('/ 102 Poin'), 'Ekspor PDF wajib mencantumkan skor maksimum dinamis 102 Poin');
    assert.ok(spiPdfRes.raw.includes('Indikator Terisi: 1/'), 'Ekspor PDF wajib mencantumkan jumlah indikator terisi');
    assert.ok(spiPdfRes.raw.includes('SPI: Sesuai Bukti'), 'Status Pemeriksaan SPI harus tercetak pada PDF');

    // 6. Uji #9: Peringatan sesi ganda basi hilang setelah sesi lama melewati TTL (75 dtk), sementara sesi aktif dengan heartbeat tetap terdeteksi
    const hbRes = await invokeApi('POST', '/api/v1/auth/sessions/heartbeat', { token: spiToken });
    assert.equal(hbRes.status, 200);

    // Simulasikan sesi 1 SPI sudah basi (last_seen_at 5 menit lalu & heartbeat Redis sudah habis)
    const dbB = getDatabase();
    const fiveMinAgo = Math.floor(Date.now() / 1000) - 300;
    dbB.prepare("UPDATE sessions SET last_seen_at = ? WHERE email = 'spi@itpln.ac.id'").run(fiveMinAgo);
    for (const key of [...kvStore.keys()]) {
      if (key.includes('sess_hb')) kvStore.delete(key);
    }
    const { flushDatabaseToRemote } = await import('../backend/src/services/remotePersistence.js');
    await flushDatabaseToRemote(dbB);

    const spiSession2Login = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(spiSession2Login.status, 200);
    assert.equal(
      spiSession2Login.json.concurrentSessions?.detected,
      false,
      'Sesi 1 yang sudah ditutup & melewati TTL tidak boleh memicu peringatan sesi ganda basi pada Sesi 2',
    );

    // Sementara login Sesi 3 secara bersamaan (Sesi 2 baru saja aktif < 75 dtk) WAJIB mendeteksi sesi ganda!
    const spiSession3Login = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(spiSession3Login.status, 200);
    assert.equal(
      spiSession3Login.json.concurrentSessions?.detected,
      true,
      'Dua sesi aktif bersamaan (< 75 dtk) tetap harus memicu deteksi sesi ganda realtime',
    );

    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevEnv.KV_REST_API_URL === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevEnv.KV_REST_API_URL;
    if (prevEnv.KV_REST_API_TOKEN === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevEnv.KV_REST_API_TOKEN;
    resetRemoteSyncCache();
    kvServer.close();
    closeDatabase();
    getDatabase(':memory:');
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* Abaikan lock Windows */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* Abaikan lock Windows */ }
  }
});

test('Regresi Batch 5 (#2 sleep/logout sesi ganda, #3 anti duplikasi submit, #7/#9e maintenance & nonaktif, #9d akun baru, #9f nama institusi, #9g audit autosave, #9h dedup periode)', async () => {
  closeDatabase();
  getDatabase(':memory:');

  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(baktLogin.status, 200);
  const baktToken = baktLogin.json.accessToken;

  // Seed 3 duplikat PERIOD_STATUS warisan + 1 notifikasi global ALL lama sebelum QA5 dibuat
  const oldIso = new Date(Date.now() - 120000).toISOString();
  const seedNotifPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_notifications_v1: [
          { id: 'dup-per-1', kind: 'PERIOD_STATUS', title: 'Pembaruan Status & Tenggat Periode Evaluasi', message: 'Toggle 1', targetType: 'ALL', actorEmail: 'admin@itpln.ac.id', createdAt: oldIso, readBy: [] },
          { id: 'dup-per-2', kind: 'PERIOD_STATUS', title: 'Pembaruan Status & Tenggat Periode Evaluasi', message: 'Toggle 2', targetType: 'ALL', actorEmail: 'admin@itpln.ac.id', createdAt: oldIso, readBy: [] },
          { id: 'dup-per-3', kind: 'PERIOD_STATUS', title: 'Pembaruan Status & Tenggat Periode Evaluasi', message: 'Toggle 3', targetType: 'ALL', actorEmail: 'admin@itpln.ac.id', createdAt: oldIso, readBy: [] },
        ],
      },
    },
  });
  assert.equal(seedNotifPush.status, 200);
  const dedupedPeriodNotifs = (seedNotifPush.json.stores.prp_notifications_v1 || []).filter((n) => n.kind === 'PERIOD_STATUS');
  assert.equal(dedupedPeriodNotifs.length, 1, '#9h: Tiga entri PERIOD_STATUS identik dalam 60 detik wajib terdeduplikasi menjadi 1');

  // #9d: Buat akun baru QA5 -> login & bootstrap tidak boleh mewarisi backlog notifikasi global lama
  const createQa5 = await invokeApi('POST', '/api/v1/users', {
    token: adminToken,
    body: {
      user: {
        email: 'qa5@itpln.ac.id',
        name: 'Pengguna Baru QA5',
        unit: 'Unit Uji QA5',
        role: 'kpi_only',
        picCodes: ['BAKT'],
        status: 'Aktif',
        password: 'PasswordQA5!123',
      },
    },
  });
  assert.equal(createQa5.status, 201);
  assert.ok(createQa5.json.user.createdAt, '#9d: Pengguna baru wajib menyimpan createdAt');

  const qa5Login = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'qa5@itpln.ac.id', password: 'PasswordQA5!123' },
  });
  assert.equal(qa5Login.status, 200);
  const qa5Boot = await invokeApi('GET', '/api/v1/bootstrap', { token: qa5Login.json.accessToken });
  assert.equal(qa5Boot.status, 200);
  assert.equal(
    (qa5Boot.json.stores.prp_notifications_v1 || []).length,
    0,
    '#9d: Akun baru QA5 tidak boleh mewarisi notifikasi global sebelum akun dibuat',
  );

  // #2: Tab close beacon (/api/v1/auth/sessions/sleep) segera membersihkan sesi dari hitungan sesi ganda tanpa mencabut JWT
  const sleepRes = await invokeApi('POST', '/api/v1/auth/sessions/sleep', { token: qa5Login.json.accessToken });
  assert.equal(sleepRes.status, 200);
  const qa5Login2 = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'qa5@itpln.ac.id', password: 'PasswordQA5!123' },
  });
  assert.equal(qa5Login2.status, 200);
  assert.equal(qa5Login2.json.concurrentSessions?.detected, false, '#2: Tab lama yang sudah ditutup (sleep) tidak boleh memicu banner 2 SESI AKTIF');
  assert.equal(qa5Login2.json.concurrentSessions?.count, 1);

  // JWT sesi 1 tetap valid jika ternyata F5 reload (bukan dicabut permanen)
  const qa5ReloadMe = await invokeApi('GET', '/api/v1/auth/me', { token: qa5Login.json.accessToken });
  assert.equal(qa5ReloadMe.status, 200);

  // #2: Logout menghapus sesi dari /api/v1/auth/sessions secara instan
  const qa5Logout1 = await invokeApi('POST', '/api/v1/auth/logout', { token: qa5Login.json.accessToken });
  assert.equal(qa5Logout1.status, 200);
  const qa5SessionsAfterLogout = await invokeApi('GET', '/api/v1/auth/sessions', { token: qa5Login2.json.accessToken });
  assert.equal(qa5SessionsAfterLogout.status, 200);
  assert.equal(qa5SessionsAfterLogout.json.count, 1, '#2: Setelah logout sesi 1, sisa sesi aktif harus tepat 1');

  // #9e: Nonaktifkan QA5 -> pesan login harus menyebut Administrator Sistem (bukan Administrator PRP) tanpa remainingAttempts
  await invokeApi('POST', '/api/v1/users', {
    token: adminToken,
    body: { user: { ...createQa5.json.user, status: 'Nonaktif' } },
  });
  const disabledLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'qa5@itpln.ac.id', password: 'PasswordQA5!123' },
  });
  assert.equal(disabledLogin.status, 403);
  assert.doesNotMatch(disabledLogin.json.error, /Administrator PRP/i);
  assert.match(disabledLogin.json.error, /Administrator Sistem/i);
  assert.equal(disabledLogin.json.remainingAttempts, undefined);

  // #7 & #9f: Aktifkan maintenance & ubah nama institusi -> login SPI wajib ditolak 503 eksplisit & public/meta mencerminkan nama baru
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_system_config: {
          institutionName: 'ITPLN Energi Nusantara',
          maintenanceMode: true,
          maintenanceMessage: 'Pembaruan sistem terjadwal.',
        },
      },
    },
  });
  const pubMeta = await invokeApi('GET', '/api/v1/public/meta');
  assert.equal(pubMeta.status, 200);
  assert.equal(pubMeta.json.institutionName, 'ITPLN Energi Nusantara');
  assert.equal(pubMeta.json.maintenanceMode, true);

  const spiMaintLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(spiMaintLogin.status, 503);
  assert.equal(spiMaintLogin.json.maintenanceMode, true);
  assert.match(spiMaintLogin.json.error, /Mode Pemeliharaan/i);

  // Batch 16 (#6): Sesi non-Admin yang sudah login sebelum maintenance WAJIB langsung diblokir 503 MAINTENANCE_MODE & dicabut
  const baktDigestDuringMaint = await invokeApi('GET', '/api/v1/realtime/digest', { token: baktToken });
  assert.equal(baktDigestDuringMaint.status, 503);
  assert.equal(baktDigestDuringMaint.json.code, 'MAINTENANCE_MODE');

  // Matikan maintenance untuk uji #3 dan #9g
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_system_config: {
          institutionName: 'ITPLN Energi Nusantara',
          maintenanceMode: false,
          maintenanceMessage: '',
        },
      },
    },
  });

  // Token BAKT pra-maintenance wajib tetap tidak berlaku (401) setelah maintenance dimatikan; wajib login ulang
  const baktOldTokenCheck = await invokeApi('GET', '/api/v1/auth/me', { token: baktToken });
  assert.equal(baktOldTokenCheck.status, 401);
  const baktRelogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(baktRelogin.status, 200);
  const freshBaktToken = baktRelogin.json.accessToken;

  // #9g: Autosave draf murni unit TIDAK boleh menulis KPI_UNIT_SYNC ke audit_logs
  const { listAuditLogs } = await import('../backend/src/services/database.js');
  const bootBakt = await invokeApi('GET', '/api/v1/bootstrap', { token: freshBaktToken });
  const activeWf = bootBakt.json.stores.prp_kpi_distribution_v1;
  const formId = activeWf.forms[0].id;
  const baktItem = (activeWf.forms[0].sections || [])
    .flatMap((s) => s.items || [])
    .find((it) => (it.pics || []).includes('BAKT') && Array.isArray(it.subrows) && it.subrows.length > 0);
  const baktSubKey = baktItem.subrows[0].key;
  const baktKey = `${formId}:bakt@itpln.ac.id`;
  const auditsBeforeDraft = listAuditLogs(200).filter((a) => a.action === 'KPI_UNIT_SYNC').length;
  const draftPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: freshBaktToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...activeWf,
          drafts: {
            [baktKey]: { formId, email: 'bakt@itpln.ac.id', values: { [baktSubKey]: '80' }, notes: {}, updatedAt: new Date().toISOString() },
          },
        },
      },
    },
  });
  assert.equal(draftPush.status, 200);
  const auditsAfterDraft = listAuditLogs(200).filter((a) => a.action === 'KPI_UNIT_SYNC').length;
  assert.equal(auditsAfterDraft, auditsBeforeDraft, '#9g: Autosave draf unit tidak boleh menambah entri KPI_UNIT_SYNC');

  // #3: Submit unit mengirim prp_kpi_distribution_v1 + prp_notifications_v1 bersamaan -> wajib menghasilkan TEPAT 1 notifikasi ke Admin
  const nowSubmitIso = new Date().toISOString();
  const submitPush = await invokeApi('POST', '/api/v1/sync/push', {
    token: freshBaktToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...activeWf,
          submissions: {
            [baktKey]: {
              formId,
              email: 'bakt@itpln.ac.id',
              unit: 'Biro Akuntansi (BAKT)',
              picCodes: ['BAKT'],
              status: 'SUBMITTED',
              values: { [baktSubKey]: '100' },
              notes: {},
              submittedAt: nowSubmitIso,
            },
          },
        },
        prp_notifications_v1: [
          {
            id: `notif-bakt-submit-${Date.now()}`,
            kind: 'SUBMISSION_STATUS',
            priority: 'HIGH',
            title: 'Pengajuan KPI Masuk: Biro Akuntansi (BAKT)',
            message: 'BAKT mengirimkan pengajuan KPI.',
            targetType: 'ROLE',
            targetValue: 'superadmin_prp',
            includeSuperadmin: true,
            actorEmail: 'bakt@itpln.ac.id',
            createdAt: nowSubmitIso,
            readBy: ['bakt@itpln.ac.id'],
          },
        ],
      },
    },
  });
  assert.equal(submitPush.status, 200);
  const auditsAfterSubmit = listAuditLogs(200).filter((a) => a.action === 'KPI_UNIT_SYNC').length;
  assert.equal(auditsAfterSubmit, auditsBeforeDraft + 1, '#9g: Submit bermakna tetap tercatat di KPI_UNIT_SYNC');

  const adminBootAfterSubmit = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
  const submitNotifs = (adminBootAfterSubmit.json.stores.prp_notifications_v1 || []).filter(
    (n) => String(n.actorEmail || '').toLowerCase() === 'bakt@itpln.ac.id' && /^Pengajuan KPI/i.test(String(n.title || '')),
  );
  assert.equal(submitNotifs.length, 1, '#3: Setiap submit PIC wajib menghasilkan tepat 1 notifikasi untuk Admin (nol duplikasi)');
});

test('Regresi Batch 6 (#1 periode aktif, #2 sesi & revoke-others, #3 audit WIB satu hari, #4 maintenance 503, #6 catatan SPI, #7 notif submit ulang, #12f hapus draf yatim, #13 arsip ZIP eviden)', async () => {
  const { getDatabase, writeKvStore } = await import('../backend/src/services/database.js');
  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.1',
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  // #1: Aktivasi periode baru (prp_periods) wajib otomatis mendistribusikan formulir KPI aktif untuk sisi PIC
  const activatePeriodRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_periods: [
          {
            id: '2026',
            label: 'Tahun Akademik 2025/2026',
            start: '2025-08-01',
            end: '2026-12-31',
            status: 'Archived',
            inputOpen: false,
          },
          {
            id: 'PER-QA6',
            label: 'Periode Uji QA Batch 6',
            start: '2026-01-01',
            end: '2026-12-31',
            status: 'Active',
            inputOpen: true,
            submissionDeadline: '2026-12-31T23:59:00',
          },
        ],
      },
    },
  });
  assert.equal(activatePeriodRes.status, 200);
  const wfAfterPeriod = activatePeriodRes.json.stores.prp_kpi_distribution_v1;
  const qa6Form = (wfAfterPeriod?.forms || []).find(
    (f) => String(f.periodId || f.period) === 'PER-QA6' || String(f.periodLabel || '') === 'Periode Uji QA Batch 6',
  );
  assert.ok(qa6Form, '#1: Aktivasi periode baru wajib otomatis membuat formulir KPI untuk PER-QA6');
  assert.ok((qa6Form.sections || []).length >= 4, '#1: Formulir periode baru wajib mewarisi struktur perspektif KPI');
  assert.ok(
    (qa6Form.units || []).some((u) => String(u.email || '').toLowerCase() === 'bakt@itpln.ac.id'),
    '#1: Formulir periode baru wajib mendistribusikan unit aktif (BAKT)',
  );

  // #2: Konsistensi hitungan sesi aktif vs revoke-others & anti positif palsu login ulang di tab yang sama
  const bkuLogin1 = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.2',
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bkuLogin1.status, 200);
  const bkuToken1 = bkuLogin1.json.accessToken;
  // Tidurkan sesi 1 (simulasi tab ditutup)
  const sleep1 = await invokeApi('POST', '/api/v1/auth/sessions/sleep', { token: bkuToken1, ip: '10.6.0.2' });
  assert.equal(sleep1.status, 200);

  // Login baru #2 (harus 1 sesi aktif, tanpa positif palsu dari sesi #1 yang tidur)
  const bkuLogin2 = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.3',
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bkuLogin2.status, 200);
  assert.equal(bkuLogin2.json.concurrentSessions?.detected, false, '#2: Sesi tidur tidak boleh memicu banner sesi ganda palsu');
  assert.equal(bkuLogin2.json.concurrentSessions?.count, 1);
  const bkuToken2 = bkuLogin2.json.accessToken;

  // Login ulang di tab yang sama dengan priorAccessToken -> sesi lama dicabut otomatis, tetap 1 sesi
  const bkuReloginSameTab = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.3',
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja', priorAccessToken: bkuToken2 },
  });
  assert.equal(bkuReloginSameTab.status, 200);
  assert.equal(bkuReloginSameTab.json.concurrentSessions?.detected, false, '#2: Login ulang di tab sama wajib mencabut token lama');
  const bkuToken2Fresh = bkuReloginSameTab.json.accessToken;

  // Buka sesi aktif sejati #3 -> banner harus 2 sesi aktif, dan revoke-others melaporkan tepat 1 sesi aktif diakhiri
  const bkuLogin3 = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.4',
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(bkuLogin3.status, 200);
  assert.equal(bkuLogin3.json.concurrentSessions?.detected, true);
  assert.equal(bkuLogin3.json.concurrentSessions?.count, 2);
  const bkuToken3 = bkuLogin3.json.accessToken;

  const revokeOthersRes = await invokeApi('POST', '/api/v1/auth/sessions/revoke-others', {
    token: bkuToken3,
    ip: '10.6.0.4',
  });
  assert.equal(revokeOthersRes.status, 200);
  assert.equal(revokeOthersRes.json.revokedCount, 1, '#2: Hitungan revokedCount wajib sama persis dengan jumlah sesi aktif lain di banner (2 - 1 = 1)');
  assert.equal(revokeOthersRes.json.revokedLiveCount, 1);
  assert.ok(revokeOthersRes.json.revokedTotalCount >= 2, '#2: Token tidur historis tetap ikut dibersihkan di latar belakang');
  assert.equal((await invokeApi('GET', '/api/v1/auth/me', { token: bkuToken2Fresh })).status, 401);

  // #3: Filter tanggal satu hari Audit Trail dengan tzOffset WIB (-420) wajib menangkap entri dini hari 01:30 WIB (18:30Z hari sebelumnya)
  const db = getDatabase();
  db.prepare(
    'INSERT INTO audit_logs (id, action, detail, actor, ip, at, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'aud_batch6_wib_test',
    'PERIODE_EVALUASI',
    'Uji filter tanggal satu hari WIB',
    'admin@itpln.ac.id',
    '10.6.0.1',
    '2026-12-07T18:30:00.000Z',
    'prev_test',
    'hash_test',
  );
  const wibSameDayRes = await invokeApi(
    'GET',
    '/api/v1/audit?from=2026-12-08&to=2026-12-08&tzOffset=-420&q=Uji%20filter%20tanggal%20satu%20hari%20WIB',
    { token: adminToken },
  );
  assert.equal(wibSameDayRes.status, 200);
  assert.ok(
    wibSameDayRes.json.entries.some((e) => e.id === 'aud_batch6_wib_test'),
    '#3: Filter satu hari 2026-12-08 (WIB -420) wajib menemukan entri 2026-12-07T18:30:00.000Z',
  );
  const wibPrevDayRes = await invokeApi(
    'GET',
    '/api/v1/audit?from=2026-12-07&to=2026-12-07&tzOffset=-420&q=Uji%20filter%20tanggal%20satu%20hari%20WIB',
    { token: adminToken },
  );
  assert.equal(wibPrevDayRes.status, 200);
  assert.equal(
    wibPrevDayRes.json.entries.some((e) => e.id === 'aud_batch6_wib_test'),
    false,
    '#3: Entri 01:30 WIB 8 Des tidak boleh masuk rentang 7 Des WIB',
  );

  // #4: Login non-Admin saat Mode Pemeliharaan wajib langsung ditolak HTTP 503 + pesan jelas (bahkan sebelum cek sandi)
  writeKvStore('prp_system_config', {
    institutionName: 'Institut Teknologi PLN',
    maintenanceMode: true,
    maintenanceMessage: 'Pemeliharaan uji Batch 6 aktif.',
    minimumPasswordLength: 8,
  }, 'admin@itpln.ac.id');
  const maintWrongPassRes = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.5',
    body: { email: 'bku@itpln.ac.id', password: 'sandi-apapun-saat-maint' },
  });
  assert.equal(maintWrongPassRes.status, 503, '#4: Non-Admin saat maintenance wajib selalu menerima HTTP 503');
  assert.equal(maintWrongPassRes.json.maintenanceMode, true);
  assert.match(String(maintWrongPassRes.json.error || ''), /Pemeliharaan/i);
  writeKvStore('prp_system_config', {
    institutionName: 'Institut Teknologi PLN',
    maintenanceMode: false,
    maintenanceMessage: '',
    minimumPasswordLength: 8,
  }, 'admin@itpln.ac.id');

  // #7: Submit ulang dalam < 60 detik wajib menghasilkan notifikasi baru yang BELUM dibaca Admin dan tidak menghapus notifikasi submit ke-1
  const lppmLogin = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.6',
    body: { email: 'lppm@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(lppmLogin.status, 200);
  const lppmToken = lppmLogin.json.accessToken;
  const bootLppm = await invokeApi('GET', '/api/v1/bootstrap', { token: lppmToken });
  const lppmWf = bootLppm.json.stores.prp_kpi_distribution_v1;
  const lppmForm = (lppmWf.forms || []).find((f) => f.id === qa6Form.id) || lppmWf.forms[lppmWf.forms.length - 1];
  const lppmItem = (lppmForm.sections || [])
    .flatMap((s) => s.items || [])
    .find((it) => String(it.primaryPic || it.pics?.[0] || '').toUpperCase() === 'LPPM' && it.subrows?.length > 0);
  const lppmKey = `${lppmForm.id}:lppm@itpln.ac.id`;
  const firstSubAt = new Date().toISOString();
  const sub1Res = await invokeApi('POST', '/api/v1/sync/push', {
    token: lppmToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...lppmWf,
          submissions: {
            [lppmKey]: {
              formId: lppmForm.id,
              email: 'lppm@itpln.ac.id',
              unit: 'LPPM',
              picCodes: ['LPPM'],
              status: 'SUBMITTED',
              values: { [lppmItem.subrows[0].key]: '5' },
              notes: {},
              submittedAt: firstSubAt,
            },
          },
        },
        prp_notifications_v1: [
          {
            id: `notif-lppm-sub1-${Date.now()}`,
            dedupeKey: `submit:${lppmForm.id}:lppm@itpln.ac.id:${firstSubAt}`,
            kind: 'SUBMISSION_STATUS',
            priority: 'HIGH',
            title: 'Pengajuan KPI Masuk: LPPM',
            message: 'Submit pertama LPPM.',
            targetType: 'ROLE',
            targetValue: 'superadmin_prp',
            includeSuperadmin: true,
            actorEmail: 'lppm@itpln.ac.id',
            meta: { formId: lppmForm.id, submittedAt: firstSubAt },
            createdAt: firstSubAt,
            readBy: ['lppm@itpln.ac.id', 'admin@itpln.ac.id'],
          },
        ],
      },
    },
  });
  assert.equal(sub1Res.status, 200);

  // Admin meminta revisi LPPM
  const adminWfPreRev = (await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken })).json.stores.prp_kpi_distribution_v1;
  const revLppmRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...adminWfPreRev,
          submissions: {
            ...adminWfPreRev.submissions,
            [lppmKey]: {
              ...adminWfPreRev.submissions[lppmKey],
              status: 'NEEDS_REVISION',
              reviewedAt: new Date().toISOString(),
            },
          },
        },
      },
    },
  });
  assert.equal(revLppmRes.status, 200);

  // LPPM kirim ulang segera (< 5 detik setelah submit pertama!)
  const secondSubAt = new Date(Date.now() + 1200).toISOString();
  const lppmWfAfterRev = (await invokeApi('GET', '/api/v1/bootstrap', { token: lppmToken })).json.stores.prp_kpi_distribution_v1;
  const sub2Res = await invokeApi('POST', '/api/v1/sync/push', {
    token: lppmToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...lppmWfAfterRev,
          submissions: {
            [lppmKey]: {
              ...lppmWfAfterRev.submissions[lppmKey],
              status: 'SUBMITTED',
              values: { [lppmItem.subrows[0].key]: '10' },
              submittedAt: secondSubAt,
            },
          },
        },
        prp_notifications_v1: [
          {
            id: `notif-lppm-sub2-${Date.now()}`,
            dedupeKey: `submit:${lppmForm.id}:lppm@itpln.ac.id:${secondSubAt}`,
            kind: 'SUBMISSION_STATUS',
            priority: 'HIGH',
            title: 'Pengajuan KPI Ulang: LPPM',
            message: 'Submit ulang LPPM.',
            targetType: 'ROLE',
            targetValue: 'superadmin_prp',
            includeSuperadmin: true,
            actorEmail: 'lppm@itpln.ac.id',
            meta: { formId: lppmForm.id, submittedAt: secondSubAt, isResubmit: true },
            createdAt: secondSubAt,
            readBy: ['lppm@itpln.ac.id'],
          },
        ],
      },
    },
  });
  assert.equal(sub2Res.status, 200);
  const adminNotifsAfterResub = (await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken }))
    .json.stores.prp_notifications_v1
    .filter((n) => String(n.actorEmail || '').toLowerCase() === 'lppm@itpln.ac.id' && /^Pengajuan KPI/i.test(String(n.title || '')));
  assert.equal(adminNotifsAfterResub.length, 2, '#7: Kedua notifikasi (submit pertama dan submit ulang) wajib tetap tersimpan tanpa saling menimpa');
  const resubmitNotif = adminNotifsAfterResub.find((n) => n.meta?.submittedAt === secondSubAt);
  assert.ok(resubmitNotif, '#7: Notifikasi submit ulang harus ditemukan');
  assert.equal(
    (resubmitNotif.readBy || []).includes('admin@itpln.ac.id'),
    false,
    '#7: Notifikasi submit ulang tidak boleh mewarisi status readBy Admin dari submit pertama',
  );

  // #12f: Menghapus akun yang hanya memiliki draf yatim wajib membersihkan drafts[k] dan unit dari form.units
  const createQa6Res = await invokeApi('POST', '/api/v1/users', {
    token: adminToken,
    body: {
      name: 'Akun Uji QA6',
      email: 'qa6@itpln.ac.id',
      password: 'PasswordQA6!',
      role: 'kpi_only',
      picCodes: ['BAKT'],
      unit: 'Unit Uji QA6',
    },
  });
  assert.equal(createQa6Res.status, 201);
  const wfWithQa6Draft = (await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken })).json.stores.prp_kpi_distribution_v1;
  const qa6DraftKey = `${lppmForm.id}:qa6@itpln.ac.id`;
  await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...wfWithQa6Draft,
          forms: wfWithQa6Draft.forms.map((f) => (
            f.id === lppmForm.id
              ? { ...f, units: [...(f.units || []), { email: 'qa6@itpln.ac.id', name: 'Unit Uji QA6', picCodes: ['BAKT'] }] }
              : f
          )),
          drafts: {
            ...(wfWithQa6Draft.drafts || {}),
            [qa6DraftKey]: { formId: lppmForm.id, email: 'qa6@itpln.ac.id', values: { x: '1' }, updatedAt: new Date().toISOString() },
          },
        },
      },
    },
  });
  const delQa6Res = await invokeApi('DELETE', '/api/v1/users/qa6@itpln.ac.id', { token: adminToken });
  assert.equal(delQa6Res.status, 200);
  const wfAfterDelQa6 = (await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken })).json.stores.prp_kpi_distribution_v1;
  assert.equal(wfAfterDelQa6.drafts?.[qa6DraftKey], undefined, '#12f: Draf yatim qa6 wajib terhapus saat akun dihapus');
  const qa6StillInUnits = (wfAfterDelQa6.forms.find((f) => f.id === lppmForm.id)?.units || [])
    .some((u) => String(u.email || '').toLowerCase() === 'qa6@itpln.ac.id');
  assert.equal(qa6StillInUnits, false, '#12f: Akun terhapus tanpa pengajuan resmi wajib dihapus dari form.units');

  // #6 & #13: Unggah eviden PDF untuk LPPM oleh Admin (LPPM sudah SUBMITTED), sahkan LPPM, uji Catatan SPI tanpa ubah status, lalu unduh arsip ZIP eviden (.zip)
  const samplePdfDataUrl = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8').toString('base64')}`;
  const uploadEvRes = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: adminToken,
    body: {
      dataUrl: samplePdfDataUrl,
      fileName: 'laporan-riset-lppm.pdf',
      period: lppmForm.period,
      unitCode: 'LPPM',
      ownerEmail: 'lppm@itpln.ac.id',
      indicatorId: lppmItem.id,
    },
  });
  assert.equal(uploadEvRes.status, 201);
  const uploadedFileId = uploadEvRes.json.file.fileId;

  const wfBeforeApprove = (await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken })).json.stores.prp_kpi_distribution_v1;
  const approveLppmRes = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...wfBeforeApprove,
          submissions: {
            ...wfBeforeApprove.submissions,
            [lppmKey]: {
              ...wfBeforeApprove.submissions[lppmKey],
              status: 'APPROVED',
              reviewedAt: new Date().toISOString(),
            },
          },
          evidence: {
            ...(wfBeforeApprove.evidence || {}),
            [lppmKey]: [
              {
                id: 'ev-lppm-zip-1',
                indicatorId: lppmItem.id,
                kind: 'file',
                label: 'Laporan Riset LPPM',
                fileId: uploadedFileId,
                fileName: 'laporan-riset-lppm.pdf',
                mimeType: 'application/pdf',
                status: 'VERIFIED',
                owner: 'lppm@itpln.ac.id',
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(approveLppmRes.status, 200);

  // #6: SPI menyimpan catatan tanpa mengubah status BELUM_DIPERIKSA -> status wajib tetap BELUM_DIPERIKSA
  const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
    ip: '10.6.0.7',
    body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(spiLogin.status, 200);
  const spiToken = spiLogin.json.accessToken;
  const spiNoteOnlyRes = await invokeApi('POST', '/api/v1/spi/inspection', {
    token: spiToken,
    body: {
      formId: lppmForm.id,
      period: lppmForm.period,
      indicatorId: lppmItem.id,
      auditNote: 'Catatan observasi awal SPI tanpa vonis status',
    },
  });
  assert.equal(spiNoteOnlyRes.status, 200);
  const spiItemRecord = spiNoteOnlyRes.json.record?.items?.[lppmItem.id];
  assert.equal(spiItemRecord?.verificationStatus, 'BELUM_DIPERIKSA', '#6: Menyimpan catatan SPI tidak boleh otomatis mengubah status ke SESUAI_BUKTI');
  assert.equal(spiItemRecord?.evidenceChecked, false);
  assert.equal(spiItemRecord?.auditNote, 'Catatan observasi awal SPI tanpa vonis status');

  // #13: Unduh arsip ZIP eviden tunggal untuk Admin dan SPI
  const zipAdminRes = await invokeApi('GET', `/api/v1/evidence/archive?period=${encodeURIComponent(lppmForm.period)}`, {
    token: adminToken,
  });
  assert.equal(zipAdminRes.status, 200);
  assert.match(String(zipAdminRes.headers['content-type'] || ''), /application\/zip/i);
  assert.equal(zipAdminRes.buffer.subarray(0, 4).toString('binary'), 'PK\x03\x04', '#13: Arsip ZIP Admin harus valid PKZIP');
  assert.ok(zipAdminRes.buffer.includes(Buffer.from('MANIFEST_EVIDEN.csv', 'utf8')), '#13: ZIP wajib memuat MANIFEST_EVIDEN.csv');
  assert.ok(zipAdminRes.buffer.includes(Buffer.from('laporan-riset-lppm.pdf', 'utf8')), '#13: ZIP wajib memuat berkas PDF terunggah');

  const zipSpiRes = await invokeApi('GET', `/api/v1/evidence/archive?period=${encodeURIComponent(lppmForm.period)}`, {
    token: spiToken,
  });
  assert.equal(zipSpiRes.status, 200);
  assert.equal(zipSpiRes.buffer.subarray(0, 4).toString('binary'), 'PK\x03\x04', '#13: Arsip ZIP SPI harus valid PKZIP');
});

test('Regresi Batch 7 (#1 SPI lock/archive guard, #2 merge bukti Bagian D, #3 targeting & stop broadcast, #4 audit BROADCAST_DIBACA, #5 POST /kpi/periods/reset, #7 paritas ZIP)', async () => {
  const {
    closeDatabase,
    getDatabase,
    doesBroadcastMatchUser,
    listBroadcastsForUser,
    listDistinctAuditActions,
    readSpiAuditRecords,
    getEvidenceFileById,
    verifyAuditChain,
    getRealtimeDigest,
  } = await import('../backend/src/services/database.js');
  const { EventEmitter } = await import('node:events');
  const { handleApiRequest } = await import('../backend/src/routes/apiRouter.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-batch7-'));
  const dbPath = path.join(tmpDir, 'b7.sqlite');
  closeDatabase();
  getDatabase(dbPath);

  const invokeApi = (method, urlPath, { token = '', body = null, ip = '10.7.0.1', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const req = new EventEmitter();
      req.method = method;
      req.url = urlPath;
      req.headers = {
        host: 'localhost:8000',
        origin: 'http://localhost:5173',
        'user-agent': 'Batch7-QA-Runner/1.0',
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      };
      req.socket = { remoteAddress: ip };
      const resHeaders = {};
      const chunks = [];
      const res = {
        statusCode: 200,
        writableEnded: false,
        setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
        getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
        writeHead(status, hdrs = {}) {
          this.statusCode = status;
          for (const [k, v] of Object.entries(hdrs)) resHeaders[String(k).toLowerCase()] = v;
        },
        write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
        end(chunk) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          this.writableEnded = true;
          const buf = Buffer.concat(chunks);
          const raw = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { /* binary */ }
          resolve({ status: this.statusCode, headers: resHeaders, raw, buffer: buf, json });
        },
      };
      Promise.resolve(handleApiRequest(req, res)).catch(reject);
      process.nextTick(() => {
        if (payload) req.emit('data', Buffer.from(payload));
        req.emit('end');
      });
    });

  const login = async (email, ip) => {
    const r = await invokeApi('POST', '/api/v1/auth/login', { ip, body: { email, password: 'uji-lokal-saja' } });
    assert.equal(r.status, 200, `Login ${email} harus berhasil`);
    return r.json;
  };

  try {
    const adminAuth = await login('admin@itpln.ac.id', '10.7.0.10');
    const spiAuth = await login('spi@itpln.ac.id', '10.7.0.11');
    const baktAuth = await login('bakt@itpln.ac.id', '10.7.0.12');
    const bptiAuth = await login('bpti@itpln.ac.id', '10.7.0.13');
    const wbsAuth = await login('wbs@itpln.ac.id', '10.7.0.14');

    const bootAdmin = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    assert.equal(bootAdmin.status, 200);
    const wf0 = bootAdmin.json.stores.prp_kpi_distribution_v1;
    const form0 = wf0.forms[0];
    assert.ok(form0?.id);

    // Pastikan periode aktif & tenggat terbuka serta form bersih agar unit dapat mengunggah berkas bukti
    const openPeriodRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        stores: {
          prp_periods: [{
            id: String(form0.periodId || form0.period || '2026'),
            label: String(form0.periodLabel || form0.period || '2026'),
            start: '2026-01-01',
            end: '2027-12-31',
            status: 'Active',
            inputOpen: true,
            submissionDeadline: '2027-12-31T23:59:00',
          }],
        },
      },
    });
    assert.equal(openPeriodRes.status, 200);

    // Bersihkan dulu data seed bawaan pada periode 2026 agar unit dapat mengunggah berkas dari awal
    const initialCleanRes = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(initialCleanRes.status, 200);
    const wfClean0 = initialCleanRes.json.stores.prp_kpi_distribution_v1;
    const cleanInitRes = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(cleanInitRes.status, 200);

    // 1. Upload berkas bukti untuk BAKT (A_1b), BPTI (D_4), WBS (D_5), dan SPI sendiri (D_6 DRAFT)
    const samplePdfB64 = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF').toString('base64');
    const uploadPdf = async (token, unitCode, ownerEmail, indicatorId, name) => {
      const r = await invokeApi('POST', '/api/v1/evidence/upload', {
        token,
        body: {
          period: form0.period,
          unitCode,
          ownerEmail,
          indicatorId,
          fileName: name,
          dataUrl: `data:application/pdf;base64,${samplePdfB64}`,
        },
      });
      assert.equal(r.status, 201, `Upload ${name} harus 201 (got ${r.status}: ${r.json?.error || r.raw})`);
      return r.json.file;
    };

    const baktFile = await uploadPdf(baktAuth.accessToken, 'BAKT', 'bakt@itpln.ac.id', 'A_1b', 'bakt-a1b.pdf');
    const bptiFile = await uploadPdf(bptiAuth.accessToken, 'BPTI', 'bpti@itpln.ac.id', 'D_4', 'bpti-d4.pdf');
    const wbsFile = await uploadPdf(wbsAuth.accessToken, 'WBS', 'wbs@itpln.ac.id', 'D_5', 'wbs-d5.pdf');
    const spiDraftFile = await uploadPdf(spiAuth.accessToken, 'SPI', 'spi@itpln.ac.id', 'D_6', 'spi-draft-d6.pdf');

    const now = new Date().toISOString();
    const olderTs = new Date(Date.now() - 10_000).toISOString();
    const newerTs = new Date(Date.now() + 5_000).toISOString();

    // Seed pengajuan BAKT (APPROVED), BPTI (SUBMITTED + bukti D_4 PENDING), WBS (SUBMITTED + bukti D_5 PENDING), SPI (DRAFT + bukti D_6)
    const seedWf = {
      ...wfClean0,
      submissions: {
        ...(wfClean0.submissions || {}),
        [`${form0.id}:bakt@itpln.ac.id`]: {
          formId: form0.id,
          email: 'bakt@itpln.ac.id',
          unit: 'Biro Akuntansi (BAKT)',
          picCodes: ['BAKT'],
          status: 'APPROVED',
          values: { a_1b_num: '90', a_1b_den: '100' },
          notes: {},
          submittedAt: olderTs,
          reviewedAt: olderTs,
        },
        [`${form0.id}:bpti@itpln.ac.id`]: {
          formId: form0.id,
          email: 'bpti@itpln.ac.id',
          unit: 'Biro Pengembangan TI (BPTI)',
          picCodes: ['BPTI'],
          status: 'SUBMITTED',
          values: { d_4_val: '85' },
          notes: {},
          submittedAt: now,
        },
        [`${form0.id}:wbs@itpln.ac.id`]: {
          formId: form0.id,
          email: 'wbs@itpln.ac.id',
          unit: 'Unit WBS',
          picCodes: ['WBS'],
          status: 'SUBMITTED',
          values: { d_5_un: '1', d_5_tot: '4' },
          notes: {},
          submittedAt: now,
        },
      },
      drafts: {
        ...(wf0.drafts || {}),
        [`${form0.id}:spi@itpln.ac.id`]: {
          formId: form0.id,
          email: 'spi@itpln.ac.id',
          unit: 'SPI',
          picCodes: ['SPI'],
          values: { d_6_spi_val: '95' },
          notes: {},
          updatedAt: now,
        },
      },
      evidence: {
        ...(wf0.evidence || {}),
        [`${form0.id}:bakt@itpln.ac.id`]: [{
          id: 'ev-b7-bakt',
          indicatorId: 'A_1b',
          kind: 'file',
          label: 'Bukti BAKT A.1b',
          fileId: baktFile.fileId,
          fileName: 'bakt-a1b.pdf',
          mimeType: 'application/pdf',
          status: 'VERIFIED',
          uploadedAt: olderTs,
        }],
        [`${form0.id}:bpti@itpln.ac.id`]: [{
          id: 'ev-b7-bpti-d4',
          indicatorId: 'D_4',
          kind: 'file',
          label: 'Bukti Integrasi BPTI D.4',
          fileId: bptiFile.fileId,
          fileName: 'bpti-d4.pdf',
          mimeType: 'application/pdf',
          status: 'PENDING',
          uploadedAt: now,
        }],
        [`${form0.id}:wbs@itpln.ac.id`]: [{
          id: 'ev-b7-wbs-d5',
          indicatorId: 'D_5',
          kind: 'file',
          label: 'Bukti Audit WBS D.5',
          fileId: wbsFile.fileId,
          fileName: 'wbs-d5.pdf',
          mimeType: 'application/pdf',
          status: 'PENDING',
          uploadedAt: now,
        }],
        [`${form0.id}:spi@itpln.ac.id`]: [{
          id: 'ev-b7-spi-draft',
          indicatorId: 'D_6',
          kind: 'file',
          label: 'Draf Bukti SPI D.6',
          fileId: spiDraftFile.fileId,
          fileName: 'spi-draft-d6.pdf',
          mimeType: 'application/pdf',
          status: 'PENDING',
          uploadedAt: now,
        }],
      },
      adminOverrides: {
        [form0.id]: { values: { a_1b_num: '92' }, notes: {}, updatedAt: now },
      },
      revisions: {
        [form0.id]: { items: { D_4: { targetColumn: 'Bukti / Gambar Capaian', comment: 'Lengkapi bukti' } }, sections: {} },
      },
    };
    const seedRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: { stores: { prp_kpi_distribution_v1: seedWf } },
    });
    assert.equal(seedRes.status, 200);
    const kvVerAfterSeed = seedRes.json.meta?.prp_kpi_distribution_v1?.version || 2;

    // 2. Uji #2: Stale-version merge bukti Bagian D (BPTI D_4 & WBS D_5) saat Admin memverifikasi massal (hanya reviewedAt lebih baru)
    const verifiedWf = {
      ...seedRes.json.stores.prp_kpi_distribution_v1,
      evidence: {
        ...seedRes.json.stores.prp_kpi_distribution_v1.evidence,
        [`${form0.id}:bpti@itpln.ac.id`]: [{
          ...seedWf.evidence[`${form0.id}:bpti@itpln.ac.id`][0],
          status: 'VERIFIED',
          note: 'Terverifikasi massal oleh Admin',
          reviewedAt: newerTs,
          reviewedBy: 'admin@itpln.ac.id',
        }],
        [`${form0.id}:wbs@itpln.ac.id`]: [{
          ...seedWf.evidence[`${form0.id}:wbs@itpln.ac.id`][0],
          status: 'VERIFIED',
          note: 'Terverifikasi massal oleh Admin',
          reviewedAt: newerTs,
          reviewedBy: 'admin@itpln.ac.id',
        }],
      },
    };
    // Kirim expectedVersions sengaja lebih lama (kvVerAfterSeed - 1) agar memicu jalur mergeEvidenceMapsByRecency
    const staleVerifyRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        expectedVersions: { prp_kpi_distribution_v1: Math.max(0, kvVerAfterSeed - 1) },
        stores: { prp_kpi_distribution_v1: verifiedWf },
      },
    });
    assert.equal(staleVerifyRes.status, 200);
    const mergedEvBpti = staleVerifyRes.json.stores.prp_kpi_distribution_v1.evidence[`${form0.id}:bpti@itpln.ac.id`][0];
    const mergedEvWbs = staleVerifyRes.json.stores.prp_kpi_distribution_v1.evidence[`${form0.id}:wbs@itpln.ac.id`][0];
    assert.equal(mergedEvBpti.status, 'VERIFIED', '#2: Verifikasi bukti BPTI D_4 tidak boleh terbuang pada stale-version merge');
    assert.equal(mergedEvWbs.status, 'VERIFIED', '#2: Verifikasi bukti WBS D_5 tidak boleh terbuang pada stale-version merge');

    // 3. Uji #1: Penegakan server SPI (APPROVED -> 200, LOCKED -> 403, Archived -> 403, invalid formId -> 404)
    const spiBadForm = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: 'form-tidak-ada', period: '2026', indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(spiBadForm.status, 404, '#1: formId tidak dikenal wajib 404');

    const spiApprovedOk = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, period: form0.period, indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI', auditNote: 'Valid sebelum dikunci' },
    });
    assert.equal(spiApprovedOk.status, 200, '#1: Indikator APPROVED masih dapat diperiksa SPI');

    // Kunci Final unit BAKT -> server WAJIB menolak perubahan status SPI dengan 403!
    const wfLockBakt = {
      ...staleVerifyRes.json.stores.prp_kpi_distribution_v1,
      submissions: {
        ...staleVerifyRes.json.stores.prp_kpi_distribution_v1.submissions,
        [`${form0.id}:bakt@itpln.ac.id`]: {
          ...staleVerifyRes.json.stores.prp_kpi_distribution_v1.submissions[`${form0.id}:bakt@itpln.ac.id`],
          status: 'LOCKED',
          reviewedAt: new Date().toISOString(),
        },
        [`${form0.id}:bpti@itpln.ac.id`]: {
          ...staleVerifyRes.json.stores.prp_kpi_distribution_v1.submissions[`${form0.id}:bpti@itpln.ac.id`],
          status: 'APPROVED',
          reviewedAt: new Date().toISOString(),
        },
      },
    };
    const lockBaktRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: { stores: { prp_kpi_distribution_v1: wfLockBakt } },
    });
    assert.equal(lockBaktRes.status, 200);

    const spiOnLockedBakt = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, period: form0.period, indicatorId: 'A_1b', verificationStatus: 'TEMUAN_AUDIT' },
    });
    assert.equal(spiOnLockedBakt.status, 403, '#1: Server wajib menolak perubahan status SPI pada indikator unit LOCKED');
    assert.equal(readSpiAuditRecords().byForm[form0.id].items.A_1b.verificationStatus, 'SESUAI_BUKTI');

    // Arsipkan periode -> server WAJIB menolak perubahan status SPI pada BPTI (meski APPROVED) dengan 403!
    const archivePeriodsRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        stores: {
          prp_periods: [{ id: '2026', label: 'Tahun 2026', start: '2026-01-01', end: '2026-12-31', status: 'Archived', inputOpen: false }],
        },
      },
    });
    assert.equal(archivePeriodsRes.status, 200);
    const spiOnArchived = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, period: form0.period, indicatorId: 'D_4', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(spiOnArchived.status, 403, '#1: Server wajib menolak perubahan status SPI pada periode Archived');

    // Pulihkan periode Active
    await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        stores: {
          prp_periods: [{ id: '2026', label: 'Tahun 2026', start: '2026-01-01', end: '2026-12-31', status: 'Active', inputOpen: true }],
        },
      },
    });

    // 4. Uji #7: Paritas ZIP arsip SPI (hanya unit APPROVED/LOCKED, kecualikan draf SPI sendiri, hormati picCode & indicatorIds)
    const spiZipAll = await invokeApi('GET', `/api/v1/evidence/archive?formId=${encodeURIComponent(form0.id)}&period=${encodeURIComponent(form0.period)}`, {
      token: spiAuth.accessToken,
    });
    assert.equal(spiZipAll.status, 200);
    assert.equal(Number(spiZipAll.headers['x-archive-file-count']), 2, '#7: ZIP SPI wajib berisi tepat 2 berkas sah (BAKT + BPTI) tanpa draf SPI');
    assert.ok(spiZipAll.buffer.includes(Buffer.from('bakt-a1b.pdf', 'utf8')));
    assert.ok(spiZipAll.buffer.includes(Buffer.from('bpti-d4.pdf', 'utf8')));
    assert.equal(spiZipAll.buffer.includes(Buffer.from('spi-draft-d6.pdf', 'utf8')), false, '#7: Draf SPI sendiri yang belum disahkan tidak boleh masuk ZIP SPI');
    assert.match(String(spiZipAll.headers['access-control-expose-headers'] || ''), /X-Archive-File-Count/i);

    const spiZipPicBakt = await invokeApi('GET', `/api/v1/evidence/archive?formId=${encodeURIComponent(form0.id)}&period=${encodeURIComponent(form0.period)}&picCode=BAKT`, {
      token: spiAuth.accessToken,
    });
    assert.equal(spiZipPicBakt.status, 200);
    assert.equal(Number(spiZipPicBakt.headers['x-archive-file-count']), 1, '#7: Filter picCode=BAKT harus menghasilkan tepat 1 berkas');

    const spiZipIndD4 = await invokeApi('GET', `/api/v1/evidence/archive?formId=${encodeURIComponent(form0.id)}&period=${encodeURIComponent(form0.period)}&indicatorIds=D_4`, {
      token: spiAuth.accessToken,
    });
    assert.equal(spiZipIndD4.status, 200);
    assert.equal(Number(spiZipIndD4.headers['x-archive-file-count']), 1, '#7: Filter indicatorIds=D_4 harus menghasilkan tepat 1 berkas');

    // 5. Uji #3 & #4: Broadcast tertarget BAKT tidak menarget Admin, ack teraudit BROADCAST_DIBACA (anti duplikat), dan stop membersihkan deterministik
    const createBcRes = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminAuth.accessToken,
      body: {
        title: 'Instruksi Khusus BAKT Batch 7',
        message: 'Harap verifikasi lampiran A.1b segera.',
        priority: 'URGENT',
        targetType: 'PIC',
        targetValue: 'BAKT',
      },
    });
    assert.equal(createBcRes.status, 201);
    const bc = createBcRes.json.broadcast;
    assert.equal(doesBroadcastMatchUser(bc, adminAuth.user), false, '#3: Siaran khusus BAKT tidak boleh cocok sebagai target banner Admin');
    assert.equal(doesBroadcastMatchUser(bc, baktAuth.user), true, '#3: Siaran khusus BAKT wajib cocok untuk akun BAKT');
    assert.equal(doesBroadcastMatchUser(bc, bptiAuth.user), false, '#3: Siaran khusus BAKT tidak boleh cocok untuk akun BPTI');
    assert.ok(listBroadcastsForUser(adminAuth.user).some((x) => x.id === bc.id), '#3: Modal kelola Admin tetap wajib melihat siaran aktif untuk memantau/menghentikan');

    // Admin tidak boleh mengonfirmasi baca siaran yang bukan targetnya (403)
    const adminAckRes = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(bc.id)}/ack`, {
      token: adminAuth.accessToken,
    });
    assert.equal(adminAckRes.status, 403, '#3: Admin non-target ditolak 403 saat mencoba ack siaran BAKT');

    // BAKT mengonfirmasi baca -> 200 OK + mencatat audit BROADCAST_DIBACA
    const digestBeforeAck = getRealtimeDigest(adminAuth.user).digestHash;
    const baktAck1 = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(bc.id)}/ack`, {
      token: baktAuth.accessToken,
    });
    assert.equal(baktAck1.status, 200);
    assert.equal(baktAck1.json.alreadyAcknowledged, false);
    assert.notEqual(getRealtimeDigest(adminAuth.user).digestHash, digestBeforeAck, '#3/#4: Digest berubah setelah konfirmasi baca');

    // Klik ulang ack BAKT (idempoten) tidak boleh menggandakan audit BROADCAST_DIBACA
    const baktAck2 = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(bc.id)}/ack`, {
      token: baktAuth.accessToken,
    });
    assert.equal(baktAck2.status, 200);
    assert.equal(baktAck2.json.alreadyAcknowledged, true);

    const auditAckRes = await invokeApi('GET', '/api/v1/audit?action=BROADCAST_DIBACA', { token: adminAuth.accessToken });
    assert.equal(auditAckRes.status, 200);
    assert.equal(auditAckRes.json.entries.length, 1, '#4: Tepat 1 entri audit BROADCAST_DIBACA tercatat pada konfirmasi baca pertama');
    assert.equal(auditAckRes.json.entries[0].actor, 'bakt@itpln.ac.id');
    assert.ok(listDistinctAuditActions().includes('BROADCAST_DIBACA'));

    // Hentikan siaran -> daftar aktif Admin & BAKT bersih deterministik
    const stopBcRes = await invokeApi('DELETE', `/api/v1/broadcasts/${encodeURIComponent(bc.id)}`, {
      token: adminAuth.accessToken,
    });
    assert.equal(stopBcRes.status, 200);
    assert.deepEqual(stopBcRes.json.broadcasts, []);
    assert.equal(listBroadcastsForUser(adminAuth.user).length, 0);
    assert.equal(listBroadcastsForUser(baktAuth.user).length, 0);

    // 6. Uji #5: Endpoint transaksional POST /api/v1/kpi/periods/reset
    const nonAdminReset = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: baktAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(nonAdminReset.status, 403, '#5: Non-Admin ditolak 403 saat mereset periode');

    const badConfirmReset = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'SALAH' },
    });
    assert.equal(badConfirmReset.status, 400, '#5: Tanpa konfirmasi RESET wajib ditolak 400');

    const resetOkRes = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(resetOkRes.status, 200);
    assert.equal(resetOkRes.json.ok, true);
    assert.ok(resetOkRes.json.summary.removedSubmissions >= 3);
    assert.ok(resetOkRes.json.summary.removedEvidences >= 4);
    assert.ok(resetOkRes.json.summary.removedServerFiles >= 4);
    assert.equal(resetOkRes.json.summary.removedSpiRecords, 1);

    const wfAfterReset = resetOkRes.json.stores.prp_kpi_distribution_v1;
    assert.equal(wfAfterReset.forms.length, 1, '#5: Struktur formulir periode tetap dipertahankan');
    assert.equal(Object.keys(wfAfterReset.submissions || {}).length, 0, '#5: Seluruh pengajuan periode dibersihkan');
    assert.equal(Object.keys(wfAfterReset.drafts || {}).length, 0, '#5: Seluruh draf periode dibersihkan');
    assert.equal(Object.keys(wfAfterReset.evidence || {}).length, 0, '#5: Seluruh bukti periode dibersihkan');
    assert.equal(wfAfterReset.adminOverrides?.[form0.id], undefined, '#5: adminOverrides periode dibersihkan');
    assert.equal(wfAfterReset.revisions?.[form0.id], undefined, '#5: revisions periode dibersihkan');
    assert.equal(wfAfterReset.forms[0].renbangValidatedFinal, false);
    assert.equal(wfAfterReset.forms[0].renbangExplicitlyLocked, false);
    assert.equal(readSpiAuditRecords().byForm?.[form0.id], undefined, '#5: spi_audit_records periode dibersihkan');
    assert.ok(getEvidenceFileById(baktFile.fileId)?.deletedAt, '#5: Baris evidence_files periode ditandai terhapus');

    const resetAuditRes = await invokeApi('GET', '/api/v1/audit?action=KPI_PERIOD_RESET', { token: adminAuth.accessToken });
    assert.equal(resetAuditRes.status, 200);
    assert.ok(resetAuditRes.json.entries.length >= 2, '#5: Audit KPI_PERIOD_RESET wajib tercatat');
    assert.equal(verifyAuditChain().valid, true, 'Rantai hash audit SHA-256 wajib tetap utuh setelah seluruh operasi Batch 7');
  } finally {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regresi Batch 8 (#1 H1 SPI edge bypasses & auditNote, #2 H4 BROADCAST_ACK global notif tanpa spam badge, #4 U2 renbangExplicitlyLocked=0%, #11e prune periode terhapus)', async () => {
  const {
    getDatabase,
    closeDatabase,
    verifyAuditChain,
  } = await import('../backend/src/services/database.js');
  const { EventEmitter } = await import('node:events');
  const { handleApiRequest } = await import('../backend/src/routes/apiRouter.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-batch8-'));
  const dbPath = path.join(tmpDir, 'b8.sqlite');
  closeDatabase();
  getDatabase(dbPath);

  const invokeApi = (method, urlPath, { token = '', body = null, ip = '10.8.0.1', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const req = new EventEmitter();
      req.method = method;
      req.url = urlPath;
      req.headers = {
        host: 'localhost:8000',
        origin: 'http://localhost:5173',
        'user-agent': 'Batch8-QA-Runner/1.0',
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      };
      req.socket = { remoteAddress: ip };
      const resHeaders = {};
      const chunks = [];
      const res = {
        statusCode: 200,
        writableEnded: false,
        setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
        getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
        writeHead(status, hdrs = {}) {
          this.statusCode = status;
          for (const [k, v] of Object.entries(hdrs)) resHeaders[String(k).toLowerCase()] = v;
        },
        write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
        end(chunk) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          this.writableEnded = true;
          const buf = Buffer.concat(chunks);
          const raw = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { /* binary */ }
          resolve({ status: this.statusCode, headers: resHeaders, raw, buffer: buf, json });
        },
      };
      Promise.resolve(handleApiRequest(req, res)).catch(reject);
      process.nextTick(() => {
        if (payload) req.emit('data', Buffer.from(payload));
        req.emit('end');
      });
    });

  const loginApi = async (email, password, ip) => {
    const r = await invokeApi('POST', '/api/v1/auth/login', { ip, body: { email, password } });
    assert.equal(r.status, 200, `Login ${email} harus berhasil`);
    return r.json;
  };

  try {
    const adminAuth = await loginApi('admin@itpln.ac.id', 'uji-lokal-saja', '10.8.0.10');
    const spiAuth = await loginApi('spi@itpln.ac.id', 'uji-lokal-saja', '10.8.0.11');
    const baktAuth = await loginApi('bakt@itpln.ac.id', 'uji-lokal-saja', '10.8.0.12');
    const bkuAuth = await loginApi('bku@itpln.ac.id', 'uji-lokal-saja', '10.8.0.13');

    const initBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    assert.equal(initBoot.status, 200);
    const wfInit = initBoot.json.stores.prp_kpi_distribution_v1;
    const form0 = wfInit.forms[0];
    assert.ok(form0?.id);

    // Pastikan periode 2026 aktif terbuka untuk uji SPI
    await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-0',
        stores: {
          prp_periods: [{
            id: String(form0.periodId || form0.period || '2026'),
            label: String(form0.periodLabel || form0.period || '2026'),
            start: '2026-01-01',
            end: '2027-12-31',
            status: 'Active',
            inputOpen: true,
          }],
        },
      },
    });
    const resetSeed = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(resetSeed.status, 200);
    const wfClean = resetSeed.json.stores.prp_kpi_distribution_v1;

    const nowIso = new Date().toISOString();
    const baktKey = `${form0.id}:bakt@itpln.ac.id`;
    const spiKey = `${form0.id}:spi@itpln.ac.id`;

    // 1. Uji #1 (H1): SPI edge cases (unknown period -> 404, unvalidated adminOverride -> 403, LOCKED + adminOverride -> 403, auditNote preservation)
    const unknownPeriodSpi = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { period: 'PER-TIDAK-ADA-2023', indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(unknownPeriodSpi.status, 404, '#1 Bypass D: period tidak dikenal tanpa formId wajib 404 (tidak jatuh ke form aktif)');

    // Admin menulis override pada form yang belum disahkan final (renbangValidatedFinal=false)
    const pushUnvalidatedOvr = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-1',
        stores: {
          prp_kpi_distribution_v1: {
            ...wfClean,
            forms: [{ ...form0, renbangValidatedFinal: false, renbangExplicitlyLocked: false }],
            adminOverrides: {
              [form0.id]: {
                values: { a_1b_num: '100', a_1b_den: '100' },
                updatedAt: nowIso,
              },
            },
          },
        },
      },
    });
    assert.equal(pushUnvalidatedOvr.status, 200);
    assert.ok(Number(pushUnvalidatedOvr.json.meta?.prp_kpi_distribution_v1?.version) > 0, '#8/#9: push mengembalikan meta.version monotonik');

    const spiOnUnvalidatedOvr = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(spiOnUnvalidatedOvr.status, 403, '#1 Bypass C: adminOverride pada form belum tervalidasi wajib ditolak 403');

    // Sahkan BAKT APPROVED -> SPI boleh memberi catatan & status, lalu update status tanpa mengirim auditNote wajib mempertahankan auditNote lama
    const pushBaktApproved = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-2',
        stores: {
          prp_kpi_distribution_v1: {
            ...pushUnvalidatedOvr.json.stores.prp_kpi_distribution_v1,
            submissions: {
              [baktKey]: {
                formId: form0.id,
                email: 'bakt@itpln.ac.id',
                unit: 'BAKT',
                picCodes: ['BAKT'],
                status: 'APPROVED',
                values: { a_1b_num: '90', a_1b_den: '100' },
                submittedAt: nowIso,
                reviewedAt: nowIso,
              },
              [spiKey]: {
                formId: form0.id,
                email: 'spi@itpln.ac.id',
                unit: 'SPI',
                picCodes: ['SPI'],
                status: 'APPROVED',
                values: { d_6_spi_val: '100' },
                submittedAt: nowIso,
                reviewedAt: nowIso,
              },
            },
          },
        },
      },
    });
    assert.equal(pushBaktApproved.status, 200);

    const spiSetNote = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, indicatorId: 'A_1b', verificationStatus: 'PERLU_KLARIFIKASI', auditNote: 'Catatan audit penting' },
    });
    assert.equal(spiSetNote.status, 200);
    assert.equal(spiSetNote.json.record.items.A_1b.auditNote, 'Catatan audit penting');

    const spiUpdateStatusOnly = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI' },
    });
    assert.equal(spiUpdateStatusOnly.status, 200);
    assert.equal(spiUpdateStatusOnly.json.record.items.A_1b.verificationStatus, 'SESUAI_BUKTI');
    assert.equal(spiUpdateStatusOnly.json.record.items.A_1b.auditNote, 'Catatan audit penting', '#1: Mengubah status tanpa field auditNote tidak boleh menghapus catatan lama');

    // Bypass B: BAKT LOCKED dengan sel kosong pada A_1b yang diisi lewat adminOverrides pada form renbangValidatedFinal=true -> TETAP wajib 403!
    const pushBaktLockedWithOvr = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-3',
        stores: {
          prp_kpi_distribution_v1: {
            ...pushBaktApproved.json.stores.prp_kpi_distribution_v1,
            forms: [{ ...form0, renbangValidatedFinal: true, renbangExplicitlyLocked: false }],
            submissions: {
              ...pushBaktApproved.json.stores.prp_kpi_distribution_v1.submissions,
              [baktKey]: {
                ...pushBaktApproved.json.stores.prp_kpi_distribution_v1.submissions[baktKey],
                status: 'LOCKED',
                values: {},
                lockedAt: nowIso,
                reviewedAt: nowIso,
              },
            },
            adminOverrides: {
              [form0.id]: {
                values: { a_1b_num: '100', a_1b_den: '100' },
                updatedAt: nowIso,
              },
            },
          },
        },
      },
    });
    assert.equal(pushBaktLockedWithOvr.status, 200);

    const spiBypassLockedWithOvr = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiAuth.accessToken,
      body: { formId: form0.id, indicatorId: 'A_1b', verificationStatus: 'TEMUAN_AUDIT' },
    });
    assert.equal(spiBypassLockedWithOvr.status, 403, '#1 Bypass B: Unit LOCKED wajib tetap 403 meski ada adminOverrides');

    // 2. Uji #4 (U2): Batal Sahkan Rekapitulasi Periode (renbangExplicitlyLocked = true) -> progressPercent=0 & spiValidatedUnits=0
    const pushExplicitLock = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-4',
        stores: {
          prp_kpi_distribution_v1: {
            ...pushBaktLockedWithOvr.json.stores.prp_kpi_distribution_v1,
            forms: [{ ...form0, renbangValidatedFinal: false, renbangExplicitlyLocked: true }],
          },
        },
      },
    });
    assert.equal(pushExplicitLock.status, 200);

    const spiBootLocked = await invokeApi('GET', '/api/v1/bootstrap', { token: spiAuth.accessToken });
    assert.equal(spiBootLocked.status, 200);
    const spiSummary = spiBootLocked.json.stores.prp_kpi_distribution_v1.forms[0].renbangValidationSummary;
    assert.equal(spiSummary.renbangExplicitlyLocked, true);
    assert.equal(spiSummary.progressPercent, 0, '#4 U2: progressPercent wajib 0 saat renbangExplicitlyLocked=true (bukan 99% atau 5%)');
    assert.equal(spiSummary.spiValidatedUnits, 0, '#4 U2: spiValidatedUnits wajib 0 saat renbangExplicitlyLocked=true');

    // 3. Uji #2 (H4): Konfirmasi baca siaran masuk ke Panel Notifikasi Global (prp_notifications_v1) tanpa menambah badge belum dibaca Admin
    const createBc = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminAuth.accessToken,
      body: {
        title: 'Siaran Batch 8 BAKT',
        message: 'Mohon konfirmasi penerimaan instruksi Batch 8.',
        priority: 'IMPORTANT',
        targetType: 'PIC',
        targetValue: 'BAKT',
      },
    });
    assert.equal(createBc.status, 201);
    const bcId = createBc.json.broadcast.id;

    const ack1 = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(bcId)}/ack`, { token: baktAuth.accessToken });
    assert.equal(ack1.status, 200);
    assert.equal(ack1.json.alreadyAcknowledged, false);

    // Konfirmasi kedua wajib idempoten (tidak menggandakan notifikasi)
    const ack2 = await invokeApi('POST', `/api/v1/broadcasts/${encodeURIComponent(bcId)}/ack`, { token: baktAuth.accessToken });
    assert.equal(ack2.status, 200);
    assert.equal(ack2.json.alreadyAcknowledged, true);

    const adminBootAfterAck = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    const adminNotifs = adminBootAfterAck.json.stores.prp_notifications_v1 || [];
    const ackNotifs = adminNotifs.filter((n) => n.kind === 'BROADCAST_ACK' && n.meta?.broadcastId === bcId);
    assert.equal(ackNotifs.length, 1, '#2 H4: Tepat 1 entri BROADCAST_ACK wajib muncul di prp_notifications_v1 untuk Panel Notifikasi Global');
    assert.equal(ackNotifs[0].targetType, 'ADMIN_LOG');
    assert.equal(ackNotifs[0].includeSuperadmin, false, '#2 H4: Tidak memicu spam badge lonceng Admin');
    assert.ok(ackNotifs[0].readBy.includes('admin@itpln.ac.id'), '#2 H4: Sudah ditandai terbaca untuk superadmin');
    assert.equal(ackNotifs[0].actorEmail, 'bakt@itpln.ac.id');

    // Unit lain (BKU) tidak boleh menerima notifikasi ack milik BAKT
    const bkuBootAfterAck = await invokeApi('GET', '/api/v1/bootstrap', { token: bkuAuth.accessToken });
    const bkuAckNotifs = (bkuBootAfterAck.json.stores.prp_notifications_v1 || []).filter((n) => n.kind === 'BROADCAST_ACK');
    assert.equal(bkuAckNotifs.length, 0, '#2 H4: Unit lain tidak boleh menerima BROADCAST_ACK');

    // 4. Uji #11e: Hapus periode membersihkan form terkait di server dan tidak dihidupkan kembali oleh preservedHistorical
    const periodsBefore = adminBootAfterAck.json.stores.prp_periods || [];
    const tempPeriod = {
      id: 'PER-UJI-2026B',
      label: 'Periode Uji Sementara 2026B',
      start: '2026-01-01',
      end: '2026-12-31',
      status: 'Active',
      inputOpen: true,
    };
    const pushWithTemp = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-5',
        stores: {
          prp_periods: [
            ...periodsBefore.map((p) => ({ ...p, status: 'Archived', inputOpen: false })),
            tempPeriod,
          ],
        },
      },
    });
    assert.equal(pushWithTemp.status, 200);
    const formsWithTemp = pushWithTemp.json.stores.prp_kpi_distribution_v1.forms || [];
    assert.ok(
      formsWithTemp.some((f) => f.periodId === 'PER-UJI-2026B' || f.period === 'PER-UJI-2026B'),
      '#11e: Periode Active baru otomatis memprovisi form KPI',
    );

    // Hapus periode sementara dan pulihkan periode awal sebagai Active
    const pushDeleteTemp = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'batch8-admin-6',
        stores: {
          prp_periods: periodsBefore,
        },
      },
    });
    assert.equal(pushDeleteTemp.status, 200);
    const formsAfterDelete = pushDeleteTemp.json.stores.prp_kpi_distribution_v1.forms || [];
    assert.equal(
      formsAfterDelete.some((f) => f.periodId === 'PER-UJI-2026B' || f.period === 'PER-UJI-2026B'),
      false,
      '#11e: Form periode terhapus wajib langsung dipangkas di server',
    );

    const baktBootAfterDelete = await invokeApi('GET', '/api/v1/bootstrap', { token: baktAuth.accessToken });
    assert.equal(
      (baktBootAfterDelete.json.stores.prp_periods || []).some((p) => p.id === 'PER-UJI-2026B'),
      false,
      '#11e: Periode terhapus tidak boleh tertinggal di bootstrap PIC',
    );
    assert.equal(verifyAuditChain().valid, true, 'Rantai hash audit SHA-256 wajib tetap utuh setelah seluruh operasi Batch 8');
  } finally {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regresi Batch 9 (#2 rotasi periode 2026/2027, #3 penghentian siaran tertarget deterministik pasca-sleep/reload, #8 paritas reset notifikasi lintas Admin/SPI/Unit)', async () => {
  const {
    getDatabase,
    closeDatabase,
    verifyAuditChain,
  } = await import('../backend/src/services/database.js');
  const { EventEmitter } = await import('node:events');
  const { handleApiRequest } = await import('../backend/src/routes/apiRouter.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-batch9-'));
  const dbPath = path.join(tmpDir, 'b9.sqlite');
  closeDatabase();
  getDatabase(dbPath);

  const invokeApi = (method, urlPath, { token = '', body = null, ip = '10.9.0.1', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const req = new EventEmitter();
      req.method = method;
      req.url = urlPath;
      req.headers = {
        host: 'localhost:8000',
        origin: 'http://localhost:5173',
        'user-agent': 'Batch9-QA-Runner/1.0',
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      };
      req.socket = { remoteAddress: ip };
      const resHeaders = {};
      const chunks = [];
      const res = {
        statusCode: 200,
        writableEnded: false,
        setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
        getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
        writeHead(status, hdrs = {}) {
          this.statusCode = status;
          for (const [k, v] of Object.entries(hdrs)) resHeaders[String(k).toLowerCase()] = v;
        },
        write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
        end(chunk) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          this.writableEnded = true;
          const buf = Buffer.concat(chunks);
          const raw = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { /* binary */ }
          resolve({ status: this.statusCode, headers: resHeaders, raw, buffer: buf, json });
        },
      };
      Promise.resolve(handleApiRequest(req, res)).catch(reject);
      process.nextTick(() => {
        if (payload) req.emit('data', Buffer.from(payload));
        req.emit('end');
      });
    });

  const loginApi = async (email, password, ip) => {
    const r = await invokeApi('POST', '/api/v1/auth/login', { ip, body: { email, password } });
    assert.equal(r.status, 200, `Login ${email} harus berhasil`);
    return r.json;
  };

  try {
    const adminAuth = await loginApi('admin@itpln.ac.id', 'uji-lokal-saja', '10.9.0.10');
    const spiAuth = await loginApi('spi@itpln.ac.id', 'uji-lokal-saja', '10.9.0.11');
    const baktAuth = await loginApi('bakt@itpln.ac.id', 'uji-lokal-saja', '10.9.0.12');

    // 1. Uji #3: Buat 2 siaran tertarget (PIC: BAKT & ROLE: spi) + 1 global -> hentikan kedua tertarget -> reload beacon (sessions/sleep) 3x -> daftar aktif deterministik
    const bcBakt = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminAuth.accessToken,
      body: { title: 'Target BAKT B9', message: 'Instruksi BAKT', priority: 'IMPORTANT', targetType: 'PIC', targetValue: 'BAKT' },
    });
    const bcSpi = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminAuth.accessToken,
      body: { title: 'Target SPI B9', message: 'Instruksi SPI', priority: 'URGENT', targetType: 'ROLE', targetValue: 'spi' },
    });
    const bcAll = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminAuth.accessToken,
      body: { title: 'Global B9', message: 'Instruksi Global', priority: 'INFO', targetType: 'ALL', targetValue: '' },
    });
    assert.equal(bcBakt.status, 201);
    assert.equal(bcSpi.status, 201);
    assert.equal(bcAll.status, 201);

    const stop1 = await invokeApi('DELETE', `/api/v1/broadcasts/${encodeURIComponent(bcBakt.json.broadcast.id)}`, { token: adminAuth.accessToken });
    const stop2 = await invokeApi('DELETE', `/api/v1/broadcasts/${encodeURIComponent(bcSpi.json.broadcast.id)}`, { token: adminAuth.accessToken });
    assert.equal(stop1.status, 200);
    assert.equal(stop2.status, 200);

    // Simulasi 3x reload beacon (sessions/sleep) dan cek ulang GET /api/v1/broadcasts & /bootstrap
    for (let i = 0; i < 3; i += 1) {
      await invokeApi('POST', '/api/v1/auth/sessions/sleep', { token: adminAuth.accessToken });
      const listAdmin = await invokeApi('GET', '/api/v1/broadcasts', { token: adminAuth.accessToken });
      assert.equal(listAdmin.status, 200);
      assert.equal(listAdmin.json.broadcasts.length, 1, `#3: Reload ke-${i + 1} hanya boleh menyisakan 1 siaran aktif (Global B9)`);
      assert.equal(listAdmin.json.broadcasts[0].id, bcAll.json.broadcast.id);
    }
    const listBakt = await invokeApi('GET', '/api/v1/broadcasts', { token: baktAuth.accessToken });
    assert.equal(
      listBakt.json.broadcasts.some((b) => b.id === bcBakt.json.broadcast.id),
      false,
      '#3: Siaran tertarget BAKT yang dihentikan tidak boleh muncul kembali pada daftar penerima',
    );

    // 2. Uji #8: Reset Data Periode membersihkan notifikasi & siaran aktif secara seragam lintas Admin, SPI, dan Unit
    const initBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    const form0 = initBoot.json.stores.prp_kpi_distribution_v1.forms[0];
    const nowIso = new Date().toISOString();
    const pushNoisyNotifs = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'b9-admin-notifs',
        stores: {
          prp_notifications_v1: [
            {
              id: 'b9_notif_sub',
              kind: 'SUBMISSION_STATUS',
              title: 'Pengajuan KPI Masuk: BAKT',
              message: 'BAKT mengirim KPI',
              targetType: 'ROLE',
              targetValue: 'superadmin_prp',
              actorEmail: 'bakt@itpln.ac.id',
              createdAt: nowIso,
              readBy: [],
              meta: { formId: form0.id, period: form0.period },
            },
            {
              id: 'b9_notif_period',
              kind: 'PERIOD_STATUS',
              title: 'Pembaruan Status & Tenggat Periode Evaluasi',
              message: 'Tenggat diperbarui',
              targetType: 'ALL',
              targetValue: 'ALL',
              actorEmail: 'admin@itpln.ac.id',
              createdAt: nowIso,
              readBy: ['admin@itpln.ac.id'],
            },
            {
              id: 'b9_notif_broadcast',
              kind: 'BROADCAST',
              title: 'Global B9',
              message: 'Instruksi Global',
              targetType: 'ALL',
              targetValue: '',
              actorEmail: 'admin@itpln.ac.id',
              createdAt: nowIso,
              readBy: ['admin@itpln.ac.id'],
            },
            {
              id: 'b9_notif_other_period',
              kind: 'WORKFLOW',
              title: 'Arsip 2024/2025',
              message: 'Data arsip lama',
              targetType: 'ROLE',
              targetValue: 'spi',
              actorEmail: 'admin@itpln.ac.id',
              createdAt: nowIso,
              readBy: ['admin@itpln.ac.id'],
              meta: { formId: 'form_old_2024', period: '2024/2025' },
            },
          ],
        },
      },
    });
    assert.equal(pushNoisyNotifs.status, 200);

    const resetRes = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(resetRes.status, 200);

    const adminBootPostReset = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    const spiBootPostReset = await invokeApi('GET', '/api/v1/bootstrap', { token: spiAuth.accessToken });
    const baktBootPostReset = await invokeApi('GET', '/api/v1/bootstrap', { token: baktAuth.accessToken });

    assert.equal(
      (adminBootPostReset.json.stores.prp_notifications_v1 || []).some((n) => ['b9_notif_sub', 'b9_notif_period', 'b9_notif_broadcast'].includes(n.id)),
      false,
      '#8: Notifikasi siklus aktif/siaran/periode wajib dibersihkan dari Admin',
    );
    assert.equal(
      (spiBootPostReset.json.stores.prp_notifications_v1 || []).some((n) => ['b9_notif_period', 'b9_notif_broadcast'].includes(n.id)),
      false,
      '#8: Notifikasi periode & siaran lama pada SPI wajib ikut bersih (paritas dengan Admin)',
    );
    assert.equal(
      (spiBootPostReset.json.stores.prp_notifications_v1 || []).some((n) => n.id === 'b9_notif_other_period'),
      true,
      '#8: Notifikasi periode arsip LAIN yang bertag eksplisit tetap terjaga',
    );
    assert.equal(
      (baktBootPostReset.json.broadcasts || []).length,
      0,
      '#8: Siaran aktif siklus yang direset wajib nonaktif di seluruh peran',
    );

    // 3. Uji #2: Rotasi ke periode akademik 2026/2027 memprovisi formulir baru tanpa diblokir
    const push2027 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'b9-admin-2027',
        stores: {
          prp_periods: [
            { id: 'PER-2026', label: 'Tahun Akademik 2025/2026', start: '2025-09-01', end: '2026-12-31', status: 'Archived', inputOpen: false },
            { id: 'PER-2027', label: 'Tahun Akademik 2026/2027', start: '2026-09-01', end: '2027-08-31', status: 'Active', inputOpen: true, submissionDeadline: '2027-07-31T23:59' },
          ],
        },
      },
    });
    assert.equal(push2027.status, 200);
    assert.ok(
      (push2027.json.stores.prp_kpi_distribution_v1.forms || []).some((f) => f.periodId === 'PER-2027' || f.periodLabel === 'Tahun Akademik 2026/2027'),
      '#2: Aktivasi periode baru 2026/2027 wajib memprovisi formulir aktif',
    );
    assert.equal(verifyAuditChain().valid, true, 'Rantai hash audit SHA-256 wajib tetap utuh setelah seluruh operasi Batch 9');
  } finally {
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Persyaratan #1-#6 End-to-End: Akun Pimpinan (Rektor & WR1-4), Aturan 1 Superadmin, Isolasi View-Only Pimpinan, Batas Upload 2 MB, Footer Cetak PDF Kanan, dan Header/Merge Dinamis XLSX', async () => {
  const { generateKpiXlsxBuffer } = await import('../backend/src/modules/reports/xlsxReportGenerator.js');
  const zlib = await import('node:zlib');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-req6-'));
  const prevUploadsDir = process.env.PERFORMA_UPLOADS_DIR;
  process.env.PERFORMA_UPLOADS_DIR = path.join(tmpDir, 'uploads');
  closeDatabase();
  getDatabase(path.join(tmpDir, 'req6.sqlite'));

  try {
    // 1. Login Admin, BAKT, dan seluruh 5 akun Pimpinan (Rektor + WR 1-4)
    const loginAs = async (email) => {
      const res = await invokeApi('POST', '/api/v1/auth/login', { body: { email, password: 'uji-lokal-saja' } });
      assert.equal(res.status, 200, `Login ${email} wajib berhasil`);
      return res.json;
    };
    const adminAuth = await loginAs('admin@itpln.ac.id');
    const baktAuth = await loginAs('bakt@itpln.ac.id');
    const rektorAuth = await loginAs('rektor@itpln.ac.id');
    const wr1Auth = await loginAs('wr1@itpln.ac.id');
    const wr2Auth = await loginAs('wr2@itpln.ac.id');
    const wr3Auth = await loginAs('wr3@itpln.ac.id');
    const wr4Auth = await loginAs('wr4@itpln.ac.id');
    assert.equal(rektorAuth.user.role, 'pimpinan');
    assert.equal(wr1Auth.user.role, 'pimpinan');
    assert.equal(wr1Auth.user.shortName, 'WR 1');
    assert.equal(wr2Auth.user.shortName, 'WR 2');
    assert.equal(wr3Auth.user.shortName, 'WR 3');
    assert.equal(wr4Auth.user.shortName, 'WR 4');

    // 2. Persyaratan #1: Aturan 1 Superadmin Tunggal di POST /api/v1/users & POST /api/v1/sync/push
    const dupSuperadmin = await invokeApi('POST', '/api/v1/users', {
      token: adminAuth.accessToken,
      body: {
        name: 'Superadmin Ganda',
        email: 'admin2@itpln.ac.id',
        role: 'superadmin_prp',
        unit: 'PRP',
        status: 'Aktif',
      },
    });
    assert.equal(dupSuperadmin.status, 409, 'Membuat akun Superadmin kedua wajib ditolak dengan HTTP 409');
    assert.equal(dupSuperadmin.json.code, 'SINGLE_SUPERADMIN_ONLY');

    const promoteBakt = await invokeApi('POST', '/api/v1/users', {
      token: adminAuth.accessToken,
      body: {
        name: 'Biro Akuntansi',
        email: 'bakt@itpln.ac.id',
        role: 'superadmin_prp',
        unit: 'BAKT',
        status: 'Aktif',
      },
    });
    assert.equal(promoteBakt.status, 409, 'Mempromosikan akun lain menjadi Superadmin kedua wajib ditolak dengan HTTP 409');

    const pushTwoSuperadmins = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'req1-dup-sa',
        stores: {
          prp_users: [
            { email: 'admin@itpln.ac.id', name: 'Admin 1', role: 'superadmin_prp', status: 'Aktif' },
            { email: 'admin.dua@itpln.ac.id', name: 'Admin 2', role: 'superadmin_prp', status: 'Aktif' },
          ],
        },
      },
    });
    assert.equal(pushTwoSuperadmins.status, 409, 'Sync push prp_users berisi >1 superadmin aktif wajib ditolak dengan HTTP 409');

    // Membuat akun pimpinan tambahan (view-only) diizinkan
    const createExtraPimpinan = await invokeApi('POST', '/api/v1/users', {
      token: adminAuth.accessToken,
      body: {
        name: 'Staf Khusus Rektorat',
        shortName: 'SKR',
        email: 'skr@itpln.ac.id',
        role: 'pimpinan',
        unit: 'Pimpinan / Rektorat ITPLN',
        status: 'Aktif',
      },
    });
    assert.ok([200, 201].includes(createExtraPimpinan.status), `Buat akun pimpinan baru wajib berhasil, diterima ${createExtraPimpinan.status}`);
    assert.equal(createExtraPimpinan.json.user.role, 'pimpinan');

    // 3. Persyaratan #3: Batas unggah maksimal 2 MB di backend (/api/v1/evidence/upload)
    // Pastikan periode 2026 terbuka (end > tanggal saat ini) agar BAKT dapat mengunggah bukti
    const openPeriodPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminAuth.accessToken,
      body: {
        clientId: 'req3-open-period',
        stores: {
          prp_periods: [
            { id: 'PER-2026', label: 'Tahun Akademik 2025/2026', start: '2025-09-01', end: '2027-12-31', status: 'Active', inputOpen: true, submissionDeadline: '2027-12-31T23:59' },
          ],
        },
      },
    });
    assert.equal(openPeriodPush.status, 200);
    const adminBoot0 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminAuth.accessToken });
    const form0 = adminBoot0.json.stores.prp_kpi_distribution_v1.forms[0];
    assert.ok(form0, 'Formulir aktif wajib tersedia');
    // Reset periode agar status kiriman BAKT bersih sebelum uji upload
    const resetClean = await invokeApi('POST', '/api/v1/kpi/periods/reset', {
      token: adminAuth.accessToken,
      body: { formId: form0.id, period: form0.period, confirmText: 'RESET' },
    });
    assert.equal(resetClean.status, 200);

    const oversizeBuf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2 * 1024 * 1024 + 65536, 0x41), Buffer.from('\n%%EOF\n')]);
    const oversizeUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: baktAuth.accessToken,
      body: {
        formId: form0.id,
        indicatorId: 'A_1b',
        period: form0.period,
        label: 'Lampiran Melebihi 2 MB',
        fileName: 'terlalu-besar.pdf',
        mimeType: 'application/pdf',
        dataUrl: `data:application/pdf;base64,${oversizeBuf.toString('base64')}`,
      },
    });
    assert.equal(oversizeUpload.status, 413, `Unggahan > 2 MB wajib ditolak dengan HTTP 413, diterima ${oversizeUpload.status}: ${JSON.stringify(oversizeUpload.json)}`);
    assert.match(oversizeUpload.json.error, /2 MB/i);
    assert.match(oversizeUpload.json.error, /Tautan/i);

    const smallPdfBuf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const validUpload = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: baktAuth.accessToken,
      body: {
        formId: form0.id,
        indicatorId: 'A_1b',
        period: form0.period,
        label: 'Laporan Kas Valid',
        fileName: 'kas-valid.pdf',
        mimeType: 'application/pdf',
        dataUrl: `data:application/pdf;base64,${smallPdfBuf.toString('base64')}`,
      },
    });
    assert.equal(validUpload.status, 201, 'Unggahan PDF < 2 MB wajib berhasil dengan HTTP 201');

    // 4. BAKT mengirim data KPI nyata pada subrow miliknya agar Dashboard Eksekutif Pimpinan memiliki skor & indikator merah/hijau nyata
    const baktItems = (form0.sections || [])
      .flatMap((s) => s.items || [])
      .filter((it) => Array.isArray(it.pics) && it.pics[0] === 'BAKT');
    const baktVals = {};
    const baktEv = [];
    for (const it of baktItems) {
      for (const sub of it.subrows || []) {
        baktVals[sub.key] = (sub.isTextInput || /date|tanggal/i.test(String(it.calcType || ''))) ? '15-Nov-26' : '100';
      }
      baktEv.push({
        id: `ev_req2_${it.id}`,
        indicatorId: it.id,
        kind: 'link',
        label: `Bukti ${it.id}`,
        url: `https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74${String(it.id).replace(/[^A-Za-z0-9]/g, '')}/view`,
      });
    }
    const baktPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: baktAuth.accessToken,
      body: {
        clientId: 'req2-bakt',
        stores: {
          prp_kpi_distribution_v1: {
            submissions: {
              [`${form0.id}:bakt@itpln.ac.id`]: {
                formId: form0.id,
                email: 'bakt@itpln.ac.id',
                unit: 'BAKT',
                picCodes: ['BAKT'],
                status: 'SUBMITTED',
                values: baktVals,
                notes: { [baktItems[0]?.id || 'A_1b']: 'Catatan rahasia unit yang tidak boleh bocor ke Pimpinan' },
                submittedAt: new Date().toISOString(),
              },
            },
            evidence: {
              [`${form0.id}:bakt@itpln.ac.id`]: baktEv,
            },
          },
        },
      },
    });
    assert.equal(baktPush.status, 200, `BAKT push gagal: ${JSON.stringify(baktPush.json)}`);

    // 5. Persyaratan #2: Pimpinan hanya melihat executiveSnapshot (skor + warna indikator), ZERO detail realisasi/bukti/audit/write
    const wr1Boot = await invokeApi('GET', '/api/v1/bootstrap', { token: wr1Auth.accessToken });
    assert.equal(wr1Boot.status, 200);
    const wr1Wf = wr1Boot.json.stores.prp_kpi_distribution_v1;
    assert.deepEqual(wr1Wf.submissions, {}, 'Pimpinan tidak boleh menerima detail submissions mentah');
    assert.deepEqual(wr1Wf.evidence, {}, 'Pimpinan tidak boleh menerima daftar berkas eviden');
    assert.deepEqual(wr1Wf.drafts, {}, 'Pimpinan tidak boleh menerima draf isian unit');
    assert.equal(wr1Boot.json.stores.prp_users, undefined, 'Pimpinan tidak boleh menerima daftar akun prp_users');
    assert.equal(wr1Boot.json.stores.prp_notifications_v1, undefined, 'Pimpinan tidak boleh menerima prp_notifications_v1');
    assert.deepEqual(wr1Boot.json.audit, [], 'Pimpinan tidak boleh menerima audit log');
    const snap = wr1Wf.forms?.[0]?.executiveSnapshot;
    const snapRows = (snap?.perspectiveSummaries || []).flatMap((p) => p.rows || []);
    assert.ok(snap && snapRows.length > 0, 'Server wajib menyediakan executiveSnapshot untuk Pimpinan');
    assert.ok(snap.institutionScore > 0, 'executiveSnapshot harus merefleksikan skor institusi live dari kiriman BAKT');
    assert.ok(snap.filledCount > 0, 'executiveSnapshot harus mencatat jumlah indikator terisi');
    assert.equal(JSON.stringify(snap).includes('Catatan rahasia unit'), false, 'Catatan & detail isian unit tidak boleh bocor ke snapshot Pimpinan');
    assert.equal(JSON.stringify(snap).includes('ev_req2_'), false, 'Daftar bukti unit tidak boleh bocor ke snapshot Pimpinan');
    assert.ok(snapRows.some((r) => r.isFilled && r.ratioPercent !== null), 'Snapshot harus memuat persentase capaian untuk indikator warna hijau/kuning/merah');

    // Blokir seluruh endpoint tulis, eviden, laporan, audit, dan manajemen user untuk Pimpinan (HTTP 403)
    const blockedCalls = [
      ['POST', '/api/v1/sync/push', { stores: {} }],
      ['POST', '/api/v1/evidence/upload', { formId: form0.id, itemId: 'A_1b', fileName: 'x.pdf', mimeType: 'application/pdf', dataUrl: `data:application/pdf;base64,${smallPdfBuf.toString('base64')}` }],
      ['GET', '/api/v1/evidence/files', null],
      ['GET', '/api/v1/evidence/archive', null],
      ['POST', '/api/v1/evidence/verify-link', { url: 'https://drive.google.com/file/d/123' }],
      ['GET', '/api/v1/audit', null],
      ['GET', '/api/v1/reports/kpi/pdf?period=2026', null],
      ['GET', '/api/v1/reports/kpi/excel?period=2026', null],
      ['POST', '/api/v1/users', { name: 'X', email: 'x@itpln.ac.id', role: 'kpi_only' }],
    ];
    for (const [method, endpoint, body] of blockedCalls) {
      const res = await invokeApi(method, endpoint, { token: wr1Auth.accessToken, ...(body ? { body } : {}) });
      assert.equal(res.status, 403, `Pimpinan wajib ditolak (403) pada ${method} ${endpoint}, bukan ${res.status}`);
    }

    // 6. Persyaratan #5: Footer PDF kanan (Dicetak oleh | Tanggal | Waktu WIB) pada Dokumen Resmi Evaluasi KPI
    const pdfRes = await invokeApi('GET', '/api/v1/reports/kpi/pdf?period=2026', { token: adminAuth.accessToken });
    assert.equal(pdfRes.status, 200);
    const pdfText = Buffer.from(pdfRes.raw).toString('latin1');
    assert.ok(pdfText.startsWith('%PDF-1.4'));
    assert.ok(pdfText.includes('PERFORMA ITPLN - Dokumen Resmi Evaluasi KPI | Halaman'), 'Footer kiri PDF harus tetap ada');
    assert.ok(pdfText.includes('Dicetak oleh:'), 'Footer kanan PDF harus mencantumkan informasi siapa yang mencetak (printed by)');
    assert.ok(pdfText.includes('Tanggal:'), 'Footer kanan PDF harus mencantumkan tanggal cetak');
    assert.ok(pdfText.includes('Waktu:'), 'Footer kanan PDF harus mencantumkan waktu cetak');
    assert.ok(pdfText.includes('WIB'), 'Footer kanan PDF harus mencantumkan zona waktu WIB');

    // 7. Persyaratan #6: XLSX mendukung header kolom kustom & vertical merge cell tanpa tumpang tindih
    const xlsxBuf = generateKpiXlsxBuffer({
      period: '2027',
      title: 'Rekap KPI Fleksibel 2027',
      columnHeaders: { B: 'Sasaran Strategis 2027', K: 'Nilai Akhir 2027' },
      rows: [
        { sectionCode: 'A', sectionTitle: 'Perspektif 2027', no: '1a', indikator: 'Indikator Gabungan', pic: 'BAKT', bobot: 10, target: '100', satuan: '%', realizationSummary: '90', achievementPct: 90, score: 9, spiStatus: 'Belum Diperiksa' },
        { sectionCode: 'A', sectionTitle: 'Perspektif 2027', no: '1b', indikator: 'Indikator Gabungan', pic: 'BAKT', bobot: 10, target: '100', satuan: '%', realizationSummary: '100', achievementPct: 100, score: 10, spiStatus: 'Belum Diperiksa', hideExcelNo: true, hideIndikatorCell: true, mergedUpCols: ['A', 'B', 'C'] },
      ],
    });
    assert.ok(Buffer.isBuffer(xlsxBuf) && xlsxBuf[0] === 0x50 && xlsxBuf[1] === 0x4b, 'Output XLSX harus berupa arsip ZIP valid (PK)');
    // Ekstrak sheet1.xml dari buffer ZIP untuk memverifikasi header kustom & <mergeCells>
    const findZipEntryText = (zipBuf, targetName) => {
      let offset = 0;
      while (offset + 30 < zipBuf.length) {
        if (zipBuf.readUInt32LE(offset) !== 0x04034b50) break;
        const compMethod = zipBuf.readUInt16LE(offset + 8);
        const compSize = zipBuf.readUInt32LE(offset + 18);
        const nameLen = zipBuf.readUInt16LE(offset + 26);
        const extraLen = zipBuf.readUInt16LE(offset + 28);
        const entryName = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
        const dataStart = offset + 30 + nameLen + extraLen;
        const rawData = zipBuf.subarray(dataStart, dataStart + compSize);
        if (entryName === targetName) {
          return (compMethod === 8 ? zlib.inflateRawSync(rawData) : rawData).toString('utf8');
        }
        offset = dataStart + compSize;
      }
      return '';
    };
    const sheet1Xml = findZipEntryText(xlsxBuf, 'xl/worksheets/sheet1.xml');
    assert.ok(sheet1Xml.includes('Sasaran Strategis 2027'), 'XLSX wajib memakai header kolom B kustom');
    assert.ok(sheet1Xml.includes('Nilai Akhir 2027'), 'XLSX wajib memakai header kolom K kustom');
    assert.ok(sheet1Xml.includes('<mergeCells'), 'XLSX wajib menulis elemen <mergeCells> untuk sel yang digabung');
    assert.equal(verifyAuditChain().valid, true);
  } finally {
    if (prevUploadsDir === undefined) delete process.env.PERFORMA_UPLOADS_DIR;
    else process.env.PERFORMA_UPLOADS_DIR = prevUploadsDir;
    closeDatabase();
    getDatabase(':memory:');
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('Regresi Lock Cloud Sibuk & 503: Login tetap lolos saat write_lock padat, ekspor PDF/Excel bebas lock, kode 503 terpisah dari Maintenance, dan migrasi Pimpinan otomatis pasca-impor snapshot lama', async () => {
  const { default: http } = await import('node:http');
  const { resetRemoteSyncCache, flushDatabaseToRemote } = await import('../backend/src/services/remotePersistence.js');
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-lockfix-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-lockfix-b-'));
  const kvStore = new Map();
  let holdLockForever = false;
  let lockAttempts = 0;

  const kvServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const runCmd = (cmd) => {
        const op = String(cmd[0] || '').toUpperCase();
        const key = String(cmd[1] || '');
        if (op === 'GET') {
          return kvStore.has(key) ? kvStore.get(key) : null;
        }
        if (op === 'SET') {
          const hasNx = cmd.slice(3).some((x) => String(x).toUpperCase() === 'NX');
          if (hasNx && key.includes('write_lock')) {
            lockAttempts += 1;
            if (holdLockForever || kvStore.has(key)) return null;
          }
          kvStore.set(key, String(cmd[2] ?? ''));
          return 'OK';
        }
        if (op === 'DEL') {
          const existed = kvStore.delete(key) ? 1 : 0;
          return existed;
        }
        if (op === 'EVAL') {
          const targetKey = String(cmd[3] || '');
          const expected = String(cmd[4] || '');
          if (kvStore.get(targetKey) === expected) {
            kvStore.delete(targetKey);
            return 1;
          }
          return 0;
        }
        return 'OK';
      };
      try {
        const parsed = JSON.parse(bodyStr);
        if (req.url === '/pipeline' && Array.isArray(parsed)) {
          const results = parsed.map((c) => ({ result: runCmd(c) }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(results));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: runCmd(parsed) }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevTok = process.env.KV_REST_API_TOKEN;

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'lockfix-secret';
    resetRemoteSyncCache();
    closeDatabase();

    // 1. Seed snapshot lama (tanpa 5 akun Pimpinan dan tanpa marker prp_pimpinan_migration_v1) di KV
    const dbA = getDatabase(path.join(tmpDirA, 'a.sqlite'));
    dbA.prepare("DELETE FROM users WHERE role = 'pimpinan'").run();
    dbA.prepare("DELETE FROM kv_store WHERE store_key = 'prp_pimpinan_migration_v1'").run();
    const seeded = await flushDatabaseToRemote(dbA);
    assert.equal(seeded.flushed, true, 'Pipeline flush awal ke remote KV wajib berhasil');

    // 2. Kontainer B dingin menarik snapshot lama -> migrasi Pimpinan otomatis membuat rektor & wr1-wr4
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirB, 'b.sqlite'));
    const wr1Login = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'wr1@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(wr1Login.status, 200, 'Akun Pimpinan WR 1 wajib otomatis termigrasi saat menarik snapshot cloud lama');
    assert.equal(wr1Login.json.user.role, 'pimpinan');

    // 3. Simulasi write_lock sedang sibuk/dipegang kontainer lain: Admin login TETAP berhasil (200) & TIDAK ditolak 503
    holdLockForever = true;
    const adminLoginUnderLock = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLoginUnderLock.status, 200, 'Login Admin tidak boleh gagal 503 saat write_lock cloud sibuk');
    assert.ok(adminLoginUnderLock.json.accessToken);
    const adminToken = adminLoginUnderLock.json.accessToken;

    // 4. Ekspor POST PDF & Excel tidak boleh mengambil write_lock dan wajib tetap sukses (200) saat lock sibuk
    const attemptsBeforeExport = lockAttempts;
    const pdfWhileLocked = await invokeApi('POST', '/api/v1/reports/kpi/pdf', {
      token: adminToken,
      body: { period: '2026' },
    });
    const xlsxWhileLocked = await invokeApi('POST', '/api/v1/reports/kpi/excel', {
      token: adminToken,
      body: { period: '2026' },
    });
    assert.equal(pdfWhileLocked.status, 200, 'Ekspor POST PDF tidak boleh tertahan write_lock');
    assert.equal(xlsxWhileLocked.status, 200, 'Ekspor POST Excel tidak boleh tertahan write_lock');
    assert.equal(lockAttempts, attemptsBeforeExport, 'Ekspor PDF/Excel bersifat read-only dan tidak boleh meminta write_lock');

    // 5. Lepas lock -> aktifkan Mode Pemeliharaan -> login non-Admin ditolak 503 dengan code MAINTENANCE_MODE & maintenanceMode=true
    holdLockForever = false;
    const enableMaint = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'maint-check',
        stores: {
          prp_system_config: { maintenanceMode: true, maintenanceMessage: 'Pembaruan terjadwal.' },
        },
      },
    });
    assert.equal(enableMaint.status, 200);
    const baktBlocked = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(baktBlocked.status, 503);
    assert.equal(baktBlocked.json.maintenanceMode, true);
    assert.equal(baktBlocked.json.code, 'MAINTENANCE_MODE');
  } finally {
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevTok === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevTok;
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    await new Promise((resolve) => kvServer.close(resolve));
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('Regresi Batch 11 (K1 anti-rollback 409 VERSION_CONFLICT, CAS remote persistence, PIC form distribusi, broadcast atomik, loginSummary, & sanitasi Periode 2092)', async () => {
  const { default: http } = await import('node:http');
  const {
    resetRemoteSyncCache,
    flushDatabaseToRemote,
    syncFromRemoteIfNeeded,
  } = await import('../backend/src/services/remotePersistence.js');

  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b11-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b11-b-'));
  const kvStore = new Map();

  const kvServer = http.createServer((req, res) => {
    let bodyStr = '';
    req.on('data', (chunk) => { bodyStr += chunk; });
    req.on('end', () => {
      const runCmd = (cmd) => {
        const op = String(cmd[0] || '').toUpperCase();
        const key = String(cmd[1] || '');
        if (op === 'GET') return kvStore.has(key) ? kvStore.get(key) : null;
        if (op === 'MGET') return cmd.slice(1).map((k) => (kvStore.has(String(k)) ? kvStore.get(String(k)) : null));
        if (op === 'SET') {
          const flags = cmd.slice(3).map((x) => String(x).toUpperCase());
          if (flags.includes('NX') && kvStore.has(key)) return null;
          kvStore.set(key, String(cmd[2] ?? ''));
          return 'OK';
        }
        if (op === 'DEL') return kvStore.delete(key) ? 1 : 0;
        if (op === 'EVAL') {
          const script = String(cmd[1] || '');
          const numKeys = Number(cmd[2] || 0);
          if ((numKeys === 3 || numKeys === 4) && script.includes('REV_MISMATCH')) {
            const lockKey = String(cmd[3] || '');
            const revKey = String(cmd[4] || '');
            const stateKey = String(cmd[5] || '');
            const auditKey = numKeys === 4 ? String(cmd[6] || '') : '';
            const argBase = 3 + numKeys;
            const lockTok = String(cmd[argBase] || '');
            const expRev = String(cmd[argBase + 1] || '');
            const snapVal = String(cmd[argBase + 2] || '');
            const nextRev = String(cmd[argBase + 3] || '');
            const auditVal = numKeys === 4 ? String(cmd[argBase + 4] || '') : '';
            const curLock = kvStore.get(lockKey) || '';
            if (lockTok && curLock !== lockTok) return 'LOCK_LOST';
            const curRev = kvStore.get(revKey) || '';
            if (expRev && curRev !== expRev) return `REV_MISMATCH:${curRev}`;
            kvStore.set(stateKey, snapVal);
            if (auditKey && auditVal) kvStore.set(auditKey, auditVal);
            kvStore.set(revKey, nextRev);
            if (lockTok) kvStore.delete(lockKey);
            return 'OK';
          }
          const targetKey = String(cmd[3] || '');
          const expected = String(cmd[4] || '');
          if (kvStore.get(targetKey) === expected) {
            kvStore.delete(targetKey);
            return 1;
          }
          return 0;
        }
        return 'OK';
      };
      try {
        const parsed = JSON.parse(bodyStr);
        if (req.url === '/pipeline' && Array.isArray(parsed)) {
          const outList = parsed.map((c) => ({ result: runCmd(c) }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(outList));
          return;
        }
        const outVal = runCmd(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: outVal }));
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
        }
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevTok = process.env.KV_REST_API_TOKEN;

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'batch11-secret';
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirA, 'a.sqlite'));

    // 1. Login Admin -> bootstrap -> buat periode baru QA11 + form distribusi secara persisten
    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;

    const boot1 = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal(boot1.status, 200);
    const basePeriodsVer = Number(boot1.json.meta?.prp_periods?.version || 1);
    const baseWf = boot1.json.stores.prp_kpi_distribution_v1;
    const baseWfVer = Number(boot1.json.meta?.prp_kpi_distribution_v1?.version || 1);

    const qa11Form = {
      id: 'form_qa11_2027',
      version: 2,
      periodId: 'QA11-2027',
      period: '2027',
      periodLabel: 'Periode Uji QA11',
      structureRevision: 2,
      sections: [
        {
          code: 'A',
          title: 'Perspektif QA11',
          totalWeight: 100,
          isPenaltySection: false,
          items: [
            {
              id: 'QA11_1',
              no: '1',
              indikator: 'Indikator QA11 PRP',
              pics: ['PRP'],
              bobot: 100,
              targetNum: 100,
              satuan: '%',
              calcType: 'single_target',
              subrows: [{ key: 'qa11_prp_v1', label: 'Realisasi' }],
            },
          ],
        },
      ],
      units: [{ email: 'prp.unit@itpln.ac.id', name: 'PRP', picCodes: ['PRP'], role: 'kpi_only' }],
      sentAt: new Date().toISOString(),
    };
    const nextPeriods = [
      { id: 'QA11-2027', label: 'Periode Uji QA11', start: '2026-01-01', end: '2027-12-31', status: 'Active', inputOpen: true },
      { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Archived', inputOpen: false },
    ];

    const pushQa11 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'admin-tab-1',
        expectedVersions: {
          prp_periods: basePeriodsVer,
          prp_kpi_distribution_v1: baseWfVer,
        },
        stores: {
          prp_periods: nextPeriods,
          prp_kpi_distribution_v1: {
            ...baseWf,
            activeFormId: qa11Form.id,
            forms: [...(baseWf.forms || []), qa11Form],
          },
        },
      },
    });
    assert.equal(pushQa11.status, 200, `Push QA11 gagal: ${JSON.stringify(pushQa11.json)}`);
    const newPeriodsVer = Number(pushQa11.json.meta?.prp_periods?.version || 0);
    assert.ok(newPeriodsVer > basePeriodsVer);

    // 2. K1 Optimistic Locking: tab basi yang mencoba menimpa prp_periods dengan versi lama wajib ditolak 409 VERSION_CONFLICT
    const staleOverwrite = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'admin-stale-tab',
        expectedVersions: { prp_periods: basePeriodsVer },
        stores: {
          prp_periods: [
            { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
          ],
        },
      },
    });
    assert.equal(staleOverwrite.status, 409, 'Penulisan basi prp_periods wajib ditolak dengan 409 Conflict');
    assert.equal(staleOverwrite.json.code, 'VERSION_CONFLICT');
    assert.ok(staleOverwrite.json.stores?.prp_periods?.some((p) => p.id === 'QA11-2027'), 'Respons 409 wajib mengembalikan prp_periods server terbaru');

    // 3. K1 Remote CAS Guard: flushDatabaseToRemote dengan expectedRev basi wajib ditolak conflict=true tanpa menimpa snapshot Redis
    const curDb = getDatabase();
    const casConflict = await flushDatabaseToRemote(curDb, { expectedRev: 'rev_stale_old_999', lockToken: '' });
    assert.equal(casConflict.flushed, false);
    assert.equal(casConflict.conflict, true, 'CAS Redis wajib menolak snapshot basi bila revisi remote sudah maju');

    // 4. Kontainer B dingin: PIC PRP login -> wajib menerima QA11 Active + form QA11, DAN data Admin + audit + loginSummary tetap utuh
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirB, 'b.sqlite'));
    const prpLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'prp.unit@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(prpLogin.status, 200);
    const prpToken = prpLogin.json.accessToken;

    const prpBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: prpToken });
    assert.equal(prpBoot.status, 200);
    assert.equal(prpBoot.json.stores.prp_periods.find((p) => p.id === 'QA11-2027')?.status, 'Active', 'PIC wajib melihat periode QA11 berstatus Active');
    assert.ok(
      prpBoot.json.stores.prp_kpi_distribution_v1.forms.some((f) => f.id === 'form_qa11_2027'),
      'PIC wajib menerima formulir distribusi QA11 dari server',
    );

    // Audit & loginSummary di Admin wajib mencatat login Admin & PIC (>= 2 akun, tidak pernah 0)
    const auditAfterLogins = await invokeApi('GET', '/api/v1/audit', { token: adminToken });
    assert.equal(auditAfterLogins.status, 200);
    assert.ok(auditAfterLogins.json.entries.length >= 2, 'Entri audit tidak boleh rollback ke 0 setelah PIC login');
    const adminLoginRow = auditAfterLogins.json.loginSummary.find((u) => u.email === 'admin@itpln.ac.id');
    const prpLoginRow = auditAfterLogins.json.loginSummary.find((u) => u.email === 'prp.unit@itpln.ac.id');
    assert.ok(adminLoginRow?.lastLoginAt && adminLoginRow.loginCount >= 1, 'Rekap login Admin wajib tercatat >= 1');
    assert.ok(prpLoginRow?.lastLoginAt && prpLoginRow.loginCount >= 1, 'Rekap login PIC PRP wajib tercatat >= 1');

    // 5. Broadcast atomik: POST /api/v1/broadcasts sekaligus mencatat prp_notifications_v1 & terkirim ke PIC PRP
    const bcRes = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminToken,
      body: {
        title: 'Siaran Uji Batch 11',
        message: 'Mohon segera cek formulir QA11.',
        priority: 'IMPORTANT',
        targetType: 'USER',
        targetValue: 'prp.unit@itpln.ac.id',
      },
    });
    assert.equal(bcRes.status, 201);
    assert.ok(bcRes.json.stores?.prp_notifications_v1?.some((n) => n.kind === 'BROADCAST' && n.title === 'Siaran Uji Batch 11'));
    const prpBcList = await invokeApi('GET', '/api/v1/broadcasts', { token: prpToken });
    assert.equal(prpBcList.status, 200);
    assert.ok(prpBcList.json.broadcasts.some((b) => b.title === 'Siaran Uji Batch 11'));

    // 6. Sanitasi Judul Ekspor "Periode 2092": meskipun ID internal periode numerik '2092', PDF & Excel wajib menulis label kanonis, BUKAN "Periode 2092"
    const latestBoot = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    const latestPerVer = Number(latestBoot.json.meta?.prp_periods?.version || 1);
    const pushOpaqueId = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'admin-opaque-period',
        expectedVersions: { prp_periods: latestPerVer },
        stores: {
          prp_periods: [
            { id: '2092', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
          ],
        },
      },
    });
    assert.equal(pushOpaqueId.status, 200);

    const pdf2092 = await invokeApi('POST', '/api/v1/reports/kpi/pdf', {
      token: adminToken,
      body: {
        period: '2092',
        title: 'Laporan Eksekutif KPI ITPLN - Periode 2092',
      },
    });
    assert.equal(pdf2092.status, 200);
    const pdfText = pdf2092.buffer.toString('latin1');
    assert.equal(pdfText.includes('Periode 2092'), false, 'Dokumen PDF resmi tidak boleh menampilkan ID mentah "Periode 2092"');
    assert.ok(pdfText.includes('Tahun Akademik 2025/2026'), 'Dokumen PDF resmi wajib menampilkan label periode kanonis');

    const syncCheck = await syncFromRemoteIfNeeded(getDatabase(), { force: true });
    assert.equal(syncCheck.synced, true);
  } finally {
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevTok === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevTok;
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    await new Promise((resolve) => kvServer.close(resolve));
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('Regresi Batch 12 (K1 pelepasan lock atomik & split audit, K2 idempotensi login SPI, K3 klien aktif lintas kontainer, K4 filter Hari Ini, fail-fast kuota KV, & template kosong periode baru)', async () => {
  const { default: http } = await import('node:http');
  const { resetRemoteSyncCache } = await import('../backend/src/services/remotePersistence.js');
  const kvStore = new Map();
  let simulateQuotaError = false;
  let evalSetCount = 0;

  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b12-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-b12-b-'));

  const kvServer = http.createServer((req, res) => {
    let bodyStr = '';
    req.on('data', (chunk) => { bodyStr += chunk; });
    req.on('end', () => {
      const runCmd = (cmd) => {
        const op = String(cmd[0] || '').toUpperCase();
        const key = String(cmd[1] || '');
        if (simulateQuotaError && (op === 'SET' || op === 'EVAL')) {
          throw new Error('ERR max monthly bandwidth exceeded');
        }
        if (op === 'GET') return kvStore.has(key) ? kvStore.get(key) : null;
        if (op === 'MGET') return cmd.slice(1).map((k) => (kvStore.has(String(k)) ? kvStore.get(String(k)) : null));
        if (op === 'SET') {
          const val = String(cmd[2] ?? '');
          const hasNx = cmd.slice(3).some((arg) => String(arg).toUpperCase() === 'NX');
          if (hasNx && kvStore.has(key)) return null;
          kvStore.set(key, val);
          return 'OK';
        }
        if (op === 'DEL') return kvStore.delete(key) ? 1 : 0;
        if (op === 'EVAL') {
          const script = String(cmd[1] || '');
          const numKeys = Number(cmd[2] || 0);
          if (numKeys === 4 && script.includes('REV_MISMATCH')) {
            const lockKey = String(cmd[3] || '');
            const revKey = String(cmd[4] || '');
            const stateKey = String(cmd[5] || '');
            const auditKey = String(cmd[6] || '');
            const lockTok = String(cmd[7] || '');
            const expRev = String(cmd[8] || '');
            const snapVal = String(cmd[9] || '');
            const nextRev = String(cmd[10] || '');
            const auditVal = String(cmd[11] || '');
            const curLock = kvStore.get(lockKey) || '';
            if (lockTok && curLock !== lockTok) return 'LOCK_LOST';
            const curRev = kvStore.get(revKey) || '';
            if (expRev && curRev !== expRev) return `REV_MISMATCH:${curRev}`;
            kvStore.set(stateKey, snapVal);
            if (auditVal) kvStore.set(auditKey, auditVal);
            kvStore.set(revKey, nextRev);
            if (lockTok) kvStore.delete(lockKey);
            evalSetCount += 1;
            return 'OK';
          }
          const targetKey = String(cmd[3] || '');
          const expected = String(cmd[4] || '');
          if (kvStore.get(targetKey) === expected) {
            kvStore.delete(targetKey);
            return 1;
          }
          return 0;
        }
        return 'OK';
      };
      try {
        const parsed = JSON.parse(bodyStr);
        if (req.url === '/pipeline' && Array.isArray(parsed)) {
          const outList = parsed.map((c) => ({ result: runCmd(c) }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(outList));
          return;
        }
        const outVal = runCmd(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: outVal }));
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
        }
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  await new Promise((resolve) => kvServer.listen(0, '127.0.0.1', resolve));
  const kvPort = kvServer.address().port;
  const prevUrl = process.env.KV_REST_API_URL;
  const prevTok = process.env.KV_REST_API_TOKEN;

  try {
    process.env.KV_REST_API_URL = `http://127.0.0.1:${kvPort}`;
    process.env.KV_REST_API_TOKEN = 'batch12-secret';
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirA, 'a.sqlite'));

    // 1. Login Admin -> buat periode blank QA12, aktifkan, buat akun pimpinan uji, kirim broadcast, toggle maintenance beruntun (0x 503!)
    const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.accessToken;
    assert.equal(kvStore.has('performa:itpln:write_lock:v1'), false, 'write_lock wajib sudah dilepas atomik sebelum respons selesai');

    const boot = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
    assert.equal(boot.status, 200);
    const verPeriods = Number(boot.json.meta?.prp_periods?.version || 1);

    // 2. Aktifkan periode baru dengan tableTemplate: 'blank' -> harus menghasilkan form 1 perspektif / 1 indikator (BUKAN 30!)
    const pushBlankPeriod = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'b12-admin',
        expectedVersions: { prp_periods: verPeriods },
        stores: {
          prp_periods: [
            { id: 'PER-QA12', label: 'Periode Uji QA12', start: '2026-01-01', end: '2027-12-31', status: 'Active', inputOpen: true, tableTemplate: 'blank' },
            { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Archived', inputOpen: false },
          ],
        },
      },
    });
    assert.equal(pushBlankPeriod.status, 200, 'Aktivasi periode baru QA12 tidak boleh gagal 503');
    assert.equal(kvStore.has('performa:itpln:write_lock:v1'), false, 'write_lock wajib langsung kosong pasca push periode');
    const qa12Form = (pushBlankPeriod.json.stores?.prp_kpi_distribution_v1?.forms || []).find(
      (f) => String(f.periodId || f.period) === 'PER-QA12',
    );
    assert.ok(qa12Form, 'Periode aktif QA12 wajib memiliki formulir terdistribusi');
    const qa12ItemCount = (qa12Form.sections || []).reduce((acc, s) => acc + (s.items || []).length, 0);
    assert.equal(qa12ItemCount, 1, 'Periode baru dengan tableTemplate=blank wajib mulai dengan 1 indikator kosong, bukan mewarisi 30 indikator');

    // 3. Push identik (no-op) wajib melewatkan penulisan ke Redis (evalSetCount tidak bertambah)
    const evalBeforeNoop = evalSetCount;
    const noopPush = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'b12-admin',
        stores: {
          prp_periods: pushBlankPeriod.json.stores.prp_periods,
        },
      },
    });
    assert.equal(noopPush.status, 200);
    assert.equal(noopPush.json.updatedKeys.length, 0);
    assert.equal(evalSetCount, evalBeforeNoop, 'Push identik tidak boleh menulis ulang snapshot ke Redis');

    // 4. Toggle maintenance ON -> OFF beruntun -> audit mencatat MAINTENANCE_MODE_DIPERBARUI & kunci tidak pernah macet
    const maintOn = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'b12-admin',
        stores: { prp_system_config: { maintenanceMode: true, maintenanceMessage: 'Uji QA12' } },
      },
    });
    assert.equal(maintOn.status, 200);
    assert.equal(kvStore.has('performa:itpln:write_lock:v1'), false);

    const maintOff = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'b12-admin',
        stores: { prp_system_config: { maintenanceMode: false, maintenanceMessage: 'Normal' } },
      },
    });
    assert.equal(maintOff.status, 200);
    assert.equal(kvStore.has('performa:itpln:write_lock:v1'), false);

    // 5. Audit split & gzip terverifikasi di Remote KV
    const rawCoreSnap = kvStore.get('performa:itpln:state_snapshot:v1') || '';
    const rawAuditSnap = kvStore.get('performa:itpln:audit_logs:v1') || '';
    assert.ok(rawCoreSnap.startsWith('gz:'), 'Snapshot inti wajib terkompresi gzip untuk menghemat bandwidth Upstash');
    assert.ok(rawAuditSnap.length > 0, 'Audit log wajib dipisah ke key terpisah performa:itpln:audit_logs:v1');

    // 6. Kontainer B dingin: SPI login 3x berturut-turut dalam <1 detik -> idempotensi mencegah duplikasi LOGIN_BERHASIL
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirB, 'b.sqlite'));
    const spi1 = await invokeApi('POST', '/api/v1/auth/login', { body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' } });
    const spi2 = await invokeApi('POST', '/api/v1/auth/login', { body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' } });
    assert.equal(spi1.status, 200);
    assert.equal(spi2.status, 200);

    // 7. K3: /api/v1/system/status pada kontainer B melaporkan >= 1 klien aktif lintas kontainer (bukan 0!)
    const statusRes = await invokeApi('GET', '/api/v1/system/status', { token: adminToken });
    assert.equal(statusRes.status, 200);
    assert.ok(statusRes.json.realtime.authenticatedClients >= 1, 'Status sistem tidak boleh menampilkan 0 klien ketika sesi aktif sedang terhubung');

    // 8. K4: Filter Audit "Hari Ini" pada kontainer B mengembalikan seluruh entri hari ini termasuk PERIODE_EVALUASI & MAINTENANCE_MODE_DIPERBARUI
    const todayUtc = new Date().toISOString().slice(0, 10);
    const auditToday = await invokeApi('GET', `/api/v1/audit?from=${todayUtc}&to=${todayUtc}&tzOffset=0`, { token: adminToken });
    assert.equal(auditToday.status, 200);
    const actionsToday = auditToday.json.entries.map((e) => e.action);
    assert.ok(actionsToday.includes('PERIODE_EVALUASI'), 'Filter Hari Ini wajib menyertakan PERIODE_EVALUASI yang ter-commit');
    assert.ok(actionsToday.includes('MAINTENANCE_MODE_DIPERBARUI'), 'Filter Hari Ini wajib menyertakan MAINTENANCE_MODE_DIPERBARUI');
    const spiLoginCount = auditToday.json.entries.filter((e) => e.action === 'LOGIN_BERHASIL' && e.actor === 'spi@itpln.ac.id').length;
    assert.equal(spiLoginCount, 1, 'Percobaan login SPI berulang dalam jendela singkat wajib terdeduplikasi (1 entri, bukan 8)');

    // 9. Fail-fast kuota Redis: error kuota Upstash harus gagal cepat (< 2 detik) dengan code REMOTE_STORAGE_ERROR (bukan menyamar sibuk 11 detik)
    simulateQuotaError = true;
    const t0 = Date.now();
    const quotaFailRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminToken,
      body: {
        clientId: 'b12-quota',
        stores: { prp_system_config: { maintenanceMode: true } },
      },
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(quotaFailRes.status, 503);
    assert.equal(quotaFailRes.json.code, 'REMOTE_STORAGE_ERROR', 'Error kuota storage wajib dilaporkan sebagai REMOTE_STORAGE_ERROR, bukan STORAGE_LOCK_BUSY');
    assert.ok(elapsedMs < 3500, `Error kuota storage wajib fail-fast (<3.5s), aktual: ${elapsedMs}ms`);
  } finally {
    if (prevUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = prevUrl;
    if (prevTok === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = prevTok;
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    await new Promise((resolve) => kvServer.close(resolve));
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('Turso Full Parity E2E: split gzip audit, atomic CAS unlock, cross-container concurrent sessions, 5x brute-force lockout, & evidence blobs via real SQLite Hrana /v2/pipeline', async () => {
  const { default: http } = await import('node:http');
  const { DatabaseSync } = await import('node:sqlite');
  const { resetRemoteSyncCache } = await import('../backend/src/services/remotePersistence.js');

  const tursoDb = new DatabaseSync(':memory:');
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-turso-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'performa-turso-b-'));

  const decodeArg = (arg) => {
    if (!arg || arg.type === 'null') return null;
    if (arg.type === 'integer') return Number(arg.value);
    if (arg.type === 'float') return Number(arg.value);
    return String(arg.value ?? '');
  };
  const encodeCell = (val) => {
    if (val === null || val === undefined) return { type: 'null' };
    if (typeof val === 'number' && Number.isInteger(val)) return { type: 'integer', value: String(val) };
    if (typeof val === 'number') return { type: 'float', value: val };
    return { type: 'text', value: String(val) };
  };

  const tursoServer = http.createServer((req, res) => {
    let bodyStr = '';
    req.on('data', (chunk) => { bodyStr += chunk; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer turso-test-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized Turso token' }));
        return;
      }
      try {
        const parsed = JSON.parse(bodyStr || '{}');
        const reqs = Array.isArray(parsed.requests) ? parsed.requests : [];
        const results = [];
        for (const r of reqs) {
          if (r.type === 'close') {
            results.push({ type: 'ok', response: { type: 'close' } });
            continue;
          }
          if (r.type === 'execute') {
            const sql = String(r.stmt?.sql || '').trim();
            const args = Array.isArray(r.stmt?.args) ? r.stmt.args.map(decodeArg) : [];
            if (/^(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)) {
              tursoDb.exec(sql);
              results.push({ type: 'ok', response: { type: 'execute', result: { cols: [], rows: [] } } });
            } else if (/^SELECT\b/i.test(sql)) {
              const stmt = tursoDb.prepare(sql);
              const rawRows = stmt.all(...args);
              const cols = rawRows.length > 0 ? Object.keys(rawRows[0]).map((name) => ({ name })) : [];
              const rows = rawRows.map((row) => Object.values(row).map(encodeCell));
              results.push({ type: 'ok', response: { type: 'execute', result: { cols, rows } } });
            } else {
              tursoDb.prepare(sql).run(...args);
              results.push({ type: 'ok', response: { type: 'execute', result: { cols: [], rows: [] } } });
            }
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ results }));
      } catch (err) {
        try { tursoDb.exec('ROLLBACK'); } catch { /* ignore */ }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ results: [{ type: 'error', error: { message: err.message } }] }));
      }
    });
  });

  await new Promise((resolve) => tursoServer.listen(0, '127.0.0.1', resolve));
  const tursoPort = tursoServer.address().port;

  const prevKvUrl = process.env.KV_REST_API_URL;
  const prevKvTok = process.env.KV_REST_API_TOKEN;
  const prevUpUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpTok = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoTok = process.env.TURSO_AUTH_TOKEN;

  try {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.TURSO_DATABASE_URL = `http://127.0.0.1:${tursoPort}`;
    process.env.TURSO_AUTH_TOKEN = 'turso-test-token';
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirA, 'a.sqlite'));

    // 1. Login Admin di Kontainer A -> membuat 4 tabel Turso termasuk _performa_remote_ephemeral + atomic unlock
    const adminLoginA = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLoginA.status, 200);
    const adminTokenA = adminLoginA.json.accessToken;

    const lockLeftAfterLogin = tursoDb.prepare("SELECT v FROM _performa_remote_meta WHERE k = 'write_lock'").get();
    assert.equal(lockLeftAfterLogin, undefined, 'write_lock Turso wajib dilepas secara atomik di dalam COMMIT');

    // 2. Simpan periode baru & cek split snapshot ('primary' & 'audit_logs') terkompresi gzip
    const bootA = await invokeApi('GET', '/api/v1/bootstrap', { token: adminTokenA });
    assert.equal(bootA.status, 200);
    const savePer = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminTokenA,
      body: {
        clientId: 'turso-admin-a',
        expectedVersions: { prp_periods: Number(bootA.json.meta?.prp_periods?.version || 1) },
        stores: {
          prp_periods: [
            { id: 'PER-TURSO', label: 'Periode Turso 2027', start: '2026-01-01', end: '2027-12-31', status: 'Active', inputOpen: true, tableTemplate: 'blank' },
            { id: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Archived', inputOpen: false },
          ],
        },
      },
    });
    assert.equal(savePer.status, 200);
    const primarySnap = tursoDb.prepare("SELECT payload_json FROM _performa_remote_snapshots WHERE id = 'primary'").get();
    const auditSnap = tursoDb.prepare("SELECT payload_json FROM _performa_remote_snapshots WHERE id = 'audit_logs'").get();
    assert.ok(String(primarySnap?.payload_json || '').startsWith('gz:'), 'Snapshot utama Turso wajib terkompresi gzip');
    assert.ok(String(auditSnap?.payload_json || '').length > 0, 'Audit log Turso wajib tersimpan terpisah pada row audit_logs');

    // 3. Unggah berkas bukti PDF kecil di Kontainer A -> pastikan tersimpan di _performa_remote_blobs & dapat diunduh dari Kontainer B
    const miniPdfB64 = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
    const uploadRes = await invokeApi('POST', '/api/v1/evidence/upload', {
      token: adminTokenA,
      body: {
        fileName: 'uji-turso.pdf',
        dataUrl: `data:application/pdf;base64,${miniPdfB64}`,
        period: 'PER-TURSO',
        indicatorId: 'A_1',
        ownerEmail: 'admin@itpln.ac.id',
      },
    });
    assert.equal(uploadRes.status, 201);
    const uploadedFileId = uploadRes.json.file.fileId;
    const blobRow = tursoDb.prepare('SELECT file_id FROM _performa_remote_blobs WHERE file_id = ?').get(uploadedFileId);
    assert.ok(blobRow, 'Berkas eviden wajib tersimpan di tabel _performa_remote_blobs Turso');

    // 4. Pindah ke Kontainer B dingin -> verifikasi heartbeat sesi ganda lintas kontainer + lockout 5x brute-force!
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(path.join(tmpDirB, 'b.sqlite'));

    // Login Admin kedua di Kontainer B (tanpa logout Kontainer A) -> HARUS mendeteksi sesi ganda dari _performa_remote_ephemeral!
    const adminLoginB = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(adminLoginB.status, 200);
    assert.equal(adminLoginB.json.concurrentSessions?.detected, true, 'Turso wajib mendeteksi sesi ganda aktif lintas kontainer lewat _performa_remote_ephemeral');
    assert.equal(adminLoginB.json.concurrentSessions?.count, 2);

    // Status sistem di Kontainer B wajib menampilkan >= 2 klien aktif & mode remote-turso-synced
    const sysStatB = await invokeApi('GET', '/api/v1/system/status', { token: adminLoginB.json.accessToken });
    assert.equal(sysStatB.status, 200);
    assert.equal(sysStatB.json.database.mode, 'remote-turso-synced');
    assert.ok(sysStatB.json.realtime.authenticatedClients >= 2, 'Status sistem Turso wajib menghitung sesi aktif lintas kontainer');

    // Brute-force lockout 5x lintas kontainer di Turso: 4x salah (401, sisa 4..1), ke-5 terkunci (429), sandi benar pun ditolak (429)!
    const targetEmail = 'bakt.unit@itpln.ac.id';
    for (let i = 1; i <= 4; i += 1) {
      const bad = await invokeApi('POST', '/api/v1/auth/login', {
        body: { email: targetEmail, password: `salah-${i}` },
      });
      assert.equal(bad.status, 401);
      assert.equal(bad.json.remainingAttempts, 5 - i, `Percobaan gagal ke-${i} di Turso wajib menampilkan sisa ${5 - i}`);
    }
    const fifthFail = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: targetEmail, password: 'salah-5' },
    });
    assert.equal(fifthFail.status, 429, 'Percobaan gagal ke-5 di Turso wajib mengunci akun (429)');
    assert.equal(fifthFail.json.locked, true);

    // Sandi benar selama masa kunci di Kontainer B tetap ditolak 429 karena tersimpan di Turso!
    const blockedValid = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: targetEmail, password: 'uji-lokal-saja' },
    });
    assert.equal(blockedValid.status, 429, 'Sandi benar selama lockout Turso wajib tetap ditolak 429 lintas kontainer');

    // Unduh berkas bukti dari Kontainer B dingin -> wajib pulih dari _performa_remote_blobs Turso
    const dlB = await invokeApi('GET', `/api/v1/evidence/file/${encodeURIComponent(uploadedFileId)}`, {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(dlB.status, 200, 'Berkas bukti wajib terunduh utuh dari _performa_remote_blobs di kontainer dingin');
    assert.ok(dlB.buffer.toString('latin1').startsWith('%PDF-1.4'));

    // Regresi Batch 13:
    // (1) Login SPI & Admin wajib tercatat di loginSummary & availableActors (tidak lagi "Belum tercatat login")
    const spiLoginB = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(spiLoginB.status, 200);
    const picLoginB = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(picLoginB.status, 200);

    const auditResB = await invokeApi('GET', '/api/v1/audit?limit=100', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(auditResB.status, 200);
    const adminSummary = (auditResB.json.loginSummary || []).find((r) => r.email === 'admin@itpln.ac.id');
    const spiSummary = (auditResB.json.loginSummary || []).find((r) => r.email === 'spi@itpln.ac.id');
    assert.ok(adminSummary?.lastLoginAt, 'Kartu riwayat login Admin wajib memiliki timestamp login');
    assert.ok(spiSummary?.lastLoginAt, 'Kartu riwayat login SPI wajib memiliki timestamp login');
    assert.ok(
      (auditResB.json.availableActors || []).some((a) => String(a).toLowerCase() === 'spi@itpln.ac.id'),
      'Daftar pelaku filter Audit wajib menyertakan spi@itpln.ac.id',
    );
    assert.ok(
      (auditResB.json.entries || []).some((e) => e.action === 'LOGIN_BERHASIL' && String(e.actor).toLowerCase() === 'spi@itpln.ac.id'),
      'Audit trail wajib mencatat LOGIN_BERHASIL untuk SPI di Turso',
    );

    // (2) Penghitung sesi lintas kontainer wajib menghitung 3 tab aktif (Admin + SPI + PPA) secara konsisten
    // bahkan bila SQLite lokal memiliki last_seen_at yang sudah tua sementara heartbeat Turso masih hidup
    const dbNowB = getDatabase();
    dbNowB.prepare('UPDATE sessions SET last_seen_at = 1 WHERE jti != ?').run(adminLoginB.json.accessToken ? '' : '');
    const statusResB = await invokeApi('GET', '/api/v1/system/status', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(statusResB.status, 200);
    assert.ok(
      statusResB.json.realtime.authenticatedClients >= 3,
      `Penghitung klien realtime wajib >= 3 sesi aktif lintas kontainer, aktual=${statusResB.json.realtime.authenticatedClients}`,
    );
    assert.equal(
      statusResB.json.database.tables.activeSessions,
      statusResB.json.realtime.authenticatedClients,
      'Penghitung activeSessions basis data wajib konsisten dengan realtime.authenticatedClients',
    );

    // (3) Akun uji baru yang dihapus wajib langsung hilang dari GET /api/v1/public/meta (tidak tersisa 29 unit)
    const metaBefore = await invokeApi('GET', '/api/v1/public/meta');
    const countBefore = (metaBefore.json.units || []).length;
    const createQa13 = await invokeApi('POST', '/api/v1/users', {
      token: adminLoginB.json.accessToken,
      body: {
        email: 'qa13-temp@itpln.ac.id',
        name: 'Pimpinan Uji QA13',
        shortName: 'QA13',
        role: 'pimpinan',
        unit: 'Pimpinan Uji QA13',
        status: 'Aktif',
        password: 'PasswordQA13!9',
      },
    });
    assert.equal(createQa13.status, 201);
    const metaWithQa13 = await invokeApi('GET', '/api/v1/public/meta');
    assert.equal((metaWithQa13.json.units || []).length, countBefore + 1);
    const delQa13 = await invokeApi('DELETE', '/api/v1/users/qa13-temp%40itpln.ac.id', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(delQa13.status, 200);
    const metaAfterDel = await invokeApi('GET', '/api/v1/public/meta');
    assert.equal((metaAfterDel.json.units || []).length, countBefore, 'Jumlah unit di /api/v1/public/meta wajib kembali seperti semula setelah hapus akun');
    assert.equal(
      (metaAfterDel.json.units || []).some((u) => u.email === 'qa13-temp@itpln.ac.id'),
      false,
      'Akun QA13 yang sudah dihapus tidak boleh muncul lagi di dropdown login (/api/v1/public/meta)',
    );

    // (4) PDF resmi untuk baris tervalidasi Admin tanpa vonis SPI wajib membedakan "Admin: Disahkan" dan "SPI: Belum Diperiksa"
    const { generateKpiPdfBuffer } = await import('../backend/src/modules/reports/pdfReportGenerator.js');
    const pdfBuf = generateKpiPdfBuffer({
      title: 'Laporan Uji Batch 13',
      period: 'QA13-A',
      unitLabel: 'Rekapitulasi Terkonfirmasi',
      approvalStatus: 'Hanya Data Unit Disahkan Admin',
      printedBy: 'Admin (Admin)',
      totalScore: 89,
      maxScore: 100,
      filledCount: 1,
      totalCount: 1,
      rows: [
        {
          sectionCode: 'A',
          sectionTitle: 'Perspektif Uji',
          code: 'A.1',
          indikator: 'Indikator Tervalidasi',
          picLabel: 'PPA',
          realisasiSummary: '[E3] 90',
          bobot: 100,
          targetLabel: '100 %',
          ratioPercent: 90,
          weightedScore: 90,
          adminValidated: true,
          spiStatusCode: 'BELUM_DIPERIKSA',
          spiStatusLabel: 'Belum Diperiksa',
          evidences: [],
        },
      ],
    });
    const pdfText = pdfBuf.toString('latin1');
    assert.ok(pdfText.includes('Admin: Disahkan'), 'PDF wajib menampilkan label Admin: Disahkan untuk baris tervalidasi');
    assert.ok(
      pdfText.includes('SPI: Belum') && pdfText.includes('Diperiksa'),
      'PDF wajib menampilkan status SPI: Belum Diperiksa secara terpisah dari validasi Admin',
    );

    // Regresi Batch 14:
    // (1) LOGIN_GAGAL & LOGIN_TERKUNCI dari uji brute-force 5x lintas kontainer di atas WAJIB bertahan di Turso audit_logs
    // bahkan setelah kontainer ini sempat menjalankan /realtime/digest (includeAudit: false) sebelum menulis audit baru!
    const digestBeforeMaint = await invokeApi('GET', '/api/v1/realtime/digest', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(digestBeforeMaint.status, 200);

    // Nyalakan maintenance AKTIF lalu matikan NONAKTIF setelah digest (skenario tepat Batch 14)
    const maintOnRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: {
            institutionName: 'Institut Teknologi PLN',
            maintenanceMode: true,
            maintenanceMessage: 'Uji Maintenance Batch 14',
          },
        },
      },
    });
    assert.equal(maintOnRes.status, 200);
    const maintOffRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: {
            institutionName: 'Institut Teknologi PLN',
            maintenanceMode: false,
            maintenanceMessage: 'Uji Maintenance Batch 14',
          },
        },
      },
    });
    assert.equal(maintOffRes.status, 200);

    const auditAll14 = await invokeApi('GET', '/api/v1/audit?limit=200', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(auditAll14.status, 200);
    const auditEntries14 = auditAll14.json.entries || [];
    assert.ok(
      auditEntries14.some((e) => e.action === 'LOGIN_GAGAL' && String(e.actor).toLowerCase() === targetEmail),
      'Audit Turso wajib menyimpan entri LOGIN_GAGAL dari uji brute-force (tidak boleh terhapus oleh split-audit sync)',
    );
    assert.ok(
      auditEntries14.some((e) => e.action === 'LOGIN_TERKUNCI' && String(e.actor).toLowerCase() === targetEmail),
      'Audit Turso wajib menyimpan entri LOGIN_TERKUNCI dari lockout 5x gagal',
    );
    assert.ok(
      auditEntries14.some((e) => e.action === 'MAINTENANCE_MODE_DIPERBARUI' && String(e.detail).includes('AKTIF')),
      'Audit Turso wajib mempertahankan entri MAINTENANCE_MODE_DIPERBARUI (AKTIF)',
    );
    assert.ok(
      auditEntries14.some((e) => e.action === 'MAINTENANCE_MODE_DIPERBARUI' && String(e.detail).includes('NONAKTIF')),
      'Audit Turso wajib mencatat entri MAINTENANCE_MODE_DIPERBARUI (NONAKTIF)',
    );

    // (2) Filter pelaku GET /api/v1/audit?actor=spi@itpln.ac.id wajib hanya mengembalikan entri pelaku tersebut
    const auditSpiOnly = await invokeApi('GET', '/api/v1/audit?actor=spi%40itpln.ac.id&limit=200', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(auditSpiOnly.status, 200);
    assert.ok((auditSpiOnly.json.entries || []).length > 0, 'Filter pelaku SPI wajib mengembalikan minimal 1 entri');
    assert.equal(
      (auditSpiOnly.json.entries || []).every((e) => String(e.actor || '').toLowerCase() === 'spi@itpln.ac.id'),
      true,
      'Filter pelaku Audit Trail tidak boleh menyertakan pelaku lain',
    );

    // (3) PDF resmi Admin (dengan custom body.rows) & SPI wajib menampilkan "SPI: Sesuai Bukti" bila SPI sudah menyimpan pemeriksaan
    const spiSaveFormId = 'form-qa14-pdf';
    const seedWfRes = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_kpi_distribution_v1: {
            activeFormId: spiSaveFormId,
            forms: [
              {
                id: 'form-qa14-old',
                period: 'QA14',
                periodId: 'QA14',
                periodLabel: 'Periode Uji QA14',
                sections: [
                  {
                    code: 'A',
                    title: 'Perspektif QA14',
                    totalWeight: 100,
                    items: [{ id: 'Q14_A1', no: '1', indikator: 'Indikator Lama', primaryPic: 'PPA', pics: ['PPA'], bobot: 100, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'q14_k1', label: 'Realisasi' }] }],
                  },
                ],
                units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
              },
              {
                id: spiSaveFormId,
                period: 'QA14',
                periodId: 'QA14',
                periodLabel: 'Periode Uji QA14',
                sections: [
                  {
                    code: 'A',
                    title: 'Perspektif QA14',
                    totalWeight: 100,
                    items: [{ id: 'Q14_A1', no: '1', indikator: 'Indikator QA14 Terbaru', primaryPic: 'PPA', pics: ['PPA'], bobot: 100, targetNum: 100, satuan: '%', calcType: 'single_target', subrows: [{ key: 'q14_k1', label: 'Realisasi' }] }],
                  },
                ],
                units: [{ email: 'ppa@itpln.ac.id', unit: 'PPA', picCodes: ['PPA'] }],
              },
            ],
            submissions: {
              [`${spiSaveFormId}:ppa@itpln.ac.id`]: {
                formId: spiSaveFormId,
                email: 'ppa@itpln.ac.id',
                unit: 'PPA',
                picCodes: ['PPA'],
                status: 'APPROVED',
                values: { q14_k1: '90' },
                notes: {},
                totalScore: 90,
                submittedAt: new Date().toISOString(),
                reviewedAt: new Date().toISOString(),
              },
            },
            drafts: {},
            evidence: {},
            adminOverrides: {},
            revisions: {},
          },
        },
      },
    });
    assert.equal(seedWfRes.status, 200);

    const spiRelogin14 = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(spiRelogin14.status, 200);
    const spiToken14 = spiRelogin14.json.accessToken;

    const spiInspectRes = await invokeApi('POST', '/api/v1/spi/inspection', {
      token: spiToken14,
      body: {
        formId: spiSaveFormId,
        period: 'QA14',
        indicatorId: 'Q14_A1',
        verificationStatus: 'SESUAI_BUKTI',
        auditNote: 'Bukti lengkap QA14',
      },
    });
    assert.equal(spiInspectRes.status, 200);

    const adminCustomPdfRes = await invokeApi('POST', '/api/v1/reports/kpi/pdf', {
      token: adminLoginB.json.accessToken,
      body: {
        period: 'QA14',
        confirmedOnly: true,
        title: 'Laporan Admin QA14',
        rows: [
          {
            excelCoord: 'E3',
            sectionCode: 'A',
            sectionTitle: 'Perspektif QA14',
            code: 'A.1',
            indikator: 'Indikator QA14 Terbaru',
            picLabel: 'PPA',
            realisasiSummary: '[E3] 90',
            bobot: 100,
            targetLabel: '100 %',
            ratioPercent: 90,
            weightedScore: 90,
            evidences: [],
          },
        ],
      },
    });
    assert.equal(adminCustomPdfRes.status, 200);
    const adminPdfStr = adminCustomPdfRes.buffer.toString('latin1');
    assert.ok(adminPdfStr.includes('SPI: Sesuai Bukti'), 'PDF Admin dengan custom rows wajib menampilkan SPI: Sesuai Bukti');

    const spiServerPdfRes = await invokeApi('POST', '/api/v1/reports/kpi/pdf', {
      token: spiToken14,
      body: {
        period: 'QA14',
        confirmedOnly: true,
        title: 'Laporan SPI QA14',
      },
    });
    assert.equal(spiServerPdfRes.status, 200);
    const spiPdfStr = spiServerPdfRes.buffer.toString('latin1');
    assert.ok(spiPdfStr.includes('SPI: Sesuai Bukti'), 'PDF SPI wajib membaca form terbaru dan menampilkan SPI: Sesuai Bukti');

    // === REGRESI BATCH 15 ===
    // (15.1) POST /api/v1/sync/push mengembalikan digestHash dan Maintenance ON -> OFF menempel pada push pertama
    const maintOn15 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: { institutionName: 'ITPLN', maintenanceMode: true, maintenanceMessage: 'Uji QA15', minimumPasswordLength: 8 },
        },
      },
    });
    assert.equal(maintOn15.status, 200);
    assert.ok(typeof maintOn15.json.digestHash === 'string' && maintOn15.json.digestHash.length > 0, 'sync/push wajib mengembalikan digestHash');
    const maintOff15 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: { institutionName: 'ITPLN', maintenanceMode: false, maintenanceMessage: 'Uji QA15', minimumPasswordLength: 8 },
        },
      },
    });
    assert.equal(maintOff15.status, 200);
    assert.equal(maintOff15.json.stores.prp_system_config.maintenanceMode, false, 'Simpan Maintenance OFF pertama wajib langsung menempel');

    // (15.2) Periode Draft tidak boleh bocor ke akun Pimpinan di /api/v1/bootstrap
    const pushDraftPeriod15 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_periods: [
            { id: 'PER-2026', label: 'Tahun Akademik 2025/2026', status: 'Active', inputOpen: true },
            { id: 'PER-QA15-DRAFT', label: 'Periode Draft Rahasia QA15', status: 'Draft', inputOpen: false, tableTemplate: 'default' },
          ],
        },
      },
    });
    assert.equal(pushDraftPeriod15.status, 200);
    const rektorLogin15 = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'rektor@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(rektorLogin15.status, 200);
    const rektorBoot15 = await invokeApi('GET', '/api/v1/bootstrap', { token: rektorLogin15.json.accessToken });
    assert.equal(rektorBoot15.status, 200);
    const rektorPeriods = rektorBoot15.json.stores?.prp_periods || [];
    assert.equal(
      rektorPeriods.some((p) => String(p.status || '').toLowerCase() === 'draft' || p.id === 'PER-QA15-DRAFT'),
      false,
      'Filter periode Pimpinan tidak boleh membocorkan periode Draft',
    );

    // (15.3) POST /api/v1/broadcasts/deactivate-all menghentikan seluruh siaran aktif dalam satu aksi
    const bc15 = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminLoginB.json.accessToken,
      body: { title: 'Siaran Uji QA15', message: 'Uji hentikan semua', priority: 'INFO', targetType: 'ALL' },
    });
    assert.equal(bc15.status, 201);
    const stopAll15 = await invokeApi('POST', '/api/v1/broadcasts/deactivate-all', {
      token: adminLoginB.json.accessToken,
    });
    assert.equal(stopAll15.status, 200);
    assert.ok(stopAll15.json.stoppedCount >= 1);
    assert.equal((stopAll15.json.broadcasts || []).length, 0);

    // (15.4) POST /api/v1/evidence/verify-link menolak ID Google Drive palsu/pendek
    const fakeDriveRes = await invokeApi('POST', '/api/v1/evidence/verify-link', {
      token: adminLoginB.json.accessToken,
      body: { kind: 'link', url: 'https://drive.google.com/file/d/fake123/view' },
    });
    assert.equal(fakeDriveRes.status, 400);
    assert.equal(fakeDriveRes.json.valid, false);

    // (15.5) POST /api/v1/auth/sessions/revoke-all memutus semua sesi termasuk sesi saat ini
    const revokeAllRes = await invokeApi('POST', '/api/v1/auth/sessions/revoke-all', {
      token: rektorLogin15.json.accessToken,
    });
    assert.equal(revokeAllRes.status, 200);
    assert.equal(revokeAllRes.json.liveCount, 0);
    const meAfterRevokeAll = await invokeApi('GET', '/api/v1/auth/me', {
      token: rektorLogin15.json.accessToken,
    });
    assert.equal(meAfterRevokeAll.status, 401, 'Token sesi saat ini wajib langsung tidak berlaku setelah Keluar dari Semua Sesi');

    // === REGRESI BATCH 16 ===
    // (16.1) Siaran uji QA13 lama & siaran tanpa expiresAt yang berusia > 72 jam tidak boleh tampil ke unit/SPI/Admin
    const freshBc16 = await invokeApi('POST', '/api/v1/broadcasts', {
      token: adminLoginB.json.accessToken,
      body: { title: 'Siaran Normal Batch 16', message: 'Uji TTL default 72 jam', priority: 'INFO', targetType: 'ALL' },
    });
    assert.equal(freshBc16.status, 201);
    assert.ok(Boolean(freshBc16.json.broadcast?.expiresAt), 'Siaran baru wajib memiliki expiresAt default (72 jam)');
    const dbInst16 = getDatabase();
    const staleDateIso = new Date(Date.now() - 96 * 60 * 60 * 1000).toISOString();
    dbInst16.prepare(`
      INSERT INTO broadcasts (id, title, message, priority, target_type, target_value, action_url, action_label, sender_email, sender_name, active, created_at, expires_at)
      VALUES ('bc_qa13_stale_test', 'Siaran Uji QA13 Lama', 'Banner sisa QA13', 'URGENT', 'ALL', '', '/internal', 'Buka', 'admin@itpln.ac.id', 'Admin', 1, ?, NULL)
    `).run(staleDateIso);
    const listBc16 = await invokeApi('GET', '/api/v1/broadcasts', { token: adminLoginB.json.accessToken });
    assert.equal(listBc16.status, 200);
    assert.equal(
      (listBc16.json.broadcasts || []).some((b) => b.id === 'bc_qa13_stale_test'),
      false,
      'Siaran basi (>72 jam tanpa expiresAt) tidak boleh muncul sebagai siaran aktif',
    );
    await invokeApi('POST', '/api/v1/broadcasts/deactivate-all', { token: adminLoginB.json.accessToken });

    // (16.2) Pengeluaran sesi non-Admin yang sudah login saat Mode Pemeliharaan diaktifkan
    const ppaPreMaint = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(ppaPreMaint.status, 200);
    const ppaPreToken = ppaPreMaint.json.accessToken;
    const enableMaint16 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: {
            institutionName: 'ITPLN',
            maintenanceMode: true,
            maintenanceMessage: 'Pemeliharaan Terjadwal Batch 16',
            minimumPasswordLength: 8,
          },
        },
      },
    });
    assert.equal(enableMaint16.status, 200);
    // Sesi PPA yang sudah login sebelum maintenance wajib langsung ditolak 503 MAINTENANCE_MODE di digest, bootstrap, & me
    const ppaDigestMaint = await invokeApi('GET', '/api/v1/realtime/digest', { token: ppaPreToken });
    assert.equal(ppaDigestMaint.status, 503);
    assert.equal(ppaDigestMaint.json.code, 'MAINTENANCE_MODE');
    const ppaBootMaint = await invokeApi('GET', '/api/v1/bootstrap', { token: ppaPreToken });
    assert.equal(ppaBootMaint.status, 503);
    assert.equal(ppaBootMaint.json.code, 'MAINTENANCE_MODE');
    const ppaMeMaint = await invokeApi('GET', '/api/v1/auth/me', { token: ppaPreToken });
    assert.equal(ppaMeMaint.status, 503);
    assert.equal(ppaMeMaint.json.code, 'MAINTENANCE_MODE');
    // Sesi Admin sendiri wajib tetap aktif (200 OK) selama maintenance
    const adminMeMaint = await invokeApi('GET', '/api/v1/auth/me', { token: adminLoginB.json.accessToken });
    assert.equal(adminMeMaint.status, 200);
    // Matikan maintenance -> sesi PPA lama tetap tercabut (401) dan login baru PPA kembali berhasil (200)
    const disableMaint16 = await invokeApi('POST', '/api/v1/sync/push', {
      token: adminLoginB.json.accessToken,
      body: {
        stores: {
          prp_system_config: {
            institutionName: 'ITPLN',
            maintenanceMode: false,
            maintenanceMessage: 'Pemeliharaan Terjadwal Batch 16',
            minimumPasswordLength: 8,
          },
        },
      },
    });
    assert.equal(disableMaint16.status, 200);
    const ppaOldAfterOff = await invokeApi('GET', '/api/v1/auth/me', { token: ppaPreToken });
    assert.equal(ppaOldAfterOff.status, 401, 'Sesi non-Admin yang dicabut saat maintenance wajib tetap tidak berlaku setelah maintenance selesai');
    const ppaNewAfterOff = await invokeApi('POST', '/api/v1/auth/login', {
      body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
    });
    assert.equal(ppaNewAfterOff.status, 200, 'Login baru non-Admin wajib kembali berhasil setelah maintenance dinonaktifkan');
  } finally {
    if (prevKvUrl === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = prevKvUrl;
    if (prevKvTok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = prevKvTok;
    if (prevUpUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = prevUpUrl;
    if (prevUpTok === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = prevUpTok;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL; else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoTok === undefined) delete process.env.TURSO_AUTH_TOKEN; else process.env.TURSO_AUTH_TOKEN = prevTursoTok;
    resetRemoteSyncCache();
    closeDatabase();
    getDatabase(':memory:');
    tursoDb.close();
    await new Promise((resolve) => tursoServer.close(resolve));
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('Regresi Batch 17 (#1 hapus berkas draf yatim, #5 dedup unit SPI, #6 status/catatan/akses file Co-PIC, #7 label periode & manifest CSV SPI lengkap, #8 public/meta maintenance OFF)', async () => {
  closeDatabase();
  getDatabase(':memory:');

  const adminLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'admin@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  const ppaLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'ppa@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const baktLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bakt@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const bagLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bag@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const wbsLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'wbs@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const bkuLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'bku@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  const spiLogin = await invokeApi('POST', '/api/v1/auth/login', {
    body: { email: 'spi@itpln.ac.id', password: 'uji-lokal-saja' },
  });
  assert.equal(ppaLogin.status, 200);
  assert.equal(baktLogin.status, 200);
  assert.equal(bagLogin.status, 200);
  assert.equal(wbsLogin.status, 200);
  assert.equal(bkuLogin.status, 200);
  assert.equal(spiLogin.status, 200);

  // (#5) Buat akun PIC duplikat untuk PPA -> totalUnits di ringkasan validasi SPI wajib tetap 17 (bukan 18)
  const createDupPpa = await invokeApi('POST', '/api/v1/users', {
    token: adminToken,
    body: {
      name: 'PPA Staf Duplikat',
      email: 'ppa-staf-17@itpln.ac.id',
      unit: 'Bagian PPA (Staf)',
      role: 'kpi_only',
      picCodes: ['PPA'],
      password: 'Password17!',
    },
  });
  assert.equal(createDupPpa.status, 201);

  const bootAdmin = await invokeApi('GET', '/api/v1/bootstrap', { token: adminToken });
  assert.equal(bootAdmin.status, 200);
  const wf0 = bootAdmin.json.stores.prp_kpi_distribution_v1;
  const form0 = wf0.forms[0];
  assert.ok(form0 && form0.id);

  const spiBootDup = await invokeApi('GET', '/api/v1/bootstrap', { token: spiLogin.json.accessToken });
  assert.equal(spiBootDup.status, 200);
  const spiValSummary = spiBootDup.json.stores.prp_kpi_distribution_v1.forms[0].renbangValidationSummary;
  assert.equal(spiValSummary.totalUnits, 17, '#5: Duplikasi akun PIC tidak boleh menggelembungkan penghitung unit SPI menjadi 18');

  // (#1) PPA unggah berkas PDF lalu Kosongkan Draf (_clearedEvidenceKeys) -> berkas PENDING terhapus dari evidence & tabel evidence_files
  const minimalPdfB64 = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'utf8').toString('base64');
  const uploadPpa = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: ppaLogin.json.accessToken,
    body: {
      formId: form0.id,
      period: form0.period || '2026',
      indicatorId: 'A_1a',
      fileName: 'draft-ppa-b17.pdf',
      fileType: 'application/pdf',
      dataUrl: `data:application/pdf;base64,${minimalPdfB64}`,
    },
  });
  assert.equal(uploadPpa.status, 201);
  const ppaFileId = uploadPpa.json.file.fileId;
  const ppaKey = `${form0.id}:ppa@itpln.ac.id`;

  const savePpaDraft = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaLogin.json.accessToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form0],
          drafts: {
            [ppaKey]: {
              formId: form0.id,
              email: 'ppa@itpln.ac.id',
              unit: 'PPA',
              picCodes: ['PPA'],
              values: { a_1a_num: '1800', a_1a_den: '2000' },
              notes: { A_1a: 'Catatan sementara PPA' },
            },
          },
          evidence: {
            [ppaKey]: [{
              id: 'ev-ppa-b17-1',
              indicatorId: 'A_1a',
              kind: 'file',
              label: 'Berkas Draf PPA',
              fileId: ppaFileId,
              fileName: 'draft-ppa-b17.pdf',
              fileUrl: `/api/v1/evidence/file/${ppaFileId}`,
              status: 'PENDING',
            }],
          },
        },
      },
    },
  });
  assert.equal(savePpaDraft.status, 200);

  const clearPpaDraft = await invokeApi('POST', '/api/v1/sync/push', {
    token: ppaLogin.json.accessToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          forms: [form0],
          drafts: {},
          evidence: {},
          _clearedDraftKeys: [ppaKey],
          _clearedEvidenceKeys: [ppaKey],
        },
      },
    },
  });
  assert.equal(clearPpaDraft.status, 200);
  const ppaBootAfterClear = await invokeApi('GET', '/api/v1/bootstrap', { token: ppaLogin.json.accessToken });
  assert.equal(ppaBootAfterClear.json.stores.prp_kpi_distribution_v1.drafts[ppaKey], undefined, '#1: Draf PPA wajib bersih di server');
  assert.equal((ppaBootAfterClear.json.stores.prp_kpi_distribution_v1.evidence[ppaKey] || []).length, 0, '#1: Bukti PENDING PPA wajib terhapus');
  const orphanFileCheck = await invokeApi('GET', `/api/v1/evidence/file/${ppaFileId}`, { token: adminToken });
  assert.equal(orphanFileCheck.status, 404, '#1: Berkas yatim yang dihapus saat Kosongkan Draf wajib dibersihkan dari server');

  // (#6) BAKT unggah berkas di A_1b (Co-PIC: BAG) & WBS unggah berkas di D_5 (Co-PIC: SPI)
  const uploadBakt = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: baktLogin.json.accessToken,
    body: {
      formId: form0.id,
      period: form0.period || '2026',
      indicatorId: 'A_1b',
      fileName: 'eviden-bakt-a1b.pdf',
      fileType: 'application/pdf',
      dataUrl: `data:application/pdf;base64,${minimalPdfB64}`,
    },
  });
  assert.equal(uploadBakt.status, 201);
  const baktFileId = uploadBakt.json.file.fileId;

  const uploadWbs = await invokeApi('POST', '/api/v1/evidence/upload', {
    token: wbsLogin.json.accessToken,
    body: {
      formId: form0.id,
      period: form0.period || '2026',
      indicatorId: 'D_5',
      fileName: 'eviden-wbs-d5.pdf',
      fileType: 'application/pdf',
      dataUrl: `data:application/pdf;base64,${minimalPdfB64}`,
    },
  });
  assert.equal(uploadWbs.status, 201);
  const wbsFileId = uploadWbs.json.file.fileId;

  const baktKey = `${form0.id}:bakt@itpln.ac.id`;
  const wbsKey = `${form0.id}:wbs@itpln.ac.id`;
  const nowIso = new Date().toISOString();

  // Sebelum BAKT disahkan (masih SUBMITTED), BAG (Co-PIC) tidak boleh mengunduh berkas BAKT
  const pushPreApprove = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_kpi_distribution_v1: {
          ...wf0,
          forms: [{ ...form0, periodLabel: 'Periode Evaluasi Baru (3)' }],
          submissions: {
            [baktKey]: {
              formId: form0.id,
              email: 'bakt@itpln.ac.id',
              unit: 'BAKT',
              picCodes: ['BAKT'],
              status: 'SUBMITTED',
              values: { a_1b_num: '95', a_1b_den: '100' },
              notes: { A_1b: 'Catatan BAKT belum disahkan' },
              submittedAt: nowIso,
            },
          },
          evidence: {
            [baktKey]: [{
              id: 'ev-bakt-b17',
              indicatorId: 'A_1b',
              kind: 'file',
              label: 'Bukti BAKT A.1b',
              fileId: baktFileId,
              fileName: 'eviden-bakt-a1b.pdf',
              fileUrl: `/api/v1/evidence/file/${baktFileId}`,
              status: 'PENDING',
            }],
          },
        },
      },
    },
  });
  assert.equal(pushPreApprove.status, 200);
  const bagFilePre = await invokeApi('GET', `/api/v1/evidence/file/${baktFileId}`, { token: bagLogin.json.accessToken });
  assert.equal(bagFilePre.status, 403, '#6: Co-PIC tidak boleh mengunduh berkas sebelum PIC Utama disahkan Admin');

  // Sahkan PPA (A_1a tanpa file), BAKT (A_1b dengan file), dan WBS (D_5 dengan file) + rename periode dari "Periode Evaluasi Baru (3)" ke "Tahun Akademik 2025/2026"
  const pushApprovedAll = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: {
      stores: {
        prp_periods: [
          { id: '2026', year: '2026', label: 'Tahun Akademik 2025/2026', start: '2025-08-01', end: '2026-12-31', status: 'Active', inputOpen: true },
          { id: '2024/2025', year: '2024/2025', label: 'Tahun Akademik 2024/2025', start: '2024-08-01', end: '2025-07-31', status: 'Archived', inputOpen: false },
        ],
        prp_kpi_distribution_v1: {
          ...pushPreApprove.json.stores.prp_kpi_distribution_v1,
          submissions: {
            [ppaKey]: {
              formId: form0.id,
              email: 'ppa@itpln.ac.id',
              unit: 'PPA',
              picCodes: ['PPA'],
              status: 'APPROVED',
              values: { a_1a_num: '2000', a_1a_den: '2000' },
              notes: { A_1a: 'Realisasi PPA 100%' },
              submittedAt: nowIso,
              reviewedAt: nowIso,
            },
            [baktKey]: {
              formId: form0.id,
              email: 'bakt@itpln.ac.id',
              unit: 'BAKT',
              picCodes: ['BAKT'],
              status: 'APPROVED',
              values: { a_1b_num: '95', a_1b_den: '100' },
              notes: { A_1b: 'Catatan BAKT disahkan Admin' },
              submittedAt: nowIso,
              reviewedAt: nowIso,
            },
            [wbsKey]: {
              formId: form0.id,
              email: 'wbs@itpln.ac.id',
              unit: 'WBS',
              picCodes: ['WBS'],
              status: 'APPROVED',
              values: { d_5_unfollowed: '0', d_5_total: '10' },
              notes: { D_5: 'Seluruh temuan ditindaklanjuti' },
              submittedAt: nowIso,
              reviewedAt: nowIso,
            },
          },
          evidence: {
            [baktKey]: [{
              id: 'ev-bakt-b17',
              indicatorId: 'A_1b',
              kind: 'file',
              label: 'Bukti BAKT A.1b',
              fileId: baktFileId,
              fileName: 'eviden-bakt-a1b.pdf',
              fileUrl: `/api/v1/evidence/file/${baktFileId}`,
              status: 'VERIFIED',
            }],
            [wbsKey]: [{
              id: 'ev-wbs-b17',
              indicatorId: 'D_5',
              kind: 'file',
              label: 'Bukti WBS D.5',
              fileId: wbsFileId,
              fileName: 'eviden-wbs-d5.pdf',
              fileUrl: `/api/v1/evidence/file/${wbsFileId}`,
              status: 'VERIFIED',
            }],
          },
        },
      },
    },
  });
  assert.equal(pushApprovedAll.status, 200);

  // (#6) Setelah BAKT disahkan, BAG (Co-PIC A_1b) menerima sharedNotes, sharedEvidenceByItem, sharedContributorsByItem, & 200 OK file download; BKU (bukan Co-PIC) tetap 403!
  const bagBootPost = await invokeApi('GET', '/api/v1/bootstrap', { token: bagLogin.json.accessToken });
  assert.equal(bagBootPost.status, 200);
  const bagForm = bagBootPost.json.stores.prp_kpi_distribution_v1.forms[0];
  assert.equal(bagForm.sharedNotes?.A_1b, 'Catatan BAKT disahkan Admin', '#6: Co-PIC wajib menerima catatan resmi PIC Utama');
  assert.equal(bagForm.sharedContributorsByItem?.A_1b?.status, 'APPROVED', '#6: Co-PIC wajib menerima status APPROVED PIC Utama');
  assert.equal((bagForm.sharedEvidenceByItem?.A_1b || []).length, 1, '#6: Co-PIC wajib menerima daftar bukti resmi PIC Utama');

  const bagFilePost = await invokeApi('GET', `/api/v1/evidence/file/${baktFileId}`, { token: bagLogin.json.accessToken });
  assert.equal(bagFilePost.status, 200, '#6: Co-PIC wajib bisa melihat/mengunduh berkas bukti PIC Utama yang telah disahkan');
  const bkuFileBlocked = await invokeApi('GET', `/api/v1/evidence/file/${baktFileId}`, { token: bkuLogin.json.accessToken });
  assert.equal(bkuFileBlocked.status, 403, '#6: Unit non-Co-PIC wajib tetap diblokir 403');

  // (#7) SPI memeriksa A_1a (tanpa file), A_1b, dan D_5 -> arsip ZIP SPI memakai nama periode live (bukan Periode_Evaluasi_Baru_(3)) & MANIFEST_EVIDEN.csv memuat D.5, A.1b, DAN A.1a!
  const spiInspectA1a = await invokeApi('POST', '/api/v1/spi/inspection', {
    token: spiLogin.json.accessToken,
    body: { formId: form0.id, indicatorId: 'A_1a', verificationStatus: 'SESUAI_BUKTI' },
  });
  const spiInspectA1b = await invokeApi('POST', '/api/v1/spi/inspection', {
    token: spiLogin.json.accessToken,
    body: { formId: form0.id, indicatorId: 'A_1b', verificationStatus: 'SESUAI_BUKTI' },
  });
  const spiInspectD5 = await invokeApi('POST', '/api/v1/spi/inspection', {
    token: spiLogin.json.accessToken,
    body: { formId: form0.id, indicatorId: 'D_5', verificationStatus: 'SESUAI_BUKTI' },
  });
  assert.equal(spiInspectA1a.status, 200);
  assert.equal(spiInspectA1b.status, 200);
  assert.equal(spiInspectD5.status, 200);

  const spiZipRes = await invokeApi('GET', `/api/v1/evidence/archive?formId=${encodeURIComponent(form0.id)}`, {
    token: spiLogin.json.accessToken,
  });
  assert.equal(spiZipRes.status, 200);
  const contentDisp = String(spiZipRes.headers['content-disposition'] || '');
  assert.ok(!contentDisp.includes('Periode_Evaluasi_Baru'), `#7: Nama ZIP tidak boleh membocorkan nama periode basi (${contentDisp})`);
  assert.match(contentDisp, /Tahun[-_]Akademik[-_]2025[-_]2026/i, `#7: Nama ZIP wajib memakai nama periode live (${contentDisp})`);
  const zipText = spiZipRes.buffer.toString('utf8');
  assert.ok(zipText.includes('MANIFEST_EVIDEN.csv'), '#7: Arsip ZIP SPI wajib menyertakan MANIFEST_EVIDEN.csv');
  assert.ok(zipText.includes('A.1a'), '#7: MANIFEST_EVIDEN.csv SPI wajib memuat baris A.1a yang divalidasi');
  assert.ok(zipText.includes('A.1b'), '#7: MANIFEST_EVIDEN.csv SPI wajib memuat baris A.1b yang divalidasi');
  assert.ok(zipText.includes('D.5'), '#7: MANIFEST_EVIDEN.csv SPI wajib memuat baris D.5 yang divalidasi');

  // (#8) Toggle maintenance ON lalu OFF -> /api/v1/public/meta wajib segera melaporkan maintenanceMode: false
  const maintOn = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_system_config: { institutionName: 'ITPLN', maintenanceMode: true, maintenanceMessage: 'Uji Maintenance B17' } } },
  });
  assert.equal(maintOn.status, 200);
  const metaOn = await invokeApi('GET', '/api/v1/public/meta');
  assert.equal(metaOn.status, 200);
  assert.equal(metaOn.json.maintenanceMode, true);

  const maintOff = await invokeApi('POST', '/api/v1/sync/push', {
    token: adminToken,
    body: { stores: { prp_system_config: { institutionName: 'ITPLN', maintenanceMode: false, maintenanceMessage: 'Uji Maintenance B17' } } },
  });
  assert.equal(maintOff.status, 200);
  const metaOff = await invokeApi('GET', '/api/v1/public/meta');
  assert.equal(metaOff.status, 200);
  assert.equal(metaOff.json.maintenanceMode, false, '#8: /api/v1/public/meta wajib segera melaporkan maintenanceMode=false');
});
