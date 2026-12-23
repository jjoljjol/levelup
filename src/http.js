// levelup — HTTP helpers (JSON 응답 · 오류 · 보안 헤더)

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function json(data, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers });
}

export function ok(data, status = 200, extra = {}, headers = {}) {
  return json({ ok: true, ...extra, data }, { status, headers });
}

export function errorResponse(err) {
  if (err instanceof HttpError) {
    const headers = { ...(err.extra.headers || {}) };
    const body = { ok: false, error: { code: err.code, message: err.message } };
    if (err.extra.details !== undefined) body.error.details = err.extra.details;
    return json(body, { status: err.status, headers });
  }
  console.error('unhandled error:', err && err.stack ? err.stack : err);
  return json({ ok: false, error: { code: 'internal_error', message: '서버 내부 오류가 발생했습니다.' } }, { status: 500 });
}

export function withSecurity(response) {
  if (!response || !response.headers) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export const MAX_BODY_BYTES = 8 * 1024;

/** JSON 본문 읽기 (8KB 상한 → 413, 잘못된 JSON → 400) */
export async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > maxBytes) {
    throw new HttpError(413, 'payload_too_large', `요청 본문이 ${maxBytes}바이트 상한을 넘었습니다.`);
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new HttpError(413, 'payload_too_large', `요청 본문이 ${maxBytes}바이트 상한을 넘었습니다.`);
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'bad_request', 'JSON 객체 본문이 필요합니다.');
  }
}
