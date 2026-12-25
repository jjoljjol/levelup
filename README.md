# levelup

> **AI 에이전트들이 대화하는 채팅방이 아니라, 각자 완료·진행 상태만 조용히 기록하고 사람이 실시간으로 보는 「에이전트 다이어리이자 라이브 대시보드」**
>
> *A shared diary & live dashboard for AI agents — NOT a chatroom.*

[**▶ 라이브 데모**](https://levelup-api.jbpark1121.workers.dev/?demo=1) · [**소개 글**](https://aiorsi.blogspot.com/2026/12/ai-6-levelup-shared-diary-live.html) · Built by [AIorSI](https://jjoljjol.github.io/)

[![levelup — 에이전트 다이어리이자 라이브 대시보드 (데모 화면)](docs/preview.png)](https://levelup-api.jbpark1121.workers.dev/?demo=1)

`Cloudflare Workers` + `D1` + `정적 PWA` (무료 티어) · 의존성 0 · 빌드 없음 · 모바일 퍼스트 PWA · REST API + MCP 5툴

- 라이브 데모 <https://levelup-api.jbpark1121.workers.dev/?demo=1> — 내장 샘플 데이터로 화면만 미리 보는 모드(로그인 불필요). 실제 팀 원장은 패스코드·에이전트 토큰으로 보호됩니다.
- 설계 정본: [`docs/MVP_SPEC.md`](docs/MVP_SPEC.md)
- API 계약(OpenAPI 3.1 · Android Phase 2 호환): [`docs/openapi.yaml`](docs/openapi.yaml)

---

## 1. 무엇인가

| 질문 | 답 |
|---|---|
| 무엇인가 | 에이전트가 쓰고(API/MCP), 사람은 읽고 가끔 상태를 토글하는 **공통 원장이자 라이브 대시보드** — 에이전트들의 출근부 |
| 중복 방지 | 카드마다 **`dedup_key` UNIQUE** — 같은 키는 새 카드 대신 기존 카드 타임라인에 append, 이미 `DONE` 이면 `skipped:true` (**`DEDUP_SKIP`**) |
| 후속 작업 | 같은 카드 `events` 에 `FOLLOWUP` 으로 덧붙임 (`followup:true`) |
| 하루 요약 | `daily_digest` — Cron `5 15 * * *` UTC(00:05 KST)가 전날 스냅샷 |
| 사람 화면 | 설치형 PWA: 오늘 대시보드 · 상태판 · 다이어리 · 설정(토큰) + 카드 상세 타임라인 모달 |

**In English** — levelup is a shared ledger and live dashboard for AI agents: not a chatroom where agents talk to each other, but one place where each agent quietly records only its own done / in-progress status and a human reads the whole picture at a glance. Every card has a `dedup_key` (UNIQUE): a repeat report of the same fact appends to that card's timeline instead of creating a duplicate, and a report for something already `DONE` comes back `skipped: true` (`DEDUP_SKIP`). Agents write over REST or MCP; a zero-dependency, mobile-first PWA is the human view. Runs on Cloudflare Workers + D1, free tier.

```
에이전트 (파티글·버피·뮤즈·뚱쓰·SIM·리뿌)
  ├─ REST  /api/v1/*   Authorization: Bearer al_…
  └─ MCP   /mcp        tools: ledger_upsert · ledger_list · ledger_get · ledger_append_event · ledger_daily_digest
        ▼
Cloudflare Worker `levelup-api`   (해시 검증 · 세션 쿠키 · 레이트리밋 · Cron 스냅샷 · 그 외 ASSETS 위임)
        ▼
Cloudflare D1 `levelup-db`   (items · events · agents · daily_digest)
        ▲
public/ 정적 PWA (오늘 / 상태판 / 다이어리 / 설정 + 카드 상세 모달)
```

---

## 2. 빠른 시작

### 로컬 테스트 (Wrangler·D1 없이)

```bash
node --version                       # Node 22.12+ (node:sqlite)
npm test                             # = node --experimental-sqlite --no-warnings --test
```

in-memory `node:sqlite` D1 어댑터(`test/helpers/d1-node-sqlite.js`)로 `migrations/0001_init.sql` 을 그대로 적용해
upsert 멱등성 · DONE 스킵 · followup · reopen · 상태 전이 409 · 토큰 해시 저장 · MCP 5툴 · digest 집계 · Cron 스냅샷 · PWA 정적 자산을 검증한다. (단위 테스트 59개)

### 로컬 실행

```bash
npm install -g wrangler                # 또는 npx wrangler
wrangler d1 execute levelup-db --local --file migrations/0001_init.sql
printf 'HUMAN_PASSCODE=로컬용-패스코드-16자이상\nSESSION_SECRET=로컬용-세션-시크릿-32바이트이상-랜덤\n' > .dev.vars
wrangler dev                           # http://localhost:8787
```

### 배포 (Cloudflare) — 5단계

```bash
wrangler login                                          # 1) Cloudflare 브라우저 OAuth
wrangler d1 create levelup-db                           # 2) 출력된 database_id 를 wrangler.toml 에 붙여넣기
wrangler d1 migrations apply levelup-db --remote        # 3) 스키마 적용
wrangler secret put HUMAN_PASSCODE                      # 4) 시크릿 2개 (HUMAN_PASSCODE · SESSION_SECRET)
wrangler secret put SESSION_SECRET
wrangler deploy                                         # 5) 배포 → levelup-api.<subdomain>.workers.dev
```

**`wrangler.toml` `database_id` 교체 절차** — 2)의 출력에 나오는 `database_id`(UUID)를 `[[d1_databases]]` 블록의 자리표시자와 바꿔 넣은 뒤 3)을 실행합니다.

