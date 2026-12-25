// levelup — 저수준 저장 헬퍼 (items · events · agents)

import { first, all, run, nowIso } from '../db.js';
import { HttpError } from '../http.js';
import { newEventId, isClosedStatus } from '../domain.js';

export async function getItemRowById(db, id) {
  return first(db, 'SELECT * FROM items WHERE id = ?', id);
}

export async function getItemRowByKey(db, dedupKey) {
  return first(db, 'SELECT * FROM items WHERE dedup_key = ?', dedupKey);
}

export async function assertAgentExists(db, id) {
  const row = await first(db, 'SELECT id FROM agents WHERE id = ? AND deleted_at IS NULL', id);
  if (!row) throw new HttpError(400, 'validation_error', `owner_agent '${id}' 는 등록된 에이전트가 아닙니다.`);
  return id;
}

export async function getAgentNames(db) {
  const rows = await all(db, 'SELECT id, name FROM agents ORDER BY created_at ASC, id ASC');
  const map = {};
  for (const r of rows) map[r.id] = r.name;
  return map;
}

export async function insertEvent(db, { itemId, agentId, eventType, body = '', evidenceUrl = null, meta = {}, dedupHash = null, createdAt }) {
  const id = newEventId();
  const ts = createdAt || nowIso();
  await run(
    db,
    `INSERT INTO events (id, item_id, agent_id, event_type, body, evidence_url, meta, dedup_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    itemId,
    agentId,
    eventType,
    body ?? '',
    evidenceUrl ?? null,
    JSON.stringify(meta || {}),
    dedupHash ?? null,
    ts
  );
  return {
    id,
    item_id: itemId,
    agent_id: agentId,
    event_type: eventType,
    body: body ?? '',
    evidence_url: evidenceUrl ?? null,
    meta: meta || {},
    created_at: ts,
  };
}

export async function findEventByDedupHash(db, dedupHash) {
  if (!dedupHash) return null;
  return first(db, 'SELECT * FROM events WHERE dedup_hash = ?', dedupHash);
}

/** 상태 전이 + STATUS_CHANGE 이벤트를 한 번에 기록 */
export async function applyStatusChange(db, { itemId, from, to, agentId, note = '', createdAt }) {
  const ts = createdAt || nowIso();
  const closedAt = isClosedStatus(to) ? ts : null;
  await run(db, 'UPDATE items SET status = ?, closed_at = ?, updated_at = ? WHERE id = ?', to, closedAt, ts, itemId);
  return insertEvent(db, {
    itemId,
    agentId,
    eventType: 'STATUS_CHANGE',
    body: note || `${from} → ${to}`,
    meta: { from, to },
    createdAt: ts,
  });
}

export async function touchItem(db, itemId, { summary, ownerAgent, priority, at } = {}) {
  const ts = at || nowIso();
  await run(
    db,
    `UPDATE items
        SET summary    = COALESCE(?, summary),
            owner_agent = COALESCE(?, owner_agent),
            priority   = COALESCE(?, priority),
            updated_at = ?
      WHERE id = ?`,
    summary ?? null,
    ownerAgent ?? null,
    priority ?? null,
    ts,
    itemId
  );
  return ts;
}
