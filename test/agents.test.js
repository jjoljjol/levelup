import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, call, loginHuman, issueAgentToken, rawSql } from './helpers/app.js';

// 해지된 토큰 삭제(기록 보존 소프트 삭제) — DELETE /api/v1/agents/:id?purge=1
describe('에이전트 토큰 삭제 — 해지된 토큰만 · 과거 기록 보존', () => {
  let env;

  beforeEach(() => {
    env = createTestEnv();
  });

  /** tmp-bot 토큰으로 카드 생성 + 댓글 → events.agent_id·items.owner_agent FK 를 실제로 참조시킨다 */
  async function seedHistory(cookie) {
    const token = await issueAgentToken(env, cookie, { id: 'tmp-bot', name: '임시봇', role: '정리' });
    const up = await call(env, 'POST', '/api/v1/upsert', {
      token,
      body: {
        dedup_key: 'tmp:revoked-delete-test',
        title: '임시 작업 카드',
        category: 'dev',
        owner_agent: 'tmp-bot',
        event: { body: '작업 시작' },
      },
    });
    assert.equal(up.status, 201, up.text);
    const itemId = up.json.data.item.id;
    const ev = await call(env, 'POST', `/api/v1/items/${itemId}/events`, {
      token,
      body: { event_type: 'COMMENT', body: '중간 댓글' },
    });
    assert.equal(ev.status, 201, ev.text);
    return { token, itemId };
  }

  test('활성(미해지) 토큰은 삭제 거부(409) — 해지 전에는 지울 수 없고 토큰도 그대로 살아 있다', async () => {
    const cookie = await loginHuman(env);
    const { token } = await seedHistory(cookie);

    const res = await call(env, 'DELETE', '/api/v1/agents/tmp-bot?purge=1', { cookie });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'conflict');
    assert.equal(res.json.ok, false);

    // 토큰은 여전히 유효, 에이전트 행도 활성 상태 그대로
    assert.equal((await call(env, 'GET', '/api/v1/items', { token })).status, 200);
    const list = await call(env, 'GET', '/api/v1/agents', { cookie });
    const bot = list.json.data.agents.find((a) => a.id === 'tmp-bot');
    assert.ok(bot);
    assert.equal(bot.has_token, true);
    assert.equal(bot.revoked_at, null);
    assert.equal(bot.deleted_at, null);
  });

  test('해지 후 삭제 성공 — 목록에서 사라지고 자격증명 제거, 과거 이력·작성자 귀속은 보존', async () => {
    const cookie = await loginHuman(env);
    const { token, itemId } = await seedHistory(cookie);

    // 1) 해지 → 즉시 401
    const rev = await call(env, 'DELETE', '/api/v1/agents/tmp-bot', { cookie });
    assert.equal(rev.status, 200);
    assert.ok(rev.json.data.agent.revoked_at);
    assert.equal((await call(env, 'GET', '/api/v1/items', { token })).status, 401);

    // 2) 해지된 토큰 삭제 → 200
    const del = await call(env, 'DELETE', '/api/v1/agents/tmp-bot?purge=1', { cookie });
    assert.equal(del.status, 200);
    assert.ok(del.json.data.agent.deleted_at);
    assert.ok(del.json.data.agent.revoked_at);
    assert.equal(del.json.data.agent.has_token, false);
    assert.equal(del.json.data.agent.token_prefix, '');
    assert.equal('token_hash' in del.json.data.agent, false);

    // 3) 기본 목록에서 빠지고, include_deleted=1 에서만 감사용으로 보인다
    const list = await call(env, 'GET', '/api/v1/agents', { cookie });
    assert.equal(list.json.data.agents.some((a) => a.id === 'tmp-bot'), false);
    const withDeleted = await call(env, 'GET', '/api/v1/agents?include_deleted=1', { cookie });
    const tomb = withDeleted.json.data.agents.find((a) => a.id === 'tmp-bot');
    assert.ok(tomb);
    assert.equal(tomb.name, '임시봇');
    assert.ok(tomb.deleted_at);

    // 4) 자격증명 제거 확인 — 토큰 계속 401, DB 에 해시·접두사 없음, 신원 행은 남음(FK 보존)
    assert.equal((await call(env, 'GET', '/api/v1/items', { token })).status, 401);
    const rows = await rawSql(env, 'SELECT * FROM agents WHERE id = ?', 'tmp-bot');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].token_hash, null);
    assert.equal(rows[0].token_prefix, '');
    assert.ok(rows[0].revoked_at && rows[0].deleted_at);
    assert.equal(rows[0].name, '임시봇');

    // 5) 과거 기록 보존: 이벤트 2건 그대로, agent_id·agent_name·카드 담당자 유지
    const detail = await call(env, 'GET', `/api/v1/items/${itemId}`, { cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.data.events.length, 2);
    for (const e of detail.json.data.events) {
      assert.equal(e.agent_id, 'tmp-bot');
      assert.equal(e.agent_name, '임시봇');
    }
    assert.equal(detail.json.data.item.owner_agent, 'tmp-bot');
    assert.equal(detail.json.data.agents['tmp-bot'], '임시봇');
    const evCount = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE agent_id = ?', 'tmp-bot');
    assert.equal(Number(evCount[0].c), 2);
    // 기존 카드 목록·다이어리도 그대로 조회된다
    const items = await call(env, 'GET', '/api/v1/items?owner=tmp-bot', { cookie });
    assert.equal(items.status, 200);
    assert.equal(items.json.data.items.length, 1);

    // 6) 삭제된 id 는 다시 발급·해지·삭제 불가
    const reissue = await call(env, 'POST', '/api/v1/agents', { cookie, body: { id: 'tmp-bot', name: '임시봇2', role: '', reissue: true } });
    assert.equal(reissue.status, 409);
    assert.equal((await call(env, 'DELETE', '/api/v1/agents/tmp-bot', { cookie })).status, 404);
    assert.equal((await call(env, 'DELETE', '/api/v1/agents/tmp-bot?purge=1', { cookie })).status, 404);

    // 7) 삭제된 에이전트 id 는 새 카드 담당자(owner_agent)로 지정할 수 없다
    const newOwner = await call(env, 'POST', '/api/v1/upsert', {
      token: (await issueAgentToken(env, cookie, { id: 'sim', name: 'SIM', role: '운영' })),
      body: { dedup_key: 'tmp:owner-after-delete', title: '담당자 지정 시도', owner_agent: 'tmp-bot' },
    });
    assert.equal(newOwner.status, 400);
    assert.equal(newOwner.json.error.code, 'validation_error');
  });

  test('없는 ID 404 · 예약 id(human/system) 400 · 사람 세션 필수(401/403)', async () => {
    const cookie = await loginHuman(env);

    const missing = await call(env, 'DELETE', '/api/v1/agents/ghost-404?purge=1', { cookie });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, 'not_found');

    for (const id of ['human', 'system']) {
      const r = await call(env, 'DELETE', `/api/v1/agents/${id}?purge=1`, { cookie });
      assert.equal(r.status, 400, id);
    }

    const anon = await call(env, 'DELETE', '/api/v1/agents/muse?purge=1');
    assert.equal(anon.status, 401);

    const token = await issueAgentToken(env, cookie, { id: 'sim', name: 'SIM', role: '운영' });
    const byAgent = await call(env, 'DELETE', '/api/v1/agents/muse?purge=1', { token });
    assert.equal(byAgent.status, 403);
    assert.equal(byAgent.json.error.code, 'forbidden');
  });

  test('토큰이 없던 시드 신원도 해지 전에는 삭제 불가(409), 해지 후 삭제 가능', async () => {
    const cookie = await loginHuman(env);
    // ddungsseu 는 시드 신원(토큰 미발급) → revoked_at NULL 이므로 삭제 거부
    const pre = await call(env, 'DELETE', '/api/v1/agents/ddungsseu?purge=1', { cookie });
    assert.equal(pre.status, 409);
    assert.equal(pre.json.error.code, 'conflict');

    assert.equal((await call(env, 'DELETE', '/api/v1/agents/ddungsseu', { cookie })).status, 200);
    const del = await call(env, 'DELETE', '/api/v1/agents/ddungsseu?purge=1', { cookie });
    assert.equal(del.status, 200);
    assert.ok(del.json.data.agent.deleted_at);

    const list = await call(env, 'GET', '/api/v1/agents', { cookie });
    assert.equal(list.json.data.agents.some((a) => a.id === 'ddungsseu'), false);
  });
});
