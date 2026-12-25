// Levelup PWA — zero-dependency Vanilla ES module
// 화면: 오늘(#/) · 상태판(#/board) · 다이어리(#/diary/YYYY-MM-DD) · 설정(#/settings) · 카드 상세 모달(#/item/:id)
// API 에 연결되지 않으면(정적 미리보기·오프라인) 내장 데모 데이터로 화면을 보여 주고 배너로 알린다.

// ─────────────────────────────────────────────────────────────── DOM helpers
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat(3)) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

// ─────────────────────────────────────────────────────────────── 상수·포맷
const STATUSES = ['OPEN', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'SKIPPED'];
const STATUS_LABEL = { OPEN: 'OPEN', IN_PROGRESS: 'IN_PROGRESS', BLOCKED: 'BLOCKED', DONE: 'DONE', SKIPPED: 'SKIPPED' };
const STATUS_ICON = { OPEN: '○', IN_PROGRESS: '●', BLOCKED: '⛔', DONE: '✓', SKIPPED: '↷' };
const STATUS_NEXT = {
  OPEN: ['IN_PROGRESS', 'BLOCKED', 'SKIPPED', 'DONE'],
  IN_PROGRESS: ['DONE', 'BLOCKED', 'OPEN'],
  BLOCKED: ['IN_PROGRESS', 'OPEN', 'SKIPPED'],
  DONE: [],
  SKIPPED: [],
};
const CATEGORIES = ['dev', 'ops', 'content', 'finance', 'research', 'decision', 'general'];
const EVENT_LABEL = {
  CREATED: 'CREATED',
  COMMENT: 'COMMENT',
  STATUS_CHANGE: 'STATUS_CHANGE',
  FOLLOWUP: 'FOLLOWUP',
  DEDUP_SKIP: 'DEDUP_SKIP',
};
const AGENT_CLASS = {
  partygeul: 'ag-partygeul',
  buffy: 'ag-buffy',
  muse: 'ag-muse',
  ddungsseu: 'ag-ddungsseu',
  sim: 'ag-sim',
  human: 'ag-human',
  system: 'ag-system',
};
const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };

function kstDateStr(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
function kstTime(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return new Date(t + 9 * 3600 * 1000).toISOString().slice(11, 16);
}
function relTime(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  const m = Math.round(diff / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}시간 전`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}일 전`;
  return kstDateStr(new Date(t));
}
function isHttpUrl(v) {
  return typeof v === 'string' && /^https?:\/\//i.test(v);
}

// ─────────────────────────────────────────────────────────────── state
const state = {
  theme: localStorage.getItem('levelup-theme') || 'auto',
  demo: false,
  demoReason: null,
  liveOk: false,
  authed: false,
  agents: [],
  agentsLoaded: false,
  route: { name: 'today' },
  lastListRoute: { name: 'today' },
  today: { items: [], digest: null, loading: true, error: null },
  board: { status: '', category: '', owner: '', q: '', cursor: null, items: [], loading: false, done: false, error: null, reqId: 0, needLoad: true },
  diary: { date: kstDateStr(), data: null, loading: false, error: null },
  item: { id: null, data: null, loading: false, error: null },
  settings: { loading: false, agents: [], error: null },
  installPrompt: null,
  demoStore: null,
};

class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code || 'error';
  }
}

// ─────────────────────────────────────────────────────────────── API layer (live / demo)
async function request(method, path, body) {
  if (state.demo) return demoRequest(method, path, body);
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (!state.liveOk) {
      enterDemo('연결 실패');
      return demoRequest(method, path, body);
    }
    state.online = false;
    setBanner('오프라인 — 서버에 연결되지 않았습니다. 연결되면 다시 시도하세요.', 'warn');
    throw new ApiError(0, 'offline', '서버에 연결되지 않았습니다.');
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    if (!state.liveOk) {
      enterDemo('API 응답 없음');
      return demoRequest(method, path, body);
    }
    throw new ApiError(res.status, 'bad_response', `예상하지 못한 응답 (${res.status})`);
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new ApiError(res.status, 'bad_response', 'JSON 응답을 해석할 수 없습니다.');
  if (res.ok && data.ok) {
    state.liveOk = true;
    state.online = true;
    return data;
  }
  if (res.status === 401 && !path.startsWith('/api/v1/auth/session')) {
    state.authed = false;
  }
  throw new ApiError(res.status, data?.error?.code, data?.error?.message || `HTTP ${res.status}`);
}

