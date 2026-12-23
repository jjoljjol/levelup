// levelup — MCP Streamable HTTP (JSON-RPC 2.0) · tools: ledger_*
// REST 핸들러와 같은 core 함수를 호출한다 (두 껍데기, 한 로직).

import { HttpError, json } from './http.js';
import { authenticate } from './auth.js';
import { todayKst } from './domain.js';
import { coreUpsert } from './core/upsert.js';
import { coreListItems, coreGetItem, coreAppendEvent } from './core/items.js';
import { coreDigest } from './core/digest.js';

export const SERVER_INFO = { name: 'levelup', version: '0.1.0' };

const CONVENTION =
  '같은 사실은 같은 dedup_key 로 upsert 하세요. 이미 DONE 인 카드에 같은 키가 다시 오면 skipped:true 가 오니 새 카드를 만들지 말고 무시하세요. 후속 작업은 followup:true 로 같은 카드 타임라인에 덧붙이세요.';

const STATUS_ENUM = ['OPEN', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'SKIPPED'];
const CATEGORY_ENUM = ['dev', 'ops', 'content', 'finance', 'research', 'decision', 'general'];
const PRIORITY_ENUM = ['P0', 'P1', 'P2', 'P3'];

export const TOOLS = [
  {
    name: 'ledger_upsert',
    description:
      '에이전트 공통 원장(levelup)에 카드를 만들거나 같은 dedup_key 카드에 타임라인 이벤트를 덧붙입니다. ' + CONVENTION,
    inputSchema: {
      type: 'object',
      properties: {
        dedup_key: { type: 'string', description: '<source>:<canonical-id> (소문자). 예: hub:jjoljjol/jjoljjol-agent-cowork#22, pr:owner/repo#4' },
        title: { type: 'string', maxLength: 200, description: '카드 제목 (신규일 때 필수)' },
        status: { type: 'string', enum: STATUS_ENUM, description: '요청 상태 힌트 (유효한 전이일 때만 적용)' },
        category: { type: 'string', enum: CATEGORY_ENUM },
        priority: { type: 'string', enum: PRIORITY_ENUM },
        owner_agent: { type: 'string', description: '담당 에이전트 id (예: partygeul, buffy, muse, ddungsseu, sim)' },
        summary: { type: 'string', maxLength: 500, description: '한 줄 최신 상태' },
        external_ref: { type: 'object', description: 'JSON 객체: {repo, issue, pr, url, slack_ts}' },
        event: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['COMMENT', 'FOLLOWUP'] },
            body: { type: 'string', maxLength: 4000 },
            evidence_url: { type: 'string' },
          },
        },
        followup: { type: 'boolean', description: 'DONE/SKIPPED 카드에 후속 작업을 덧붙임' },
        reopen: { type: 'boolean', description: 'DONE/SKIPPED 카드를 IN_PROGRESS 로 재열기' },
      },
      required: ['dedup_key'],
    },
  },
  {
    name: 'ledger_list',
    description: 'levelup 카드 목록을 필터·커서 페이지로 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string', enum: STATUS_ENUM } }], description: '쉼표 구분 또는 배열 (OPEN,IN_PROGRESS)' },
        category: { type: 'string', enum: CATEGORY_ENUM },
        owner: { type: 'string' },
        priority: { type: 'string', enum: PRIORITY_ENUM },
        since: { type: 'string', description: 'ISO-8601 시각 (updated_at >= since)' },
        q: { type: 'string', description: 'title/summary 검색어' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        cursor: { type: 'string' },
        order: { type: 'string', enum: ['desc', 'asc'], default: 'desc' },
      },
    },
  },
  {
    name: 'ledger_get',
    description: 'levelup 카드 하나의 상세와 전체 타임라인을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '카드 id (itm_…)' } },
      required: ['id'],
    },
  },
  {
    name: 'ledger_append_event',
    description: '카드 타임라인에 COMMENT 또는 FOLLOWUP 이벤트를 덧붙입니다. ' + CONVENTION,
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string' },
        event_type: { type: 'string', enum: ['COMMENT', 'FOLLOWUP'], default: 'COMMENT' },
        body: { type: 'string', maxLength: 4000 },
        evidence_url: { type: 'string' },
        dedup_hash: { type: 'string', description: '같은 이벤트 재전송 방지 해시 (선택)' },
      },
      required: ['item_id', 'body'],
    },
  },
  {
    name: 'ledger_daily_digest',
    description: '하루 다이어리(완료·새로 열림·막힘·진행·변경)를 조회합니다. date 생략 시 오늘(KST).',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD (Asia/Seoul)' } },
    },
  },
];

