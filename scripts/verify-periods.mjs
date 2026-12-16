// Two actual schedule ticks in a new fixture directory. Uses this audit's private project only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {resolve,dirname} from 'node:path';
const origin='http://127.0.0.1:46375',companyId='3cbdd4d8-264d-4a0f-b707-36d1a2fa5c8c';
const company='/companies/'+companyId,project='0d55ee4f-dcfa-4223-862f-f1fdf0c4a07b';
const delivery=resolve(import.meta.dirname,'../docs/evidence/delivery');
const file=p=>fs.readFileSync(p,'utf8'), json=p=>JSON.parse(file(p));
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const save=(p,data)=>fs.writeFileSync(p,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
async function api(path,body,method=body?'POST':'GET'){
  const res=await fetch(origin+'/api'+path,{method,headers:{Origin:origin,'Content-Type':'application/json'},
    redirect:'error',signal:AbortSignal.timeout(7000),body:JSON.stringify(body)});
  if(!res.ok)throw Error(method+' '+path+' HTTP '+res.status+' '+(await res.text()).slice(0,160));
  return res.json();
}
const companies=await api('/companies');
assert.equal(companies.length,1);
assert.equal(companies[0].name,'CoWorker-Test');
assert.equal(companies[0].id,companyId);
assert.equal((await api('/health')).version,'2026.1207.0');
const p='/projects/'+project;
assert.equal((await api(p)).visibility,'private');
const root=fs.mkdtempSync('/private/tmp/coworker-ticks-');
console.log(root);
const src=resolve(import.meta.dirname,'delivery-lab/routine.mjs');
const baseline=json(resolve(import.meta.dirname,'delivery-lab/baseline.json'));
assert.equal(Object.keys(baseline).length,12);
for(const [name,digest] of Object.entries(baseline)){
  assert.match(name,/^(sample|v[12])\/(library\.pptx|page-[1-4]\.png)$/);
  assert.equal(hash(delivery+'/'+name),digest);
  fs.mkdirSync(dirname(root+'/input/'+name),{recursive:true});
  fs.copyFileSync(delivery+'/'+name,root+'/input/'+name);
}
const code=file(src).replace(/const root='\/private\/tmp\/coworker-inventory-\w+';/,"const root='"+root+"';");
assert(code.includes("const root='"+root+"';"));
fs.writeFileSync(root+'/worker.mjs',code,{flag:'wx'});
save(root+'/baseline.json',baseline);
save(root+'/job.json',{project});
// A stale pointer must never decide which issue to complete.
save(root+'/fired.json',json(delivery+'/dispatch/routine.json').manual);
const agent=await api(company+'/agents',{name:'周期验证-'+root.slice(-6),role:'general',adapterType:'process',
  adapterConfig:{cwd:root,command:process.execPath,args:[root+'/worker.mjs','worker'],timeoutSec:30},
  runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
for(let i=0;i<60;i++){
  if((await api('/agents/'+agent.id)).lifecycleState==='ready')break;
  await sleep(300);
}
assert.equal((await api('/agents/'+agent.id)).lifecycleState,'ready');
if(!(await api(p+'/access-members')).some(m=>m.subjectId===agent.id))
  await api(p+'/access-members',{subjectType:'agent',subjectId:agent.id});
const routine=await api(company+'/routines',{projectId:project,title:'合成文件跨期回归 '+root.slice(-6),
  assigneeAgentId:agent.id,concurrencyPolicy:'coalesce_if_active'});
const ref='/routines/'+routine.id;
const report={project,agent:agent.id,id:routine.id,workerSha256:hash(src),start:new Date(),ticks:[]};
console.log(ref,agent.id);
try{
  save(root+'/routine.json',report);
  assert.equal((await api(ref)).triggers.length,0);
  if(routine.status!=='active')await api(ref,{status:'active'},'PATCH');
  const {trigger:t}=await api(ref+'/triggers',{kind:'schedule',timezone:'Asia/Shanghai',cronExpression:'* * * * *',enabled:true});
  report.trigger={id:t.id,timezone:t.timezone,cron:t.cronExpression,next:t.nextRunAt};
  console.log('scheduled',report.trigger);
  const until=Date.now()+152000;
  while(Date.now()<until&&report.ticks.length<2){
    await sleep(1800);
    const runs=await api(ref+'/runs');
    assert(runs.length<=2);
    for(const r of runs){
      if(!r.linkedIssueId||report.ticks.some(x=>x.id===r.id))continue;
      assert.equal(r.triggerId,t.id);
      const task=await api('/issues/'+r.linkedIssueId);
      const h=(await api(company+'/heartbeat-runs')).filter(x=>x.agentId===agent.id);
      if(h.some(x=>x.status==='failed'))throw Error('failed '+task.identifier+' '+h[0].id);
      if(task.status!=='done'||!fs.existsSync(root+'/routine-result-'+task.id+'.json'))continue;
      const result=json(root+'/routine-result-'+task.id+'.json');
      assert.equal(result.id,task.id);
      assert.equal(task.originId,routine.id);
      assert.notEqual(task.id,json(root+'/fired.json').linkedIssueId);
      assert.equal(task.projectId,project);
      assert.equal(task.assigneeAgentId,agent.id);
      assert(h.some(x=>x.id===result.run&&x.status==='succeeded'));
      const notes=await api('/issues/'+task.id+'/comments');
      const matches=notes.filter(n=>n.authorAgentId===agent.id&&n.body===result.comment);
      assert.equal(matches.length,1);
      for(const digest of Object.values(baseline))assert(result.comment.includes(digest.slice(0,12)));
      report.ticks.push({id:r.id,triggerId:r.triggerId,issue:task.id,name:task.identifier,run:result.run,
        createdAt:task.createdAt,finished:result.finished,status:task.status,comment:matches[0].id});
      console.log(report.ticks.at(-1));
    }
  }
  assert.equal(report.ticks.length,2);
  for(const key of ['id','issue','run','comment'])assert.notEqual(report.ticks[0][key],report.ticks[1][key]);
  assert.equal((await api(ref+'/runs')).length,2);
  for(const [name,digest] of Object.entries(baseline))assert.equal(hash(root+'/input/'+name),digest);
}finally{
  await api(ref,{status:'paused'},'PATCH');
  for(const trigger of (await api(ref)).triggers)if(trigger.enabled)await api('/routine-triggers/'+trigger.id,{enabled:false},'PATCH');
  const final=await api(ref);
  assert.equal(final.status,'paused');
  assert(final.triggers.every(t=>!t.enabled));
  report.stop={status:final.status,disabled:final.triggers.map(t=>t.id),at:new Date()};
  console.log('stopped',report.stop);
  save(root+'/report.json',report);
}
console.log('PASS two distinct scheduled inventory jobs');