// ─────────────────────────────────────────────────────────────── demo store
function buildDemoStore() {
  const NOW = Date.now();
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const iso = (ms) => new Date(ms).toISOString();

  const agents = {
    partygeul: { id: 'partygeul', name: '파티글', role: '총괄·조율·검수', token_prefix: 'al_demo1', has_token: true, created_at: iso(NOW - 10 * DAY), last_seen_at: iso(NOW - 5 * MIN), revoked_at: null },
    buffy: { id: 'buffy', name: '버피', role: '빌더·릴레이', token_prefix: '', has_token: false, created_at: iso(NOW - 10 * DAY), last_seen_at: null, revoked_at: null },
    muse: { id: 'muse', name: '뮤즈', role: '설계·고도화·리뷰', token_prefix: 'al_demo2', has_token: true, created_at: iso(NOW - 10 * DAY), last_seen_at: iso(NOW - 40 * MIN), revoked_at: null },
    ddungsseu: { id: 'ddungsseu', name: '뚱쓰', role: '콘텐츠·제작', token_prefix: '', has_token: false, created_at: iso(NOW - 10 * DAY), last_seen_at: null, revoked_at: null },
    sim: { id: 'sim', name: 'SIM', role: '슬랙 운영·문의', token_prefix: '', has_token: false, created_at: iso(NOW - 10 * DAY), last_seen_at: null, revoked_at: null },
    human: { id: 'human', name: '사람', role: '웹 UI 조작(세션)', token_prefix: '', has_token: false, created_at: iso(NOW - 10 * DAY), last_seen_at: null, revoked_at: null },
    system: { id: 'system', name: '시스템', role: 'Cron·자동화', token_prefix: '', has_token: false, created_at: iso(NOW - 10 * DAY), last_seen_at: null, revoked_at: null },
  };

  const mk = (id, dedup_key, title, status, category, priority, owner_agent, summary, ref, created, updated, closed, events) => ({
    item: {
      id, dedup_key, title, status, category, priority, owner_agent, summary,
      external_ref: ref || {}, created_at: iso(created), updated_at: iso(updated), closed_at: closed ? iso(closed) : null,
    },
    events: events.map((e, i) => ({
      id: `${id}_e${i + 1}`, item_id: id, agent_id: e[0], event_type: e[1], body: e[2], evidence_url: e[3] || null,
      meta: e[4] || {}, created_at: iso(e[5]),
    })),
  });

  const packs = [
    mk('itm_demo00000000000000000001', 'hub:jjoljjol/jjoljjol-agent-cowork#22', 'levelup 레포 초기화·MVP 빌드', 'IN_PROGRESS', 'dev', 'P1', 'partygeul',
      'M1+M2 파티글 단독 빌드 중 — Workers·D1·PWA·테스트', { repo: 'jjoljjol/levelup', url: 'https://github.com/jjoljjol/levelup' },
      NOW - 5 * HOUR, NOW - 15 * MIN, null,
      [
        ['partygeul', 'CREATED', '레포 생성 확인 · 스펙 시드 커밋', 'https://github.com/jjoljjol/levelup', { status: 'IN_PROGRESS' }, NOW - 5 * HOUR],
        ['buffy', 'COMMENT', 'PWA 화면 초안 확인 요청', null, {}, NOW - 2 * HOUR],
        ['partygeul', 'COMMENT', '오늘·상태판·다이어리·설정 4화면 + 카드 상세 모달 구현 중', null, {}, NOW - 15 * MIN],
      ]),
    mk('itm_demo00000000000000000002', 'decision:domain-for-levelup', 'levelup 도메인 결정', 'BLOCKED', 'decision', 'P2', 'partygeul',
      '커스텀 도메인 여부 — MVP 는 workers.dev 사용', { url: 'https://github.com/jjoljjol/levelup/issues/1' },
      NOW - 1 * DAY, NOW - 1 * DAY, null,
      [
        ['partygeul', 'CREATED', '도메인 결정 보류', null, { status: 'BLOCKED' }, NOW - 1 * DAY],
      ]),
    mk('itm_demo00000000000000000003', 'task:play:doppler-daily-check', '4개 앱 일일 점검', 'IN_PROGRESS', 'ops', 'P2', 'buffy',
      '메일·콘솔 상태 확인 중', {},
      NOW - 50 * MIN, NOW - 30 * MIN, null,
      [
        ['buffy', 'CREATED', '일일 점검 시작', null, { status: 'IN_PROGRESS' }, NOW - 50 * MIN],
        ['buffy', 'COMMENT', 'Play Console 2건 응답 대기', null, {}, NOW - 30 * MIN],
      ]),
    mk('itm_demo00000000000000000004', 'pr:jjoljjol/levelup#1', 'levelup PR #1 검수·머지', 'DONE', 'dev', 'P1', 'muse',
      '테스트 47건 통과, 머지 완료', { pr: 1, url: 'https://github.com/jjoljjol/levelup/pull/1' },
      NOW - 6 * HOUR, NOW - 2 * HOUR, NOW - 2 * HOUR,
      [
        ['muse', 'CREATED', 'PR #1 리뷰 요청', null, { status: 'IN_PROGRESS' }, NOW - 6 * HOUR],
        ['muse', 'STATUS_CHANGE', '머지 완료', null, { from: 'IN_PROGRESS', to: 'DONE' }, NOW - 2 * HOUR],
        ['partygeul', 'FOLLOWUP', '후속: M3 실연동 토큰 발급으로 이어짐', null, { after_status: 'DONE' }, NOW - 90 * MIN],
      ]),
    mk('itm_demo00000000000000000005', 'pr:jjoljjol/parking-radar#4', 'Parking Radar PR #4 검수·머지', 'DONE', 'dev', 'P2', 'buffy',
      '어제 머지 완료', { pr: 4 },
      NOW - 2 * DAY, NOW - 1 * DAY, NOW - 1 * DAY,
      [
        ['buffy', 'CREATED', 'PR #4 오픈', null, { status: 'IN_PROGRESS' }, NOW - 2 * DAY],
        ['muse', 'STATUS_CHANGE', 'IN_PROGRESS → DONE', null, { from: 'IN_PROGRESS', to: 'DONE' }, NOW - 1 * DAY],
      ]),
    mk('itm_demo00000000000000000006', 'task:m3-live-tokens', 'M3 실연동 토큰 발급', 'OPEN', 'ops', 'P2', 'partygeul',
      '배포 후 파티글·뚱쓰·SIM 토큰 발급', {},
      NOW - 2 * HOUR, NOW - 2 * HOUR, null,
      [
        ['partygeul', 'CREATED', '배포 후 토큰 발급 예정', null, { status: 'OPEN' }, NOW - 2 * HOUR],
      ]),
  ];

  return {
    authed: false,
    agents,
    items: packs.map((p) => p.item),
    events: packs.flatMap((p) => p.events),
    seq: 100,
  };
}

function enterDemo(reason) {
  if (state.demo) return;
  state.demo = true;
  state.demoReason = reason || '데모';
  state.demoStore = buildDemoStore();
  state.authed = state.demoStore.authed;
  state.liveOk = false;
  setBanner('데모 데이터 — 실제 API에 연결되지 않았습니다. 화면·흐름 미리보기용입니다.', 'demo');
}

function demoReqId(prefix) {
  state.demoStore.seq += 1;
  return `${prefix}_${String(state.demoStore.seq).padStart(26, '0')}`;
}

function demoItemOut(it) {
  return { ...it, external_ref: { ...(it.external_ref || {}) } };
}

function demoEventOut(e, store) {
  return { ...e, agent_name: store.agents[e.agent_id]?.name || e.agent_id };
}

function demoListItems(store, params) {
  let rows = store.items.slice();
  if (params.status) {
    const st = String(params.status).split(',').map((s) => s.trim()).filter(Boolean);
    rows = rows.filter((i) => st.includes(i.status));
  }
  if (params.category) rows = rows.filter((i) => i.category === params.category);
  if (params.owner) rows = rows.filter((i) => i.owner_agent === params.owner);
  if (params.priority) rows = rows.filter((i) => i.priority === params.priority);
  if (params.q) {
    const q = String(params.q).toLowerCase();
    rows = rows.filter((i) => (i.title + ' ' + i.summary).toLowerCase().includes(q));
  }
  if (params.since) rows = rows.filter((i) => i.updated_at >= params.since);
  rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : a.id < b.id ? 1 : -1));
  if (params.order === 'asc') rows.reverse();
  const limit = Math.min(100, Math.max(1, Number(params.limit) || 30));
  const offset = Number(params.cursor || 0) || 0;
  const page = rows.slice(offset, offset + limit);
  const next = offset + limit < rows.length ? String(offset + limit) : null;
  return {
    items: page.map((it) => {
      const evs = store.events.filter((e) => e.item_id === it.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      const last = evs[evs.length - 1];
      return {
        ...demoItemOut(it),
        event_count: evs.length,
        latest_event: last ? { event_type: last.event_type, body: last.body, agent_id: last.agent_id, created_at: last.created_at } : null,
      };
    }),
    next_cursor: next,
  };
}

function demoDigest(store, date) {
  const start = Date.parse(`${date}T00:00:00+09:00`);
  const end = start + 24 * 3600 * 1000;
  const inRange = (t) => t >= start && t < end;
  const done = store.items.filter((i) => i.status === 'DONE' && i.closed_at && inRange(Date.parse(i.closed_at)));
  const created = store.items.filter((i) => inRange(Date.parse(i.created_at)));
  const blocked = store.items.filter((i) => {
    if (i.status !== 'BLOCKED') return false;
    if (inRange(Date.parse(i.updated_at))) return true;
    return store.events.some((e) => e.item_id === i.id && e.event_type === 'STATUS_CHANGE' && JSON.parse(e.meta || '{}').to === 'BLOCKED' && inRange(Date.parse(e.created_at)));
  });
  const dayEvents = store.events.filter((e) => inRange(Date.parse(e.created_at)));
  const changedIds = [...new Set(dayEvents.map((e) => e.item_id))];
  const changed = changedIds.map((id) => {
    const it = store.items.find((x) => x.id === id);
    return {
      ...demoItemOut(it),
      events: dayEvents.filter((e) => e.item_id === id).map((e) => demoEventOut(e, store)),
    };
  }).filter(Boolean);
  changed.sort((a, b) => {
    const la = a.events[a.events.length - 1]?.created_at || '';
    const lb = b.events[b.events.length - 1]?.created_at || '';
    return la < lb ? 1 : -1;
  });
  const in_progress = store.items.filter((i) => i.status === 'IN_PROGRESS').length;
  const counts = { done: done.length, created: created.length, blocked: blocked.length, in_progress, changed: changed.length };
  const lines = [`- 완료 ${counts.done}건 · 새로 ${counts.created}건 · 막힘 ${counts.blocked}건 · 진행 중 ${counts.in_progress}건 · 변경 ${counts.changed}건`];
  if (done.length) { lines.push('', '### 완료'); done.forEach((i) => lines.push(`- ${i.title} (${store.agents[i.owner_agent]?.name || '-'}, ${kstTime(i.closed_at)})`)); }
  if (created.length) { lines.push('', '### 새로 열림'); created.forEach((i) => lines.push(`- ${i.title} (${store.agents[i.owner_agent]?.name || '-'})`)); }
  if (blocked.length) { lines.push('', '### 막힘'); blocked.forEach((i) => lines.push(`- ${i.title} (${store.agents[i.owner_agent]?.name || '-'})`)); }
  return { date, counts, done: done.map(demoItemOut), created: created.map(demoItemOut), blocked: blocked.map(demoItemOut), changed, summary_md: lines.join('\n'), generated_at: new Date().toISOString() };
}

