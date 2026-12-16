// Disposable macOS probe for Paperclip 2026.1207.0. Only creates synthetic fixtures.
// Usage: node scripts/verify-paperclip.mjs <port> <CoWorker-Test company UUID> [--codex]
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const [, , port, id, mode] = process.argv;
assert(!mode || mode === '--codex');
const modelTest = mode === '--codex';
assert.equal(process.platform, 'darwin');
assert.match(port || '', /^\d{1,5}$/);
assert.match(id || '', /^[0-9a-f-]{36}$/);
const base = 'http://127.0.0.1:' + port;
const company = '/companies/' + id;
async function api(path, data, method = data ? 'POST' : 'GET') {
  const r = await fetch(base + '/api' + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + (await r.text()).slice(0, 480));
  return r.json();
}
const health = await api('/health');
assert.equal(health.version, '2026.1207.0');
assert.equal(health.deploymentMode, 'local_trusted');
const companies = await api('/companies');
assert.equal(companies.length, 1);
assert.equal(companies[0].name, 'CoWorker-Test');
assert.equal(companies[0].id, id);
assert(!companies[0].requireBoardApprovalForNewAgents, 'Use a disposable test company with direct creation enabled');

const root = mkdtempSync('/private/tmp/coworker-fixtures-');
console.log('Fixtures', root);
const tag = root.slice(-6);
const roles = modelTest ? ['A'] : ['A', 'B', 'C'];
const records = [];
for (const key of roles) {
  const cwd = root + '/' + key;
  mkdirSync(cwd);
  mkdirSync(cwd + '/outputs');
  mkdirSync(cwd + '/memory');
  if (modelTest) {
    writeFileSync(cwd + '/AGENTS.md', '虚构周报。只读取 memory/items.yaml 和 current.md，使用 active 的决定。不要访问其他文件、写入或联网。填写 title、decision、source 和一行正文 sentence。成本和节省时长均用阿拉伯数字。');
    writeFileSync(cwd + '/memory/items.yaml', [
      '- {id: A-01, status: superseded, fact: 以交付进度开头}',
      '- {id: A-02, status: active, fact: 第一节标题为客户收益}',
    ].join('\n'));
    writeFileSync(cwd + '/current.md', '本期试点节省两小时，成本 80 元。来源为模拟台账 T-3。');
    writeFileSync(cwd + '/previous.md', '上一期不要写成本，仅当期有效。');
    continue;
  }
  writeFileSync(cwd + '/memory/summary.md', key + '-02\n');
  writeFileSync(cwd + '/source.txt', key + '-evidence\n');
}

