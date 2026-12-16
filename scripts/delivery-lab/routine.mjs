// Single explicitly requested local experiment bound to COW-11's private fixture.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
const [phase]=process.argv.slice(2);
assert(['trial','worker','stop','verify'].includes(phase));
const root='/private/tmp/coworker-inventory-9lV9Nz';
const company='/companies/3cbdd4d8-264d-4a0f-b707-36d1a2fa5c8c';
const host='http://127.0.0.1:46375';
const worker=phase==='worker';
const project='0d55ee4f-dcfa-4223-862f-f1fdf0c4a07b';
const now=()=>new Date().toISOString();
// Publish complete files only. A competing worker cannot overwrite the first receipt.
function write(name,data){
  const file=join(root,name+'.json'),temp=file+'.'+randomUUID()+'.part';
  try{
    fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx',flush:true});
    fs.linkSync(temp,file);
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
const read=name=>JSON.parse(fs.readFileSync(join(root,name+'.json'),'utf8'));
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const requested='我想每周四上午九点上海时间都看到这个文件清单。先在这个测试公司试一次，把模板调整成先列缺件、再列可恢复文件，保持客户文件原样。';
const description='仅盘点本项目合成样页和两版演示。先列缺件，再列可恢复文件。不改原件，禁止外发。';
const {PAPERCLIP_AGENT_ID:actor,PAPERCLIP_RUN_ID:run,PAPERCLIP_API_KEY:token}=process.env;
async function api(path,body,method=body?'POST':'GET'){
  const headers={'Content-Type':'application/json'};
  if(worker){
    assert(actor&&run&&token);
    headers.Authorization='Bearer '+token;
    headers['X-Paperclip-Run-Id']=run;
  }else headers.Origin=host;
  const res=await fetch(host+'/api'+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(10000),body:JSON.stringify(body)});
  if(!res.ok)throw Error(method+' '+path+' '+res.status+(worker?'':(await res.text()).slice(0,220)));
  return res.json();
}
async function wait(fn){
  for(let n=0;n<120;n++){
    const data=await fn();
    if(data)return data;
    await sleep(250);
  }
  throw Error('timeout');
}
assert.equal(read('job').project,project);
assert.equal(fs.realpathSync(root),root);
const exists=name=>fs.existsSync(join(root,name+'.json'));
const delivery=resolve(import.meta.dirname,'../../docs/evidence/delivery');
function uuid(value){
  assert.equal(typeof value,'string','missing run or issue ID');
  assert.match(value,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/,'invalid run or issue ID');
  return value;
}
const receipt=id=>'routine-result-'+uuid(id);
if(worker){
  assert.equal(process.cwd(),root);
  const config=read('routine');
  assert.equal(config.agent,actor);
  assert.equal(config.project,project);
  // The process adapter supplies a run ID. Never use the last trial's fired.json to pick work.
  const current=await api('/heartbeat-runs/'+uuid(run));
  assert.equal(current.id,run);
  assert.equal(current.agentId,actor);
  assert.equal('/companies/'+current.companyId,company);
  const ids=[current.issueId,current.nativeIssueId,current.contextSnapshot?.issueId,
    current.contextSnapshot?.taskId].filter(value=>value!=null);
  assert.equal(new Set(ids).size,1,'missing or conflicting issue binding');
  const id=uuid(ids[0]);
  const task=await api('/issues/'+id);
  assert.equal(task.id,id);
  assert.equal(task.projectId,project);
  assert.equal(task.assigneeAgentId,actor);
  assert.equal(task.originKind,'routine_execution');
  assert.equal(task.originId,uuid(config.id));
  for(const owner of [task.executionRunId,task.checkoutRunId])if(owner)assert.equal(owner,run);
  const final=receipt(id),pending='routine-pending-'+id;
  if(exists(final)||exists(pending)){
    const saved=exists(final);
    const record=read(saved?final:pending);
    assert.equal(record.id,id);
    assert(['done','blocked'].includes(record.status));
    assert.equal(task.status,record.status,'unconfirmed write or reopened task, review before resending');
    if(!saved){
      // A crash or disk error may have separated the remote update and the local receipt.
      const notes=await api('/issues/'+id+'/comments');
      const matches=notes.filter(c=>c.authorAgentId===actor&&c.body===record.comment);
      assert.equal(matches.length,1,'cannot confirm previous update');
      write(final,{...record,recoveredAt:now(),commentId:matches[0].id});
    }
    process.exit(0);
  }
  assert(['todo','in_progress'].includes(task.status));
  const template=(missing,recoverable)=>'## 缺件或校验异常\n\n'+(missing.join('\n')||'无。')+'\n\n## 可恢复文件\n\n'+recoverable.join('\n');
  const baseline=read('baseline');
  const recoverable=[],bad=[];
  for(const [name,hash] of Object.entries(baseline)){
    assert.match(name,/^(sample|v[12])\/(library\.pptx|page-[1-4]\.png)$/);
    const file=join(root,'input',name);
    if(!fs.existsSync(file)||fs.realpathSync(file)!==file||sha(file)!==hash){
      bad.push('- '+name);
      continue;
    }
    if(name.endsWith('.pptx'))execFileSync('/usr/bin/unzip',['-tq',file],{env:{PATH:'/usr/bin:/bin'}});
    recoverable.push('- '+name+' （SHA-256 前 12 位 '+hash.slice(0,12)+'）');
  }
  const ok=bad.length===0&&recoverable.length===12;
  const comment=template(bad,recoverable);
  const status=ok?'done':'blocked';
  const record={id,identifier:task.identifier,comment,run,status,preparedAt:now()};
  write(pending,record);
  const unblockDescriptor=ok?undefined:{owner:{agentId:actor},action:'等待负责人补齐缺件或核对文件版本，再人工确认复核安排。'};
  const completed=await api('/issues/'+id,{status,comment,unblockDescriptor},'PATCH');
  assert.equal(completed.id,id);
  assert.equal(completed.status,status);
  write(final,{...record,finished:now()});
  process.exit(0);
}
assert.equal((await api(company)).name,'CoWorker-Test');
const ref='/projects/'+project;
const stored=await api(ref);
assert.equal(stored.visibility,'private');
assert(stored.workspaces.some(w=>w.cwd===root&&w.isPrimary));
const original=read('baseline');
function validate(){
  for(const [name,hash] of Object.entries(original)){
    assert.equal(sha(join(delivery,name)),hash);
    assert.equal(sha(join(root,'input',name)),hash);
  }
  return sha(join(delivery,'dispatch/receipt.json'));
}
async function stop(){
  const config=read('routine');
  const path='/routines/'+config.id;
  const routine=await api(path);
  assert.equal(routine.projectId,project);
  assert.equal(routine.assigneeAgentId,config.agent);
  for(const trigger of routine.triggers){
    if(trigger.enabled)await api('/routine-triggers/'+trigger.id,{enabled:false},'PATCH');
  }
  if(routine.status!=='paused')await api(path,{status:'paused'},'PATCH');
  const final=await api(path);
  assert.equal(final.status,'paused');
  assert(final.triggers.every(t=>!t.enabled));
  console.log('confirmed paused',config.id,final.triggers.map(t=>t.enabled));
  return {status:final.status,disabled:final.triggers.map(t=>t.id),checkedAt:now()};
}
if(phase==='stop'){await stop();process.exit(0);}
if(phase==='trial'){
  assert(!exists('routine'));
  const receiptHash=validate();
  fs.copyFileSync(import.meta.filename,join(root,'routine.mjs'),fs.constants.COPYFILE_EXCL);
  const agent=await api(company+'/agents',{name:'跨馆还书每周核验员-9lV9Nz',role:'general',adapterType:'process',
    adapterConfig:{cwd:root,command:process.execPath,args:[join(root,'routine.mjs'),'worker'],timeoutSec:60},
    runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
  await wait(async()=> (await api('/agents/'+agent.id)).lifecycleState==='ready');
  if(!(await api(ref+'/access-members')).some(m=>m.subjectId===agent.id)){
    await api(ref+'/access-members',{subjectType:'agent',subjectId:agent.id});
  }
  const routine=await api(company+'/routines',{projectId:project,title:'每周四跨馆还书演示文件盘点',description,
    assigneeAgentId:agent.id,concurrencyPolicy:'coalesce_if_active'});
  write('routine',{id:routine.id,project,agent:agent.id,requested,description,receiptHash,initialStatus:routine.status});
  const path='/routines/'+routine.id;
  console.log('routine',routine.id);
  try{
    const initial=await api(path);
    assert.equal(initial.triggers.length,0);
    if(initial.status!=='active')await api(path,{status:'active'},'PATCH');
    const cronExpression='0 9 * * 4',timezone='Asia/Shanghai';
    const {trigger}=await api(path+'/triggers',{kind:'schedule',enabled:true,timezone,cronExpression});
    const active=await api(path);
    const [t]=active.triggers;
    write('schedule',{initialTriggers:0,status:active.status,id:t.id,enabled:t.enabled,timezone:t.timezone,cron:t.cronExpression,nextRunAt:t.nextRunAt,at:now()});
    assert.equal(t.id,trigger.id);
    assert.equal(t.enabled,true);
    assert.equal(t.timezone,timezone);
    assert.equal(t.cronExpression,cronExpression);
    const due=new Date(t.nextRunAt);
    assert.equal(due.getUTCDay(),4);
    assert.equal(due.getUTCHours(),1);
    assert.equal(due.getUTCMinutes(),0);
    assert(+due>Date.now()&&+due-Date.now()<=7*86400000);
    const idempotencyKey=project+':trial:'+t.nextRunAt;
    const fire=()=>api(path+'/run',{idempotencyKey,source:'api'});
    const first=await fire();
    write('fired',{id:first.id,linkedIssueId:first.linkedIssueId,idempotencyKey});
    console.log('trigger',t.id,'next',t.nextRunAt,'manual',first.id,first.linkedIssueId);
    const retry=await fire();
    assert.equal(retry.id,first.id);
    assert.equal(retry.linkedIssueId,first.linkedIssueId);
    write('retry',{id:retry.id,issue:retry.linkedIssueId});
    await wait(()=>exists(receipt(first.linkedIssueId)));
  }finally{
    write('stopped',await stop());
  }
}
const config=read('routine'),fired=read('fired'),result=read(receipt(fired.linkedIssueId));
assert.equal(result.id,fired.linkedIssueId);
const task=await api('/issues/'+fired.linkedIssueId);
assert.equal(task.status,'done');
assert.equal(task.projectId,project);
assert.equal(task.assigneeAgentId,config.agent);
const notes=await api('/issues/'+task.id+'/comments');
const matches=notes.filter(c=>c.authorAgentId===config.agent&&c.body===result.comment);
assert.equal(matches.length,1);
const runs=await api('/routines/'+config.id+'/runs');
assert.equal(runs.length,1);
assert.equal(runs[0].id,fired.id);
assert.equal(validate(),config.receiptHash);
const report={...config,schedule:read('schedule'),manual:fired,retry:read('retry'),result,commentId:matches[0].id,runCount:runs.length,stopped:read('stopped'),originalsUnchanged:true,verifiedAt:now()};
fs.writeFileSync(join(delivery,'dispatch/routine.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(task.identifier,task.status,result.run,report.stopped);
