// levelup — 카드 목록·상세·이벤트 append·상태 전이

import { HttpError } from '../http.js';
import { first, all, run, nowIso } from '../db.js';
import {
  STATUSES,
  CATEGORIES,
  PRIORITIES,
  EVENT_TYPES,
  CLIENT_EVENT_TYPES,
  assertEnum,
  assertString,
  assertEvidenceUrl,
  serializeItem,
  serializeEvent,
  isValidTransition,
  isClosedStatus,
  encodeCursor,
  decodeCursor,
} from '../domain.js';
import {
  getItemRowById,
  getAgentNames,
  insertEvent,
  findEventByDedupHash,
  applyStatusChange,
} from './store.js';

// ── GET /api/v1/items ────────────────────────────────────────────────────────
export async function coreListItems(env, params = {}) {
  const db = env.DB;
  const where = [];
  const args = [];

  if (params.status !== undefined && params.status !== null && params.status !== '') {
    const raw = Array.isArray(params.status) ? params.status : String(params.status).split(',');
    const statuses = raw.map((s) => String(s).trim()).filter(Boolean);
    if (statuses.length === 0) throw new HttpError(400, 'validation_error', 'status 가 비어 있습니다.');
    for (const s of statuses) assertEnum(s, STATUSES, 'status');
    where.push(`status IN (${statuses.map(() => '?').join(',')})`);
    args.push(...statuses);
  }
  if (params.category) {
    assertEnum(params.category, CATEGORIES, 'category');
    where.push('category = ?');
    args.push(params.category);
  }
  if (params.owner) {
    where.push('owner_agent = ?');
    args.push(String(params.owner));
  }
  if (params.priority) {
    assertEnum(params.priority, PRIORITIES, 'priority');
    where.push('priority = ?');
    args.push(params.priority);
  }
  if (params.since) {
    const t = Date.parse(params.since);
    if (Number.isNaN(t)) throw new HttpError(400, 'validation_error', 'since 는 ISO-8601 시각이어야 합니다.');
    where.push('updated_at >= ?');
    args.push(new Date(t).toISOString());
  }
  if (params.q) {
    const q = String(params.q).trim();
    if (q.length > 100) throw new HttpError(400, 'validation_error', 'q 는 100자 이하여야 합니다.');
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\')");
      args.push(like, like);
    }
  }

  let limit = 30;
  if (params.limit !== undefined && params.limit !== null && params.limit !== '') {
    const n = Number(params.limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      throw new HttpError(400, 'validation_error', 'limit 은 1~100 사이 정수여야 합니다.');
    }
    limit = n;
  }

  const order = (params.order || 'desc').toLowerCase();
  if (order !== 'desc' && order !== 'asc') {
    throw new HttpError(400, 'validation_error', 'order 는 desc|asc 여야 합니다.');
  }
  const dir = order === 'asc' ? 'ASC' : 'DESC';

  if (params.cursor) {
    const cur = decodeCursor(params.cursor);
    if (!cur) throw new HttpError(400, 'validation_error', 'cursor 형식이 올바르지 않습니다.');
    const op = order === 'asc' ? '>' : '<';
    where.push(`(updated_at ${op} ? OR (updated_at = ? AND id ${op} ?))`);
    args.push(cur.updated_at, cur.updated_at, cur.id);
  }

  let sql = 'SELECT * FROM items';
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ` ORDER BY updated_at ${dir}, id ${dir} LIMIT ?`;
  const rows = await all(db, sql, ...args, limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = page[page.length - 1];
  const nextCursor = hasMore && lastRow ? encodeCursor(lastRow.updated_at, lastRow.id) : null;

  const items = [];
  for (const row of page) {
    const cnt = await first(db, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', row.id);
    const last = await first(db, 'SELECT * FROM events WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', row.id);
    items.push({
      ...serializeItem(row),
      event_count: Number(cnt?.c ?? 0),
      latest_event: last
        ? { event_type: last.event_type, body: last.body ?? '', agent_id: last.agent_id, created_at: last.created_at }
        : null,
    });
  }

  return { items, next_cursor: nextCursor };
}

// ── GET /api/v1/items/:id ────────────────────────────────────────────────────
export async function coreGetItem(env, id) {
  const db = env.DB;
  const row = await getItemRowById(db, id);
  if (!row) throw new HttpError(404, 'not_found', '카드를 찾을 수 없습니다.');
  const names = await getAgentNames(db);
  const events = await all(
    db,
    'SELECT * FROM events WHERE item_id = ? ORDER BY created_at ASC, id ASC',
    id
  );
  return {
    item: serializeItem(row),
    events: events.map((e) => serializeEvent(e, { withItemId: true, agentName: names[e.agent_id] ?? e.agent_id })),
    agents: names,
  };
}

// ── POST /api/v1/items/:id/events ────────────────────────────────────────────
export async function coreAppendEvent(env, actorId, itemId, body = {}) {
  const db = env.DB;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'validation_error', 'JSON 객체 본문이 필요합니다.');
  }
  let eventType = body.event_type === undefined || body.event_type === null ? 'COMMENT' : body.event_type;
  if (typeof eventType !== 'string' || !EVENT_TYPES.includes(eventType)) {
    throw new HttpError(400, 'validation_error', `event_type 이 올바르지 않습니다. (${CLIENT_EVENT_TYPES.join('|')})`);
  }
  if (!CLIENT_EVENT_TYPES.includes(eventType)) {
    throw new HttpError(400, 'validation_error', `${eventType} 는 서버 예약 타입입니다. (${CLIENT_EVENT_TYPES.join('|')})`);
  }
  const text = assertString(body.body, 'body', { max: 4000, required: true, allowEmpty: false });
  const evidenceUrl = assertEvidenceUrl(body.evidence_url, 'evidence_url');
  const dedupHash = assertString(body.dedup_hash, 'dedup_hash', { max: 128 });

  const item = await getItemRowById(db, itemId);
  if (!item) throw new HttpError(404, 'not_found', '카드를 찾을 수 없습니다.');

  if (dedupHash) {
    const dup = await findEventByDedupHash(db, dedupHash);
    if (dup) {
      const names = await getAgentNames(db);
      return {
        status: 200,
        action: 'noop',
        event: serializeEvent(dup, { withItemId: true, agentName: names[dup.agent_id] ?? dup.agent_id }),
      };
    }
  }

  const ts = nowIso();
  const evt = await insertEvent(db, {
    itemId,
    agentId: actorId,
    eventType,
    body: text,
    evidenceUrl: evidenceUrl ?? null,
    meta: {},
    dedupHash: dedupHash ?? null,
    createdAt: ts,
  });
  await run(db, 'UPDATE items SET updated_at = ? WHERE id = ?', ts, itemId);
  return { status: 201, action: 'created', event: serializeEvent(evt, { withItemId: true }) };
}

