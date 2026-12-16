// Synthetic Paperclip integration test. Run in a disposable CoWorker-Test instance only.
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const [, , port, companyId, mode = 'fix', role] = process.argv;
assert.match(port, /^\d{1,5}$/);
assert.match(companyId, /^[a-f0-9-]{36}$/);
assert(['fix', 'escalate','background'].includes(mode));
const background = mode === 'background';
const checking = role === 'check';
const workspacePattern = /^\/private\/tmp\/coworker-review-[A-Za-z0-9]{6}$/;
const endpoint = 'http://127.0.0.1:' + port;
const company = '/companies/' + companyId;
const actor = process.env.PAPERCLIP_AGENT_ID;
async function api(path, body, method = body ? 'POST' : 'GET') {
  const headers = { 'Content-Type': 'application/json' };
  if (role && !checking) {
    const { PAPERCLIP_RUN_ID: run, PAPERCLIP_API_KEY: token } = process.env;
    assert(actor && run && token, 'missing runtime identity');
    headers.Authorization = 'Bearer ' + token;
    headers['X-Paperclip-Run-Id'] = run;
  } else headers.Origin = endpoint;
  const r = await fetch(endpoint + '/api' + path, {
    headers, method, body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + (await r.text()).slice(0,300));
  return r.json();
}

function buildPolicy(author, reviewer) {
  assert.notEqual(author, reviewer, 'self-review forbidden');
  return { maxReviewRounds: 3, stages: [
    {type: 'review', participants: [{type:'agent', agentId:reviewer}]},
    {type: 'approval', participants: [{type:'user', userId:'local-board'}]},
  ]};
}

// No board-supplied commands, prompts or credentials are forwarded to Codex.
function makeReport() {
  writeFileSync('once', new Date().toISOString(), {flag:'wx'});
  const home = process.argv[6];
  assert.match(home, /^\/Users\/[A-Za-z0-9_.-]+$/);
  const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
  const output = execFileSync(cli, [
    'exec','--json','--ignore-user-config','--sandbox','read-only','--ephemeral','--skip-git-repo-check',
    '-c','model_reasoning_effort="low"','-c','model_provider="test_http"',
    '-c','model_providers.test_http={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false}',
    '仅做虚构周报测试。只读本目录 source.txt。按当前偏好写一句周报，以客户收益四字开头，保留原始阿拉伯数字、两个单位和台账编号，不添加事实，不输出其他说明。'
  ], {encoding:'utf8', timeout:180000, stdio:['ignore','pipe','pipe'],
      env:{HOME:home, PATH:'/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL:'en_US.UTF-8'}});
  const events=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.at(-1).type,'turn.completed');
  const result=events.findLast(e=>e.type==='item.completed'&&e.item.type==='agent_message').item.text.trim();
  writeFileSync('usage.json',JSON.stringify(events.at(-1).usage),{flag:'wx'});
  return result;
}

async function worker() {
  assert(['author', 'reviewer'].includes(role));
  assert.match(process.cwd(), workspacePattern);
  for (let i=0; i<100 && !existsSync('job.json'); i++) await sleep(100);
  const job = JSON.parse(readFileSync('job.json','utf8'));
  assert.equal(job[role], actor);
  assert.equal(job.mode, mode);
  const path = '/issues/' + job.issue;
  const issue = await api(path);
  assert.equal(issue.projectId, job.project);
  assert.equal(issue.assigneeAgentId, actor);
  const round = 1 + (issue.executionState?.changesRequestedCount ?? 0);
  assert(round <= 3);
  const artifact = 'draft-' + round + '.md';
  let body;
  if (role === 'author') {
    const revised = round > 1 && mode === 'fix';
    const report = background ? makeReport() : '试点节省两小时。' + (revised ? '依据 T-3。' : '');
    writeFileSync(artifact, report, {flag:'wx'});
    body = {status:'done', comment:'提交 ' + artifact + ' 独立审核'};
  } else {
    assert.equal(issue.executionState.currentStageType,'review');
    assert.equal(issue.status,'in_review');
    const evidence = readFileSync('source.txt','utf8').trim();
    const text = readFileSync(artifact,'utf8');
    const ok = background ? /^客户收益/.test(text) && !text.includes('\n') && text.length<=80 &&
      [...evidence.matchAll(/T-3|[0-9]+(?:小时|元)/g)].every(([v])=>text.replace(/\s/g,'').includes(v))
      : text.includes(evidence);
    if (background && !ok) body = {status:'blocked',comment:'固定样例校验失败，需检查来源、数字、标题与行数。'};
    else body = ok ? {status:'done', comment:'已核实 ' + artifact + ' 引用 T-3。'}
      : {status:'in_progress', comment:artifact + ' 缺少台账 T-3 的出处，请补充。'};
  }
  // Reassignment can terminate a worker before its PATCH returns.
  // Save the incoming state. The next role and board verify the committed transition.
  const receipt = {round, role, status:issue.status, stage:issue.executionState?.currentStageType,
    count:issue.executionState?.changesRequestedCount ?? 0, assigned:issue.assigneeAgentId, comment:body.comment};
  writeFileSync(role+'-'+round+'.json', JSON.stringify(receipt), {flag:'wx'});
  await api(path, body, 'PATCH');
}

async function main() {
  const health = await api('/health');
  assert.equal(health.version, '2026.1207.0');
  assert.equal(health.deploymentMode,'local_trusted');
  const companies = await api('/companies');
  assert.equal(companies.length,1);
  assert.equal(companies[0].id,companyId);
  assert.equal(companies[0].name,'CoWorker-Test');
  assert.throws(() => buildPolicy('same','same'), /self-review/);
  if (checking) {
    assert(background);
    const cwd=process.argv[6];
    assert.match(cwd,workspacePattern);
    const job=JSON.parse(readFileSync(cwd+'/job.json','utf8'));
    assert.equal(job.mode,mode);
    assert.match(job.issue,/^[a-f0-9-]{36}$/);
    return verify(cwd,job);
  }
  const cwd = mkdtempSync('/private/tmp/coworker-review-');
  console.log(mode, cwd);
  const job = { mode };
  writeFileSync(cwd+'/source.txt', background ? '客户收益优先。试点节省2小时，成本80元，模拟台账 T-3。' : 'T-3');
  for (const key of ['author','reviewer']) {
    const agent = await api(company+'/agents',{
      name:key+'-'+cwd.slice(-6),role:'general',adapterType:'process',
      adapterConfig:{cwd,command:process.execPath,args:[fileURLToPath(import.meta.url),port,companyId,mode,key,...(background && key==='author'?[homedir()]:[])],timeoutSec:background?210:30},
      runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}},
    });
    let state = agent.lifecycleState;
    for (let i=0; i<60 && state!=='ready'; i++) {
      await sleep(500);
      state = (await api('/agents/'+agent.id)).lifecycleState;
    }
    assert.equal(state,'ready');
    job[key] = agent.id;
  }
  const project = await api(company+'/projects',{
    name:'Review-'+cwd.slice(-6), visibility:'private', leadAgentId:job.author,
    workspace:{name:'review',cwd,isPrimary:true,sourceType:'local_path'},
  });
  job.project = project.id;
  const access = '/projects/'+project.id+'/access-members';
  const members = await api(access);
  for (const subjectId of [job.author,job.reviewer]) {
    if (!members.some(m=>m.subjectId===subjectId)) await api(access,{subjectType:'agent',subjectId});
  }
  const issue = await api(company+'/issues',{
    title:'Review '+mode+' '+cwd.slice(-6), projectId:job.project, assigneeAgentId:job.author, status:'todo',
    executionPolicy:buildPolicy(job.author,job.reviewer), responsibleUserId:'local-board',
    idempotencyKey:job.project+':review',allowDuplicate:true,
  });
  assert.equal(issue.projectId,job.project);
  assert.equal(issue.assigneeAgentId,job.author);
  job.issue=issue.id;
  writeFileSync(cwd+'/job.json',JSON.stringify(job),{flag:'wx'});
  console.log(job);
  if (background) return;
  return verify(cwd,job);
}

async function verify(cwd, job) {
  const path='/issues/'+job.issue;
  let final;
  for (let i=0;i<120;i++) {
    await sleep(500);
    if (existsSync(cwd+'/error.txt')) throw Error(readFileSync(cwd+'/error.txt','utf8'));
    final=await api(path);
    assert.notEqual(final.status,'done','completed without human decision');
    if (final.assigneeUserId==='local-board') break;
  }
  assert.equal(final.assigneeUserId,'local-board');
  assert.equal(final.status,'in_review');
  assert.equal(final.executionState.currentStageType,mode==='escalate'?'review':'approval');
  const count=background?1:mode==='fix'?2:3;
  if(mode==='escalate') assert.equal(final.executionState.changesRequestedCount,3);
  await sleep(1200);
  const comments=await api(path+'/comments');
  const runs=(await api(company+'/heartbeat-runs')).filter(r=>[job.author,job.reviewer].includes(r.agentId));
  console.log('Runs', runs.map(r=>[r.status,r.contextSnapshot?.wakeReason,r.error?.slice(0,80)]));
  assert.equal(runs.length,count*2);
  assert(runs.every(r=>r.status==='succeeded'||(r.status==='cancelled'&&r.error==='Cancelled before issue reassignment')));
  if (background) {
    console.log(readFileSync(cwd+'/draft-1.md','utf8'),readFileSync(cwd+'/usage.json','utf8'));
    console.log(runs.map(r=>[r.id,r.startedAt,r.finishedAt]));
  }
  for (const key of ['author','reviewer']) {
    assert.equal(comments.filter(c=>c.authorAgentId===job[key]).length,count);
    for (let i=1;i<=count;i++) {
      const r=JSON.parse(readFileSync(cwd+'/'+key+'-'+i+'.json','utf8'));
      console.log(key,i,r.status,r.stage,r.count,r.comment);
      assert.equal(r.assigned,job[key]);
      assert.equal(r.count,i-1);
      if (key==='reviewer') assert.equal(r.status,'in_review');
      else if (i>1) assert.equal(r.status,'in_progress');
      assert(comments.some(c=>c.authorAgentId===job[key]&&c.body===r.comment));
    }
  }
  console.log('PASS',mode,runs.length,'runs. Pending human action, no approval submitted.');
}

if (role && !checking) {
  try { await worker(); }
  catch (error) {
    if (/^\/private\/tmp\/coworker-review-[a-zA-Z0-9]{6}$/.test(process.cwd())) writeFileSync('error.txt',role+' '+error.message.slice(0,400));
    throw error;
  }
} else await main();
