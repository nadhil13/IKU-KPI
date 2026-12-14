import { useEffect, useRef, useState } from 'react';
import { Check, Database, RefreshCw } from 'lucide-react';
import { useAuth } from '../../auth/hooks/useAuth';
import { readSystemConfig, saveSystemConfig, notifyAdminUpdated } from '../adminStore';
import { writeScopedJson } from '../../../lib/scopedStorage';
import {
  bootstrapFromBackend,
  cancelPendingStorePush,
  fetchSystemDatabaseStatus,
  flushPendingStorePushNow,
  getAccessToken,
  triggerDatabaseCheckpoint,
} from '../../../lib/realtimeSync';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SystemSettings() {
  const { currentUser } = useAuth();
  const [config, setConfig] = useState(() => ({ minimumPasswordLength: 8, ...readSystemConfig() }));
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [dbStatus, setDbStatus] = useState({ loading: true, ok: false, connected: false });
  const [checkpointing, setCheckpointing] = useState(false);
  const [saving, setSaving] = useState(false);
  const isDirtyRef = useRef(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    fetchSystemDatabaseStatus().then((res) => {
      if (active) {
        setDbStatus({ loading: false, ...res });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRunCheckpoint = async () => {
    setCheckpointing(true);
    const res = await triggerDatabaseCheckpoint();
    setCheckpointing(false);
    if (res?.ok) {
      setDbStatus((prev) => ({
        ...prev,
        loading: false,
        ok: true,
        connected: true,
        database: res.database || prev.database,
        auditChain: res.auditChain || prev.auditChain,
        realtime: res.realtime || prev.realtime,
        appVersion: res.appVersion || prev.appVersion,
        serverTime: res.serverTime || new Date().toISOString(),
      }));
      setFeedback({
        type: 'ok',
        text: `Verifikasi integritas (${res.integrity || 'ok'}) dan sinkronisasi WAL basis data berhasil dijalankan.`,
      });
    } else {
      setFeedback({
        type: 'error',
        text: res?.error || 'Gagal menjalankan verifikasi basis data pada server.',
      });
    }
  };

  useEffect(() => {
    const syncConfig = (event) => {
      // Abaikan event storage lintas tab (mis. tab /login polling public/meta) saat sesi terisolasi aktif
      if (event?.type === 'storage') {
        if (getAccessToken()) return;
        if (event.key && event.key !== 'prp_system_config') return;
      }
      if (event?.type === 'prp-admin-updated') {
        const updatedKeys = event?.detail?.keys;
        if (Array.isArray(updatedKeys) && updatedKeys.length > 0 && !updatedKeys.includes('prp_system_config')) {
          return;
        }
      }
      if (isDirtyRef.current || savingRef.current) return;
      setConfig({ minimumPasswordLength: 8, ...readSystemConfig() });
    };
    window.addEventListener('prp-admin-updated', syncConfig);
    window.addEventListener('storage', syncConfig);
    return () => {
      window.removeEventListener('prp-admin-updated', syncConfig);
      window.removeEventListener('storage', syncConfig);
    };
  }, []);

  const change = (field, value) => {
    isDirtyRef.current = true;
    setConfig((previous) => ({ ...previous, [field]: value }));
    setFeedback({ type: '', text: '' });
  };

  const save = async (event) => {
    event.preventDefault();
    if (saving || savingRef.current) return;
    const minimumPasswordLength = Number(config.minimumPasswordLength);
    if (
      !config.institutionName.trim() ||
      !Number.isInteger(minimumPasswordLength) ||
      minimumPasswordLength < 8 ||
      minimumPasswordLength > 64 ||
      (config.submissionDeadline && !Number.isFinite(new Date(config.submissionDeadline).getTime()))
    ) {
      setFeedback({
        type: 'error',
        text: 'Periksa nama institusi, panjang kata sandi (bilangan bulat 8 sampai 64), dan format tenggat yang valid.',
      });
      return;
    }
    const patch = {
      institutionName: config.institutionName.trim(),
      evidenceRequired: config.evidenceRequired,
      maintenanceMode: config.maintenanceMode,
      maintenanceMessage: String(config.maintenanceMessage || '').trim()
        || 'Portal KPI ITPLN sedang menjalani pemeliharaan terjadwal oleh Admin. Silakan coba kembali beberapa saat lagi.',
      minimumPasswordLength,
      submissionDeadline: config.submissionDeadline || '',
    };
    const previous = { minimumPasswordLength: 8, ...readSystemConfig() };
    if (Object.keys(patch).every((key) => patch[key] === previous[key])) {
      isDirtyRef.current = false;
      setFeedback({ type: 'info', text: 'Tidak ada perubahan parameter untuk disimpan.' });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const actorLabel = currentUser?.name || currentUser?.email || 'Admin';
      let pushRes = null;
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const savedLocal = saveSystemConfig(patch, actorLabel);
        setConfig({ minimumPasswordLength: 8, ...savedLocal });
        pushRes = await flushPendingStorePushNow();
        if (!pushRes || pushRes.ok !== false || pushRes.outcome === 'noop') {
          break;
        }
        const canRetry = (pushRes.outcome === 'conflict' || pushRes.outcome === 'retry' || pushRes.outcome === 'timeout')
          && attempt < maxAttempts;
        if (!canRetry) break;
        if (pushRes.outcome === 'conflict') {
          await bootstrapFromBackend({ force: true }).catch(() => undefined);
        } else {
          await new Promise((resolve) => window.setTimeout(resolve, 450 * attempt));
        }
      }
      if (pushRes && pushRes.ok === false && pushRes.outcome !== 'noop') {
        cancelPendingStorePush(['prp_system_config']);
        if (pushRes.outcome !== 'conflict') {
          writeScopedJson('prp_system_config', previous);
          notifyAdminUpdated({ localOnly: true, keys: ['prp_system_config'] });
        }
        isDirtyRef.current = false;
        setConfig({ minimumPasswordLength: 8, ...readSystemConfig() });
        setFeedback({
          type: 'error',
          text: pushRes.error || 'Gagal mengonfirmasi penyimpanan kebijakan sistem ke server pusat. Silakan coba simpan ulang.',
        });
        return;
      }
      isDirtyRef.current = false;
      setConfig({ minimumPasswordLength: 8, ...readSystemConfig() });
      fetchSystemDatabaseStatus().then((res) => {
        if (res) setDbStatus({ loading: false, ...res });
      }).catch(() => undefined);
      setFeedback({ type: 'ok', text: `Konfigurasi kebijakan sistem disimpan ke server (${patch.maintenanceMode ? 'Mode Pemeliharaan AKTIF' : 'Operasional Normal'}).` });
    } catch {
      setFeedback({ type: 'error', text: 'Penyimpanan gagal. Periksa ketersediaan penyimpanan peramban atau koneksi server.' });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <form className="gov-table" onSubmit={save}>
      <div className="gov-table-head">
        <div>
          <h2>Kebijakan &amp; Parameter Sistem Global</h2>
          <span>Pengaturan identitas institusi, standar keamanan autentikasi, kewajiban bukti, dan mode pemeliharaan</span>
        </div>
        <strong style={{ fontFamily: 'var(--ent-mono)', fontSize: '0.7rem', fontWeight: 800, color: '#094E68', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
          PARAMETER GLOBAL · TERSINKRON SERVER
        </strong>
      </div>

      <div style={{ padding: 'clamp(1.1rem, 2.5vw, 1.5rem)', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
            gap: '1.1rem',
          }}
        >
          <label htmlFor="sys-institution-name" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
            Nama Institusi Resmi
            <input
              id="sys-institution-name"
              name="institutionName"
              className="ent-input"
              style={{ minHeight: '44px' }}
              required
              maxLength={200}
              value={config.institutionName}
              onChange={(event) => change('institutionName', event.target.value)}
            />
          </label>

          <label htmlFor="sys-min-password-length" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
            Panjang Minimum Kata Sandi (8 sampai 64 karakter)
            <input
              id="sys-min-password-length"
              name="minimumPasswordLength"
              className="ent-input"
              style={{ minHeight: '44px' }}
              type="number"
              min="8"
              max="64"
              step="1"
              required
              value={config.minimumPasswordLength}
              onChange={(event) => change('minimumPasswordLength', event.target.value)}
            />
          </label>

          <label htmlFor="sys-submission-deadline" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
            Tenggat Pengisian Global (Opsional)
            <input
              id="sys-submission-deadline"
              name="submissionDeadline"
              className="ent-input"
              style={{ minHeight: '44px' }}
              type="datetime-local"
              value={config.submissionDeadline || ''}
              onChange={(event) => change('submissionDeadline', event.target.value)}
            />
            <small style={{ fontWeight: 500, color: '#475569', fontSize: '0.7rem', lineHeight: 1.45 }}>
              Digunakan sebagai tenggat cadangan apabila periode evaluasi aktif tidak memiliki tenggat khusus.
            </small>
          </label>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
            gap: '0.9rem',
          }}
        >
          <label
            htmlFor="sys-evidence-required"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.75rem',
              minHeight: '44px',
              padding: '1rem 1.15rem',
              borderRadius: '8px',
              background: '#F7FAFB',
              border: '1px solid #D8E4EA',
              cursor: 'pointer',
            }}
          >
            <input
              id="sys-evidence-required"
              name="evidenceRequired"
              type="checkbox"
              style={{ marginTop: '3px', width: '16px', height: '16px' }}
              checked={config.evidenceRequired}
              onChange={(event) => change('evidenceRequired', event.target.checked)}
            />
            <div>
              <strong style={{ display: 'block', fontSize: '0.84rem', color: '#072534' }}>
                Bukti pendukung wajib (HTTPS)
              </strong>
              <span style={{ fontSize: '0.76rem', color: '#334155', lineHeight: 1.55 }}>
                Wajibkan setiap indikator yang dikirim oleh unit kerja menyertakan tautan dokumen bukti valid sebelum disetujui.
              </span>
            </div>
          </label>

          <label
            htmlFor="sys-maintenance-mode"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.75rem',
              minHeight: '44px',
              padding: '1rem 1.15rem',
              borderRadius: '8px',
              background: config.maintenanceMode ? '#FFFBEB' : '#F7FAFB',
              border: config.maintenanceMode ? '1px solid #F59E0B' : '1px solid #D8E4EA',
              cursor: 'pointer',
            }}
          >
            <input
              id="sys-maintenance-mode"
              name="maintenanceMode"
              type="checkbox"
              style={{ marginTop: '3px', width: '16px', height: '16px' }}
              checked={config.maintenanceMode}
              onChange={(event) => change('maintenanceMode', event.target.checked)}
            />
            <div>
              <strong style={{ display: 'block', fontSize: '0.84rem', color: '#072534' }}>
                Mode pemeliharaan sistem ({config.maintenanceMode ? 'AKTIF' : 'NONAKTIF'})
              </strong>
              <span style={{ fontSize: '0.76rem', color: '#334155', lineHeight: 1.55 }}>
                Aktifkan untuk langsung mengeluarkan sesi non-Admin yang sedang login, menahan akses masuk baru kecuali Admin, serta menjaga integritas data selama pembaruan sistem berlangsung.
              </span>
            </div>
          </label>
        </div>

        <label htmlFor="sys-maintenance-message" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.78rem', fontWeight: 700, color: '#072534' }}>
          Pesan Pemberitahuan Mode Pemeliharaan (Ditampilkan ke Unit &amp; SPI saat aktif)
          <textarea
            id="sys-maintenance-message"
            name="maintenanceMessage"
            className="ent-textarea"
            style={{ minHeight: '64px' }}
            rows={2}
            value={config.maintenanceMessage || ''}
            onChange={(event) => change('maintenanceMessage', event.target.value)}
            placeholder="Tuliskan informasi jadwal pemeliharaan sistem..."
          />
        </label>

        <div
          aria-label="Status Koneksi Fullstack dan Basis Data Server"
          style={{
            padding: '1rem 1.15rem',
            borderRadius: '8px',
            background: '#F7FAFB',
            border: '1px solid #BFD2DC',
            color: '#072534',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.8rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
              <Database size={17} color="#094E68" aria-hidden="true" />
              <div>
                <strong style={{ display: 'block', fontSize: '0.84rem', color: '#072534' }}>
                  Koneksi Fullstack Backend &amp; Basis Data Server
                </strong>
                <span style={{ fontSize: '0.74rem', color: '#334155' }}>
                  Status:{' '}
                  <strong style={{ color: dbStatus.connected && dbStatus.ok ? (dbStatus.database?.persistent ? '#166534' : '#92400E') : (dbStatus.loading ? '#094E68' : '#B91C1C') }}>
                    {dbStatus.loading
                      ? 'MEMERIKSA KONEKSI...'
                      : dbStatus.connected && dbStatus.ok
                        ? `TERHUBUNG (${dbStatus.database?.engine?.toUpperCase() || 'SQLITE-WAL'} · ${dbStatus.database?.persistent ? (dbStatus.database?.remotePersistence?.enabled ? 'PERSISTEN CLOUD SYNC' : 'PERSISTEN DISK') : 'SERVERLESS SEMENTARA (/TMP)'})`
                        : (dbStatus.error || 'SERVER TIDAK TERJANGKAU')}
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              className="ent-btn"
              style={{ minHeight: '44px' }}
              disabled={checkpointing || dbStatus.loading}
              onClick={handleRunCheckpoint}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>{checkpointing ? 'Memverifikasi...' : 'Verifikasi & Checkpoint DB'}</span>
            </button>
          </div>

          {dbStatus.connected && dbStatus.database?.warning && (
            <div
              role="alert"
              style={{
                padding: '0.75rem 0.9rem',
                borderRadius: '6px',
                background: '#FFFBEB',
                border: '1px solid #F59E0B',
                color: '#78350F',
                fontSize: '0.75rem',
                lineHeight: 1.55,
              }}
            >
              <strong>Peringatan Persistensi Produksi:</strong> {dbStatus.database.warning}
            </div>
          )}

          {dbStatus.connected && dbStatus.database && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))',
                gap: '0.65rem',
                paddingTop: '0.65rem',
                borderTop: '1px solid #D8E4EA',
                fontSize: '0.74rem',
              }}
            >
              <div>
                <span style={{ display: 'block', color: '#475569', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>BERKAS &amp; UKURAN DB</span>
                <strong style={{ color: '#072534' }}>
                  {dbStatus.database.dbFileName} ({formatBytes(dbStatus.database.fileSizeBytes)})
                </strong>
              </div>
              <div>
                <span style={{ display: 'block', color: '#475569', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>AKUN &amp; SESI AKTIF</span>
                <strong style={{ color: '#072534' }}>
                  {dbStatus.database.tables?.activeUsers ?? 0} akun aktif · {dbStatus.database.tables?.activeSessions ?? 0} sesi
                </strong>
              </div>
              <div>
                <span style={{ display: 'block', color: '#475569', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>STORE &amp; LOG AUDIT</span>
                <strong style={{ color: '#072534' }}>
                  {dbStatus.database.tables?.kvStores ?? 0} store · {dbStatus.database.tables?.auditLogs ?? 0} log
                </strong>
              </div>
              <div>
                <span style={{ display: 'block', color: '#475569', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>RANTAI AUDIT SHA-256</span>
                <strong style={{ color: dbStatus.auditChain?.valid ? '#166534' : '#B91C1C' }}>
                  {dbStatus.auditChain?.valid ? 'VALID TERVERIFIKASI' : 'PERLU PEMERIKSAAN'}
                </strong>
              </div>
              <div>
                <span style={{ display: 'block', color: '#475569', fontFamily: 'var(--ent-mono)', fontSize: '0.64rem' }}>KONEKSI REALTIME &amp; VERSI</span>
                <strong style={{ color: '#094E68' }}>
                  {dbStatus.realtime?.authenticatedClients ?? 0} klien aktif · {dbStatus.realtime?.transportLabel || 'Realtime'} · {dbStatus.appVersion?.buildId || 'dev'}
                </strong>
              </div>
            </div>
          )}
        </div>

        {feedback.text && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            style={{
              padding: '0.78rem 1rem',
              borderRadius: '8px',
              fontSize: '0.8rem',
              fontWeight: 600,
              background: feedback.type === 'error' ? '#FEF2F2' : '#F7FAFB',
              border: feedback.type === 'error' ? '1px solid #FECACA' : '1px solid #094E68',
              color: feedback.type === 'error' ? '#B91C1C' : '#072534',
            }}
          >
            {feedback.text}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="ent-btn ent-btn-primary" type="submit" disabled={saving} style={{ minHeight: '44px' }}>
            <Check size={15} /> {saving ? 'Menyimpan ke Server...' : 'Simpan Kebijakan Sistem'}
          </button>
        </div>
      </div>
    </form>
  );
}
