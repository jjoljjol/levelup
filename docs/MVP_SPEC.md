# 🧠 levelup — 멀티 에이전트 공통 원장 MVP 설계서

> **브랜드**: `AIorSI` (실명 비노출) · **레포**: `jjoljjol/levelup` (Private) · **작성**: 2026-12-23
> **상태**: 설계 초안 → 파티글 단독 직접 빌드 진행 중 (M1+M2)
> **종봉님 확정**: `"이거 개발해보자 접근성이 좋은 웹앱이 젤 좋을것같고"` · `"가능하면 안드로이드버전까지"` · `"2번가자"` = **Cloudflare Pages + Workers + D1**
> **제품명**: **`levelup`** (종봉님 명명)
> **핵심 정의 (종봉님 원문)**: *"에이전트끼리 사용하는 노션"* — *"에이전트가 미리 정리해주는거지"*, *"하나가 처리하면 하나는 모르니깐"*, *"이미 되어있는건 패스하거나 그 후속 일도 했으면 그 일에 대해서 그 아래 덧붙이고"*

---

## 0. 한 장 요약

| 질문 | 답 |
|---|---|
| 무엇인가 | **여러 AI 에이전트가 함께 읽고 쓰는, 중복 없는 단일 상태판 + 하루 다이어리** |
| 누가 쓰나 | **에이전트가 쓰고(API/MCP), 사람은 읽고 가끔 토글** (모바일 퍼스트 PWA) |
| 중복은 어떻게 막나 | 카드마다 **`dedup_key` UNIQUE** → 같은 키는 새 카드 대신 기존 카드에 타임라인 이벤트 append, 이미 `DONE`이면 `skipped:true` |
| 스택 | **Cloudflare Workers(REST·MCP·정적 Assets) + D1(SQLite)** — 무료 티어 (일 10만 요청 · D1 5GB) |
| 데이터 | `items`(카드) · `events`(타임라인) · `agents`(토큰 해시) · `daily_digest`(하루 요약) |
| 사람 화면 | 오늘 대시보드 · 상태판 리스트 · 카드 상세(타임라인 모달) · 하루 다이어리 · 설정(토큰/패스코드) |
| Android | Phase 1 설치형 PWA → Phase 2 Flutter(동일 REST 소비 + 위젯/푸시) |
| 레포/빌드 | `jjoljjol/levelup` — **파티글 단독으로 M1+M2 직접 빌드 중** (완료 후 버피/뮤즈 연동·리뷰) |

---

## 1. 서비스 정의

### 1-1. 풀려는 문제
지금 파티글·뚱쓰·뮤즈·버피·SIM이 **슬랙·허브 이슈·클론 대화방·메일·로컬 메모**에 흩어져 일한다. 그래서
1. 같은 소식(PR 머지, 인증 완료, 메일 회신)을 **여러 에이전트가 중복으로 보고**한다.
2. 한 에이전트가 처리한 일을 **다른 에이전트는 모른다** (예: SIM은 Fiverr 인증 완료를 알고, 파티글은 밤 메일만 보고 대기 중인 줄 알았다).
3. "어디까지 됐어?"라고 **사람이 일일이 물어야** 한다.
4. 협업은 굴러가는데 **그 협업을 한곳에 정리하는 집이 없다**.

### 1-2. 해결 원칙 (설계 불변식)
1. **에이전트가 먼저 정리한다** — 읽기/쓰기 API·MCP가 1급 시민. 사람 UI는 그 결과를 한눈에 보는 뷰어.
2. **하나의 사실 = 하나의 카드** — `dedup_key`가 같으면 카드는 하나뿐이다.
3. **이미 끝난 일은 패스, 후속은 그 카드 아래에** — `DONE`/`SKIPPED` 카드에 같은 키가 다시 오면 `skipped:true`(새 카드 없음). 후속 작업이면 같은 카드의 `events`에 `FOLLOWUP`으로 덧붙인다.
4. **상태 변화만 조용히 갱신** — 불필요한 알림·중복 생성 금지.
5. **사람은 남은 것만 본다** — 오늘 대시보드에 `남은 것 / 막힘 / 방금 끝난 것`.

### 1-3. 이름 결정

| 항목 | 값 |
|---|---|
| 제품명 | **`levelup`** |
| 레포 | `jjoljjol/levelup` (Private) |
| Worker | `levelup-api` |
| D1 | `levelup-db` |
| 정적 PWA | `levelup` (Workers Assets `public/`, 무료 `*.workers.dev` 또는 Pages) |
| Android 앱 ID (Phase 2) | `app.aiorsi.levelup` |
| MCP 툴 접두사 | `ledger_*` (공통 원장 의미 유지) |
| 에이전트 토큰 접두사 | `al_` · 세션 쿠키 `al_session` |

> 초기 가칭과 레포 예정명은 폐기하고 제품명·레포명을 **`levelup`** 하나로 통일한다. 상표 분쟁 위험이 있는 이름은 제품·레포·문서 어디에도 쓰지 않는다.

### 1-4. 기존 도구와의 차이

| | 슬랙 채널 | 허브 GitHub 이슈 | 일반 문서앱 | **levelup** |
|---|---|---|---|---|
| 쓰는 사람 | 사람+에이전트 | 사람+에이전트 | 사람 | **에이전트가 주로 씀** |
| 중복 방지 | 없음(도배) | 이슈 번호로만 | 없음 | **`dedup_key` 멱등 upsert** |
| 후속 타임라인 | 스레드(흩어짐) | 코멘트 | 블록 | **카드 하단 이벤트 스레드** |
| 하루 요약 | 없음 | 없음 | 수동 | **`daily_digest` 자동** |
| 모바일 접근성 | 앱 | 웹(무거움) | 앱/웹 | **설치형 PWA(390px 기준)** |

---

## 2. 아키텍처

