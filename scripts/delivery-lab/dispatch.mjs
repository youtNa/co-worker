// One bounded task specified by Codex. No NLP parser or general-purpose executor.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const [phase,arg]=process.argv.slice(2);
assert(['start','continue','worker','verify'].includes(phase));
const company='/companies/3cbdd4d8-264d-4a0f-b707-36d1a2fa5c8c';
const host='http://127.0.0.1:46375';
const root=phase==='start'?fs.mkdtempSync('/private/tmp/coworker-inventory-'):arg;
assert.match(root,/^\/private\/tmp\/coworker-inventory-[a-zA-Z0-9]{6}$/);
assert.equal(fs.realpathSync(root),root);
const delivery=resolve(import.meta.dirname,'../../docs/evidence/delivery');
const title='跨馆还书试点演示文件盘点与恢复清单';
const request='把图书馆这次的样页和正式演示做一次交付前文件盘点，找丢失的素材、校验版本并整理可恢复清单，先做这个，跑完给我一个可追踪入口。';
const write=(name,data)=>fs.writeFileSync(join(root,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const read=name=>JSON.parse(fs.readFileSync(join(root,name),'utf8'));
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const now=()=>new Date().toISOString();
const worker=phase==='worker';
const {PAPERCLIP_AGENT_ID:actor,PAPERCLIP_RUN_ID:run,PAPERCLIP_API_KEY:token}=process.env;
async function api(path,body,method=body?'POST':'GET'){
  const headers={'Content-Type':'application/json'};
  if(worker){
    assert(actor&&run&&token);
    headers.Authorization='Bearer '+token;
    headers['X-Paperclip-Run-Id']=run;
  }else headers.Origin=host;
  const res=await fetch(host+'/api'+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(14000),body:JSON.stringify(body)});
  if(!res.ok)throw Error(method+' '+path+' '+res.status+(worker?'':(await res.text()).slice(0,250)));
  return res.json();
}
async function wait(fn){
  for(let n=0;n<150;n++){
    const data=await fn();
    if(data)return data;
    await sleep(200);
  }
  throw Error('timeout');
}
if(!worker){
  const org=await api(company);
  assert.equal(org.name,'CoWorker-Test');
  assert.equal('/companies/'+org.id,company);
  assert.equal(org.requireBoardApprovalForNewAgents,false);
}
if(phase==='start'||phase==='continue'){
  console.log(root);
  const events=[];
  let project,agent;
  if(phase==='continue'){
    assert.equal(root,'/private/tmp/coworker-inventory-9lV9Nz');
    const item=await api('/issues/f80d00a8-d754-4d92-92f1-4eb6739b608a');
    assert.equal(item.title,title);
    assert.equal(item.status,'backlog');
    assert.equal(item.priority,'critical');
    project=await api('/projects/'+item.projectId);
    assert.equal(project.name,'跨馆还书文件盘点-'+root.slice(-6));
    agent={id:project.leadAgentId};
    await api('/issues/'+item.id,{priority:'medium'},'PATCH');
  }else{
  const tag=root.slice(-6);
  fs.copyFileSync(import.meta.filename,join(root,'dispatch.mjs'));
  fs.copyFileSync(join(import.meta.dirname,'baseline.json'),join(root,'baseline.json'));
  const baseline=read('baseline.json');
  assert.equal(Object.keys(baseline).length,12);
  for(const name of Object.keys(baseline)){
    assert.match(name,/^(sample|v[12])\/(library\.pptx|page-[1-4]\.png)$/);
    const file=join(delivery,name);
    fs.mkdirSync(join(root,'input',name.split('/')[0]),{recursive:true});
    if(!fs.existsSync(file))continue;
    assert.equal(fs.realpathSync(file),file);
    fs.copyFileSync(file,join(root,'input',name));
  }
  agent=await api(company+'/agents',{name:'图书馆文件核验员-'+tag,role:'general',adapterType:'process',
    adapterConfig:{cwd:root,command:process.execPath,args:[join(root,'dispatch.mjs'),'worker',root],timeoutSec:90},
    runtimeConfig:{heartbeat:{enabled:false,wakeOnDemand:true}}});
  await wait(async()=> (await api('/agents/'+agent.id)).lifecycleState==='ready');
  project=await api(company+'/projects',{name:'跨馆还书文件盘点-'+tag,visibility:'private',leadAgentId:agent.id,
    workspace:{name:'合成文件快照',cwd:root,isPrimary:true,sourceType:'local_path'}});
  }
  const ref='/projects/'+project.id;
  const stored=await api(ref);
  assert.equal(stored.visibility,'private');
  assert.equal(stored.leadAgentId,agent.id);
  assert(stored.workspaces.some(w=>w.cwd===root&&w.isPrimary));
  if(!(await api(ref+'/access-members')).some(m=>m.subjectId===agent.id)){
    await api(ref+'/access-members',{subjectType:'agent',subjectId:agent.id});
  }
  const data={title,description:request+'\n\n仅检查本项目 input 目录的 sample、v1、v2 三份 PPTX 和九张预览，核对原生图表、预览和 SHA-256。报告缺失及恢复途径。禁止外发、修改源文件或使用模型凭据。',projectId:project.id,status:'backlog',priority:'medium',allowDuplicate:true,idempotencyKey:project.id+':library-v2'};
  const issue=await api(company+'/issues',data);
  const url='/issues/'+issue.id;
  console.log(issue.identifier,issue.id);
  function record(action,task){
    assert.equal(task.id,issue.id);
    assert.equal(task.projectId,project.id);
    events.push({action,status:task.status,priority:task.priority,issueId:task.id,at:now()});
  }
  record(phase==='start'?'create':'recover backlog after HTTP 400',issue);
  assert.equal(issue.status,'backlog');
  record('retry',await api(company+'/issues',data));
  record('prioritize',await api(url,{priority:'critical'},'PATCH'));
  assert.equal((await api(url)).priority,'critical');
  record('cancel',await api(url,{status:'cancelled'},'PATCH'));
  await sleep(750);
  assert.equal((await api(url)).status,'cancelled');
  assert(!fs.existsSync(join(root,'started.json')));
  const job={project:project.id,agent:agent.id,issue:issue.id,identifier:issue.identifier,pid:process.pid,request};
  write('job.json',job);
  record('resume',await api(url,{status:'todo',assigneeAgentId:agent.id},'PATCH'));
  assert(!fs.existsSync(join(root,'done.json')));
  write('launch.json',{...job,events,returnedAt:now()});
  console.log('Dispatched',issue.identifier,root);
  process.exit(0);
}
const job=read('job.json');
const path='/issues/'+job.issue;
if(worker){
  assert.equal(process.cwd(),root);
  assert.equal(actor,job.agent);
  const task=await api(path);
  assert.equal(task.projectId,job.project);
  assert.equal(task.assigneeAgentId,actor);
  assert.equal(task.title,title);
  if(task.status==='done')process.exit(0);
  assert(['todo','in_progress'].includes(task.status));
  write('started.json',{run,started:now()});
  await wait(()=>{
    try{process.kill(job.pid,0);return false;}catch(e){assert.equal(e.code,'ESRCH');return true;}
  });
  const afterExit=now();
  const items=[];
  for(const [name,expected] of Object.entries(read('baseline.json'))){
    const file=join(root,'input',name);
    if(!fs.existsSync(file)){items.push({name,status:'missing'});continue;}
    assert.equal(fs.realpathSync(file),file);
    const hash=sha(file);
    const item={name,sha256:hash,bytes:fs.statSync(file).size,status:hash===expected?'ok':'mismatch'};
    if(item.status==='ok'&&name.endsWith('.pptx')){
      const zip=(...args)=>execFileSync('/usr/bin/unzip',args,{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}});
      zip('-tq',file);
      const parts=zip('-Z1',file).trim().split('\n');
      item.slides=parts.filter(x=>/^ppt\/slides\/slide\d+\.xml$/.test(x)).length;
      item.charts=parts.filter(x=>/\/charts\/chart\d+\.xml$/.test(x)).length;
      item.workbooks=parts.filter(x=>x.endsWith('.xlsx')).length;
      const sample=name.startsWith('sample/');
      assert.equal(item.slides,sample?1:4);
      assert.equal(item.charts,sample?0:1);
      assert.equal(item.workbooks,item.charts);
      for(const rel of parts.filter(x=>x.endsWith('.rels')))assert(!zip('-p',file,rel).includes('TargetMode="External"'));
    }
    items.push(item);
  }
  const bad=items.filter(item=>item.status!=='ok');
  const comment=bad.length?'文件异常，待补齐。'+bad.map(item=>item.name).join('、'):
    '已核对 3 份演示和 9 张预览，12 份 SHA-256 均匹配，未发现缺失或外链依赖。样页 1 页，v1 和 v2 各 4 页，各有 1 张原生图表与内嵌工作簿。当前取 v2，回退取 v1，同目录配套预览。清单见项目工作区 inventory.json。未发送。';
  write('inventory.json',{items,afterExit,comment,run});
  const response=await api(path,{status:bad.length?'blocked':'done',comment},'PATCH');
  write('done.json',{status:response.status,finished:now(),run});
}else{
  await wait(()=>fs.existsSync(join(root,'done.json')));
  const launch=read('launch.json'), start=read('started.json'), result=read('inventory.json'), finish=read('done.json');
  const task=await api(path);
  assert.equal(task.projectId,job.project);
  assert.equal(task.assigneeAgentId,job.agent);
  assert.equal(task.status,'done');
  assert.equal(start.run,result.run);
  assert.equal(finish.run,result.run);
  assert(launch.returnedAt<=result.afterExit&&result.afterExit<=finish.finished);
  const comments=await api(path+'/comments');
  const returned=comments.filter(c=>c.authorAgentId===job.agent&&c.body===result.comment);
  assert.equal(returned.length,1);
  for(const item of result.items){
    assert.equal(item.status,'ok');
    assert.equal(item.sha256,sha(join(delivery,item.name)));
  }
  const report={...launch,...start,...result,...finish,commentId:returned[0].id,verifiedAt:now()};
  fs.writeFileSync(join(delivery,'dispatch/receipt.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(job.identifier,job.issue,finish.status,finish.run,result.comment);
}