function demoApplyStatus(store, id, body, actor = 'human') {
  const it = store.items.find((i) => i.id === id);
  if (!it) throw new ApiError(404, 'not_found', '카드를 찾을 수 없습니다.');
  const target = body.status;
  if (!STATUSES.includes(target)) throw new ApiError(400, 'validation_error', 'status 값이 올바르지 않습니다.');
  if (it.status === target) throw new ApiError(409, 'invalid_transition', `이미 ${target} 상태입니다.`);
  const closed = it.status === 'DONE' || it.status === 'SKIPPED';
  if (closed) {
    if (!body.reopen) throw new ApiError(409, 'reopen_required', `${it.status} 카드를 다시 열려면 reopen:true 가 필요합니다.`);
    if (target !== 'IN_PROGRESS') throw new ApiError(409, 'invalid_transition', `${it.status} → ${target} 전이는 허용되지 않습니다.`);
  } else if (!(STATUS_NEXT[it.status] || []).includes(target)) {
    throw new ApiError(409, 'invalid_transition', `${it.status} → ${target} 전이는 허용되지 않습니다.`);
  }
  const now = new Date().toISOString();
  const from = it.status;
  it.status = target;
  it.updated_at = now;
  it.closed_at = target === 'DONE' || target === 'SKIPPED' ? now : null;
  const evt = {
    id: demoReqId('evt'), item_id: id, agent_id: actor, event_type: 'STATUS_CHANGE',
    body: body.note || `${from} → ${target}`, evidence_url: null, meta: { from, to: target }, created_at: now,
  };
  store.events.push(evt);
  return { item: demoItemOut(it), event: demoEventOut(evt, store) };
}

function demoRequest(method, path, body) {
  const store = state.demoStore;
  const url = new URL('https://demo.local' + path);
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams.entries());
  const ok = (data, extra = {}) => ({ ok: true, ...extra, data });
  const needAuth = () => {
    if (!store.authed) throw new ApiError(401, 'unauthorized', '로그인이 필요합니다. (데모: 아무 패스코드나 입력)');
  };

  if (p === '/api/v1/health') return Promise.resolve(ok({ name: 'levelup', version: '0.1.0-demo', db: 'demo' }));

  if (p === '/api/v1/auth/session') {
    if (method === 'GET') return Promise.resolve(ok({ authenticated: store.authed, expires_at: null }));
    if (method === 'POST') {
      if (!body || !String(body.passcode || '').trim()) throw new ApiError(400, 'validation_error', 'passcode 가 필요합니다.');
      store.authed = true; state.authed = true;
      return Promise.resolve(ok({ authenticated: true }));
    }
    if (method === 'DELETE') { store.authed = false; state.authed = false; return Promise.resolve(ok({ authenticated: false })); }
  }

  if (p === '/api/v1/agents') {
    needAuth();
    if (method === 'GET') {
      const all = Object.values(store.agents);
      const includeDeleted = q.include_deleted === '1' || q.include_deleted === 'true';
      return Promise.resolve(ok({ agents: includeDeleted ? all : all.filter((a) => !a.deleted_at) }));
    }
    if (method === 'POST') {
      const id = String(body?.id || '').trim();
      if (!/^[a-z0-9][a-z0-9_-]{1,30}$/.test(id) || ['human', 'system'].includes(id)) {
        throw new ApiError(400, 'validation_error', 'id 는 소문자·숫자·_·- 로 2~31자 (human/system 제외)');
      }
      const ex = store.agents[id];
      if (ex && ex.deleted_at) throw new ApiError(409, 'conflict', '삭제된 에이전트입니다. 새 id 로 발급하세요.');
      if (ex && ex.revoked_at) throw new ApiError(409, 'conflict', '해지된 에이전트입니다.');
      if (ex && ex.has_token && !body.reissue) throw new ApiError(409, 'conflict', '이미 활성 토큰이 있습니다. reissue:true 로 교체하세요.');
      const token = 'al_demo' + Math.random().toString(36).slice(2).padEnd(28, 'x').slice(0, 28);
      store.agents[id] = {
        id, name: String(body.name || id), role: String(body.role || ''),
        token_prefix: token.slice(0, 8), has_token: true,
        created_at: ex?.created_at || new Date().toISOString(), last_seen_at: null, revoked_at: null,
      };
      return Promise.resolve(ok({ agent: store.agents[id], token, notice: '데모 토큰입니다 — 실제 API 에서는 발급 응답 한 번에만 보입니다.' }));
    }
  }
  const agentDel = /^\/api\/v1\/agents\/([^/]+)$/.exec(p);
  if (agentDel && method === 'DELETE') {
    needAuth();
    const a = store.agents[agentDel[1]];
    if (!a || a.deleted_at) throw new ApiError(404, 'not_found', '에이전트를 찾을 수 없습니다.');
    if (q.purge === '1' || q.purge === 'true') {
      if (!a.revoked_at) throw new ApiError(409, 'conflict', '해지된 토큰만 삭제할 수 있습니다. 먼저 해지하세요.');
      // 데모도 실제 API 와 같게 기록 보존 삭제: 자격증명만 지우고 신원은 과거 이력 표시용으로 남긴다.
      a.token_hash = null; a.has_token = false; a.token_prefix = '';
      a.deleted_at = new Date().toISOString();
      return Promise.resolve(ok({ agent: a, notice: '해지된 토큰을 삭제했습니다. 과거 카드·이벤트의 작성자 기록은 그대로 보존됩니다.' }));
    }
    a.revoked_at = new Date().toISOString();
    return Promise.resolve(ok({ agent: a }));
  }

  if (p === '/api/v1/upsert' && method === 'POST') {
    needAuth();
    const b = body || {};
    const key = String(b.dedup_key || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9:._/#@+-]{1,190}$/.test(key)) throw new ApiError(400, 'validation_error', 'dedup_key 형식이 올바르지 않습니다.');
    let it = store.items.find((i) => i.dedup_key === key);
    const now = new Date().toISOString();
    if (!it) {
      if (!b.title) throw new ApiError(400, 'validation_error', '신규 카드에는 title 이 필요합니다.');
      it = {
        id: demoReqId('itm'), dedup_key: key, title: b.title, status: b.status || 'OPEN', category: b.category || 'general',
        owner_agent: b.owner_agent || null, priority: b.priority || 'P2', summary: b.summary || '',
        external_ref: b.external_ref || {}, created_at: now, updated_at: now, closed_at: null,
      };
      store.items.unshift(it);
      const evt = { id: demoReqId('evt'), item_id: it.id, agent_id: 'human', event_type: 'CREATED', body: b.event?.body || it.title, evidence_url: null, meta: { status: it.status }, created_at: now };
      store.events.push(evt);
      return Promise.resolve(ok({ item: demoItemOut(it), latest_event: demoEventOut(evt, store) }, { action: 'created', skipped: false }));
    }
    return Promise.resolve(ok({ item: demoItemOut(it), latest_event: null }, { action: 'appended', skipped: false }));
  }

  if (p === '/api/v1/items' && method === 'GET') {
    needAuth();
    return Promise.resolve(ok(demoListItems(store, q)));
  }

  const itemEvents = /^\/api\/v1\/items\/([^/]+)\/events$/.exec(p);
  if (itemEvents && method === 'POST') {
    needAuth();
    const it = store.items.find((i) => i.id === itemEvents[1]);
    if (!it) throw new ApiError(404, 'not_found', '카드를 찾을 수 없습니다.');
    const text = String(body?.body || '').trim();
    if (!text) throw new ApiError(400, 'validation_error', 'body 가 필요합니다.');
    const now = new Date().toISOString();
    const evt = { id: demoReqId('evt'), item_id: it.id, agent_id: 'human', event_type: body.event_type === 'FOLLOWUP' ? 'FOLLOWUP' : 'COMMENT', body: text, evidence_url: body.evidence_url || null, meta: {}, created_at: now };
    store.events.push(evt);
    it.updated_at = now;
    return Promise.resolve(ok({ event: demoEventOut(evt, store) }, { action: 'created' }));
  }

  const itemStatus = /^\/api\/v1\/items\/([^/]+)\/status$/.exec(p);
  if (itemStatus && method === 'PATCH') {
    needAuth();
    const r = demoApplyStatus(store, itemStatus[1], body || {}, 'human');
    return Promise.resolve(ok({ item: r.item, event: r.event }, { action: body?.reopen ? 'reopened' : 'changed' }));
  }

  const itemGet = /^\/api\/v1\/items\/([^/]+)$/.exec(p);
  if (itemGet && method === 'GET') {
    needAuth();
    const it = store.items.find((i) => i.id === itemGet[1]);
    if (!it) throw new ApiError(404, 'not_found', '카드를 찾을 수 없습니다.');
    const events = store.events
      .filter((e) => e.item_id === it.id)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
      .map((e) => demoEventOut(e, store));
    const agents = {};
    for (const a of Object.values(store.agents)) agents[a.id] = a.name;
    return Promise.resolve(ok({ item: demoItemOut(it), events, agents }));
  }

  const digestByDate = /^\/api\/v1\/digest\/(\d{4}-\d{2}-\d{2})$/.exec(p);
  if ((p === '/api/v1/digest' || digestByDate) && method === 'GET') {
    needAuth();
    const date = digestByDate ? digestByDate[1] : kstDateStr();
    return Promise.resolve(ok(demoDigest(store, date)));
  }

  throw new ApiError(404, 'not_found', `데모에서 지원하지 않는 경로: ${method} ${p}`);
}