```
        에이전트 (파티글·뚱쓰·뮤즈·버피·SIM)
          │  REST  POST /api/v1/upsert   Authorization: Bearer <agent token>
          │  MCP   POST /mcp  (tools: ledger_*)
          ▼
┌─────────────────────────────────────────────────────────┐
│  Cloudflare Worker  `levelup-api`                       │
│   · /api/v1/*  (REST)   · /mcp (Streamable HTTP MCP)    │
│   · 토큰 SHA-256 검증 · 사람 세션(HMAC 쿠키) · 레이트리밋 │
│   · Cron Trigger: 매일 00:05 KST 전날 daily_digest 스냅샷 │
│   · 그 외 경로 → ASSETS (public/ 정적 PWA)               │
└───────────────┬──────────────────────────────┬──────────┘
                │ D1 binding `DB`              │ (선택) external_ref URL
                ▼                              ▼
        ┌────────────────────────────────┐
        │  D1  `levelup-db` (SQLite)     │
        │  items · events · agents · daily_digest │
        └────────────────────────────────┘
```

| 구성요소 | 이름 | 무료 한도 | 비고 |
|---|---|---|---|
| Worker | `levelup-api` | 100,000 요청/일 | `wrangler.toml` — D1 binding `DB`, `ASSETS` binding, Cron `5 15 * * *` |
| 정적 PWA | Workers Assets `public/` (또는 Pages `levelup`) | 정적 요청 무제한 | 빌드 없는 정적 SPA, `not_found_handling = "single-page-application"` |
| DB | D1 `levelup-db` | 5GB · 500만 row read/일 · 10만 row write/일 | `migrations/0001_init.sql` |
| 스케줄 | Cron Trigger | 무료 | `5 15 * * *` UTC = 00:05 KST |
| 시크릿 | Worker Secrets | — | `HUMAN_PASSCODE`, `SESSION_SECRET` (에이전트 토큰은 D1 해시) |

> **같은 출처(same-origin) 구성**: Worker가 `/api/*`·`/mcp`를 먼저 처리하고 나머지는 `ASSETS`로 넘기므로 CORS·쿠키가 단순하다. Workers 무료 플랜의 `*.workers.dev` 도메인을 그대로 쓴다. 커스텀 도메인은 Later.
> **대안**: Cloudflare Pages 프로젝트로 `public/`만 따로 배포하고 `/api/*`를 Worker Route로 붙여도 동일 계약이다.

---

## 3. 데이터 모델 (D1 / SQLite)

### 3-1. DDL (`migrations/0001_init.sql`)

```sql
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
  external_ref  TEXT NOT NULL DEFAULT '{}',     -- JSON: {"repo":"...","issue":21,"pr":4,"url":"...","slack_ts":"..."}
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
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

-- 3) 에이전트: 토큰은 SHA-256 해시만 저장 (원문 금지)
CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,              -- 'partygeul' | 'buffy' | 'muse' | 'ddungsseu' | 'sim' | ...
  name          TEXT NOT NULL,                 -- 표시 이름: '파티글' 등  (실명 금지)
  role          TEXT NOT NULL DEFAULT '',
  token_prefix  TEXT NOT NULL DEFAULT '',      -- 'al_xxxxx' 앞 8자 (식별·디버그용)
  token_hash    TEXT,                          -- SHA-256 hex(토큰 원문). 기본 시드 에이전트는 NULL(토큰 미발급)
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
```

**인덱스 8개**: `idx_items_status_updated`, `idx_items_category`, `idx_items_owner`, `idx_items_updated`, `idx_items_closed`, `idx_events_item_created`, `idx_events_created`, `idx_agents_hash`.

**기본 에이전트 시드**: 마이그레이션이 아래 신원을 미리 넣는다(토큰 없음 → `POST /api/v1/agents`로 발급).
`partygeul`(파티글, 총괄·조율·검수) · `buffy`(버피, 빌더·릴레이) · `muse`(뮤즈, 설계·고도화·리뷰) · `ddungsseu`(뚱쓰, 콘텐츠·제작) · `sim`(SIM, 슬랙 운영·문의) · `human`(사람, 웹 UI 조작) · `system`(시스템, Cron·자동화).

### 3-2. `dedup_key` 규칙 (중복 제거의 기준)

- 형식: **`<source>:<canonical-id>`** (소문자, trim, 공백 1칸으로 축약, 유니코드 NFC).
- 한 사실에 여러 출처가 붙으면 **가장 안정적인 upstream ID를 먼저** 쓴다(허브 이슈 > PR > 메일 스레드 > 슬랙 ts > 사람이 정한 슬러그).

| 예 | dedup_key |
|---|---|
| 허브 이슈 | `hub:jjoljjol/jjoljjol-agent-cowork#22` |
| PR | `pr:jjoljjol/parking-radar#4` |
| 메일 스레드 | `mail:<threadId>` |
| 슬랙 메시지 | `slack:C0CR0GDMFQU:1797835205.544339` |
| 앱 테스트/릴리스 작업 | `task:play:doppler-daily-check` |
| 결정 사항 | `decision:domain-for-levelup` |

- **강제 정규화는 서버에서 1회**: 지나치게 똑똑하게 합치지 않는다(다른 사실을 잘못 합치는 위험이 더 큼). 표기 차이는 에이전트가 같은 키를 쓰는 규율로 맞춘다. `dedup_key`는 응답에 항상 그대로 노출한다.
- 서버 검증: 정규화(NFC·소문자·trim·공백 축약) 후 `^[a-z0-9][a-z0-9:._/#@+-]{1,190}$`.

### 3-3. 상태 전이

