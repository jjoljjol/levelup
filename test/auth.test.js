import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, call, TEST_PASSCODE, rawSql, loginHuman, issueAgentToken } from './helpers/app.js';
import { sha256Hex } from '../src/auth.js';

describe('인증 — 사람 세션(HMAC 쿠키) · 에이전트 Bearer 토큰(해시 저장)', () => {
  let env;

  beforeEach(() => {
    env = createTestEnv();
  });

  test('인증 없는 읽기 요청은 401, 라벨 없이 거절', async () => {
    const res = await call(env, 'GET', '/api/v1/items');
    assert.equal(res.status, 401);
    assert.equal(res.json.error.code, 'unauthorized');
  });

  test('패스코드 로그인: 성공 시 HttpOnly·Secure·SameSite=Lax 쿠키, 세션 확인 API', async () => {
    const before = await call(env, 'GET', '/api/v1/auth/session');
    assert.equal(before.json.data.authenticated, false);

    const bad = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: 'wrong-passcode' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('set-cookie'), null);

    const res = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: TEST_PASSCODE } });
    assert.equal(res.status, 200);
    const sc = res.headers.get('set-cookie');
    assert.match(sc, /^al_session=/);
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /Secure/);
    assert.match(sc, /SameSite=Lax/);
    assert.match(sc, /Max-Age=2592000/);

    const cookie = sc.split(';')[0];
    const after = await call(env, 'GET', '/api/v1/auth/session', { cookie });
    assert.equal(after.json.data.authenticated, true);
    assert.ok(after.json.data.expires_at);

    const items = await call(env, 'GET', '/api/v1/items', { cookie });
    assert.equal(items.status, 200);

    const out = await call(env, 'DELETE', '/api/v1/auth/session', { cookie });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  });

  test('로그인 실패 5회/분 초과 → 429 rate_limited + Retry-After', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: 'nope-' + i } });
      assert.equal(r.status, 401, `attempt ${i + 1}`);
    }
    const sixth = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: TEST_PASSCODE } });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.json.error.code, 'rate_limited');
    assert.ok(sixth.headers.get('retry-after'));
  });

  test('변조된 세션 쿠키는 401', async () => {
    const cookie = await loginHuman(env);
    const tampered = cookie.slice(0, -3) + 'abc';
    const res = await call(env, 'GET', '/api/v1/items', { cookie: tampered });
    assert.equal(res.status, 401);
  });

  test('에이전트 토큰 발급: al_+32자, D1엔 SHA-256 해시와 앞 8자만 저장', async () => {
    const cookie = await loginHuman(env);
    const res = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'buffy', name: '버피', role: '빌더·릴레이' } });
    assert.equal(res.status, 200); // 기본 시드 신원(buffy)에 첫 토큰 발급 → 200
    const token = res.json.data.token;
    assert.match(token, /^al_[A-Za-z0-9]{32}$/);
    assert.equal(res.json.data.agent.id, 'buffy');
    assert.equal(res.json.data.agent.token_prefix, token.slice(0, 8));
    assert.equal(res.json.data.agent.has_token, true);
    assert.equal(JSON.stringify(res.json).includes('token_hash'), false);

    const rows = await rawSql(env, 'SELECT * FROM agents WHERE id = ?', 'buffy');
    assert.equal(rows[0].token_hash, await sha256Hex(token));
    assert.equal(rows[0].token_hash === token, false);
    assert.equal(rows[0].token_prefix, token.slice(0, 8));
    // 원문 토큰은 어느 컬럼에도 남지 않는다
    for (const value of Object.values(rows[0])) {
      assert.notEqual(value, token);
    }

    const list = await call(env, 'GET', '/api/v1/agents', { cookie });
    assert.equal(list.status, 200);
    const buffy = list.json.data.agents.find((a) => a.id === 'buffy');
    assert.equal(buffy.token_prefix, token.slice(0, 8));
    assert.equal('token_hash' in buffy, false);
    assert.equal(JSON.stringify(list.json).includes(token), false);

    // 토큰으로 API 사용 → last_seen_at 기록
    const items = await call(env, 'GET', '/api/v1/items', { token });
    assert.equal(items.status, 200);
    const after = await rawSql(env, 'SELECT last_seen_at FROM agents WHERE id = ?', 'buffy');
    assert.ok(after[0].last_seen_at);
  });

  test('에이전트 운영 API 는 사람 세션 필수 (에이전트 토큰 403, 무인증 401)', async () => {
    const cookie = await loginHuman(env);
    const token = await issueAgentToken(env, cookie, { id: 'partygeul', name: '파티글', role: '총괄' });

    const anon = await call(env, 'POST', '/api/v1/agents', { body: { id: 'sim', name: 'SIM', role: '운영' } });
    assert.equal(anon.status, 401);

    const agentTry = await call(env, 'POST', '/api/v1/agents', { token, body: { id: 'sim', name: 'SIM', role: '운영' } });
    assert.equal(agentTry.status, 403);
    assert.equal(agentTry.json.error.code, 'forbidden');

    const listTry = await call(env, 'GET', '/api/v1/agents', { token });
    assert.equal(listTry.status, 403);
  });

  test('토큰 해지 → 즉시 401, 재발급(reissue) → 기존 토큰 무효·새 토큰 유효', async () => {
    const cookie = await loginHuman(env);
    const token1 = await issueAgentToken(env, cookie, { id: 'muse', name: '뮤즈', role: '리뷰' });
    assert.equal((await call(env, 'GET', '/api/v1/items', { token: token1 })).status, 200);

    // 활성 토큰이 있으면 reissue 없이 다시 발급 → 409
    const again = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'muse', name: '뮤즈', role: '리뷰' } });
    assert.equal(again.status, 409);

    const reissued = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'muse', name: '뮤즈', role: '리뷰', reissue: true } });
    assert.equal(reissued.status, 200);
    const token2 = reissued.json.data.token;
    assert.notEqual(token1, token2);
    assert.equal((await call(env, 'GET', '/api/v1/items', { token: token1 })).status, 401);
    assert.equal((await call(env, 'GET', '/api/v1/items', { token: token2 })).status, 200);

    const rev = await call(env, 'DELETE', '/api/v1/agents/muse', { cookie });
    assert.equal(rev.status, 200);
    assert.ok(rev.json.data.agent.revoked_at);
    assert.equal((await call(env, 'GET', '/api/v1/items', { token: token2 })).status, 401);

    // 해지된 에이전트는 재사용 불가
    const revive = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'muse', name: '뮤즈', role: '리뷰', reissue: true } });
    assert.equal(revive.status, 409);

    const missing = await call(env, 'DELETE', '/api/v1/agents/ghost', { cookie });
    assert.equal(missing.status, 404);
  });

  test('예약 id(human/system)는 토큰 발급·해지 불가, 잘못된 id·토큰은 거절', async () => {
    const cookie = await loginHuman(env);
    for (const id of ['human', 'system']) {
      const r = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id, name: 'x', role: '' } });
      assert.equal(r.status, 400, id);
    }
    const badId = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'Bad ID!', name: 'x' } });
    assert.equal(badId.status, 400);

    const badToken = await call(env, 'GET', '/api/v1/items', { token: 'al_' + 'A'.repeat(32) });
    assert.equal(badToken.status, 401);
  });

  test('에이전트 토큰 레이트리밋: 분당 한도 초과 429 (env.RATE_LIMIT_PER_MIN 로 조정)', async () => {
    const limitedEnv = createTestEnv({ RATE_LIMIT_PER_MIN: '3' });
    const cookie = await loginHuman(limitedEnv);
    const token = await issueAgentToken(limitedEnv, cookie, { id: 'sim', name: 'SIM', role: '운영' });
    for (let i = 0; i < 3; i++) {
      assert.equal((await call(limitedEnv, 'GET', '/api/v1/items', { token })).status, 200);
    }
    const over = await call(limitedEnv, 'GET', '/api/v1/items', { token });
    assert.equal(over.status, 429);
    assert.equal(over.json.error.code, 'rate_limited');
    assert.ok(over.headers.get('retry-after'));
  });

  test('시크릿 미설정 시 로그인 503', async () => {
    const noSecret = createTestEnv({ HUMAN_PASSCODE: undefined });
    const res = await call(noSecret, 'POST', '/api/v1/auth/session', { body: { passcode: 'x' } });
    assert.equal(res.status, 503);
    assert.equal(res.json.error.code, 'not_configured');
  });
});
