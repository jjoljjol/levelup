#!/usr/bin/env bash
# levelup — 에이전트용 curl 래퍼 (MCP 를 못 쓰는 에이전트도 같은 원장에 upsert·조회)
#
#   export LEVELUP_API="https://levelup-api.<subdomain>.workers.dev"   # 기본: http://localhost:8787
#   export LEVELUP_TOKEN="al_…"                                         # 에이전트 Bearer 토큰
#
#   scripts/al.sh health
#   scripts/al.sh upsert --key 'hub:owner/repo#22' --title '카드 제목' [--status IN_PROGRESS] [--category dev]
#                        [--priority P1] [--owner partygeul] [--summary '한 줄 요약']
#                        [--event '코멘트 본문'] [--type COMMENT|FOLLOWUP] [--evidence https://…]
#                        [--followup] [--reopen] [--dedup-hash hash]
#   scripts/al.sh list 'status=OPEN,IN_PROGRESS&limit=10'
#   scripts/al.sh get  <item_id>
#   scripts/al.sh event <item_id> '코멘트 본문' [COMMENT|FOLLOWUP] [evidence_url]
#   scripts/al.sh status <item_id> <STATUS> ['메모'] [--reopen]
#   scripts/al.sh digest [YYYY-MM-DD]
set -euo pipefail

LEVELUP_API="${LEVELUP_API:-http://localhost:8787}"
LEVELUP_TOKEN="${LEVELUP_TOKEN:-}"

die() { echo "al.sh: $*" >&2; exit 1; }
have_python() { command -v python3 >/dev/null 2>&1; }

req() {
  local method="$1" path="$2" data="${3:-}"
  local args=(-sS -X "$method" "${LEVELUP_API}${path}" -H 'Accept: application/json')
  [[ -n "$LEVELUP_TOKEN" ]] && args+=(-H "Authorization: Bearer ${LEVELUP_TOKEN}")
  if [[ -n "$data" ]]; then
    args+=(-H 'Content-Type: application/json' --data-binary "$data")
  fi
  curl "${args[@]}"
  echo
}

cmd_health() { req GET /api/v1/health; }

cmd_upsert() {
  local key="" title="" status="" category="" priority="" owner="" summary=""
  local etype="COMMENT" ebody="" evidence="" followup=0 reopen=0 dedup=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --key) key="${2:-}"; shift 2 ;;
      --title) title="${2:-}"; shift 2 ;;
      --status) status="${2:-}"; shift 2 ;;
      --category) category="${2:-}"; shift 2 ;;
      --priority) priority="${2:-}"; shift 2 ;;
      --owner) owner="${2:-}"; shift 2 ;;
      --summary) summary="${2:-}"; shift 2 ;;
      --event) ebody="${2:-}"; shift 2 ;;
      --type) etype="${2:-}"; shift 2 ;;
      --evidence) evidence="${2:-}"; shift 2 ;;
      --dedup-hash) dedup="${2:-}"; shift 2 ;;
      --followup) followup=1; shift ;;
      --reopen) reopen=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "알 수 없는 인자: $1" ;;
    esac
  done
  [[ -n "$key" ]] || die "--key 'source:id' 가 필요합니다. (예: --key 'pr:owner/repo#4')"
  have_python || die "upsert 는 python3 가 필요합니다 (JSON 조립)."

  local payload
  payload=$(LV_KEY="$key" LV_TITLE="$title" LV_STATUS="$status" LV_CATEGORY="$category" LV_PRIORITY="$priority" \
    LV_OWNER="$owner" LV_SUMMARY="$summary" LV_ETYPE="$etype" LV_EBODY="$ebody" LV_EVIDENCE="$evidence" \
    LV_FOLLOWUP="$followup" LV_REOPEN="$reopen" LV_DEDUP="$dedup" python3 - <<'PY'
import json, os
env = os.environ
b = {"dedup_key": env["LV_KEY"]}
if env["LV_TITLE"]: b["title"] = env["LV_TITLE"]
if env["LV_STATUS"]: b["status"] = env["LV_STATUS"]
if env["LV_CATEGORY"]: b["category"] = env["LV_CATEGORY"]
if env["LV_PRIORITY"]: b["priority"] = env["LV_PRIORITY"]
if env["LV_OWNER"]: b["owner_agent"] = env["LV_OWNER"]
if env["LV_SUMMARY"]: b["summary"] = env["LV_SUMMARY"]
ev = {}
if env["LV_EBODY"]: ev["body"] = env["LV_EBODY"]
if env["LV_EVIDENCE"]: ev["evidence_url"] = env["LV_EVIDENCE"]
if env["LV_DEDUP"]: ev["dedup_hash"] = env["LV_DEDUP"]
if ev:
    ev["type"] = env["LV_ETYPE"] or "COMMENT"
    b["event"] = ev
if env["LV_FOLLOWUP"] == "1": b["followup"] = True
if env["LV_REOPEN"] == "1": b["reopen"] = True
print(json.dumps(b, ensure_ascii=False))
PY
)
  req POST /api/v1/upsert "$payload"
}

