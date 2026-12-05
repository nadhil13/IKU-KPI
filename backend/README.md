# Arsitektur Backend Fullstack PERFORMA ITPLN (Node.js + SQLite WAL + SSE Realtime)

Backend sistem evaluasi dan tata kelola Key Performance Indicator (KPI) Institut Teknologi PLN (ITPLN) yang siap diuji pada tahap Alpha hingga Beta:

- **Basis Data Persisten SQLite WAL ACID (`backend/src/services/database.js`)**:
  - 7 tabel relasional aktif (`users`, `sessions`, `kv_store`, `broadcasts`, `broadcast_acks`, `spi_audit_records`, `audit_logs`) dengan WAL journaling, seeding otomatis 18 akun resmi unit kerja + periode evaluasi + kebijakan default, serta skema referensi PostgreSQL/MySQL di `backend/database/`.
  - Pemuat variabel lingkungan otomatis (`backend/src/config/env.js`) membaca `.env` dan `backend/.env` tanpa dependensi tambahan.
  - Diagnostik kesiapan database via CLI: `npm run db:check`, serta endpoint Admin `GET /api/v1/system/status` dan `POST /api/v1/system/checkpoint`.
- **Autentikasi, Sesi Multi-Tab Terisolasi, & Metadata Publik Pra-Login**:
  - PBKDF2-HMAC-SHA512 + Token HMAC-SHA256 (`jti`), pelacakan sesi aktif bersamaan per akun, pemutusan sesi lain (`POST /api/v1/auth/sessions/revoke-others`), pencatatan waktu login terakhir (`lastLoginAt`), dan direktori non-sensitif pra-login (`GET /api/v1/public/meta`).
- **Perisai Keamanan & Anti-Overload**:
  - Rate Limiter Fixed-Window & Concurrency Limiter per IP, Brute-Force Login Shield, Sanitasi XSS & Prototype Pollution, serta Rantai Hash Audit Trail (`SHA-256`).
- **Realtime Sync & PWA Auto-Update**:
  - Kanal Server-Sent Events (`/api/v1/realtime/stream`), digest stateless (`/api/v1/realtime/digest`), siaran versi build (`app:version`), dan flush sinkronisasi `keepalive` saat tab ditutup atau logout.
- **Mode Deployment Alpha / Beta**:
  - **1-Command Fullstack Alpha Server (Frontend + Backend + SQLite WAL dalam 1 proses)**: `npm run alpha` (atau `npm run build` lalu `npm run start`).
  - **Mode Terpisah (Frontend & Backend berbeda domain)**: Setel `VITE_API_BASE_URL` di `.env` root dan `ALLOWED_ORIGINS` + `PERFORMA_DB_PATH` di `.env` server backend.
  - **Vercel Serverless Gateway**: `api/v1/[...route].js` (catatan: gunakan server Node.js persisten seperti VPS/Railway/Render untuk penyimpanan SQLite disk permanen pada Alpha/Beta).
