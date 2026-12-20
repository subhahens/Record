import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createDatabase } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST?.trim() || '0.0.0.0';
const DB_PATH = path.resolve(process.env.DATABASE_PATH || './data/record.db');
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || './uploads');

const db = createDatabase(DB_PATH);
const app = createApp({ db, uploadsDir: UPLOADS_DIR });

function resolveDistDir(): string | null {
  const currentFileDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(currentFileDir, '../dist'),
    path.resolve(currentFileDir, '../../dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

// Always return JSON 404 for unknown API endpoints instead of falling through to SPA HTML
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

const distDir = resolveDistDir();
if (distDir) {
  app.use(
    express.static(distDir, {
      maxAge: '1y',
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = app.listen(PORT, HOST, () => {
  console.log(`[Record API] Listening on http://${HOST}:${PORT}`);
  console.log(`[Record API] Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`[Record API] SQLite database: ${DB_PATH}`);
  console.log(`[Record API] Uploads directory: ${UPLOADS_DIR}`);
  console.log(
    `[Record API] Frontend bundle: ${distDir ? `serving ${distDir}` : 'not built (API-only mode)'}`,
  );
  console.log(
    `[Record API] Gemini integration: ${process.env.GEMINI_API_KEY?.trim() ? 'configured' : 'UNAVAILABLE (missing GEMINI_API_KEY)'}`,
  );
  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.COORDINATOR_ACCESS_CODE?.trim()
  ) {
    console.warn(
      '[Record API] WARNING: COORDINATOR_ACCESS_CODE is not set in production; using the default fallback access code. Set COORDINATOR_ACCESS_CODE immediately.',
    );
  }
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Record API] Received ${signal}, shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    console.error('[Record API] Graceful shutdown timed out, forcing exit.');
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close((err) => {
    clearTimeout(forceTimer);
    try {
      db.close();
    } catch (dbErr) {
      console.error('[Record API] Error closing SQLite database:', dbErr);
    }
    if (err) {
      console.error('[Record API] Error closing HTTP server:', err);
      process.exit(1);
    }
    console.log('[Record API] Shutdown complete.');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