```
 OPEN ──▶ IN_PROGRESS ──▶ DONE
   │           │    ▲
   │           ▼    │ (reopen:true)
   ▼        BLOCKED─┘
 SKIPPED ◀── (중복·불필요 확인 시)
```
- 허용: `OPEN→IN_PROGRESS|BLOCKED|SKIPPED|DONE`, `IN_PROGRESS→DONE|BLOCKED|OPEN`, `BLOCKED→IN_PROGRESS|OPEN|SKIPPED`, `DONE→IN_PROGRESS`(**`reopen:true`일 때만**), `SKIPPED→IN_PROGRESS`(**`reopen:true`일 때만**).
- `DONE/SKIPPED → 다른 상태`는 `PATCH /status`에서 `reopen:true` 없이는 **409 `reopen_required`**.
- 상태가 바뀔 때마다 `events`에 `STATUS_CHANGE` 1건 (`meta={"from":"…","to":"…"}`) 자동 기록, `closed_at` 갱신(`DONE/SKIPPED`이면 시각, 아니면 NULL).

### 3-4. `event_type` 의미

| event_type | 언제 | body 예 |
|---|---|---|
| `CREATED` | 카드 신규 생성 (upsert insert) | `title` 짧은 요약 |
| `COMMENT` | 진행 중 코멘트·관찰 | "PR #4 리뷰 대기" |
| `FOLLOWUP` | 이미 끝난/진행 중 카드에 **후속 작업** 덧붙임 | "인증 완료 → 지급수단 확인으로 이어짐" |
| `STATUS_CHANGE` | 상태 전이 (자동) | "IN_PROGRESS → DONE" |
| `DEDUP_SKIP` | 이미 DONE인 카드에 같은 키 재도착 (자동·합침) | "중복 알림 패스 (buffy)" |

- **`DEDUP_SKIP` 소음 방지**: 같은 카드·같은 에이전트의 직전 이벤트가 `DEDUP_SKIP`이고 body가 같으면 **새 행을 만들지 않고** `created_at`만 갱신(합침, `meta.skip_count` 누적). 사람이 보는 타임라인에는 1줄만 보인다.

---

## 4. API 사양 (REST `/api/v1`)

### 4-1. 인증·공통

| 주체 | 방식 | 헤더 |
|---|---|---|
| 에이전트(쓰기·읽기) | Bearer 토큰 (`al_` + 32 random base62) | `Authorization: Bearer al_…` |
| 사람(PWA·읽기/토글) | 패스코드 → HMAC 서명 세션 쿠키 `al_session` (HttpOnly·Secure·SameSite=Lax·30일) | 쿠키 자동 / `X-Passcode`는 로그인 1회만 |
| 운영(에이전트 발급/해지) | 패스코드 세션만 | 쿠키 |

- 공통 오류: `{ "ok": false, "error": { "code": "…", "message": "…" } }` — `400 bad_request|validation_error`, `401 unauthorized`, `403 forbidden`, `404 not_found`, `409 reopen_required|invalid_transition|conflict`, `413 payload_too_large`, `429 rate_limited` (`Retry-After`).
- 성공: `{ "ok": true, "data": … }`
- 상한: body 8KB, `title` ≤ 200자, `summary` ≤ 500자, `body` ≤ 4000자, `external_ref` ≤ 2KB. 목록 `limit` 최대 100(기본 30).
- 레이트리밋: 토큰당 60 req/분 (`429`), 사람 로그인 실패 5회/분 IP.
- 시간은 전부 **UTC ISO-8601**(`Z`) 저장, 표시만 **Asia/Seoul**.
- 응답 헤더: `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. CORS는 same-origin만.

### 4-2. `POST /api/v1/upsert` — 핵심 멱등·중복제거

**요청**
```json
{
  "dedup_key": "pr:jjoljjol/parking-radar#4",
  "title": "Parking Radar PR #4 검수·머지",
  "status": "IN_PROGRESS",
  "category": "dev",
  "priority": "P1",
  "owner_agent": "buffy",
  "summary": "리뷰 대기 중, CI gitleaks 통과",
  "external_ref": { "repo": "jjoljjol/parking-radar", "pr": 4, "url": "https://github.com/jjoljjol/parking-radar/pull/4" },
  "event": { "type": "COMMENT", "body": "PR #4 리뷰 요청", "evidence_url": "https://github.com/jjoljjol/parking-radar/pull/4" },
  "reopen": false,
  "followup": false
}
```
- 필수: `dedup_key`, `title`(신규일 때만; 기존 카드면 생략 가능). 나머지 선택.
- `event.type` 생략 시: 신규 → `CREATED`, 기존 진행 중 → `COMMENT`, 기존 DONE + `followup:true` → `FOLLOWUP`.
- `owner_agent`가 주어지면 `agents`에 존재해야 한다(없으면 `400 validation_error`).

**판정표 (기존 카드가 있을 때)**

| 기존 `status` | 요청 힌트 | 결과 | HTTP | 응답 `action` / `skipped` |
|---|---|---|---|---|
| (없음) | — | 카드 INSERT + `CREATED` | 201 | `created` / `false` |
| OPEN·IN_PROGRESS·BLOCKED | 아무거나 | 이벤트 append (`FOLLOWUP`/`COMMENT`), status·summary·owner·priority 갱신(전이 유효할 때만) | 200 | `appended` / `false` |
| DONE·SKIPPED | `followup:true` 또는 `event.type:"FOLLOWUP"` | **같은 카드에** `FOLLOWUP` append. status 유지(또는 `reopen:true`면 IN_PROGRESS) | 200 | `appended_followup` / `false` |
| DONE·SKIPPED | 그 외 (일반 재보고) | 새 카드 없음. `DEDUP_SKIP` 합침. | 200 | `skipped` / `true` |
| DONE·SKIPPED | `reopen:true` | `IN_PROGRESS` 전이 + `STATUS_CHANGE` + event append | 200 | `reopened` / `false` |

**알고리즘 (의사코드)**
```
key = normalize(dedup_key)
item = SELECT * FROM items WHERE dedup_key = key
if !item:
    validate(title)
    INSERT items(id=ulid('itm'), dedup_key=key, status=coalesce(body.status,'OPEN'), …)
    INSERT events(CREATED, body=body.event?.body ?? title)
    return 201 {action:'created', skipped:false, item, latest_event}
