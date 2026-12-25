// levelup — REST 라우트 등록

import { createRouter } from '../router.js';
import { postUpsert, listItems, getItem, postEvent, patchStatus, getDigestToday, getDigestByDate, getHealth } from './items.js';
import { postSession, getSession, deleteSession } from './auth.js';
import { listAgents, createAgent, deleteAgent } from './agents.js';

export function buildRouter() {
  const r = createRouter();
  r.post('/api/v1/upsert', postUpsert);
  r.get('/api/v1/items', listItems);
  r.get('/api/v1/items/:id', getItem);
  r.post('/api/v1/items/:id/events', postEvent);
  r.patch('/api/v1/items/:id/status', patchStatus);
  r.get('/api/v1/digest', getDigestToday);
  r.get('/api/v1/digest/:date', getDigestByDate);
  r.post('/api/v1/auth/session', postSession);
  r.get('/api/v1/auth/session', getSession);
  r.delete('/api/v1/auth/session', deleteSession);
  r.get('/api/v1/agents', listAgents);
  r.post('/api/v1/agents', createAgent);
  r.delete('/api/v1/agents/:id', deleteAgent); // 기본 해지 · ?purge=1 해지된 토큰 삭제
  r.get('/api/v1/health', getHealth);
  return r;
}
