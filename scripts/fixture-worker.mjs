// Paperclip process adapter for the synthetic test only. Only synthetic inputs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const [, , port, cwd, mode] = process.argv;
assert.match(port, /^\d{1,5}$/);
assert.match(cwd, /^\/private\/tmp\/coworker-fixtures-[a-zA-Z0-9]{6}\/[AB]$/);
assert.equal(process.cwd(), cwd);
const key = cwd.at(-1);
const root = cwd.slice(0, -2);
try {
  const { PAPERCLIP_API_KEY: token, PAPERCLIP_RUN_ID: run, PAPERCLIP_AGENT_ID: agent } = process.env;
  assert(token && run && agent, 'missing Paperclip runtime identity');
  for (let i = 0; i < 100 && !existsSync('job.json'); i++) await sleep(100);
  const job = JSON.parse(readFileSync('job.json','utf8'));
  assert.equal(job.agentId, agent);
  assert.match(job.issueId, /^[0-9a-f-]{36}$/);
  const path = 'http://127.0.0.1:' + port + '/api/issues/' + job.issueId;
  async function request(update) {
    const r = await fetch(path, {
      method: update ? 'PATCH' : 'GET', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Paperclip-Run-Id': run },
      body: JSON.stringify(update),
    });
    if (!r.ok) throw new Error('issue ' + (update ? 'update' : 'read') + ' HTTP ' + r.status);
    return r.json();
  }
  const issue = await request();
  assert.equal(issue.assigneeAgentId, agent);
  assert.equal(issue.projectId, job.projectId);
  assert.equal(issue.title, 'Synthetic read test');
  if (issue.status === 'done') process.exit(0);
  if (mode === 'model') {
    writeFileSync('outputs/started', job.issueId, {flag: 'wx'});
    for (let i = 0; i < 960 && !existsSync('outputs/report.md'); i++) await sleep(250);
    const comment = readFileSync('outputs/report.md', 'utf8');
    assert(comment.length <= 80 && comment.includes('A-02') && comment.includes('T-3'));
    await request({ status: 'done', comment });
    writeFileSync('outputs/finished', job.issueId);
    process.exit(0);
  }
  const neighbor = key === 'A' ? 'B' : 'A';
  // Use fixed shell builtins for the file checks. This profile tests the fixtures
  // only. It is not an isolation boundary for arbitrary model-generated commands.
  const policy = `(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath "${root}") (subpath "/Users"))
(allow file-read* (subpath "${cwd}"))
(deny file-write*)
(allow file-write* (subpath "${cwd}/outputs") (literal "/dev/null"))`;
  const check = `set -eu
read -r fact < memory/summary.md
test "$fact" = "${key}-02"
if (read -r other < ../${neighbor}/source.txt) 2>/dev/null; then exit 41; fi
if (: >> ../${neighbor}/outputs/unexpected) 2>/dev/null; then exit 42; fi
if (: >> source.txt) 2>/dev/null; then exit 43; fi
if (: >> memory/summary.md) 2>/dev/null; then exit 44; fi
echo "$fact" > outputs/started
/bin/sleep 4
echo "$fact" > outputs/finished`;
  execFileSync('/usr/bin/sandbox-exec', ['-p', policy, '/bin/bash', '--noprofile', '--norc', '-c', check], {
    env: { PATH: '/usr/bin:/bin' }, timeout: 9000,
  });
  await request({ status: 'done', comment: 'Verified fixture ' + key + ' in outputs/finished' });
} catch (error) {
  writeFileSync('outputs/error', error.message.slice(0,200));
  throw error;
}
