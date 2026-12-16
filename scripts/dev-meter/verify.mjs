import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMeter} from './meter.mjs';

const order=(task,key,kind='model')=>({task,key,kind,budget:100,reserve:kind==='model'?60:0});
if (process.argv[2]==='child') {
  const [, , , db, mode, raw]=process.argv;
  const args=JSON.parse(raw);
  process.send('ready');
  await once(process,'message');
  const meter=openMeter(db);
  const result=meter.start(args);
  if (mode==='crash') {
    assert(result.ok);
    process.kill(process.pid,'SIGKILL');
  }
  meter.close();
  process.send({pid:process.pid,key:args.key,...result});
  process.disconnect();
} else {
  const root=mkdtempSync(join(tmpdir(),'coworker-meter-'));
  const bytes=path=>readFileSync(new URL(path,import.meta.url));
  const platform='../../docs/evidence/platform/';
  const sources=['meter.mjs','verify.mjs',platform+'streams.json',platform+'recovery.json'];
  const data={start:new Date(),node:process.version,platform:process.platform,
    hashes:Object.fromEntries(sources.map(p=>[p,createHash('sha256').update(bytes(p)).digest('hex')])),cases:{}};
  const record=(name,value)=>{data.cases[name]=value; console.log('PASS',name)};
  let db=join(root,'history.sqlite');
  let m=openMeter(db);
  const restart=()=>{m.close();m=openMeter(db)};
  const streams=JSON.parse(bytes(platform+'streams.json'));
  const recovery=JSON.parse(bytes(platform+'recovery.json'));
  // Import the recorded receipts, without attributing missing model charges to board retries.
  const calls=[];
  for (const label of ['legacy','placeholder','cap','normal']) {
    for (const name of ['weekly','case']) {
      const row=streams[label][name];
      const task=row.job.id;
      for (const item of [row,row.revision].filter(Boolean)) {
        const {input,output,reason}=item.usage;
        const key=item.started?.run??item.link.run;
        if(item.link)assert.equal(item.link.id,task);
        calls.push({task,key,issue:row.job.identifier,input,output,reason});
        assert.equal(m.start({task,key,kind:'model',reserve:3000,budget:6000}).ok,true);
        m.finish({task,key,ok:reason==='stop',input,output});
      }
    }
  }
  assert.equal(new Set(calls.map(c=>c.key)).size,10);
  assert.equal(recovery.localRequests.length,10);
  assert(recovery.localRequests.every(line=>line.includes('| 200 |') && line.endsWith('"/api/generate"')));
  const totals=['input','output'].map(k=>calls.reduce((n,r)=>n+r[k],0));
  assert.deepEqual(totals,[8344,4271]);
  const perIssue=()=>Object.fromEntries(calls.map(c=>[c.issue,m.summary(c.task)]));
  const before=perIssue();
  assert.equal(Object.keys(before).length,8);
  assert.equal(Object.values(before).reduce((n,s)=>n+s.total,0),12615);
  for(const [issue,state] of Object.entries(before)){
    const expected=calls.filter(c=>c.issue===issue);
    assert.equal(state.modelCalls,expected.length);
    assert.equal(state.total,expected.reduce((n,c)=>n+c.input+c.output,0));
    assert.equal(state.writes,0);
    assert.equal(state.escalations,0);
  }
  record('archive',{calls,totals,perIssue:before});
  restart();
  for(const {task,key,input,output,reason} of calls){
    assert.deepEqual(m.start({task,key,kind:'model',reserve:3000}),{ok:false,reason:'duplicate'},'duplicate admitted');
    m.finish({task,key,ok:reason==='stop',input,output});
  }
  assert.deepEqual(perIssue(),before);
  record('restart-dedup',{replayed:calls.length,extraCharges:0});

  // The history proves 48 recovery events. Treat those IDs as *synthetic*
  // failed-write opportunities, not a claim of 48 observed PATCH failures.
  const candidates=recovery.retryEvents;
  assert.equal(new Set(candidates.map(e=>e.runId)).size,48);
  let attempted=0;
  for(const event of candidates) {
    const task=event.issueId,key='write:'+event.runId;
    const row=recovery.rows.find(r=>r.id===task);
    assert(row.byAgent.some(([id,status])=>id===event.runId&&status==='failed'));
    assert(['COW-3','COW-4'].includes(row.issue));
    restart();
    const result=m.start({task,key,kind:'write'});
    if(result.ok) {
      attempted++;
      m.finish({task,key,ok:false});
    } else assert.equal(result.reason,'repeat');
  }
  assert.equal(attempted,4,'retry leaked');
  const after=perIssue();
  for(const name of ['COW-3','COW-4']) {
    const s=after[name];
    assert.equal(candidates.filter(e=>e.issueId===s.task).length,24);
    assert.equal(s.writes,2);
    assert.equal(s.escalations,1);
    assert.equal(s.writeStop,'repeat');
    assert.equal(s.total,before[name].total);
    assert.equal(s.modelCalls,1);
    assert.equal(m.start({task:s.task,key:'extra',kind:'model',reserve:10}).ok,false);
  }
  assert.equal(m.review().length,2);
  record('recovery-pressure',{candidates:candidates.length,attempted,refused:candidates.length-attempted,
    review:m.review(),after:[after['COW-3'],after['COW-4']]});

  m.close();
  db=join(root,'scenarios.sqlite');
  m=openMeter(db);
  const perform=(a,ok=true,usage={input:23,output:17})=>{
    assert(m.start(a).ok);
    return m.finish({task:a.task,key:a.key,ok,...(a.kind==='model'?usage:{})});
  };
  const tooMuch={...order('over','a'),reserve:101};
  assert.deepEqual(m.start(tooMuch),{ok:false,reason:'budget'},'preflight exceeded');
  restart();
  assert.equal(m.start(order('over','b')).reason,'budget');
  const over=m.summary('over');
  assert.equal(over.modelCalls,0);
  assert.equal(over.escalations,1);
  assert.throws(()=>m.start({...tooMuch,budget:101}),/budget changed/);
  record('budget-before-call',over);

  const low=order('exact','a');
  perform(low);
  const exact=perform(order('exact','b'),true,{input:20,output:40});
  assert.equal(exact.total,100);
  assert(!exact.blocked);
  assert.equal(m.start(order('exact','c')).reason,'budget');
  const reported=perform(order('exact','result','write'));
  assert.equal(reported.writes,1);
  assert.equal(reported.total,100);
  record('exact-limit',{exact,reported});

  const overrun=perform(order('overrun','a'),true,{input:20,output:41});
  assert.equal(overrun.total,61);
  assert.equal(overrun.modelStop,'overrun');
  assert.equal(m.start({...order('overrun','b'),reserve:10}).reason,'overrun');
  record('bad-reservation',overrun);

  perform(order('unknown','a'));
  const partial=perform(order('unknown','b'),false,{input:4});
  assert.equal(partial.known,44);
  assert.equal(partial.total,null,'unknown masked');
  assert.equal(partial.modelStop,'unknown');
  assert.equal(m.start(order('unknown','c')).reason,'unknown');
  const absent=perform(order('unknown-all','a'),true,{});
  assert.equal(absent.total,null);
  assert.equal(absent.known,0);
  assert.equal(absent.escalations,1);
  record('missing-usage',{partial,absent});

  for (const kind of ['model','write']) {
    const task='repeat-'+kind;
    const tryOnce=(key,ok)=>perform(order(task,key,kind),ok,{input:4,output:1});
    tryOnce('one',false);
    tryOnce('reset',true);
    assert(!tryOnce('two',false).blocked);
    restart();
    const stopped=tryOnce('three',false);
    assert.equal(stopped[kind+'Stop'],'repeat');
    assert.equal(stopped.escalations,1);
    restart();
    assert.equal(m.start(order(task,'four',kind)).reason,'repeat');
    record(task,stopped);
  }
  const failed='repeat-model';
  perform(order(failed,'w1','write'),false);
  perform(order(failed,'w2','write'),false);
  restart();
  const queue=m.review().filter(r=>r.task===failed);
  assert.equal(queue.length,1);
  assert.equal(queue[0].model,'repeat','earlier reason lost');
  assert.equal(queue[0].write,'repeat');
  record('one-inbox-entry',queue);

  const locked=order('receipt','one');
  assert(m.start(locked).ok);
  for(const invalid of [-1,NaN,Infinity,1.25,'5',2**53]) {
    assert.throws(()=>m.finish({...locked,ok:true,input:invalid,output:0}),/safe integer/);
  }
  assert.equal(m.summary('receipt').reserved,60);
  const posted=m.finish({...locked,ok:true,input:2,output:3});
  assert.throws(()=>m.finish({...locked,ok:true,input:3,output:2}),/receipt conflict/);
  assert.throws(()=>m.start({...locked,reserve:61}),/attempt conflict/);
  assert.throws(()=>m.finish({...locked,key:'wrong',ok:true}),/missing reservation/);
  assert.deepEqual(m.summary('receipt'),posted);
  record('receipt-consistency',posted);

  // New child processes compete against the same SQLite file after a start barrier.
  async function launch(args,mode='race') {
    const children=args.map(a=>fork(import.meta.filename,['child',db,mode,JSON.stringify(a)],
      {env:{HOME:root},cwd:root,execArgv:[],timeout:12000}));
    const exits=children.map(p=>once(p,'exit'));
    try {
      const ready=await Promise.all(children.map(p=>once(p,'message')));
      assert(ready.every(([m])=>m==='ready'));
      const results=children.map(p=>once(p,'message'));
      for (const child of children) child.send('start');
      const states=await Promise.all(exits);
      if(mode==='crash'){
        assert.deepEqual(states,[[null,'SIGKILL']]);
        return {pid:children[0].pid,exit:states[0]};
      }
      assert(states.every(([code])=>code===0));
      return (await Promise.all(results)).map(([response])=>response);
    } finally {
      for(const child of children) if(child.connected)child.disconnect();
    }
  }
  for(const mode of ['same','different']) {
    const task='race-'+mode;
    const args=Array.from({length:8},(_,i)=>({...order(task,mode==='same'?'shared':String(i)),budget:1000}));
    const workers=await launch(args);
    const winners=workers.filter(s=>s.ok);
    assert.equal(winners.length,1,'concurrent admission');
    assert.equal(workers.filter(s=>s.reason===(mode==='same'?'duplicate':'pending')).length,7);
    assert.equal(m.summary(task).reserved,60);
    m.finish({task,key:winners[0].key,ok:true,input:50,output:10});
    assert.equal(m.start({...order(task,'overflow'),budget:1000,reserve:1000}).reason,'budget');
    assert.equal(m.summary(task).modelCalls,1);
    record(task,{workers,state:m.summary(task)});
  }
  const separate=await launch(['a','b','c'].map(project=>order('project-'+project,'same-id')));
  assert(separate.every(s=>s.ok));
  const projects=['a','b','c'].map((project,i)=>{
    const state=m.finish({task:'project-'+project,key:'same-id',ok:true,input:i+1,output:2});
    assert.equal(state.total,i+3);
    return state;
  });
  record('independent-issues',{separate,projects});

  // A successful operation of a different kind cannot reset this channel's failures.
  for(const kind of ['model','write']){
    const task='interleaved-'+kind;
    const other=kind==='model'?'write':'model';
    perform(order(task,'failed-a',kind),false,{input:5,output:0});
    perform(order(task,'unrelated',other),true,{input:7,output:0});
    const stop=perform(order(task,'failed-b',kind),false,{input:5,output:0});
    assert.equal(stop[kind+'Stop'],'repeat','interleaved failure escaped');
    assert.equal(stop.escalations,1);
    assert.equal(stop.total,kind==='model'?10:7);
    record(task,stop);
  }
  for (const kind of ['model','write']){
    const task='crash-'+kind;
    const args=order(task,'first',kind);
    const killed=await launch([args],'crash');
    restart();
    const pending=m.summary(task);
    assert.equal(m.start(args).reason,'duplicate','unresolved attempt replayed');
    assert.equal(m.start(order(task,'fresh',kind)).reason,'pending');
    assert.equal(pending.reserved,kind==='model'?60:0);
    if(kind==='model')assert.equal(pending.total,null);
    m.uncertain(args);
    restart();
    m.uncertain(args);
    const state=m.summary(task);
    assert.equal(m.start(order(task,'another',kind)).reason,'uncertain');
    assert.equal(state.escalations,1);
    assert.equal(state[kind+'Stop'],'uncertain');
    record(task,{killed,pending,state});
  }
  m.close();
  data.end=new Date();
  writeFileSync(join(root,'summary.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  console.log('PASS',Object.keys(data.cases).length,'meter cases',root);
}
