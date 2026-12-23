import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, setupActors, call, rawSql } from './helpers/app.js';

describe('POST /api/v1/upsert — dedup_key 멱등·중복제거', () => {
  let env;
  let tokens;

  beforeEach(async () => {
    env = createTestEnv();
    ({ tokens } = await setupActors(env));
  });

  const KEY = 'hub:jjoljjol/jjoljjol-agent-cowork#22';
  const base = {
    dedup_key: KEY,
    title: 'levelup 레포 초기화·MVP',
    status: 'IN_PROGRESS',
    category: 'dev',
    priority: 'P1',
    owner_agent: 'partygeul',
    summary: '시드 커밋 완료, M1+M2 빌드 중',
    external_ref: { repo: 'jjoljjol/levelup', issue: 22, url: 'https://github.com/jjoljjol/levelup' },
    event: { type: 'COMMENT', body: '레포 생성 확인' },
  };

  test('신규 카드: 201 created + CREATED 이벤트 + external_ref 객체', async () => {
    const res = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    assert.equal(res.status, 201);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.action, 'created');
    assert.equal(res.json.skipped, false);
    const item = res.json.data.item;
    assert.match(item.id, /^itm_[0-9A-Z]{26}$/);
    assert.equal(item.dedup_key, KEY);
    assert.equal(item.status, 'IN_PROGRESS');
    assert.equal(item.owner_agent, 'partygeul');
    assert.deepEqual(item.external_ref, base.external_ref);
    assert.equal(item.closed_at, null);
    assert.equal(res.json.data.latest_event.event_type, 'CREATED');
    assert.equal(res.json.data.latest_event.agent_id, 'partygeul');

    const detail = await call(env, 'GET', `/api/v1/items/${item.id}`, { cookie: await loginCookie(env) });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.data.events.length, 1);
    assert.equal(detail.json.data.events[0].event_type, 'CREATED');
    assert.equal(detail.json.data.agents.partygeul, '파티글');
  });

  test('같은 키 재보고 → 새 카드 0, 기존 카드에 타임라인 append', async () => {
    const first = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    const itemId = first.json.data.item.id;

    const second = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.buffy,
      body: { dedup_key: KEY, summary: '버피 확인: 빌드 진행 중', event: { body: 'PR 열었습니다' } },
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.action, 'appended');
    assert.equal(second.json.skipped, false);
    assert.equal(second.json.data.item.id, itemId);
    assert.equal(second.json.data.latest_event.event_type, 'COMMENT');
    assert.equal(second.json.data.latest_event.body, 'PR 열었습니다');

    const rows = await rawSql(env, 'SELECT COUNT(*) AS c FROM items');
    assert.equal(rows[0].c, 1);
    const evs = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', itemId);
    assert.equal(evs[0].c, 2);
  });

  test('dedup_key 정규화: 대문자·공백 trim → 같은 키', async () => {
    const first = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { ...base, dedup_key: '  PR:JjolJjol/Levelup#1  ' } });
    assert.equal(first.status, 201);
    assert.equal(first.json.data.item.dedup_key, 'pr:jjoljjol/levelup#1');

    const second = await call(env, 'POST', '/api/v1/upsert', { token: tokens.buffy, body: { dedup_key: 'pr:jjoljjol/levelup#1', event: { body: '같은 카드' } } });
    assert.equal(second.json.action, 'appended');
    assert.equal(second.json.data.item.id, first.json.data.item.id);
  });

  test('DONE 카드에 같은 키 재보고 → skipped:true, 새 카드 없음, DEDUP_SKIP 합침', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    const itemId = created.json.data.item.id;
    const done = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.muse, body: { status: 'DONE', note: '머지 완료' } });
    assert.equal(done.status, 200);

    const skip1 = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.ddungsseu,
      body: { dedup_key: KEY, event: { body: '같은 소식 재보고' } },
    });
    assert.equal(skip1.status, 200);
    assert.equal(skip1.json.skipped, true);
    assert.equal(skip1.json.action, 'skipped');
    assert.equal(skip1.json.data.item.id, itemId);
    assert.equal(skip1.json.data.item.status, 'DONE');
    assert.equal(skip1.json.data.latest_event.event_type, 'DEDUP_SKIP');

    const countBefore = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', itemId);

    // 같은 에이전트·같은 body 재전송 → 새 행 없이 합침 (skip_count 증가)
    const skip2 = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.ddungsseu,
      body: { dedup_key: KEY, event: { body: '같은 소식 재보고' } },
    });
    assert.equal(skip2.json.skipped, true);
    const countAfter = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', itemId);
    assert.equal(countAfter[0].c, countBefore[0].c);

    const skipEvents = await rawSql(env, "SELECT * FROM events WHERE item_id = ? AND event_type = 'DEDUP_SKIP'", itemId);
    assert.equal(skipEvents.length, 1);
    assert.equal(JSON.parse(skipEvents[0].meta).skip_count, 2);

    const items = await rawSql(env, 'SELECT COUNT(*) AS c FROM items');
    assert.equal(items[0].c, 1);
  });

  test('DONE 카드 + followup:true → 같은 카드에 FOLLOWUP append, status 유지', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    const itemId = created.json.data.item.id;
    await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.muse, body: { status: 'DONE' } });

    const res = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { dedup_key: KEY, followup: true, event: { body: '후속: 앱 콘솔 등록' }, summary: '후속 작업 진행' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.action, 'appended_followup');
    assert.equal(res.json.skipped, false);
    assert.equal(res.json.data.item.id, itemId);
    assert.equal(res.json.data.item.status, 'DONE');
    assert.equal(res.json.data.item.summary, '후속 작업 진행');
    assert.equal(res.json.data.latest_event.event_type, 'FOLLOWUP');
    assert.equal(res.json.data.latest_event.body, '후속: 앱 콘솔 등록');

    const items = await rawSql(env, 'SELECT COUNT(*) AS c FROM items');
    assert.equal(items[0].c, 1);
  });

  test('DONE 카드 + reopen:true → IN_PROGRESS 로 재열기 (STATUS_CHANGE + 이벤트)', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    const itemId = created.json.data.item.id;
    await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.muse, body: { status: 'DONE' } });

    const res = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { dedup_key: KEY, reopen: true, event: { body: '검수에서 결함 발견 → 다시 진행' } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.action, 'reopened');
    assert.equal(res.json.skipped, false);
    assert.equal(res.json.data.item.status, 'IN_PROGRESS');
    assert.equal(res.json.data.item.closed_at, null);

    const changes = await rawSql(env, "SELECT * FROM events WHERE item_id = ? AND event_type = 'STATUS_CHANGE' ORDER BY created_at ASC", itemId);
    const last = changes[changes.length - 1];
    assert.deepEqual(JSON.parse(last.meta), { from: 'DONE', to: 'IN_PROGRESS' });
  });

  test('이벤트 dedup_hash 멱등 → 두 번째는 noop, 이벤트 0건 추가', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { ...base, event: { body: '최초 이벤트', dedup_hash: 'hash-abc-1' } },
    });
    const itemId = created.json.data.item.id;
    const before = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', itemId);

    const again = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.buffy,
      body: { dedup_key: KEY, event: { body: '다시 온 같은 이벤트', dedup_hash: 'hash-abc-1' } },
    });
    assert.equal(again.status, 200);
    assert.equal(again.json.action, 'noop');
    const after = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', itemId);
    assert.equal(after[0].c, before[0].c);
  });

  test('Idempotency-Key 헤더 멱등', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: base,
      headers: { 'Idempotency-Key': 'req-uid-1' },
    });
    assert.equal(created.status, 201);
    const before = await rawSql(env, 'SELECT COUNT(*) AS c FROM events');
    const again = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: base,
      headers: { 'Idempotency-Key': 'req-uid-1' },
    });
    assert.equal(again.json.action, 'noop');
    const after = await rawSql(env, 'SELECT COUNT(*) AS c FROM events');
    assert.equal(after[0].c, before[0].c);
  });

  test('진행 중 카드에 status 힌트: 유효 전이만 적용, 무효 전이는 무시', async () => {
    const created = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    const itemId = created.json.data.item.id;

    // IN_PROGRESS → SKIPPED 는 표 3-3 에 없는 전이 → 무시되고 상태 유지
    const ignored = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.buffy,
      body: { dedup_key: KEY, status: 'SKIPPED', event: { body: '스킵 힌트' } },
    });
    assert.equal(ignored.status, 200);
    assert.equal(ignored.json.action, 'appended');
    assert.equal(ignored.json.data.item.status, 'IN_PROGRESS');

    // IN_PROGRESS → DONE 은 유효 → 적용 + STATUS_CHANGE
    const done = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.muse,
      body: { dedup_key: KEY, status: 'DONE', summary: '완료', event: { body: 'DONE 처리' } },
    });
    assert.equal(done.json.data.item.status, 'DONE');
    assert.ok(done.json.data.item.closed_at);
    const changes = await rawSql(env, "SELECT * FROM events WHERE item_id = ? AND event_type = 'STATUS_CHANGE'", itemId);
    assert.equal(changes.length, 1);
    assert.deepEqual(JSON.parse(changes[0].meta), { from: 'IN_PROGRESS', to: 'DONE' });
  });

  test('검증 오류: dedup_key 누락/형식, 신규 title 누락, 모르는 owner_agent, 잘못된 enum', async () => {
    const noKey = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { title: 'x' } });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.json.error.code, 'validation_error');

    const badKey = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: '한글 키!!', title: 'x' } });
    assert.equal(badKey.status, 400);

    const noTitle = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:no-title' } });
    assert.equal(noTitle.status, 400);

    const badOwner = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:bad-owner', title: 'x', owner_agent: 'ghost' } });
    assert.equal(badOwner.status, 400);

    const badStatus = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:bad-status', title: 'x', status: 'WAT' } });
    assert.equal(badStatus.status, 400);

    const reservedEventType = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { dedup_key: 'task:reserved-evt', title: 'x', event: { type: 'STATUS_CHANGE', body: 'x' } },
    });
    assert.equal(reservedEventType.status, 400);

    const tooLong = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:long', title: 'x'.repeat(201) } });
    assert.equal(tooLong.status, 400);

    const badJson = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: '{not json' });
    assert.equal(badJson.status, 400);

    const big = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:big', title: 'x', summary: 'a'.repeat(9000) } });
    assert.equal(big.status, 413);
    assert.equal(big.json.error.code, 'payload_too_large');
  });

  test('인증 없으면 401, 사람 세션도 upsert 가능(agent_id=human)', async () => {
    const anon = await call(env, 'POST', '/api/v1/upsert', { body: base });
    assert.equal(anon.status, 401);

    const cookie = await loginCookie(env);
    const res = await call(env, 'POST', '/api/v1/upsert', { cookie, body: { dedup_key: 'decision:from-web', title: '웹에서 추가' } });
    assert.equal(res.status, 201);
    assert.equal(res.json.data.latest_event.agent_id, 'human');
  });

  test('보안 헤더가 응답에 붙는다', async () => {
    const res = await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: base });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});

async function loginCookie(env) {
  const { TEST_PASSCODE } = await import('./helpers/app.js');
  const res = await call(env, 'POST', '/api/v1/auth/session', { body: { passcode: TEST_PASSCODE } });
  return (res.headers.get('set-cookie') || '').split(';')[0];
}
