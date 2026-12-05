# Arsitektur Backend PERFORMA ITPLN (Khusus KPI - Node.js + SQLite WAL + SSE Realtime)

Backend sistem evaluasi dan tata kelola Key Performance Indicator (KPI) Institut Teknologi PLN (ITPLN) yang menangani:
- **Autentikasi, Sesi Multi-Tab Terisolasi, & Deteksi Sesi Ganda Realtime**: PBKDF2-HMAC-SHA512 + Token HMAC-SHA256 (`jti`), pelacakan sesi aktif bersamaan per akun, pemutusan sesi lain (`POST /api/v1/auth/sessions/revoke-others`), serta pencatatan waktu login terakhir (`lastLoginAt`).
- **Perisai Keamanan & Anti-Overload**: Rate Limiter Fixed-Window & Concurrency Limiter per IP, Brute-Force Login Shield, Sanitasi XSS & Prototype Pollution, serta Rantai Hash Audit Trail (`SHA-256`).
- **Pemisahan Modul Domain KPI**:
  - `src/modules/kpi/`: Otorisasi ketat per baris indikator berbasis kode PIC (`kpiAccessPolicy.js`), pemisahan peran Admin vs Unit PRP, input mandiri KPI SPI (`D_6`), serta penyembunyian data unit kerja dari SPI sebelum disahkan Admin (`APPROVED` / `LOCKED`).
  - `src/modules/reports/`: Generator ekspor lembar laporan PDF A4 Landscape biner (`pdfReportGenerator.js`), ekspor Excel (`.xls`), serta verifikasi bukti dukung/tautan eviden (`POST /api/v1/evidence/verify-link`).
  - `src/services/realtimeHub.js`: Kanal Server-Sent Events (SSE) realtime untuk notifikasi pengajuan KPI, catatan revisi eviden, dan peringatan login sesi ganda.
- **Mode Deployment**:
  - **Standalone Node Server**: `npm run backend` (`backend/src/server.js`)
  - **Vercel Serverless Hosting**: `api/v1/[...route].js`
