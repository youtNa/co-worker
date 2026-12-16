// Only the copied worker's fixture directory changes. The child preloads this
// module to answer fetch calls in memory, with no Paperclip service or socket.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const first='00000000-0000-4000-8000-000000000001';
const second='00000000-0000-4000-8000-000000000002';
const companyId='3cbdd4d8-264d-4a0f-b707-36d1a2fa5c8c';
const missing='sample/library.pptx',changed='v2/page-2.png';

function mockIssues(){
  const {project,agent,id:originId}=read('routine.json');
  const {issue,mode}=read('input.json');
  const tasks=read('tasks.json');
  const run=process.env.PAPERCLIP_RUN_ID;
  const log=entry=>fs.appendFileSync('calls.jsonl',JSON.stringify(entry)+'\n');
  const link=fs.linkSync;
  fs.linkSync=(src,dest)=>{
    if((mode==='disk-before'&&dest.endsWith('routine-pending-'+issue+'.json'))||
       (mode==='disk-after'&&dest.endsWith('routine-result-'+issue+'.json'))){
      throw Error('simulated disk error');
    }
    link(src,dest);
  };
  globalThis.fetch=async (url,{method,body,headers})=>{
    assert.equal(headers['X-Paperclip-Run-Id'],run);
    const path=new URL(url).pathname;
    log({method,path});
    if(path==='/api/heartbeat-runs/'+run){
      assert.equal(method,'GET');
      const current={id:run,companyId,agentId:agent,contextSnapshot:{issueId:issue}};
      if(mode==='no-id')current.contextSnapshot={};
      if(mode==='conflict')current.issueId=first;
      if(mode==='top-level'){current.issueId=issue;delete current.contextSnapshot;}
      if(mode==='wrong-agent')current.agentId='other';
      return Response.json(current);
    }
    assert(Object.hasOwn(tasks,issue));
    const task=tasks[issue];
    if(path==='/api/issues/'+issue+'/comments'){
      assert.equal(method,'GET');
      return Response.json(mode==='no-comment'?[]:task.comments);
    }
    assert.equal(path,'/api/issues/'+issue);
    assert(['GET','PATCH'].includes(method));
    if(method==='PATCH'){
      const {status,comment,unblockDescriptor}=JSON.parse(body);
      if(status==='blocked'){
        assert.equal(unblockDescriptor.owner.agentId,agent);
        assert(unblockDescriptor.action.trim());
        task.unblockDescriptor=unblockDescriptor;
      }else assert.equal(unblockDescriptor,undefined);
      assert.equal(task.status,'todo');
      task.comments.push({id:randomUUID(),body:comment,authorAgentId:agent});
      task.status=status;
      save('tasks.json',tasks);
    }
    return Response.json({id:issue,identifier:task.identifier,projectId:project,assigneeAgentId:agent,
      originKind:'routine_execution',originId:mode==='wrong-routine'?'other':originId,
      executionRunId:mode==='wrong-owner'?randomUUID():run,status:task.status});
  };
}

