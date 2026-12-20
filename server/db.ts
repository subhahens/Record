import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_SOUND_PREFERENCES,
  SoundPreferencesSchema,
  type CreateIncidentRequest,
  type IncidentRecord,
  type IncidentStatus,
  type InternalNoteEntry,
  type SoundPreferences,
  type StatusHistoryEntry,
  type UploadedAttachment,
} from '../shared/schemas.js';

export interface StoredAttachmentRow {
  id: string;
  incidentId: string | null;
  originalName: string;
  storedFilename: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  createdAt: string;
}

export function createDatabase(dbPath: string): DatabaseSync {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      tracking_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      original_description TEXT NOT NULL,
      ai_summary TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL DEFAULT '',
      urgency TEXT NOT NULL DEFAULT 'Medium',
      severity_label TEXT NOT NULL DEFAULT 'Medium — Standard Review',
      additional_details TEXT NOT NULL DEFAULT '',
      answers_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'Submitted',
      ai_source TEXT NOT NULL DEFAULT 'manual',
      review_locked INTEGER NOT NULL DEFAULT 0,
      is_test_data INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      incident_id TEXT NULL,
      original_name TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      is_image INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'System',
      created_at TEXT NOT NULL,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS internal_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id TEXT NOT NULL,
      note TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'Coordinator',
      created_at TEXT NOT NULL,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_incidents_tracking_code ON incidents(tracking_code);
    CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
    CREATE INDEX IF NOT EXISTS idx_attachments_incident ON attachments(incident_id);
    CREATE INDEX IF NOT EXISTS idx_status_history_incident ON status_history(incident_id);
    CREATE INDEX IF NOT EXISTS idx_internal_notes_incident ON internal_notes(incident_id);
  `);

  // Safe migration for any pre-existing database created before is_test_data / review_locked columns
  try {
    db.exec('ALTER TABLE incidents ADD COLUMN is_test_data INTEGER NOT NULL DEFAULT 0;');
  } catch {
    // Column already exists
  }
  try {
    db.exec('ALTER TABLE incidents ADD COLUMN review_locked INTEGER NOT NULL DEFAULT 0;');
  } catch {
    // Column already exists
  }
  db.exec(`
    UPDATE incidents
    SET review_locked = 1
    WHERE review_locked = 0
      AND (
        status != 'Submitted'
        OR EXISTS (
          SELECT 1 FROM status_history sh
          WHERE sh.incident_id = incidents.id AND sh.status != 'Submitted'
        )
      );
  `);

  return db;
}

export function saveAttachmentRecord(
  db: DatabaseSync,
  input: {
    id: string;
    originalName: string;
    storedFilename: string;
    mimeType: string;
    sizeBytes: number;
    isImage: boolean;
  },
): UploadedAttachment {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO attachments (
      id, incident_id, original_name, stored_filename, mime_type, size_bytes, is_image, created_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
  `).run(
    input.id,
    input.originalName,
    input.storedFilename,
    input.mimeType,
    input.sizeBytes,
    input.isImage ? 1 : 0,
    now,
  );

  return {
    id: input.id,
    originalName: input.originalName,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    url: `/api/attachments/${input.id}`,
    isImage: input.isImage,
  };
}

export function getAttachmentById(
  db: DatabaseSync,
  id: string,
): StoredAttachmentRow | null {
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    incidentId: row.incident_id ? String(row.incident_id) : null,
    originalName: String(row.original_name),
    storedFilename: String(row.stored_filename),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    isImage: Number(row.is_image) === 1,
    createdAt: String(row.created_at),
  };
}