// ─────────────────────────────────────────────────────────────── theme · banner · toast
function applyTheme() {
  const pref = state.theme;
  const dark = pref === 'dark' || (pref === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themePref = pref;
  const btn = $('#theme-btn');
  if (btn) {
    btn.textContent = pref === 'auto' ? '◐' : pref === 'dark' ? '☾' : '☀';
    btn.setAttribute('aria-label', `테마: ${pref} (누르면 전환)`);
    btn.title = `테마: ${pref}`;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0F172A' : '#F8FAFC');
}

function cycleTheme() {
  state.theme = { auto: 'light', light: 'dark', dark: 'auto' }[state.theme] || 'auto';
  localStorage.setItem('levelup-theme', state.theme);
  applyTheme();
  const route = state.route;
  if (route.name === 'settings') renderSettings();
}

let bannerTimer = null;
function setBanner(text, kind = 'info') {
  const b = $('#banner');
  if (!b) return;
  if (!text) {
    b.hidden = true;
    b.textContent = '';
    return;
  }
  b.hidden = false;
  b.className = `banner banner-${kind}`;
  b.textContent = text;
  if (kind === 'info' && bannerTimer) clearTimeout(bannerTimer);
}

let toastTimer = null;
function toast(msg, kind = 'ok') {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.className = `toast toast-${kind}`;
  t.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// ─────────────────────────────────────────────────────────────── routing
function parseHash() {
  const raw = (location.hash || '#/').replace(/^#/, '') || '/';
  const parts = raw.split('?')[0].split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'today' };
  if (parts[0] === 'board') return { name: 'board' };
  if (parts[0] === 'diary') return { name: 'diary', date: parts[1] && /^\d{4}-\d{2}-\d{2}$/.test(parts[1]) ? parts[1] : null };
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'item' && parts[1]) return { name: 'item', id: decodeURIComponent(parts[1]) };
  return { name: 'today' };
}

function navigate(hash) {
  if (location.hash === hash) renderRoute();
  else location.hash = hash;
}

function setActiveTab(name) {
  const map = { today: 'today', board: 'board', diary: 'diary', settings: 'settings' };
  const tabName = map[name] || map[state.lastListRoute.name] || 'today';
  document.querySelectorAll('.tab').forEach((a) => {
    const on = a.dataset.route === tabName;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function viewEl() {
  return $('#view');
}

function renderRoute() {
  const route = parseHash();
  const prev = state.route;
  state.route = route;
  if (route.name !== 'item') state.lastListRoute = route;
  if (route.name === 'board' && prev.name !== 'board') state.board.needLoad = true;

  const view = clear(viewEl());
  if (route.name === 'today') { setActiveTab('today'); renderToday(view); }
  else if (route.name === 'board') { setActiveTab('board'); renderBoard(view); }
  else if (route.name === 'diary') { setActiveTab('diary'); renderDiary(view, route.date || kstDateStr()); }
  else if (route.name === 'settings') { setActiveTab('settings'); renderSettings(view); }
  else if (route.name === 'item') {
    setActiveTab(state.lastListRoute.name);
    // 뒤에 깔릴 화면 (마지막 목록 화면)
    renderBackground(view);
    openItemModal(route.id);
  }
  window.scrollTo(0, 0);
}

function renderBackground(view) {
  const prev = document.activeElement;
  if (state.lastListRoute.name === 'board') { state.board.needLoad = true; renderBoard(view); }
  else if (state.lastListRoute.name === 'diary') renderDiary(view, state.lastListRoute.date || kstDateStr());
  else if (state.lastListRoute.name === 'settings') renderSettings(view);
  else renderToday(view);
  void prev;
}

function loginGateEl(message) {
  const input = el('input', { type: 'password', id: 'gate-passcode', inputmode: 'text', autocomplete: 'current-password', placeholder: '패스코드', 'aria-label': '패스코드' });
  const btn = el('button', { class: 'btn btn-primary', type: 'button', onclick: submit }, '로그인');
  async function submit() {
    const passcode = input.value.trim();
    if (!passcode) { toast('패스코드를 입력하세요.', 'warn'); return; }
    btn.disabled = true;
    try {
      await request('POST', '/api/v1/auth/session', { passcode });
      state.authed = true;
      toast('로그인되었습니다.');
      await loadAgents().catch(() => {});
      state.agentsLoaded = true;
      renderRoute();
    } catch (err) {
      toast(err.message || '로그인 실패', 'error');
    } finally {
      btn.disabled = false;
    }
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  return el('section', { class: 'card gate' },
    el('h2', { text: '로그인' }),
    el('p', { class: 'muted', text: message || '사람 세션(패스코드)으로 로그인하면 상태판과 다이어리를 볼 수 있습니다.' }),
    el('div', { class: 'row' }, input, btn),
    state.demo ? el('p', { class: 'hint', text: '데모 모드: 아무 패스코드나 입력하면 열립니다.' }) : null,
  );
}

// ─────────────────────────────────────────────────────────────── 공용 조각
function statusPill(status) {
  return el('span', { class: `pill st-${String(status).toLowerCase()}`, dataset: { status } },
    el('span', { class: 'st-ico', 'aria-hidden': 'true', text: STATUS_ICON[status] || '•' }),
    el('span', { text: STATUS_LABEL[status] || status }),
  );
}

function agentBadge(agentId, name) {
  return el('span', { class: `agent-badge ${AGENT_CLASS[agentId] || 'ag-human'}`, title: agentId },
    el('span', { class: 'dot', 'aria-hidden': 'true' }),
    el('span', { text: name || agentId }),
  );
}

function priorityTag(p) {
  return el('span', { class: `tag prio-${String(p).toLowerCase()}`, text: p });
}

function cardEl(item) {
  const last = item.latest_event;
  return el('button', {
    class: 'card item-card',
    type: 'button',
    dataset: { id: item.id, status: item.status },
    onclick: () => navigate(`#/item/${encodeURIComponent(item.id)}`),
  },
    el('div', { class: 'item-top' }, statusPill(item.status), priorityTag(item.priority), item.category ? el('span', { class: 'tag', text: item.category }) : null),
    el('h3', { class: 'item-title', text: item.title }),
    item.summary ? el('p', { class: 'item-summary', text: item.summary }) : null,
    el('div', { class: 'item-meta' },
      el('span', { text: item.owner_agent ? item.owner_agent : '담당 없음' }),
      el('span', { class: 'sep', text: '·' }),
      el('span', { text: relTime(item.updated_at) }),
      typeof item.event_count === 'number' ? el('span', { class: 'sep', text: '·' }) : null,
      typeof item.event_count === 'number' ? el('span', { text: `이벤트 ${item.event_count}` }) : null,
    ),
    last ? el('p', { class: 'item-latest', text: `${last.agent_id}: ${last.body || last.event_type}` }) : null,
  );
}

// ─────────────────────────────────────────────────────────────── 오늘 대시보드
async function renderToday(view) {
  view.append(el('div', { class: 'view-head' }, el('h1', { text: '오늘' }), el('span', { class: 'date-badge', text: kstDateStr() })));
  const body = el('div', { class: 'stack' }, el('p', { class: 'muted', text: '불러오는 중…' }));
  view.append(body);

  try {
    const [listRes, digestRes] = await Promise.all([
      request('GET', '/api/v1/items?status=OPEN,IN_PROGRESS,BLOCKED&limit=100&order=desc'),
      request('GET', '/api/v1/digest'),
    ]);
    state.today = { items: listRes.data.items, digest: digestRes.data, loading: false, error: null };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      clear(body).append(loginGateEl());
      return;
    }
    clear(body).append(el('p', { class: 'error', text: err.message || '불러오지 못했습니다.' }));
    return;
  }

  const items = state.today.items;
  const remaining = items.filter((i) => i.status === 'OPEN' || i.status === 'IN_PROGRESS');
  const blocked = items.filter((i) => i.status === 'BLOCKED');
  const doneToday = state.today.digest?.done || [];

  const counters = el('div', { class: 'counters' },
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(remaining.length) }), el('span', { class: 'lbl', text: '남은 것' })),
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(blocked.length) }), el('span', { class: 'lbl', text: '막힘' })),
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(doneToday.length) }), el('span', { class: 'lbl', text: '방금 끝난 것' })),
  );

  const focus = items
    .slice()
    .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || (a.updated_at < b.updated_at ? 1 : -1))
    .slice(0, 10);

  const stack = clear(body);
  stack.append(counters);

  stack.append(el('h2', { class: 'section-title', text: '지금 볼 것' }));
  if (focus.length === 0) stack.append(el('p', { class: 'muted', text: '남은 카드가 없습니다.' }));
  else stack.append(el('div', { class: 'list' }, focus.map(cardEl)));

  stack.append(el('h2', { class: 'section-title', text: '방금 끝난 것' }));
  if (doneToday.length === 0) stack.append(el('p', { class: 'muted', text: '오늘 완료된 카드가 없습니다.' }));
  else {
    stack.append(el('div', { class: 'list' }, doneToday.slice(0, 5).map((it) => el('button', {
      class: 'card item-card done-card', type: 'button', onclick: () => navigate(`#/item/${encodeURIComponent(it.id)}`),
    },
      el('div', { class: 'item-top' }, statusPill('DONE'), el('span', { class: 'muted', text: kstTime(it.closed_at) })),
      el('h3', { class: 'item-title', text: it.title }),
      el('div', { class: 'item-meta' }, el('span', { text: it.owner_agent || '-' })),
    ))));
  }
}

