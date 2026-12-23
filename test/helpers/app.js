// 테스트 공용 헬퍼: env 생성 · Worker 호출 · 로그인 · 에이전트 토큰 발급

import worker from '../../src/index.js';
import { createMigratedD1 } from './d1-node-sqlite.js';
import { resetRateLimits } from '../../src/auth.js';

export const TEST_PASSCODE = 'test-passcode-0123456789';
export const TEST_SECRET = 'test-session-secret-0123456789abcdef0123456789abcdef';

export function createTestEnv(overrides = {}) {
  resetRateLimits();
  return {
    DB: createMigratedD1(),
    HUMAN_PASSCODE: TEST_PASSCODE,
    SESSION_SECRET: TEST_SECRET,
    APP_NAME: 'levelup',
    APP_VERSION: '0.1.0-test',
    ...overrides,
  };
}

export async function call(env, method, path, { body, token, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined && !h['content-type'] && !h['Content-Type']) h['content-type'] = 'application/json';
  if (token) h.authorization = `Bearer ${token}`;
  if (cookie) h.cookie = cookie;
  const init = { method, headers: h };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const req = new Request(`https://levelup.test${path}`, init);
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

export async function loginHuman(env) {
  const res = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: TEST_PASSCODE } });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${res.text}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  if (!cookie.startsWith('al_session=')) throw new Error('session cookie not set');
  return cookie;
}

export async function issueAgentToken(env, cookie, { id = 'partygeul', name = '파티글', role = '총괄·조율·검수' } = {}) {
  const res = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id, name, role } });
  if (![200, 201].includes(res.status)) throw new Error(`issue token failed: ${res.status} ${res.text}`);
  return res.json.data.token;
}

/** 테스트 셋업: 사람 로그인 + 기본 에이전트 토큰들 발급 */
export async function setupActors(env) {
  const cookie = await loginHuman(env);
  const tokens = {};
  for (const [id, name, role] of [
    ['partygeul', '파티글', '총괄·조율·검수'],
    ['buffy', '버피', '빌더·릴레이'],
    ['muse', '뮤즈', '설계·고도화·리뷰'],
    ['ddungsseu', '뚱쓰', '콘텐츠·제작'],
    ['sim', 'SIM', '슬랙 운영·문의'],
  ]) {
    tokens[id] = await issueAgentToken(env, cookie, { id, name, role });
  }
  return { cookie, tokens };
}

/** SQL 로 직접 시각을 고정(과거 날짜 이벤트 테스트용) */
export async function setItemTimes(env, itemId, { createdAt, updatedAt, closedAt } = {}) {
  if (createdAt) await env.DB.prepare('UPDATE items SET created_at = ? WHERE id = ?').bind(createdAt, itemId).run();
  if (updatedAt) await env.DB.prepare('UPDATE items SET updated_at = ? WHERE id = ?').bind(updatedAt, itemId).run();
  if (closedAt !== undefined) await env.DB.prepare('UPDATE items SET closed_at = ? WHERE id = ?').bind(closedAt, itemId).run();
}

export async function setEventTime(env, eventId, iso) {
  await env.DB.prepare('UPDATE events SET created_at = ? WHERE id = ?').bind(iso, eventId).run();
}

export async function rawSql(env, sql, ...params) {
  const res = await env.DB.prepare(sql).bind(...params).all();
  return res.results;
}
