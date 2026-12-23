import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestEnv, setupActors, call } from './helpers/app.js';

async function rpc(env, token, message, id = 1) {
  const body = Array.isArray(message) ? message : { jsonrpc: '2.0', id, ...message };
  const res = await call(env, 'POST', '/mcp', { token, body });
  return res;
}

async function toolCall(env, token, name, args) {
  const res = await rpc(env, token, { method: 'tools/call', params: { name, arguments: args } });
  assert.equal(res.status, 200, res.text);
  return res.json.result;
}

describe('POST /mcp — MCP Streamable HTTP (JSON-RPC 2.0) · ledger_* 5툴', () => {
  let env;
  let tokens;
  let cookie;

  beforeEach(async () => {
    env = createTestEnv();
    ({ tokens, cookie } = await setupActors(env));
  });

  test('인증: 무토큰 401, 사람 세션 403, 에이전트 Bearer 만 허용', async () => {
    const anon = await call(env, 'POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(anon.status, 401);

    const human = await call(env, 'POST', '/mcp', { cookie, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(human.status, 403);

    const getTry = await call(env, 'GET', '/mcp', { token: tokens.partygeul });
    assert.equal(getTry.status, 405);
  });

  test('initialize · notifications/initialized(202) · ping', async () => {
    const init = await rpc(env, tokens.partygeul, { method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    assert.equal(init.status, 200);
    assert.equal(init.json.jsonrpc, '2.0');
    assert.equal(init.json.id, 1);
    assert.equal(init.json.result.protocolVersion, '2025-03-26');
    assert.deepEqual(init.json.result.capabilities, { tools: { listChanged: false } });
    assert.equal(init.json.result.serverInfo.name, 'levelup');
    assert.match(init.json.result.instructions, /dedup_key/);

    const notif = await rpc(env, tokens.partygeul, { method: 'notifications/initialized' });
    assert.equal(notif.status, 202);
    assert.equal(notif.text, '');

    const ping = await rpc(env, tokens.partygeul, { method: 'ping' });
    assert.deepEqual(ping.json.result, {});
  });

  test('tools/list: ledger_upsert·ledger_list·ledger_get·ledger_append_event·ledger_daily_digest', async () => {
    const res = await rpc(env, tokens.partygeul, { method: 'tools/list' });
    assert.equal(res.status, 200);
    const names = res.json.result.tools.map((t) => t.name);
    assert.deepEqual(names, ['ledger_upsert', 'ledger_list', 'ledger_get', 'ledger_append_event', 'ledger_daily_digest']);
    const upsert = res.json.result.tools.find((t) => t.name === 'ledger_upsert');
    assert.match(upsert.description, /dedup_key/);
    assert.match(upsert.description, /followup:true/);
    assert.deepEqual(upsert.inputSchema.required, ['dedup_key']);
    for (const t of res.json.result.tools) {
      assert.equal(t.inputSchema.type, 'object');
      assert.ok(t.description.length > 10);
    }
  });

  test('ledger_upsert: created → 다른 에이전트 appended → DONE → skipped → followup → get/list', async () => {
    const key = 'hub:jjoljjol/jjoljjol-agent-cowork#22';
    const r1 = await toolCall(env, tokens.partygeul, 'ledger_upsert', {
      dedup_key: key,
      title: 'levelup MVP',
      status: 'IN_PROGRESS',
      category: 'dev',
      priority: 'P1',
      owner_agent: 'partygeul',
      summary: 'M1+M2 빌드 중',
    });
    assert.equal(r1.isError, false);
    assert.equal(r1.structuredContent.action, 'created');
    assert.equal(r1.structuredContent.skipped, false);
    const itemId = r1.structuredContent.item.id;
    assert.equal(JSON.parse(r1.content[0].text).ok, true);

    const r2 = await toolCall(env, tokens.buffy, 'ledger_upsert', { dedup_key: key, event: { body: 'PR 리뷰 대기' } });
    assert.equal(r2.structuredContent.action, 'appended');
    assert.equal(r2.structuredContent.item.id, itemId);
    assert.equal(r2.structuredContent.latest_event.agent_id, 'buffy');

    // REST PATCH 로 DONE 처리 후, 같은 키 재보고 → skipped:true
    const done = await call(env, 'PATCH', `/api/v1/items/${itemId}/status`, { token: tokens.muse, body: { status: 'DONE' } });
    assert.equal(done.status, 200);

    const r3 = await toolCall(env, tokens.ddungsseu, 'ledger_upsert', { dedup_key: key, event: { body: '같은 소식' } });
    assert.equal(r3.structuredContent.skipped, true);
    assert.equal(r3.structuredContent.action, 'skipped');
    assert.equal(r3.structuredContent.item.status, 'DONE');

    const r4 = await toolCall(env, tokens.partygeul, 'ledger_upsert', { dedup_key: key, followup: true, event: { body: '후속: 앱 콘솔 등록' } });
    assert.equal(r4.structuredContent.action, 'appended_followup');
    assert.equal(r4.structuredContent.item.status, 'DONE');

    const get = await toolCall(env, tokens.partygeul, 'ledger_get', { id: itemId });
    assert.equal(get.isError, false);
    assert.equal(get.structuredContent.item.id, itemId);
    assert.deepEqual(get.structuredContent.events.map((e) => e.event_type), ['CREATED', 'COMMENT', 'STATUS_CHANGE', 'DEDUP_SKIP', 'FOLLOWUP']);
    assert.equal(get.structuredContent.agents.partygeul, '파티글');

    const list = await toolCall(env, tokens.partygeul, 'ledger_list', { status: ['DONE'], q: 'levelup' });
    assert.equal(list.structuredContent.items.length, 1);
    assert.equal(list.structuredContent.items[0].id, itemId);
    assert.equal(list.structuredContent.next_cursor, null);
  });

  test('ledger_append_event · ledger_daily_digest · 도구 오류(isError)', async () => {
    const created = await toolCall(env, tokens.partygeul, 'ledger_upsert', { dedup_key: 'task:evt', title: '이벤트 테스트' });
    const itemId = created.structuredContent.item.id;

    const ev = await toolCall(env, tokens.sim, 'ledger_append_event', { item_id: itemId, body: 'SIM 확인', evidence_url: 'https://example.com/x' });
    assert.equal(ev.isError, false);
    assert.equal(ev.structuredContent.event.event_type, 'COMMENT');
    assert.equal(ev.structuredContent.event.agent_id, 'sim');

    const digest = await toolCall(env, tokens.partygeul, 'ledger_daily_digest', {});
    assert.equal(digest.isError, false);
    assert.ok(digest.structuredContent.date);
    assert.ok(digest.structuredContent.counts.created >= 1);

    // 도구 레벨 오류 → JSON-RPC 결과 안에서 isError:true
    const bad = await toolCall(env, tokens.partygeul, 'ledger_upsert', { title: 'no key' });
    assert.equal(bad.isError, true);
    assert.equal(bad.structuredContent.error.code, 'validation_error');

    const notFound = await toolCall(env, tokens.partygeul, 'ledger_get', { id: 'itm_NOPE' });
    assert.equal(notFound.isError, true);
    assert.equal(notFound.structuredContent.error.code, 'not_found');

    const badDigest = await toolCall(env, tokens.partygeul, 'ledger_daily_digest', { date: '2026-99-99' });
    assert.equal(badDigest.isError, true);
  });

  test('JSON-RPC 프로토콜 오류: unknown tool -32602, unknown method -32601, parse error 400 -32700, batch', async () => {
    const unknownTool = await rpc(env, tokens.partygeul, { method: 'tools/call', params: { name: 'nope', arguments: {} } });
    assert.equal(unknownTool.json.error.code, -32602);

    const unknownMethod = await rpc(env, tokens.partygeul, { method: 'foo/bar' });
    assert.equal(unknownMethod.json.error.code, -32601);

    const invalidReq = await rpc(env, tokens.partygeul, { jsonrpc: '1.0', method: 'ping' });
    assert.equal(invalidReq.status, 200);
    assert.equal(invalidReq.json.error.code, -32600);

    const parseErr = await call(env, 'POST', '/mcp', { token: tokens.partygeul, body: '{oops' });
    assert.equal(parseErr.status, 400);
    assert.equal(parseErr.json.error.code, -32700);

    const batch = await call(env, 'POST', '/mcp', {
      token: tokens.partygeul,
      body: [
        { jsonrpc: '2.0', id: 'a', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
      ],
    });
    assert.equal(batch.status, 200);
    assert.equal(batch.json.length, 2);
    assert.deepEqual(batch.json.map((r) => r.id), ['a', 'b']);
  });
});
