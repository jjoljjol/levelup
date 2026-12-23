// levelup — 핵심: dedup_key 기반 멱등 upsert (생성 / 진행 중 append / DONE 스킵 / followup / reopen)

import { HttpError } from '../http.js';
import { run, nowIso } from '../db.js';
import {
  STATUSES,
  CATEGORIES,
  PRIORITIES,
  CLIENT_EVENT_TYPES,
  normalizeDedupKey,
  assertEnum,
  assertString,
  assertEvidenceUrl,
  assertExternalRef,
  serializeItem,
  serializeEvent,
  newItemId,
  isClosedStatus,
  isValidTransition,
} from '../domain.js';
import { sha256Hex } from '../auth.js';
import {
  getItemRowByKey,
  getItemRowById,
  assertAgentExists,
  insertEvent,
  findEventByDedupHash,
  applyStatusChange,
  touchItem,
} from './store.js';

function parseBool(v, field) {
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw new HttpError(400, 'validation_error', `${field} 는 true/false 여야 합니다.`);
  return v;
}

function parseEventInput(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'validation_error', 'event 는 객체여야 합니다.');
  }
  const out = {};
  if (raw.type !== undefined && raw.type !== null) {
    assertEnum(raw.type, CLIENT_EVENT_TYPES, 'event.type');
    out.type = raw.type;
  }
  out.body = assertString(raw.body, 'event.body', { max: 4000 });
  out.evidence_url = assertEvidenceUrl(raw.evidence_url, 'event.evidence_url');
  out.dedup_hash = assertString(raw.dedup_hash, 'event.dedup_hash', { max: 128 });
  return out;
}

/**
 * coreUpsert(env, actorId, body, idempotencyKey)
 * 반환: { status, action, skipped, item, latest_event }
 */