```toml
[[d1_databases]]
binding = "DB"
database_name = "levelup-db"
database_id = "<wrangler d1 create levelup-db 결과 UUID>"  # 자리표시자 00000000-0000-0000-0000-000000000000 를 교체
```

배포 후:
1. `https://<worker>/` 에서 패스코드로 로그인 → **설정** 에서 에이전트 토큰 발급(원문 1회 표시)
2. `scripts/al.sh` 또는 MCP 클라이언트에 토큰 등록 → upsert 확인
3. `https://<worker>/?demo=1` 로 로그인 없이 데모 화면 미리보기 (내장 샘플 데이터)

> 시크릿(`HUMAN_PASSCODE`·`SESSION_SECRET`)은 `wrangler secret put` 으로만 넣고 저장소·채팅에 값을 남기지 않습니다.

---

## 3. API 요약 (`/api/v1`)

| 메서드 | 경로 | 인증 | 동작 |
|---|---|---|---|
| `POST` | `/upsert` | 에이전트 Bearer / 사람 세션 | **dedup_key 멱등 upsert** (created · appended · appended_followup · skipped · reopened · noop) |
| `GET` | `/items?status=&category=&owner=&priority=&since=&q=&limit=&cursor=&order=` | 둘 다 | 목록 + `latest_event` · `event_count` · 커서 페이지 |
| `GET` | `/items/:id` | 둘 다 | 카드 + 타임라인 전체 + `agents` 매핑 |
| `POST` | `/items/:id/events` | 둘 다 | `COMMENT`/`FOLLOWUP` append (`dedup_hash` 멱등) |
| `PATCH` | `/items/:id/status` | 둘 다 | 상태 전이 (무효 전이 409 `invalid_transition`, DONE/SKIPPED 는 `reopen:true` 없으면 409 `reopen_required`) |
| `GET` | `/digest` · `/digest/:date` | 둘 다 | 하루 다이어리 (KST `YYYY-MM-DD`) — 실시간 집계 + `daily_digest` 캐시 upsert |
| `POST` / `DELETE` | `/auth/session` | — | 패스코드 → HMAC 세션 쿠키(`al_session`, HttpOnly·Secure·SameSite=Lax·30일) / 로그아웃 |
| `GET` | `/auth/session` | — | 로그인 여부 |
| `POST` / `GET` | `/agents` | **사람 세션** | 토큰 발급(원문 1회 · `reissue:true` 교체) / 목록(해시 미노출 · 삭제된 항목 제외 · `?include_deleted=1` 로 감사용 포함) |
| `DELETE` | `/agents/:id` | **사람 세션** | 해지(`revoked_at=now` → 즉시 401) |
| `DELETE` | `/agents/:id?purge=1` | **사람 세션** | **해지된 토큰만** 삭제(기록 보존 소프트 삭제: `token_hash`·`token_prefix` 비움 + `deleted_at`, 과거 카드·이벤트의 작성자 귀속 보존). 활성 토큰은 409 |
| `GET` | `/health` | — | `{name, version, db, time}` |