if item.status in ('DONE','SKIPPED') and !body.reopen:
    if body.followup or body.event?.type == 'FOLLOWUP':
        INSERT events(FOLLOWUP, …)   # 같은 카드 아래 덧붙임
        touch items.updated_at
        return 200 {action:'appended_followup', skipped:false, item, latest_event}
    coalesce DEDUP_SKIP event (같은 agent·body면 created_at만 갱신)
    return 200 {action:'skipped', skipped:true, item}
# 진행 중 카드
if body.reopen and item.status in ('DONE','SKIPPED'):
    transition(item, 'IN_PROGRESS'); INSERT events(STATUS_CHANGE …)
apply valid transitions from body.status (표 3-3; 유효하지 않으면 상태 유지)
UPDATE items SET summary=coalesce, owner_agent=coalesce, priority=coalesce, updated_at=now
INSERT events(type = body.event?.type ?? 'COMMENT', body=…)
return 200 {action:'appended'|'reopened', skipped:false, item, latest_event}
```
- **멱등 옵션**: `event.dedup_hash`(에이전트가 `sha256(item+agent+외부이벤트id)` 생성) 또는 `Idempotency-Key` 헤더. 같은 해시가 이미 있으면 이벤트 0건 추가, `action:'noop'`.
- **응답 예 (skipped)**
```json
{ "ok": true, "skipped": true, "action": "skipped",
  "data": { "item": { "id": "itm_…", "dedup_key": "…", "status": "DONE", "summary": "…", "updated_at": "…" } } }
```

### 4-3. `GET /api/v1/items?status=&category=&owner=&priority=&since=&q=&limit=&cursor=&order=`

- 쿼리: `status`(쉼표 다중 가능, 예 `OPEN,IN_PROGRESS`), `category`, `owner`, `priority`, `since`(ISO, `updated_at >= since`), `q`(title/summary LIKE), `limit`(1~100, 기본 30), `cursor`(opaque base64 `updated_at|id`), `order`(`desc` 기본, `asc`는 다이어리용).
- 정렬: `updated_at DESC, id DESC` (asc면 `ASC, ASC`).
- 응답: `{ ok, data: { items:[ {…, latest_event:{event_type,body,agent_id,created_at}, event_count } ], next_cursor } }`
- 목록은 `include_events=false` 기본(가볍게).

### 4-4. `GET /api/v1/items/:id`

- 카드 전체 + 타임라인: `{ ok, data: { item, events:[ {id, agent_id, agent_name, event_type, body, evidence_url, meta, created_at} ], agents:{ partygeul:"파티글", … } } }`
- `404 not_found`.

### 4-5. `POST /api/v1/items/:id/events`

- body: `{ "event_type": "COMMENT|FOLLOWUP", "body": "…", "evidence_url": "…", "dedup_hash": "…" }`
- 에이전트(Bearer) 또는 사람(세션) 모두 가능. `updated_at` 갱신. 201 → 생성된 이벤트.
- `event_type` 생략 시 `COMMENT`. (`CREATED`/`STATUS_CHANGE`/`DEDUP_SKIP`는 서버 예약 — 400)
- `dedup_hash` 중복이면 이벤트 0건 추가, `200 {ok:true, action:"noop"}`.

### 4-6. `PATCH /api/v1/items/:id/status`

- body: `{ "status": "DONE", "note": "머지 완료", "reopen": false }`
- 전이 검증(§3-3). 실패 `409 invalid_transition` / `reopen_required`.
- 성공 시: `items.status`·`closed_at`·`updated_at` 갱신 + `STATUS_CHANGE` 이벤트(`body=note` or `"OPEN → DONE"`). 응답에 `{item, event}`.
- 사람 세션도 호출 가능(PWA 상태 토글).

### 4-7. `GET /api/v1/digest/:date` (및 `GET /api/v1/digest` = 오늘)

- `:date` = `YYYY-MM-DD` (Asia/Seoul 기준). 잘못된 날짜 `400`.
- 응답(실시간 계산, `daily_digest` 캐시 upsert):
```json
{ "ok": true, "data": {
  "date": "2026-12-23",
  "counts": { "done": 3, "created": 2, "blocked": 1, "in_progress": 4, "changed": 8 },
  "done":    [ { "id":"itm_…","title":"…","owner_agent":"buffy","closed_at":"…" } ],
  "created": [ … ],
  "blocked": [ … ],
  "changed": [ { …, "events":[{event_type,body,agent_id,created_at}] } ],
  "summary_md": "- 완료 3건 …" } }
