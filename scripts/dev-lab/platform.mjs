// End-to-end development experiment. Never point at an existing board.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {pendingReason} from './pending.mjs';
import {openCoordinator} from '../dev-coordinator/index.mjs';
import {openMeter} from '../dev-meter/meter.mjs';
import {runIsolated} from '../dev-boundary/index.mjs';
import {memory,publish} from '../policies.mjs';

const [mode,dir,k,role]=process.argv.slice(2);
const worker=mode==='worker',origin='http://127.0.0.1:46381';
const keys=['A','B','C'];
const fixtures={
 A:{order:'请整理本周周报',subject:'场馆导览',preference:'风险优先',text:'北馆导览设备本周在一层试用，二层仍在准备。',question:'已试用的楼层',choices:['二层','一层','未知']},
 B:{order:'请提炼客户案例',subject:'旧物回收',preference:'流程优先',text:'交接点按箱码登记，再由人工核对重量。单号没有用于登记。',question:'登记字段',choices:['单号','未知','箱码']},
 C:{order:'请开展内部调研',subject:'内部索引',preference:'先列差异',text:'本轮比较东库和西库，只有东库已启用索引。',question:'已启用索引的库',choices:['东库','西库','未知']},
};
const digest=x=>createHash('sha256').update(x).digest('hex');
const read=path=>fs.readFileSync(path,'utf8');
const load=path=>JSON.parse(read(path));
const save=(path,value)=>publish(path,JSON.stringify(value,null,2)+'\n');
const now=()=>new Date().toISOString();
const root=mode==='submit'?fs.mkdtempSync('/private/tmp/coworker-chain-'):dir;
assert.match(root,/^\/private\/tmp\/coworker-chain-\w{6}$/);
assert.equal(fs.realpathSync(root),root);
const file=(id,name)=>root+'/'+id+'/'+name;
const job=id=>load(file(id,'job.json'));
const {PAPERCLIP_RUN_ID:run,PAPERCLIP_AGENT_ID:actor,PAPERCLIP_API_KEY:token}=process.env;
const session=worker?null:load((mode==='submit'?dir:k)+'/session.json');
const company='/companies/'+(worker?load(root+'/board.json').company:session.company);
async function api(path,body,method=body?'POST':'GET',probe=false){
  const headers={'Content-Type':'application/json'};
  if(worker){
    assert(token&&actor&&run);
    headers.Authorization='Bearer '+token;
    headers['X-Paperclip-Run-Id']=run;
  }else if(!probe){
    headers.Cookie=session.cookie;
    headers.Origin=origin;
  }
  const r=await fetch(origin+'/api'+path,{method,headers,body:JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(8000)});
  if(probe){await r.body?.cancel();return r.status}
  if(!r.ok)throw Error(method+' '+path+' HTTP '+r.status+' '+(worker?'':(await r.text()).slice(0,170)));
  return r.json();
}
async function until(label,check,timeout=110000){
  const end=Date.now()+timeout;
  do{
    for(const id of keys)if(fs.existsSync(file(id,'fault')))throw Error(read(file(id,'fault')));
    const value=await check();
    if(value)return value;
    await sleep(180);
  }while(Date.now()<end);
  throw Error('timed out '+label);
}
async function authenticate(){
  const h=await api('/health');
  assert.equal(h.deploymentMode,'authenticated');
  if(h.version)assert.equal(h.version,'2026.1207.0');
  const companies=await api('/companies');
  assert.equal(companies.length,1);
  assert.equal(companies[0].id,session.company);
  assert.equal(companies[0].name,'CoWorker-Dev-Test');
  const anonymous=await api('/companies',undefined,'GET',true);
  assert([401,403].includes(anonymous));
  return {anonymous,mode:h.deploymentMode,version:h.version??null};
}
async function createAgent(id,role){
  const cwd=root+'/'+id;
  const a=await api(company+'/agents',{name:role+'-'+id+'-'+root.slice(-6),role:'general',adapterType:'process',
    adapterConfig:{cwd,command:process.execPath,args:[import.meta.filename,'worker',root,id,role],timeoutSec:180},
    runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
  await until('ready',async()=>(await api('/agents/'+a.id)).lifecycleState==='ready',30000);
  return a.id;
}
function input(id){
  const f=fixtures[id];
  return [{ref:id+'1',text:f.text,unused:'not-approved-for-model'},
    {ref:id+'2',text:'以后交付采用'+f.preference+'。本期不提成本。'}]
    .map(r=>JSON.stringify(r)+'\n').join('');
}
const coord=()=>openCoordinator(root+'/control.sqlite',keys);
const cmd=(project,instruction,requestId)=>({source:'codex',origin:'explicit',project,instruction,requestId});
async function submit(){
  const auth=await authenticate();
  console.log('Workspace',root);
  save(root+'/board.json',{company:session.company,auth});
  const c=coord();
  for(const id of keys){
    fs.mkdirSync(root+'/'+id);
    publish(file(id,'input.jsonl'),input(id));
    const f=fixtures[id];
    const pm=await createAgent(id,'pm');
    const reviewer=id==='C'?null:await createAgent(id,'review');
    const project=await api(company+'/projects',{name:f.subject+'-'+root.slice(-6),visibility:'private',leadAgentId:pm,
      workspace:{name:id,cwd:root+'/'+id,isPrimary:true,sourceType:'local_path'}});
    const path='/projects/'+project.id+'/access-members';
    for(const subjectId of [pm,reviewer].filter(Boolean)){
      if(!(await api(path)).some(m=>m.subjectId===subjectId))await api(path,{subjectType:'agent',subjectId});
    }
    const req=cmd(id,f.order,'original-'+id);
    assert.equal(c.submit({...req,origin:'history'}),null);
    const {task,duplicate}=c.submit(req);
    assert(!duplicate);
    assert(c.submit(req).duplicate);
    const spec={title:f.order,projectId:project.id,assigneeAgentId:pm,status:'backlog',responsibleUserId:session.owner,
      idempotencyKey:task.key,allowDuplicate:true,description:'仅供内部验证，未授权外发。'};
    if(reviewer)spec.executionPolicy={maxReviewRounds:3,stages:[
      {type:'review',participants:[{type:'agent',agentId:reviewer}]},
      {type:'approval',participants:[{type:'user',userId:session.owner}]}]};
    const issue=await api(company+'/issues',spec);
    assert.equal((await api(company+'/issues',spec)).id,issue.id);
    const anonymous=await api('/issues/'+issue.id,undefined,'GET',true);
    assert([401,403,404].includes(anonymous));
    save(file(id,'job.json'),{id,project:project.id,pm,review:reviewer,issue:issue.id,identifier:issue.identifier,
      source:digest(input(id)),key:task.key,order:f.order,kind:task.kind,anonymous});
  }
  c.close();
  for(const id of keys)await api('/issues/'+job(id).issue,{status:'todo'},'PATCH');
  save(root+'/submitted.json',{pid:process.pid,at:now()});
  console.log('Submitted',keys.map(id=>job(id).identifier));
}
async function generate(j,material,meter){
  const task=j.issue,key='extract';
  assert(meter.start({task,key,kind:'model',budget:2048,reserve:2048}).ok);
  const {question,choices}=fixtures[j.id];
  const started=now();
  const payload={model:'deepseek-r1:8b',stream:false,options:{temperature:0,num_predict:128,num_ctx:2048,seed:17},
    prompt:'仅提取虚构材料中'+question+'，从枚举选择一项。\n'+material,
    format:{type:'object',properties:{name:{type:'string',enum:choices}},required:['name']}};
  let result;
  try{
    const res=await fetch('http://127.0.0.1:46382/api/generate',{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(80000)});
    assert(res.ok);result=await res.json();
  }catch(e){meter.finish({task,key,ok:false});throw e}
  const inputCount=result.prompt_eval_count,output=result.eval_count;
  const state=meter.finish({task,key,ok:result.done_reason==='stop',input:inputCount,output});
  assert(!state.blocked);
  assert(!meter.start({task,key,kind:'model',reserve:2048}).ok);
  const name=JSON.parse(result.response).name;
  assert(choices.includes(name));
  const usage={input:inputCount,output,started,ended:now(),name};
  save(file(j.id,'usage.json'),usage);
  return usage;
}
const evidence=(id,row)=>id+'1 '+row;
async function work(){
  assert(keys.includes(k)&&['pm','review','handoff','limited'].includes(role));
  assert.equal(process.cwd(),root+'/'+k);
  const j=job(k),peer=job(keys[(keys.indexOf(k)+1)%3]);
  const secondary=role==='handoff'||role==='limited';
  const link=secondary?await until('binding',()=>fs.existsSync(role+'.json')&&load(role+'.json'),20000):j;
  const task=link.issue,path='/issues/'+task;
  const current=await api('/heartbeat-runs/'+run);
  assert.equal(current.agentId,actor);
  const ids=[current.issueId,current.nativeIssueId,current.contextSnapshot?.issueId,current.contextSnapshot?.taskId].filter(Boolean);
  assert.deepEqual([...new Set(ids)],[task]);
  const issue=await api(path);
  assert.equal(issue.projectId,j.project);
  assert.equal(issue.assigneeAgentId,actor);
  assert.equal(secondary?link.agent:j[role],actor);
  const peerStatus=await api('/issues/'+peer.issue,undefined,'GET',true);
  assert([403,404].includes(peerStatus));
  const round=1+(issue.executionState?.changesRequestedCount??0);
  assert(round<=3);
  const key=role+'-'+round;
  const meter=openMeter('usage.sqlite');
  const started=now();
  const record={role,actor,run,task,round,peerStatus,started};
  let body;
  if(role==='limited'){
    for(let i=0;i<4;i++)assert(!meter.start({task,key:'attempt'+i,kind:'model',budget:10,reserve:2048}).ok);
    const budget=meter.summary(task);
    assert.equal(budget.escalations,1);assert.equal(budget.modelCalls,0);
    record.budget=budget;
    body={status:'blocked',comment:'调用前已拦截预算不足，等待一次集中复核。',
      unblockDescriptor:{owner:{agentId:actor},action:'由负责人确认预算。'}};
  }else if(role==='handoff'){
    const db=memory(process.cwd(),j.project,actor);
    const pref=db.current(actor).items.preference;
    assert.equal(pref.actor,j.pm);
    assert.equal(pref.value,fixtures[k].preference);
    assert(!JSON.stringify(db.history()).includes('本期不提成本'));
    db.append(actor,{key:'preference',scope:'project',project:j.project,ref:k+'3',source:'本次模拟校正',
      previous:pref.ref,confirmed:true,value:'先写结论'});
    record.history=db.history();
    assert.equal(db.current(actor).items.preference.value,'先写结论');
    db.close();
    body={status:'done',comment:'已接手并校正偏好，沿用记录 '+pref.ref+'，本期限制未继承。'};
  }else{
    assert.equal(digest(read('input.jsonl')),j.source);
    const pathOut=key+'.txt';
    record.isolation=await runIsolated({input:file(k,'input.jsonl'),output:file(k,pathOut),
      peer:file(peer.id,'input.jsonl'),port:46381,mode:'extract'});
    const material=read(pathOut);
    assert(!material.includes('not-approved-for-model'));
    const [fact,decision]=material.split('\n');
    const db=memory(process.cwd(),j.project,j.pm);
    if(role==='pm'&&round===1){
      const value=/以后交付采用([^。]+)。/.exec(decision)[1];
      db.append(actor,{project:j.project,key:'preference',value,ref:k+'2',source:j.source,scope:'project',confirmed:true});
    }
    const pref=db.current(actor).items.preference;
    assert.equal(pref.value,fixtures[k].preference);
    record.preference=pref.value;
    db.close();
    const artifact='draft-'+round+'.md';
    if(role==='pm'){
      if(round===1){
        save('ready.json',{run,actor,at:now(),source:record.isolation.outputSha256});
        if(k!=='C'){
          await until('safe point release',()=>fs.existsSync('continue.json'),115000);
          const release=load('continue.json');
          assert.equal(release.task,task);
          assert(release.ready.includes('draft'));
          assert(!release.ready.includes('publish'));
          record.plan=release;
          record.inference=await generate(j,fact,meter);
        }
      }
      // Deliberately remove provenance. A must repair once, B must escalate on the third rejection.
      const sourced=k==='C'||(k==='A'&&round===2);
      const statement=sourced?fact:fact.slice(3);
      const text=pref.value+'\n'+statement+(record.inference?'\n提取候选 '+record.inference.name:'')+'\n';
      publish(artifact,text);
      record.sha=digest(text);
      body={status:'done',comment:'内部稿 v'+round+' '+record.sha};
    }else{
      assert.equal(issue.executionState.currentStageType,'review');
      const text=read(artifact);
      const ok=text.split('\n')[1]===evidence(k,fixtures[k].text)&&text.includes(fact);
      record.accepted=ok;
      record.sha=digest(text);
      body={status:ok?'done':'in_progress',comment:(ok?'有原件出处，等待人工。':'退回，补原件编号。')+' v'+round+' '+record.sha};
    }
  }
  await reconcile(meter,task);
  const write='send-'+key;
  assert(meter.start({task,key:write,kind:'write',budget:role==='limited'?10:2048}).ok);
  save(key+'.json',{...record,decision:body.status,comment:body.comment,prepared:now()});
  // Reassignment can cancel this adapter after the server commits. A read-back reconciles it.
  await api(path,body,'PATCH');
  meter.finish({task,key:write,ok:true});
  meter.close();
}
async function reconcile(m,task){
  const pending=m.summary(task)?.pending??[];
  if(!pending.length)return;
  const notes=await api('/issues/'+task+'/comments');
  for(const p of pending){
    assert.equal(p.kind,'write');
    assert.match(p.key,/^send-(pm|review|handoff|limited)-[123]$/);
    const saved=load(p.key.slice(5)+'.json');
    const proof=notes.filter(n=>n.authorAgentId===saved.actor&&n.body===saved.comment);
    assert.equal(proof.length,1,'unconfirmed board acknowledgement');
    m.finish({task,key:p.key,ok:true});
  }
}
async function status(question='各项目怎么样了？'){
  const c=coord();
  const start=now();
  const runs=await api(company+'/heartbeat-runs');
  const observations=await Promise.all(keys.map(async id=>{
    const j=job(id),ref='/issues/'+j.issue;
    const [issue,notes]=await Promise.all([api(ref),api(ref+'/comments')]);
    const own=runs.filter(r=>[j.pm,j.review].includes(r.agentId));
    const active=own.find(r=>r.status==='running')??own[0];
    const ready=load(file(id,'ready.json'));
    const last=notes.at(-1);
    const usage=fs.existsSync(file(id,'usage.json'))?load(file(id,'usage.json')):null;
    const versions=[3,2,1].filter(v=>fs.existsSync(file(id,'draft-'+v+'.md')));
    const artifact=versions.length?'draft-'+versions[0]+'.md':null;
    const sha=artifact&&digest(read(file(id,artifact)));
    const verified=!!sha&&notes.some(n=>n.authorAgentId===j.pm&&n.body.includes(sha));
    const stage=issue.executionState?.currentStageType;
    const pending=pendingReason(issue,session.owner);
    const observation={project:id,issue:issue.identifier,status:issue.status,updatedAt:issue.updatedAt,
      lastEventAt:last?.createdAt??ready.at,runId:active?.id??ready.run,artifact,artifactVerified:verified,
      usage:usage&&{input:usage.input,output:usage.output},pending,evidence:last?.id??ready.source};
    return {observation,actor:issue.assigneeAgentId,owner:issue.assigneeUserId===session.owner,
      ...(stage?{stage}:{}),count:issue.executionState?.changesRequestedCount??0,sha,comments:notes.map(n=>n.id),
      runs:own.map(r=>({id:r.id,status:r.status,started:r.startedAt,finished:r.finishedAt}))};
  }));
  const result=c.query({source:'codex',origin:'explicit',instruction:question},observations.map(o=>o.observation));
  c.close();
  return {start,end:now(),question,observations,result};
}
async function observe(){
  await authenticate();
  await until('ready',()=>keys.every(id=>fs.existsSync(file(id,'ready.json')))&&fs.existsSync(root+'/submitted.json'),40000);
  const submitter=load(root+'/submitted.json');
  assert.throws(()=>process.kill(submitter.pid,0),{code:'ESRCH'});
  const a=job('A'),b=job('B');
  const c=coord();
  const findings=[
    {key:'date',branch:'draft',source:'A1',suggestion:'仅写已试用范围',impact:'避免把准备写成完成',options:['只写一层','等待']},
    {key:'date',branch:'scope',source:'A2',suggestion:'仅写已试用范围',impact:'先写范围',options:['只写一层','等待']},
    {key:'external',branch:'publish',source:'授权未提供',suggestion:'暂缓',impact:'不能发布',options:['暂缓','交人工复核'],holdOptions:['暂缓']}];
  const batch=c.stage(a.key,{version:1,branches:['draft','scope','publish'],findings});
  assert.equal(batch.questions.length,2);
  const planB=c.stage(b.key,{version:1,branches:['draft','publish'],findings:[findings[2]]});
  assert.deepEqual(planB.ready,['draft']);
  const control=(instruction,requestId)=>c.submit({...cmd('A',instruction,requestId),target:a.key,revision:c.view(a.key).revision}).task;
  const paused=control('暂停任务','pause');
  assert.equal(paused.state,'paused');
  assert.deepEqual(c.plan(a.key).ready,[]);
  const before=await status();
  assert.equal(before.result.length,3);
  for(const id of [0,1]){
    const row=before.observations[id];
    assert.equal(row.runs.length,1);
    assert.equal(row.runs[0].status,'running');
    assert.equal(row.comments.length,0);
  }
  const during=await status('谁在等我？');
  assert.deepEqual(during.observations.slice(0,2),before.observations.slice(0,2));
  const resume=control('继续任务','resume');
  const args={version:batch.version,revision:resume.revision,answers:{[batch.questions[0].id]:'只写一层'}};
  const partial=c.answer(a.key,args);
  assert.throws(()=>c.answer(a.key,args));
  assert.deepEqual(partial.waiting,['publish']);
  assert.deepEqual(partial.ready,['draft','scope']);
  c.close();
  save(root+'/gate.json',{submitter,batch,planB,paused:paused.state,resumed:resume.state,partial,before,during});
  for(const [j,plan] of [[a,partial],[b,planB]])save(file(j.id,'continue.json'),{task:j.issue,ready:plan.ready});
  await until('both requests reserved',()=>['A','B'].every(id=>{
    const m=openMeter(file(id,'usage.sqlite'));
    try{return m.summary(job(id).issue)?.modelCalls===1}finally{m.close()}
  }));
  const progress=[];
  for(let n=0;n<4;n++){
    progress.push(await status());
    await sleep(100);
  }
  save(root+'/progress.json',progress);
  await until('review',async()=>{
    const rows=await Promise.all(keys.map(id=>api('/issues/'+job(id).issue)));
    assert(rows.slice(0,2).every(x=>x.status!=='done'));
    return rows.slice(0,2).every(x=>x.assigneeUserId===session.owner)&&rows[2].status==='done';
  });
  for(const role of ['handoff','limited']){
    const id='C',j=job(id);
    const agent=await createAgent(id,role);
    const path='/projects/'+j.project+'/access-members';
    if(!(await api(path)).some(m=>m.subjectId===agent))await api(path,{subjectType:'agent',subjectId:agent});
    const issue=await api(company+'/issues',{title:role==='handoff'?'内部接手':'内部限额复测',assigneeAgentId:agent,
      projectId:j.project,status:'backlog',responsibleUserId:session.owner,idempotencyKey:j.key+role,allowDuplicate:true});
    save(file(id,role+'.json'),{role,agent,issue:issue.id,identifier:issue.identifier});
    await api('/issues/'+issue.id,{status:'todo'},'PATCH');
    await until(role,async()=>(await api('/issues/'+issue.id)).status===(role==='limited'?'blocked':'done'),30000);
  }
  await sleep(1400);
  return collect(false);
}
async function collect(afterRestart){
  const auth=await authenticate();
  const final=await status();
  const expected=[['approval',0,4],['review',3,6],[undefined,0,1]];
  const owners=await status('谁在等我？');
  assert.equal(owners.result.length,2);
  const report={auth,gate:load(root+'/gate.json'),progress:load(root+'/progress.json'),final,waiting:owners.result,projects:[]};
  for(const [i,id] of keys.entries()){
    const j=job(id),o=final.observations[i];
    const [stage,count,n]=expected[i];
    assert.equal(o.stage??undefined,stage);
    assert.equal(o.count,count);
    assert.equal(o.runs.length,n);
    assert.equal(o.comments.length,n);
    assert.equal(o.observation.artifactVerified,true);
    assert.equal(o.owner,i<2);
    assert.equal(o.observation.status,i<2?'in_review':'done');
    const notes=await api('/issues/'+j.issue+'/comments');
    const records=fs.readdirSync(root+'/'+id).filter(s=>/^(pm|review)-\d.json$/.test(s)).sort().map(s=>load(file(id,s)));
    assert.equal(records.length,n);
    const reviews=records.filter(r=>r.role==='review');
    assert.deepEqual(reviews.map(r=>r.accepted),[[false,true],[false,false,false],[]][i]);
    for(const review of reviews)assert.equal(review.sha,records.find(r=>r.role==='pm'&&r.round===review.round).sha);
    for(const r of records){
      assert(notes.some(x=>x.authorAgentId===r.actor&&x.body===r.comment));
      assert(o.runs.some(x=>x.id===r.run));
    }
    const m=openMeter(file(id,'usage.sqlite'));
    const meter=m.summary(j.issue);
    assert.equal(meter.pending.length,0);
    assert.equal(meter.writes,n);
    assert.equal(meter.modelCalls,i<2?1:0);
    const usage=i<2?load(file(id,'usage.json')):null;
    assert.equal(meter.total,usage?usage.input+usage.output:0);
    report.projects.push({job:j,records,meter,usage});
    if(id==='C'){
      for(const role of ['handoff','limited']){
        const next=load(file(id,role+'.json'));
        const task=await api('/issues/'+next.issue);
        const comments=await api('/issues/'+next.issue+'/comments');
        assert.equal(comments.length,1);
        const record=load(file(id,role+'-1.json'));
        assert.equal(comments[0].body,record.comment);
        assert.equal(comments[0].authorAgentId,next.agent);
        assert.equal(task.status,role==='limited'?'blocked':'done');
        report[role]={...next,record,status:task.status,meter:m.summary(next.issue),comment:comments[0].id};
      }
    }
    m.close();
  }
  const [a,b]=report.projects.map(p=>p.usage);
  report.overlap=Math.min(Date.parse(a.ended),Date.parse(b.ended))-Math.max(Date.parse(a.started),Date.parse(b.started));
  assert(report.overlap>0);
  report.at=now();
  if(afterRestart){
    const previous=load(root+'/report.json');
    assert.deepEqual(report.projects,previous.projects);
    assert.deepEqual(report.handoff,previous.handoff);
    assert.deepEqual(report.limited,previous.limited);
    assert.deepEqual(report.final.observations,previous.final.observations);
    report.portfolio=await portfolio(report);
  }
  save(root+(afterRestart?'/confirmed.json':'/report.json'),report);
  console.log('PASS',report.overlap,report.projects.map(p=>[p.job.identifier,p.meter.total]),afterRestart?'after restart':'before restart');
}
if(worker){
  try{await work()}catch(e){
    fs.writeFileSync('fault',role+' '+e.message.slice(0,210)+' '+e.stack.split('\n').find(s=>s.includes('platform.mjs')));
    throw e;
  }
}else if(mode==='submit')await submit();
else if(mode==='observe')await observe();
else if(mode==='collect')await collect(false);
else if(mode==='restart')await collect(true);
else throw Error('unsupported lab phase');

async function portfolio(report){
  const {timer,arrival,control}=load(root+'/continuity.json');
  const ref='/routines/'+timer.routine;
  const timerState=await api(ref);
  assert.equal(timerState.status,'paused');
  assert(timerState.triggers.every(t=>!t.enabled));
  const occurrences=await api(ref+'/runs');
  assert.equal(occurrences.length,1);
  assert.equal(occurrences[0].linkedIssueId,arrival.id);
  const jobs=new Map(keys.map(id=>[job(id).issue,id]));
  for(const [task,key] of [[arrival.id,'A'],[control.issue,'A'],[report.handoff.issue,'C'],[report.limited.issue,'C']])jobs.set(task,key);
  const snapshot=async()=>{
    const list=(await api(company+'/issues?limit=100')).filter(t=>keys.some(id=>job(id).project===t.projectId));
    assert.equal(list.length,jobs.size);
    return Promise.all(list.map(async entry=>{
      // List rows may omit executionState. No decision reason without a detail read.
      const t=await api('/issues/'+entry.id);
      assert.equal(t.id,entry.id);
      const key=jobs.get(t.id);
      assert.equal(t.projectId,job(key).project);
      const notes=await api('/issues/'+t.id+'/comments');
      const last=notes.at(-1);
      const main=report.final.observations.find(o=>o.observation.issue===t.identifier)?.observation;
      const pending=pendingReason(t,session.owner,t.id===report.limited.issue?report.limited.meter:null);
      const row={project:key,issue:t.identifier,updatedAt:t.updatedAt,status:t.status,pending,
        lastEventAt:last?.createdAt??t.updatedAt,evidence:last?.id??t.id,usage:main?.usage??null};
      if(main)Object.assign(row,{artifact:main.artifact,artifactVerified:main.artifactVerified,runId:main.runId});
      if(t.id===report.handoff.issue){
        row.artifact='preference-'+report.handoff.record.history.at(-1).ref;
        row.artifactVerified=last?.body===report.handoff.record.comment;
      }
      if(t.id===arrival.id){
        row.artifact='scheduled-'+arrival.id+'.md';
        row.artifactVerified=digest(read(file('A',row.artifact)))===arrival.sha&&notes.some(n=>n.body.includes(arrival.sha));
      }
      return row;
    }));
  };
  const rows=await snapshot();
  const c=coord();
  const views=['各项目怎么样了？','谁在等我？','哪些没有新进展？'].map(instruction=>({
    instruction,results:c.query({source:'codex',origin:'explicit',instruction},rows)}));
  c.close();
  assert.equal(views[0].results.length,7);
  assert.equal(views[1].results.length,4);
  assert.equal(views[2].results.length,0);
  const expectedReasons={
    [job('A').identifier]:'客户稿待终审',[job('B').identifier]:'返工超限待处理',
    [arrival.identifier]:'客户稿待终审',[report.limited.identifier]:'预算待复核'};
  assert.deepEqual(Object.fromEntries(views[1].results.map(r=>[r.issue,r.pending])),expectedReasons);
  assert.deepEqual(await snapshot(),rows);
  const runs=(await api(company+'/heartbeat-runs')).filter(r=>report.projects.some(p=>p.records.some(x=>x.run===r.id)));
  assert.equal(runs.length,11);
  assert(runs.every(r=>r.status==='succeeded'||(r.status==='cancelled'&&r.error==='Cancelled before issue reassignment')));
  return {views,checked:now(),reassigned:runs.filter(r=>r.status==='cancelled').map(r=>r.id),occurrences:occurrences.length};
}
