import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AddInternalNoteRequestSchema,
  AiAnalyzeRequestSchema,
  AiStructureRequestSchema,
  CreateIncidentRequestSchema,
  SoundPreferencesSchema,
  UpdateIncidentStatusRequestSchema,
} from '../shared/schemas.js';
import {
  addInternalNote,
  createIncident,
  deleteIncidentByCoordinator,
  deleteIncidentByReporter,
  getAttachmentById,
  getAttachmentsByIds,
  getIncidentByIdOrCode,
  getSoundPreferences,
  listIncidents,
  saveAttachmentRecord,
  updateIncidentStatus,
  updateSoundPreferences,
} from './db.js';
import { AiServiceError, analyzeProblem, structureReport } from './ai.js';
import { defaultGeminiService } from './services/geminiService.js';
import { createRateLimiter } from './rateLimit.js';

const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_DOC_MIME = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

function validateImageContent(filePath: string, mimeType: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= 0) return false;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);

    if (mimeType === 'image/jpeg') {
      return bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mimeType === 'image/png') {
      return (
        bytesRead >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    }
    if (mimeType === 'image/webp') {
      return (
        bytesRead >= 12 &&
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      );
    }
    if (mimeType === 'image/gif') {
      if (bytesRead < 6) return false;
      const sig = buf.toString('ascii', 0, 6);
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    return true;
  } catch {
    return false;
  }
}

