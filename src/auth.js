// levelup — 인증: 에이전트 Bearer 토큰(SHA-256 해시만 저장) · 사람 세션(HMAC 쿠키) · 레이트리밋

import { HttpError } from './http.js';
import { first, run, nowIso } from './db.js';

const encoder = new TextEncoder();
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const SESSION_COOKIE = 'al_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30일

export function bytesToB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(str) {
  const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(input)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a, b) {
  const x = String(a);
  const y = String(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** al_ + 32자 base62 (CSPRNG, rejection sampling) */
export function generateAgentToken() {
  let out = '';
  const buf = new Uint8Array(48);
  while (out.length < 32) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= 248) continue; // 62 * 4 = 248 → 편향 제거
      out += B62[b % 62];
      if (out.length === 32) break;
    }
  }
  return `al_${out}`;
}

// ── 사람 세션: HMAC-SHA256 서명 쿠키 ────────────────────────────────────────
async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function signSession(expMs, secret) {
  const payload = bytesToB64url(encoder.encode(JSON.stringify({ sub: 'human', exp: expMs, v: 1 })));
  const key = await hmacKey(secret);
  const sig = bytesToB64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
  return `${payload}.${sig}`;
}

export async function verifySession(token, secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  try {
    const key = await hmacKey(secret);
    const expected = bytesToB64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
    if (!timingSafeEqual(sig, expected)) return null;
    const data = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload)));
    if (!data || data.sub !== 'human' || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookieHeader(token, maxAgeSeconds, { secure = true } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookieHeader({ secure = true } = {}) {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// ── 레이트리밋 (isolate 메모리) ─────────────────────────────────────────────
const rateBuckets = new Map(); // key → [timestamps(ms)]
const loginFailures = new Map(); // ip → [timestamps(ms)]
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

function pushWindow(map, key, now, windowMs) {
  const arr = (map.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  map.set(key, arr);
  return arr;
}

export function resetRateLimits() {
  rateBuckets.clear();
  loginFailures.clear();
}

export function checkAgentRate(agentId, env, now = Date.now()) {
  const limit = Number(env.RATE_LIMIT_PER_MIN || 60);
  const windowMs = 60 * 1000;
  const arr = pushWindow(rateBuckets, `agent:${agentId}`, now, windowMs);
  if (arr.length > limit) {
    const retry = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
    throw new HttpError(429, 'rate_limited', '요청이 너무 많습니다. 잠시 후 다시 시도하세요.', {
      headers: { 'Retry-After': String(retry) },
    });
  }
}

export function clientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'local'
  );
}

export function checkLoginAllowed(ip, env, now = Date.now()) {
  const limit = Number(env.LOGIN_FAIL_LIMIT_PER_MIN || 5);
  const arr = (loginFailures.get(ip) || []).filter((t) => now - t < 60 * 1000);
  loginFailures.set(ip, arr);
  if (arr.length >= limit) {
    const retry = Math.max(1, Math.ceil((60 * 1000 - (now - arr[0])) / 1000));
    throw new HttpError(429, 'rate_limited', '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.', {
      headers: { 'Retry-After': String(retry) },
    });
  }
}

export function recordLoginFailure(ip, now = Date.now()) {
  pushWindow(loginFailures, ip, now, 60 * 1000);
}

export function clearLoginFailures(ip) {
  loginFailures.delete(ip);
}

// ── 요청 인증 ────────────────────────────────────────────────────────────────
export function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/**
 * request 인증: 에이전트 Bearer 토큰 → D1 해시 조회 / 사람 세션 쿠키.
 * 반환: { kind: 'agent'|'human', id, agent? }
 */
export async function authenticate(request, env, { allowAgent = true, allowHuman = true, requireHuman = false } = {}) {
  const token = bearerToken(request);
  if (token) {
    if (!allowAgent && !requireHuman) throw new HttpError(403, 'forbidden', '에이전트 토큰으로는 접근할 수 없습니다.');
    if (requireHuman) throw new HttpError(403, 'forbidden', '사람 세션이 필요합니다.');
    const hash = await sha256Hex(token);
    const agent = await first(env.DB, 'SELECT * FROM agents WHERE token_hash = ? AND revoked_at IS NULL', hash);
    if (!agent) throw new HttpError(401, 'unauthorized', '에이전트 토큰이 올바르지 않거나 해지되었습니다.');
    checkAgentRate(agent.id, env);
    const now = Date.now();
    const last = agent.last_seen_at ? Date.parse(agent.last_seen_at) : 0;
    if (!last || now - last > LAST_SEEN_THROTTLE_MS) {
      await run(env.DB, 'UPDATE agents SET last_seen_at = ? WHERE id = ?', nowIso(), agent.id);
    }
    return { kind: 'agent', id: agent.id, agent };
  }

  const cookies = parseCookies(request.headers.get('Cookie') || '');
  const session = cookies[SESSION_COOKIE];
  if (session && env.SESSION_SECRET) {
    const data = await verifySession(session, env.SESSION_SECRET);
    if (data) {
      if (!allowHuman && !requireHuman) throw new HttpError(403, 'forbidden', '사람 세션으로는 접근할 수 없습니다.');
      return { kind: 'human', id: 'human' };
    }
  }
  if (requireHuman) throw new HttpError(401, 'unauthorized', '로그인이 필요합니다.');
  throw new HttpError(401, 'unauthorized', '인증이 필요합니다. (Bearer 토큰 또는 세션 쿠키)');
}

/** 사람 세션 존재 여부만 확인 (로그인 화면용) */
export async function hasHumanSession(request, env) {
  const cookies = parseCookies(request.headers.get('Cookie') || '');
  const session = cookies[SESSION_COOKIE];
  if (!session || !env.SESSION_SECRET) return null;
  return verifySession(session, env.SESSION_SECRET);
}