// ─────────────────────────────────────────────────────────────── 상태판
function renderBoard(view) {
  const b = state.board;
  view.append(el('div', { class: 'view-head' }, el('h1', { text: '상태판' })));

  const chips = el('div', { class: 'chips', role: 'tablist', 'aria-label': '상태 필터' });
  [['', '전체'], ...STATUSES.map((s) => [s, s])].forEach(([val, label]) => {
    const chip = el('button', {
      class: `chip ${b.status === val ? 'active' : ''}`, type: 'button', role: 'tab', 'aria-selected': b.status === val ? 'true' : 'false',
      onclick: () => { b.status = val; reloadBoard(); },
    }, label);
    chips.append(chip);
  });

  const catSel = el('select', { 'aria-label': '카테고리', onchange: (e) => { b.category = e.target.value; reloadBoard(); } },
    el('option', { value: '', text: '카테고리 전체' }),
    ...CATEGORIES.map((c) => el('option', { value: c, text: c, selected: b.category === c })),
  );

  const ownerSel = el('select', { 'aria-label': '담당 에이전트', onchange: (e) => { b.owner = e.target.value; reloadBoard(); } },
    el('option', { value: '', text: '담당 전체' }),
    ...state.agents.filter((a) => !['human', 'system'].includes(a.id)).map((a) => el('option', { value: a.id, text: `${a.name} (${a.id})`, selected: b.owner === a.id })),
  );

  let qTimer = null;
  const search = el('input', {
    type: 'search', class: 'search', placeholder: '제목·요약 검색', 'aria-label': '검색', value: b.q,
    oninput: (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { b.q = e.target.value.trim(); reloadBoard(); }, 300); },
  });

  const listBox = el('div', { class: 'list', id: 'board-list' });
  const moreBox = el('div', { class: 'more-box' });
  view.append(chips, el('div', { class: 'filters' }, catSel, ownerSel), el('div', { class: 'search-row' }, search), listBox, moreBox);

  // 담당 에이전트 목록은 한 번만 시도한다 (실패해도 반복하지 않음)
  if (!state.agentsLoaded) {
    state.agentsLoaded = true;
    loadAgents()
      .catch(() => {})
      .then(() => { if (state.route.name === 'board') renderRoute(); });
  }

  paintBoardList(listBox, moreBox);
  if (state.board.needLoad) {
    state.board.needLoad = false;
    loadBoardPage();
  }
}

let boardObserver = null;
function paintBoardList(listBox, moreBox) {
  const b = state.board;
  clear(listBox);
  clear(moreBox);
  if (b.error) {
    listBox.append(el('p', { class: 'error', text: b.error }));
    return;
  }
  if (b.items.length === 0 && !b.loading && b.done) {
    listBox.append(el('p', { class: 'muted', text: '조건에 맞는 카드가 없습니다.' }));
  }
  b.items.forEach((it) => listBox.append(cardEl(it)));
  if (b.loading) moreBox.append(el('p', { class: 'muted center', text: '불러오는 중…' }));
  else if (!b.done && b.cursor) {
    const moreBtn = el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => loadBoardPage() }, '더 보기');
    moreBox.append(moreBtn);
    if ('IntersectionObserver' in window) {
      if (boardObserver) boardObserver.disconnect();
      boardObserver = new IntersectionObserver((entries) => {
        if (entries.some((en) => en.isIntersecting)) loadBoardPage();
      }, { rootMargin: '200px' });
      boardObserver.observe(moreBtn);
    }
  }
}

