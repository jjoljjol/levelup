-- levelup — D1 초기 스키마 (migrations/0001_init.sql)
-- 적용: wrangler d1 migrations apply levelup-db --remote  (로컬: --local)
-- 브랜드: AIorSI · 레포: jjoljjol/levelup
--
-- 테이블 4개: items(카드) · events(타임라인) · agents(토큰 해시) · daily_digest(하루 요약)
-- 인덱스 8개: idx_items_status_updated, idx_items_category, idx_items_owner, idx_items_updated,
--            idx_items_closed, idx_events_item_created, idx_events_created, idx_agents_hash

-- 1) 카드: 단일 상태판의 1행 = 1사실
CREATE TABLE IF NOT EXISTS items (
  id            TEXT PRIMARY KEY,              -- 'itm_' + ULID (시간순 정렬 가능)
  dedup_key     TEXT NOT NULL UNIQUE,          -- 정규화된 중복키 (예: 'hub:jjoljjol/jjoljjol-agent-cowork#22')
  title         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'OPEN'
                CHECK (status IN ('OPEN','IN_PROGRESS','BLOCKED','DONE','SKIPPED')),
  category      TEXT NOT NULL DEFAULT 'general', -- dev|ops|content|finance|research|decision|general
  owner_agent   TEXT REFERENCES agents(id),    -- 현재 담당 에이전트 id
  priority      TEXT NOT NULL DEFAULT 'P2'
                CHECK (priority IN ('P0','P1','P2','P3')),
  summary       TEXT NOT NULL DEFAULT '',       -- 한 줄 최신 상태 (editable)
  external_ref  TEXT NOT NULL DEFAULT '{}',     -- JSON: {"repo":"...","issue":22,"pr":4,"url":"...","slack_ts":"..."}
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), -- UTC ISO-8601
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at     TEXT                            -- DONE/SKIPPED 전환 시각 (다이어리 집계용)
);
CREATE INDEX IF NOT EXISTS idx_items_status_updated ON items(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_category       ON items(category);
CREATE INDEX IF NOT EXISTS idx_items_owner          ON items(owner_agent);
CREATE INDEX IF NOT EXISTS idx_items_updated        ON items(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_closed         ON items(closed_at DESC);

-- 2) 이벤트: 카드 아래 덧붙는 타임라인 (append-only)
CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,              -- 'evt_' + ULID
  item_id       TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  agent_id      TEXT NOT NULL REFERENCES agents(id),
  event_type    TEXT NOT NULL
                CHECK (event_type IN ('CREATED','COMMENT','STATUS_CHANGE','FOLLOWUP','DEDUP_SKIP')),
  body          TEXT NOT NULL DEFAULT '',
  evidence_url  TEXT,                          -- PR·이슈·슬랙 permalink (선택)
  meta          TEXT NOT NULL DEFAULT '{}',    -- JSON: {"from":"OPEN","to":"DONE"} 등
  dedup_hash    TEXT UNIQUE,                   -- 선택: 같은 이벤트 재전송 방지 (NULL 허용)
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_events_item_created ON events(item_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_events_created      ON events(created_at DESC);

-- 3) 에이전트: 토큰은 SHA-256 해시만 저장 (원문 저장 금지)
CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,              -- 'partygeul' | 'buffy' | 'muse' | 'ddungsseu' | 'sim' | ...
  name          TEXT NOT NULL,                 -- 표시 이름: '파티글' 등 (실명 금지)
  role          TEXT NOT NULL DEFAULT '',
  token_prefix  TEXT NOT NULL DEFAULT '',      -- 'al_xxxxx' 앞 8자 (식별·디버그용)
  token_hash    TEXT,                          -- SHA-256 hex(토큰 원문). 기본 시드 신원은 NULL(토큰 미발급)
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT,
  revoked_at    TEXT                           -- 해지 시각 (NULL=활성)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_hash ON agents(token_hash) WHERE token_hash IS NOT NULL;

-- 4) 하루 다이어리 스냅샷 (KST 날짜별 자동 요약)
CREATE TABLE IF NOT EXISTS daily_digest (
  date          TEXT PRIMARY KEY,              -- 'YYYY-MM-DD' (Asia/Seoul)
  summary_md    TEXT NOT NULL DEFAULT '',      -- 사람용 마크다운 요약
  counts_json   TEXT NOT NULL DEFAULT '{}',    -- {"done":3,"created":2,"blocked":1,"changed":5}
  item_ids_json TEXT NOT NULL DEFAULT '[]',    -- 그 날 다루어진 카드 id 목록
  generated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- 기본 에이전트 신원 시드 (토큰 없음 → 사람 세션으로 POST /api/v1/agents 로 토큰 발급)
--   partygeul  파티글  총괄·조율·검수
--   buffy      버피    빌더·릴레이
--   muse       뮤즈    설계·고도화·리뷰
--   ddungsseu  뚱쓰    콘텐츠·제작
--   sim        SIM     슬랙 운영·문의
--   human      사람    웹 UI 조작(사람 세션 · 시스템 예약 id, 토큰 발급 불가)
--   system     시스템  Cron·자동화 (시스템 예약 id, 토큰 발급 불가)
INSERT OR IGNORE INTO agents (id, name, role, token_prefix, token_hash) VALUES
  ('partygeul', '파티글', '총괄·조율·검수', '', NULL),
  ('buffy',     '버피',   '빌더·릴레이',    '', NULL),
  ('muse',      '뮤즈',   '설계·고도화·리뷰', '', NULL),
  ('ddungsseu', '뚱쓰',   '콘텐츠·제작',    '', NULL),
  ('sim',       'SIM',    '슬랙 운영·문의', '', NULL),
  ('human',     '사람',   '웹 UI 조작(세션)', '', NULL),
  ('system',    '시스템', 'Cron·자동화',    '', NULL);