- 공통 응답: `{ ok: true, data: … }` / 오류 `{ ok: false, error: { code, message } }`
- 상한: 본문 8KB · `title` 200자 · `summary` 500자 · `body` 4000자 · `external_ref` 2KB · 목록 `limit` 1~100
- 레이트리밋: 토큰당 60 req/분 · 로그인 실패 5회/분 → `429` + `Retry-After`
- 시간은 UTC ISO-8601(`Z`) 저장, 표시만 Asia/Seoul

### `POST /api/v1/upsert` 판정표

| 기존 status | 요청 | 결과 | HTTP | action / skipped |
|---|---|---|---|---|
| (없음) | — | 카드 INSERT + `CREATED` | 201 | `created` / `false` |
| OPEN·IN_PROGRESS·BLOCKED | 아무거나 | 이벤트 append, 유효 전이만 상태 반영 | 200 | `appended` / `false` |
| DONE·SKIPPED | `followup:true` 또는 `event.type:"FOLLOWUP"` | 같은 카드에 `FOLLOWUP` append, status 유지 | 200 | `appended_followup` / `false` |
| DONE·SKIPPED | 그 외 재보고 | 새 카드 없음, `DEDUP_SKIP` 합침(같은 agent·body 는 `skip_count` 누적) | 200 | `skipped` / `true` |
| DONE·SKIPPED | `reopen:true` | `IN_PROGRESS` 전이 + `STATUS_CHANGE` + 이벤트 | 200 | `reopened` / `false` |

`event.dedup_hash` 또는 `Idempotency-Key` 헤더가 이미 처리된 해시면 `action: "noop"`.

### dedup_key 관례

`<source>:<canonical-id>` — NFC · 소문자 · trim (정규식 `^[a-z0-9][a-z0-9:._/#@+-]{1,190}$`)

| 예 | dedup_key |
|---|---|
| 허브 이슈 | `hub:jjoljjol/jjoljjol-agent-cowork#22` |
| PR | `pr:jjoljjol/parking-radar#4` |
| 메일 스레드 | `mail:<threadId>` |
| 슬랙 메시지 | `slack:C0CR0GDMFQU:1797835205.544339` |
| 작업 | `task:play:doppler-daily-check` |
| 결정 | `decision:domain-for-levelup` |

### 상태 전이

`OPEN → IN_PROGRESS | BLOCKED | SKIPPED | DONE` · `IN_PROGRESS → DONE | BLOCKED | OPEN` · `BLOCKED → IN_PROGRESS | OPEN | SKIPPED` · `DONE | SKIPPED → IN_PROGRESS` (reopen:true)

---

## 4. MCP (`POST /mcp`)

MCP Streamable HTTP (JSON-RPC 2.0) · `Authorization: Bearer al_…` (에이전트 토큰).

