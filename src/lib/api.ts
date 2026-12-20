import {
  AiAnalysisResponseSchema,
  AiStructuredReportSchema,
  type AiAnalysisResponse,
  type AiStructuredReport,
  type CreateIncidentRequest,
  type IncidentRecord,
  type IncidentStatus,
  type SoundPreferences,
  type UploadedAttachment,
  type UrgencyLevel,
} from '../../shared/schemas';

const RAW_API_BASE = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');

export const API_BASE_URL = RAW_API_BASE;

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function resolveAssetUrl(url: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return apiUrl(url);
}

function normalizeAttachment(att: UploadedAttachment): UploadedAttachment {
  return {
    ...att,
    url: resolveAssetUrl(att.url),
  };
}

function normalizeIncident(incident: IncidentRecord): IncidentRecord {
  return {
    ...incident,
    attachments: (incident.attachments ?? []).map(normalizeAttachment),
  };
}

export class ApiError extends Error {
  status: number;
  code?: string;
  manualFallbackAvailable?: boolean;

  constructor(
    message: string,
    status: number,
    code?: string,
    manualFallbackAvailable?: boolean,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.manualFallbackAvailable = manualFallbackAvailable;
  }
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(
      message,
      res.status,
      typeof data?.code === 'string' ? data.code : undefined,
      Boolean(data?.manualFallbackAvailable),
    );
  }
  return data as T;
}

export async function getHealth(): Promise<{
  ok: boolean;
  geminiConfigured: boolean;
  timestamp: string;
}> {
  const res = await fetch(apiUrl('/api/health'));
  return handleJson(res);
}

export async function analyzeProblemApi(payload: {
  description: string;
  location?: string;
  attachmentIds?: string[];
  categoryOverride?: string;
}): Promise<AiAnalysisResponse> {
  const res = await fetch(apiUrl('/api/ai/analyze'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await handleJson<unknown>(res);
  return AiAnalysisResponseSchema.parse(json);
}

export async function structureReportApi(payload: {
  description: string;
  category: string;
  urgency: UrgencyLevel;
  location?: string;
  answers: Record<string, string | string[]>;
  attachmentIds?: string[];
}): Promise<AiStructuredReport> {
  const res = await fetch(apiUrl('/api/ai/structure'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await handleJson<unknown>(res);
  return AiStructuredReportSchema.parse(json);
}

export async function uploadFileApi(file: File): Promise<UploadedAttachment> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(apiUrl('/api/uploads'), {
    method: 'POST',
    body: form,
  });
  return normalizeAttachment(await handleJson<UploadedAttachment>(res));
}

export async function createIncidentApi(
  payload: CreateIncidentRequest,
): Promise<IncidentRecord> {
  const res = await fetch(apiUrl('/api/incidents'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return normalizeIncident(await handleJson<IncidentRecord>(res));
}

export async function verifyCoordinatorCodeApi(code: string): Promise<boolean> {
  const res = await fetch(apiUrl('/api/coordinator/verify'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data?.error || 'Invalid coordinator access code.', res.status);
  }
  return true;
}

export async function listIncidentsApi(params?: {
  status?: string;
  q?: string;
  codes?: string[];
  coordinatorCode?: string;
}): Promise<IncidentRecord[]> {
  const sp = new URLSearchParams();
  if (params?.status && params.status !== 'all') sp.set('status', params.status);
  if (params?.q?.trim()) sp.set('q', params.q.trim());
  if (params?.coordinatorCode) {
    sp.set('scope', 'coordinator');
  } else if (params?.codes && params.codes.length > 0) {
    sp.set('codes', params.codes.join(','));
  }

  const headers: Record<string, string> = {};
  if (params?.coordinatorCode) {
    headers['X-Coordinator-Code'] = params.coordinatorCode;
  }

  const qs = sp.toString();
  const res = await fetch(apiUrl(`/api/incidents${qs ? `?${qs}` : ''}`), { headers });
  const data = await handleJson<{ incidents: IncidentRecord[] }>(res);
  return data.incidents.map(normalizeIncident);
}

export async function getIncidentApi(
  idOrCode: string,
  coordinatorCode?: string,
): Promise<IncidentRecord> {
  const qs = coordinatorCode ? '?scope=coordinator' : '';
  const headers: Record<string, string> = {};
  if (coordinatorCode) {
    headers['X-Coordinator-Code'] = coordinatorCode;
  }
  const res = await fetch(
    apiUrl(`/api/incidents/${encodeURIComponent(idOrCode)}${qs}`),
    { headers },
  );
  return normalizeIncident(await handleJson<IncidentRecord>(res));
}

export async function updateIncidentStatusApi(
  id: string,
  status: IncidentStatus,
  coordinatorCode: string,
  publicNote?: string,
): Promise<IncidentRecord> {
  const res = await fetch(
    apiUrl(`/api/incidents/${encodeURIComponent(id)}/status`),
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordinatorCode,
      },
      body: JSON.stringify({ status, publicNote }),
    },
  );
  return normalizeIncident(await handleJson<IncidentRecord>(res));
}

export async function addInternalNoteApi(
  id: string,
  note: string,
  coordinatorCode: string,
): Promise<IncidentRecord> {
  const res = await fetch(
    apiUrl(`/api/incidents/${encodeURIComponent(id)}/notes`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordinatorCode,
      },
      body: JSON.stringify({ note }),
    },
  );
  return normalizeIncident(await handleJson<IncidentRecord>(res));
}

export async function deleteIncidentApi(
  id: string,
  trackingCode: string,
): Promise<{ ok: boolean; deletedId: string; trackingCode: string; message: string }> {
  const res = await fetch(apiUrl(`/api/incidents/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: {
      'X-Tracking-Code': trackingCode,
    },
  });
  return handleJson(res);
}

export async function deleteIncidentAsCoordinatorApi(
  id: string,
  coordinatorCode: string,
): Promise<{ ok: boolean; deletedId: string; trackingCode: string; message: string }> {
  const res = await fetch(apiUrl(`/api/incidents/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: {
      'X-Coordinator-Code': coordinatorCode,
    },
  });
  return handleJson(res);
}

export async function getSoundPreferencesApi(): Promise<SoundPreferences> {
  const res = await fetch(apiUrl('/api/settings/sound'));
  return handleJson<SoundPreferences>(res);
}

export async function updateSoundPreferencesApi(
  prefs: SoundPreferences,
  coordinatorCode: string,
): Promise<SoundPreferences> {
  const res = await fetch(apiUrl('/api/settings/sound'), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Coordinator-Code': coordinatorCode,
    },
    body: JSON.stringify(prefs),
  });
  return handleJson<SoundPreferences>(res);
}
