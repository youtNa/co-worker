// Additional phases of the same authenticated fixture. No sending or approval.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {openCoordinator} from '../dev-coordinator/index.mjs';
import {publish,memory} from '../policies.mjs';
import {runIsolated} from '../dev-boundary/index.mjs';
import {openMeter} from '../dev-meter/meter.mjs';
const [phase,root,lab]=process.argv.slice(2);
assert.match(root,/^\/private\/tmp\/coworker-chain-\w{6}$/);
assert.equal(fs.realpathSync(root),root);
const worker=phase==='worker';
const origin='http://127.0.0.1:46381',cwd=root+'/A';
const read=p=>fs.readFileSync(p,'utf8');
const hash=p=>createHash('sha256').update(read(p)).digest('hex');
const get=name=>JSON.parse(read(root+'/'+name+'.json'));
const has=name=>fs.existsSync(root+'/'+name+'.json');
const save=(name,x)=>publish(root+'/'+name+'.json',JSON.stringify(x,null,2)+'\n');
const now=()=>new Date().toISOString();
const j=get('A/job'),project=j.project,company='/companies/'+get('board').company;
const {PAPERCLIP_AGENT_ID:actor,PAPERCLIP_RUN_ID:run,PAPERCLIP_API_KEY:token}=process.env;
const session=worker?null:JSON.parse(read(lab+'/session.json'));
async function api(path,body,method=body?'POST':'GET'){
  const headers={'Content-Type':'application/json'};
  if(worker){
    assert(actor&&run&&token);
    headers.Authorization='Bearer '+token;
    headers['X-Paperclip-Run-Id']=run;
  }else{
    headers.Origin=origin;
    headers.Cookie=session.cookie;
  }
  const r=await fetch(origin+'/api'+path,{method,headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error(method+' '+path+' HTTP '+r.status+' '+(worker?'':(await r.text()).slice(0,130)));
  return r.json();
}
async function wait(label,fn,timeout=55000){
  const end=Date.now()+timeout;
  do{
    if(!worker&&has('problem'))throw Error(JSON.stringify(get('problem')));
    const r=await fn();if(r)return r;
    await sleep(220);
  }while(Date.now()<end);
  throw Error('timeout '+label);
}
async function agent(role){
  const a=await api(company+'/agents',{name:role+'-'+root.slice(-6),role:'general',adapterType:'process',
    adapterConfig:{cwd,command:process.execPath,args:[import.meta.filename,'worker',root,role],timeoutSec:220},
    runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
  await wait('ready',async()=>(await api('/agents/'+a.id)).lifecycleState==='ready');
  const members='/projects/'+project+'/access-members';
  if(!(await api(members)).some(m=>m.subjectId===a.id))await api(members,{subjectType:'agent',subjectId:a.id});
  return a.id;
}
async function execute(){
  assert.equal(process.cwd(),cwd);
  const r=await api('/heartbeat-runs/'+run);
  assert.equal(r.agentId,actor);
  const ids=new Set([r.issueId,r.nativeIssueId,r.contextSnapshot?.issueId,r.contextSnapshot?.taskId].filter(Boolean));
  assert.equal(ids.size,1);
  const [id]=ids,ref='/issues/'+id;
  const issue=await api(ref);
  assert.equal(issue.projectId,project);
  assert.equal(issue.assigneeAgentId,actor);
  if(lab==='control'){
    const {key,agent,issue:ticket}=get('control');
    assert.equal(actor,agent);assert.equal(id,ticket);
    const c=openCoordinator(root+'/control.sqlite',['A']);
    save('checkpoint',{at:now(),run,id});
    await wait('pause',()=>c.view(key).state==='paused');
    save('paused',{at:now(),state:c.view(key).state,run});
    await wait('resume',()=>c.view(key).state==='active');
    const resumed=c.view(key);
    assert(resumed.omitCost&&resumed.template==='风险优先');
    assert.equal(resumed.priority,'urgent');
    const step='风险优先，内部草稿，不含金额。';
    publish(cwd+'/controlled.md',step);
    save('resumed',{at:now(),run,digest:hash(cwd+'/controlled.md'),resumed});
    await wait('cancel',()=>c.view(key).state==='cancelled');
    c.close();
    save('cancelled',{at:now(),run});
    // The controller commits the cancellation using its own authenticated identity.
    return;
  }
  const t=get('timer');
  assert.equal(t[lab],actor);
  assert.equal(issue.originId,t.routine);
  assert.equal(issue.originKind,'routine_execution');
  const draft=cwd+'/scheduled-'+id+'.md';
  const note={at:now(),id,run,actor,identifier:issue.identifier};
  if(lab==='scheduled'){
    const isolation=await runIsolated({input:cwd+'/input.jsonl',peer:root+'/B/input.jsonl',
      output:cwd+'/projected-'+id+'.txt',mode:'extract',port:46381});
    const db=memory(cwd,project,j.pm);
    const pref=db.current(actor).items.preference;
    assert.equal(pref.actor,j.pm);assert.equal(pref.source,j.source);
    assert.equal(pref.value,'风险优先');
    db.close();
    publish(draft,pref.value+'\n'+read(cwd+'/projected-'+id+'.txt').split('\n')[0]+'\n');
    save('arrived',{...note,isolation,sha:hash(draft),preference:pref});
    await wait('policy',()=>has('policy'),190000);
    const gate=(await api(ref)).executionPolicy;
    assert.deepEqual(gate.stages.map(s=>s.type),['review','approval']);
    assert.equal(gate.stages[0].participants[0].agentId,t.auditor);
    assert.equal(gate.stages[1].participants[0].type,'user');
    await api(ref,{status:'done',comment:'周期内部稿 '+hash(draft)},'PATCH');
  }else{
    assert.equal(lab,'auditor');assert.equal(issue.executionState.currentStageType,'review');
    const text=read(draft);
    assert.equal(hash(draft),get('arrived').sha);
    assert(text.includes('A1 '+JSON.parse(read(cwd+'/input.jsonl').split('\n')[0]).text));
    save('audited',{...note,sha:hash(draft)});
    await api(ref,{status:'done',comment:'已对照来源，等待终审 '+hash(draft)},'PATCH');
  }
}
async function control(){
  const c=openCoordinator(root+'/control.sqlite',['A']);
  const order={source:'codex',origin:'explicit',project:'A',requestId:'checkpoint',instruction:'请整理本周周报'};
  const {key}=c.submit(order).task;
  const a=await agent('control');
  const issue=await api(company+'/issues',{title:'安全点控制验证',projectId:project,status:'backlog',
    assigneeAgentId:a,idempotencyKey:key,allowDuplicate:true,responsibleUserId:session.owner});
  const ref='/issues/'+issue.id;
  save('control',{key,agent:a,issue:issue.id,identifier:issue.identifier});
  await api(ref,{status:'todo'},'PATCH');
  await wait('checkpoint',()=>has('checkpoint'));
  const actions=[];
  function send(instruction){
    const revision=c.view(key).revision;
    const input={...order,instruction,requestId:'checkpoint-'+revision,target:key,revision};
    const {task}=c.submit(input);
    assert(c.submit(input).duplicate);
    actions.push({instruction,state:task.state,revision:task.revision,at:now()});
    return task;
  }
  send('暂停任务');
  await wait('paused',()=>has('paused'));
  send('周报模板改为风险优先');send('别再展示成本数据');
  assert.equal(send('优先级调为紧急').priority,'urgent');
  assert.equal((await api(ref,{priority:'critical'},'PATCH')).priority,'critical');
  await sleep(550);assert(!has('resumed'));
  send('继续任务');
  await wait('resumed',()=>has('resumed'));
  send('取消任务');
  await wait('cancelled',()=>has('cancelled'));
  const status=await api(ref,{status:'cancelled'},'PATCH');
  assert.equal(status.status,'cancelled');
  assert.throws(()=>send('继续任务'),/cancelled/);
  c.close();
  const ledger=openMeter(cwd+'/control.sqlite');
  // Emulate a known pre-send failure, never make an external request.
  const attempts=[];
  for(let n=0;n<8;n++){
    const spec={task:issue.id,key:'write-'+n,kind:'write',budget:0};
    const grant=ledger.start(spec);attempts.push(grant);
    if(grant.ok)ledger.finish({...spec,ok:false});
  }
  const limited=ledger.summary(issue.id);
  assert.equal(limited.escalations,1);assert.equal(limited.writes,2);
  ledger.close();
  save('control-result',{...get('control'),events:['checkpoint','paused','resumed','cancelled'].map(get),actions,attempts,limited});
  console.log('PASS cooperative pause, priority, resume, cancel',issue.identifier);
}
async function arm(){
  const scheduled=await agent('scheduled'),auditor=await agent('auditor');
  const routine=await api(company+'/routines',{title:'仅一次离线补跑核验 '+root.slice(-6),projectId:project,
    assigneeAgentId:scheduled,concurrencyPolicy:'coalesce_if_active',catchUpPolicy:'enqueue_missed_with_cap'});
  const ref='/routines/'+routine.id;
  const target=new Date(Date.now()+135000);
  const cron=target.getUTCMinutes()+' '+((target.getUTCHours()+8)%24)+' * * *';
  const {trigger}=await api(ref+'/triggers',{kind:'schedule',timezone:'Asia/Shanghai',cronExpression:cron});
  save('timer',{scheduled,auditor,routine:routine.id,trigger:trigger.id,cron,due:trigger.nextRunAt,armed:now()});
  assert.equal(Date.parse(trigger.nextRunAt),Math.floor(+target/60000)*60000);
  assert.equal((await api(ref+'/runs')).length,0);
  console.log('armed',trigger.nextRunAt);
}
async function retire(){
  const t=get('timer'),ref='/routines/'+t.routine;
  await api('/routine-triggers/'+t.trigger,{enabled:false},'PATCH');
  await api(ref,{status:'paused'},'PATCH');
  const final=await api(ref);
  assert.equal(final.status,'paused');assert(final.triggers.every(x=>!x.enabled));
  return {status:final.status,disabled:final.triggers.map(x=>x.id),at:now()};
}
async function resume(){
  const t=get('timer'),ref='/routines/'+t.routine;
  const control=get('control-result');
  const output={timer:t,control};
  try{
    assert(Date.now()>Date.parse(t.due));
    const a=await wait('arrival',()=>has('arrived')&&get('arrived'));
    const path='/issues/'+a.id;
    const gate={maxReviewRounds:3,stages:[
      {type:'review',participants:[{type:'agent',agentId:t.auditor}]},
      {type:'approval',participants:[{type:'user',userId:session.owner}]}]};
    const patched=await api(path,{executionPolicy:gate,responsibleUserId:session.owner},'PATCH');
    assert.equal(patched.executionPolicy.stages.length,2);
    if(!has('policy'))save('policy',{at:now(),id:a.id});
    const submitted=await wait('pending approval',async()=>{
      const task=await api(path);
      assert.notEqual(task.status,'done');
      return task.assigneeUserId===session.owner&&task.executionState?.currentStageType==='approval'&&task;
    });
    const runs=await api(ref+'/runs');
    assert.equal(runs.length,1);assert.equal(runs[0].linkedIssueId,a.id);assert.equal(runs[0].triggerId,t.trigger);
    const notes=await api(path+'/comments');
    for(const id of [t.scheduled,t.auditor])assert.equal(notes.filter(x=>x.authorAgentId===id&&x.body.includes(a.sha)).length,1);
    const cancelled=await api('/issues/'+control.issue);
    assert.equal(cancelled.status,'cancelled');
    const prior=(await api(company+'/heartbeat-runs')).filter(r=>r.agentId===control.agent);
    assert.equal(prior.length,1);assert.equal(prior[0].id,control.events[0].run);
    assert.equal(hash(cwd+'/controlled.md'),control.events[2].digest);
    Object.assign(output,{arrival:a,policy:get('policy'),review:get('audited'),occurrence:runs[0].id,
      status:submitted.status,stage:submitted.executionState.currentStageType,cancelled:cancelled.status,
      comments:notes.map(n=>n.id),cancelRuns:prior.length});
  }finally{output.retired=await retire()}
  save('continuity',output);
  console.log('PASS one scheduled run, separate reviewer, human pending and disabled');
}
if(worker){
  try{await execute()}catch(e){
    save('problem',{role:lab,error:e.message.slice(0,150),line:e.stack.split('\n').find(l=>l.includes('continuity.mjs'))});
    throw e;
  }
}else{
  assert.equal((await api('/health')).deploymentMode,'authenticated');
  assert.equal(session.company,get('board').company);
  if(phase==='control')await control();
  else if(phase==='arm')await arm();
  else if(phase==='resume')await resume();
  else if(phase==='stop')console.log(await retire());
  else throw Error('phase');
}