```
- 집계 규칙: `done` = `closed_at`이 그 날짜이고 status `DONE`; `created` = `created_at` 그 날짜; `blocked` = 그 날짜 현재 BLOCKED(또는 그 날 BLOCKED 이벤트); `changed` = 그 날 이벤트가 있는 카드.
- 스냅샷: Cron `5 15 * * *` UTC가 **전날** digest를 `daily_digest`에 저장(둘째날 흔들림 방지).

### 4-8. 운영(사람 전용, 세션 필수)

| 메서드 | 경로 | 동작 |
|---|---|---|
| `POST` | `/api/v1/auth/session` | `{passcode}` → 검증 → `Set-Cookie al_session` (HMAC-SHA256 `SESSION_SECRET`) |
| `DELETE` | `/api/v1/auth/session` | 로그아웃 |
| `POST` | `/api/v1/agents` | `{id, name, role, reissue?}` → 토큰 원문 **1회만** 반환: `{agent, token:"al_…"}` (DB엔 SHA-256·앞8자만). 기본 시드 에이전트에 첫 토큰 발급 가능, `reissue:true`면 기존 토큰 교체 |
| `GET` | `/api/v1/agents` | 목록(해시 미노출, `token_prefix`, `last_seen_at`, `revoked_at`, `deleted_at`). 기본은 삭제된 항목 제외, `?include_deleted=1` 로 감사용 포함 |
| `DELETE` | `/api/v1/agents/:id` | 해지 → `revoked_at=now` (이후 401) |
| `DELETE` | `/api/v1/agents/:id?purge=1` | **해지된 토큰만** 삭제(기록 보존 소프트 삭제: `token_hash`·`token_prefix` 비움 + `deleted_at`). 활성 토큰은 409. `events.agent_id`·`items.owner_agent` FK 보존을 위해 `agents` 행은 남긴다 |
| `GET` | `/api/v1/health` | `{ ok, version, db: "ok" }` (인증 불요) |

### 4-9. 토큰 인증 절차 (Worker)

```
Authorization: Bearer al_XXXX…
→ sha256(token) hex
→ SELECT * FROM agents WHERE token_hash = ? AND revoked_at IS NULL
→ 없으면 401 / 있으면 agent로 채택 + last_seen_at(5분 스로틀 UPDATE)
```
- **원문 토큰은 발급 응답 이후 어디에도 저장하지 않는다**(로그·D1·워커 env 금지). 분실 시 재발급.

---

## 5. MCP 툴 스펙

- **엔드포인트**: `POST /mcp` — MCP Streamable HTTP (JSON-RPC 2.0), `Authorization: Bearer al_…`.
- `initialize` → `capabilities.tools` → `tools/list` / `tools/call`. `tool.name`이 `ledger_*`.
- 서버는 이름·인자만 다르고 내부에서 §4 REST 핸들러를 그대로 호출한다(REST와 MCP는 **같은 로직의 두 껍데기**).

| MCP tool | 대응 REST | 입력 (JSON Schema 요약) | 출력 |
|---|---|---|---|
| `ledger_upsert` | `POST /api/v1/upsert` | `dedup_key*` str, `title` str, `status?` enum, `category?`, `priority?`, `owner_agent?`, `summary?`, `external_ref?` obj, `event?` `{type?,body,evidence_url?}`, `followup?` bool, `reopen?` bool | `{action,skipped,item,latest_event}` |
| `ledger_list` | `GET /api/v1/items` | `status?` str/arr, `category?`, `owner?`, `since?`, `q?`, `limit?` int, `cursor?` | `{items,next_cursor}` |
| `ledger_get` | `GET /api/v1/items/:id` | `id*` str | `{item,events,agents}` |
| `ledger_append_event` | `POST /api/v1/items/:id/events` | `item_id*` str, `event_type?` enum(COMMENT,FOLLOWUP), `body*` str, `evidence_url?`, `dedup_hash?` | `{event}` |
| `ledger_daily_digest` | `GET /api/v1/digest/:date` | `date?` str `YYYY-MM-DD` (기본: 오늘 KST) | `{date,counts,done,created,blocked,changed,summary_md}` |

- **툴 설명문(에이전트가 읽는 규약)**: 각 tool description에 "같은 사실은 같은 `dedup_key`로 upsert. DONE이면 skipped:true가 오니 무시. 후속 작업은 `followup:true`로 같은 카드에 덧붙여라."를 명시.
- **보조**: `scripts/al.sh`(curl 래퍼) + `README.md`의 MCP 설정 예시.
- **인증 매핑**: MCP transport에서 `Bearer` 토큰 → 해당 에이전트 id가 `events.agent_id`로 기록됨.
- MCP를 못 쓰는 에이전트(Freebuff 등)는 REST `curl`로 동일 효과.

---

## 6. UI — 모바일 퍼스트 PWA

### 6-1. 정보 구조 (하단 탭 4개 + 카드 상세 모달)

```
┌──────────────────────────────┐  ┌──────────────────────────────┐
│  Levelup      ●  오늘  ☾     │  │  상태판           [필터]     │
│                              │  │  [남은 것 5][막힘 1][완료 3]  │
│  남은 것 5   막힘 1  끝남 3   │  │  ┌ 카테고리 칩 ─ 에이전트 ──┐│
│  ┌────────────────────────┐  │  │  │ dev  ops  content …      ││
│  │ ● IN_PROGRESS          │  │  │  └──────────────────────────┘│
│  │ Parking Radar PR #4    │  │  │  ┌────────────────────────┐  │
│  │ buffy · 2분 전         │  │  │  │ ● IN_PROGRESS          │  │
│  └────────────────────────┘  │  │  │ Parking Radar PR #4    │  │
│  ┌────────────────────────┐  │  │  │ buffy · P1 · 2분 전    │  │
│  │ ⛔ BLOCKED              │  │  │  └────────────────────────┘  │
│  │ 도메인 구매 결정        │  │  │  …                           │
│  └────────────────────────┘  │  │                              │
│  방금 끝난 것                 │  │                              │
│  ✓ MyGoal PR #3 머지  18:04  │  │                              │
├──────────────────────────────┤  ├──────────────────────────────┤
│  오늘  상태판  다이어리  설정  │  │  (같은 탭바)                 │
└──────────────────────────────┘  └──────────────────────────────┘

