// Fault injection in private copies of the meter. No edits to archived data.
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const root=mkdtempSync(join(tmpdir(),'coworker-meter-negative-'));
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const mutations=[
  ['replay',"return {ok:false,reason:'duplicate'}","return {ok:true,reason:'duplicate'}",'duplicate admitted'],
  ['write-retry','if (state.writeStop ||','if (false ||','retry leaked'],
  ['preflight','reserve>state.budget-state.known-state.reserved','false','preflight exceeded'],
  ['masked','?null:known,','?known:known,','unknown masked'],
  ['reason-loss','model=coalesce(escalations.model,excluded.model)','model=excluded.model','earlier reason lost'],
  ['race','if (state.pending.some(a=>a.kind===kind))','if (false)','concurrent admission'],
  ['cross-reset','WHERE task=? AND kind=? ORDER BY rowid DESC','WHERE task=? AND (kind=? OR ok=1) ORDER BY rowid DESC','interleaved failure escaped'],
];
const script=read('verify.mjs').replace('../../docs/evidence/platform/',new URL('../../docs/evidence/platform/',import.meta.url).href);
writeFileSync(join(root,'verify.mjs'),script);
const meter=read('meter.mjs');
const results=[];
for(const [name,from,to,reason] of mutations) {
  assert.equal(meter.split(from).length,2);
  writeFileSync(join(root,'meter.mjs'),meter.replace(from,to));
  const {status,stderr}=spawnSync(process.execPath,['verify.mjs'],{
    cwd:root,env:{HOME:root,TMPDIR:root},encoding:'utf8',timeout:20000});
  assert.equal(status,1,name);
  assert(stderr.includes('AssertionError [ERR_ASSERTION]: '+reason),name+' '+stderr);
  results.push({name,status,reason});
  console.log('DETECTED',name);
}
const hashes=Object.fromEntries(['meter.mjs','verify.mjs','controls.mjs'].map(p=>[p,createHash('sha256').update(read(p)).digest('hex')]));
writeFileSync(join(root,'controls.json'),JSON.stringify({at:new Date(),node:process.version,hashes,results},null,2)+'\n');
console.log('PASS',results.length,'negative controls',root);
