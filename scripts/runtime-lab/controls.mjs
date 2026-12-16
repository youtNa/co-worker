// Prove the verifier rejects regressions. Mutations exist only in temporary copies.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'coworker-control-'));
const results = [];
for (const [name,source,original,replacement,expected] of [
  ['lost-revision','scheduler.mjs','job.versions.length >= job.steps','job.versions.length === job.steps',
    'revision did not finish after pending feedback'],
  ['blocked-at-equality','scheduler.mjs','if (!done) check(job);','check(job);',
    'exact budget contradicted commit'],
  ['lost-receipt','scheduler.mjs','account(job, attempt, run.tokens);','if (!job.fault) account(job, attempt, run.tokens);',
    'published attempt has no recorded usage'],
  ['same-error-only','scheduler.mjs',"reasons.push('consecutive');",'',
    'consecutive launched attempt 4 after limit'],
  ['unknown-bypasses-limit','../policies.mjs','if(known>=limits.tokens)','if(!missing && known>=limits.tokens)',
    'mixed launched attempt 3 after limit'],
]) {
  const dir = join(root,name,'runtime-lab');
  mkdirSync(dir,{recursive:true});
  for (const file of ['verify.mjs','scheduler.mjs','step.mjs','../policies.mjs']) {
    let code = readFileSync(new URL(file,import.meta.url),'utf8');
    if (file === source) {
      assert.equal(code.split(original).length,2);
      code = code.replace(original,replacement);
    }
    writeFileSync(join(dir,file),code);
  }
  const run = spawnSync(process.execPath,['verify.mjs'],{cwd:dir,encoding:'utf8',timeout:60000});
  writeFileSync(join(dir,'run.log'),run.stdout+run.stderr);
  assert.equal(run.status,1,run.stderr);
  const failure = run.stderr.split('\n').find(line=>line.includes('AssertionError') && line.includes(expected));
  assert(failure,run.stderr);
  results.push({name,at:new Date().toISOString(),status:run.status,failure});
}
console.log('PASS negative controls',root);
console.log(JSON.stringify(results,null,2));
writeFileSync(join(root,'controls.json'),JSON.stringify(results,null,2)+'\n');