export function getAttachmentsByIds(
  db: DatabaseSync,
  ids: string[],
): StoredAttachmentRow[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM attachments WHERE id IN (${placeholders})`)
    .all(...ids) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: String(row.id),
    incidentId: row.incident_id ? String(row.incident_id) : null,
    originalName: String(row.original_name),
    storedFilename: String(row.stored_filename),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    isImage: Number(row.is_image) === 1,
    createdAt: String(row.created_at),
  }));
}

export function getAttachmentsForIncident(
  db: DatabaseSync,
  incidentId: string,
  trackingCode: string,
): UploadedAttachment[] {
  const rows = db
    .prepare('SELECT * FROM attachments WHERE incident_id = ? ORDER BY created_at ASC')
    .all(incidentId) as Record<string, unknown>[];

  return rows.map((row) => {
    const id = String(row.id);
    return {
      id,
      originalName: String(row.original_name),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      url: `/api/attachments/${id}?code=${encodeURIComponent(trackingCode)}`,
      isImage: Number(row.is_image) === 1,
    };
  });
}

function safeParseAnswers(raw: unknown): Record<string, string | string[]> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string | string[]>)
      : {};
  } catch {
    return {};
  }
}

function mapIncidentRow(
  db: DatabaseSync,
  row: Record<string, unknown>,
): IncidentRecord {
  const id = String(row.id);
  const trackingCode = String(row.tracking_code);
  const status = row.status as IncidentStatus;
  const reviewLocked = Number(row.review_locked ?? 0) === 1;
  return {
    id,
    trackingCode,
    title: String(row.title),
    category: String(row.category),
    originalDescription: String(row.original_description),
    aiSummary: String(row.ai_summary),
    location: String(row.location ?? ''),
    occurredAt: String(row.occurred_at ?? ''),
    urgency: (row.urgency as IncidentRecord['urgency']) ?? 'Medium',
    severityLabel: String(row.severity_label ?? ''),
    additionalDetails: String(row.additional_details ?? ''),
    answers: safeParseAnswers(row.answers_json),
    attachments: getAttachmentsForIncident(db, id, trackingCode),
    status,
    aiSource: String(row.ai_source ?? 'manual'),
    reviewLocked,
    canDelete: status === 'Submitted' && !reviewLocked,
    isTestData: Number(row.is_test_data ?? 0) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function generateTrackingCode(db: DatabaseSync): string {
  const year = new Date().getFullYear();
  const checkStmt = db.prepare('SELECT 1 FROM incidents WHERE tracking_code = ?');
  for (let i = 0; i < 25; i++) {
    const num = crypto.randomInt(1000, 9999);
    const code = `REC-${year}-${num}`;
    if (!checkStmt.get(code)) {
      return code;
    }
  }
  return `REC-${year}-${Date.now().toString().slice(-6)}`;
}

export function createIncident(db: DatabaseSync, input: CreateIncidentRequest): IncidentRecord {
  const id = `inc-${crypto.randomUUID()}`;
  const trackingCode = generateTrackingCode(db);
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`
      INSERT INTO incidents (
        id, tracking_code, title, category, original_description, ai_summary,
        location, occurred_at, urgency, severity_label, additional_details,
        answers_json, status, ai_source, is_test_data, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      trackingCode,
      input.title,
      input.category,
      input.originalDescription,
      input.aiSummary,
      input.location ?? '',
      input.occurredAt || now,
      input.urgency,
      input.severityLabel,
      input.additionalDetails ?? '',
      JSON.stringify(input.answers ?? {}),
      'Submitted',
      input.aiSource ?? 'manual',
      now,
      now,
    );

    if (input.attachmentIds && input.attachmentIds.length > 0) {
      const linkStmt = db.prepare(
        'UPDATE attachments SET incident_id = ? WHERE id = ? AND incident_id IS NULL',
      );
      for (const attId of input.attachmentIds) {
        linkStmt.run(id, attId);
      }
    }

    db.prepare(`
      INSERT INTO status_history (incident_id, status, message, actor, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      id,
      'Submitted',
      `Report confirmed by reporter and assigned tracking reference ${trackingCode}.`,
      'Guest Reporter',
      now,
    );

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getIncidentByIdOrCode(db, id, false)!;
}

export function listIncidents(
  db: DatabaseSync,
  filters?: { status?: string; q?: string; includeInternal?: boolean; codes?: string[] },
): IncidentRecord[] {
  const rows = db
    .prepare('SELECT * FROM incidents ORDER BY updated_at DESC, created_at DESC')
    .all() as Record<string, unknown>[];

  let results = rows.map((r) => mapIncidentRow(db, r));

  if (filters?.codes) {
    const codeSet = new Set(filters.codes.map((c) => c.toUpperCase()));
    results = results.filter((r) => codeSet.has(r.trackingCode.toUpperCase()));
  }

  if (filters?.status && filters.status !== 'all') {
    results = results.filter((r) => r.status === filters.status);
  }

  if (filters?.q && filters.q.trim()) {
    const q = filters.q.trim().toLowerCase();
    results = results.filter(
      (r) =>
        r.trackingCode.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        r.location.toLowerCase().includes(q) ||
        r.aiSummary.toLowerCase().includes(q),
    );
  }

  if (filters?.includeInternal) {
    return results.map((r) => ({
      ...r,
      statusHistory: getStatusHistory(db, r.id),
      internalNotes: getInternalNotes(db, r.id),
    }));
  }

  return results;
}

export function getStatusHistory(db: DatabaseSync, incidentId: string): StatusHistoryEntry[] {
  const rows = db
    .prepare('SELECT * FROM status_history WHERE incident_id = ? ORDER BY created_at DESC, id DESC')
    .all(incidentId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: Number(r.id),
    incidentId: String(r.incident_id),
    status: r.status as IncidentStatus,
    message: String(r.message),
    actor: String(r.actor),
    createdAt: String(r.created_at),
  }));
}

export function getInternalNotes(db: DatabaseSync, incidentId: string): InternalNoteEntry[] {
  const rows = db
    .prepare('SELECT * FROM internal_notes WHERE incident_id = ? ORDER BY created_at DESC, id DESC')
    .all(incidentId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: Number(r.id),
    incidentId: String(r.incident_id),
    note: String(r.note),
    actor: String(r.actor),
    createdAt: String(r.created_at),
  }));
}

export function getIncidentByIdOrCode(
  db: DatabaseSync,
  idOrCode: string,
  includeInternal = false,
): IncidentRecord | null {
  const normalized = idOrCode.trim();
  const row = db
    .prepare('SELECT * FROM incidents WHERE id = ? OR UPPER(tracking_code) = UPPER(?)')
    .get(normalized, normalized) as Record<string, unknown> | undefined;

  if (!row) return null;

  const incident = mapIncidentRow(db, row);
  incident.statusHistory = getStatusHistory(db, incident.id);
  if (includeInternal) {
    incident.internalNotes = getInternalNotes(db, incident.id);
  }
  return incident;
}

export function updateIncidentStatus(
  db: DatabaseSync,
  idOrCode: string,
  status: IncidentStatus,
  publicNote?: string,
  actor = 'Coordinator',
): IncidentRecord | null {
  const now = new Date().toISOString();
  const locksReview = status !== 'Submitted' ? 1 : 0;
  let incidentId = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    const row = db
      .prepare('SELECT id FROM incidents WHERE id = ? OR UPPER(tracking_code) = UPPER(?)')
      .get(idOrCode.trim(), idOrCode.trim()) as { id: string } | undefined;

    if (!row) {
      db.exec('ROLLBACK;');
      return null;
    }

    incidentId = row.id;
    db.prepare(`
      UPDATE incidents
      SET status = ?,
          review_locked = CASE WHEN ? = 1 THEN 1 ELSE review_locked END,
          updated_at = ?
      WHERE id = ?
    `).run(status, locksReview, now, incidentId);

    const defaultMessages: Record<IncidentStatus, string> = {
      Submitted: 'Report marked as Submitted.',
      'Under Review': 'Assigned to a platform coordinator to verify details and priority.',
      'In Progress': 'Coordinator routed the report and follow-up action is in progress.',
      Resolved: 'Issue addressed and resolution summary posted.',
      Closed: 'Report archived for reference.',
    };

    const message = publicNote?.trim() || defaultMessages[status];
    db.prepare(`
      INSERT INTO status_history (incident_id, status, message, actor, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(incidentId, status, message, actor, now);

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  return getIncidentByIdOrCode(db, incidentId, true);
}

export type DeleteIncidentResult =
  | { outcome: 'not_found' }
  | { outcome: 'unauthorized' }
  | { outcome: 'ineligible'; status: IncidentStatus; reviewLocked: boolean }
  | {
      outcome: 'deleted';
      deletedId: string;
      trackingCode: string;
      fileCleanupWarnings: string[];
    };

function cleanupIncidentAttachmentFiles(
  uploadsDir: string,
  storedFilenames: string[],
  unlinkFile: (filePath: string) => void,
): string[] {
  const fileCleanupWarnings: string[] = [];
  const resolvedBase = path.resolve(uploadsDir);
  for (const fname of storedFilenames) {
    const safePath = path.resolve(uploadsDir, path.basename(fname));
    if (!safePath.startsWith(resolvedBase)) {
      fileCleanupWarnings.push(`Skipped unsafe path for ${fname}`);
      continue;
    }
    try {
      unlinkFile(safePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        console.warn(`[Record] Attachment file cleanup warning (${fname}):`, (err as Error).message);
        fileCleanupWarnings.push(`Could not remove file ${fname}: ${(err as Error).message}`);
      }
    }
  }
  return fileCleanupWarnings;
}

export function deleteIncidentByReporter(
  db: DatabaseSync,
  idOrCode: string,
  trackingCode: string,
  uploadsDir: string,
  unlinkFile: (filePath: string) => void = (p) => fs.unlinkSync(p),
): DeleteIncidentResult {
  const normalizedTarget = idOrCode.trim();
  const normalizedCode = trackingCode.trim();
  let deletedId = '';
  let resolvedTrackingCode = '';
  let storedFilenames: string[] = [];

  db.exec('BEGIN IMMEDIATE;');
  try {
    const row = db
      .prepare(
        'SELECT id, tracking_code, status, review_locked FROM incidents WHERE id = ? OR UPPER(tracking_code) = UPPER(?)',
      )
      .get(normalizedTarget, normalizedTarget) as
      | { id: string; tracking_code: string; status: string; review_locked: number }
      | undefined;

    if (!row) {
      db.exec('ROLLBACK;');
      return { outcome: 'not_found' };
    }

    if (!normalizedCode || row.tracking_code.toUpperCase() !== normalizedCode.toUpperCase()) {
      db.exec('ROLLBACK;');
      return { outcome: 'unauthorized' };
    }

    const reviewLocked = Number(row.review_locked ?? 0) === 1;
    if (row.status !== 'Submitted' || reviewLocked) {
      db.exec('ROLLBACK;');
      return {
        outcome: 'ineligible',
        status: row.status as IncidentStatus,
        reviewLocked,
      };
    }

    const attRows = db
      .prepare('SELECT stored_filename FROM attachments WHERE incident_id = ?')
      .all(row.id) as Array<{ stored_filename: string }>;
    storedFilenames = attRows.map((a) => String(a.stored_filename));

    const delResult = db
      .prepare(
        "DELETE FROM incidents WHERE id = ? AND status = 'Submitted' AND review_locked = 0",
      )
      .run(row.id);

    if (delResult.changes === 0) {
      db.exec('ROLLBACK;');
      return {
        outcome: 'ineligible',
        status: row.status as IncidentStatus,
        reviewLocked: true,
      };
    }

    deletedId = row.id;
    resolvedTrackingCode = row.tracking_code;
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }

  // Database deletion is committed; now safely clean up physical attachment files
  const fileCleanupWarnings = cleanupIncidentAttachmentFiles(
    uploadsDir,
    storedFilenames,
    unlinkFile,
  );

  return {
    outcome: 'deleted',
    deletedId,
    trackingCode: resolvedTrackingCode,
    fileCleanupWarnings,
  };
}

export function deleteIncidentByCoordinator(
  db: DatabaseSync,
  idOrCode: string,
  uploadsDir: string,
  unlinkFile: (filePath: string) => void = (p) => fs.unlinkSync(p),
): DeleteIncidentResult {
  const normalizedTarget = idOrCode.trim();
  let deletedId = '';
  let resolvedTrackingCode = '';
  let storedFilenames: string[] = [];

  db.exec('BEGIN IMMEDIATE;');
  try {
    const row = db
      .prepare(
        'SELECT id, tracking_code FROM incidents WHERE id = ? OR UPPER(tracking_code) = UPPER(?)',
      )
      .get(normalizedTarget, normalizedTarget) as
      | { id: string; tracking_code: string }
      | undefined;

    if (!row) {
      db.exec('ROLLBACK;');
      return { outcome: 'not_found' };
    }

    const attRows = db
      .prepare('SELECT stored_filename FROM attachments WHERE incident_id = ?')
      .all(row.id) as Array<{ stored_filename: string }>;
    storedFilenames = attRows.map((a) => String(a.stored_filename));

    const delResult = db.prepare('DELETE FROM incidents WHERE id = ?').run(row.id);
    if (delResult.changes === 0) {
      db.exec('ROLLBACK;');
      return { outcome: 'not_found' };
    }

    deletedId = row.id;
    resolvedTrackingCode = row.tracking_code;
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }

  const fileCleanupWarnings = cleanupIncidentAttachmentFiles(
    uploadsDir,
    storedFilenames,
    unlinkFile,
  );

  return {
    outcome: 'deleted',
    deletedId,
    trackingCode: resolvedTrackingCode,
    fileCleanupWarnings,
  };
}

export function addInternalNote(
  db: DatabaseSync,
  idOrCode: string,
  note: string,
  actor = 'Coordinator',
): IncidentRecord | null {
  const existing = getIncidentByIdOrCode(db, idOrCode, true);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO internal_notes (incident_id, note, actor, created_at)
    VALUES (?, ?, ?, ?)
  `).run(existing.id, note.trim(), actor, now);

  db.prepare('UPDATE incidents SET updated_at = ? WHERE id = ?').run(now, existing.id);

  return getIncidentByIdOrCode(db, existing.id, true);
}

const SOUND_SETTINGS_KEY = 'sound_preferences';

export function getSoundPreferences(db: DatabaseSync): SoundPreferences {
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get(SOUND_SETTINGS_KEY) as { value_json?: unknown } | undefined;
  if (!row || typeof row.value_json !== 'string') {
    return structuredClone(DEFAULT_SOUND_PREFERENCES);
  }
  try {
    const parsed = SoundPreferencesSchema.safeParse(JSON.parse(row.value_json));
    return parsed.success ? parsed.data : structuredClone(DEFAULT_SOUND_PREFERENCES);
  } catch {
    return structuredClone(DEFAULT_SOUND_PREFERENCES);
  }
}

export function updateSoundPreferences(
  db: DatabaseSync,
  prefs: SoundPreferences,
): SoundPreferences {
  const validated = SoundPreferencesSchema.parse(prefs);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(SOUND_SETTINGS_KEY, JSON.stringify(validated), now);
  return validated;
}
