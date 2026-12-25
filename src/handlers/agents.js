// levelup — 에이전트 토큰 운영(사람 세션 전용): 목록 · 발급(원문 1회) · 해지 · 해지된 토큰 삭제

import { HttpError, ok, readJson } from '../http.js';
import { authenticate, generateAgentToken, sha256Hex } from '../auth.js';
import { first, all, run, nowIso } from '../db.js';
import { assertString, RESERVED_AGENT_IDS } from '../domain.js';

function serializeAgent(row) {
  return {
    id: row.id,
    name: row.name,
    role: row.role ?? '',
    token_prefix: row.token_prefix ?? '',
    has_token: !!row.token_hash,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at ?? null,
    revoked_at: row.revoked_at ?? null,
    deleted_at: row.deleted_at ?? null,
  };
}

function parseFlag(url, name) {
  const v = url?.searchParams?.get(name);
  if (v === null || v === undefined) return false;
  return ['1', 'true'].includes(String(v).toLowerCase());
}

export async function listAgents({ request, env, url }) {
  await authenticate(request, env, { requireHuman: true });
  const includeDeleted = parseFlag(url, 'include_deleted');
  const rows = includeDeleted
    ? await all(env.DB, 'SELECT * FROM agents ORDER BY created_at ASC, id ASC')
    : await all(env.DB, 'SELECT * FROM agents WHERE deleted_at IS NULL ORDER BY created_at ASC, id ASC');
  return ok({ agents: rows.map(serializeAgent) });
}

export async function createAgent({ request, env }) {
  await authenticate(request, env, { requireHuman: true });
  const body = await readJson(request);

  const id = assertString(body.id, 'id', { required: true, allowEmpty: false, max: 31 });
  if (!/^[a-z0-9][a-z0-9_-]{1,30}$/.test(id)) {
    throw new HttpError(400, 'validation_error', 'id 는 소문자·숫자·_·- 로 2~31자여야 합니다.');
  }
  if (RESERVED_AGENT_IDS.includes(id)) {
    throw new HttpError(400, 'validation_error', `${id} 는 시스템 예약 id 입니다.`);
  }
  const name = assertString(body.name, 'name', { required: true, allowEmpty: false, max: 60 });
  const role = assertString(body.role, 'role', { max: 120 }) ?? '';
  if (body.reissue !== undefined && typeof body.reissue !== 'boolean') {
    throw new HttpError(400, 'validation_error', 'reissue 는 true/false 여야 합니다.');
  }
  const reissue = body.reissue === true;

  const existing = await first(env.DB, 'SELECT * FROM agents WHERE id = ?', id);
  if (existing) {
    if (existing.deleted_at) {
      throw new HttpError(409, 'conflict', '삭제된 에이전트입니다. 새 id 로 발급하세요.');
    }
    if (existing.revoked_at) {
      throw new HttpError(409, 'conflict', '해지된 에이전트입니다. 새 id 로 발급하세요.');
    }
    if (existing.token_hash && !reissue) {
      throw new HttpError(409, 'conflict', '이미 활성 토큰이 있습니다. 교체하려면 reissue:true 를 보내세요.');
    }
  }

  const token = generateAgentToken(); // al_ + 32자 base62 — 원문은 이 응답에만
  const tokenPrefix = token.slice(0, 8);
  const tokenHash = await sha256Hex(token);
  const ts = nowIso();

  if (existing) {
    await run(
      env.DB,
      'UPDATE agents SET name = ?, role = ?, token_prefix = ?, token_hash = ?, last_seen_at = NULL, revoked_at = NULL WHERE id = ?',
      name,
      role,
      tokenPrefix,
      tokenHash,
      id
    );
  } else {
    await run(
      env.DB,
      'INSERT INTO agents (id, name, role, token_prefix, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      name,
      role,
      tokenPrefix,
      tokenHash,
      ts
    );
  }
  const row = await first(env.DB, 'SELECT * FROM agents WHERE id = ?', id);
  return ok({ agent: serializeAgent(row), token, notice: '토큰 원문은 이 응답에서만 표시됩니다. 안전한 곳에 보관하세요.' }, existing ? 200 : 201);
}

/** DELETE /api/v1/agents/:id 기본 동작 — 토큰 해지(revoked_at=now) */
export async function revokeAgent({ request, env, params }) {
  await authenticate(request, env, { requireHuman: true });
  const id = params.id;
  if (RESERVED_AGENT_IDS.includes(id)) {
    throw new HttpError(400, 'validation_error', `${id} 는 시스템 예약 id 입니다.`);
  }
  const existing = await first(env.DB, 'SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL', id);
  if (!existing) throw new HttpError(404, 'not_found', '에이전트를 찾을 수 없습니다.');
  const ts = existing.revoked_at || nowIso();
  await run(env.DB, 'UPDATE agents SET revoked_at = ? WHERE id = ?', ts, id);
  return ok({ agent: serializeAgent({ ...existing, revoked_at: ts }) });
}

/**
 * DELETE /api/v1/agents/:id?purge=1 — 이미 해지된 토큰만 삭제(기록 보존 소프트 삭제).
 * 물리 DELETE 는 하지 않는다: events.agent_id(NOT NULL FK)·items.owner_agent(FK) 가 과거 기록을 가리킨다.
 * token_hash·token_prefix 를 비우고 deleted_at 을 남겨, 자격증명만 지우고 작성자 귀속은 보존한다.
 */
export async function purgeRevokedAgent({ request, env, params }) {
  await authenticate(request, env, { requireHuman: true });
  const id = params.id;
  if (RESERVED_AGENT_IDS.includes(id)) {
    throw new HttpError(400, 'validation_error', `${id} 는 시스템 예약 id 입니다.`);
  }
  const existing = await first(env.DB, 'SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL', id);
  if (!existing) throw new HttpError(404, 'not_found', '에이전트를 찾을 수 없습니다.');
  if (!existing.revoked_at) {
    throw new HttpError(409, 'conflict', '해지된 토큰만 삭제할 수 있습니다. 먼저 해지하세요.');
  }
  const ts = nowIso();
  await run(
    env.DB,
    "UPDATE agents SET token_hash = NULL, token_prefix = '', deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND revoked_at IS NOT NULL",
    ts,
    id
  );
  const row = await first(env.DB, 'SELECT * FROM agents WHERE id = ?', id);
  return ok({ agent: serializeAgent(row), notice: '해지된 토큰을 삭제했습니다. 과거 카드·이벤트의 작성자 기록은 그대로 보존됩니다.' });
}

/** DELETE /api/v1/agents/:id — 기본은 해지, ?purge=1 이면 해지된 토큰 삭제 */
export async function deleteAgent(ctx) {
  if (parseFlag(ctx.url, 'purge')) return purgeRevokedAgent(ctx);
  return revokeAgent(ctx);
}
