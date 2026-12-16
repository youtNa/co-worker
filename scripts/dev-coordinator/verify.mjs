// Offline coordinator smoke test and independent negative controls. No platform or account.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCoordinator,parseCommand,summarize} from './index.mjs';

const request=(project,requestId,instruction,overrides={})=>({
  source:'codex',origin:'explicit',project,requestId,instruction,...overrides
});
const projects=['orchard','library','lab'];
const orders=['请整理本周周报。','提炼客户案例','请开展内部调研'].map((s,i)=>request(projects[i],'order-1',s));
const sha=data=>createHash('sha256').update(data).digest('hex');
const scripts=['index.mjs','verify.mjs','../intake-adapter.mjs','../policies.mjs'];
const local=f=>new URL(f,import.meta.url);
const hashes=Object.fromEntries(scripts.map(f=>[f,sha(readFileSync(local(f)))]));
const root=mkdtempSync(join(tmpdir(),'coordinator-'));
const file=join(root,'queue.sqlite');
const result={start:new Date(),node:process.version,hashes,checks:[],controls:[]};
const pass=label=>result.checks.push(label);
const db=()=>openCoordinator(file,projects);
let c=db();
const invalid=[
  {origin:'history'},{source:'chat'},{project:'other'},{requestId:''},{target:''},
  ...['整理本周周报吗？','请整理本周周报？','不要整理本周周报','转述「整理本周周报」',
    '整理本周周报并发给客户','发布到生产','暂停任务','把这件事交给 Co-Worker',
    '每周四整理周报','每周四上午9点整理周报（上海时间）','暂停任务并取消任务'].map(instruction=>({instruction}))
];
for(const patch of invalid)assert.equal(c.submit({...orders[0],...patch}),null);
assert.equal(parseCommand(request('orchard','context','把这件事交给 Co-Worker',{contextRef:'ctx-9'})).contextRef,'ctx-9');
pass('unknown source, history, ambiguity, missing scope and mixed commands rejected');
const [a,b,d]=orders.map(r=>{
  const first=c.submit(r);
  assert.equal(first.duplicate,false);
  assert.equal(first.task.schedule,null);
  assert.equal(c.submit({...r,instruction:r.instruction.replace(/^请/,'')}).duplicate,true);
  return first.task;
});
assert.deepEqual([a.kind,b.kind,d.kind],['weekly','case','research']);
assert.equal(new Set([a.key,b.key,d.key]).size,3);
assert.throws(()=>c.submit({...orders[0],instruction:orders[1].instruction}),/key conflict/);
pass('three projects, scoped requests, semantic duplicate, conflicting retry');
c.close();
c=db();
assert(c.submit(orders[0]).duplicate);
const limited=openCoordinator(file,['library']);
assert.throws(()=>limited.view(a.key),/unbound project/);
limited.close();
pass('reopen, duplicate retry and scoped view');
const finding=(key,branch,source)=>({
  key,branch,source,suggestion:'暂缓',impact:'未经确认不写入终稿',options:['暂缓','采纳']
});
const stageA={version:1,branches:['正文','排期','摘要','费用'],findings:[
  finding('窗口','排期','W2'),finding('窗口','摘要','W6'),finding('窗口','排期','W2'),
  finding('金额','费用','W9'),finding('金额','摘要','W9')
]};
const stageB={version:1,branches:['提纲','样页','批量制作'],findings:[
  {...finding('窗口','批量制作','K4'),holdOptions:['暂缓']}
]};
const pa=c.stage(a.key,stageA),pb=c.stage(b.key,stageB);
const pc=c.stage(d.key,{version:1,branches:['核对依赖'],findings:[]});
assert.equal(pa.questions.length,2);
assert.deepEqual(pa.questions[0].evidence,['W2','W6']);
assert.deepEqual(pa.ready,['正文']);
assert.deepEqual(pb.ready,['提纲','样页']);
assert.deepEqual(pc.ready,['核对依赖']);
result.firstBatch={weekly:pa,case:pb,research:pc};
pass('deduplication by task, consolidated evidence, independent branches');
const firstAnswer={version:1,revision:0,answers:{[pa.questions[0].id]:'采纳'}};
assert.throws(()=>c.answer(b.key,firstAnswer),/invalid answer/);
assert.throws(()=>c.answer(a.key,{...firstAnswer,answers:{...firstAnswer.answers,[pa.questions[1].id]:'擅自发布'}}),/invalid answer/);
assert.deepEqual(c.plan(a.key),pa);
pass('cross-project question ID, partial invalid reply, rollback');
const partial=c.answer(a.key,firstAnswer);
assert.deepEqual(partial.ready,['正文','排期']);
assert.deepEqual(partial.waiting,['摘要','费用']);
assert.deepEqual(c.plan(b.key),pb);
assert.deepEqual(c.plan(d.key),pc);
assert.throws(()=>c.answer(a.key,firstAnswer),/stale revision/);
result.partial=partial;
pass('partial reply only unblocks its own branches, stale retry rejected');
const held=c.answer(b.key,{version:1,revision:0,answers:{[pb.questions[0].id]:'暂缓'}});
assert.deepEqual(held.ready,['提纲','样页']);
assert.deepEqual(held.waiting,['批量制作']);
assert.equal(held.questions.length,0);
assert.equal(held.onHold.length,1);
result.held=held;
pass('explicit hold does not authorize dependent work or prompt again');
const all=c.answer(a.key,{version:1,revision:1,answers:{[pa.questions[1].id]:'暂缓'}});
assert.deepEqual(all.waiting,[]);
assert.equal(all.answers[pa.questions[1].id],'暂缓');
assert.throws(()=>c.stage(a.key,{...stageA,version:2,revision:0}),/stale revision/);
const next=c.stage(a.key,{...stageA,version:2,revision:all.revision});
assert.deepEqual(next.ready,['正文']);
assert.notEqual(next.questions[0].id,pa.questions[0].id);
assert.throws(()=>c.answer(a.key,{...firstAnswer,revision:next.revision}),/stale version/);
assert.throws(()=>c.answer(a.key,{...firstAnswer,revision:next.revision,version:2}),/invalid answer/);
assert.throws(()=>c.stage(a.key,{...stageA,version:3,revision:next.revision,findings:[...stageA.findings,{...stageA.findings[0],options:['一','二']}]}),/conflicting options/);
assert.deepEqual(c.plan(a.key),next);
pass('new artifact invalidates old decisions, mismatched options rejected');
const commands=[];
function act(instruction,other={}){
  const rev=c.view(a.key).revision;
  const input=request('orchard','change-'+rev,instruction,{target:a.key,revision:rev,...other});
  const answer=c.submit(input);
  assert(answer&&!answer.duplicate);
  assert.equal(c.submit(input).duplicate,true);
  const task=answer.task;
  commands.push({instruction,state:task.state,attempt:task.attempt,revision:task.revision});
  return task;
}
assert.throws(()=>act('暂停任务',{project:'library'}),/wrong project/);
assert.throws(()=>act('暂停任务',{revision:0}),/stale revision/);
for(const [name,value] of Object.entries({紧急:'urgent',高:'high',普通:'normal',低:'low'})){
  assert.equal(act('优先级调为'+name).priority,value);
}
assert.equal(act('暂停任务').state,'paused');
assert.deepEqual(c.plan(a.key).ready,[]);
assert.equal(act('周报模板改为风险优先').template,'风险优先');
assert.equal(act('别再展示成本数据').omitCost,true);
assert.deepEqual(act('每周四上午9点整理周报（上海时间）').schedule,{timezone:'Asia/Shanghai',cron:'0 9 * * 4'});
assert.equal(act('停用周报周期').schedule,null);
assert.equal(act('继续任务').state,'active');
assert.throws(()=>act('重跑任务'),/pause before rerun/);
act('暂停任务');
assert.equal(act('重跑任务').attempt,2);
assert.equal(act('取消任务').state,'cancelled');
assert.throws(()=>act('继续任务'),/cancelled/);
assert.throws(()=>act('重跑任务'),/cancelled/);
assert.deepEqual(c.plan(a.key).ready,[]);
assert.deepEqual(c.view(b.key).priority,'normal');
result.commands=commands;
pass('controls, idempotency, stale/wrong project, no resume after cancellation');

