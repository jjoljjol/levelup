import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, setupActors, call, rawSql } from './helpers/app.js';

describe('PATCH /api/v1/items/:id/status — 상태 전이 검증', () => {
  let env;
  let tokens;
  let itemId;

  beforeEach(async () => {
    env = createTestEnv();
    ({ tokens } = await setupActors(env));
    const created = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { dedup_key: 'task:transition', title: '전이 테스트', status: 'OPEN' },
    });
    itemId = created.json.data.item.id;
  });

  test('OPEN → IN_PROGRESS → DONE: STATUS_CHANGE 이벤트와 closed_at', async () => {
    const r1 = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'IN_PROGRESS', note: '착수' } });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.data.item.status, 'IN_PROGRESS');
    assert.equal(r1.json.data.item.closed_at, null);
    assert.equal(r1.json.data.event.event_type, 'STATUS_CHANGE');
    assert.equal(r1.json.data.event.body, '착수');
    assert.deepEqual(r1.json.data.event.meta, { from: 'OPEN', to: 'IN_PROGRESS' });

    const r2 = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'DONE' } });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.data.item.status, 'DONE');
    assert.ok(r2.json.data.item.closed_at);
    assert.equal(r2.json.data.event.body, 'IN_PROGRESS → DONE');

    const evts = await rawSql(env, "SELECT * FROM events WHERE item_id = ? AND event_type = 'STATUS_CHANGE' ORDER BY created_at ASC", itemId);
    assert.equal(evts.length, 2);
  });

  test('DONE → 다른 상태는 reopen:true 없으면 409 reopen_required', async () => {
    await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'DONE' } });
    const res = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'OPEN' } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'reopen_required');
    const still = await rawSql(env, 'SELECT status FROM items WHERE id = ?', itemId);
    assert.equal(still[0].status, 'DONE');
  });

  test('DONE → IN_PROGRESS reopen:true 허용, DONE → BLOCKED reopen:true 는 409 invalid_transition', async () => {
    await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'DONE' } });

    const bad = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'BLOCKED', reopen: true } });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'invalid_transition');

    const ok = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'IN_PROGRESS', reopen: true, note: '재작업' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.item.status, 'IN_PROGRESS');
    assert.equal(ok.json.data.item.closed_at, null);
  });

  test('IN_PROGRESS → SKIPPED 는 409 invalid_transition, OPEN → SKIPPED 는 허용', async () => {
    await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'IN_PROGRESS' } });
    const bad = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'SKIPPED' } });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error.code, 'invalid_transition');

    const created2 = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:skip-open', title: '스킵 대상', status: 'OPEN' } });
    const id2 = created2.json.data.item.id;
    const skip = await call(env, 'PATCH', `/api/v1/items/${id2}/status`, { token: tokens.partygeul, body: { status: 'SKIPPED' } });
    assert.equal(skip.status, 200);
    assert.equal(skip.json.data.item.status, 'SKIPPED');
    assert.ok(skip.json.data.item.closed_at);
  });

  test('같은 상태로 전이 시도 → 409, 잘못된 enum → 400, 없는 카드 → 404', async () => {
    const same = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'OPEN' } });
    assert.equal(same.status, 409);
    assert.equal(same.json.error.code, 'invalid_transition');

    const badEnum = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.buffy, body: { status: 'NOPE' } });
    assert.equal(badEnum.status, 400);

    const missing = await call(env, 'PATCH', `/api/v1/items/itm_DOESNOTEXIST/status`, { token: tokens.buffy, body: { status: 'DONE' } });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, 'not_found');
  });

  test('인증 필요 · 사람 세션도 토글 가능(human)', async () => {
    const anon = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { body: { status: 'IN_PROGRESS' } });
    assert.equal(anon.status, 401);

    const { TEST_PASSCODE } = await import('./helpers/app.js');
    const login = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: TEST_PASSCODE } });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const res = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { cookie, body: { status: 'IN_PROGRESS' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.event.agent_id, 'human');
  });
});