export function getCoordinatorAccessCode(): string {
  return process.env.COORDINATOR_ACCESS_CODE?.trim() || 'RECORD-COORD-2026';
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

function resolveCorsOptions(explicitOrigin?: string): cors.CorsOptions {
  const raw = (explicitOrigin ?? process.env.CORS_ORIGIN ?? '').trim();
  if (!raw || raw === '*') {
    return {
      origin: true,
      allowedHeaders: ['Content-Type', 'X-Coordinator-Code', 'X-Tracking-Code'],
    };
  }

  const allowedOrigins = new Set(
    raw
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );

  return {
    origin(origin, callback) {
      // Allow same-origin/non-browser requests (curl, server healthchecks) without Origin header
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.trim().replace(/\/+$/, '');
      if (allowedOrigins.has(normalized)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed by CORS policy.'));
    },
    allowedHeaders: ['Content-Type', 'X-Coordinator-Code', 'X-Tracking-Code'],
  };
}

export interface CreateAppOptions {
  db: DatabaseSync;
  uploadsDir: string;
  unlinkFile?: (filePath: string) => void;
  corsOrigin?: string;
  rateLimit?: {
    enabled?: boolean;
    windowMs?: number;
    aiMax?: number;
    uploadMax?: number;
    authMax?: number;
  };
}

export function createApp(options: CreateAppOptions) {
  const { db, uploadsDir, unlinkFile } = options;

  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  const app = express();
  app.disable('x-powered-by');

  const trustProxyRaw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (trustProxyRaw === 'false' || trustProxyRaw === '0') {
    app.set('trust proxy', false);
  } else if (trustProxyRaw && /^\d+$/.test(trustProxyRaw)) {
    app.set('trust proxy', Number(trustProxyRaw));
  } else {
    app.set('trust proxy', 1);
  }

  app.use(cors(resolveCorsOptions(options.corsOrigin)));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  const rateLimitEnabled =
    options.rateLimit?.enabled ?? process.env.RATE_LIMIT_ENABLED?.trim().toLowerCase() !== 'false';
  const defaultWindowMs =
    options.rateLimit?.windowMs ?? parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
  const aiRateLimiter = createRateLimiter({
    enabled: rateLimitEnabled,
    windowMs: defaultWindowMs,
    maxRequests: options.rateLimit?.aiMax ?? parsePositiveInt(process.env.RATE_LIMIT_AI_MAX, 30),
    keyPrefix: 'ai',
    message: 'Too many AI analysis requests. Please wait briefly or continue manually.',
  });
  const uploadRateLimiter = createRateLimiter({
    enabled: rateLimitEnabled,
    windowMs: defaultWindowMs,
    maxRequests:
      options.rateLimit?.uploadMax ?? parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_MAX, 30),
    keyPrefix: 'upload',
    message: 'Too many file uploads in a short period. Please wait a moment and try again.',
  });
  const authRateLimiter = createRateLimiter({
    enabled: rateLimitEnabled,
    windowMs:
      options.rateLimit?.windowMs ??
      parsePositiveInt(process.env.RATE_LIMIT_AUTH_WINDOW_MS, 15 * 60_000),
    maxRequests:
      options.rateLimit?.authMax ?? parsePositiveInt(process.env.RATE_LIMIT_AUTH_MAX, 20),
    keyPrefix: 'coord-auth',
    message: 'Too many coordinator verification attempts. Please try again later.',
  });

  const isCoordinatorAuthorized = (req: express.Request): boolean => {
    const provided =
      req.header('x-coordinator-code') ||
      (typeof req.query.coordinatorCode === 'string' ? req.query.coordinatorCode : '');
    return Boolean(provided && provided.trim() === getCoordinatorAccessCode());
  };

  const requireCoordinatorAuth: express.RequestHandler = (req, res, next) => {
    if (!isCoordinatorAuthorized(req)) {
      res.status(401).json({
        error: 'Coordinator authorization required. Please sign in with a valid coordinator access code.',
        code: 'UNAUTHORIZED',
      });
      return;
    }
    next();
  };

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
      const safeName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`;
      cb(null, safeName);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: MAX_FILE_SIZE_BYTES },
    fileFilter: (_req, file, cb) => {
      if (ALLOWED_IMAGE_MIME.has(file.mimetype) || ALLOWED_DOC_MIME.has(file.mimetype)) {
        cb(null, true);
      } else {
        cb(
          new Error(
            'Unsupported file format. Allowed: JPG, PNG, WEBP, GIF, PDF, TXT, CSV, DOC, DOCX.',
          ),
        );
      }
    },
  });

  app.get('/api/health', (_req, res) => {
    let dbOk = false;
    let uploadsOk = false;

    try {
      const row = db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
      dbOk = row?.ok === 1;
    } catch {
      dbOk = false;
    }

    try {
      fs.accessSync(uploadsDir, fs.constants.R_OK | fs.constants.W_OK);
      uploadsOk = true;
    } catch {
      uploadsOk = false;
    }

    const ok = dbOk && uploadsOk;
    res.status(ok ? 200 : 503).json({
      ok,
      database: dbOk ? 'ok' : 'unavailable',
      uploads: uploadsOk ? 'ok' : 'unavailable',
      geminiConfigured: defaultGeminiService.isConfigured(),
      geminiCircuitState: defaultGeminiService.getCircuitState(),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/coordinator/verify', authRateLimiter, (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code || code !== getCoordinatorAccessCode()) {
      res.status(401).json({ error: 'Invalid coordinator access code.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/settings/sound', (_req, res) => {
    res.json(getSoundPreferences(db));
  });

  app.put('/api/settings/sound', requireCoordinatorAuth, (req, res) => {
    const parsed = SoundPreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid sound preferences payload',
        details: parsed.error.flatten(),
      });
      return;
    }
    const saved = updateSoundPreferences(db, parsed.data);
    res.json(saved);
  });

  app.post('/api/ai/analyze', aiRateLimiter, async (req, res) => {
    const parsed = AiAnalyzeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const attachments = getAttachmentsByIds(db, parsed.data.attachmentIds ?? []);
      const analysis = await analyzeProblem({
        description: parsed.data.description,
        location: parsed.data.location,
        attachments,
        uploadsDir,
        categoryOverride: parsed.data.categoryOverride,
      });
      res.json(analysis);
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.statusCode).json({
          error: err.userMessage,
          code: err.code,
          retryable: err.retryable,
          manualFallbackAvailable: true,
        });
        return;
      }
      console.error('[POST /api/ai/analyze]', err);
      res.status(500).json({
        error: 'Unexpected error during AI analysis.',
        code: 'GEMINI_INTERNAL_ERROR',
        retryable: false,
        manualFallbackAvailable: true,
      });
    }
  });

  app.post('/api/ai/structure', aiRateLimiter, async (req, res) => {
    const parsed = AiStructureRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const attachments = getAttachmentsByIds(db, parsed.data.attachmentIds ?? []);
      const structured = await structureReport({
        description: parsed.data.description,
        category: parsed.data.category,
        urgency: parsed.data.urgency,
        location: parsed.data.location,
        answers: parsed.data.answers,
        attachments,
        uploadsDir,
      });
      res.json(structured);
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.statusCode).json({
          error: err.userMessage,
          code: err.code,
          retryable: err.retryable,
          manualFallbackAvailable: true,
        });
        return;
      }
      console.error('[POST /api/ai/structure]', err);
      res.status(500).json({
        error: 'Unexpected error during report structuring.',
        code: 'GEMINI_INTERNAL_ERROR',
        retryable: false,
        manualFallbackAvailable: true,
      });
    }
  });

  app.post('/api/uploads', uploadRateLimiter, (req, res) => {
    upload.single('file')(req, res, (err) => {
      if (err) {
        const message =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds 5 MB maximum size.'
            : err.message || 'Upload failed.';
        res.status(400).json({ error: message });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'No file uploaded.' });
        return;
      }

      if (req.file.size <= 0) {
        try {
          (unlinkFile ?? fs.unlinkSync)(req.file.path);
        } catch {
          // ignore cleanup error
        }
        res.status(400).json({ error: 'Uploaded file is empty.' });
        return;
      }

      if (
        ALLOWED_IMAGE_MIME.has(req.file.mimetype) &&
        !validateImageContent(req.file.path, req.file.mimetype)
      ) {
        try {
          (unlinkFile ?? fs.unlinkSync)(req.file.path);
        } catch {
          // ignore cleanup error
        }
        res.status(400).json({
          error: 'Uploaded image appears corrupted or does not match its declared format.',
        });
        return;
      }

      const id = `att-${crypto.randomUUID()}`;
      try {
        const attachment = saveAttachmentRecord(db, {
          id,
          originalName: req.file.originalname,
          storedFilename: req.file.filename,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
          isImage: ALLOWED_IMAGE_MIME.has(req.file.mimetype),
        });
        res.status(201).json(attachment);
      } catch (dbErr) {
        try {
          if (req.file?.path && fs.existsSync(req.file.path)) {
            (unlinkFile ?? fs.unlinkSync)(req.file.path);
          }
        } catch {
          // Best-effort cleanup of orphaned upload
        }
        console.error('[POST /api/uploads]', dbErr);
        res.status(500).json({ error: 'Failed to store attachment metadata.' });
      }
    });
  });

  app.get('/api/attachments/:id', (req, res) => {
    const att = getAttachmentById(db, req.params.id);
    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }

    // Authorize: unattached draft upload, OR valid coordinator, OR matching tracking code
    let authorized = att.incidentId === null || isCoordinatorAuthorized(req);
    if (!authorized && att.incidentId) {
      const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
      if (code) {
        const incident = getIncidentByIdOrCode(db, code, false);
        if (incident && incident.id === att.incidentId) {
          authorized = true;
        }
      }
    }

    if (!authorized) {
      res.status(403).json({ error: 'Not authorized to access this attachment.' });
      return;
    }

    const resolvedBase = path.resolve(uploadsDir);
    const filePath = path.resolve(uploadsDir, path.basename(att.storedFilename));
    if (!filePath.startsWith(resolvedBase) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Attachment file is missing on disk.' });
      return;
    }

    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.type(att.mimeType);
    if (!att.isImage) {
      const safeDownloadName = path.basename(att.originalName).replace(/["\r\n]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    }
    res.sendFile(filePath);
  });

  app.post('/api/incidents', (req, res) => {
    const parsed = CreateIncidentRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid report payload',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const created = createIncident(db, parsed.data);
      res.status(201).json(created);
    } catch (err) {
      console.error('[POST /api/incidents]', err);
      res.status(500).json({ error: 'Failed to save incident report.' });
    }
  });

  app.get('/api/incidents', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const scope = req.query.scope;

    if (scope === 'coordinator') {
      if (!isCoordinatorAuthorized(req)) {
        res.status(401).json({
          error: 'Coordinator authorization required.',
          code: 'UNAUTHORIZED',
        });
        return;
      }
      const incidents = listIncidents(db, { status, q, includeInternal: true });
      res.json({ incidents });
      return;
    }

    // Public list requires explicit tracking codes owned by the caller's session/browser
    const rawCodes = typeof req.query.codes === 'string' ? req.query.codes : '';
    const codes = rawCodes
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);

    if (codes.length === 0) {
      res.json({ incidents: [] });
      return;
    }

    const incidents = listIncidents(db, { status, q, includeInternal: false, codes });
    res.json({ incidents });
  });

  app.get('/api/incidents/:idOrCode', (req, res) => {
    const wantInternal = req.query.scope === 'coordinator';
    if (wantInternal && !isCoordinatorAuthorized(req)) {
      res.status(401).json({
        error: 'Coordinator authorization required.',
        code: 'UNAUTHORIZED',
      });
      return;
    }
    const incident = getIncidentByIdOrCode(db, req.params.idOrCode, wantInternal);
    if (!incident) {
      res.status(404).json({ error: 'No report found with that ID or tracking reference.' });
      return;
    }
    res.json(incident);
  });

  app.patch('/api/incidents/:id/status', requireCoordinatorAuth, (req, res) => {
    const parsed = UpdateIncidentStatusRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid status update',
        details: parsed.error.flatten(),
      });
      return;
    }

    const updated = updateIncidentStatus(
      db,
      String(req.params.id),
      parsed.data.status,
      parsed.data.publicNote,
      parsed.data.actor,
    );
    if (!updated) {
      res.status(404).json({ error: 'Incident not found.' });
      return;
    }
    res.json(updated);
  });

  app.post('/api/incidents/:id/notes', requireCoordinatorAuth, (req, res) => {
    const parsed = AddInternalNoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid note payload',
        details: parsed.error.flatten(),
      });
      return;
    }

    const updated = addInternalNote(
      db,
      String(req.params.id),
      parsed.data.note,
      parsed.data.actor,
    );
    if (!updated) {
      res.status(404).json({ error: 'Incident not found.' });
      return;
    }
    res.json(updated);
  });

  app.delete('/api/incidents/:id', (req, res) => {
    const idParam = String(req.params.id ?? '').trim();
    if (!idParam) {
      res.status(400).json({ error: 'Invalid report ID.' });
      return;
    }

    const headerCode = req.header('x-tracking-code');
    const bodyCode =
      typeof req.body?.trackingCode === 'string' ? req.body.trackingCode : undefined;
    const queryCode =
      typeof req.query.code === 'string'
        ? req.query.code
        : typeof req.query.trackingCode === 'string'
          ? req.query.trackingCode
          : undefined;

    const coordinatorAuthorized = isCoordinatorAuthorized(req);
    const trackingCode = (headerCode || bodyCode || queryCode || '').trim();
    if (!coordinatorAuthorized && !trackingCode) {
      res.status(401).json({
        error: 'Tracking code or coordinator authorization is required to delete a report.',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    try {
      const result = coordinatorAuthorized
        ? deleteIncidentByCoordinator(db, idParam, uploadsDir, unlinkFile)
        : deleteIncidentByReporter(db, idParam, trackingCode, uploadsDir, unlinkFile);

      if (result.outcome === 'not_found') {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }

      if (result.outcome === 'unauthorized') {
        res.status(403).json({
          error: 'Invalid tracking code for this report.',
          code: 'FORBIDDEN',
        });
        return;
      }

      if (result.outcome === 'ineligible') {
        res.status(409).json({
          error:
            'This report can no longer be deleted because it has entered coordinator review.',
          code: 'DELETE_LOCKED',
          status: result.status,
          reviewLocked: result.reviewLocked,
        });
        return;
      }

      res.json({
        ok: true,
        deletedId: result.deletedId,
        trackingCode: result.trackingCode,
        message: 'Report deleted successfully.',
        fileCleanupWarnings: result.fileCleanupWarnings,
      });
    } catch (err) {
      console.error('[DELETE /api/incidents/:id]', err);
      res.status(500).json({ error: 'Failed to delete report.' });
    }
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    if (err instanceof Error && err.message === 'Origin not allowed by CORS policy.') {
      res.status(403).json({ error: err.message, code: 'CORS_FORBIDDEN' });
      return;
    }
    if (res.headersSent) {
      next(err);
      return;
    }
    console.error(`[${req.method} ${req.path}]`, err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