// ── PATCH /api/v1/items/:id/status ───────────────────────────────────────────
export async function corePatchStatus(env, actorId, itemId, body = {}) {
  const db = env.DB;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'validation_error', 'JSON 객체 본문이 필요합니다.');
  }
  const target = assertEnum(body.status, STATUSES, 'status');
  const note = assertString(body.note, 'note', { max: 500 });
  const reopen = body.reopen === true;
  if (body.reopen !== undefined && typeof body.reopen !== 'boolean') {
    throw new HttpError(400, 'validation_error', 'reopen 은 true/false 여야 합니다.');
  }

  const item = await getItemRowById(db, itemId);
  if (!item) throw new HttpError(404, 'not_found', '카드를 찾을 수 없습니다.');

  if (item.status === target) {
    throw new HttpError(409, 'invalid_transition', `이미 ${target} 상태입니다.`);
  }
  if (isClosedStatus(item.status)) {
    if (!reopen) {
      throw new HttpError(409, 'reopen_required', `${item.status} 카드를 다시 열려면 reopen:true 가 필요합니다.`);
    }
    if (target !== 'IN_PROGRESS') {
      throw new HttpError(409, 'invalid_transition', `${item.status} → ${target} 전이는 허용되지 않습니다. (reopen 시 IN_PROGRESS 만)`);
    }
  } else if (!isValidTransition(item.status, target)) {
    throw new HttpError(409, 'invalid_transition', `${item.status} → ${target} 전이는 허용되지 않습니다.`);
  }

  const evt = await applyStatusChange(db, {
    itemId,
    from: item.status,
    to: target,
    agentId: actorId,
    note: note || '',
  });
  return {
    status: 200,
    action: reopen && isClosedStatus(item.status) ? 'reopened' : 'changed',
    item: serializeItem(await getItemRowById(db, itemId)),
    event: serializeEvent(evt, { withItemId: true }),
  };
}