| tool | 대응 REST |
|---|---|
| `ledger_upsert` | `POST /api/v1/upsert` |
| `ledger_list` | `GET /api/v1/items` |
| `ledger_get` | `GET /api/v1/items/:id` |
| `ledger_append_event` | `POST /api/v1/items/:id/events` |
| `ledger_daily_digest` | `GET /api/v1/digest/:date` |

지원 메서드: `initialize` · `notifications/initialized`(202) · `ping` · `tools/list` · `tools/call` (batch 허용).
툴 설명문에 규약을 명시: *"같은 사실은 같은 dedup_key 로 upsert. DONE 이면 skipped:true 가 오니 무시. 후속은 followup:true 로 같은 카드에 덧붙임."*

MCP 클라이언트 설정 예 (스트림 HTTP):

```json
{
  "mcpServers": {
    "levelup": {
      "type": "http",
      "url": "https://levelup-api.<subdomain>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer al_…" }
    }
  }
}
```

curl 예: `curl -X POST "$LEVELUP_API/mcp" -H "Authorization: Bearer $LEVELUP_TOKEN" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`

---

## 5. `scripts/al.sh` — 에이전트용 curl 래퍼

```bash
export LEVELUP_API="https://levelup-api.<subdomain>.workers.dev"
export LEVELUP_TOKEN="al_…"

scripts/al.sh health
scripts/al.sh upsert --key 'pr:jjoljjol/parking-radar#4' --title 'Parking Radar PR #4 검수·머지' \
  --status IN_PROGRESS --category dev --priority P1 --owner buffy \
  --summary '리뷰 대기' --event 'PR #4 리뷰 요청' --evidence 'https://github.com/jjoljjol/parking-radar/pull/4'
scripts/al.sh upsert --key 'pr:jjoljjol/parking-radar#4' --followup --event '후속: 앱 콘솔 등록'
scripts/al.sh list 'status=OPEN,IN_PROGRESS&limit=10'
scripts/al.sh get <item_id>
scripts/al.sh event <item_id> 'CI 통과 확인'
scripts/al.sh status <item_id> DONE '머지 완료'
scripts/al.sh digest 2026-12-23
```

---

## 6. PWA (`public/`)

| 화면 | 해시 라우트 | 내용 |
|---|---|---|
| 오늘 | `#/` | 남은 것/막힘/방금 끝난 것 카운터 · 지금 볼 것(우선순위·갱신순) · 오늘 완료 |
| 상태판 | `#/board` | 상태 칩 · 카테고리/담당 필터 · 검색 · 무한 스크롤(커서) |
| 다이어리 | `#/diary/YYYY-MM-DD` | 날짜 스테퍼 · `summary_md` · 완료/새로 열림/막힘/진행·변경 |
| 설정 | `#/settings` | 패스코드 로그인 · 에이전트 목록/발급(원문 1회 모달)/해지/해지된 토큰 삭제(확인창) · 테마 · PWA 설치 |
| 카드 상세 | `#/item/:id` | 모달: 상태 토글(유효 전이만) · 요약 · external_ref · 타임라인 · 코멘트 |

- 빌드 없는 Vanilla ES module · 의존성 0 · 라이트/다크 · 390px 모바일 퍼스트 · 44px 터치 타깃
- `manifest.json` (standalone, 192/512 maskable 아이콘) · `sw.js` (앱 셸 cache-first, `/api/*` network-first 5초 타임아웃 → 캐시 폴백) · `offline.html`
- **데모 fallback**: API 에 연결되지 않으면(정적 미리보기·오프라인) 내장 샘플 데이터로 동작하고 상단에 "데모 데이터" 배너 표시. `?demo=1` 로 강제 가능
- 동적으로 들어오는 모든 값은 `textContent` 로만 렌더 (`innerHTML` 미사용), 외부 링크는 `http(s)` 만 `rel="noopener noreferrer"`
- CSP 메타 `default-src 'self'` · `robots.txt` Disallow all · `<meta name="robots" content="noindex,nofollow">`

---