async function callTool(env, agentId, name, args) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'ledger_upsert': {
      const r = await coreUpsert(env, agentId, a);
      return { action: r.action, skipped: r.skipped, item: r.item, latest_event: r.latest_event ?? null };
    }
    case 'ledger_list': {
      const status = Array.isArray(a.status) ? a.status.join(',') : a.status;
      return coreListItems(env, {
        status,
        category: a.category,
        owner: a.owner,
        priority: a.priority,
        since: a.since,
        q: a.q,
        limit: a.limit,
        cursor: a.cursor,
        order: a.order,
      });
    }
    case 'ledger_get': {
      if (!a.id) throw new HttpError(400, 'validation_error', 'id 가 필요합니다.');
      return coreGetItem(env, String(a.id));
    }
    case 'ledger_append_event': {
      if (!a.item_id) throw new HttpError(400, 'validation_error', 'item_id 가 필요합니다.');
      const r = await coreAppendEvent(env, agentId, String(a.item_id), {
        event_type: a.event_type,
        body: a.body,
        evidence_url: a.evidence_url,
        dedup_hash: a.dedup_hash,
      });
      return { action: r.action, event: r.event };
    }
    case 'ledger_daily_digest': {
      const date = a.date ? String(a.date) : todayKst();
      return coreDigest(env, date);
    }
    default:
      throw new HttpError(404, 'unknown_tool', `알 수 없는 tool 입니다: ${name}`);
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handleMessage(msg, env, agentId) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && msg.id, -32600, 'Invalid Request');
  }
  const { id, method, params } = msg;

  // notifications (id 없음) → 응답 본문 없음
  if (method.startsWith('notifications/')) return null;

  switch (method) {
    case 'initialize': {
      const protocolVersion = (params && params.protocolVersion) || '2025-03-26';
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: `levelup — 멀티 에이전트 공통 원장. ${CONVENTION}`,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS });
    case 'tools/call': {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      if (!name || !TOOLS.some((t) => t.name === name)) {
        return rpcError(id, -32602, `Unknown tool: ${name}`);
      }
      try {
        const payload = await callTool(env, agentId, name, args);
        return rpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, ...payload }) }],
          structuredContent: { ok: true, ...payload },
          isError: false,
        });
      } catch (err) {
        if (err instanceof HttpError) {
          const payload = { ok: false, error: { code: err.code, message: err.message } };
          return rpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
            isError: true,
          });
        }
        throw err;
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export async function handleMcp(request, env) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: { code: 'method_not_allowed', message: 'MCP 는 POST 로 호출하세요.' } }, { status: 405, headers: { Allow: 'POST' } });
  }
  const auth = await authenticate(request, env);
  if (auth.kind !== 'agent') {
    throw new HttpError(403, 'forbidden', 'MCP 는 에이전트 Bearer 토큰으로 호출하세요.');
  }
  const text = await request.text();
  if (text.length > 32 * 1024) throw new HttpError(413, 'payload_too_large', 'MCP 요청이 너무 큽니다.');

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, 'Parse error'), { status: 400 });
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return json(rpcError(null, -32600, 'Invalid Request'), { status: 400 });
    const out = [];
    for (const m of parsed) {
      const r = await handleMessage(m, env, auth.id);
      if (r) out.push(r);
    }
    if (out.length === 0) return new Response(null, { status: 202 });
    return json(out, { status: 200 });
  }

  const res = await handleMessage(parsed, env, auth.id);
  if (res === null) return new Response(null, { status: 202 });
  return json(res, { status: 200 });
}
