#!/bin/bash
# Only generated data. Requires Node 24, macOS sandbox-exec, previously installed Paperclip and model.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${PAPERCLIP_ENTRY:?absolute path to the installed paperclipai/dist/index.js}"
[[ "$PAPERCLIP_ENTRY" = /* && -f "$PAPERCLIP_ENTRY" ]]
test "$(uname -s)" = Darwin
test -x /usr/bin/sandbox-exec
test -f "$HOME/.ollama/models/manifests/registry.ollama.ai/library/deepseek-r1/8b"
node -e 'require("node:assert/strict").equal(require(require("path").resolve(process.argv[1],"../../package.json")).version,"2026.1207.0")' "$PAPERCLIP_ENTRY"
function check_ports(){
  if /usr/sbin/lsof -nP -iTCP:46381 -iTCP:46382 -iTCP:54329 -sTCP:LISTEN; then return 1; fi
}
check_ports
lab=$(mktemp -d /private/tmp/coworker-dev.XXXXXXXX)
echo "Lab $lab"
mkdir "$lab/home" "$lab/tmp" "$lab/offline"
board=
model=
function stop_server(){
  if [[ -n "$1" ]]; then
    kill -TERM "$1" 2>/dev/null || true
    wait "$1" || true
  fi
}
function close_lab(){
  stop_server "$model"
  stop_server "$board"
}
trap close_lab EXIT
trap 'exit 130' INT TERM
function ready(){
  for ((n=0;n<100;n++));do
    kill -0 "$1" || return 1
    if /usr/bin/curl -q --noproxy '*' -fs --max-time 2 "$2" >/dev/null;then return 0;fi
    sleep 1
  done
  return 1
}
function launch(){
  local store="$1"
  shift
  ( cd "$lab" && exec env -i HOME="$lab/home" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin:/usr/sbin:/sbin" \
      TMPDIR="$lab/tmp" LC_ALL=en_US.UTF-8 USER="$(id -un)" PAPERCLIP_HOME="$lab/$store" \
      DO_NOT_TRACK=1 PAPERCLIP_BIND=loopback node "$PAPERCLIP_ENTRY" "$@" --data-dir "$lab/$store" ) >>"$lab/run.log" 2>&1 &
  board=$!
  ready "$board" http://127.0.0.1:46381/api/health
}
# Generate an empty template with the installed version. No accounts or fixtures transferred.
launch board up --bind loopback -p 46381 --company-name CoWorker-Test --no-context
stop_server "$board"; board=
check_ports
node - "$lab" <<'JS'
const root=process.argv[2],fs=require('fs'),crypto=require('crypto');
const config=JSON.parse(fs.readFileSync(root+'/board/instances/default/config.json','utf8').replaceAll(root+'/board/',root+'/auth/'));
config.server.deploymentMode='authenticated';
config.server.allowedHostnames=['localhost','127.0.0.1'];
config.auth={baseUrlMode:'explicit',publicBaseUrl:'http://127.0.0.1:46381',disableSignUp:false};
config.database.backup.enabled=false;
config.telemetry.enabled=false;
config.updates.checkEnabled=false;
const path=root+'/auth/instances/default';
fs.mkdirSync(path,{recursive:true});
fs.writeFileSync(path+'/config.json',JSON.stringify(config,null,2),{flag:'wx'});
fs.writeFileSync(path+'/.env',['BETTER_AUTH_SECRET','PAPERCLIP_AGENT_JWT_SECRET','PAPERCLIP_TOOL_ACTION_SIGNING_SECRET']
  .map(k=>k+'='+crypto.randomBytes(48).toString('hex')).join('\n')+'\n',{flag:'wx',mode:0o600});
JS
launch auth run
node scripts/dev-lab/bootstrap.mjs "$lab"
env -i HOME="$lab/offline" PATH=/usr/bin:/bin:/usr/sbin:/sbin OLLAMA_HOST=127.0.0.1:46382 \
  OLLAMA_NO_CLOUD=1 OLLAMA_MODELS="$HOME/.ollama/models" OLLAMA_CONTEXT_LENGTH=2048 OLLAMA_NUM_PARALLEL=2 \
  /usr/local/bin/ollama serve >"$lab/model.log" 2>&1 &
model=$!
ready "$model" http://127.0.0.1:46382/api/tags
node scripts/dev-lab/platform.mjs submit "$lab" | tee "$lab/submit.log"
root=$(awk '/^Workspace /{print $2}' "$lab/submit.log")
[[ "$root" =~ ^/private/tmp/coworker-chain-[a-zA-Z0-9]{6}$ ]]
node scripts/dev-lab/platform.mjs observe "$root" "$lab"
stop_server "$model"; model=
function followup(){
  node scripts/dev-lab/continuity.mjs "$1" "$root" "$lab"
}
followup control
followup arm
stop_server "$board"; board=
check_ports
node -e 'const ms=Date.parse(require(process.argv[1]).due)-Date.now(); require("node:assert")(ms>0&&ms<=135000); setTimeout(()=>{},ms+3000)' "$root/timer.json"
check_ports
launch auth run
followup resume
node scripts/dev-lab/platform.mjs restart "$root" "$lab"
stop_server "$board"; board=
check_ports
echo "PASS isolated authenticated run $root"