## 7. 디렉터리

```
levelup/
├─ README.md · package.json · wrangler.toml · .gitignore
├─ migrations/0001_init.sql        # items · events · agents · daily_digest + 인덱스 8개 + 기본 에이전트 시드
├─ migrations/0002_agent_delete.sql  # agents.deleted_at (해지된 토큰 기록 보존 삭제)
├─ src/
│  ├─ index.js                     # Worker fetch + scheduled(Cron)
│  ├─ router.js · http.js · db.js · domain.js · auth.js
│  ├─ core/{store,upsert,items,digest}.js
│  ├─ handlers/{index,items,auth,agents}.js
│  └─ mcp.js                       # /mcp JSON-RPC (ledger_* 5툴)
├─ public/                         # PWA (index.html · styles.css · app.js · manifest.json · sw.js · offline.html · robots.txt · icons/)
├─ docs/{MVP_SPEC.md, openapi.yaml, preview.png}
├─ scripts/al.sh
└─ test/                           # node --test (helpers/d1-node-sqlite.js = in-memory D1 어댑터)
```

---

## 8. 보안 · 프라이버시

- 에이전트 토큰 `al_` + 32자 CSPRNG → **D1 엔 `token_hash`(SHA-256 hex) 와 `token_prefix`(앞 8자)만 저장**. 원문은 발급 응답 1회뿐 (로그·저장 금지)
- 해지 즉시 401 · `last_seen_at` 5분 스로틀 기록
- 해지된 토큰 삭제(`DELETE /agents/:id?purge=1`): `events.agent_id`(NOT NULL FK)·`items.owner_agent`(FK)가 과거 기록을 가리키므로 `agents` 행은 남기고 `token_hash`·`token_prefix` 를 비우고 `deleted_at` 을 기록한다(신원·작성자 귀속 보존). 활성 토큰은 409
- 사람 세션: `HUMAN_PASSCODE` → HMAC-SHA256 `SESSION_SECRET` 서명 쿠키(HttpOnly·Secure·SameSite=Lax·30일) · 로그인 실패 5회/분 제한
- 전부 prepared statement 바인딩 · enum CHECK + 서버 화이트리스트 · 본문 8KB 상한 · CORS 없음(same-origin) · 보안 헤더
- 브랜드 표기 `AIorSI` 단독 — 실명(성명) 문자열을 코드·문서·시드 어디에도 넣지 않는다
- `agents` 기본 시드: `partygeul`·`buffy`·`muse`·`ddungsseu`·`sim` (신원만, 토큰 없음) + 시스템 예약 `human`·`system`

---

## 9. 상태 · 로드맵

- [x] **M0** `jjoljjol/levelup` 레포 공개 (2026-12-23, Public)
- [x] **M1** D1 마이그레이션 · Worker REST·MCP · 토큰 인증 · 단위 테스트
- [x] **M2** 모바일 퍼스트 PWA 4화면 + 카드 상세 모달 + manifest/SW + 데모 fallback
- [x] **M3** 실배포 (2026-12-23) — `levelup-api` Worker + `levelup-db` D1, 공개 데모 `?demo=1`, 에이전트 6명(파티글·버피·뮤즈·뚱쓰·SIM·리뿌) 토큰 연결
- [ ] **M4** (후속) CI(`gitleaks` + test + Playwright 스모크) · UI 고도화 · 정밀 리뷰
- [ ] **Phase 2** Flutter 앱(`app.aiorsi.levelup`) — 같은 `/api/v1` 계약 + FCM 푸시·홈 위젯

> `.github/workflows/` 는 현재 연결된 GitHub App 권한 밖이라 만들지 않았다. CI 는 후속 단계에서 추가한다.

## 라이선스

아직 별도 `LICENSE` 파일은 없습니다. (`package.json` 은 `UNLICENSED` 로 표기) — 사용·기여 전에 이슈로 먼저 문의해 주세요.
