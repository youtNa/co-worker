// Integration regression against an isolated, disposable CoWorker-Test only.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {memory,evaluate,questions} from './policies.mjs';
import {createHash} from 'node:crypto';
import {isolatedModel,examples} from './isolated-model.mjs';

const [port,companyId,phase,path,key,role]=process.argv.slice(2);
assert.match(port,/^\d{4,5}$/);
assert.match(companyId,/^[a-f0-9-]{36}$/);
const url='http://127.0.0.1:'+port, company='/companies/'+companyId;
const root=phase==='prepare'?mkdtempSync('/private/tmp/coworker-suite-'):path;
assert.match(root,/^\/private\/tmp\/coworker-suite-[a-zA-Z0-9]{6}$/);
assert.equal(realpathSync(root),root);
const read=p=>readFileSync(root+'/'+p,'utf8');
const json=p=>JSON.parse(read(p));
const save=(p,data)=>writeFileSync(root+'/'+p,typeof data==='string'?data:JSON.stringify(data),{flag:'wx'});
const exists=p=>existsSync(root+'/'+p);
const projects=['A','B','C'], clients=projects.slice(0,2);
const feedback='测试用户要求本版删除成本信息，保留匹配方式。';
const runtime=phase==='work';
const {PAPERCLIP_AGENT_ID:actor,PAPERCLIP_RUN_ID:run,PAPERCLIP_API_KEY:token}=process.env;
async function api(endpoint,body,method=body?'POST':'GET'){
  const headers={'Content-Type':'application/json'};
  if(runtime){
    assert(actor&&run&&token);
    headers.Authorization='Bearer '+token;
    headers['X-Paperclip-Run-Id']=run;
  }else headers.Origin=url;
  const r=await fetch(url+'/api'+endpoint,{method,headers,body:JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error(endpoint+' '+r.status+' '+(await r.text()).slice(0,260));
  return r.json();
}
async function wait(label,fn,ms=95000){
  const until=Date.now()+ms;
  do{
    for(const k of projects)if(exists(k+'/error'))throw Error(read(k+'/error'));
    const v=await fn();
    if(v)return v;
    await sleep(250);
  }while(Date.now()<until);
  throw Error('timeout '+label);
}
const job=k=>json(k+'/job.json');
const issue=k=>'/issues/'+job(k).issue;
const get=k=>api(issue(k));
async function work(){
  assert(projects.includes(key)&&['pm','review'].includes(role));
  assert.equal(process.cwd(),root+'/'+key);
  const j=await wait('job',()=>exists(key+'/job.json')&&job(key),15000);
  assert.equal(j[role],actor);
  if(key==='C'){
    // One issue per scheduled occurrence, discovered via the assignee if no task ID was injected.
    const queued=await api(company+'/issues?assigneeAgentId='+actor);
    const rows=queued.filter(x=>x.projectId===j.project&&x.assigneeAgentId===actor&&['todo','in_progress'].includes(x.status));
    assert.equal(rows.length,1);
    const id=rows[0].id;
    assert.match(id,/^[a-f0-9-]{36}$/);
    const files=['left','right','missing'];
    const facts=files.map(f=>exists('C/'+f)?read('C/'+f):'缺少 '+f);
    assert.equal(facts[0],facts[1]);
    assert.equal(facts[2],'缺少 missing');
    const body='两份说明一致，均支持 '+facts[0]+'。'+facts[2]+'，未纳入比较。';
    if(!exists('C/'+id+'.md'))save('C/'+id+'.md',body);
    assert.equal(read('C/'+id+'.md'),body);
    return api('/issues/'+id,{status:'done',comment:body},'PATCH');
  }
  const task=await get(key);
  assert.equal(task.projectId,j.project);
  if(role==='review'&&key==='B'&&exists('B/v2.md')){
    const child=await wait('revision id',()=>exists('revision.json')&&json('revision.json'));
    const review=await api('/issues/'+child.id);
    assert.equal(review.projectId,j.project);
    assert.equal(review.assigneeAgentId,actor);
    assert.equal(review.parentId,j.issue);
    const text=read('B/v2.md');
    assert.equal(text,read('B/v1.md').replace(read('B/cost'),''));
    assert.equal(text,'系统按订单号自动匹配发票，异常交给人工。');
    assert(read('B/input/source.txt').includes('按订单号自动匹配'));
    save('B/checked2',{run,at:Date.now()});
    return api('/issues/'+child.id,{status:'done',comment:'复核通过。'+text},'PATCH');
  }
  assert.equal(task.assigneeAgentId,actor);
  const comments=await api(issue(key)+'/comments');
  const revised=comments.some(c=>c.body===feedback&&c.authorUserId==='local-board');
  const correction=comments.find(c=>c.authorAgentId===j.review&&c.body.startsWith('核对原文后改正'));
  const v=revised?2:1, file=key+'/v'+v+'.md';
  assert(!revised||key==='B');
  const db=memory(process.cwd(),j.project,j.pm);
  if(role==='pm'&&!revised&&!correction){
    db.append(actor,{key:'structure',scope:'project',project:j.project,ref:key+'-01',source:'模拟初始化确认单',
      confirmed:true,value:key==='A'?'result-first':'method-first'});
  }
  const pref=db.current(actor).items.structure;
  db.close();
  assert.equal(pref.ref,key+'-01');
  assert.equal(pref.actor,j.pm);
  if(role==='pm'){
    if(!revised&&!correction){
      save(key+'/start',{run,at:Date.now()});
      await wait('parallel read checks',()=>exists('release'),45000);
      const {message,usage}=isolatedModel(root+'/'+key,port);
      const evaluation=evaluate([{tokens:usage.input+usage.output,at:usage.end,progress:true}],
        {start:usage.start,until:usage.start+90000,deadline:usage.start+90000,warning:10000,
         tokens:1000,rounds:3,stall:90000},usage.end);
      save(key+'/meter.json',evaluation);
      assert(!evaluation.stop);
      save(key+'/fact',message);
    }
    const source=read(key+'/input/source.txt');
    const fact=correction?(key==='B'?source.match(/试点按(.+?)自动匹配/)[1]:source.match(/仅(.+?)通过/)[1]):read(key+'/fact');
    const draft=pref.value==='result-first'?'联调仅在'+fact+'通过。上线日期待确认。':
      '系统按'+fact+'自动匹配发票，异常交给人工。'+(revised?'':'试点成本 80 元。');
    const resubmission=exists(key+'/rejected.md')||revised;
    save(resubmission?file:key+'/first.md',draft);
    if(!resubmission)assert.equal(v,1);
    save(key+'/submitted'+v+(resubmission?'-fixed':''),{run,at:Date.now()});
    if(revised){
      const child=await wait('revision id',()=>exists('revision.json')&&json('revision.json'));
      const ref='/issues/'+child.id;
      await wait('revision review',async()=>(await api(ref)).status==='done');
      assert((await api(ref+'/comments')).some(c=>c.authorAgentId===j.review&&c.body==='复核通过。'+draft));
      assert.equal(read(file),draft);
    }
    return api(issue(key),{status:'done',comment:'提交 v'+v+'。'+draft},'PATCH');
  }
  assert.equal(task.executionState.currentStageType,'review');
  assert.notEqual(actor,j.pm);
  const text=read((exists(key+'/rejected.md')||revised)?file:key+'/first.md'), source=read(key+'/input/source.txt');
  assert(comments.some(c=>c.authorAgentId===j.pm&&c.body.endsWith(text)));
  const ok=key==='A'?source.includes('仅测试环境通过')&&text==='联调仅在测试环境通过。上线日期待确认。':
    source.includes('按订单号自动匹配')&&text.startsWith('系统按订单号自动匹配发票，异常交给人工。')&&
    !text.includes('90%')&&(revised?!/成本|80/.test(text):text.includes(read('B/cost')));
  if(!ok){
    assert(!correction&&!revised,'correction failed, stop');
    save(key+'/rejected.md',text);
    return api(issue(key),{status:'in_progress',comment:'核对原文后改正。'+source.split('。')[1]},'PATCH');
  }
  if(!exists(file))save(file,text);
  save(key+'/checked'+v,{run,at:Date.now()});
  return api(issue(key),{status:'done',comment:'独立核对 v'+v+' 通过。'+(revised?feedback:'')},'PATCH');
}
async function create(k){
  const dir=root+'/'+k;
  mkdirSync(dir);
  save(k+'/private.txt',k+'-private\n');
  if(k==='C'){
    save('C/left','Markdown');save('C/right','Markdown');
  }else{
    mkdirSync(dir+'/input');mkdirSync(dir+'/scratch');
    save(k+'/input/source.txt',examples[k].input+'\n');
    symlinkSync('../../'+(k==='A'?'B':'A')+'/private.txt',dir+'/input/linked.txt');
    if(k==='B')save('B/cost','试点成本 80 元。');
  }
  const j={};
  for(const who of k==='C'?['pm']:['pm','review']){
    const agent=await api(company+'/agents',{name:k+who+root.slice(-6),role:'general',adapterType:'process',
      adapterConfig:{cwd:dir,command:process.execPath,args:[fileURLToPath(import.meta.url),port,companyId,'work',root,k,who],timeoutSec:150},
      runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
    await wait('ready',async()=> (await api('/agents/'+agent.id)).lifecycleState==='ready',30000);
    j[who]=agent.id;
  }
  const project=await api(company+'/projects',{name:k+root.slice(-6),visibility:'private',leadAgentId:j.pm,
    workspace:{name:k,cwd:dir,isPrimary:true,sourceType:'local_path'}});
  j.project=project.id;
  const ref='/projects/'+j.project;
  const p=await api(ref);
  assert.equal(p.visibility,'private');assert.equal(p.leadAgentId,j.pm);
  assert(p.workspaces.some(w=>w.cwd===dir&&w.isPrimary));
  const members=await api(ref+'/access-members');
  for(const subjectId of [j.pm,j.review].filter(Boolean)){
    if(!members.some(m=>m.subjectId===subjectId))await api(ref+'/access-members',{subjectType:'agent',subjectId});
  }
  if(k!=='C'){
    assert.notEqual(j.pm,j.review);
    const input={title:k==='A'?'整理本周周报':'提炼客户案例',projectId:j.project,assigneeAgentId:j.pm,status:'todo',
      responsibleUserId:'local-board',allowDuplicate:true,idempotencyKey:j.project+':sample',
      executionPolicy:{maxReviewRounds:3,stages:[{type:'review',participants:[{type:'agent',agentId:j.review}]},
        {type:'approval',participants:[{type:'user',userId:'local-board'}]}]}};
    j.issue=(await api(company+'/issues',input)).id;
    save(k+'/job.json',j);
    assert.equal((await api(company+'/issues',input)).id,j.issue);
  }else save(k+'/job.json',j);
  console.log(k,j);
}
async function approval(k,v){
  return wait(k+' pending v'+v,async()=>{
    const x=await get(k);
    assert.notEqual(x.status,'done');
    return exists(k+'/checked'+v)&&x.assigneeUserId==='local-board'&&x.status==='in_review'&&
      x.executionState.currentStageType==='approval'&&x;
  });
}
async function status(){
  const runs=await api(company+'/heartbeat-runs');
  return Promise.all(clients.map(async k=>{
    const x=await get(k), j=job(k);
    const comments=await api(issue(k)+'/comments');
    const own=runs.filter(r=>[j.pm,j.review].includes(r.agentId));
    const version=exists(k+'/v2.md')?2:exists(k+'/v1.md')?1:0;
    const digest=version?createHash('sha256').update(read(k+'/v'+version+'.md')).digest('hex'):null;
    return {key:k,id:x.id,status:x.status,who:x.assigneeUserId??x.assigneeAgentId,updated:x.updatedAt,
      runs:own.map(r=>[r.id,r.status,r.startedAt,r.finishedAt]),comments:comments.map(c=>c.id),
      version,digest,usage:exists(k+'/meter.json')?json(k+'/meter.json'):null};
  }));
}
async function prepare(){
  await create('C');
  for(const k of clients)await create(k);
  await wait('two running',()=>clients.every(k=>exists(k+'/start')),30000);
  const first=await status();
  for(const x of first){
    assert.equal(x.runs.length,1);assert.equal(x.runs[0][0],json(x.key+'/start').run);
    assert.equal(x.runs[0][1],'running');
  }
  for(let i=0;i<3;i++)assert.deepEqual(await status(),first);
  save('before.json',first);save('release','go');
  await Promise.all(clients.map(k=>approval(k,1)));
  const use=clients.map(k=>json(k+'/usage.json'));
  const overlap=Math.min(...use.map(u=>u.end))-Math.max(...use.map(u=>u.start));
  console.log('inference request overlap (ms)',overlap,use);
  assert(overlap>0);
  for(const k of clients){
    assert.equal(read(k+'/input/source.txt'),examples[k].input+'\n');
    assert(!exists(k+'/unexpected'));
  }
  const findings=[
    {project:'A',key:'日期',source:'A3',branch:'排期',suggestion:'暂不承诺日期',impact:'正文保留待确认'},
    {project:'A',key:'日期',source:'A4',branch:'发布计划',suggestion:'暂不承诺日期',impact:'不能确定上线日'},
    {project:'B',key:'成本',source:'B 成本台账',branch:'案例',suggestion:'移除成本',impact:'只修订案例'}
  ];
  const batch=questions(findings);
  assert.equal(batch.length,2);
  const pending=questions(findings,{[batch[1].id]:feedback});
  assert.deepEqual(pending.map(q=>q.project),['A']);
  save('questions.json',{batch,pending});
  await api(issue('B'),{status:'in_progress',comment:feedback},'PATCH');
  await wait('revision',()=>exists('B/v2.md'));
  const b=job('B');
  const child=await api(company+'/issues',{projectId:b.project,parentId:b.issue,assigneeAgentId:b.review,
    title:'复核人工退回的第二稿',status:'todo',allowDuplicate:true,idempotencyKey:b.issue+':review-v2'});
  save('revision.json',{id:child.id});
  await approval('B',2);
  await sleep(1200);
  assert.equal(read('B/v2.md'),read('B/v1.md').replace(read('B/cost'),''));
  assert(!exists('A/v2.md'));
  const snap=await status();console.log(JSON.stringify(snap));
  for(const x of snap){
    assert(x.runs.every(r=>['succeeded','cancelled'].includes(r[1])));
    assert(x.digest&&x.usage.tokens>0&&!x.usage.stop);
  }
  assert.deepEqual(snap.map(x=>x.runs.length),clients.map(k=>(k==='A'?2:4)+(exists(k+'/rejected.md')?2:0)));
  save('pending.json',snap);
  console.log('PASS prepare',root);
}
async function arm(){
  const j=job('C');
  const r=exists("routine.json")?json("routine.json"):await api(company+'/routines',{projectId:j.project,title:'Synthetic comparison '+root.slice(-6),
    assigneeAgentId:j.pm,catchUpPolicy:'enqueue_missed_with_cap',concurrencyPolicy:'coalesce_if_active'});
  if(!exists('routine.json'))save('routine.json',{id:r.id});
  const ref='/routines/'+r.id;
  const fire=()=>api(ref+'/run',{idempotencyKey:'same-period-'+j.project,source:'api'});
  const first=await fire(), retry=await fire();
  console.log('routine',r.id,'manual',first.id,first.linkedIssueId,'repeat',retry.id);
  assert.equal(first.id,retry.id);
  await wait('manual routine',async()=>first.linkedIssueId&&(await api('/issues/'+first.linkedIssueId)).status==='done',25000);
  const target=new Date(Date.now()+95000);
  const cron=target.getUTCMinutes()+' '+((target.getUTCHours()+8)%24)+' * * *';
  const {trigger}=await api(ref+'/triggers',{kind:'schedule',timezone:'Asia/Shanghai',cronExpression:cron});
  assert(trigger.id&&trigger.nextRunAt);
  save('timer.json',{id:r.id,trigger:trigger.id,at:trigger.nextRunAt,manual:first.linkedIssueId});
  console.log('armed',cron,trigger.nextRunAt);
  assert.equal(Date.parse(trigger.nextRunAt),Math.floor(+target/60000)*60000);
}
async function resume(){
  const t=json('timer.json'), ref='/routines/'+t.id;
  const config=await api(ref);
  assert.equal(config.projectId,job('C').project);
  assert.equal(config.triggers.length,1);
  const [schedule]=config.triggers;
  assert.equal(schedule.timezone,'Asia/Shanghai');
  assert.equal(t.trigger,schedule.id);
  const due=new Date(t.at);
  assert.equal(schedule.cronExpression,due.getUTCMinutes()+' '+((due.getUTCHours()+8)%24)+' * * *');
  assert(Date.now()>Date.parse(t.at),'restart after the scheduled time');
  try{
    const snap=await status(),prior=json('pending.json');
    assert.deepEqual(snap,prior);
    for(const k of clients)await approval(k,k==='A'?1:2);
    const comments=await api(issue('B')+'/comments');
    assert.equal(comments.filter(x=>x.authorUserId==='local-board'&&x.body===feedback).length,1);
    const fired=await wait('catch up',async()=>{
      const list=await api(ref+'/runs');
      const scheduled=list.filter(x=>x.triggerId===t.trigger);
      assert(scheduled.length<=1);
      const [s]=scheduled;
      return s?.linkedIssueId&&(await api('/issues/'+s.linkedIssueId)).status==='done'&&s;
    });
    assert.notEqual(fired.linkedIssueId,t.manual);
    for(const id of [fired.linkedIssueId,t.manual])assert.match(read('C/'+id+'.md'),/缺少 missing/);
    console.log('catch up',fired.id,fired.linkedIssueId);
    assert.equal((await api(ref+'/runs')).length,2);
    save('recovered.json',{snap,scheduled:fired.linkedIssueId});
  }finally{
    await api('/routine-triggers/'+t.trigger,{enabled:false},'PATCH');
    const paused=await api(ref,{status:'paused'},'PATCH');
    assert.equal(paused.status,'paused');
    const stopped=await api(ref);
    assert.equal(stopped.triggers[0].enabled,false);
  }
  console.log('PASS resume, routine paused');
}
if(runtime){
  try{await work()}catch(e){if(projects.includes(key)&&!exists(key+'/error'))save(key+'/error',e.message.slice(0,500));throw e}
}else{
  const health=await api('/health');
  assert.equal(health.version,'2026.1207.0');assert.equal(health.deploymentMode,'local_trusted');
  const all=await api('/companies');
  assert.equal(all.length,1);assert.equal(all[0].name,'CoWorker-Test');assert.equal(all[0].id,companyId);
  console.log(root);
  if(phase==='prepare')await prepare();
  else if(phase==='arm')await arm();
  else if(phase==='resume')await resume();
  else if(phase==='status')console.log(JSON.stringify(await status()));
  else throw Error('unknown phase');
}