export async function coreUpsert(env, actorId, body, idempotencyKey = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'validation_error', 'JSON 객체 본문이 필요합니다.');
  }
  const db = env.DB;
  const key = normalizeDedupKey(body.dedup_key);

  const title = assertString(body.title, 'title', { max: 200 });
  const summary = assertString(body.summary, 'summary', { max: 500 });
  const statusHint = body.status === undefined || body.status === null ? undefined : assertEnum(body.status, STATUSES, 'status');
  const category = body.category === undefined || body.category === null ? undefined : assertEnum(body.category, CATEGORIES, 'category');
  const priority = body.priority === undefined || body.priority === null ? undefined : assertEnum(body.priority, PRIORITIES, 'priority');
  const ownerAgent = assertString(body.owner_agent, 'owner_agent', { max: 40 });
  const externalRef = assertExternalRef(body.external_ref);
  const event = parseEventInput(body.event);
  const followup = parseBool(body.followup, 'followup');
  const reopen = parseBool(body.reopen, 'reopen');

  let dedupHash = event.dedup_hash ?? null;
  if (!dedupHash && idempotencyKey) dedupHash = `idem_${await sha256Hex(idempotencyKey)}`;

  if (ownerAgent !== undefined && ownerAgent !== '') await assertAgentExists(db, ownerAgent);
  const ownerValue = ownerAgent === '' ? null : ownerAgent ?? null;

  // 0) 이벤트 멱등: 같은 dedup_hash 가 이미 처리됐으면 noop
  if (dedupHash) {
    const dup = await findEventByDedupHash(db, dedupHash);
    if (dup) {
      const item = await getItemRowById(db, dup.item_id);
      return {
        status: 200,
        action: 'noop',
        skipped: false,
        item: serializeItem(item),
        latest_event: serializeEvent(dup, { withItemId: true }),
      };
    }
  }

  const existing = await getItemRowByKey(db, key);

  // 1) 신규 카드
  if (!existing) {
    if (!title) throw new HttpError(400, 'validation_error', '신규 카드에는 title 이 필요합니다.');
    const id = newItemId();
    const ts = nowIso();
    const status = statusHint ?? 'OPEN';
    const closedAt = isClosedStatus(status) ? ts : null;
    await run(
      db,
      `INSERT INTO items (id, dedup_key, title, status, category, owner_agent, priority, summary, external_ref, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      key,
      title,
      status,
      category ?? 'general',
      ownerValue,
      priority ?? 'P2',
      summary ?? '',
      JSON.stringify(externalRef ?? {}),
      ts,
      ts,
      closedAt
    );
    const evt = await insertEvent(db, {
      itemId: id,
      agentId: actorId,
      eventType: 'CREATED',
      body: event.body ?? title,
      evidenceUrl: event.evidence_url ?? null,
      meta: { status },
      dedupHash,
      createdAt: ts,
    });
    return {
      status: 201,
      action: 'created',
      skipped: false,
      item: serializeItem(await getItemRowById(db, id)),
      latest_event: serializeEvent(evt, { withItemId: true }),
    };
  }

  // 2) DONE / SKIPPED 카드
  if (isClosedStatus(existing.status) && !reopen) {
    // 2a) 후속 작업 → 같은 카드 아래 FOLLOWUP append
    if (followup || event.type === 'FOLLOWUP') {
      const ts = nowIso();
      const evt = await insertEvent(db, {
        itemId: existing.id,
        agentId: actorId,
        eventType: 'FOLLOWUP',
        body: event.body ?? title ?? summary ?? '',
        evidenceUrl: event.evidence_url ?? null,
        meta: { after_status: existing.status },
        dedupHash,
        createdAt: ts,
      });
      await touchItem(db, existing.id, { summary, ownerAgent: ownerValue, priority, at: ts });
      return {
        status: 200,
        action: 'appended_followup',
        skipped: false,
        item: serializeItem(await getItemRowById(db, existing.id)),
        latest_event: serializeEvent(evt, { withItemId: true }),
      };
    }

    // 2b) 중복 재보고 → 새 카드 없음, DEDUP_SKIP 합침
    const skipBody = event.body ?? title ?? `중복 알림 패스 (${actorId})`;
    const now = nowIso();
    const last = await db
      .prepare('SELECT * FROM events WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .bind(existing.id)
      .first();
    let evt;
    if (last && last.event_type === 'DEDUP_SKIP' && last.agent_id === actorId && (last.body ?? '') === skipBody) {
      let meta = {};
      try {
        meta = JSON.parse(last.meta || '{}') || {};
      } catch {
        meta = {};
      }
      meta.skip_count = (Number(meta.skip_count) || 1) + 1;
      await run(db, 'UPDATE events SET created_at = ?, meta = ? WHERE id = ?', now, JSON.stringify(meta), last.id);
      evt = { ...last, meta, created_at: now };
    } else {
      evt = await insertEvent(db, {
        itemId: existing.id,
        agentId: actorId,
        eventType: 'DEDUP_SKIP',
        body: skipBody,
        evidenceUrl: null,
        meta: { status: existing.status, skip_count: 1 },
        dedupHash,
        createdAt: now,
      });
    }
    return {
      status: 200,
      action: 'skipped',
      skipped: true,
      item: serializeItem(existing),
      latest_event: serializeEvent(evt, { withItemId: true, agentName: undefined }),
    };
  }

  // 3) 진행 중 카드 (또는 reopen:true)
  let current = existing;
  let action = 'appended';

  if (reopen && isClosedStatus(current.status)) {
    await applyStatusChange(db, {
      itemId: current.id,
      from: current.status,
      to: 'IN_PROGRESS',
      agentId: actorId,
      note: `재열기 (${current.status} → IN_PROGRESS)`,
    });
    current = await getItemRowById(db, current.id);
    action = 'reopened';
  }

  // 요청 status 힌트: 유효한 전이일 때만 적용 (upsert 는 무효 전이를 무시)
  let statusChangedNote = null;
  if (statusHint && statusHint !== current.status && isValidTransition(current.status, statusHint)) {
    await applyStatusChange(db, { itemId: current.id, from: current.status, to: statusHint, agentId: actorId });
    statusChangedNote = `${current.status} → ${statusHint}`;
    current = await getItemRowById(db, current.id);
  }

  const ts = nowIso();
  await touchItem(db, current.id, { summary, ownerAgent: ownerValue, priority, at: ts });

  const evtType = event.type ?? 'COMMENT';
  const evtBody = event.body ?? statusChangedNote ?? summary ?? '';
  const evt = await insertEvent(db, {
    itemId: current.id,
    agentId: actorId,
    eventType: evtType,
    body: evtBody,
    evidenceUrl: event.evidence_url ?? null,
    meta: statusHint ? { status_hint: statusHint } : {},
    dedupHash,
    createdAt: ts,
  });

  return {
    status: 200,
    action,
    skipped: false,
    item: serializeItem(await getItemRowById(db, current.id)),
    latest_event: serializeEvent(evt, { withItemId: true }),
  };
}