function verify(){
  const here=import.meta.dirname;
  const delivery=resolve(here,'../../docs/evidence/delivery');
  const originals=['dispatch/receipt.json','dispatch/routine.json','dispatch/offline.json'];
  const trial=read(join(delivery,originals[1]));
  const baseline=read(join(here,'baseline.json'));
  const files=Object.keys(baseline);
  assert.equal(files.length,12);
  for(const name of files)assert.match(name,/^(sample|v[12])\/(library\.pptx|page-[1-4]\.png)$/);
  const hashes=()=>Object.fromEntries([...files,...originals].map(name=>[name,sha(join(delivery,name))]));
  const before=hashes();
  assert.equal(before[originals[0]],trial.receiptHash);
  const worker=fs.readFileSync(join(here,'routine.mjs'),'utf8');
  const fixed="const root='/private/tmp/coworker-inventory-9lV9Nz';";
  assert.equal(worker.split(fixed).length,2);
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'coworker-offline-')));
  const results=[];
  function snapshot(label,bad){
    const dir=join(root,label);
    fs.mkdirSync(dir);
    fs.writeFileSync(join(dir,'routine.mjs'),worker.replace(fixed,'const root=import.meta.dirname;'));
    save(join(dir,'job.json'),{project:trial.project});
    save(join(dir,'routine.json'),{id:trial.id,project:trial.project,agent:'fixture'});
    save(join(dir,'fired.json'),{linkedIssueId:first}); // Deliberately stale in week 2.
    save(join(dir,'routine-result.json'),{id:first}); // Old single-file receipt must survive.
    save(join(dir,'tasks.json'),{
      [first]:{identifier:'week-1',status:'todo',comments:[]},
      [second]:{identifier:'week-2',status:'todo',comments:[]}
    });
    save(join(dir,'baseline.json'),baseline);
    for(const name of files){
      assert.equal(before[name],baseline[name]);
      if(bad===missing&&name===missing)continue;
      const target=join(dir,'input',name);
      fs.mkdirSync(dirname(target),{recursive:true});
      fs.copyFileSync(join(delivery,name),target);
      if(bad===changed&&name===changed)fs.appendFileSync(target,'fixture change');
    }
    return dir;
  }
  const receipt=(dir,id)=>join(dir,'routine-result-'+id+'.json');
  function run(dir,mode,{issue=second,error,bad,patches=0}={}){
    const runId=randomUUID();
    const env={HOME:dir,PAPERCLIP_AGENT_ID:'fixture',PAPERCLIP_RUN_ID:runId,PAPERCLIP_API_KEY:'fixture'};
    save(join(dir,'input.json'),{issue,mode});
    const log=join(dir,'calls.jsonl');
    fs.writeFileSync(log,'');
    const child=spawnSync(process.execPath,['--import',import.meta.url,'routine.mjs','worker'],
      {cwd:dir,env,encoding:'utf8',timeout:8000});
    assert.equal(child.status,error?1:0,child.stderr);
    if(error)assert.match(child.stderr,error);
    const calls=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls[0].path,'/api/heartbeat-runs/'+runId);
    assert.equal(calls.filter(x=>x.method==='PATCH').length,patches);
    const task=read(join(dir,'tasks.json'))[issue];
    const file=receipt(dir,issue);
    const saved=fs.existsSync(file)?read(file):null;
    const prepared=fs.existsSync(join(dir,'routine-pending-'+issue+'.json'));
    assert(!fs.readdirSync(dir).some(name=>name.endsWith('.part')));
    const entry={mode,issue,runId,exit:child.status,calls,prepared,status:task.status,
      commentCount:task.comments.length,unblockDescriptor:task.unblockDescriptor,saved};
    results.push(entry);
    if(error){
      assert.equal(saved,null);
      const sent=['disk-after','no-comment'].includes(mode);
      assert.equal(prepared,sent);
      assert.equal(task.status,sent?'done':'todo');
      assert.equal(task.comments.length,sent?1:0);
      return;
    }
    assert.equal(task.status,bad?'blocked':'done');
    assert.equal(task.comments.length,1);
    assert.equal(saved.id,issue);
    assert.equal(saved.status,task.status);
    assert.equal(saved.comment,task.comments[0].body);
    if(bad){
      const [failed,recovered]=saved.comment.split('\n\n## 可恢复文件\n\n');
      assert.equal(failed,'## 缺件或校验异常\n\n- '+bad);
      assert.deepEqual(recovered.split('\n'),files.filter(x=>x!==bad).map(name=>
        '- '+name+' （SHA-256 前 12 位 '+baseline[name].slice(0,12)+'）'));
    }else assert.equal(saved.comment,trial.result.comment);
    return saved;
  }
  const shared=snapshot('shared');
  const legacy=sha(join(shared,'routine-result.json'));
  run(shared,'first',{issue:first,patches:1});
  const old=sha(receipt(shared,first));
  run(shared,'top-level',{patches:1});
  const current=sha(receipt(shared,second));
  run(shared,'repeat-first',{issue:first});
  run(shared,'repeat-second');
  assert.equal(sha(receipt(shared,first)),old);
  assert.equal(sha(receipt(shared,second)),current);
  assert.equal(sha(join(shared,'routine-result.json')),legacy);
  for(const mode of ['no-id','conflict','wrong-agent','wrong-routine','wrong-owner']){
    run(snapshot(mode),mode,{error:mode==='no-id'||mode==='conflict'?/missing or conflicting issue binding/:/AssertionError/});
  }
  const beforeWrite=snapshot('before');
  run(beforeWrite,'disk-before',{error:/simulated disk error/});
  run(beforeWrite,'retry-before',{patches:1});
  const afterWrite=snapshot('after');
  run(afterWrite,'disk-after',{patches:1,error:/simulated disk error/});
  run(afterWrite,'no-comment',{error:/cannot confirm previous update/});
  const recovered=run(afterWrite,'retry-after');
  assert(recovered.recoveredAt);
  assert.equal(recovered.run,results.find(r=>r.mode==='disk-after').runId);
  const incomplete=snapshot('missing',missing);
  run(incomplete,'missing',{bad:missing,patches:1});
  run(incomplete,'repeat-blocked',{bad:missing});
  run(snapshot('changed',changed),'changed',{bad:changed,patches:1});
  assert.deepEqual(hashes(),before);
  save(join(root,'offline-retest.json'),{
    at:new Date().toISOString(),node:process.version,mode:'offline mock, no Paperclip or network',
    sources:Object.fromEntries(['routine.mjs','verify-routine-offline.mjs','baseline.json'].map(f=>[f,sha(join(here,f))])),
    receipts:Object.fromEntries(originals.map(f=>[f,before[f]])),originalsUnchanged:true,results
  });
  console.log('PASS',results.length,'offline checks',join(root,'offline-retest.json'));
}
if(process.argv[2]==='worker'){
  assert.equal(process.env.PAPERCLIP_AGENT_ID,'fixture');
  mockIssues();
}else{
  assert.equal(process.argv[1],import.meta.filename);
  verify();
}
