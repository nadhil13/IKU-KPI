/**
 * Vercel Serverless API Gateway untuk PERFORMA ITPLN (/api/v1/*).
 * Menjalankan sinkronisasi lintas-kontainer otomatis (bila remote persistence dikonfigurasi)
 * sebelum & sesudah meneruskan permintaan ke router backend terpusat (handleApiRequest).
 */
import '../../backend/src/config/env.js';
import { handleApiRequest } from '../../backend/src/routes/apiRouter.js';
import { getDatabase } from '../../backend/src/services/database.js';
import {
  isRemotePersistenceEnabled,
  syncFromRemoteIfNeeded,
} from '../../backend/src/services/remotePersistence.js';

export default async function handler(req, res) {
  const db = getDatabase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || 'GET');
  // Mutasi disinkronkan di dalam kunci tulis terdistribusi oleh handleApiRequest agar anti lost-update
  if (!isMutation && isRemotePersistenceEnabled()) {
    const reqPath = String(req.url || '').split('?')[0];
    const forceFreshRead = reqPath === '/api/v1/bootstrap'
      || reqPath === '/api/v1/broadcasts'
      || reqPath === '/api/v1/realtime/digest';
    let syncRes = await syncFromRemoteIfNeeded(db, forceFreshRead ? { force: true } : undefined);
    if (!syncRes?.synced && forceFreshRead) {
      syncRes = await syncFromRemoteIfNeeded(db, { force: true });
    }
    if (syncRes?.synced) {
      req._remotePreSynced = true;
    } else if (reqPath === '/api/v1/broadcasts' || reqPath === '/api/v1/realtime/digest') {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'Gagal menyinkronkan state terbaru dari penyimpanan pusat.' }));
      return;
    }
  }
  const handled = await handleApiRequest(req, res);
  if (!handled && !res.writableEnded) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Endpoint API tidak ditemukan.' }));
  }
}
