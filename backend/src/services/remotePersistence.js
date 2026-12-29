/**
 * Adaptor Persistensi Jarak Jauh Lintas-Kontainer untuk Serverless (Vercel / Multi-Instance).
 *
 * Tanpa dependensi eksternal (murni Node 24 fetch + SQLite WAL):
 * 1. Mendukung Upstash Redis / Vercel KV REST API (UPSTASH_REDIS_REST_URL / KV_REST_API_URL)
 * 2. Mendukung Turso / LibSQL HTTP Pipeline API (TURSO_DATABASE_URL / LIBSQL_URL)
 * 3. Mendukung Vercel Blob (BLOB_READ_WRITE_TOKEN) atau penyimpanan biner remote untuk berkas bukti
 *
 * Cara kerja konsistensi multi-kontainer:
 * - Setiap permintaan API memeriksa nomor revisi remote (ringan ~10-20ms).
 * - Jika kontainer lain menulis perubahan (mis. buat akun qatest3, pengajuan unit, kunci final,
 *   tenggat, broadcast, periode baru), kontainer ini langsung menyinkronkan SQLite lokal sebelum
 *   menjawab permintaan.
 * - Setelah setiap mutasi berhasil di SQLite, perubahan langsung di-commit ke remote + revisi dinaikkan.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const REMOTE_REV_KEY = 'performa:itpln:state_rev:v1';
const REMOTE_STATE_KEY = 'performa:itpln:state_snapshot:v1';
const REMOTE_AUDIT_KEY = 'performa:itpln:audit_logs:v1';
const REMOTE_BLOB_PREFIX = 'performa:itpln:evblob:v1:';
const REMOTE_WRITE_LOCK_KEY = 'performa:itpln:write_lock:v1';
const REMOTE_SESSION_HB_PREFIX = 'performa:itpln:sess_hb:v1:';
const REMOTE_SESSION_REVOKED_PREFIX = 'performa:itpln:sess_revoked:v1:';
const REMOTE_LOGIN_FAIL_PREFIX = 'performa:itpln:login_fail:v1:';
const REMOTE_LOGIN_LOCK_PREFIX = 'performa:itpln:login_lock:v1:';
const REMOTE_SSE_TICKET_PREFIX = 'performa:itpln:sse_ticket:v1:';
const TURSO_META_TABLE = '_performa_remote_meta';
const TURSO_SNAP_TABLE = '_performa_remote_snapshots';
const TURSO_BLOB_TABLE = '_performa_remote_blobs';
const TURSO_EPHEMERAL_TABLE = '_performa_remote_ephemeral';

// Prefix default produksi tetap kosong agar key/tabel eksisting (performa:itpln:*, _performa_remote_*) tidak ter-orphan.
export function resolveRemoteKeyNamespace(env = process.env) {
  const explicit = String(env?.REMOTE_KEY_PREFIX || '').trim().replace(/[^a-zA-Z0-9:_-]/g, '');
  if (explicit) return explicit.endsWith(':') ? explicit : `${explicit}:`;
  const vercelEnv = String(env?.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'preview') return 'preview:';
  if (vercelEnv === 'development') return 'dev:';
  return '';
}

function rk(baseKey) {
  const ns = resolveRemoteKeyNamespace();
  return ns ? `${ns}${baseKey}` : baseKey;
}

function tt(baseTable) {
  const ns = resolveRemoteKeyNamespace().replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return ns ? `${ns}_${baseTable}` : baseTable;
}

export function isTrustedVercelBlobUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host.endsWith('.')) return false;
    return host === 'blob.vercel-storage.com' || host.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

let lastSyncedRev = '';
let lastSyncedAuditHead = '';
let lastSeenRemoteAuditHead = '';
let lastFlushedCoreHash = '';
let lastSyncedAt = null;
let lastSyncError = '';
let tursoSchemaReadyKey = '';
let localStateDirty = false;
let hydrateInFlight = null;
let localMutationTail = Promise.resolve();
let localWriteEpoch = 0;
let postImportMigrationHook = null;

export function registerPostImportMigrationHook(fn) {
  postImportMigrationHook = typeof fn === 'function' ? fn : null;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLocalMutationSlot() {
  let releaseLocal = () => {};
  const nextGate = new Promise((resolve) => {
    releaseLocal = resolve;
  });
  const prevGate = localMutationTail;
  localMutationTail = prevGate.then(() => nextGate);
  await prevGate;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      releaseLocal();
    }
  };
}

function resolveKvConfig() {
  const url = String(
    process.env.KV_REST_API_URL
    || process.env.UPSTASH_REDIS_REST_URL
    || '',
  ).trim().replace(/\/+$/, '');
  const token = String(
    process.env.KV_REST_API_TOKEN
    || process.env.UPSTASH_REDIS_REST_TOKEN
    || '',
  ).trim();
  if (url && token) {
    return { provider: 'remote-kv-synced', url, token };
  }
  return null;
}

function resolveTursoConfig() {
  const rawUrl = String(
    process.env.TURSO_DATABASE_URL
    || process.env.LIBSQL_URL
    || '',
  ).trim();
  const token = String(
    process.env.TURSO_AUTH_TOKEN
    || process.env.LIBSQL_AUTH_TOKEN
    || '',
  ).trim();
  if (!rawUrl || !token) return null;
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  if (isProd && /^(ws|http):\/\//i.test(rawUrl)) {
    throw new Error('Konfigurasi Turso tidak aman: protokol plaintext ws:// atau http:// ditolak pada lingkungan produksi.');
  }
  const httpUrl = rawUrl
    .replace(/^libsql:\/\//i, 'https://')
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/+$/, '');
  return { provider: 'remote-turso-synced', url: httpUrl, token };
}

export function getRemotePersistenceConfig() {
  const prefer = String(process.env.REMOTE_STORAGE_PROVIDER || '').trim().toLowerCase();
  if (prefer === 'turso') {
    return resolveTursoConfig() || resolveKvConfig() || null;
  }
  return resolveKvConfig() || resolveTursoConfig() || null;
}

export function isRemotePersistenceEnabled() {
  return Boolean(getRemotePersistenceConfig());
}

export function getRemotePersistenceStatus() {
  const cfg = getRemotePersistenceConfig();
  return {
    enabled: Boolean(cfg),
    provider: cfg ? cfg.provider : null,
    syncedRev: lastSyncedRev || null,
    lastSyncedAt,
    lastError: lastSyncError || '',
  };
}

export function resetRemoteSyncCache() {
  lastSyncedRev = '';
  lastSyncedAuditHead = '';
  lastSeenRemoteAuditHead = '';
  lastFlushedCoreHash = '';
  lastSyncedAt = null;
  lastSyncError = '';
  tursoSchemaReadyKey = '';
  localStateDirty = false;
  hydrateInFlight = null;
}

export function markLocalStateDirty() {
  localStateDirty = true;
}

export function isLocalStateDirty() {
  return localStateDirty;
}

export function invalidateRemoteSyncCache() {
  lastSyncedRev = '';
  lastSyncedAuditHead = '';
  lastSeenRemoteAuditHead = '';
  lastFlushedCoreHash = '';
}

function isFatalKvStorageErrorMessage(message = '') {
  const txt = String(message || '');
  return /max daily request|max monthly|max request size|max data size|quota|limit exceeded|NOPERM|READONLY|WRONGPASS|HTTP (401|403|413|429)\b/i.test(txt);
}

function resolveVercelBlobToken() {
  return String(process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

async function kvCommand(cfg, args, timeoutMs = 8000) {
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 8000)),
  });
  if (!res.ok) {
    const errPayload = await res.json().catch(() => null);
    const errDetail = errPayload?.error ? `: ${String(errPayload.error)}` : '';
    throw new Error(`Remote KV HTTP ${res.status}${errDetail}`);
  }
  const data = await res.json();
  if (data?.error) {
    throw new Error(String(data.error));
  }
  return data?.result ?? null;
}

async function kvPipeline(cfg, commands, timeoutMs = 10000) {
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(Math.max(1500, Number(timeoutMs) || 10000)),
  });
  if (!res.ok) {
    const errPayload = await res.json().catch(() => null);
    const errDetail = errPayload?.error ? `: ${String(errPayload.error)}` : '';
    throw new Error(`Remote KV pipeline HTTP ${res.status}${errDetail}`);
  }
  const data = await res.json();
  if (!Array.isArray(data) || data.length !== commands.length) {
    throw new Error('Remote KV pipeline response mismatch');
  }
  for (const item of data) {
    if (item?.error) throw new Error(String(item.error));
  }
  return data.map((item) => item?.result ?? null);
}

async function tursoPipeline(cfg, statements) {
  const requests = statements.map((stmt) => ({
    type: 'execute',
    stmt: {
      sql: stmt.sql,
      ...(Array.isArray(stmt.args) && stmt.args.length > 0
        ? {
            args: stmt.args.map((val) => {
              if (val === null || val === undefined) return { type: 'null' };
              if (typeof val === 'number' && Number.isInteger(val)) return { type: 'integer', value: String(val) };
              if (typeof val === 'number') return { type: 'float', value: val };
              return { type: 'text', value: String(val) };
            }),
          }
        : {}),
    },
  }));
  requests.push({ type: 'close' });

  const res = await fetch(`${cfg.url}/v2/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = '';
    if (errText) {
      try {
        const parsed = JSON.parse(errText);
        detail = String(parsed?.error || parsed?.message || errText).slice(0, 220);
      } catch {
        detail = errText.slice(0, 220);
      }
    }
    throw new Error(detail ? `Turso HTTP ${res.status}: ${detail}` : `Turso HTTP ${res.status}`);
  }
  const data = await res.json();
  const results = Array.isArray(data?.results) ? data.results : [];
  for (const item of results) {
    if (item?.type === 'error') {
      throw new Error(item?.error?.message || 'Turso pipeline error');
    }
  }
  return results.map((item) => item?.response?.result || null);
}

async function ensureTursoTables(cfg) {
  const metaTable = tt(TURSO_META_TABLE);
  const snapTable = tt(TURSO_SNAP_TABLE);
  const blobTable = tt(TURSO_BLOB_TABLE);
  const ephTable = tt(TURSO_EPHEMERAL_TABLE);
  const schemaKey = `${cfg.url}|${metaTable}`;
  if (tursoSchemaReadyKey === schemaKey) return;
  const idxName = tt('idx_performa_ephemeral_exp');
  await tursoPipeline(cfg, [
    {
      sql: `CREATE TABLE IF NOT EXISTS ${metaTable} (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS ${snapTable} (id TEXT PRIMARY KEY, rev TEXT NOT NULL, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS ${blobTable} (file_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, content_b64 TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS ${ephTable} (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS ${idxName} ON ${ephTable} (expires_at)`,
    },
  ]);
  tursoSchemaReadyKey = schemaKey;
}

function tursoFirstCell(result) {
  const row = result?.rows?.[0];
  if (!Array.isArray(row) || !row[0]) return null;
  return row[0].type === 'null' ? null : (row[0].value ?? null);
}

function tursoAllRows(result) {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  return rows.map((row) =>
    (Array.isArray(row) ? row : []).map((cell) => (cell && cell.type !== 'null' ? (cell.value ?? null) : null)),
  );
}

const GZIP_SNAPSHOT_PREFIX = 'gz:';

function encodeSnapshotPayload(snapshot) {
  const json = JSON.stringify(snapshot);
  // Kompresi gzip untuk payload >= 2 KB mengurangi ukuran transfer Redis hingga ~8-10x
  if (json.length >= 2048) {
    try {
      const gz = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 6 });
      const encoded = `${GZIP_SNAPSHOT_PREFIX}${gz.toString('base64')}`;
      if (encoded.length < json.length) {
        return encoded;
      }
    } catch {
      // Fallback ke JSON mentah bila kompresi gagal
    }
  }
  return json;
}

const MAX_GUNZIP_OUTPUT_BYTES = 32 * 1024 * 1024;

export function decodeSnapshotPayload(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.startsWith(GZIP_SNAPSHOT_PREFIX)) {
    const buf = Buffer.from(raw.slice(GZIP_SNAPSHOT_PREFIX.length), 'base64');
    const plain = zlib.gunzipSync(buf, { maxOutputLength: MAX_GUNZIP_OUTPUT_BYTES }).toString('utf8');
    return JSON.parse(plain);
  }
  return JSON.parse(raw);
}

function computeAuditHeadSignature(auditRows = []) {
  if (!Array.isArray(auditRows) || auditRows.length === 0) return '0:empty';
  const last = auditRows[auditRows.length - 1];
  return `${auditRows.length}:${last?.seq ?? 0}:${String(last?.entry_hash || '').slice(0, 16)}`;
}

async function fetchRemoteRevAndSnapshot(cfg, onlyIfChangedFrom = '', { includeAudit = true } = {}) {
  const isAuditInSync = Boolean(
    lastSyncedAuditHead
    && lastSeenRemoteAuditHead
    && lastSyncedAuditHead === lastSeenRemoteAuditHead,
  );
  const revKey = rk(REMOTE_REV_KEY);
  const stateKey = rk(REMOTE_STATE_KEY);
  const auditKey = rk(REMOTE_AUDIT_KEY);
  if (cfg.provider === 'remote-kv-synced') {
    const rev = await kvCommand(cfg, ['GET', revKey], 5000);
    const remoteRev = rev ? String(rev) : '';
    if (!remoteRev) return { rev: '', snapshot: null, unchanged: false };
    const revMatches = Boolean(!localStateDirty && onlyIfChangedFrom && remoteRev === onlyIfChangedFrom);
    if (revMatches && (!includeAudit || isAuditInSync)) {
      return { rev: remoteRev, snapshot: null, unchanged: true };
    }
    if (revMatches && includeAudit && !isAuditInSync) {
      const rawAudit = await kvCommand(cfg, ['GET', auditKey], 9000);
      if (rawAudit && typeof rawAudit === 'string') {
        const decodedAudit = decodeSnapshotPayload(rawAudit);
        if (Array.isArray(decodedAudit)) {
          return { rev: remoteRev, snapshot: null, auditOnlyRows: decodedAudit, unchanged: false };
        }
        throw new Error('Payload split audit_logs pada Redis tidak valid.');
      }
      if (lastSeenRemoteAuditHead && lastSeenRemoteAuditHead !== '0:empty') {
        throw new Error('Payload split audit_logs tidak ditemukan pada Redis.');
      }
      return { rev: remoteRev, snapshot: null, auditOnlyRows: [], unchanged: false };
    }
    const raw = await kvCommand(cfg, ['GET', stateKey], 9000);
    if (!raw || typeof raw !== 'string') {
      return { rev: remoteRev, snapshot: null, unchanged: false };
    }
    const snapshot = decodeSnapshotPayload(raw);
    if (snapshot && snapshot.auditSplit === true) {
      const remoteAuditHead = String(snapshot.auditHead || '');
      lastSeenRemoteAuditHead = remoteAuditHead;
      if (includeAudit && (!lastSyncedAuditHead || !remoteAuditHead || remoteAuditHead !== lastSyncedAuditHead)) {
        const rawAudit = await kvCommand(cfg, ['GET', auditKey], 9000);
        if (rawAudit && typeof rawAudit === 'string') {
          const decodedAudit = decodeSnapshotPayload(rawAudit);
          if (!Array.isArray(decodedAudit)) {
            throw new Error('Payload split audit_logs pada Redis korup atau bukan array.');
          }
          snapshot.audit_logs = decodedAudit;
        } else if (remoteAuditHead === '0:empty') {
          snapshot.audit_logs = [];
        } else {
          throw new Error('Gagal membaca split audit_logs dari Redis; sinkronisasi dibatalkan demi mencegah kehilangan log audit.');
        }
      }
    }
    return { rev: remoteRev, snapshot, unchanged: false };
  }

  await ensureTursoTables(cfg);
  const metaTable = tt(TURSO_META_TABLE);
  const snapTable = tt(TURSO_SNAP_TABLE);
  const [revRes] = await tursoPipeline(cfg, [
    { sql: `SELECT v FROM ${metaTable} WHERE k = 'state_rev' LIMIT 1` },
  ]);
  const remoteRev = String(tursoFirstCell(revRes) || '');
  if (!remoteRev) return { rev: '', snapshot: null, unchanged: false };
  const revMatches = Boolean(!localStateDirty && onlyIfChangedFrom && remoteRev === onlyIfChangedFrom);
  if (revMatches && (!includeAudit || isAuditInSync)) {
    return { rev: remoteRev, snapshot: null, unchanged: true };
  }
  if (revMatches && includeAudit && !isAuditInSync) {
    const [auditRes] = await tursoPipeline(cfg, [
      { sql: `SELECT payload_json FROM ${snapTable} WHERE id = 'audit_logs' LIMIT 1` },
    ]);
    const rawAudit = tursoFirstCell(auditRes);
    if (rawAudit && typeof rawAudit === 'string') {
      const decodedAudit = decodeSnapshotPayload(rawAudit);
      if (Array.isArray(decodedAudit)) {
        return { rev: remoteRev, snapshot: null, auditOnlyRows: decodedAudit, unchanged: false };
      }
      throw new Error('Payload split audit_logs pada Turso tidak valid.');
    }
    if (lastSeenRemoteAuditHead && lastSeenRemoteAuditHead !== '0:empty') {
      throw new Error('Payload split audit_logs tidak ditemukan pada Turso.');
    }
    return { rev: remoteRev, snapshot: null, auditOnlyRows: [], unchanged: false };
  }
  const [snapRes] = await tursoPipeline(cfg, [
    { sql: `SELECT payload_json FROM ${snapTable} WHERE id = 'primary' LIMIT 1` },
  ]);
  const raw = tursoFirstCell(snapRes);
  if (!raw || typeof raw !== 'string') {
    return { rev: remoteRev, snapshot: null, unchanged: false };
  }
  const snapshot = decodeSnapshotPayload(raw);
  if (snapshot && snapshot.auditSplit === true) {
    const remoteAuditHead = String(snapshot.auditHead || '');
    lastSeenRemoteAuditHead = remoteAuditHead;
    if (includeAudit && (!lastSyncedAuditHead || !remoteAuditHead || remoteAuditHead !== lastSyncedAuditHead)) {
      const [auditRes] = await tursoPipeline(cfg, [
        { sql: `SELECT payload_json FROM ${snapTable} WHERE id = 'audit_logs' LIMIT 1` },
      ]);
      const rawAudit = tursoFirstCell(auditRes);
      if (rawAudit && typeof rawAudit === 'string') {
        const decodedAudit = decodeSnapshotPayload(rawAudit);
        if (!Array.isArray(decodedAudit)) {
          throw new Error('Payload split audit_logs pada Turso korup atau bukan array.');
        }
        snapshot.audit_logs = decodedAudit;
      } else if (remoteAuditHead === '0:empty') {
        snapshot.audit_logs = [];
      } else {
        throw new Error('Gagal membaca split audit_logs dari Turso; sinkronisasi dibatalkan demi mencegah kehilangan log audit.');
      }
    }
  }
  return { rev: remoteRev, snapshot, unchanged: false };
}

async function writeRemoteRevAndSnapshot(
  cfg,
  rev,
  snapshot,
  { expectedRev = '', lockToken = '', auditRows = null, auditHead = '' } = {},
) {
  const serialized = encodeSnapshotPayload(snapshot);
  const nowIso = new Date().toISOString();
  const revKey = rk(REMOTE_REV_KEY);
  const stateKey = rk(REMOTE_STATE_KEY);
  const auditKey = rk(REMOTE_AUDIT_KEY);
  const writeLockKey = rk(REMOTE_WRITE_LOCK_KEY);
  if (cfg.provider === 'remote-kv-synced') {
    const shouldWriteAuditKey = Boolean(
      snapshot?.auditSplit === true
      && Array.isArray(auditRows)
      && auditHead
      && auditHead !== lastSyncedAuditHead,
    );
    const serializedAudit = shouldWriteAuditKey ? encodeSnapshotPayload(auditRows) : '';

    // Compare-And-Swap (CAS) atomik di Redis + pelepasan write_lock atomik dalam 1 skrip Lua
    if (expectedRev || lockToken) {
      const luaCas = [
        "local curLock = redis.call('GET', KEYS[1])",
        "if ARGV[1] ~= '' and curLock ~= ARGV[1] then return 'LOCK_LOST' end",
        "local curRev = redis.call('GET', KEYS[2]) or ''",
        "if ARGV[2] ~= '' and curRev ~= ARGV[2] then return 'REV_MISMATCH:' .. curRev end",
        "redis.call('SET', KEYS[3], ARGV[3])",
        "if ARGV[5] ~= '' then redis.call('SET', KEYS[4], ARGV[5]) end",
        "redis.call('SET', KEYS[2], ARGV[4])",
        "if ARGV[1] ~= '' then redis.call('DEL', KEYS[1]) end",
        "return 'OK'",
      ].join('\n');
      try {
        const casResult = await kvCommand(
          cfg,
          [
            'EVAL',
            luaCas,
            '4',
            writeLockKey,
            revKey,
            stateKey,
            auditKey,
            String(lockToken || ''),
            String(expectedRev || ''),
            serialized,
            rev,
            serializedAudit,
          ],
          10000,
        );
        if (casResult === 'OK') {
          if (shouldWriteAuditKey) lastSyncedAuditHead = auditHead;
          return { ok: true, lockReleasedAtomically: Boolean(lockToken) };
        }
        if (casResult === 'LOCK_LOST' || String(casResult || '').startsWith('REV_MISMATCH:')) {
          const err = new Error(
            casResult === 'LOCK_LOST'
              ? 'Kunci transaksi penyimpanan pusat telah kedaluwarsa sebelum commit selesai (penulisan basi dibatalkan).'
              : 'Revisi penyimpanan pusat telah berubah oleh transaksi lain (penulisan basi dibatalkan).',
          );
          err.conflict = true;
          err.casResult = String(casResult);
          throw err;
        }
      } catch (err) {
        if (err?.conflict) throw err;
        if (isFatalKvStorageErrorMessage(err?.message)) throw err;
        // Fallback fail-closed untuk server KV tanpa EVAL: gagal baca/mismatch lock atau rev wajib abort
        let checks = null;
        try {
          checks = await kvPipeline(cfg, [
            ['GET', writeLockKey],
            ['GET', revKey],
          ], 4000);
        } catch (pipeCheckErr) {
          if (isFatalKvStorageErrorMessage(pipeCheckErr?.message)) throw pipeCheckErr;
          checks = await Promise.all([
            kvCommand(cfg, ['GET', writeLockKey], 4000),
            kvCommand(cfg, ['GET', revKey], 4000),
          ]);
        }
        if (!Array.isArray(checks) || checks.length < 2) {
          const cErr = new Error('Verifikasi kunci & revisi penyimpanan pusat gagal (fail-closed).');
          cErr.conflict = true;
          throw cErr;
        }
        const curLock = String(checks[0] || '');
        const curRev = String(checks[1] || '');
        if (lockToken && (!curLock || curLock !== lockToken)) {
          const cErr = new Error('Kunci transaksi penyimpanan pusat telah kedaluwarsa atau diambil alih sesi lain (penulisan basi dibatalkan).');
          cErr.conflict = true;
          throw cErr;
        }
        if (expectedRev && curRev !== expectedRev) {
          const cErr = new Error('Revisi penyimpanan pusat telah berubah oleh sesi lain (penulisan basi dibatalkan).');
          cErr.conflict = true;
          throw cErr;
        }
      }
    }
    const writeOps = [
      ['SET', stateKey, serialized],
      ...(shouldWriteAuditKey ? [['SET', auditKey, serializedAudit]] : []),
      ['SET', revKey, rev],
    ];
    try {
      await kvPipeline(cfg, writeOps, 10000);
      if (shouldWriteAuditKey) lastSyncedAuditHead = auditHead;
      return { ok: true, lockReleasedAtomically: false };
    } catch (pipeErr) {
      if (isFatalKvStorageErrorMessage(pipeErr?.message)) throw pipeErr;
      await kvCommand(cfg, ['SET', stateKey, serialized], 10000);
      if (shouldWriteAuditKey) {
        await kvCommand(cfg, ['SET', auditKey, serializedAudit], 10000);
        lastSyncedAuditHead = auditHead;
      }
      await kvCommand(cfg, ['SET', revKey, rev], 4000);
      return { ok: true, lockReleasedAtomically: false };
    }
  }
  await ensureTursoTables(cfg);
  const metaTable = tt(TURSO_META_TABLE);
  const snapTable = tt(TURSO_SNAP_TABLE);
  const shouldWriteAuditRow = Boolean(
    snapshot?.auditSplit === true
    && Array.isArray(auditRows)
    && auditHead
    && auditHead !== lastSyncedAuditHead,
  );
  const serializedAudit = shouldWriteAuditRow ? encodeSnapshotPayload(auditRows) : '';

  // Turso Atomic CAS: validasi state_rev + write_lock dan commit snapshot di dalam 1 transaksi BEGIN IMMEDIATE
  const lockLikePattern = lockToken ? `${lockToken}:%` : '';
  const txStmts = [{ sql: 'BEGIN IMMEDIATE' }];
  if (expectedRev) {
    txStmts.push({
      sql: lockToken
        ? `UPDATE ${metaTable} SET v = ?, updated_at = ?
           WHERE k = 'state_rev' AND v = ?
             AND EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'write_lock' AND v LIKE ?)`
        : `UPDATE ${metaTable} SET v = ?, updated_at = ?
           WHERE k = 'state_rev' AND v = ?`,
      args: lockToken ? [rev, nowIso, expectedRev, lockLikePattern] : [rev, nowIso, expectedRev],
    });
  } else if (lockToken) {
    txStmts.push({
      sql: `INSERT OR IGNORE INTO ${metaTable} (k, v, updated_at)
            SELECT 'state_rev', ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'state_rev')
              AND EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'write_lock' AND v LIKE ?)`,
      args: [rev, nowIso, lockLikePattern],
    });
    txStmts.push({
      sql: `UPDATE ${metaTable} SET v = ?, updated_at = ?
            WHERE k = 'state_rev' AND v != ?
              AND EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'write_lock' AND v LIKE ?)`,
      args: [rev, nowIso, rev, lockLikePattern],
    });
  } else {
    txStmts.push({
      sql: `INSERT INTO ${metaTable} (k, v, updated_at) VALUES ('state_rev', ?, ?)
            ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at`,
      args: [rev, nowIso],
    });
  }

  txStmts.push({
    sql: `INSERT OR REPLACE INTO ${snapTable} (id, rev, payload_json, updated_at)
          SELECT 'primary', ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'state_rev' AND v = ?)`,
    args: [rev, serialized, nowIso, rev],
  });
  if (shouldWriteAuditRow) {
    txStmts.push({
      sql: `INSERT OR REPLACE INTO ${snapTable} (id, rev, payload_json, updated_at)
            SELECT 'audit_logs', ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'state_rev' AND v = ?)`,
      args: [auditHead, serializedAudit, nowIso, rev],
    });
  }
  if (lockToken) {
    txStmts.push({
      sql: `DELETE FROM ${metaTable}
            WHERE k = 'write_lock' AND v LIKE ?
              AND EXISTS (SELECT 1 FROM ${metaTable} WHERE k = 'state_rev' AND v = ?)`,
      args: [lockLikePattern, rev],
    });
  }
  const casCheckIdx = txStmts.length;
  txStmts.push({
    sql: `SELECT COUNT(*) FROM ${metaTable} WHERE k = 'state_rev' AND v = ?`,
    args: [rev],
  });
  txStmts.push({ sql: 'COMMIT' });

  const txResults = await tursoPipeline(cfg, txStmts);
  const casApplied = Number(tursoFirstCell(txResults[casCheckIdx]) || 0) === 1;
  if (!casApplied) {
    const cErr = new Error('Konflik transaksi CAS pada Turso: kunci transaksi kedaluwarsa atau revisi telah berubah.');
    cErr.conflict = true;
    throw cErr;
  }
  if (shouldWriteAuditRow) {
    lastSyncedAuditHead = auditHead;
  }
  return { ok: true, lockReleasedAtomically: Boolean(lockToken) };
}

export async function acquireRemoteWriteLock({ ttlMs = 10000, waitTimeoutMs = 11500 } = {}) {
  const releaseLocal = await acquireLocalMutationSlot();
  const cfg = getRemotePersistenceConfig();
  if (!cfg) {
    return { acquired: true, remote: false, token: '', markReleased: () => {}, release: releaseLocal };
  }

  const lockToken = `lock_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
  const safeTtlMs = Math.max(4000, Number(ttlMs) || 10000);
  const deadline = Date.now() + Math.max(1000, Number(waitTimeoutMs) || 11500);

  const writeLockKey = rk(REMOTE_WRITE_LOCK_KEY);
  if (cfg.provider === 'remote-kv-synced') {
    let lastErr = '';
    let consecutiveHardErrors = 0;
    let pollAttempt = 0;
    while (Date.now() <= deadline) {
      try {
        const res = await kvCommand(cfg, ['SET', writeLockKey, lockToken, 'NX', 'PX', String(safeTtlMs)], 3500);
        consecutiveHardErrors = 0;
        if (res === 'OK' || res === true) {
          let released = false;
          let remoteAlreadyDeleted = false;
          const markReleased = () => {
            remoteAlreadyDeleted = true;
          };
          const release = async () => {
            if (released) return;
            released = true;
            try {
              if (!remoteAlreadyDeleted) {
                const luaRelease = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
                await kvCommand(cfg, ['EVAL', luaRelease, '1', writeLockKey, lockToken], 3000);
              }
            } catch {
              try {
                if (!remoteAlreadyDeleted) {
                  const holder = await kvCommand(cfg, ['GET', writeLockKey], 2500);
                  if (holder === lockToken) {
                    await kvCommand(cfg, ['DEL', writeLockKey], 2500);
                  }
                }
              } catch {
                // Abaikan kegagalan pelepasan lock (TTL akan kadaluarsa otomatis)
              }
            } finally {
              releaseLocal();
            }
          };
          return { acquired: true, remote: true, token: lockToken, markReleased, release };
        }
      } catch (err) {
        lastErr = err?.message || 'Gagal menghubungi Remote KV untuk kunci transaksi.';
        if (isFatalKvStorageErrorMessage(lastErr)) {
          consecutiveHardErrors += 1;
          if (consecutiveHardErrors >= 2) {
            releaseLocal();
            lastSyncError = lastErr;
            return {
              acquired: false,
              remote: true,
              fatalStorageError: true,
              error: lastErr,
              markReleased: () => {},
              release: async () => {},
            };
          }
          await sleepMs(250);
          continue;
        }
      }
      pollAttempt += 1;
      const baseDelay = pollAttempt <= 2 ? 100 : (pollAttempt <= 6 ? 170 : 280);
      await sleepMs(baseDelay + Math.floor(Math.random() * 80));
    }
    releaseLocal();
    lastSyncError = lastErr || 'Waktu tunggu kunci tulis penyimpanan pusat habis.';
    return {
      acquired: false,
      remote: true,
      fatalStorageError: isFatalKvStorageErrorMessage(lastErr),
      error: lastSyncError,
      markReleased: () => {},
      release: async () => {},
    };
  }

  // Provider Turso / LibSQL
  let lastErr = '';
  try {
    await ensureTursoTables(cfg);
  } catch (err) {
    releaseLocal();
    lastSyncError = err?.message || 'Gagal menyiapkan tabel remote Turso.';
    return { acquired: false, remote: true, fatalStorageError: true, error: lastSyncError, markReleased: () => {}, release: async () => {} };
  }

  const metaTable = tt(TURSO_META_TABLE);
  let tursoPollAttempt = 0;
  let tursoHardErrors = 0;
  while (Date.now() <= deadline) {
    const nowMs = Date.now();
    const lockVal = `${lockToken}:${nowMs + safeTtlMs}`;
    try {
      const results = await tursoPipeline(cfg, [
        {
          sql: `DELETE FROM ${metaTable} WHERE k = 'write_lock' AND CAST(substr(v, instr(v, ':') + 1) AS INTEGER) < ?`,
          args: [nowMs],
        },
        {
          sql: `INSERT OR IGNORE INTO ${metaTable} (k, v, updated_at) VALUES ('write_lock', ?, ?)`,
          args: [lockVal, new Date(nowMs).toISOString()],
        },
        {
          sql: `SELECT v FROM ${metaTable} WHERE k = 'write_lock' LIMIT 1`,
        },
      ]);
      tursoHardErrors = 0;
      const currentHolder = String(tursoFirstCell(results[2]) || '');
      if (currentHolder.startsWith(`${lockToken}:`)) {
        let released = false;
        let remoteAlreadyDeleted = false;
        const markReleased = () => {
          remoteAlreadyDeleted = true;
        };
        const release = async () => {
          if (released) return;
          released = true;
          try {
            if (!remoteAlreadyDeleted) {
              await tursoPipeline(cfg, [
                {
                  sql: `DELETE FROM ${metaTable} WHERE k = 'write_lock' AND v = ?`,
                  args: [lockVal],
                },
              ]);
            }
          } catch {
            // Lease TTL akan membersihkan lock secara otomatis
          } finally {
            releaseLocal();
          }
        };
        return { acquired: true, remote: true, token: lockToken, markReleased, release };
      }
    } catch (err) {
      lastErr = err?.message || 'Gagal memperoleh kunci transaksi Turso.';
      if (isFatalKvStorageErrorMessage(lastErr)) {
        tursoHardErrors += 1;
        if (tursoHardErrors >= 2) {
          releaseLocal();
          lastSyncError = lastErr;
          return {
            acquired: false,
            remote: true,
            fatalStorageError: true,
            error: lastErr,
            markReleased: () => {},
            release: async () => {},
          };
        }
        await sleepMs(250);
        continue;
      }
    }
    tursoPollAttempt += 1;
    const baseDelay = tursoPollAttempt <= 2 ? 100 : (tursoPollAttempt <= 6 ? 170 : 280);
    await sleepMs(baseDelay + Math.floor(Math.random() * 80));
  }
  releaseLocal();
  lastSyncError = lastErr || 'Waktu tunggu kunci tulis Turso habis.';
  return {
    acquired: false,
    remote: true,
    fatalStorageError: isFatalKvStorageErrorMessage(lastErr),
    error: lastSyncError,
    markReleased: () => {},
    release: async () => {},
  };
}

export async function getRemoteRevision() {
  const cfg = getRemotePersistenceConfig();
  if (!cfg) return null;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const rev = await kvCommand(cfg, ['GET', rk(REMOTE_REV_KEY)]);
      return rev ? String(rev) : '';
    }
    await ensureTursoTables(cfg);
    const [revRes] = await tursoPipeline(cfg, [
      { sql: `SELECT v FROM ${tt(TURSO_META_TABLE)} WHERE k = 'state_rev' LIMIT 1` },
    ]);
    return String(tursoFirstCell(revRes) || '');
  } catch {
    return null;
  }
}

export async function touchRemoteSessionHeartbeat(jti, ttlSec = 75) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !jti) return false;
  const safeTtlSec = Math.max(25, Number(ttlSec) || 75);
  const key = `${rk(REMOTE_SESSION_HB_PREFIX)}${String(jti)}`;
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await kvCommand(cfg, ['SET', key, String(nowSec), 'EX', String(safeTtlSec)]);
      return true;
    }
    await ensureTursoTables(cfg);
    const ephTable = tt(TURSO_EPHEMERAL_TABLE);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + safeTtlSec * 1000;
    await tursoPipeline(cfg, [
      {
        sql: `INSERT INTO ${ephTable} (k, v, expires_at) VALUES (?, ?, ?)
              ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`,
        args: [key, String(nowSec), expiresAtMs],
      },
      {
        sql: `DELETE FROM ${ephTable} WHERE expires_at < ?`,
        args: [nowMs - 60000],
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function isRemoteSessionHeartbeatAlive(jti) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !jti) return null;
  const key = `${rk(REMOTE_SESSION_HB_PREFIX)}${String(jti)}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const val = await kvCommand(cfg, ['GET', key], 3000);
      return Boolean(val);
    }
    await ensureTursoTables(cfg);
    const [res] = await tursoPipeline(cfg, [
      {
        sql: `SELECT v FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k = ? AND expires_at > ? LIMIT 1`,
        args: [key, Date.now()],
      },
    ]);
    return Boolean(tursoFirstCell(res));
  } catch {
    return null;
  }
}

export async function checkRemoteSessionHeartbeatsBatch(jtis = []) {
  const cfg = getRemotePersistenceConfig();
  const list = [...new Set((Array.isArray(jtis) ? jtis : []).map((v) => String(v || '').trim()).filter(Boolean))];
  if (!cfg || list.length === 0) return null;
  try {
    const hbPrefix = rk(REMOTE_SESSION_HB_PREFIX);
    const keys = list.map((jti) => `${hbPrefix}${jti}`);
    if (cfg.provider === 'remote-kv-synced') {
      const values = await kvCommand(cfg, ['MGET', ...keys], 3500);
      if (!Array.isArray(values) || values.length !== list.length) return null;
      const map = new Map();
      list.forEach((jti, idx) => {
        map.set(jti, Boolean(values[idx]));
      });
      return map;
    }
    await ensureTursoTables(cfg);
    const placeholders = keys.map(() => '?').join(', ');
    const [res] = await tursoPipeline(cfg, [
      {
        sql: `SELECT k FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k IN (${placeholders}) AND expires_at > ?`,
        args: [...keys, Date.now()],
      },
    ]);
    const aliveSet = new Set(tursoAllRows(res).map(([k]) => String(k || '')));
    const map = new Map();
    list.forEach((jti, idx) => {
      map.set(jti, aliveSet.has(keys[idx]));
    });
    return map;
  } catch {
    return null;
  }
}

export async function deleteRemoteSessionHeartbeat(jti) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !jti) return false;
  const key = `${rk(REMOTE_SESSION_HB_PREFIX)}${String(jti)}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await kvCommand(cfg, ['DEL', key]);
      return true;
    }
    await ensureTursoTables(cfg);
    await tursoPipeline(cfg, [
      { sql: `DELETE FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k = ?`, args: [key] },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function deleteRemoteSessionHeartbeatsBatch(jtis = []) {
  const cfg = getRemotePersistenceConfig();
  const list = [...new Set((Array.isArray(jtis) ? jtis : []).map((v) => String(v || '').trim()).filter(Boolean))];
  if (!cfg || list.length === 0) return;
  if (cfg.provider === 'remote-turso-synced') {
    try {
      await ensureTursoTables(cfg);
      const hbPrefix = rk(REMOTE_SESSION_HB_PREFIX);
      const keys = list.map((jti) => `${hbPrefix}${jti}`);
      const placeholders = keys.map(() => '?').join(', ');
      await tursoPipeline(cfg, [
        { sql: `DELETE FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k IN (${placeholders})`, args: keys },
      ]);
      return;
    } catch {
      return;
    }
  }
  await Promise.all(list.map((jti) => deleteRemoteSessionHeartbeat(jti).catch(() => false)));
}

export async function markRemoteSessionRevoked(jti, ttlSeconds = 43200) {
  const cfg = getRemotePersistenceConfig();
  const cleanJti = String(jti || '').trim();
  if (!cfg || !cleanJti) return false;
  const safeTtlSec = Math.max(60, Math.min(172800, Math.ceil(Number(ttlSeconds) || 43200)));
  const key = `${rk(REMOTE_SESSION_REVOKED_PREFIX)}${cleanJti}`;
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await kvCommand(cfg, ['SET', key, String(nowSec), 'EX', String(safeTtlSec)], 3000);
      return true;
    }
    await ensureTursoTables(cfg);
    const ephTable = tt(TURSO_EPHEMERAL_TABLE);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + safeTtlSec * 1000;
    await tursoPipeline(cfg, [
      {
        sql: `INSERT INTO ${ephTable} (k, v, expires_at) VALUES (?, ?, ?)
              ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`,
        args: [key, String(nowSec), expiresAtMs],
      },
      {
        sql: `DELETE FROM ${ephTable} WHERE expires_at < ?`,
        args: [nowMs - 60000],
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function markRemoteSessionsRevokedBatch(entries = [], defaultTtlSec = 43200) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !Array.isArray(entries) || entries.length === 0) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const byJti = new Map();
  for (const item of entries) {
    const jti = typeof item === 'string' ? item.trim() : String(item?.jti || '').trim();
    if (!jti) continue;
    const rawExp = typeof item === 'object' && item !== null ? Number(item.expiresAt) : 0;
    const ttlSec = Number.isFinite(rawExp) && rawExp > nowSec
      ? Math.max(60, Math.min(172800, Math.ceil(rawExp - nowSec) + 60))
      : Math.max(60, Math.min(172800, Math.ceil(Number(defaultTtlSec) || 43200)));
    byJti.set(jti, ttlSec);
  }
  if (byJti.size === 0) return;
  if (cfg.provider === 'remote-turso-synced') {
    try {
      await ensureTursoTables(cfg);
      const ephTable = tt(TURSO_EPHEMERAL_TABLE);
      const revPrefix = rk(REMOTE_SESSION_REVOKED_PREFIX);
      const nowMs = Date.now();
      const stmts = [];
      for (const [jti, ttlSec] of byJti.entries()) {
        stmts.push({
          sql: `INSERT INTO ${ephTable} (k, v, expires_at) VALUES (?, ?, ?)
                ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`,
          args: [`${revPrefix}${jti}`, String(nowSec), nowMs + ttlSec * 1000],
        });
      }
      stmts.push({ sql: `DELETE FROM ${ephTable} WHERE expires_at < ?`, args: [nowMs - 60000] });
      await tursoPipeline(cfg, stmts);
      return;
    } catch {
      return;
    }
  }
  await Promise.all(
    [...byJti.entries()].map(([jti, ttlSec]) => markRemoteSessionRevoked(jti, ttlSec).catch(() => false)),
  );
}

export async function isRemoteSessionRevoked(jti) {
  const cfg = getRemotePersistenceConfig();
  const cleanJti = String(jti || '').trim();
  if (!cfg || !cleanJti) return false;
  const key = `${rk(REMOTE_SESSION_REVOKED_PREFIX)}${cleanJti}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const val = await kvCommand(cfg, ['GET', key], 3000);
      return Boolean(val);
    }
    await ensureTursoTables(cfg);
    const [res] = await tursoPipeline(cfg, [
      {
        sql: `SELECT v FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k = ? AND expires_at > ? LIMIT 1`,
        args: [key, Date.now()],
      },
    ]);
    return Boolean(tursoFirstCell(res));
  } catch {
    return false;
  }
}

function normalizeRemoteLoginKey(email) {
  return String(email || '').trim().toLowerCase();
}

export async function getRemoteLoginLockout(email, maxFailures = 5) {
  const cfg = getRemotePersistenceConfig();
  const cleanEmail = normalizeRemoteLoginKey(email);
  if (!cfg || !cleanEmail) return null;
  const lockKey = `${rk(REMOTE_LOGIN_LOCK_PREFIX)}${cleanEmail}`;
  const failKey = `${rk(REMOTE_LOGIN_FAIL_PREFIX)}${cleanEmail}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const lockedUntilRaw = await kvCommand(cfg, ['GET', lockKey]);
      const now = Date.now();
      if (lockedUntilRaw) {
        const lockedUntilMs = Number(lockedUntilRaw);
        if (Number.isFinite(lockedUntilMs) && lockedUntilMs > now) {
          const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - now) / 1000));
          return { locked: true, retryAfterSec, remainingAttempts: 0 };
        }
        await kvCommand(cfg, ['DEL', lockKey]).catch(() => undefined);
      }
      const failRaw = await kvCommand(cfg, ['GET', failKey]);
      const failures = Math.max(0, Number(failRaw) || 0);
      return {
        locked: false,
        retryAfterSec: 0,
        failures,
        remainingAttempts: Math.max(0, maxFailures - failures),
      };
    }
    await ensureTursoTables(cfg);
    const now = Date.now();
    const [res] = await tursoPipeline(cfg, [
      {
        sql: `SELECT k, v, expires_at FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k IN (?, ?) AND expires_at > ?`,
        args: [lockKey, failKey, now],
      },
    ]);
    const rowMap = new Map(tursoAllRows(res).map(([k, v, exp]) => [String(k || ''), { v: String(v || ''), exp: Number(exp) || 0 }]));
    const lockEntry = rowMap.get(lockKey);
    if (lockEntry) {
      const lockedUntilMs = Number(lockEntry.v) || lockEntry.exp;
      if (Number.isFinite(lockedUntilMs) && lockedUntilMs > now) {
        const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - now) / 1000));
        return { locked: true, retryAfterSec, remainingAttempts: 0 };
      }
    }
    const failEntry = rowMap.get(failKey);
    const failures = Math.max(0, Number(failEntry?.v) || 0);
    return {
      locked: false,
      retryAfterSec: 0,
      failures,
      remainingAttempts: Math.max(0, maxFailures - failures),
    };
  } catch {
    return null;
  }
}

const ATOMIC_LOGIN_FAIL_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
if c >= tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], ARGV[3], 'EX', tonumber(ARGV[4]))
  redis.call('DEL', KEYS[1])
end
return c
`;

export async function recordRemoteLoginFailure(email, maxFailures = 5, lockoutMs = 5 * 60 * 1000) {
  const cfg = getRemotePersistenceConfig();
  const cleanEmail = normalizeRemoteLoginKey(email);
  if (!cfg || !cleanEmail) return null;
  const lockKey = `${rk(REMOTE_LOGIN_LOCK_PREFIX)}${cleanEmail}`;
  const failKey = `${rk(REMOTE_LOGIN_FAIL_PREFIX)}${cleanEmail}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const lockoutSec = Math.max(30, Math.ceil(lockoutMs / 1000));
      const lockedUntilMs = Date.now() + lockoutSec * 1000;
      let failures = null;
      try {
        const evalRes = await kvCommand(cfg, [
          'EVAL',
          ATOMIC_LOGIN_FAIL_LUA,
          '2',
          failKey,
          lockKey,
          '600',
          String(maxFailures),
          String(lockedUntilMs),
          String(lockoutSec),
        ]);
        const parsedCount = Number(evalRes);
        if (Number.isFinite(parsedCount) && parsedCount >= 1) {
          failures = parsedCount;
        }
      } catch {
        failures = null;
      }
      if (failures === null) {
        failures = Number(await kvCommand(cfg, ['INCR', failKey])) || 1;
        await kvCommand(cfg, ['EXPIRE', failKey, String(600)]).catch(() => undefined);
        if (failures >= maxFailures) {
          await kvCommand(cfg, ['SET', lockKey, String(lockedUntilMs), 'EX', String(lockoutSec)]);
          await kvCommand(cfg, ['DEL', failKey]).catch(() => undefined);
        }
      }
      if (failures >= maxFailures) {
        return {
          failures,
          locked: true,
          retryAfterSec: lockoutSec,
          remainingAttempts: 0,
        };
      }
      return {
        failures,
        locked: false,
        retryAfterSec: 0,
        remainingAttempts: Math.max(0, maxFailures - failures),
      };
    }
    await ensureTursoTables(cfg);
    const ephTable = tt(TURSO_EPHEMERAL_TABLE);
    const now = Date.now();
    const failExpMs = now + 600 * 1000;
    const resList = await tursoPipeline(cfg, [
      {
        sql: `INSERT INTO ${ephTable} (k, v, expires_at) VALUES (?, '1', ?)
              ON CONFLICT(k) DO UPDATE SET
                v = CASE WHEN expires_at <= ? THEN '1' ELSE CAST(CAST(v AS INTEGER) + 1 AS TEXT) END,
                expires_at = ?`,
        args: [failKey, failExpMs, now, failExpMs],
      },
      {
        sql: `SELECT v FROM ${ephTable} WHERE k = ? LIMIT 1`,
        args: [failKey],
      },
    ]);
    const failures = Math.max(1, Number(tursoFirstCell(resList[1])) || 1);
    if (failures >= maxFailures) {
      const lockoutSec = Math.max(30, Math.ceil(lockoutMs / 1000));
      const lockedUntilMs = Date.now() + lockoutSec * 1000;
      await tursoPipeline(cfg, [
        {
          sql: `INSERT INTO ${ephTable} (k, v, expires_at) VALUES (?, ?, ?)
                ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`,
          args: [lockKey, String(lockedUntilMs), lockedUntilMs],
        },
        {
          sql: `DELETE FROM ${ephTable} WHERE k = ?`,
          args: [failKey],
        },
      ]);
      return {
        failures,
        locked: true,
        retryAfterSec: lockoutSec,
        remainingAttempts: 0,
      };
    }
    return {
      failures,
      locked: false,
      retryAfterSec: 0,
      remainingAttempts: Math.max(0, maxFailures - failures),
    };
  } catch {
    return null;
  }
}

export async function clearRemoteLoginFailures(email) {
  const cfg = getRemotePersistenceConfig();
  const cleanEmail = normalizeRemoteLoginKey(email);
  if (!cfg || !cleanEmail) return false;
  const failKey = `${rk(REMOTE_LOGIN_FAIL_PREFIX)}${cleanEmail}`;
  const lockKey = `${rk(REMOTE_LOGIN_LOCK_PREFIX)}${cleanEmail}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await Promise.all([
        kvCommand(cfg, ['DEL', failKey]),
        kvCommand(cfg, ['DEL', lockKey]),
      ]);
      return true;
    }
    await ensureTursoTables(cfg);
    await tursoPipeline(cfg, [
      {
        sql: `DELETE FROM ${tt(TURSO_EPHEMERAL_TABLE)} WHERE k IN (?, ?)`,
        args: [failKey, lockKey],
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function storeRemoteSseTicket(ticketHash, payloadObj, ttlSec = 30) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !ticketHash || !payloadObj) return false;
  const key = `${rk(REMOTE_SSE_TICKET_PREFIX)}${String(ticketHash).trim()}`;
  const serialized = JSON.stringify(payloadObj);
  const safeTtl = Math.max(5, Math.min(60, Number(ttlSec) || 30));
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await kvCommand(cfg, ['SET', key, serialized, 'EX', String(safeTtl)]);
      return true;
    }
    await ensureTursoTables(cfg);
    const expMs = Date.now() + safeTtl * 1000;
    await tursoPipeline(cfg, [
      {
        sql: `INSERT INTO ${tt(TURSO_EPHEMERAL_TABLE)} (k, v, expires_at) VALUES (?, ?, ?)
              ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`,
        args: [key, serialized, expMs],
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function consumeRemoteSseTicket(ticketHash) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !ticketHash) return null;
  const key = `${rk(REMOTE_SSE_TICKET_PREFIX)}${String(ticketHash).trim()}`;
  try {
    if (cfg.provider === 'remote-kv-synced') {
      const results = await kvPipeline(cfg, [
        ['GET', key],
        ['DEL', key],
      ]);
      const raw = results?.[0]?.result;
      if (!raw || typeof raw !== 'string') return null;
      return JSON.parse(raw);
    }
    await ensureTursoTables(cfg);
    const ephTable = tt(TURSO_EPHEMERAL_TABLE);
    const now = Date.now();
    const resList = await tursoPipeline(cfg, [
      {
        sql: `SELECT v FROM ${ephTable} WHERE k = ? AND expires_at > ? LIMIT 1`,
        args: [key, now],
      },
      {
        sql: `DELETE FROM ${ephTable} WHERE k = ?`,
        args: [key],
      },
    ]);
    const raw = tursoFirstCell(resList[0]);
    if (!raw || typeof raw !== 'string') return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function stripHeavyEvidenceDataUrlsFromKvRows(kvRows = []) {
  return kvRows.map((row) => {
    if (!row || row.store_key !== 'prp_kpi_distribution_v1' || typeof row.payload_json !== 'string') {
      return row;
    }
    if (!row.payload_json.includes('dataUrl') && !row.payload_json.includes('fileDataUrl')) {
      return row;
    }
    try {
      const parsed = JSON.parse(row.payload_json);
      if (!parsed || typeof parsed !== 'object' || !parsed.evidence || typeof parsed.evidence !== 'object') {
        return row;
      }
      let mutated = false;
      const cleanEvidence = {};
      for (const [k, list] of Object.entries(parsed.evidence)) {
        if (!Array.isArray(list)) {
          cleanEvidence[k] = list;
          continue;
        }
        cleanEvidence[k] = list.map((ev) => {
          if (ev && (ev.fileId || ev.fileUrl) && (ev.dataUrl || ev.fileDataUrl)) {
            mutated = true;
            const copy = { ...ev };
            delete copy.dataUrl;
            delete copy.fileDataUrl;
            return copy;
          }
          return ev;
        });
      }
      if (!mutated) return row;
      return {
        ...row,
        payload_json: JSON.stringify({ ...parsed, evidence: cleanEvidence }),
      };
    } catch {
      return row;
    }
  });
}

export function exportOperationalSnapshot(db, { splitAudit = false } = {}) {
  // Pangkas hanya sesi yang tokennya sudah kedaluwarsa secara kriptografis (> 1 jam lalu)
  // agar sesi aktif maupun sesi yang baru dicabut (revoked_at) tetap terjaga secara akurat.
  const expiredCutoffSec = Math.floor(Date.now() / 1000) - 3600;
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(expiredCutoffSec);
  } catch {
    // Abaikan kegagalan pemangkasan sesi
  }
  const kvRows = stripHeavyEvidenceDataUrlsFromKvRows(db.prepare('SELECT * FROM kv_store').all());
  const auditRows = db.prepare('SELECT * FROM audit_logs ORDER BY seq ASC').all();
  const auditHead = computeAuditHeadSignature(auditRows);
  const core = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    users: db.prepare('SELECT * FROM users').all(),
    sessions: db.prepare('SELECT * FROM sessions WHERE expires_at >= ?').all(expiredCutoffSec),
    kv_store: kvRows,
    broadcasts: db.prepare('SELECT * FROM broadcasts').all(),
    broadcast_acks: db.prepare('SELECT * FROM broadcast_acks').all(),
    spi_audit_records: db.prepare('SELECT * FROM spi_audit_records').all(),
    evidence_files: db.prepare('SELECT * FROM evidence_files').all(),
  };
  if (splitAudit) {
    return {
      core: {
        ...core,
        auditSplit: true,
        auditHead,
      },
      auditRows,
      auditHead,
    };
  }
  return {
    ...core,
    audit_logs: auditRows,
  };
}

export function importOperationalSnapshot(db, snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.users)) {
    return false;
  }
  const hasAuditPayload = Array.isArray(snapshot.audit_logs);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DELETE FROM broadcast_acks;
      DELETE FROM broadcasts;
      DELETE FROM sessions;
      DELETE FROM users;
      DELETE FROM kv_store;
      DELETE FROM spi_audit_records;
      ${hasAuditPayload ? 'DELETE FROM audit_logs;' : ''}
      DELETE FROM evidence_files;
    `);

    const insUser = db.prepare(`
      INSERT INTO users (
        email, id, code, password_hash, name, short_name, role, role_title,
        badge, allowed_portals_json, pic_codes_json, unit, avatar, status,
        must_change_password, last_login_at, password_updated_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const u of snapshot.users || []) {
      insUser.run(
        u.email, u.id, u.code ?? '', u.password_hash, u.name, u.short_name ?? '',
        u.role, u.role_title ?? '', u.badge ?? '', u.allowed_portals_json ?? '["kpi"]',
        u.pic_codes_json ?? '[]', u.unit ?? '', u.avatar ?? 'USR', u.status ?? 'Aktif',
        Number(u.must_change_password) ? 1 : 0, u.last_login_at ?? null,
        Number(u.password_updated_at) || 0, u.created_at ?? null, u.updated_at ?? new Date().toISOString(),
      );
    }

    const insSess = db.prepare(`
      INSERT INTO sessions (jti, email, role, ip, user_agent, created_at, expires_at, revoked_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of snapshot.sessions || []) {
      const fallbackSeen = Math.floor(Date.parse(s.created_at || '') / 1000) || Math.floor(Date.now() / 1000);
      const numSeen = Number(s.last_seen_at);
      const lastSeen = numSeen === -1 ? -1 : (numSeen > 0 ? numSeen : fallbackSeen);
      insSess.run(s.jti, s.email, s.role, s.ip ?? '', s.user_agent ?? '', s.created_at, s.expires_at, s.revoked_at ?? null, lastSeen);
    }

    const insKv = db.prepare(`
      INSERT INTO kv_store (store_key, payload_json, version, checksum, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const kv of snapshot.kv_store || []) {
      insKv.run(kv.store_key, kv.payload_json, Number(kv.version) || 1, kv.checksum ?? '', kv.updated_by ?? 'system', kv.updated_at ?? new Date().toISOString());
    }

    const insBc = db.prepare(`
      INSERT INTO broadcasts (
        id, title, message, priority, target_type, target_value,
        action_url, action_label, sender_email, sender_name, active, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const b of snapshot.broadcasts || []) {
      insBc.run(
        b.id, b.title, b.message, b.priority ?? 'IMPORTANT', b.target_type ?? 'ALL',
        b.target_value ?? '', b.action_url ?? '/internal', b.action_label ?? 'Buka Ruang Kerja',
        b.sender_email, b.sender_name, Number(b.active) ? 1 : 0, b.created_at, b.expires_at ?? null,
      );
    }

    const insAck = db.prepare(`
      INSERT INTO broadcast_acks (broadcast_id, user_email, user_name, unit, acked_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const a of snapshot.broadcast_acks || []) {
      insAck.run(a.broadcast_id, a.user_email, a.user_name ?? '', a.unit ?? '', a.acked_at);
    }

    const insSpi = db.prepare(`
      INSERT INTO spi_audit_records (form_id, period, header_json, items_json, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of snapshot.spi_audit_records || []) {
      insSpi.run(r.form_id, r.period, r.header_json ?? '{}', r.items_json ?? '{}', r.updated_by, r.updated_at);
    }

    if (hasAuditPayload) {
      const insAudit = db.prepare(`
        INSERT INTO audit_logs (seq, id, action, detail, actor, ip, at, prev_hash, entry_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const al of snapshot.audit_logs || []) {
        insAudit.run(al.seq, al.id, al.action, al.detail, al.actor, al.ip ?? '', al.at, al.prev_hash, al.entry_hash);
      }
    }

    const insEv = db.prepare(`
      INSERT INTO evidence_files (
        file_id, period, unit_code, owner_email, indicator_id, original_name,
        safe_name, relative_path, mime_type, file_size, sha256_hash, uploaded_by, uploaded_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ef of snapshot.evidence_files || []) {
      insEv.run(
        ef.file_id, ef.period, ef.unit_code, ef.owner_email, ef.indicator_id, ef.original_name,
        ef.safe_name, ef.relative_path, ef.mime_type, Number(ef.file_size) || 0,
        ef.sha256_hash, ef.uploaded_by, ef.uploaded_at, ef.deleted_at ?? null,
      );
    }

    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Abaikan rollback error
    }
    throw err;
  }
}

function importAuditLogsOnly(db, auditRows) {
  if (!db || !Array.isArray(auditRows)) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM audit_logs;');
    const insAudit = db.prepare(`
      INSERT INTO audit_logs (seq, id, action, detail, actor, ip, at, prev_hash, entry_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const al of auditRows) {
      insAudit.run(al.seq, al.id, al.action, al.detail, al.actor, al.ip ?? '', al.at, al.prev_hash, al.entry_hash);
    }
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Abaikan rollback error
    }
    throw err;
  }
}

export async function syncFromRemoteIfNeeded(db, { force = false, insideWriteLock = false, includeAudit = true } = {}) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !db) return { synced: false, enabled: false };
  // Jika dipanggil dari GET di luar kunci mutasi, tunggu mutasi lokal selesai agar snapshot lama tidak menimpa DB lokal
  if (!insideWriteLock) {
    try {
      await localMutationTail;
    } catch {
      // Abaikan
    }
  }
  while (hydrateInFlight) {
    if (!force && !includeAudit) {
      return hydrateInFlight;
    }
    try {
      await hydrateInFlight;
    } catch {
      // Lanjutkan sinkronisasi segar setelah hydrate sebelumnya selesai
    }
  }
  const epochBeforeFetch = localWriteEpoch;
  const runPromise = (async () => {
    try {
      const { rev, snapshot, auditOnlyRows, unchanged } = await fetchRemoteRevAndSnapshot(cfg, lastSyncedRev, { includeAudit });
      // Bila ada mutasi lokal yang baru ter-commit selama fetch berlangsung, jangan timpa SQLite dengan snapshot lebih tua
      if (!insideWriteLock && localWriteEpoch !== epochBeforeFetch) {
        return { synced: true, enabled: true, changed: false, rev: lastSyncedRev };
      }
      if (unchanged) {
        lastSyncError = '';
        return { synced: true, enabled: true, changed: false, rev };
      }
      if (Array.isArray(auditOnlyRows)) {
        importAuditLogsOnly(db, auditOnlyRows);
        const syncedHead = computeAuditHeadSignature(auditOnlyRows);
        lastSyncedAuditHead = syncedHead;
        lastSeenRemoteAuditHead = syncedHead;
        lastSyncedRev = rev;
        lastSyncedAt = new Date().toISOString();
        lastSyncError = '';
        return { synced: true, enabled: true, changed: true, rev };
      }
      if (snapshot && Array.isArray(snapshot.users) && snapshot.users.length > 0) {
        importOperationalSnapshot(db, snapshot);
        if (Array.isArray(snapshot.audit_logs)) {
          const syncedHead = snapshot.auditHead || computeAuditHeadSignature(snapshot.audit_logs);
          lastSyncedAuditHead = syncedHead;
          lastSeenRemoteAuditHead = syncedHead;
        }
        if (typeof postImportMigrationHook === 'function') {
          try {
            postImportMigrationHook(db);
          } catch {
            // Abaikan bila migrasi pasca-impor tidak diperlukan pada DB uji khusus
          }
        }
        lastSyncedRev = rev;
        localStateDirty = false;
        lastSyncedAt = new Date().toISOString();
        lastSyncError = '';
        return { synced: true, enabled: true, changed: true, rev };
      }
      // Remote belum terinisialisasi: unggah seed lokal sekali sebagai baseline kanonis
      const initialRev = `rev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      const split = exportOperationalSnapshot(db, { splitAudit: true });
      await writeRemoteRevAndSnapshot(cfg, initialRev, split.core, {
        auditRows: split.auditRows,
        auditHead: split.auditHead,
      });
      lastSyncedRev = initialRev;
      lastSyncedAuditHead = split.auditHead;
      lastSeenRemoteAuditHead = split.auditHead;
      localStateDirty = false;
      lastSyncedAt = new Date().toISOString();
      lastSyncError = '';
      return { synced: true, enabled: true, changed: true, rev: initialRev, seededRemote: true };
    } catch (err) {
      lastSyncError = err?.message || 'Gagal menyinkronkan state dari remote persistence.';
      return { synced: false, enabled: true, error: lastSyncError };
    } finally {
      if (hydrateInFlight === runPromise) {
        hydrateInFlight = null;
      }
    }
  })();
  hydrateInFlight = runPromise;
  return runPromise;
}

export async function flushDatabaseToRemote(db, { expectedRev = '', lockToken = '', onLockReleasedAtomically = null } = {}) {
  const cfg = getRemotePersistenceConfig();
  if (!cfg || !db) return { flushed: false, enabled: false };
  localWriteEpoch += 1;
  try {
    const nextRev = `rev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const exported = exportOperationalSnapshot(db, { splitAudit: true });
    const corePayload = exported.core;
    const auditRows = exported.auditRows;
    const auditHead = exported.auditHead;

    // Lewati penulisan ulang ke Redis apabila isi snapshot inti & audit identik dengan commit terakhir yang masih valid
    const stableCoreForHash = { ...corePayload, exportedAt: '' };
    const nextCoreHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(stableCoreForHash))
      .update(auditHead)
      .digest('hex');
    const effExpectedRev = expectedRev || lastSyncedRev || '';
    if (lastFlushedCoreHash && nextCoreHash === lastFlushedCoreHash && effExpectedRev && effExpectedRev === lastSyncedRev) {
      lastSyncError = '';
      localWriteEpoch += 1;
      return { flushed: true, enabled: true, skippedUnchanged: true, rev: lastSyncedRev };
    }

    const writeRes = await writeRemoteRevAndSnapshot(cfg, nextRev, corePayload, {
      expectedRev: effExpectedRev,
      lockToken: lockToken || '',
      auditRows,
      auditHead,
    });
    if (writeRes?.lockReleasedAtomically && typeof onLockReleasedAtomically === 'function') {
      onLockReleasedAtomically();
    }
    lastSyncedRev = nextRev;
    lastSyncedAuditHead = auditHead;
    lastSeenRemoteAuditHead = auditHead;
    lastFlushedCoreHash = nextCoreHash;
    localStateDirty = false;
    lastSyncedAt = new Date().toISOString();
    lastSyncError = '';
    localWriteEpoch += 1;
    return { flushed: true, enabled: true, rev: nextRev, lockReleasedAtomically: Boolean(writeRes?.lockReleasedAtomically) };
  } catch (err) {
    lastSyncedRev = '';
    lastSyncedAuditHead = '';
    lastSeenRemoteAuditHead = '';
    lastFlushedCoreHash = '';
    localStateDirty = true;
    lastSyncError = err?.message || 'Gagal menulis state ke remote persistence.';
    return {
      flushed: false,
      enabled: true,
      conflict: Boolean(err?.conflict),
      fatalStorageError: isFatalKvStorageErrorMessage(lastSyncError),
      error: lastSyncError,
    };
  }
}

export async function saveEvidenceBlobToRemote(fileId, buffer, sha256Hash) {
  const cfg = getRemotePersistenceConfig();
  const blobToken = resolveVercelBlobToken();
  if ((!cfg && !blobToken) || !fileId || !Buffer.isBuffer(buffer)) return { saved: false, enabled: false };
  const nowIso = new Date().toISOString();
  const blobPrefix = rk(REMOTE_BLOB_PREFIX);
  const blobTable = tt(TURSO_BLOB_TABLE);

  // Prioritaskan Vercel Blob apabila BLOB_READ_WRITE_TOKEN dikonfigurasi agar biner eviden keluar dari Redis
  if (blobToken) {
    try {
      const blobPath = `performa-evidence/${encodeURIComponent(String(fileId))}.bin`;
      const putRes = await fetch(`https://blob.vercel-storage.com/${blobPath}`, {
        method: 'PUT',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${blobToken}`,
          'x-api-version': '7',
          'x-add-random-suffix': '0',
          'x-content-type': 'application/octet-stream',
        },
        body: buffer,
        signal: AbortSignal.timeout(10000),
      });
      if (putRes.ok) {
        const meta = await putRes.json().catch(() => ({}));
        const safeBlobUrl = meta?.url && isTrustedVercelBlobUrl(meta.url) ? String(meta.url) : '';
        if (safeBlobUrl && cfg?.provider === 'remote-kv-synced') {
          await kvCommand(cfg, ['SET', `${blobPrefix}${fileId}`, JSON.stringify({ sha256: sha256Hash, blobUrl: safeBlobUrl })], 4000).catch(() => undefined);
        } else if (safeBlobUrl && cfg?.provider === 'remote-turso-synced') {
          await ensureTursoTables(cfg).catch(() => undefined);
          await tursoPipeline(cfg, [
            {
              sql: `INSERT INTO ${blobTable} (file_id, sha256, content_b64, updated_at) VALUES (?, ?, ?, ?)
                    ON CONFLICT(file_id) DO UPDATE SET sha256 = excluded.sha256, content_b64 = excluded.content_b64, updated_at = excluded.updated_at`,
              args: [String(fileId), String(sha256Hash || ''), `bloburl:${safeBlobUrl}`, nowIso],
            },
          ]).catch(() => undefined);
        }
        if (safeBlobUrl) {
          return { saved: true, enabled: true, provider: 'vercel-blob', blobUrl: safeBlobUrl };
        }
      }
    } catch {
      // Jatuh kembali ke KV/Turso bila Vercel Blob sedang tidak terjangkau
    }
  }

  if (!cfg) return { saved: false, enabled: Boolean(blobToken) };
  const b64 = buffer.toString('base64');
  try {
    if (cfg.provider === 'remote-kv-synced') {
      await kvCommand(cfg, ['SET', `${blobPrefix}${fileId}`, JSON.stringify({ sha256: sha256Hash, b64 })]);
      return { saved: true, enabled: true };
    }
    await ensureTursoTables(cfg);
    await tursoPipeline(cfg, [
      {
        sql: `INSERT INTO ${blobTable} (file_id, sha256, content_b64, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(file_id) DO UPDATE SET sha256 = excluded.sha256, content_b64 = excluded.content_b64, updated_at = excluded.updated_at`,
        args: [String(fileId), String(sha256Hash || ''), b64, nowIso],
      },
    ]);
    return { saved: true, enabled: true };
  } catch {
    return { saved: false, enabled: true };
  }
}

export async function fetchEvidenceBlobFromRemote(fileId) {
  const cfg = getRemotePersistenceConfig();
  const blobToken = resolveVercelBlobToken();
  if ((!cfg && !blobToken) || !fileId) return null;
  const blobPrefix = rk(REMOTE_BLOB_PREFIX);
  const blobTable = tt(TURSO_BLOB_TABLE);
  try {
    if (cfg?.provider === 'remote-kv-synced') {
      const raw = await kvCommand(cfg, ['GET', `${blobPrefix}${fileId}`]);
      if (raw && typeof raw === 'string') {
        const parsed = JSON.parse(raw);
        if (parsed?.blobUrl && isTrustedVercelBlobUrl(parsed.blobUrl)) {
          const dl = await fetch(String(parsed.blobUrl), {
            redirect: 'error',
            headers: blobToken ? { Authorization: `Bearer ${blobToken}` } : undefined,
            signal: AbortSignal.timeout(10000),
          });
          if (dl.ok) {
            return Buffer.from(await dl.arrayBuffer());
          }
        }
        if (parsed?.b64) {
          return Buffer.from(parsed.b64, 'base64');
        }
      }
      return null;
    }
    if (cfg) {
      await ensureTursoTables(cfg);
      const [res] = await tursoPipeline(cfg, [
        { sql: `SELECT content_b64 FROM ${blobTable} WHERE file_id = ? LIMIT 1`, args: [String(fileId)] },
      ]);
      const rawVal = tursoFirstCell(res);
      if (rawVal && typeof rawVal === 'string') {
        if (rawVal.startsWith('bloburl:')) {
          const targetUrl = rawVal.slice('bloburl:'.length);
          if (!isTrustedVercelBlobUrl(targetUrl)) return null;
          const dl = await fetch(targetUrl, {
            redirect: 'error',
            headers: blobToken ? { Authorization: `Bearer ${blobToken}` } : undefined,
            signal: AbortSignal.timeout(10000),
          });
          if (dl.ok) {
            return Buffer.from(await dl.arrayBuffer());
          }
          return null;
        }
        return Buffer.from(rawVal, 'base64');
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function deleteEvidenceBlobsFromRemote(fileIds = []) {
  const cfg = getRemotePersistenceConfig();
  const blobToken = resolveVercelBlobToken();
  const cleanIds = [...new Set((Array.isArray(fileIds) ? fileIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
  if ((!cfg && !blobToken) || cleanIds.length === 0) return { deleted: 0, enabled: Boolean(cfg || blobToken) };
  const blobPrefix = rk(REMOTE_BLOB_PREFIX);
  const blobTable = tt(TURSO_BLOB_TABLE);
  let deleted = 0;
  try {
    if (cfg?.provider === 'remote-kv-synced') {
      const blobUrlsToDelete = [];
      for (const fid of cleanIds) {
        try {
          if (blobToken) {
            const raw = await kvCommand(cfg, ['GET', `${blobPrefix}${fid}`], 3000).catch(() => null);
            if (raw && typeof raw === 'string') {
              const parsed = JSON.parse(raw);
              if (parsed?.blobUrl && isTrustedVercelBlobUrl(parsed.blobUrl)) {
                blobUrlsToDelete.push(String(parsed.blobUrl));
              }
            }
          }
          await kvCommand(cfg, ['DEL', `${blobPrefix}${fid}`]);
          deleted += 1;
        } catch {
          // Lanjutkan penghapusan blob lainnya
        }
      }
      if (blobToken && blobUrlsToDelete.length > 0) {
        await fetch('https://blob.vercel-storage.com/delete', {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${blobToken}`,
            'Content-Type': 'application/json',
            'x-api-version': '7',
          },
          body: JSON.stringify({ urls: blobUrlsToDelete }),
          signal: AbortSignal.timeout(8000),
        }).catch(() => undefined);
      }
      return { deleted, enabled: true };
    }
    if (cfg) {
      await ensureTursoTables(cfg);
      if (blobToken) {
        const placeholders = cleanIds.map(() => '?').join(', ');
        const [res] = await tursoPipeline(cfg, [
          { sql: `SELECT content_b64 FROM ${blobTable} WHERE file_id IN (${placeholders})`, args: cleanIds },
        ]).catch(() => [null]);
        const urls = tursoAllRows(res)
          .map(([v]) => String(v || ''))
          .filter((v) => v.startsWith('bloburl:'))
          .map((v) => v.slice('bloburl:'.length))
          .filter((u) => isTrustedVercelBlobUrl(u));
        if (urls.length > 0) {
          await fetch('https://blob.vercel-storage.com/delete', {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: `Bearer ${blobToken}`,
              'Content-Type': 'application/json',
              'x-api-version': '7',
            },
            body: JSON.stringify({ urls }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => undefined);
        }
      }
      await tursoPipeline(
        cfg,
        cleanIds.map((fid) => ({
          sql: `DELETE FROM ${blobTable} WHERE file_id = ?`,
          args: [fid],
        })),
      );
      return { deleted: cleanIds.length, enabled: true };
    }
    return { deleted, enabled: Boolean(blobToken) };
  } catch {
    return { deleted, enabled: true };
  }
}
