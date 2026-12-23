import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, setupActors, call, rawSql } from './helpers/app.js';

describe('items · events · health — 목록/상세/이벤트/기타', () => {
  let env;
  let tokens;
  let cookie;

  beforeEach(async () => {
    env = createTestEnv();
    ({ tokens, cookie } = await setupActors(env));
  });

  async function seed() {
    const a = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.partygeul,
      body: { dedup_key: 'task:a', title: '카드 A', status: 'OPEN', category: 'dev', priority: 'P0', owner_agent: 'partygeul', summary: '알파 작업' },
    });
    const b = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.buffy,
      body: { dedup_key: 'task:b', title: '카드 B', status: 'IN_PROGRESS', category: 'ops', priority: 'P1', owner_agent: 'buffy', summary: '베타 작업' },
    });
    const c = await call(env, 'POST', '/api/v1/upsert', {
      token: tokens.muse,
      body: { dedup_key: 'task:c', title: '카드 C', status: 'BLOCKED', category: 'dev', priority: 'P2', owner_agent: 'muse', summary: '감마 작업' },
    });
    // updated_at 을 고정해 정렬·커서를 결정적으로 만든다
    await rawSql(env, "UPDATE items SET updated_at = '2026-12-23T01:00:00.000Z' WHERE dedup_key = 'task:a'");
    await rawSql(env, "UPDATE items SET updated_at = '2026-12-23T02:00:00.000Z' WHERE dedup_key = 'task:b'");
    await rawSql(env, "UPDATE items SET updated_at = '2026-12-23T03:00:00.000Z' WHERE dedup_key = 'task:c'");
    return { a: a.json.data.item, b: b.json.data.item, c: c.json.data.item };
  }

  test('목록: 최신순 정렬 · latest_event · event_count', async () => {
    await seed();
    const res = await call(env, 'GET', '/api/v1/items', { cookie });
    assert.equal(res.status, 200);
    const items = res.json.data.items;
    assert.equal(items.length, 3);
    assert.deepEqual(items.map((i) => i.title), ['카드 C', '카드 B', '카드 A']);
    assert.equal(items[0].event_count, 1);
    assert.equal(items[0].latest_event.event_type, 'CREATED');
    assert.equal(res.json.data.next_cursor, null);
  });

  test('목록 필터: status(쉼표) · category · owner · priority · q · since', async () => {
    await seed();
    const st = await call(env, 'GET', '/api/v1/items?status=OPEN,IN_PROGRESS', { token: tokens.partygeul });
    assert.deepEqual(st.json.data.items.map((i) => i.title).sort(), ['카드 A', '카드 B']);

    const cat = await call(env, 'GET', '/api/v1/items?category=dev', { token: tokens.partygeul });
    assert.deepEqual(cat.json.data.items.map((i) => i.title).sort(), ['카드 A', '카드 C']);

    const own = await call(env, 'GET', '/api/v1/items?owner=buffy', { token: tokens.partygeul });
    assert.deepEqual(own.json.data.items.map((i) => i.title), ['카드 B']);

    const pri = await call(env, 'GET', '/api/v1/items?priority=P0', { token: tokens.partygeul });
    assert.deepEqual(pri.json.data.items.map((i) => i.title), ['카드 A']);

    const q = await call(env, 'GET', '/api/v1/items?q=베타', { token: tokens.partygeul });
    assert.deepEqual(q.json.data.items.map((i) => i.title), ['카드 B']);

    const qTitle = await call(env, 'GET', '/api/v1/items?q=' + encodeURIComponent('카드 C'), { token: tokens.partygeul });
    assert.deepEqual(qTitle.json.data.items.map((i) => i.title), ['카드 C']);

    const since = await call(env, 'GET', '/api/v1/items?since=2026-12-23T02:30:00Z', { token: tokens.partygeul });
    assert.deepEqual(since.json.data.items.map((i) => i.title), ['카드 C']);
  });

  test('목록 커서 페이지: limit=2 → next_cursor → 다음 페이지 1건, order=asc', async () => {
    await seed();
    const p1 = await call(env, 'GET', '/api/v1/items?limit=2', { token: tokens.partygeul });
    assert.equal(p1.json.data.items.length, 2);
    assert.ok(p1.json.data.next_cursor);
    const p2 = await call(env, 'GET', `/api/v1/items?limit=2&cursor=${encodeURIComponent(p1.json.data.next_cursor)}`, { token: tokens.partygeul });
    assert.deepEqual(p2.json.data.items.map((i) => i.title), ['카드 A']);
    assert.equal(p2.json.data.next_cursor, null);

    const asc = await call(env, 'GET', '/api/v1/items?order=asc', { token: tokens.partygeul });
    assert.deepEqual(asc.json.data.items.map((i) => i.title), ['카드 A', '카드 B', '카드 C']);
  });

  test('목록 잘못된 파라미터는 400', async () => {
    for (const qs of ['status=WAT', 'category=nope', 'priority=P9', 'since=not-a-date', 'limit=0', 'limit=101', 'order=sideways', 'cursor=@@@']) {
      const res = await call(env, 'GET', `/api/v1/items?${qs}`, { token: tokens.partygeul });
      assert.equal(res.status, 400, `expected 400 for ${qs}`);
    }
  });

  test('상세: item + events(agent_name) + agents 맵, 없는 카드는 404', async () => {
    const { a } = await seed();
    await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { body: '확인했습니다' } });
    const res = await call(env, 'GET', `/api/v1/items/${a.id}`, { token: tokens.partygeul });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.item.id, a.id);
    assert.equal(res.json.data.events.length, 2);
    assert.equal(res.json.data.events[1].agent_name, '뮤즈');
    assert.equal(res.json.data.events[1].body, '확인했습니다');
    assert.equal(res.json.data.agents.buffy, '버피');
    assert.equal(res.json.data.agents.human, '사람');

    const missing = await call(env, 'GET', '/api/v1/items/itm_NOPE', { token: tokens.partygeul });
    assert.equal(missing.status, 404);
  });

  test('POST events: COMMENT/FOLLOWUP 201, 서버 예약 타입 400, body 누락 400, dedup_hash noop', async () => {
    const { a } = await seed();
    const c1 = await call(env, 'POST', `/api/v1/items/${a.id}/events`, {
      token: tokens.muse,
      body: { body: 'PR 리뷰 대기', evidence_url: 'https://github.com/jjoljjol/levelup/pull/1' },
    });
    assert.equal(c1.status, 201);
    assert.equal(c1.json.data.event.event_type, 'COMMENT');
    assert.equal(c1.json.data.event.agent_id, 'muse');

    const f1 = await call(env, 'POST', `/api/v1/items/${a.id}/events`, {
      token: tokens.muse,
      body: { event_type: 'FOLLOWUP', body: '후속 작업' },
    });
    assert.equal(f1.status, 201);
    assert.equal(f1.json.data.event.event_type, 'FOLLOWUP');

    for (const reserved of ['CREATED', 'STATUS_CHANGE', 'DEDUP_SKIP', 'BOGUS']) {
      const bad = await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { event_type: reserved, body: 'x' } });
      assert.equal(bad.status, 400, reserved);
    }
    const noBody = await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { body: '  ' } });
    assert.equal(noBody.status, 400);

    const badUrl = await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { body: 'x', evidence_url: 'javascript:alert(1)' } });
    assert.equal(badUrl.status, 400);

    const d1 = await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { body: '멱등', dedup_hash: 'h-1' } });
    assert.equal(d1.status, 201);
    const before = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', a.id);
    const d2 = await call(env, 'POST', `/api/v1/items/${a.id}/events`, { token: tokens.muse, body: { body: '멱등 다시', dedup_hash: 'h-1' } });
    assert.equal(d2.status, 200);
    assert.equal(d2.json.action, 'noop');
    const after = await rawSql(env, 'SELECT COUNT(*) AS c FROM events WHERE item_id = ?', a.id);
    assert.equal(after[0].c, before[0].c);

    const missing = await call(env, 'POST', `/api/v1/items/itm_NOPE/events`, { token: tokens.muse, body: { body: 'x' } });
    assert.equal(missing.status, 404);
  });

  test('GET /api/v1/health (인증 불요) · 없는 경로 404 · OPTIONS 204', async () => {
    const h = await call(env, 'GET', '/api/v1/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    assert.equal(h.json.data.name, 'levelup');
    assert.equal(h.json.data.db, 'ok');
    assert.equal(h.json.data.version, '0.1.0-test');

    const nf = await call(env, 'GET', '/api/v1/nope', { token: tokens.partygeul });
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'not_found');

    const opt = await call(env, 'OPTIONS', '/api/v1/upsert');
    assert.equal(opt.status, 204);
    assert.match(opt.headers.get('allow'), /POST/);
  });

  test('ASSETS 바인딩이 있으면 비-API 경로는 정적 자산으로 위임', async () => {
    env.ASSETS = {
      async fetch(request) {
        return new Response('asset:' + new URL(request.url).pathname, { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    };
    const res = await call(env, 'GET', '/board');
    assert.equal(res.status, 200);
    assert.equal(res.text, 'asset:/board');
  });
});
