import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createDatabase } from '../db.js';
import { createApp, getCoordinatorAccessCode } from '../app.js';

function startTestServer(
  existingTmpDir?: string,
  unlinkFile?: (filePath: string) => void,
) {
  const tmpDir = existingTmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'record-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const uploadsDir = path.join(tmpDir, 'uploads');
  const db = createDatabase(dbPath);
  const app = createApp({ db, uploadsDir, unlinkFile });

  return new Promise<{
    tmpDir: string;
    uploadsDir: string;
    db: ReturnType<typeof createDatabase>;
    baseUrl: string;
    close: (cleanup?: boolean) => Promise<void>;
  }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        tmpDir,
        uploadsDir,
        db,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: (cleanup = true) =>
          new Promise<void>((res) => {
            server.close(() => {
              try {
                db.close();
              } catch {
                // ignore if already closed by test
              }
              if (cleanup) {
                fs.rmSync(tmpDir, { recursive: true, force: true });
              }
              res();
            });
          }),
      });
    });
  });
}

test('Record real failure handling, authorization, attachments, and SQLite persistence', async (t) => {
  const originalKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const srv = await startTestServer();
  let trackingCode = '';
  let attachmentId = '';

  t.after(async () => {
    if (originalKey !== undefined) {
      process.env.GEMINI_API_KEY = originalKey;
    }
  });

  await t.test('GET /api/health reports geminiConfigured: false when key is missing', async () => {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; geminiConfigured: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.geminiConfigured, false);
  });

  await t.test('POST /api/ai/analyze returns 503 GEMINI_NOT_CONFIGURED when API key is missing (no fake AI)', async () => {
    const res = await fetch(`${srv.baseUrl}/api/ai/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'A water pipe burst on 5th Street.' }),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { code: string; manualFallbackAvailable: boolean };
    assert.equal(body.code, 'GEMINI_NOT_CONFIGURED');
    assert.equal(body.manualFallbackAvailable, true);
  });

  await t.test('POST /api/ai/analyze rejects invalid short input with 400', async () => {
    const res = await fetch(`${srv.baseUrl}/api/ai/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'hi' }),
    });
    assert.equal(res.status, 400);
  });

  await t.test('POST /api/uploads validates format and stores real file', async () => {
    const badForm = new FormData();
    badForm.append('file', new Blob(['#!/bin/sh'], { type: 'application/x-sh' }), 'evil.sh');
    const badRes = await fetch(`${srv.baseUrl}/api/uploads`, { method: 'POST', body: badForm });
    assert.equal(badRes.status, 400);

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const okForm = new FormData();
    okForm.append('file', new Blob([pngBytes], { type: 'image/png' }), 'pothole.png');
    const okRes = await fetch(`${srv.baseUrl}/api/uploads`, { method: 'POST', body: okForm });
    assert.equal(okRes.status, 201);
    const att = (await okRes.json()) as { id: string; url: string; isImage: boolean };
    attachmentId = att.id;
    assert.equal(att.isImage, true);
    assert.equal(att.url, `/api/attachments/${att.id}`);

    // Corrupted / disguised PNG (plain text with image/png MIME) -> 400
    const corruptForm = new FormData();
    corruptForm.append('file', new Blob(['not-a-real-png'], { type: 'image/png' }), 'corrupt.png');
    const corruptRes = await fetch(`${srv.baseUrl}/api/uploads`, { method: 'POST', body: corruptForm });
    assert.equal(corruptRes.status, 400);

    // Empty image file -> 400
    const emptyForm = new FormData();
    emptyForm.append('file', new Blob([], { type: 'image/jpeg' }), 'empty.jpg');
    const emptyRes = await fetch(`${srv.baseUrl}/api/uploads`, { method: 'POST', body: emptyForm });
    assert.equal(emptyRes.status, 400);
  });

  await t.test('Manual submission, attachment authorization, coordinator auth, and unknown code 404', async () => {
    // Unknown tracking reference returns 404
    const missingRes = await fetch(`${srv.baseUrl}/api/incidents/REC-9999-0000`);
    assert.equal(missingRes.status, 404);

    // Invalid report payload returns 400
    const badReport = await fetch(`${srv.baseUrl}/api/incidents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' }),
    });
    assert.equal(badReport.status, 400);

    // Valid manual report submission with attachmentId
    const createRes = await fetch(`${srv.baseUrl}/api/incidents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Water Pipe Burst on 5th Street',
        category: 'Public Infrastructure',
        originalDescription: 'Water is pooling near the 5th Street crosswalk.',
        aiSummary: 'Water pipe burst reported near 5th Street crosswalk.',
        location: '5th Street Crosswalk',
        attachmentIds: [attachmentId],
        aiSource: 'manual',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: string; trackingCode: string };
    trackingCode = created.trackingCode;

    // Attachment requires tracking code or coordinator auth once linked to an incident
    const unauthAtt = await fetch(`${srv.baseUrl}/api/attachments/${attachmentId}`);
    assert.equal(unauthAtt.status, 403);

    const authAtt = await fetch(
      `${srv.baseUrl}/api/attachments/${attachmentId}?code=${encodeURIComponent(trackingCode)}`,
    );
    assert.equal(authAtt.status, 200);
    assert.equal(authAtt.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(authAtt.headers.get('x-frame-options'), 'DENY');

    // Coordinator endpoints reject unauthorized requests
    const unauthCoord = await fetch(`${srv.baseUrl}/api/incidents?scope=coordinator`);
    assert.equal(unauthCoord.status, 401);

    const unauthStatus = await fetch(`${srv.baseUrl}/api/incidents/${created.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'In Progress' }),
    });
    assert.equal(unauthStatus.status, 401);

    // Authorized coordinator updates status and saves internal note
    const coordCode = getCoordinatorAccessCode();
    const okStatus = await fetch(`${srv.baseUrl}/api/incidents/${created.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordCode,
      },
      body: JSON.stringify({ status: 'In Progress', publicNote: 'Crew dispatched.' }),
    });
    assert.equal(okStatus.status, 200);

    const okNote = await fetch(`${srv.baseUrl}/api/incidents/${created.id}/notes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordCode,
      },
      body: JSON.stringify({ note: 'Internal valve shutoff scheduled' }),
    });
    assert.equal(okNote.status, 200);
  });

  await t.test('Data persists after closing and restarting server/SQLite', async () => {
    const tmpDir = srv.tmpDir;
    await srv.close(false); // Close without deleting tmpDir

    const restarted = await startTestServer(tmpDir);
    try {
      const res = await fetch(`${restarted.baseUrl}/api/incidents/${trackingCode}`);
      assert.equal(res.status, 200);
      const record = (await res.json()) as {
        status: string;
        attachments: Array<{ id: string }>;
        internalNotes?: unknown[];
      };
      assert.equal(record.status, 'In Progress');
      assert.equal(record.attachments.length, 1);
      assert.equal(record.attachments[0].id, attachmentId);
      assert.equal(record.internalNotes, undefined);
    } finally {
      await restarted.close(true);
    }
  });
});

test('Secure Report Deletion & Permanent Review-Lock lifecycle', async (t) => {
  const srv = await startTestServer();
  const coordCode = getCoordinatorAccessCode();

  t.after(async () => {
    await srv.close(true);
  });

  const uploadSampleImage = async (name: string) => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const form = new FormData();
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), name);
    const res = await fetch(`${srv.baseUrl}/api/uploads`, { method: 'POST', body: form });
    assert.equal(res.status, 201);
    return (await res.json()) as { id: string };
  };

  const createSampleReport = async (title: string, attachmentIds: string[] = []) => {
    const res = await fetch(`${srv.baseUrl}/api/incidents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        category: 'Public Infrastructure',
        originalDescription: `${title} description`,
        aiSummary: `${title} summary`,
        attachmentIds,
      }),
    });
    assert.equal(res.status, 201);
    return (await res.json()) as {
      id: string;
      trackingCode: string;
      status: string;
      canDelete: boolean;
      reviewLocked: boolean;
    };
  };

  await t.test('Authorized reporter can delete a Submitted report and clean up DB + physical files without affecting other reports', async () => {
    const attKeep = await uploadSampleImage('keep.png');
    const keepReport = await createSampleReport('Report To Keep', [attKeep.id]);

    const attDel = await uploadSampleImage('delete_me.png');
    const delReport = await createSampleReport('Report To Delete', [attDel.id]);
    assert.equal(delReport.canDelete, true);
    assert.equal(delReport.reviewLocked, false);

    // Missing tracking code -> 401
    const noAuth = await fetch(`${srv.baseUrl}/api/incidents/${delReport.id}`, {
      method: 'DELETE',
    });
    assert.equal(noAuth.status, 401);

    // Wrong tracking code -> 403
    const wrongAuth = await fetch(`${srv.baseUrl}/api/incidents/${delReport.id}`, {
      method: 'DELETE',
      headers: { 'X-Tracking-Code': 'REC-2026-0000' },
    });
    assert.equal(wrongAuth.status, 403);

    // Authorized deletion -> 200
    const okDel = await fetch(`${srv.baseUrl}/api/incidents/${delReport.id}`, {
      method: 'DELETE',
      headers: { 'X-Tracking-Code': delReport.trackingCode },
    });
    assert.equal(okDel.status, 200);

    // Report, attachments, status_history removed from SQLite
    const lookup = await fetch(`${srv.baseUrl}/api/incidents/${delReport.trackingCode}`);
    assert.equal(lookup.status, 404);
    const attRow = srv.db.prepare('SELECT 1 FROM attachments WHERE id = ?').get(attDel.id);
    assert.equal(attRow, undefined);
    const histRow = srv.db
      .prepare('SELECT 1 FROM status_history WHERE incident_id = ?')
      .get(delReport.id);
    assert.equal(histRow, undefined);

    // Physical file for deleted report is gone, while keepReport's file remains intact
    const filesLeft = fs.readdirSync(srv.uploadsDir);
    assert.equal(filesLeft.length, 1);

    const keepLookup = await fetch(`${srv.baseUrl}/api/incidents/${keepReport.trackingCode}`);
    assert.equal(keepLookup.status, 200);
  });

  await t.test('Entering Under Review permanently locks deletion even if reverted back to Submitted', async () => {
    const report = await createSampleReport('Permanent Lock Test');

    for (const status of ['Under Review', 'In Progress', 'Resolved', 'Closed'] as const) {
      const upd = await fetch(`${srv.baseUrl}/api/incidents/${report.id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Coordinator-Code': coordCode,
        },
        body: JSON.stringify({ status }),
      });
      assert.equal(upd.status, 200);
      const body = (await upd.json()) as { canDelete: boolean; reviewLocked: boolean };
      assert.equal(body.reviewLocked, true);
      assert.equal(body.canDelete, false);

      const delAttempt = await fetch(`${srv.baseUrl}/api/incidents/${report.id}`, {
        method: 'DELETE',
        headers: { 'X-Tracking-Code': report.trackingCode },
      });
      assert.equal(delAttempt.status, 409);
    }

    // Coordinator reverts status back to Submitted -> review_locked MUST stay true!
    const revert = await fetch(`${srv.baseUrl}/api/incidents/${report.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordCode,
      },
      body: JSON.stringify({ status: 'Submitted' }),
    });
    assert.equal(revert.status, 200);
    const revertedBody = (await revert.json()) as {
      status: string;
      canDelete: boolean;
      reviewLocked: boolean;
    };
    assert.equal(revertedBody.status, 'Submitted');
    assert.equal(revertedBody.reviewLocked, true);
    assert.equal(revertedBody.canDelete, false);

    const delAfterRevert = await fetch(`${srv.baseUrl}/api/incidents/${report.id}`, {
      method: 'DELETE',
      headers: { 'X-Tracking-Code': report.trackingCode },
    });
    assert.equal(delAfterRevert.status, 409);
  });

  await t.test('Concurrent coordinator status update blocks reporter deletion with 409', async () => {
    const report = await createSampleReport('Concurrent Race Test');

    // Simulate coordinator moving report to Under Review right before reporter's DELETE hits
    const [coordRes, delRes] = await Promise.all([
      fetch(`${srv.baseUrl}/api/incidents/${report.id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Coordinator-Code': coordCode,
        },
        body: JSON.stringify({ status: 'Under Review' }),
      }),
      fetch(`${srv.baseUrl}/api/incidents/${report.id}`, {
        method: 'DELETE',
        headers: { 'X-Tracking-Code': report.trackingCode },
      }),
    ]);

    // Either coordinator ran first (PATCH 200, DELETE 409) or delete ran first (DELETE 200, PATCH 404); never an inconsistent state
    const coordFirst = coordRes.status === 200 && delRes.status === 409;
    const deleteFirst = delRes.status === 200 && coordRes.status === 404;
    assert.ok(
      coordFirst || deleteFirst,
      `Unexpected concurrent outcomes: coord=${coordRes.status}, delete=${delRes.status}`,
    );
  });

  await t.test('File-cleanup failure during deletion is handled safely without DB inconsistency', async () => {
    const errSrv = await startTestServer(undefined, () => {
      const e = new Error('Simulated EACCES') as NodeJS.ErrnoException;
      e.code = 'EACCES';
      throw e;
    });
    try {
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const form = new FormData();
      form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'locked.png');
      const upRes = await fetch(`${errSrv.baseUrl}/api/uploads`, { method: 'POST', body: form });
      const att = (await upRes.json()) as { id: string };

      const createRes = await fetch(`${errSrv.baseUrl}/api/incidents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'File Cleanup Failure Test',
          category: 'Technical Issue',
          originalDescription: 'Test cleanup warning',
          aiSummary: 'Test cleanup warning',
          attachmentIds: [att.id],
        }),
      });
      const created = (await createRes.json()) as { id: string; trackingCode: string };

      const delRes = await fetch(`${errSrv.baseUrl}/api/incidents/${created.id}`, {
        method: 'DELETE',
        headers: { 'X-Tracking-Code': created.trackingCode },
      });
      assert.equal(delRes.status, 200);
      const delBody = (await delRes.json()) as {
        ok: boolean;
        fileCleanupWarnings: string[];
      };
      assert.equal(delBody.ok, true);
      assert.equal(delBody.fileCleanupWarnings.length, 1);

      // DB record is still cleanly gone
      const lookup = await fetch(`${errSrv.baseUrl}/api/incidents/${created.trackingCode}`);
      assert.equal(lookup.status, 404);
    } finally {
      await errSrv.close(true);
    }
  });

  await t.test('Fresh database initializes empty with zero fake records and returns to empty after deleting last report', async () => {
    const emptySrv = await startTestServer();
    try {
      const coordEmpty = await fetch(`${emptySrv.baseUrl}/api/incidents?scope=coordinator`, {
        headers: { 'X-Coordinator-Code': coordCode },
      });
      assert.equal(coordEmpty.status, 200);
      const coordBody = (await coordEmpty.json()) as { incidents: unknown[] };
      assert.equal(coordBody.incidents.length, 0);

      const pubEmpty = await fetch(`${emptySrv.baseUrl}/api/incidents`);
      assert.equal(pubEmpty.status, 200);
      const pubBody = (await pubEmpty.json()) as { incidents: unknown[] };
      assert.equal(pubBody.incidents.length, 0);

      // Submit 1 real report
      const createRes = await fetch(`${emptySrv.baseUrl}/api/incidents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'First Real Report',
          category: 'Technical Issue',
          originalDescription: 'Login form returns 500.',
          aiSummary: 'Login form returns 500.',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { id: string; trackingCode: string };

      const coordPopulated = await fetch(`${emptySrv.baseUrl}/api/incidents?scope=coordinator`, {
        headers: { 'X-Coordinator-Code': coordCode },
      });
      const popBody = (await coordPopulated.json()) as { incidents: unknown[] };
      assert.equal(popBody.incidents.length, 1);

      // Delete the only report -> DB returns to empty
      const delRes = await fetch(`${emptySrv.baseUrl}/api/incidents/${created.id}`, {
        method: 'DELETE',
        headers: { 'X-Tracking-Code': created.trackingCode },
      });
      assert.equal(delRes.status, 200);

      const coordBackToEmpty = await fetch(`${emptySrv.baseUrl}/api/incidents?scope=coordinator`, {
        headers: { 'X-Coordinator-Code': coordCode },
      });
      const backBody = (await coordBackToEmpty.json()) as { incidents: unknown[] };
      assert.equal(backBody.incidents.length, 0);
    } finally {
      await emptySrv.close(true);
    }
  });

  await t.test('Only coordinator can update global sound settings for all users', async () => {
    const initialRes = await fetch(`${srv.baseUrl}/api/settings/sound`);
    assert.equal(initialRes.status, 200);
    const initialBody = (await initialRes.json()) as { enabled: boolean; volume: number };
    assert.equal(initialBody.enabled, true);
    assert.equal(initialBody.volume, 40);

    const payload = {
      enabled: true,
      volume: 75,
      events: {
        SUCCESS: true,
        NEW_REPORT: false,
        STATUS_UPDATE: true,
        WARNING: true,
      },
    };

    // Guest / unauthenticated update -> 401
    const guestPut = await fetch(`${srv.baseUrl}/api/settings/sound`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(guestPut.status, 401);

    // Coordinator update -> 200 and persisted for all users
    const coordPut = await fetch(`${srv.baseUrl}/api/settings/sound`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordCode,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(coordPut.status, 200);
    const updatedBody = (await coordPut.json()) as typeof payload;
    assert.equal(updatedBody.volume, 75);
    assert.equal(updatedBody.events.NEW_REPORT, false);

    // Public GET now reflects coordinator's global setting
    const publicGet = await fetch(`${srv.baseUrl}/api/settings/sound`);
    assert.equal(publicGet.status, 200);
    const publicBody = (await publicGet.json()) as typeof payload;
    assert.equal(publicBody.volume, 75);
    assert.equal(publicBody.events.NEW_REPORT, false);
  });

  await t.test('Coordinator can delete any report including review-locked reports with attachments', async () => {
    const att = await uploadSampleImage('coord-del.png');
    const report = await createSampleReport('Coordinator Delete Test', [att.id]);

    // Move to Under Review so reporter self-delete is locked
    const upd = await fetch(`${srv.baseUrl}/api/incidents/${report.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Coordinator-Code': coordCode,
      },
      body: JSON.stringify({ status: 'Under Review' }),
    });
    assert.equal(upd.status, 200);

    // Reporter delete is blocked with 409
    const repDel = await fetch(`${srv.baseUrl}/api/incidents/${report.id}`, {
      method: 'DELETE',
      headers: { 'X-Tracking-Code': report.trackingCode },
    });
    assert.equal(repDel.status, 409);

    // Coordinator delete succeeds with 200
    const coordDel = await fetch(`${srv.baseUrl}/api/incidents/${report.id}`, {
      method: 'DELETE',
      headers: { 'X-Coordinator-Code': coordCode },
    });
    assert.equal(coordDel.status, 200);
    const delBody = (await coordDel.json()) as { ok: boolean; deletedId: string };
    assert.equal(delBody.ok, true);
    assert.equal(delBody.deletedId, report.id);

    // Report and attachment are gone
    const lookup = await fetch(`${srv.baseUrl}/api/incidents/${report.trackingCode}`);
    assert.equal(lookup.status, 404);
    const attRow = srv.db.prepare('SELECT 1 FROM attachments WHERE id = ?').get(att.id);
    assert.equal(attRow, undefined);
  });
});