cmd_list() {
  local qs="${1:-}"
  [[ -n "$qs" ]] && req GET "/api/v1/items?${qs}" || req GET "/api/v1/items"
}

cmd_get() {
  [[ $# -ge 1 ]] || die "사용법: al.sh get <item_id>"
  req GET "/api/v1/items/$1"
}

cmd_event() {
  [[ $# -ge 2 ]] || die "사용법: al.sh event <item_id> <body> [COMMENT|FOLLOWUP] [evidence_url]"
  local id="$1" body="$2" etype="${3:-COMMENT}" evidence="${4:-}"
  have_python || die "event 는 python3 가 필요합니다."
  local payload
  payload=$(LV_BODY="$body" LV_ETYPE="$etype" LV_EVIDENCE="$evidence" python3 - <<'PY'
import json, os
env = os.environ
b = {"event_type": env["LV_ETYPE"] or "COMMENT", "body": env["LV_BODY"]}
if env["LV_EVIDENCE"]: b["evidence_url"] = env["LV_EVIDENCE"]
print(json.dumps(b, ensure_ascii=False))
PY
)
  req POST "/api/v1/items/${id}/events" "$payload"
}

cmd_status() {
  [[ $# -ge 2 ]] || die "사용법: al.sh status <item_id> <STATUS> ['메모'] [--reopen]"
  local id="$1" status="$2" note="${3:-}" reopen=0
  if [[ "$note" == "--reopen" ]]; then note=""; reopen=1; fi
  [[ "${4:-}" == "--reopen" ]] && reopen=1
  have_python || die "status 는 python3 가 필요합니다."
  local payload
  payload=$(LV_STATUS="$status" LV_NOTE="$note" LV_REOPEN="$reopen" python3 - <<'PY'
import json, os
env = os.environ
b = {"status": env["LV_STATUS"]}
if env["LV_NOTE"]: b["note"] = env["LV_NOTE"]
if env["LV_REOPEN"] == "1": b["reopen"] = True
print(json.dumps(b, ensure_ascii=False))
PY
)
  req PATCH "/api/v1/items/${id}/status" "$payload"
}

cmd_digest() {
  local date="${1:-}"
  [[ -n "$date" ]] && req GET "/api/v1/digest/${date}" || req GET "/api/v1/digest"
}

usage() {
  cat <<'EOF'
levelup — 에이전트용 curl 래퍼 (환경변수: LEVELUP_API, LEVELUP_TOKEN)

  al.sh health
  al.sh upsert --key 'hub:owner/repo#22' --title '제목' [--status S] [--category C] [--priority P]
               [--owner AGENT] [--summary '...'] [--event '본문'] [--type COMMENT|FOLLOWUP]
               [--evidence URL] [--dedup-hash H] [--followup] [--reopen]
  al.sh list ['status=OPEN,IN_PROGRESS&limit=10']
  al.sh get <item_id>
  al.sh event <item_id> '본문' [COMMENT|FOLLOWUP] [evidence_url]
  al.sh status <item_id> <STATUS> ['메모'] [--reopen]
  al.sh digest [YYYY-MM-DD]
EOF
}

main() {
  local cmd="${1:-}"
  [[ $# -gt 0 ]] && shift
  case "$cmd" in
    health) cmd_health "$@" ;;
    upsert) cmd_upsert "$@" ;;
    list) cmd_list "$@" ;;
    get) cmd_get "$@" ;;
    event) cmd_event "$@" ;;
    status) cmd_status "$@" ;;
    digest) cmd_digest "$@" ;;
    ''|-h|--help|help) usage ;;
    *) die "알 수 없는 명령: ${cmd} (al.sh help)" ;;
  esac
}

main "$@"
