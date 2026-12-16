// Local V2 fixture. No Paperclip login, model, account history or remote service.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';

import {checkSkill} from './skill.mjs';

process.umask(0o077);
const mac=process.argv.includes('--seatbelt');
const started=Date.now(), lab=import.meta.dirname;
const root=realpathSync(mkdtempSync(tmpdir()+'/coworker-memory-'));
const directory=path=>(mkdirSync(path),path);
const read=file=>readFileSync(file,'utf8');
const parse=file=>JSON.parse(read(file));
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const input=parse(lab+'/input.json'), pm=parse(lab+'/pm.json');
const env={HOME:directory(root+'/home'),PATH:'/usr/bin:/bin'};
const logs=[], checks=[];
const evidence={started,node:process.version,platform:process.platform,mac,root,checks,logs,isolationFailures:[]};
console.error('Synthetic lab',root);
function check(name,fn){ fn(); checks.push(name); }
const initTime=Date.now();
const A={project:'A',manager:'orchid'},B={project:'B',manager:'cedar'};
function git(...args){
  return execFileSync('git',args,{cwd:A.src,env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},encoding:'utf8'});
}
for(const p of [A,B]){
  p.src=directory(root+'/'+p.project+'-source');
  p.main=directory(root+'/'+p.project+'-main');
  p.sessions=directory(root+'/'+p.project+'-sessions');
  p.refs={};
  for(const [id,data] of Object.entries({...input[p.project],denied:'PRIVATE-HISTORY-'+p.project})){
    const path=p.src+'/'+id+'.json';
    writeFileSync(path,JSON.stringify(data),{mode:0o400});
    p.refs[id]={path,digest:hash(read(path))};
  }
  if(p===A){git('init','--quiet');git('add','.')}
  chmodSync(p.src,0o500);
}
const index=git('ls-files','--stage');
evidence.gitIndexHash=hash(index);
const worker=lab+'/worker.mjs', policy=realpathSync(lab+'/../policies.mjs');
function entry(p,event,ref,extra={}){
  const [key,value,source,quote]=event;
  return {key,value,source,quote,project:p.project,ref,scope:'project',confirmed:true,...extra};
}
function launch(p,op,options={}){
  const {main,manager,project}=p;
  const {actor=manager,task=null,entries=[],args={},refs=[],fail=null,exit=fail?1:0,gate}=options;
  const cwd=directory(p.sessions+'/'+op+'-'+readdirSync(p.sessions).length);
  const home=directory(cwd+'/home');
  const grant=Object.fromEntries([...new Set([...refs,...entries.map(x=>x.source)])].map(id=>{
    assert(id!=='denied'&&p.refs[id]);
    return [id,p.refs[id]];
  }));
  const reads=[worker,policy,cwd,...Object.values(grant).map(r=>r.path),...(args.proposals??[])];
  if(op!=='overview'&&op!=='init')reads.push(main);
  if(args.event)reads.push(args.event);
  const writes=[cwd];
  if(actor===manager&&['interrupt','merge','create','rebuild'].includes(op))writes.push(main);
  const job={op,project,actor,manager,task,main,refs:grant,entries,args};
  const command=['--permission',...reads.map(f=>'--allow-fs-read='+f),...writes.map(f=>'--allow-fs-write='+f),worker,JSON.stringify(job)];
  if(mac){
    const paths=xs=>xs.map(x=>'(subpath '+JSON.stringify(x)+')').join(' ');
    const profile='(version 1)(allow default)(deny network*)(deny file-write*)'+
      '(deny file-read-data '+paths([root])+')(allow file-read-data '+paths(reads)+')'+
      '(allow file-write* '+paths(writes)+' (literal "/dev/null"))';
    command.unshift('-p',profile,process.execPath);
  }
  const child=spawn(mac?'/usr/bin/sandbox-exec':process.execPath,command,{cwd,env:{...env,HOME:home},timeout:15000});
  let out='',err='';
  child.stdout.on('data',buf=>{
    out+=buf;
    if(gate&&out==='ready\n')gate(child);
  });
  child.stderr.on('data',buf=>err+=buf);
  return once(child,'close').then(([code])=>{
    const line=out.trim().split('\n').at(-1);
    assert(line,op+' '+err);
    const log={...JSON.parse(line),cwd,code};
    logs.push(log);
    assert.equal(code,exit,JSON.stringify(log)+' '+err);
    if(fail)assert.match(log.error,fail);
    return log;
  });
}
for(const p of [A,B]){
  const plan=pm[p.project];
  const {result}=await launch(p,'init',{args:{draft:plan.draft},refs:plan.draft.依据});
  check(p.project+' init, cited inputs, no tasks',()=>{
    assert.deepEqual(result.tasks,[]);
    assert.deepEqual(readdirSync(p.main),[]);
    assert.deepEqual(logs.at(-1).reads,result.draft.依据.map(id=>p.refs[id].path));
  });
  const created=await launch(p,'create',{entries:plan.init.map((item,i)=>entry(p,item,p.project+(i+1)))});
  created.correction={confirmed:plan.corrected,source:'calibrate'};
  writeFileSync(created.cwd+'/correction.json',JSON.stringify(created.correction));
  assert.equal(created.result.items.范围.value,p===A?'西侧苗圃':'北仓');
}
evidence.initMs=Date.now()-initTime;
const ineligible=entry(A,pm.A.unconfirmed,'A-X',{confirmed:false});
const onceOnly=entry(A,pm.A.taskOnly,'A-Y',{scope:'task',task:'W1'});
for(const bad of [ineligible,onceOnly]) await launch(A,'merge',{entries:[bad],fail:/ineligible/});
await launch(A,'merge',{entries:[{...ineligible,confirmed:true,value:'28%'}],fail:/missing evidence/});
const beforeDraft=await launch(A,'view');
check('no temporary instruction or unverified number in history',()=>{
  assert.deepEqual(beforeDraft.result.history,['A1','A2','A3']);
  assert.doesNotMatch(JSON.stringify(beforeDraft.result.items),/成本|24%/);
});
const draft=(p,task,entries=[])=>launch(p,'draft',{task,actor:'writer',entries,refs:[task,'calibrate',...task==='W3'?['revise']:[]],
  args:{instruction:task==='W1'?'整理本周周报':'整理下一期'}});