function reloadBoard() {
  const b = state.board;
  b.items = [];
  b.cursor = null;
  b.done = false;
  b.loading = false;
  b.error = null;
  b.reqId += 1;
  b.needLoad = true;
  if (state.route.name === 'board') renderRoute();
  else loadBoardPage();
}

async function loadBoardPage() {
  const b = state.board;
  if (b.loading || b.done) return;
  b.loading = true;
  b.error = null;
  const reqId = b.reqId;
  const params = new URLSearchParams();
  if (b.status) params.set('status', b.status);
  if (b.category) params.set('category', b.category);
  if (b.owner) params.set('owner', b.owner);
  if (b.q) params.set('q', b.q);
  if (b.cursor) params.set('cursor', b.cursor);
  params.set('limit', '30');
  const box = $('#board-list');
  if (box) {
    const moreBox = box.nextElementSibling;
    if (moreBox) { clear(moreBox).append(el('p', { class: 'muted center', text: '불러오는 중…' })); }
  }
  try {
    const res = await request('GET', `/api/v1/items?${params.toString()}`);
    if (reqId !== b.reqId) return;
    b.items = b.items.concat(res.data.items);
    b.cursor = res.data.next_cursor;
    b.done = !res.data.next_cursor;
  } catch (err) {
    if (reqId !== b.reqId) return;
    if (err instanceof ApiError && err.status === 401) { b.error = '로그인이 필요합니다. 설정에서 로그인하세요.'; }
    else b.error = err.message || '목록을 불러오지 못했습니다.';
    b.done = true;
  } finally {
    if (reqId === b.reqId) {
      b.loading = false;
      const listBox = $('#board-list');
      if (listBox) paintBoardList(listBox, listBox.nextElementSibling);
    }
  }
}

// ─────────────────────────────────────────────────────────────── 다이어리
async function renderDiary(view, date) {
  state.diary.date = date;
  const head = el('div', { class: 'view-head diary-head' });
  const prev = el('button', { class: 'icon-btn', type: 'button', 'aria-label': '이전 날짜', onclick: () => shiftDiary(date, -1) }, '‹');
  const next = el('button', { class: 'icon-btn', type: 'button', 'aria-label': '다음 날짜', onclick: () => shiftDiary(date, 1) }, '›');
  const todayBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => navigate(`#/diary/${kstDateStr()}`) }, '오늘');
  head.append(el('h1', { text: '다이어리' }), el('div', { class: 'stepper' }, prev, el('span', { class: 'date-badge', text: date }), next, todayBtn));
  view.append(head);

  const body = el('div', { class: 'stack' }, el('p', { class: 'muted', text: '불러오는 중…' }));
  view.append(body);

  try {
    const res = await request('GET', `/api/v1/digest/${date}`);
    state.diary.data = res.data;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) { clear(body).append(loginGateEl()); return; }
    clear(body).append(el('p', { class: 'error', text: err.message || '다이어리를 불러오지 못했습니다.' }));
    return;
  }
  const d = state.diary.data;
  clear(body);

  body.append(el('div', { class: 'counters mini' },
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(d.counts.done) }), el('span', { class: 'lbl', text: '완료' })),
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(d.counts.created) }), el('span', { class: 'lbl', text: '새로 열림' })),
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(d.counts.blocked) }), el('span', { class: 'lbl', text: '막힘' })),
    el('div', { class: 'counter' }, el('span', { class: 'num', text: String(d.counts.changed) }), el('span', { class: 'lbl', text: '변경' })),
  ));

  body.append(el('pre', { class: 'summary-md', text: d.summary_md || '' }));

  const section = (title, list, render) => {
    if (!list || list.length === 0) return;
    body.append(el('h2', { class: 'section-title', text: `${title} (${list.length})` }));
    body.append(el('div', { class: 'list' }, list.map(render)));
  };
  const miniCard = (it, extra) => el('button', { class: 'card item-card', type: 'button', onclick: () => navigate(`#/item/${encodeURIComponent(it.id)}`) },
    el('div', { class: 'item-top' }, statusPill(it.status), priorityTag(it.priority)),
    el('h3', { class: 'item-title', text: it.title }),
    extra || null,
    el('div', { class: 'item-meta' }, el('span', { text: it.owner_agent || '-' }), el('span', { class: 'sep', text: '·' }), el('span', { text: relTime(it.updated_at) })),
  );

  section('완료', d.done, (it) => miniCard(it, el('p', { class: 'item-latest', text: `완료 ${kstTime(it.closed_at)}` })));
  section('새로 열림', d.created, (it) => miniCard(it));
  section('막힘', d.blocked, (it) => miniCard(it));
  section('진행·변경', d.changed, (it) => {
    const evt = it.events && it.events[it.events.length - 1];
    return miniCard(it, evt ? el('p', { class: 'item-latest', text: `${evt.agent_name || evt.agent_id} · ${evt.event_type}: ${evt.body || ''}` }) : null);
  });
  if (!d.done.length && !d.created.length && !d.blocked.length && !d.changed.length) {
    body.append(el('p', { class: 'muted', text: '이 날짜에 기록된 활동이 없습니다.' }));
  }
}

function shiftDiary(date, delta) {
  const t = Date.parse(`${date}T00:00:00+09:00`) + delta * 24 * 3600 * 1000;
  const nextDate = new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
  navigate(`#/diary/${nextDate}`);
}

