/**
 * Skrip diagnostik & kesiapan database Alpha PERFORMA ITPLN (`npm run db:check`).
 * Memverifikasi koneksi SQLite WAL, integritas skema, seeding akun/periode, dan rantai hash audit SHA-256.
 */
import '../config/env.js';
import {
  getDatabase,
  closeDatabase,
  getDatabaseTelemetry,
  getPublicPortalMetadata,
  verifyAuditChain,
  runDatabaseCheckpoint,
} from '../services/database.js';
import { getAppVersionInfo } from '../services/appVersion.js';

try {
  getDatabase();
  const checkpoint = runDatabaseCheckpoint();
  const telemetry = getDatabaseTelemetry();
  const auditChain = verifyAuditChain();
  const publicMeta = getPublicPortalMetadata();
  const appVersion = getAppVersionInfo();

  const report = {
    ok: Boolean(telemetry.integrityOk && auditChain.valid),
    checkedAt: new Date().toISOString(),
    appVersion,
    database: telemetry,
    checkpoint: {
      ok: checkpoint.ok,
      integrity: checkpoint.integrity,
      checkpointedAt: checkpoint.checkpointedAt,
    },
    auditChain,
    portal: {
      institutionName: publicMeta.institutionName,
      activePeriod: publicMeta.activePeriod?.label || '-',
      activeAccounts: publicMeta.accountCount,
      maintenanceMode: publicMeta.maintenanceMode,
    },
  };

  console.log(JSON.stringify(report, null, 2));
  closeDatabase();
  if (!report.ok) {
    process.exit(1);
  }
} catch (err) {
  console.error('[DB-CHECK-FAILED]', err?.message || err);
  closeDatabase();
  process.exit(1);
}