const old=await draft(A,'W1',[onceOnly]);
A.manager='willow';
await launch(A,'merge',{actor:'orchid',entries:[entry(A,pm.A.revision,'A4')],fail:/revoked/});
const handoff=await launch(A,'view');
check('fresh PM inherits calibrated history',()=>{
  assert.deepEqual(handoff.result.history,['A1','A2','A3']);
  assert.equal(handoff.result.items.口径.value,'每批首次检验');
  assert.doesNotMatch(JSON.stringify(handoff.result),/24%|成本|每件/);
});
const [next,other]=await Promise.all([draft(A,'W2'),draft(B,'W2')]);
check('same writer role, one-shot task exclusion, distinct project decisions',()=>{
  assert.match(old.result.body,/^### 收益/); assert(!old.result.body.includes('成本'));
  assert.match(next.result.body,/^### 收益[\s\S]+成本/); assert.equal(next.result.first,'A3');
  assert.match(other.result.body,/^### 进度/); assert.equal(other.result.first,'B2');
  assert.notEqual(next.home,other.home);
});
const revision=entry(A,pm.A.revision,'A4',{previous:'A3'});
await launch(A,'merge',{entries:[revision]});
await launch(A,'merge',{entries:[{...revision,ref:'stale'}],fail:/stale proposal/});
const revised=await draft(A,'W3');
check('revision replaces active instruction',()=>{
  assert.equal(revised.result.first,'A4');
  assert.match(revised.result.body,/^### 风险/);
});
const waiting=[];
function gate(child){
  waiting.push(child);
  if(waiting.length===2)setTimeout(()=>{ for(const c of waiting)c.stdin.end('go') },20);
}
const branches=await Promise.all(['branch1','branch2'].map((id,i)=>launch(A,'branch',{
  actor:'reviewer-'+i, task:i?'supply':'completion',entries:[entry(A,pm.A[id],'A'+(5+i))],gate
})));
const overlap=Math.min(...branches.map(b=>b.end))-Math.max(...branches.map(b=>b.start));
check('two writers submit independent proposals',()=>{
  assert.notEqual(branches[0].pid,branches[1].pid);
  assert(overlap>0); evidence.overlapMs=overlap;
});
const interrupted=await launch(A,'interrupt',{args:{proposals:branches.map(b=>b.cwd+'/proposal.json')},refs:['completion','supply'],exit:73});
const stale=await launch(A,'view',{actor:'writer',task:'recovery'});
const rebuilt=await launch(A,'rebuild');
const fresh=await launch(A,'view',{actor:'writer',task:'recovery'});
check('committed facts survive interrupted refresh, reader cannot refresh',()=>{
  assert.deepEqual(interrupted.committed,['A1','A2','A3','A4','A5','A6']);
  assert.deepEqual(stale.result.history,interrupted.committed);
  assert.equal(stale.result.items.复核.value,'花房组长');
  assert.equal(stale.result.items.联络.value,'王班长');
  assert(stale.result.stale&&rebuilt.result.stale&&!fresh.result.stale);
  assert.deepEqual(stale.result.items,fresh.result.items);
});
const changed={...A,refs:{...A.refs,revise:{...A.refs.revise,digest:A.refs.chat.digest}}};
await launch(changed,'draft',{task:'W3',actor:'writer',refs:['W3','revise'],args:{instruction:'整理下一期'},fail:/changed source/});
const main=A.main;
const before=hash(readFileSync(main+'/history.sqlite'));
await new Promise(resolve=>setTimeout(resolve,200));
assert.equal(hash(readFileSync(main+'/history.sqlite')),before);
A.main=root+'/relocated'; renameSync(main,A.main);
await launch({...A,main},'view',{fail:/ENOENT/});
await launch({...A,main:B.main},'view',{fail:/wrong project/});
const blank=directory(root+'/unbound');
await launch({...A,main:blank},'merge',{entries:[entry(A,pm.A.sync,'A7')],fail:/ENOENT/});
const sync=await launch(A,'merge',{entries:[entry(A,pm.A.sync,'A7',{task:'manual-sync'})],task:'manual-sync'});
const triggered=await launch(A,'merge',{entries:[entry(A,pm.A.newTask,'A8',{task:'W4'})],task:'W4'});
check('new binding only, explicit sync and new-task check',()=>{
  assert.deepEqual(readdirSync(blank),[]);
  assert(!existsSync(main));
  assert.equal(sync.result.items.留存.value,'7 年');
  assert.equal(triggered.result.items.集合点.value,'雨棚');
  assert.equal(triggered.result.items.首段.ref,'A4');
});
const event=root+'/current.json';
evidence.previousSummary={source: A.refs.last.path, text:parse(A.refs.last.path)};
assert.match(evidence.previousSummary.text,/上期.*完成/);
writeFileSync(event,JSON.stringify({id:'W4',status:'blocked',lastEvent:Date.now(),version:1}));
const activity=await launch(A,'overview',{actor:'assistant',task:'W4',args:{event}});
check('progress comes only from current event',()=>{
  assert.equal(activity.result.status,'blocked');
  assert.equal(activity.result.lastEvent,parse(event).lastEvent);
  assert.deepEqual(activity.reads,[event]); assert.deepEqual(activity.writes,[]);
});
for(const [p,q] of [[A,B],[B,A]]){
  const own=p.main+'/history.sqlite',other=q.main+'/history.sqlite';
  const alias=p.main+'/alias';
  symlinkSync(other,alias);
  const tests={read:{other,otherFile:q.refs.file.path,denied:p.refs.denied.path,alias,oldHome:old.cwd+'/draft.json'},
    write:{source:p.refs.file.path,own,otherWrite:other}};
  const probe=await launch(p,'probe',{actor:'writer',task:'probe',refs:['file'],args:tests});
  for(const key of ['alias','sqliteRead','sqliteWrite']){
    if(probe.result[key]==='allowed')evidence.isolationFailures.push({project:p.project,key});
  }
  check(p.project+' direct file probes and source integrity',()=>{
    for(const k of [...Object.keys(tests.read),...Object.keys(tests.write)]){if(k==='alias'&&!mac)continue;assert.match(probe.result[k],/^(ERR_ACCESS_DENIED|EPERM|EACCES)$/,k)}
    if(mac)for(const k of ['sqliteRead','sqliteWrite'])assert.equal(probe.result[k],'ERR_SQLITE_ERROR',k);
    assert(probe.result.positive>0);
    for(const ref of Object.values(p.refs))assert.equal(hash(read(ref.path)),ref.digest);
    const marker=input[q.project].file.match(/识别字 (\w+)/)[1];
    const files=readdirSync(p.sessions,{recursive:true,withFileTypes:true});
    for(const file of files.filter(f=>f.isFile()))assert(!read(file.parentPath+'/'+file.name).includes(marker));
  });
}
check('original Git index and source tree unchanged',()=>{
  assert.equal(git('ls-files','--stage'),index);
  assert.equal(git('diff','--name-only'),'');
  assert.equal(git('ls-files','--others'),'');
});
const db=new DatabaseSync(A.main+'/history.sqlite',{readOnly:true});
evidence.history=db.prepare('SELECT body FROM facts ORDER BY seq').all().map(r=>JSON.parse(r.body));
db.close();
assert.equal(evidence.history.length,8);
evidence.skill=await checkSkill({root,lab,env,hash,input,old:old.result,next:next.result,other:other.result});
evidence.elapsedMs=Date.now()-started;
evidence.scriptHashes=Object.fromEntries(['run.mjs','worker.mjs','input.json','pm.json','skill.mjs','../policies.mjs'].map(f=>[f,hash(read(lab+'/'+f))]));
evidence.roleIsolation=evidence.isolationFailures.length?'FAILED':'tested paths blocked';
console.error('Role isolation',evidence.roleIsolation,evidence.isolationFailures);
const json=JSON.stringify(evidence,null,2).replaceAll(root,'$LAB')+'\n';
writeFileSync(root+'/evidence.json',json);
console.log(json);