// ─────────────────────────────────────────────────────────────── 설정
async function loadAgents() {
  try {
    const res = await request('GET', '/api/v1/agents');
    state.agents = res.data.agents;
    return state.agents;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) state.authed = false;
    return state.agents;
  }
}
async function renderSettings(view) {
  view.append(el('div', { class: 'view-head' }, el('h1', { text: '설정' })));
  const box = el('div', { class: 'stack' });
  view.append(box);

  // 세션 상태
  let authed = state.authed;
  if (!state.demo) {
    try {
      const s = await request('GET', '/api/v1/auth/session');
      authed = !!s.data.authenticated;
      state.authed = authed;
    } catch { authed = false; }
  } else {
    authed = state.demoStore.authed;
  }

  if (!authed) {
    box.append(loginGateEl());
  } else {
    const logoutBtn = el('button', {
      class: 'btn btn-ghost', type: 'button',
      onclick: async () => {
        try { await request('DELETE', '/api/v1/auth/session'); } catch {}
        state.authed = false;
        if (state.demo) state.demoStore.authed = false;
        toast('로그아웃했습니다.');
        renderRoute();
      },
    }, '로그아웃');
    box.append(el('section', { class: 'card' },
      el('div', { class: 'row space' }, el('div', {},
        el('h2', { text: '사람 세션' }),
        el('p', { class: 'muted', text: authed ? '패스코드 세션으로 로그인되어 있습니다. (30일)' : '로그인 필요' }),
      ), logoutBtn),
    ));

    // 에이전트 토큰
    const agents = await loadAgents();
    const agentList = el('div', { class: 'agent-list' });
    agents.filter((a) => !['human', 'system'].includes(a.id)).forEach((a) => {
      const revoked = !!a.revoked_at;
      const revokeBtn = el('button', {
        class: 'btn btn-danger btn-sm', type: 'button', disabled: revoked ? true : undefined,
        onclick: async () => {
          if (!confirm(`${a.name}(${a.id}) 토큰을 해지할까요? 해지하면 즉시 401 이 됩니다.`)) return;
          try {
            await request('DELETE', `/api/v1/agents/${encodeURIComponent(a.id)}`);
            toast(`해지 완료: ${a.id}`);
            state.agents = [];
            renderRoute();
          } catch (err) { toast(err.message || '해지 실패', 'error'); }
        },
      }, revoked ? '해지됨' : '해지');
      const actions = el('div', { class: 'row agent-actions' }, revokeBtn);
      if (revoked) {
        const purgeBtn = el('button', {
          class: 'btn btn-danger btn-sm', type: 'button',
          onclick: async () => {
            if (!confirm(`해지된 ${a.name}(${a.id}) 토큰을 삭제할까요?\n\n삭제하면 토큰 목록에서 사라지고 이 토큰은 되살릴 수 없습니다.\n과거 카드·이벤트의 작성자 기록은 그대로 남습니다.`)) return;
            purgeBtn.disabled = true;
            try {
              await request('DELETE', `/api/v1/agents/${encodeURIComponent(a.id)}?purge=1`);
              toast(`삭제 완료: ${a.id}`);
              state.agents = [];
              renderRoute();
            } catch (err) {
              purgeBtn.disabled = false;
              toast(err.message || '삭제 실패', 'error');
            }
          },
        }, '삭제');
        actions.append(purgeBtn);
      }
      agentList.append(el('div', { class: `agent-row ${revoked ? 'revoked' : ''}` },
        el('div', { class: 'agent-main' },
          el('div', { class: 'agent-name' }, el('strong', { text: a.name }), el('span', { class: 'muted', text: ` ${a.id}` })),
          el('div', { class: 'muted small', text: a.role || '' }),
          el('div', { class: 'mono small' }, a.has_token ? `토큰 ${a.token_prefix}…` : '토큰 미발급', a.last_seen_at ? ` · 최근 사용 ${relTime(a.last_seen_at)}` : ''),
        ),
        actions,
      ));
    });

    const idIn = el('input', { placeholder: '에이전트 id (예: sim)', 'aria-label': '에이전트 id', maxlength: '31', autocomplete: 'off' });
    const nameIn = el('input', { placeholder: '표시 이름 (예: SIM)', 'aria-label': '표시 이름', maxlength: '60' });
    const roleIn = el('input', { placeholder: '역할 (선택)', 'aria-label': '역할', maxlength: '120' });
    const issueBtn = el('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: async () => {
        const id = idIn.value.trim();
        const name = nameIn.value.trim() || id;
        if (!id) { toast('에이전트 id 를 입력하세요.', 'warn'); return; }
        issueBtn.disabled = true;
        try {
          const res = await request('POST', '/api/v1/agents', { id, name, role: roleIn.value.trim() });
          state.agents = [];
          showTokenModal(res.data.agent, res.data.token, res.data.notice);
          renderRoute();
        } catch (err) { toast(err.message || '발급 실패', 'error'); }
        finally { issueBtn.disabled = false; }
      },
    }, '토큰 발급');

    box.append(el('section', { class: 'card' },
      el('h2', { text: '에이전트 토큰' }),
      el('p', { class: 'muted small', text: '토큰 원문은 발급 응답에서 한 번만 보입니다. D1 에는 SHA-256 해시와 앞 8자만 저장됩니다.' }),
      agentList,
      el('div', { class: 'form-grid' }, idIn, nameIn, roleIn, issueBtn),
    ));
  }

  // 테마
  const themeSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': '테마' });
  [['auto', '자동'], ['light', '라이트'], ['dark', '다크']].forEach(([val, label]) => {
    themeSeg.append(el('button', {
      class: `seg ${state.theme === val ? 'active' : ''}`, type: 'button', 'aria-pressed': state.theme === val ? 'true' : 'false',
      onclick: () => { state.theme = val; localStorage.setItem('levelup-theme', val); applyTheme(); renderRoute(); },
    }, label));
  });
  box.append(el('section', { class: 'card' },
    el('h2', { text: '화면' }),
    el('div', { class: 'row space' }, el('span', { class: 'muted', text: '테마' }), themeSeg),
    state.installPrompt ? el('button', { class: 'btn btn-primary', type: 'button', onclick: doInstall }, '앱으로 설치') : el('p', { class: 'hint', text: 'PWA 설치 버튼은 브라우저가 설치를 제안할 때 나타납니다 (Chrome: 주소창 메뉴 → 앱 설치).' }),
  ));

  box.append(el('section', { class: 'card' },
    el('h2', { text: '정보' }),
    el('p', { class: 'muted small', text: 'Levelup v0.1.0 · AIorSI — 에이전트 공통 원장' }),
    el('p', { class: 'muted small', text: state.demo ? '데모 데이터로 동작 중입니다.' : '연결됨: 같은 출처 Workers API (/api/v1)' }),
  ));
}

function showTokenModal(agent, token, notice) {
  const root = $('#modal-root');
  const backdrop = el('div', { class: 'modal-backdrop', role: 'presentation', onclick: (e) => { if (e.target === backdrop) close(); } });
  function close() { backdrop.remove(); document.body.classList.remove('modal-open'); }
  const copyBtn = el('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(token);
        toast('토큰을 복사했습니다.');
      } catch {
        toast('복사가 막혔습니다. 길게 눌러 직접 복사하세요.', 'warn');
      }
    },
  }, '복사');
  backdrop.append(el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '토큰 발급' },
    el('div', { class: 'modal-head' },
      el('h2', { text: `${agent.name} 토큰 발급됨` }),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: close }, '✕'),
    ),
    el('p', { class: 'warn-box', text: '⚠ 이 화면을 닫으면 다시 볼 수 없습니다. 지금 안전한 곳에 저장하세요.' }),
    el('code', { class: 'token-box', text: token }),
    el('div', { class: 'row' }, copyBtn),
    el('p', { class: 'muted small', text: notice || '토큰 원문은 발급 응답에서 한 번만 표시됩니다.' }),
  ));
  root.append(backdrop);
  document.body.classList.add('modal-open');
}

async function doInstall() {
  const ev = state.installPrompt;
  if (!ev) return;
  ev.prompt();
  try { await ev.userChoice; } catch {}
  state.installPrompt = null;
  toast('설치 프롬프트를 표시했습니다.');
  renderRoute();
}

// ─────────────────────────────────────────────────────────────── 카드 상세 모달
let itemPollTimer = null;
let escBound = false;

function closeItemModal() {
  const root = $('#modal-root');
  const existing = root.querySelector('.modal-backdrop');
  if (existing) existing.remove();
  document.body.classList.remove('modal-open');
  state.item.id = null;
  if (itemPollTimer) { clearInterval(itemPollTimer); itemPollTimer = null; }
}

async function openItemModal(id) {
  closeItemModal();
  state.item = { id, data: null, loading: true, error: null };
  const root = $('#modal-root');
  const backdrop = el('div', { class: 'modal-backdrop', role: 'presentation', onclick: (e) => { if (e.target === backdrop) leaveItem(); } });
  const sheet = el('div', { class: 'modal sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': '카드 상세' }, el('p', { class: 'muted', text: '불러오는 중…' }));
  backdrop.append(sheet);
  root.append(backdrop);
  document.body.classList.add('modal-open');
  if (!escBound) {
    escBound = true;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#modal-root .modal-backdrop')) leaveItem(); });
  }
  await loadItem(id);
  if (itemPollTimer) clearInterval(itemPollTimer);
  itemPollTimer = setInterval(() => {
    if (state.item.id && !state.demo && !document.hidden) loadItem(state.item.id, { silent: true });
  }, 10000);
}

function leaveItem() {
  closeItemModal();
  if (location.hash.startsWith('#/item/')) {
    const r = state.lastListRoute;
    if (r.name === 'board') navigate('#/board');
    else if (r.name === 'diary') navigate(`#/diary/${r.date || kstDateStr()}`);
    else if (r.name === 'settings') navigate('#/settings');
    else navigate('#/');
  }
}

