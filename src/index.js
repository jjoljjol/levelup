// levelup — Cloudflare Worker 진입점 (`levelup-api`)
//   /api/v1/*  → REST
//   /mcp       → MCP Streamable HTTP (JSON-RPC 2.0)
//   그 외      → ASSETS (public/ 정적 PWA)
//   scheduled  → Cron `5 15 * * *` (00:05 KST) 전날 daily_digest 스냅샷

import { buildRouter } from './handlers/index.js';
import { handleMcp } from './mcp.js';
import { HttpError, errorResponse, withSecurity } from './http.js';
import { handleScheduled } from './core/digest.js';

const router = buildRouter();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'OPTIONS') {
        return withSecurity(
          new Response(null, { status: 204, headers: { Allow: 'GET, POST, PATCH, DELETE, OPTIONS' } })
        );
      }
      if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
        return withSecurity(await handleMcp(request, env));
      }
      if (url.pathname.startsWith('/api/')) {
        const matched = router.match(request.method, url.pathname);
        if (!matched) throw new HttpError(404, 'not_found', '없는 API 경로입니다.');
        const resp = await matched.handler({ request, env, url, params: matched.params, ctx });
        return withSecurity(resp);
      }
      if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        return env.ASSETS.fetch(request);
      }
      return withSecurity(new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    } catch (err) {
      return withSecurity(errorResponse(err));
    }
  },

  async scheduled(event, env, ctx) {
    const job = handleScheduled(event, env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(job.catch((e) => console.error('digest cron failed:', e && e.message ? e.message : e)));
      return;
    }
    await job;
  },
};