const now=Date.now(),recent=new Date(now-500).toISOString(),old=new Date(now-600000).toISOString();
const rows=projects.map((project,i)=>({
  project,issue:'TEST-'+(i+1),status:['running','in_review','done'][i],runId:'run-'+i,
  updatedAt:recent,lastEventAt:i===0?old:recent,evidence:'events#'+i,pending:i===1?'等待样页审批':null,
  usage:i===0?{input:70,output:30}:null
}));
rows.push({...rows[0],project:'outside',issue:'private'});
const original=structuredClone(rows);
const query=s=>c.query(request('library','q',s),rows,{now,staleMs:60000});
const asRead=()=>sha(readFileSync(file));
const before=asRead();
const report=query('各项目怎么样了？');
assert.equal(report.length,3);
assert.deepEqual(report.map(x=>x.status),['unknown','in_review','unknown']);
assert.equal(report[0].alerts[0],'stale');
assert.equal(report[2].alerts[0],'unverified-output');
assert.equal(report[1].usage,null);
assert.deepEqual(query('谁在等我'),[report[1]]);
assert.deepEqual(query('哪些没有新进展'),[report[0],report[2]]);
assert.deepEqual(query('查进度'),[report[1]]);
assert.throws(()=>query('取消任务'),/read only/);
assert.deepEqual(rows,original);
assert.equal(asRead(),before);
result.reads={sha256Before:before,sha256After:asRead(),report};
pass('four scoped reads, unchanged database and caller snapshot, stale work and missing output');
const [missing,found,future]=summarize([
  {...rows[2],lastEventAt:null,usage:{input:-1,output:3}},
  {...rows[2],artifact:'v2.md',artifactVerified:true},
  {...rows[0],lastEventAt:new Date(now+10000).toISOString()}
],{now});
assert.equal(missing.usage,null);
assert(missing.alerts.includes('unknown-progress'));
assert.equal(found.status,'done');
assert(future.alerts.includes('clock-skew'));
pass('missing usage, clock skew, verified output');
c.close();

