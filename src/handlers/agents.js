// levelup — 에이전트 토큰 운영(사람 세션 전용): 목록 · 발급(원문 1회) · 해지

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
  };
}

export async function listAgents({ request, env }) {
  await authenticate(request, env, { requireHuman: true });
  const rows = await all(env.DB, 'SELECT * FROM agents ORDER BY created_at ASC, id ASC');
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

export async function revokeAgent({ request, env, params }) {
  await authenticate(request, env, { requireHuman: true });
  const id = params.id;
  if (RESERVED_AGENT_IDS.includes(id)) {
    throw new HttpError(400, 'validation_error', `${id} 는 시스템 예약 id 입니다.`);
  }
  const existing = await first(env.DB, 'SELECT * FROM agents WHERE id = ?', id);
  if (!existing) throw new HttpError(404, 'not_found', '에이전트를 찾을 수 없습니다.');
  const ts = existing.revoked_at || nowIso();
  await run(env.DB, 'UPDATE agents SET revoked_at = ? WHERE id = ?', ts, id);
  return ok({ agent: serializeAgent({ ...existing, revoked_at: ts }) });
}
