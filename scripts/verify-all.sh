#!/bin/bash
# macOS only. Runs against freshly created synthetic data. Nothing is installed.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
test "$(uname -s)" = Darwin
node --test scripts/workflows.test.mjs
: "${PAPERCLIP_ENTRY:?Set PAPERCLIP_ENTRY to the absolute path of paperclipai/dist/index.js}"
: "${SLIDES_SKILL:?Set SLIDES_SKILL to the local Presentations skill directory}"
RUNTIME="${RUNTIME:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies}"
test -f "$PAPERCLIP_ENTRY"
test -f "$HOME/.ollama/models/manifests/registry.ollama.ai/library/deepseek-r1/8b"
"$RUNTIME/node/bin/node" --check scripts/verify-slides.mjs
"$RUNTIME/node/bin/node" scripts/verify-slides.mjs "$RUNTIME" "$SLIDES_SKILL"
for port in 46373 46374 54329; do
  if /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN; then echo "Port in use: $port"; exit 1; fi
done
lab=$(mktemp -d /private/tmp/coworker-run.XXXXXXXX)
echo "Lab $lab"
mkdir "$lab/home" "$lab/tmp" "$lab/offline"
board_pid=
model_pid=
stop_service(){
  local pid=$1
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
}
cleanup(){
  stop_service "$board_pid"
  stop_service "$model_pid"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
wait_ready(){
  for ((i=0; i<120; i++)); do
    kill -0 "$1" || return 1
    if /usr/bin/curl -q --noproxy '*' -fs --max-time 2 "$2" >/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
start_board(){
  env -i HOME="$lab/home" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin:/usr/sbin:/sbin" \
    TMPDIR="$lab/tmp" LC_ALL=en_US.UTF-8 USER="$(id -un)" PAPERCLIP_HOME="$lab/board" DO_NOT_TRACK=1 \
    node "$PAPERCLIP_ENTRY" up --data-dir "$lab/board" --bind loopback -p 46373 \
    --company-name CoWorker-Test --no-context >>"$lab/board.log" 2>&1 &
  board_pid=$!
  wait_ready "$board_pid" http://127.0.0.1:46373/api/health
}
env -i HOME="$lab/offline" PATH=/usr/bin:/bin:/usr/sbin:/sbin OLLAMA_HOST=127.0.0.1:46374 \
  OLLAMA_NO_CLOUD=1 OLLAMA_MODELS="$HOME/.ollama/models" OLLAMA_NUM_PARALLEL=2 OLLAMA_CONTEXT_LENGTH=2048 \
  /usr/local/bin/ollama serve >"$lab/offline.log" 2>&1 &
model_pid=$!
wait_ready "$model_pid" http://127.0.0.1:46374/api/tags
start_board
company=$(/usr/bin/curl -q --noproxy '*' -fsS http://127.0.0.1:46373/api/companies | node -p 'JSON.parse(require("fs").readFileSync(0))[0].id')
suite(){ node scripts/verify-suite.mjs 46373 "$company" "$@"; }
suite prepare | tee "$lab/prepare.log"
root=$(head -1 "$lab/prepare.log")
[[ "$root" =~ ^/private/tmp/coworker-suite-[a-zA-Z0-9]{6}$ ]]
stop_service "$model_pid"
model_pid=
suite arm "$root" | tee "$lab/arm.log"
stop_service "$board_pid"
board_pid=
if /usr/sbin/lsof -nP -iTCP:46373 -iTCP:54329 -sTCP:LISTEN; then exit 1; fi
node -e 'const delay=Date.parse(require(process.argv[1]).at)-Date.now();if(!(delay>0&&delay<120000))process.exit(1);setTimeout(()=>{},delay+2500)' "$root/timer.json"
start_board
suite resume "$root" | tee "$lab/resume.log"
stop_service "$board_pid"
board_pid=
if /usr/sbin/lsof -nP -iTCP:46373 -iTCP:46374 -iTCP:54329 -sTCP:LISTEN; then exit 1; fi
echo "PASS synthetic regression $root"