async function loadItem(id, { silent = false } = {}) {
  const sheet = $('#modal-root .modal.sheet');
  if (!sheet) return;
  try {
    const res = await request('GET', `/api/v1/items/${encodeURIComponent(id)}`);
    if (state.item.id !== id) return;
    state.item.data = res.data;
    state.item.error = null;
    paintItemModal(sheet, res.data);
  } catch (err) {
    if (silent) return;
    if (err instanceof ApiError && err.status === 401) {
      state.authed = false;
      clear(sheet).append(el('div', { class: 'modal-head' }, el('h2', { text: '카드 상세' }), el('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: leaveItem }, '✕')), loginGateEl());
      return;
    }
    clear(sheet).append(
      el('div', { class: 'modal-head' }, el('h2', { text: '카드 상세' }), el('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: leaveItem }, '✕')),
      el('p', { class: 'error', text: err.message || '카드를 불러오지 못했습니다.' }),
    );
  }
}

function paintItemModal(sheet, data) {
  const { item, events, agents } = data;
  const nameOf = (id) => agents[id] || id;
  clear(sheet);

  const head = el('div', { class: 'modal-head' },
    el('div', { class: 'modal-title-wrap' },
      el('div', { class: 'item-top' }, statusPill(item.status), priorityTag(item.priority), el('span', { class: 'tag', text: item.category })),
      el('h2', { class: 'modal-title', text: item.title }),
    ),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: leaveItem }, '✕'),
  );

  const meta = el('div', { class: 'item-meta' },
    el('span', { text: `담당 ${item.owner_agent ? nameOf(item.owner_agent) : '-'}` }),
    el('span', { class: 'sep', text: '·' }),
    el('span', { text: `갱신 ${relTime(item.updated_at)}` }),
    el('span', { class: 'sep', text: '·' }),
    el('span', { text: item.id }),
  );

  const summary = el('p', { class: 'detail-summary', text: item.summary || '요약이 없습니다.' });

  // external_ref 링크 칩
  const refs = el('div', { class: 'refs' });
  Object.entries(item.external_ref || {}).forEach(([k, v]) => {
    if (k === 'url' && isHttpUrl(v)) {
      refs.append(el('a', { class: 'ref-chip', href: v, target: '_blank', rel: 'noopener noreferrer', text: '🔗 링크 열기' }));
    } else if (isHttpUrl(v)) {
      refs.append(el('a', { class: 'ref-chip', href: v, target: '_blank', rel: 'noopener noreferrer', text: `${k}: ${v}` }));
    } else if (v !== null && v !== undefined && typeof v !== 'object') {
      refs.append(el('span', { class: 'ref-chip', text: `${k}: ${v}` }));
    }
  });

  // 상태 토글 버튼 (유효 전이만)
  const actions = el('div', { class: 'status-actions' });
  const doStatus = async (target, reopen) => {
    if (reopen && !confirm(`${item.status} 카드를 다시 IN_PROGRESS 로 열까요?`)) return;
    try {
      await request('PATCH', `/api/v1/items/${encodeURIComponent(item.id)}/status`, { status: target, reopen: !!reopen });
      toast(`상태 변경: ${item.status} → ${target}`);
      await refreshAfterMutation();
    } catch (err) { toast(err.message || '상태 변경 실패', 'error'); }
  };
  (STATUS_NEXT[item.status] || []).forEach((target) => {
    actions.append(el('button', { class: 'btn btn-sm', type: 'button', onclick: () => doStatus(target, false) }, `${STATUS_LABEL[target]}로`));
  });
  if (item.status === 'DONE' || item.status === 'SKIPPED') {
    actions.append(el('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => doStatus('IN_PROGRESS', true) }, '↻ 재열기'));
  }

  // 타임라인
  const timeline = el('div', { class: 'timeline' });
  events.forEach((e) => {
    const itemEl = el('div', { class: `event ev-${String(e.event_type).toLowerCase()}` },
      el('div', { class: 'event-head' },
        agentBadge(e.agent_id, e.agent_name || nameOf(e.agent_id)),
        el('span', { class: 'event-type', text: EVENT_LABEL[e.event_type] || e.event_type }),
        el('span', { class: 'event-time', text: kstTime(e.created_at) }),
      ),
      e.body ? el('p', { class: 'event-body', text: e.body }) : null,
      e.evidence_url && isHttpUrl(e.evidence_url) ? el('a', { class: 'event-link', href: e.evidence_url, target: '_blank', rel: 'noopener noreferrer', text: e.evidence_url }) : null,
    );
    timeline.append(itemEl);
  });

  // 코멘트 입력
  const input = el('input', { type: 'text', class: 'comment-input', placeholder: '코멘트 추가…', 'aria-label': '코멘트', maxlength: '4000' });
  const sendBtn = el('button', { class: 'btn btn-primary', type: 'button' }, '전송');
  async function send() {
    const body = input.value.trim();
    if (!body) return;
    sendBtn.disabled = true;
    try {
      await request('POST', `/api/v1/items/${encodeURIComponent(item.id)}/events`, { body });
      input.value = '';
      await loadItem(item.id);
    } catch (err) { toast(err.message || '코멘트 실패', 'error'); }
    finally { sendBtn.disabled = false; }
  }
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });

  sheet.append(
    ...[head, meta, summary, refs.childNodes.length ? refs : null, actions,
      el('h3', { class: 'section-title small', text: `타임라인 (${events.length})` }),
      timeline,
      state.authed || state.demo ? el('div', { class: 'comment-row' }, input, sendBtn) : el('p', { class: 'muted small', text: '코멘트를 쓰려면 로그인하세요.' }),
    ].filter(Boolean)
  );
}

async function refreshAfterMutation() {
  const id = state.item.id;
  if (id) await loadItem(id, { silent: true });
  // 목록 화면도 새로 그린다 (모달 뒤)
  const view = viewEl();
  if (view && state.route.name === 'item') {
    clear(view);
    renderBackground(view);
  } else {
    renderRoute();
  }
}

// ─────────────────────────────────────────────────────────────── boot
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  if (state.demo) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

function listenInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.route.name === 'settings') renderRoute();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    toast('앱이 설치되었습니다.');
  });
}

function bindGlobal() {
  const themeBtn = $('#theme-btn');
  if (themeBtn) themeBtn.addEventListener('click', cycleTheme);
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (mq.addEventListener) mq.addEventListener('change', () => { if (state.theme === 'auto') applyTheme(); });
  window.addEventListener('online', () => {
    state.online = true;
    if (!state.demo) { setBanner(''); toast('다시 온라인입니다.'); renderRoute(); }
  });
  window.addEventListener('offline', () => {
    state.online = false;
    if (!state.demo) setBanner('오프라인 — 서버에 연결되지 않았습니다. 캐시된 화면을 표시합니다.', 'warn');
  });
  window.addEventListener('hashchange', () => renderRoute());
}

async function boot() {
  applyTheme();
  bindGlobal();
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) enterDemo('URL ?demo');
  listenInstallPrompt();

  if (!state.demo) {
    try {
      const s = await request('GET', '/api/v1/auth/session');
      state.authed = !!s.data.authenticated;
      state.liveOk = true;
      if (state.authed) await loadAgents().catch(() => {});
      state.agentsLoaded = true;
    } catch (err) {
      state.authed = false;
    }
  }

  renderRoute();
  registerServiceWorker();

  setInterval(() => {
    if (state.route.name === 'today' && !state.demo && !document.hidden) {
      const view = viewEl();
      if (view && state.authed) renderToday(clear(view));
    }
  }, 30000);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