test('Production deployment hardening: healthcheck, CORS allowlist, rate limit, and malformed JSON', async (t) => {
  await t.test('GET /api/health reports database and uploads readiness and 503 if DB closes', async () => {
    const srv = await startTestServer();
    try {
      const okRes = await fetch(`${srv.baseUrl}/api/health`);
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        database: string;
        uploads: string;
      };
      assert.equal(okBody.ok, true);
      assert.equal(okBody.database, 'ok');
      assert.equal(okBody.uploads, 'ok');

      srv.db.close();
      const failRes = await fetch(`${srv.baseUrl}/api/health`);
      assert.equal(failRes.status, 503);
      const failBody = (await failRes.json()) as {
        ok: boolean;
        database: string;
      };
      assert.equal(failBody.ok, false);
      assert.equal(failBody.database, 'unavailable');
    } finally {
      await srv.close();
    }
  });

  await t.test('CORS_ORIGIN allowlist permits allowed origin and blocks disallowed origin', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-cors-test-'));
    const db = createDatabase(path.join(tmpDir, 'test.db'));
    const app = createApp({
      db,
      uploadsDir: path.join(tmpDir, 'uploads'),
      corsOrigin: 'https://allowed.example.com',
    });
    const server = http.createServer(app);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const allowedRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://allowed.example.com' },
      });
      assert.equal(allowedRes.status, 200);
      assert.equal(
        allowedRes.headers.get('access-control-allow-origin'),
        'https://allowed.example.com',
      );

      const blockedRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(blockedRes.status, 403);
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('Rate limiter blocks excessive requests with 429 and Retry-After', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-rl-test-'));
    const db = createDatabase(path.join(tmpDir, 'test.db'));
    const app = createApp({
      db,
      uploadsDir: path.join(tmpDir, 'uploads'),
      rateLimit: { enabled: true, windowMs: 60_000, authMax: 2, aiMax: 2, uploadMax: 2 },
    });
    const server = http.createServer(app);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const r1 = await fetch(`${baseUrl}/api/coordinator/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'wrong' }),
      });
      assert.equal(r1.status, 401);

      const r2 = await fetch(`${baseUrl}/api/coordinator/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'wrong' }),
      });
      assert.equal(r2.status, 401);

      const r3 = await fetch(`${baseUrl}/api/coordinator/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'wrong' }),
      });
      assert.equal(r3.status, 429);
      assert.ok(r3.headers.get('retry-after'));
      const body = (await r3.json()) as { code: string };
      assert.equal(body.code, 'RATE_LIMITED');
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('Malformed JSON body returns 400 JSON instead of HTML error page', async () => {
    const srv = await startTestServer();
    try {
      const res = await fetch(`${srv.baseUrl}/api/incidents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /Malformed JSON/i);
    } finally {
      await srv.close();
    }
  });
});
