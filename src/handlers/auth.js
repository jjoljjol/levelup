// levelup — 사람 세션(패스코드 → HMAC 쿠키) 핸들러

import { HttpError, ok, readJson } from '../http.js';
import {
  hasHumanSession,
  signSession,
  SESSION_TTL_SECONDS,
  sessionCookieHeader,
  clearSessionCookieHeader,
  sha256Hex,
  timingSafeEqual,
  clientIp,
  checkLoginAllowed,
  recordLoginFailure,
  clearLoginFailures,
} from '../auth.js';

export async function postSession({ request, env }) {
  if (!env.HUMAN_PASSCODE) {
    throw new HttpError(503, 'not_configured', 'HUMAN_PASSCODE 시크릿이 설정되지 않았습니다.');
  }
  if (!env.SESSION_SECRET) {
    throw new HttpError(503, 'not_configured', 'SESSION_SECRET 시크릿이 설정되지 않았습니다.');
  }
  const body = await readJson(request);
  const ip = clientIp(request);
  checkLoginAllowed(ip, env);

  const passcode = typeof body.passcode === 'string' ? body.passcode : '';
  if (!passcode) throw new HttpError(400, 'validation_error', 'passcode 가 필요합니다.');

  const given = await sha256Hex(passcode);
  const want = await sha256Hex(env.HUMAN_PASSCODE);
  if (!timingSafeEqual(given, want)) {
    recordLoginFailure(ip);
    throw new HttpError(401, 'unauthorized', '패스코드가 올바르지 않습니다.');
  }
  clearLoginFailures(ip);

  const exp = Date.now() + SESSION_TTL_SECONDS * 1000;
  const token = await signSession(exp, env.SESSION_SECRET);
  return ok(
    { authenticated: true, expires_at: new Date(exp).toISOString() },
    200,
    {},
    { 'Set-Cookie': sessionCookieHeader(token, SESSION_TTL_SECONDS) }
  );
}

export async function deleteSession() {
  return ok({ authenticated: false }, 200, {}, { 'Set-Cookie': clearSessionCookieHeader() });
}

export async function getSession({ request, env }) {
  const data = await hasHumanSession(request, env);
  return ok({
    authenticated: !!data,
    expires_at: data ? new Date(data.exp).toISOString() : null,
  });
}
