// macOS only. Start an on-demand codex_local heartbeat, exit, then verify it separately.
// One fixed synthetic prompt. Never store personal credentials or the board key in the fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const [, , port, companyId, previous] = process.argv;
assert.equal(process.platform,'darwin');
assert.match(port,/^\d{1,5}$/);
assert.match(companyId,/^[0-9a-f-]{36}$/);
const base = 'http://127.0.0.1:'+port;
async function api(path,data) {
  const r = await fetch(base+'/api'+path,{
    method:data?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(data)
  });
  if (!r.ok) throw Error(path+' '+r.status+' '+(await r.text()).slice(0,320));
  return r.json();
}
const health = await api('/health');
assert.equal(health.version,'2026.1207.0');
assert.equal(health.deploymentMode,'local_trusted');
const companies = await api('/companies');
assert.equal(companies.length,1);
assert.equal(companies[0].id,companyId);
assert.equal(companies[0].name,'CoWorker-Test');
const company='/companies/'+companyId;
if (previous) {
  assert.match(previous,/^\/private\/tmp\/coworker-native-[a-zA-Z0-9]{6}$/);
  const {agentId,runId} = JSON.parse(readFileSync(previous+'/run.json','utf8'));
  assert.match(runId,/^[a-f0-9-]{36}$/);
  const run=await api('/heartbeat-runs/'+runId);
  assert.equal(run.agentId,agentId);
  assert.equal(run.companyId,companyId);
  console.log(run.id,run.status,run.startedAt,run.finishedAt,run.usageJson,run.error?.slice(0,250));
  if(['running','queued'].includes(run.status)) process.exit(2);
  assert.equal(run.status,'succeeded');
  const expected=readFileSync(previous+'/expected','utf8').trim();
  const response=JSON.stringify(run.resultJson || {});
  console.log('Result fields',Object.keys(run.resultJson||{}));
  assert(response.includes(expected),'missing random fixture value in result');
  console.log('PASS: native adapter returned the fixture marker.');
} else {
  const cwd=mkdtempSync('/private/tmp/coworker-native-');
  const work=cwd+'/work';
  mkdirSync(work);
  mkdirSync(cwd+'/config');
  const cli=execFileSync('/usr/bin/which',['codex'],{encoding:'utf8'}).trim();
  for(const s of [cli,homedir(),process.execPath]) assert.match(s,/^\/[A-Za-z0-9_.\/-]+$/);
  const marker='CW-'+crypto.randomUUID();
  const prompt='Synthetic check: only read sample.txt in the current directory. Return its exact content. No other actions.';
  writeFileSync(work+'/sample.txt', marker+'\n');
  writeFileSync(cwd+'/expected',marker);
  // The launcher permits a maximum of two real hello probes and one fixed read-only task. It
  // discards extra board instructions and strips runtime tokens before exec.
  const launcher=`#!/bin/bash
set -eu
if [[ "$*" == '--version' ]]; then exec '${cli}' --version; fi
[[ " $* " == *' exec --json '* && " $* " == *' --sandbox read-only '* && " $* " != *'--dangerously-'* ]] || exit 41
input=$(cat)
if [[ "$input" == 'Respond with hello.' ]]; then
  message="$input"
  mkdir '${cwd}/hello' 2>/dev/null || mkdir '${cwd}/hello2' || exit 43
else
  [[ "$input" == *'${prompt}'* ]] || exit 42
  message='${prompt}'
  mkdir '${cwd}/started' || exit 43
fi
cd '${work}'
set -o pipefail
/usr/bin/env -i HOME='${homedir()}' PATH='/usr/bin:/bin:/usr/sbin:/sbin' LC_ALL=en_US.UTF-8 '${cli}' exec --json --ignore-user-config --sandbox read-only --ephemeral --skip-git-repo-check -c 'model_reasoning_effort="low"' -c 'model_provider="test_http"' -c 'model_providers.test_http={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false}' "$message" 2>>'${cwd}/cli.log' | /usr/bin/tee -a '${cwd}/events.jsonl'
`;
  writeFileSync(cwd+'/codex',launcher,{mode:0o700});
  console.log('Test data:',cwd);
  const agent=await api(company+'/agents',{
    name:'Native-'+cwd.slice(-6),role:'general',adapterType:'codex_local',runner:'legacy',
    adapterConfig:{
      cwd:work, command:cwd+'/codex',engine:'cli',env:{CODEX_HOME:cwd+'/config'},
      dangerouslyBypassApprovalsAndSandbox:false,extraArgs:['--sandbox','read-only','--skip-git-repo-check'],
      timeoutSec:300,
    },
    instructionsBundle:{entryFile:'AGENTS.md',files:{'AGENTS.md':prompt}},
    runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}},
  });
  console.log(agent.id,agent.adapterType);
  assert.equal(agent.adapterType,'codex_local');
  let state=agent.lifecycleState;
  for(let i=0;i<200&&state!=='ready';i++){
    await sleep(500);
    state=(await api('/agents/'+agent.id)).lifecycleState;
  }
  assert.equal(state,'ready');
  const run=await api('/agents/'+agent.id+'/heartbeat/invoke',{forceFreshSession:true,idempotencyKey:agent.id+':one'});
  console.log('Dispatch',run.id,run.status);
  assert(run.id);
  writeFileSync(cwd+'/run.json',JSON.stringify({agentId:agent.id,runId:run.id}));
}
