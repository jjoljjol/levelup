import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, setupActors, call, rawSql } from './helpers/app.js';
import { todayKst } from '../src/domain.js';
import worker from '../src/index.js';

describe('GET /api/v1/digest/:date — 하루 다이어리 집계 · Cron 스냅샷', () => {
  const DATE = '2026-12-22'; // KST 2026-12-22 00:00 ~ 24:00  == UTC 12-21T15:00Z ~ 12-22T15:00Z
  let env;
  let tokens;
  let cookie;

  beforeEach(async () => {
    env = createTestEnv();
    ({ tokens, cookie } = await setupActors(env));
  });

  async function setTimes(itemId, { createdAt, updatedAt, closedAt }) {
    if (createdAt) await rawSql(env, 'UPDATE items SET created_at = ? WHERE id = ?', createdAt, itemId);
    if (updatedAt) await rawSql(env, 'UPDATE items SET updated_at = ? WHERE id = ?', updatedAt, itemId);
    if (closedAt !== undefined) await rawSql(env, 'UPDATE items SET closed_at = ? WHERE id = ?', closedAt, itemId);
  }
  async function setEvents(itemId, eventType, iso) {
    await rawSql(env, 'UPDATE events SET created_at = ? WHERE item_id = ? AND event_type = ?', iso, itemId, eventType);
  }

  async function seedDay() {
    // 1) 완료 카드 (12-22 생성 → 12-22 완료)
    const doneIn = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:done-in', title: '완료 카드', status: 'OPEN', owner_agent: 'partygeul' } })).json.data.item;
    await call(env, 'PATCH', `/api/v1/items/${doneIn.id}/status`, { token: tokens.buffy, body: { status: 'DONE', note: '머지 완료' } });
    await setTimes(doneIn.id, { createdAt: '2026-12-22T01:00:00.000Z', updatedAt: '2026-12-22T05:00:00.000Z', closedAt: '2026-12-22T05:00:00.000Z' });
    await setEvents(doneIn.id, 'CREATED', '2026-12-22T01:00:00.000Z');
    await setEvents(doneIn.id, 'STATUS_CHANGE', '2026-12-22T05:00:00.000Z');

    // 2) 완료 카드지만 12-23 완료 → 12-22 다이어리에 안 들어감
    const doneOut = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:done-out', title: '다음날 완료', status: 'OPEN' } })).json.data.item;
    await call(env, 'PATCH', `/api/v1/items/${doneOut.id}/status`, { token: tokens.buffy, body: { status: 'DONE' } });
    await setTimes(doneOut.id, { createdAt: '2026-12-21T01:00:00.000Z', updatedAt: '2026-12-23T05:00:00.000Z', closedAt: '2026-12-23T05:00:00.000Z' });
    await setEvents(doneOut.id, 'CREATED', '2026-12-21T01:00:00.000Z');
    await setEvents(doneOut.id, 'STATUS_CHANGE', '2026-12-23T05:00:00.000Z');

    // 3) 12-22 에 새로 열림
    const fresh = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.muse, body: { dedup_key: 'task:new-in', title: '새 카드', status: 'OPEN', owner_agent: 'muse' } })).json.data.item;
    await setTimes(fresh.id, { createdAt: '2026-12-22T02:00:00.000Z', updatedAt: '2026-12-22T02:00:00.000Z' });
    await setEvents(fresh.id, 'CREATED', '2026-12-22T02:00:00.000Z');

    // 4) BLOCKED: 카드 updated_at 은 밖이지만 그 날 BLOCKED 전이 이벤트가 있음
    const blockedByEvent = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.partygeul, body: { dedup_key: 'task:blocked-event', title: '막힌 카드(이벤트)', status: 'OPEN' } })).json.data.item;
    await call(env, 'PATCH', `/api/v1/items/${blockedByEvent.id}/status`, { token: tokens.partygeul, body: { status: 'BLOCKED', note: '결정 대기' } });
    await setTimes(blockedByEvent.id, { createdAt: '2026-12-20T01:00:00.000Z', updatedAt: '2026-12-20T02:00:00.000Z' });
    await setEvents(blockedByEvent.id, 'CREATED', '2026-12-20T01:00:00.000Z');
    await setEvents(blockedByEvent.id, 'STATUS_CHANGE', '2026-12-22T03:00:00.000Z');

    // 5) BLOCKED: 그 날 updated_at
    const blockedNow = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.ddungsseu, body: { dedup_key: 'task:blocked-now', title: '막힌 카드(현재)', status: 'BLOCKED', owner_agent: 'ddungsseu' } })).json.data.item;
    await setTimes(blockedNow.id, { createdAt: '2026-12-19T01:00:00.000Z', updatedAt: '2026-12-22T04:00:00.000Z' });
    await setEvents(blockedNow.id, 'CREATED', '2026-12-19T01:00:00.000Z');

    // 6) 진행 중 (현재 IN_PROGRESS 카운트)
    const prog = (await call(env, 'POST', '/api/v1/upsert', { token: tokens.sim, body: { dedup_key: 'task:prog', title: '진행 중 카드', status: 'IN_PROGRESS', owner_agent: 'sim' } })).json.data.item;
    await setTimes(prog.id, { createdAt: '2026-12-22T06:00:00.000Z', updatedAt: '2026-12-22T06:00:00.000Z' });
    await setEvents(prog.id, 'CREATED', '2026-12-22T06:00:00.000Z');

    return { doneIn, doneOut, fresh, blockedByEvent, blockedNow, prog };
  }

  test('집계: done / created / blocked / in_progress / changed + summary_md', async () => {
    const seeded = await seedDay();
    const res = await call(env, 'GET', `/api/v1/digest/${DATE}`, { cookie });
    assert.equal(res.status, 200);
    const d = res.json.data;
    assert.equal(d.date, DATE);
    assert.deepEqual(d.counts, { done: 1, created: 3, blocked: 2, in_progress: 1, changed: 4 });

    assert.deepEqual(d.done.map((x) => x.title), ['완료 카드']);
    assert.deepEqual(d.created.map((x) => x.title).sort(), ['새 카드', '완료 카드', '진행 중 카드'].sort());
    assert.deepEqual(d.blocked.map((x) => x.id).sort(), [seeded.blockedByEvent.id, seeded.blockedNow.id].sort());
    assert.deepEqual(d.changed.map((x) => x.id).sort(), [seeded.doneIn.id, seeded.fresh.id, seeded.blockedByEvent.id, seeded.prog.id].sort());
    assert.ok(d.changed.every((x) => Array.isArray(x.events) && x.events.length >= 1));
    const doneChanged = d.changed.find((x) => x.id === seeded.doneIn.id);
    assert.equal(doneChanged.events.length, 2);
    assert.ok(doneChanged.events[0].agent_name);

    assert.match(d.summary_md, /완료 1건 · 새로 3건 · 막힘 2건 · 진행 중 1건 · 변경 4건/);
    assert.match(d.summary_md, /### 완료/);
    assert.match(d.summary_md, /- 완료 카드 \(파티글, 14:00\)/); // 05:00Z == 14:00 KST
  });

  test('GET digest → daily_digest 캐시 upsert (counts_json·item_ids_json·generated_at)', async () => {
    await seedDay();
    const before = await rawSql(env, 'SELECT * FROM daily_digest');
    assert.equal(before.length, 0);

    await call(env, 'GET', `/api/v1/digest/${DATE}`, { cookie });
    const rows = await rawSql(env, 'SELECT * FROM daily_digest WHERE date = ?', DATE);
    assert.equal(rows.length, 1);
    assert.deepEqual(JSON.parse(rows[0].counts_json), { done: 1, created: 3, blocked: 2, in_progress: 1, changed: 4 });
    assert.equal(JSON.parse(rows[0].item_ids_json).length, 5);
    assert.ok(rows[0].summary_md.includes('완료 카드'));
    assert.ok(rows[0].generated_at);

    // 두 번째 조회도 1행 유지 (upsert)
    await call(env, 'GET', `/api/v1/digest/${DATE}`, { cookie });
    const rows2 = await rawSql(env, 'SELECT * FROM daily_digest WHERE date = ?', DATE);
    assert.equal(rows2.length, 1);
  });

  test('날짜 검증: 잘못된 형식·없는 날짜 400, /digest(오늘 KST)', async () => {
    for (const bad of ['2026-13-01', '2026-02-31', '20261222', 'today']) {
      const res = await call(env, 'GET', `/api/v1/digest/${bad}`, { cookie });
      assert.equal(res.status, 400, bad);
      assert.equal(res.json.error.code, 'validation_error');
    }
    const today = await call(env, 'GET', '/api/v1/digest', { cookie });
    assert.equal(today.status, 200);
    assert.equal(today.json.data.date, todayKst());
  });

  test('인증 필요', async () => {
    const res = await call(env, 'GET', `/api/v1/digest/${DATE}`);
    assert.equal(res.status, 401);
  });

  test('Cron scheduled(5 15 * * *) → 전날(KST) daily_digest 스냅샷 저장', async () => {
    const seeded = await seedDay();
    // 2026-12-23T15:05Z == 2026-12-24 00:05 KST → 전날 = 2026-12-23
    let pending;
    await worker.scheduled({ scheduledTime: '2026-12-23T15:05:00.000Z', cron: '5 15 * * *' }, env, {
      waitUntil(p) {
        pending = p;
      },
    });
    await pending;

    const rows = await rawSql(env, 'SELECT * FROM daily_digest WHERE date = ?', '2026-12-23');
    assert.equal(rows.length, 1);
    assert.deepEqual(JSON.parse(rows[0].counts_json), { done: 1, created: 0, blocked: 0, in_progress: 1, changed: 1 });

    // 2026-12-22T15:05Z == 2026-12-23 00:05 KST → 전날 = 2026-12-22
    let pending2;
    await worker.scheduled({ scheduledTime: '2026-12-22T15:05:00.000Z', cron: '5 15 * * *' }, env, {
      waitUntil(p) {
        pending2 = p;
      },
    });
    await pending2;
    const rows2 = await rawSql(env, 'SELECT * FROM daily_digest WHERE date = ?', DATE);
    assert.equal(rows2.length, 1);
    assert.deepEqual(JSON.parse(rows2[0].counts_json), { done: 1, created: 3, blocked: 2, in_progress: 1, changed: 4 });
    assert.ok(seeded.doneIn.id);
  });
});