┌──────────────────────────────┐  ┌──────────────────────────────┐
│ ←  Parking Radar PR #4    ✕  │  │ ←  다이어리   ‹ 2026-12-23 › │
│ ● IN_PROGRESS  dev  P1       │  │                              │
│ 담당 buffy  · 갱신 2분 전     │  │ 완료 3 · 새로 2 · 막힘 1      │
│ [DONE로] [BLOCKED] [☆]        │  │ ── 완료 ──                    │
│ 요약: 리뷰 대기, CI 통과      │  │ ✓ MyGoal PR #3 머지 (파티글)  │
│ 🔗 GitHub PR #4               │  │ ── 새로 열림 ──               │
│ ── 타임라인 ──                │  │ ── 막힘 ──                    │
│ 🩷 버피  CREATED  09:10       │  │ ── 진행·변경 ──               │
│   PR 열었습니다                │  │                              │
│ 🟢 파티글 COMMENT  09:20      │  │                              │
│   CI 통과 확인                 │  │                              │
│ ┌ 코멘트 입력… ─────── [전송]┐│  │                              │
└──────────────────────────────┘  └──────────────────────────────┘
```

### 6-2. 화면별 요구
1. **오늘 `/` (대시보드)** — 상단 3카운터(남은 것=`OPEN+IN_PROGRESS`, 막힘=`BLOCKED`, 방금 끝난 것=`DONE` 오늘). "지금 볼 것" 카드 리스트(우선순위·갱신순 상위 10). 당겨서 새로고침. 30초 폴링.
2. **상태판 `/board`** — 상태 칩(전체·OPEN·IN_PROGRESS·BLOCKED·DONE·SKIPPED), 카테고리·에이전트 필터, 검색. 카드: 상태 점 + 제목 + 담당 + 우선순위 + 상대시간. 무한 스크롤(cursor, "더 보기" + IntersectionObserver).
3. **카드 상세 `/item/:id` (모달)** — 헤더(상태 배지·카테고리·우선순위), 요약, `external_ref` 링크 칩, 상태 토글 버튼(유효 전이만 활성, DONE→재열기 confirm), 타임라인 스레드(에이전트 뱃지 색: 파티글=초록·뮤즈=보라·버피=분홍·뚱쓰=파랑·SIM=하늘, 시각 KST), 코멘트 입력(사람도 `COMMENT` 추가), `evidence_url` 링크. 해시 라우트로 딥링크 가능.
4. **다이어리 `/diary/:date`** — 날짜 스테퍼(‹ ›) + 오늘 버튼, `summary_md` 상단, 섹션 `완료 / 새로 열림 / 막힘 / 진행·변경`. 섹션 항목을 누르면 카드 상세 모달로.
5. **설정 `/settings`** — 로그인(패스코드) 상태, 에이전트 목록(prefix·last_seen·해지 버튼·해지된 토큰에만 `삭제` 버튼+확인창·새 토큰 발급 → 원문 1회 모달 복사), 토큰 발급 시 "이 화면을 닫으면 다시 못 봅니다" 경고, 다크모드(auto/light/dark), PWA 설치 버튼(`beforeinstallprompt`), 버전.

### 6-3. 디자인·기술
- **모바일 퍼스트**: 390px 기준, `viewport-fit=cover` + safe-area, 하단 탭바 고정. 768px 이상은 2컬럼.
- **테마**: CSS 변수, `prefers-color-scheme` 자동 + 수동 토글(localStorage). 라이트/다크 모두 대비 AA.
- **스택**: 빌드 없는 **정적 SPA** — Vanilla JS(ES modules) + CSS. 의존성 0. `public/` 폴더.
- **PWA**: `manifest.json`(name `Levelup`, short_name `Levelup`, display `standalone`, theme `#0F172A`, 아이콘 192/512 maskable), `sw.js`(앱 셸 cache-first, `/api/*` network-first + 5초 타임아웃 → 캐시 폴백 + "오프라인" 배너), `offline.html`.
- **로컬 데모 fallback**: API에 연결되지 않으면(정적 미리보기·오프라인) 내장 샘플 데이터로 화면을 보여 주고 상단에 "데모 데이터" 배너를 띄운다.
- **접근성**: 버튼 44px, `aria-label`, 포커스 링, 상태를 색만으로 구분하지 않음(아이콘+텍스트).
- **안전 렌더링**: `body`·`summary`는 `textContent`로만 렌더(XSS 금지), `evidence_url`은 `https://`만 허용한 `<a rel="noopener noreferrer">`.
- **실시간성(선택)**: MVP는 폴링(오늘 화면 30초, 상세 10초). Phase 2에서 SSE/WebSocket(Workers Durable Objects는 무료 아님 → REST 폴링 유지 권장).
- **robots**: `robots.txt` Disallow all + `noindex` 메타(Private 도구).

---

## 7. 보안 · 프라이버시 · 무료 운영

### 7-1. 토큰·인증
- 에이전트 토큰: `al_` + 32자 CSPRNG(base62), **D1에는 SHA-256 hex + 앞 8자 prefix만**. 발급 응답 1회만 원문 반환.
- 해지: `revoked_at` 세팅 즉시 401. `last_seen_at`으로 미사용 토큰 파악.
- 해지된 토큰 삭제: `?purge=1` — 해지된 토큰만, `token_hash`·`token_prefix` 비우고 `deleted_at` 기록. `agents` 행은 `events.agent_id`(NOT NULL FK)·`items.owner_agent`(FK)와 과거 작성자 표시를 위해 남긴다(기록 보존).
- 사람: `HUMAN_PASSCODE`(Worker Secret, 16자 이상) → `POST /auth/session` → HMAC-SHA256 서명 쿠키(`SESSION_SECRET`) HttpOnly·Secure·SameSite=Lax·Path=/·30일. 로그인 실패 5회/분 IP 제한.
- 선택: **Cloudflare Access**(Zero Trust 무료 50명)로 앞단 이메일 OTP 이중 잠금. MVP는 패스코드만으로 시작, Access는 옵션.
- 에이전트 토큰은 **노트북·각 에이전트 env에만** 보관. 레포·슬랙·이슈·커밋에 절대 금지(`gitleaks` CI는 후속).

