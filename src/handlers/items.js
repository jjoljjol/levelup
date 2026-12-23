// levelup — REST 핸들러: upsert · items · events · status · digest · health

import { HttpError, ok, readJson } from '../http.js';
import { authenticate } from '../auth.js';
import { first, nowIso } from '../db.js';
import { todayKst } from '../domain.js';
import { coreUpsert } from '../core/upsert.js';
import { coreListItems, coreGetItem, coreAppendEvent, corePatchStatus } from '../core/items.js';
import { coreDigest } from '../core/digest.js';

// POST /api/v1/upsert
export async function postUpsert({ request, env }) {
  const auth = await authenticate(request, env);
  const body = await readJson(request);
  const idem = request.headers.get('Idempotency-Key') || null;
  const r = await coreUpsert(env, auth.id, body, idem);
  return ok({ item: r.item, latest_event: r.latest_event ?? null }, r.status, { action: r.action, skipped: r.skipped });
}

// GET /api/v1/items
export async function listItems({ request, env, url }) {
  await authenticate(request, env);
  const q = url.searchParams;
  const data = await coreListItems(env, {
    status: q.get('status') ?? undefined,
    category: q.get('category') ?? undefined,
    owner: q.get('owner') ?? undefined,
    priority: q.get('priority') ?? undefined,
    since: q.get('since') ?? undefined,
    q: q.get('q') ?? undefined,
    limit: q.get('limit') ?? undefined,
    cursor: q.get('cursor') ?? undefined,
    order: q.get('order') ?? undefined,
  });
  return ok(data);
}

// GET /api/v1/items/:id
export async function getItem({ request, env, params }) {
  await authenticate(request, env);
  const data = await coreGetItem(env, params.id);
  return ok(data);
}

// POST /api/v1/items/:id/events
export async function postEvent({ request, env, params }) {
  const auth = await authenticate(request, env);
  const body = await readJson(request);
  const r = await coreAppendEvent(env, auth.id, params.id, body);
  return ok({ event: r.event }, r.status, { action: r.action });
}

// PATCH /api/v1/items/:id/status
export async function patchStatus({ request, env, params }) {
  const auth = await authenticate(request, env);
  const body = await readJson(request);
  const r = await corePatchStatus(env, auth.id, params.id, body);
  return ok({ item: r.item, event: r.event }, r.status, { action: r.action });
}

// GET /api/v1/digest  (오늘 KST)
export async function getDigestToday({ request, env }) {
  await authenticate(request, env);
  const data = await coreDigest(env, todayKst());
  return ok(data);
}

// GET /api/v1/digest/:date
export async function getDigestByDate({ request, env, params }) {
  await authenticate(request, env);
  const data = await coreDigest(env, params.date);
  return ok(data);
}

// GET /api/v1/health (인증 불요)
export async function getHealth({ env }) {
  try {
    await first(env.DB, 'SELECT 1 AS ok');
  } catch {
    throw new HttpError(503, 'db_unavailable', 'D1 연결을 확인할 수 없습니다.');
  }
  return ok({
    name: env.APP_NAME || 'levelup',
    version: env.APP_VERSION || '0.1.0',
    db: 'ok',
    time: nowIso(),
  });
}
