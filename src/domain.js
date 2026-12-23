// levelup — 도메인 규칙: 상수 · 검증 · dedup_key 정규화 · 상태 전이 · 직렬화 · KST 날짜

import { HttpError } from './http.js';

export const STATUSES = ['OPEN', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'SKIPPED'];
export const CATEGORIES = ['dev', 'ops', 'content', 'finance', 'research', 'decision', 'general'];
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
export const EVENT_TYPES = ['CREATED', 'COMMENT', 'STATUS_CHANGE', 'FOLLOWUP', 'DEDUP_SKIP'];
export const CLIENT_EVENT_TYPES = ['COMMENT', 'FOLLOWUP'];
export const RESERVED_AGENT_IDS = ['human', 'system'];

// §3-3 상태 전이 (from → allowed to). DONE/SKIPPED 는 reopen:true 일 때만 IN_PROGRESS 로.
export const TRANSITIONS = {
  OPEN: ['IN_PROGRESS', 'BLOCKED', 'SKIPPED', 'DONE'],
  IN_PROGRESS: ['DONE', 'BLOCKED', 'OPEN'],
  BLOCKED: ['IN_PROGRESS', 'OPEN', 'SKIPPED'],
  DONE: [],
  SKIPPED: [],
};

export function isValidTransition(from, to) {
  if (from === to) return false;
  return (TRANSITIONS[from] || []).includes(to);
}

export function isClosedStatus(status) {
  return status === 'DONE' || status === 'SKIPPED';
}

export function assertEnum(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw new HttpError(400, 'validation_error', `${field} 값이 올바르지 않습니다. (${allowed.join('|')})`);
  }
  return value;
}

/** 문자열 검증: trim 후 길이 상한. 빈 문자열은 허용(allowEmpty). */
export function assertString(value, field, { max = 200, required = false, allowEmpty = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, 'validation_error', `${field} 이(가) 필요합니다.`);
    return undefined;
  }
  if (typeof value !== 'string') throw new HttpError(400, 'validation_error', `${field} 은(는) 문자열이어야 합니다.`);
  const v = value.trim();
  if (!allowEmpty && v.length === 0) throw new HttpError(400, 'validation_error', `${field} 은(는) 비어 있을 수 없습니다.`);
  if (v.length > max) throw new HttpError(400, 'validation_error', `${field} 은(는) ${max}자 이하여야 합니다.`);
  return v;
}

/** dedup_key 정규화: NFC → trim → 소문자 → 공백 1칸 축약 → 정규식 검증 */
export function normalizeDedupKey(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'validation_error', 'dedup_key 가 필요합니다.');
  const key = raw.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!/^[a-z0-9][a-z0-9:._/#@+-]{1,190}$/.test(key)) {
    throw new HttpError(400, 'validation_error', 'dedup_key 형식이 올바르지 않습니다. 예: hub:jjoljjol/jjoljjol-agent-cowork#22');
  }
  return key;
}

export function assertEvidenceUrl(value, field = 'evidence_url') {
  const v = assertString(value, field, { max: 1000, required: false });
  if (v === undefined || v === '') return undefined;
  let u;
  try {
    u = new URL(v);
  } catch {
    throw new HttpError(400, 'validation_error', `${field} 은(는) 올바른 URL 이어야 합니다.`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new HttpError(400, 'validation_error', `${field} 은(는) http(s) URL 만 허용합니다.`);
  }
  return v;
}

export function assertExternalRef(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'validation_error', 'external_ref 는 JSON 객체여야 합니다.');
  }
  const text = JSON.stringify(value);
  if (text.length > 2048) throw new HttpError(400, 'validation_error', 'external_ref 는 2KB 이하여야 합니다.');
  return value;
}

export function parseJsonField(text, fallback) {
  if (text === null || text === undefined) return fallback;
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/** 카드 행 → 응답 객체 (external_ref 는 객체로) */
export function serializeItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    dedup_key: row.dedup_key,
    title: row.title,
    status: row.status,
    category: row.category,
    owner_agent: row.owner_agent ?? null,
    priority: row.priority,
    summary: row.summary ?? '',
    external_ref: parseJsonField(row.external_ref, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
    closed_at: row.closed_at ?? null,
  };
}

/** 이벤트 행 → 응답 객체 */
export function serializeEvent(row, { withItemId = false, agentName } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    ...(withItemId ? { item_id: row.item_id } : {}),
    agent_id: row.agent_id,
    ...(agentName !== undefined ? { agent_name: agentName } : {}),
    event_type: row.event_type,
    body: row.body ?? '',
    evidence_url: row.evidence_url ?? null,
    meta: typeof row.meta === 'string' ? parseJsonField(row.meta, {}) : row.meta ?? {},
    created_at: row.created_at,
  };
  return out;
}

// ── ULID (26자 Crockford base32: 48-bit 시각 + 80-bit 랜덤, 같은 ms 안에서는 단조 증가) ──
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MASK80 = (1n << 80n) - 1n;
let ulidLastTime = -1;
let ulidLastRand = 0n;

export function ulid(now = Date.now()) {
  if (now === ulidLastTime) {
    ulidLastRand = (ulidLastRand + 1n) & MASK80;
  } else {
    ulidLastTime = now;
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    let r = 0n;
    for (const b of bytes) r = (r << 8n) | BigInt(b);
    ulidLastRand = r;
  }
  let t = BigInt(now);
  let timePart = '';
  for (let i = 0; i < 10; i++) {
    timePart = B32[Number(t & 31n)] + timePart;
    t >>= 5n;
  }
  let r = ulidLastRand;
  let randPart = '';
  for (let i = 0; i < 16; i++) {
    randPart = B32[Number(r & 31n)] + randPart;
    r >>= 5n;
  }
  return timePart + randPart;
}

export function newItemId() {
  return `itm_${ulid()}`;
}

export function newEventId() {
  return `evt_${ulid()}`;
}

// ── KST 날짜 유틸 ────────────────────────────────────────────────────────────
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Asia/Seoul 기준 YYYY-MM-DD */
export function kstDateOf(date = new Date()) {
  return new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function todayKst(now = new Date()) {
  return kstDateOf(now);
}

export function yesterdayKst(now = new Date()) {
  return kstDateOf(new Date(now.getTime() - 24 * 60 * 60 * 1000));
}

/** 'YYYY-MM-DD'(KST) → UTC 범위 [startIso, endIso) */
export function kstDayRange(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) throw new HttpError(400, 'validation_error', '날짜는 YYYY-MM-DD 형식이어야 합니다.');
  const start = new Date(`${dateStr}T00:00:00+09:00`);
  if (Number.isNaN(start.getTime()) || kstDateOf(start) !== dateStr) {
    throw new HttpError(400, 'validation_error', '존재하지 않는 날짜입니다.');
  }
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

export function addDaysKst(dateStr, delta) {
  const start = new Date(`${dateStr}T00:00:00+09:00`);
  return kstDateOf(new Date(start.getTime() + delta * 24 * 60 * 60 * 1000));
}

export function encodeCursor(updatedAt, id) {
  return btoa(`${updatedAt}|${id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(cursor) {
  try {
    const b64 = String(cursor).replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const text = atob(pad);
    const idx = text.indexOf('|');
    if (idx <= 0) return null;
    return { updated_at: text.slice(0, idx), id: text.slice(idx + 1) };
  } catch {
    return null;
  }
}