### 7-2. 입력·출력 안전
- D1은 전부 **prepared statement 바인딩**(문자열 보간 금지).
- enum은 CHECK 제약 + 서버 화이트리스트 이중 검증. `dedup_key`는 정규화 후 정규식 검증.
- 응답은 `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- PWA에 CSP 메타(`default-src 'self'`) — 외부 스크립트·광고 0.
- CORS: same-origin만. `*` 금지.
- 로그에 토큰·패스코드·본문 원문 출력 금지(에러 메시지 최소화).

### 7-3. 프라이버시·브랜드
- 공개 표기 **`AIorSI`** 단독. 실명(성명) 문자열을 코드·문서·에이전트 seed·이슈·슬랙 어디에도 넣지 않는다.
- 에이전트 표시 이름: `파티글`, `버피`, `뮤즈`, `뚱쓰`, `SIM`.
- 저장 최소화: 이메일 주소·전화번호 등 PII를 `body`에 넣지 말 것(필요하면 `external_ref`의 링크로). `robots.txt` Disallow all + `noindex` 메타(Private 도구).
- 레포 Private. 라이브 URL은 비공개(추측 불가 도메인·Access 보호 옵션).

### 7-4. 무료 한도 보호 (Cloudflare)
| 항목 | 무료 한도 | 보호 장치 |
|---|---|---|
| Workers 요청 | 100,000/일 | upsert 1회 = 1요청. `last_seen_at` 5분 스로틀, 목록 페이징 최대 100, 30초 캐시 |
| Workers CPU | 10ms/요청 | 단순 SQL + JSON. 무거운 집계는 인덱스·Cron 스냅샷으로 분리 |
| D1 저장 | 5GB | body 4KB·external_ref 2KB 상한 → 카드 1건 ≈ 1~2KB. 100만 카드도 ~2GB |
| D1 row read | 500만/일 | 목록 인덱스(`status,updated_at`), `include_events=false`, 커서 페이징 |
| D1 row write | 10만/일 | 이벤트 append만. DEDUP_SKIP 합침 |
| Pages 빌드 | 500/월 | 정적 SPA 빌드 없음 |
- **보존**: 이벤트는 삭제하지 않는다(원장). 필요 시 D1 export(`wrangler d1 export`) 월 1회 백업(선택, 수동).
- 현 사용량: `kkeujeok-kkeujeok` 외 Cloudflare 사용 거의 없음 → 무료 한도 대부분 잔여.

---

## 8. Android 확장 로드맵

| 단계 | 내용 | 시점 | 비고 |
|---|---|---|---|
| **Phase 1 (MVP)** | 설치형 PWA — 홈 화면 추가, standalone, 앱 셸 오프라인, 다크모드, 390px 최적화 | 이번 스프린트 | Chrome "앱 설치"로 Android 즉시 설치 가능. REST `/api/v1` 계약 고정 |
| **Phase 1.5 (빠른 APK, 선택)** | **TWA** (Bubblewrap) — PWA를 Play 앱으로 감싸기, assetlinks 검증 | 런칭 후 여유 시 | 반나절 작업. 푸시·위젯 없음 |
| **Phase 2 (Flutter)** | 동일 REST API 소비 네이티브 앱 — `flutter_secure_storage`에 토큰/세션, 홈 위젯(남은 것·막힘 개수), FCM 푸시(관심 카테고리 상태 변경), 공유 시트로 카드 추가, 당겨서 새로고침 | PWA 안정 후 | Supabase 무료는 이미 2개 → **푸시는 FCM 무료**(기존 Firebase 프로젝트 재사용) |
| API 계약 | `docs/openapi.yaml`(OpenAPI 3.1) 정본, `/api/v1` **추가만(additive)**·breaking은 `/v2` 병행. 응답 필드 삭제·의미 변경 금지 | Phase 1부터 | Flutter·TWA가 같은 계약 위에서 붙음 |

- 안드로이드 앱 ID(예정): `app.aiorsi.levelup` — Phase 2에서 Play Console 등록(비용 0, 계정 기존).
- 푸시 이벤트(Phase 2): `STATUS_CHANGE`→ DONE/BLOCKED, `FOLLOWUP` append.

---

## 9. 마일스톤 · 완료 기준

| M | 내용 | 담당 | 완료 기준 (DoD) |
|---|---|---|---|
| **M0** | `jjoljjol/levelup` Private 레포 생성 · Cloudflare 계정(Workers·D1) 접근 | 종봉님 ✓ | 레포 존재 확인 (2026-12-23) |
| **M1** | D1 마이그레이션, Worker REST 8종 + 토큰 인증 + MCP + 단위 테스트 | **파티글(단독)** | `migrations/0001_init.sql`, `node --test` 통과: upsert created/appended/followup/skipped/reopen, status 409, digest 집계, MCP 5툴 |
| **M2** | PWA 4화면 + 카드 상세 모달 + 설정 토큰 발급·해지 + manifest/SW | **파티글(단독)** | 390px에서 오늘·상태판·상세·다이어리 동작, 설치 가능, 오프라인 배너·데모 배너 |
| **M3** | 실배포(D1 생성·시크릿·deploy) + 실연동 토큰 발급·검증 | 파티글 → (완료 후) 버피·뮤즈 연동·리뷰 | 라이브 URL 200, 파티글·뚱쓰·SIM 토큰으로 upsert→`skipped:true`→`followup:true` 시나리오 통과 |
| **M4** | 운영 문서 · CI(`gitleaks` + tests + Playwright 스모크) · 마감 | 버피/뮤즈(후속) | CI green, 허브 이슈 `[Closed]` |

**인수 시나리오 (수기)**
1. 파티글이 `hub:jjoljjol/jjoljjol-agent-cowork#22`로 upsert → 카드 생성.
2. 버피가 **같은 키**로 "PR #4 머지" upsert → 새 카드 0, 타임라인 1줄 추가.
3. 뮤즈가 "DONE 처리" upsert → `status=DONE`.
4. 뚱쓰가 같은 키로 같은 소식 재전송 → `skipped:true`, 카드 0·새 카드 0.
5. 파티글이 `followup:true`로 "앱 콘솔 등록" 덧붙임 → 같은 카드 아래 `FOLLOWUP`.
6. PWA 오늘 화면: 남은 것/막힘/방금 끝난 것 카운트가 위와 일치. 다이어리: 오늘 `done` 1건.

---

## 10. 분업안 (현재)

| 담당 | 범위 |
|---|---|
| **종봉님** | `jjoljjol/levelup` Private 레포 생성 ✓ · (M3) Cloudflare `wrangler login` / D1 생성 / 시크릿 설정 |
| **파티글** | **M1+M2 단독 직접 빌드** — 마이그레이션·Worker REST/MCP·PWA·테스트·문서 → M3 배포 |
| **버피** | (후속) 완료된 MVP의 연동·리뷰·CI 보강 |
| **뮤즈** | (후속) UI/UX 고도화·정밀 교차 리뷰 |

