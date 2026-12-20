# Deployment Guide

Record ships as a single self-contained Node.js (`>= 22.5`) service that compiles both the React/Vite frontend (`dist/`) and the Express/SQLite API (`dist-server/`) and serves them together, or optionally supports split-origin frontend/backend hosting.

---

## 1. Docker & Docker Compose (Recommended)

Docker runs the compiled production server as a non-root `node` user with persistent named volumes for SQLite (`/app/data/record.db`) and uploaded evidence (`/app/uploads`).

1. Copy `.env.example` to `.env` and set your production values:
   - `GEMINI_API_KEY` (required for AI analysis; manual fallback works without it)
   - `COORDINATOR_ACCESS_CODE` (choose a strong secret code)
2. Build and start the container:
   ```bash
   docker compose up -d --build
   ```
3. Verify readiness:
   ```bash
   curl http://localhost:3001/api/health
   ```

---

## 2. Node.js Direct Production Deployment (VPS / Bare Metal / VM)

Requirements: **Node.js `>= 22.5`** (required for built-in `node:sqlite`).

```bash
npm ci
npm run build        # builds Vite client (dist/) + server TypeScript (dist-server/)
NODE_ENV=production npm start
```

Put a TLS-terminating reverse proxy (Nginx, Caddy, Cloudflare Tunnel, or load balancer) in front of `PORT` (`3001`). HTTPS is required in production for browser Voice Dictation (`SpeechRecognition`) and Geolocation (`navigator.geolocation`).

---

## 3. Cloud PaaS Blueprints

### Render (`render.yaml`)
- Uses `Dockerfile` with a persistent disk mounted at `/var/data` (`DATABASE_PATH=/var/data/record.db`, `UPLOADS_DIR=/var/data/uploads`).
- Health check path: `/api/health`.
- Automatically generates `COORDINATOR_ACCESS_CODE` and prompts for `GEMINI_API_KEY`.

### Railway (`railway.json`)
- Builds using `Dockerfile` with `/api/health` healthcheck.
- Attach a persistent volume and set `DATABASE_PATH=/app/data/record.db` and `UPLOADS_DIR=/app/uploads` (mounting the volume to `/app/data` and `/app/uploads`, or mount `/var/data` and point both paths inside `/var/data`).

---

## 4. Optional Split-Origin Deployment

If you host the static frontend (`dist/`) separately from the API server:

1. **Frontend build:** Set `VITE_API_URL=https://api.your-domain.com` during `npm run build:client`.
2. **Backend runtime:** Set `CORS_ORIGIN=https://your-frontend-domain.com` (comma-separated for multiple origins).
3. **Attachments:** The backend sets `Cross-Origin-Resource-Policy: cross-origin` on `GET /api/attachments/:id` and the frontend normalizes attachment URLs with `VITE_API_URL`.

---

## 5. Health Check & Graceful Shutdown

- `GET /api/health` verifies SQLite connectivity (`SELECT 1`), uploads directory read/write access, and reports Gemini configuration and circuit breaker state (`200 OK` when ready, `503 Service Unavailable` if storage/DB is unhealthy).
- `SIGTERM` and `SIGINT` drain active HTTP requests and cleanly close the SQLite WAL database before exiting.