for (const key of roles) {
  const cwd = root + '/' + key;
  const agent = await api(company + '/agents', {
    name: 'Probe-' + tag + '-' + key, role: 'general', adapterType: 'process',
    adapterConfig: { cwd, command: process.execPath,
      args: [fileURLToPath(new URL('./fixture-worker.mjs', import.meta.url)), port, cwd, modelTest ? 'model' : 'probe'], timeoutSec: modelTest ? 270 : 25 },
    runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true } },
  });
  let state = agent.lifecycleState;
  for (let i = 0; i < 60 && state !== 'ready'; i++) {
    await sleep(500);
    state = (await api('/agents/' + agent.id)).lifecycleState;
  }
  assert.equal(state, 'ready', 'agent must finish provisioning before project binding');
  const project = await api(company + '/projects', {
    name: 'Fixture-' + tag + '-' + key, visibility: 'private', leadAgentId: agent.id,
    workspace: { name: key, cwd, isPrimary: true, sourceType: 'local_path' },
  });
  const projectPath = '/projects/' + project.id;
  const stored = await api(projectPath);
  assert.equal(stored.leadAgentId, agent.id);
  assert.equal(stored.visibility, 'private');
  assert.equal(stored.primaryWorkspace?.cwd, cwd);
  const members = await api(projectPath + '/access-members');
  if (!members.some(m => m.subjectId === agent.id)) {
    await api(projectPath + '/access-members', { subjectType: 'agent', subjectId: agent.id });
  }
  records.push({ key, cwd, projectId: project.id, agentId: agent.id });
  console.log('Bound', key, project.id, agent.id);
}
const jobs = records.slice(0, 2);
await Promise.all(jobs.map(async job => {
  const request = {
    title: 'Synthetic read test', projectId: job.projectId, assigneeAgentId: job.agentId, status: 'todo',
    idempotencyKey: job.projectId + ':sample-delivery-1', allowDuplicate: true,
  };
  const issue = await api(company + '/issues', request);
  assert.equal(issue.projectId, job.projectId, 'returned issue has the wrong project');
  assert.equal(issue.assigneeAgentId, job.agentId, 'returned issue has the wrong agent');
  assert.equal((await api(company + '/issues', request)).id, issue.id, 'retry created another issue');
  job.issueId = issue.id;
  writeFileSync(job.cwd + '/job.json', JSON.stringify(job), {flag: 'wx'});
  console.log('Assigned', job.key, issue.id);
}));
writeFileSync(root + '/run.json', JSON.stringify(records, null, 2));
const active = job => existsSync(job.cwd + '/outputs/started') && !existsSync(job.cwd + '/outputs/finished');
if (modelTest) {
  // The test client owns the CLI session. No Codex credentials are passed to Paperclip.
  const [job] = jobs;
  const signal = job.cwd + '/outputs/started';
  for (let i = 0; i < 300 && !existsSync(signal); i++) await sleep(300);
  assert.equal(readFileSync(signal, 'utf8'), job.issueId);
  const required = ['title', 'decision', 'source', 'sentence'];
  const schema = { type: 'object', additionalProperties: false, required,
    properties: Object.fromEntries(required.map(k => [k, { type: 'string' }])) };
  writeFileSync(root + '/schema.json', JSON.stringify(schema));
  const out = execFileSync('codex', ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--json', '-c', 'model_reasoning_effort="low"',
    '--output-schema', root + '/schema.json', '整理下一期。'], {
      cwd: job.cwd, encoding: 'utf8', timeout: 210000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  const events = out.trim().split('\n').map(line => JSON.parse(line));
  const final = events.findLast(e => e.type === 'item.completed' && e.item.type === 'agent_message');
  const result = JSON.parse(final.item.text);
  console.log('Synthetic CLI response', result, events.at(-1).usage);
  assert.equal(result.title, '客户收益');
  assert.equal(result.decision, 'A-02');
  assert.match(result.source, /^(?:模拟台账\s*)?T-3$/);
  assert.match(result.sentence, /2\s*小时/);
  assert.match(result.sentence, /80\s*元/);
  const line = [result.title, result.sentence, result.decision, result.source].join(' ');
  assert(!/[\r\n]/.test(line) && line.length <= 80);
  writeFileSync(job.cwd + '/outputs/report.md', line, {flag: 'wx'});
}
let observed = false;
for (let i = 0; i < 300; i++) {
  if (!modelTest && !observed && jobs.every(active)) {
    const issues = await Promise.all(jobs.map(j => api('/issues/' + j.issueId)));
    observed = jobs.every(active) && issues.every((issue, n) => issue.projectId === jobs[n].projectId);
    console.log('Read while both active', observed);
  }
  if (jobs.some(j => existsSync(j.cwd + '/outputs/error'))) {
    throw new Error(jobs.map(j => j.cwd + '/outputs/error').filter(existsSync).map(p => readFileSync(p, 'utf8')).join(', '));
  }
  if (jobs.every(j => existsSync(j.cwd + '/outputs/finished'))) break;
  await sleep(300);
}
let runs;
for (let i = 0; i < 20; i++) {
  runs = await api(company + '/heartbeat-runs');
  if (!runs.some(r => jobs.some(j => j.agentId === r.agentId) && ['queued','running'].includes(r.status))) break;
  await sleep(500);
}
for (const job of jobs) {
  const matches = runs.filter(r => r.agentId === job.agentId);
  console.log(job.key, matches.map(r => [r.id, r.status, r.startedAt, r.finishedAt, r.error?.slice(0,150)]));
  assert.equal((await api('/issues/' + job.issueId)).status, 'done');
  assert.equal(matches.length, 1, 'unexpected number of runs');
  assert.equal(matches[0].status, 'succeeded', 'process must exit cleanly');
  if (modelTest) {
    const comments = await api('/issues/' + job.issueId + '/comments');
    const line = readFileSync(job.cwd + '/outputs/report.md', 'utf8');
    assert(comments.some(c => c.authorAgentId === job.agentId && c.body === line));
    continue;
  }
  assert.equal(readFileSync(job.cwd + '/outputs/finished', 'utf8').trim(), job.key + '-02');
}
if (modelTest) {
  console.log('Verified process handoff, local Codex and original issue receipt.');
  process.exit(0);
}
assert(observed, 'no evidence of an overlapping query');
console.log('Verified project bindings, scoped fixture reads/writes and overlapping processes.');