// Two new processes contend for the same request after both have opened the database.
const child=join(root,'claim.mjs');
writeFileSync(child,"import {openCoordinator} from "+JSON.stringify(local('index.mjs').href)+";\n"+
  "const c=openCoordinator(process.argv[2],['lab']);process.once('message',r=>{"+
  "const result=c.submit(r);c.close();process.send(result.duplicate);process.disconnect()});process.send('ready');");
const race=await Promise.all([1,2].map(async()=>{
  const p=fork(child,[file],{env:{HOME:root},timeout:15000});
  const exit=once(p,'exit');
  const [ready]=await once(p,'message');assert.equal(ready,'ready');
  return {p,exit};
}));
const duplicates=await Promise.all(race.map(async({p,exit})=>{
  const received=once(p,'message');
  p.send({...orders[2],requestId:'concurrent'});
  const [duplicate]=await received;
  assert.deepEqual(await exit,[0,null]);return duplicate;
}));
assert.deepEqual(duplicates.sort(),[false,true]);
const audit=new DatabaseSync(file,{readOnly:true});
const count=table=>audit.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
assert.equal(count('tasks'),4);
result.totals={tasks:count('tasks'),commands:count('commands'),events:count('events')};
audit.close();
pass('two competing submitters, exactly one new claim');

// Each intentionally weakened copy changes only one guard. All files remain in the test directory.
const source=readFileSync(local('index.mjs'),'utf8').replaceAll("from '../","from '"+local('../').href);
async function control(label,needle,replacement,missed){
  assert.equal(source.split(needle).length,2);
  const path=join(root,label+'.mjs');
  writeFileSync(path,source.replace(needle,replacement));
  const weak=await import(pathToFileURL(path));
  assert(missed(weak),'expected fault unseen: '+label);
  result.controls.push(label);
}
await control('history','request.origin!==\'explicit\'','false',
  m=>m.parseCommand({...orders[2],origin:'history'})!==null);
await control('stale','now-Date.parse(lastEventAt)>staleMs','false',
  m=>m.summarize([rows[0]],{now,staleMs:60000})[0].status==='running');
await control('missing-output','row.status===\'done\'','false',
  m=>m.summarize([rows[2]])[0].status==='done');
await control('partial','questions.some(q=>q.branches.includes(b))','false',m=>{
  const x=m.openCoordinator(':memory:',projects);
  const k=x.submit(orders[0]).task.key;
  x.stage(k,stageA);
  const bad=x.answer(k,firstAnswer);x.close();
  return bad.ready.includes('费用');
});
result.end=new Date();
const output=join(root,'result.json');
writeFileSync(output,JSON.stringify(result,null,2)+'\n');
console.log('PASS',result.checks.length,'checks,',result.controls.length,'negative controls',output);