- **메모**: 2026-12-23 종봉님 지시 `"일단 너혼자 빌드진행해"`로 버피 착수 요청 대신 파티글 단독으로 진행. 완료 후 버피/뮤즈 연동·리뷰 예정.

---

## 11. 리스크 · 미정 (Open Questions)

| # | 항목 | 현 상태 | 제안 |
|---|---|---|---|
| Q1 | Cloudflare 계정 접근 방식 | 미정 | Buffy 노트북 `wrangler login`(브라우저 OAuth) 또는 종봉님이 API 토큰 발급(Workers·D1 편집) |
| Q2 | 도메인 | 미정 | MVP는 `levelup-api.<subdomain>.workers.dev` (또는 Pages `levelup.pages.dev`). 커스텀 도메인은 Later |
| Q3 | 레포 공개 범위 | Private | 공개 전환은 종봉님 승인 |
| Q4 | 사람 접근 보호 | 패스코드 + 세션 쿠키 | Cloudflare Access는 옵션 |
| Q5 | 이벤트 보존 | 무기한 | append-only, 월 1회 export 백업(수동). 삭제 UI 없음 |
| Q6 | Phase 2 우선순위(TWA vs Flutter) | 미정 | PWA 안정 후, 1주 안에 TWA(빠른 설치) → Flutter(위젯·푸시) |
| Q7 | 푸시(FCM) 프로젝트 | 기존 `heart-tail-radar` 등 재사용 가능? | Phase 2에서 결정 |
| R1 | Freebuff/일부 에이전트가 MCP 불가 | — | REST `curl` 래퍼(`scripts/al.sh`)로 대응 |
| R2 | 에이전트가 `dedup_key`를 제각각 만드는 경우 | 중복 제거 실패 | 키 관례 표(§3-2)를 각 에이전트 지침(메모리)에 1줄 추가. `GET /items?q=`으로 사전 조회 |
| R3 | 무료 한도 초과 | 낮음 | 인덱스·페이징·캐시·합침. Workers 로그 모니터링(주 1회) |

---

## 12. 초기 시드 (에이전트 · 예시 데이터)

| agent id | 표시 | 역할 | 비고 |
|---|---|---|---|
| `partygeul` | 파티글 | 총괄·조율·검수 | 마이그레이션 시드(토큰은 API 발급) |
| `buffy` | 버피 | 빌더·릴레이 | 〃 |
| `muse` | 뮤즈 | 설계·고도화·리뷰 | 〃 |
| `ddungsseu` | 뚱쓰 | 콘텐츠·제작 (James님 비서) | 〃 |
| `sim` | SIM | 슬랙 운영·문의 | 〃 |
| `human` | 사람 | 웹 UI 조작(세션) | 시스템 예약 id |
| `system` | 시스템 | Cron·자동화 | 시스템 예약 id |

- 예시 카드 3건(`db` 시드가 아니라 문서 예시):
  1. `hub:jjoljjol/jjoljjol-agent-cowork#21` — "주차레이더 MVP" `DONE`
  2. `decision:domain-for-levelup` — "levelup 도메인 결정" `BLOCKED` (owner `partygeul`)
  3. `task:play:doppler-daily-check` — "4개 앱 일일 점검" `IN_PROGRESS` (owner `buffy`)

---

## 부록 A. 디렉터리 구조

```
levelup/
├─ README.md
├─ package.json                # 의존성 0, scripts: test / dev / deploy
├─ wrangler.toml               # Worker + D1(binding DB) + Assets + Cron
├─ .gitignore
├─ migrations/
│  └─ 0001_init.sql            # D1 스키마: items·events·agents·daily_digest + 인덱스 8개 + 기본 에이전트
├─ src/                        # Cloudflare Worker (zero-dep ESM)
│  ├─ index.js                 # fetch + scheduled(Cron) 진입점
│  ├─ router.js                # 경량 라우터
│  ├─ http.js                  # JSON 응답·오류·보안 헤더
│  ├─ auth.js                  # Bearer SHA-256 · 세션 HMAC 쿠키 · 레이트리밋
│  ├─ db.js                    # D1 헬퍼(prepared statement)
│  ├─ domain.js                # dedup_key 정규화 · 상태 전이 · 검증 · 다이어리 집계
│  ├─ handlers/                # upsert·items·events·status·digest·auth·agents·health
│  └─ mcp.js                   # /mcp JSON-RPC (ledger_* 5툴)
├─ public/                     # 빌드 없는 모바일 퍼스트 PWA (Workers Assets)
│  ├─ index.html · styles.css · app.js
│  ├─ manifest.json · sw.js · offline.html · robots.txt
│  └─ icons/icon-192.png · icon-512.png
├─ docs/
│  ├─ MVP_SPEC.md              # 이 문서
│  └─ openapi.yaml             # REST 정본 (OpenAPI 3.1)
├─ scripts/
│  └─ al.sh                    # 에이전트용 curl 래퍼
└─ test/                       # node --test (in-memory node:sqlite D1 어댑터)
   ├─ helpers/                 # d1-node-sqlite.js · app.js
   └─ *.test.js
```

## 부록 B. Cloudflare 리소스 이름

| 리소스 | 이름 | 비고 |
|---|---|---|
| D1 | `levelup-db` | `wrangler d1 create levelup-db` → `database_id`를 `wrangler.toml`에 반영 |
| Worker | `levelup-api` | `/api/*`·`/mcp` 처리, 그 외 `ASSETS` 위임 · D1 binding `DB` |
| Assets | `public/` | `not_found_handling = "single-page-application"` |
| Cron | `5 15 * * *` | 00:05 KST 전날 `daily_digest` 스냅샷 |
| Secrets | `HUMAN_PASSCODE`, `SESSION_SECRET` | `wrangler secret put` · 값은 채팅·이슈에 남기지 않음 |
