// Run from the repository root with Node 24. Uses only synthetic inputs.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';

const root = mkdtempSync(join(tmpdir(), 'coworker-runtime-'));
console.log('Lab', root);
const digest = x => createHash('sha256').update(x).digest('hex');
const read = file => readFileSync(file,'utf8');
const trace = [];
const report = {start:new Date().toISOString(), node:process.version, os:process.platform,
  sources:{}, cases:{}};
for (const file of ['verify.mjs','scheduler.mjs','step.mjs','../policies.mjs']) {
  report.sources[file] = digest(readFileSync(new URL(file, import.meta.url)));
}

async function scenario(name, test) {
  const dir = join(root,name);
  mkdirSync(dir);
  let service, closed, killed;
  const path = file => join(dir,file);
  const log = [];
  const send = (op,id,data={}) => service.send({op,id,...data});
  const add = (id,data={}) => send('add',id,data);
  const until = async (predicate, label) => {
    const end = Date.now()+10000;
    while (Date.now()<end) {
      const result = predicate();
      if (result) return result;
      await sleep(10);
    }
    throw Error(name + ' timed out waiting for ' + label + ' ' + JSON.stringify(log.slice(-5)));
  };
  const wait = (event,id,n=1) => until(() =>
    log.filter(e => e.event===event && (!id || e.id===id))[n-1], [event,id,n]);
  const boot = async () => {
    log.length = 0;
    service = fork(new URL('./scheduler.mjs',import.meta.url),[],{cwd:dir,env:{HOME:dir}});
    closed = new Promise(resolve => service.once('close',(code,signal) => resolve({code,signal})));
    killed = false;
    service.on('message', event => log.push(event));
    await wait('ready');
  };
  const shutdown = async signal => {
    if (signal) {
      if (signal==='kill') service.kill('SIGKILL');
      killed = true;
    } else send('shutdown');
    const timeout = setTimeout(() => {
      service.kill('SIGKILL');
      throw Error(name + ' service did not exit');
    },10000);
    const result = await closed;
    clearTimeout(timeout);
    assert.deepEqual(result,killed ? {code:null,signal:'SIGKILL'} : {code:0,signal:null});
  };
  const snapshot = () => {
    const db = new DatabaseSync(path('lab.sqlite'), {readOnly:true});
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const events = db.prepare('SELECT seq,event FROM journal ORDER BY seq').all()
      .map(({seq,event}) => ({seq,...JSON.parse(event)}));
    const jobs = JSON.parse(db.prepare('SELECT snapshot FROM journal ORDER BY seq DESC LIMIT 1').get().snapshot);
    db.close();
    return {events, jobs:Object.fromEntries(jobs.map(j => [j.id,j]))};
  };
  try {
    await boot();
    const measurements = await test({add, send, wait, log, boot, shutdown, snapshot, path, until,
      signal:s => service.kill(s)});
    await shutdown();
    const {events,jobs} = snapshot();
    for (const job of Object.values(jobs)) {
      assert(['done','cancelled','blocked'].includes(job.state));
      const launches = events.filter(e => e.id===job.id && e.event==='launch');
      assert.equal(launches.length,job.attempt);
      assert(launches.every(e => e.slots<=2));
      assert.equal(events.filter(e => e.id===job.id && e.event==='commit').length,job.versions.length);
      assert.equal(events.filter(e => e.id===job.id && e.event==='commit' && e.done).length,
        Number(job.state==='done'), 'commit and terminal state disagree');
      for (const v of job.versions) {
        if (job.reason !== 'invalid-version') assert.equal(digest(read(path(v.file))),v.hash);
      }
    }
    trace.push(...events.map(e => JSON.stringify({scenario:name,...e})));
    report.cases[name] = {events:events.length, ...measurements};
    console.log('PASS',name,measurements);
  } finally {
    if (service.exitCode===null && service.signalCode===null) service.kill('SIGKILL');
  }
}

const hold = {mode:'hold'};
await scenario('feedback',async ({add,send,wait,shutdown,boot,snapshot,path}) => {
  add('feedback',{steps:1,policy:{rounds:4},
    plan:[{...hold,tokens:2},{tokens:3},{tokens:4},{tokens:5}]});
  await wait('writing','feedback');
  send('feedback','feedback',{text:'remove quote'});
  await wait('feedback','feedback');
  send('release','feedback');
  assert.equal((await wait('commit','feedback')).done,false);
  const revised = await wait('commit','feedback',2);
  assert.equal(revised.done,true,'revision did not finish after pending feedback');
  assert.equal(revised.consumed,1);
  await shutdown();
  await boot();
  const {jobs,events} = snapshot();
  const job = jobs.feedback;
  assert.equal(job.state,'done');
  assert.equal(job.attempt,2);
  assert.equal(job.tokens,5);
  assert.deepEqual(job.feedback,[]);
  assert.deepEqual(job.applied,['remove quote']);
  assert(!events.some(e=>e.event==='stop'));
  assert.equal(read(path('feedback-v2.md')),'feedback v2\nremove quote\n');
  assert(!existsSync(path('feedback-v3.md')));
  return {attempts:job.attempt,tokens:job.tokens,consumed:revised.consumed,state:job.state};
});

await scenario('exact',async ({add,wait,shutdown,boot,snapshot}) => {
  add('exact',{steps:1,policy:{tokens:10},plan:[{tokens:10}]});
  add('over',{steps:1,policy:{tokens:10},plan:[{tokens:11}]});
  add('last',{steps:1,policy:{rounds:1}});
  const commit = await wait('commit','exact');
  assert.equal(commit.done,true,'exact budget rejected completed work');
  assert.equal((await wait('commit','over')).done,false);
  assert.equal((await wait('stop','over')).reason,'budget');
  assert.equal((await wait('commit','last')).done,true);
  await shutdown();
  await boot();
  const {jobs:{exact,over,last},events} = snapshot();
  assert.equal(exact.state,'done','exact budget contradicted commit');
  assert.equal(exact.tokens,10);
  assert.equal(last.state,'done');
  assert.equal(over.state,'blocked');
  assert.equal(over.tokens,11);
  assert(!events.some(e=>e.id!=='over' && ['stop','alert'].includes(e.event)));
  for (const job of [exact,over,last]) assert.equal(job.attempt,1);
  return {exact:exact.state,tokens:exact.tokens,lastRound:last.state,over:over.state,overTokens:over.tokens};
});

await scenario('conflictcharge',async ({add,shutdown,boot,snapshot,path}) => {
  add('conflict',{fault:'after-publish',plan:[{tokens:7}]});
  await shutdown('self');
  const prepared = snapshot().jobs.conflict;
  assert.equal(prepared.prepared.tokens,7);
  assert.equal(prepared.known,7,'published attempt has no recorded usage');
  const file = path('conflict-v1.md');
  assert.equal(digest(read(file)),prepared.prepared.hash);
  writeFileSync(file,'external change\n');
  await boot();
  await shutdown();
  await boot();
  const {jobs:{conflict},events} = snapshot();
  assert.equal(conflict.reason,'conflict');
  assert.equal(conflict.state,'blocked');
  assert.deepEqual(conflict.receipts,{'1':7});
  assert.equal(conflict.known,7);
  assert.equal(conflict.tokens,7);
  assert.equal(conflict.attempt,1);
  assert.equal(conflict.versions.length,0);
  assert.equal(events.find(e=>e.event==='stop').tokens,7);
  assert.equal(read(file),'external change\n');
  return {known:conflict.known,tokens:conflict.tokens,attempts:conflict.attempt,
    state:conflict.state,reason:conflict.reason,reboots:2};
});

for (const missing of [false,true]) {
  await scenario(missing?'missing':'manual',async ({add,send,wait,shutdown,boot,snapshot,path}) => {
    add('manual',{steps:2,plan:[hold]});
    await wait('writing','manual');
    send('pause','manual');
    const requested = await wait('pause-request','manual');
    assert.equal(snapshot().jobs.manual.state,'running');
    assert(!existsSync(path('manual-v1.md')));
    send('release','manual');
    const committed = await wait('commit','manual');
    const paused = await wait('user-pause','manual');
    assert(requested.seq<committed.seq && committed.seq<paused.seq);
    send('feedback','manual',{text:'omit costs'});
    await wait('feedback','manual');
    await shutdown();
    if (missing) {
      renameSync(path('manual-v1.md'),path('moved.md'));
    }
    await boot();
    add('other');
    await wait('commit','other');
    const before = snapshot().jobs.manual;
    assert.equal(before.attempt,1);
    assert.equal(before.state,missing?'blocked':'waiting');
    send('resume','manual');
    if (missing) {
      await wait('rejected','manual');
      assert.equal(before.reason,'invalid-version');
      assert.deepEqual(before.feedback,['omit costs']);
      assert(!existsSync(path('manual-v2.md')));
    } else {
      await wait('commit','manual');
      assert.equal(read(path('manual-v2.md')),'manual v2\nomit costs\n');
    }
    const after = snapshot().jobs.manual;
    return {beforeResume:before.state,afterResume:after.state,attempts:after.attempt};
  });
}

await scenario('priority',async ({add,send,wait,log,path,snapshot,boot,shutdown}) => {
  add('low',{priority:'low',steps:2,plan:[hold]});
  add('normal',{plan:[hold]});
  const writing = await wait('writing','low');
  const peer = await wait('writing','normal');
  assert.notEqual(writing.pid,peer.pid);
  add('high',{priority:'high'});
  add('urgent',{priority:'urgent',plan:[hold]});
  const enqueue = await wait('enqueue','urgent');
  assert.equal(enqueue.occupied,2);
  await sleep(100);
  assert.equal(read(path(writing.file)),'low v1\n');
  assert(!existsSync(path('low-v1.md')));
  assert(!log.some(e => ['urgent','high'].includes(e.id) && e.event==='launch'));
  send('release','low');
  const start = await wait('writing','urgent');
  const checkpoint = await wait('commit','low');
  const pause = await wait('pause','low');
  assert.equal(pause.checkpoint,1);
  assert.equal(pause.for,'urgent');
  assert(enqueue.seq<checkpoint.seq && checkpoint.seq<pause.seq && pause.seq<start.seq);
  send('release','urgent');
  const urgentDone = await wait('commit','urgent');
  const highStart = await wait('launch','high');
  const highDone = await wait('commit','high');
  const resume = await wait('resume','low');
  const done = await wait('commit','low',2);
  assert(urgentDone.seq<highStart.seq && highDone.seq<resume.seq && resume.seq<done.seq);
  assert.equal(resume.checkpoint,1);
  send('release','normal');
  const normalDone = await wait('commit','normal');
  assert(peer.seq<enqueue.seq && normalDone.seq>done.seq);
  assert.equal(digest(read(path('low-v1.md'))),checkpoint.hash);
  await shutdown();
  await boot();
  const {jobs} = snapshot();
  assert.equal(jobs.low.attempt,2);
  assert(Object.values(jobs).every(j => j.state==='done'));
  return {urgentWaitToWriteMs:start.at-enqueue.at, lowPauseMs:resume.at-pause.at,
    normalOverlapMs:done.at-peer.at, order:['urgent','high','low']};
});

await scenario('cancel',async ({add,send,wait,boot,shutdown,snapshot,path}) => {
  add('active',{steps:2,plan:[{},hold]});
  add('peer',{plan:[hold]});
  await wait('writing','active',2);
  add('queued');
  send('cancel','queued');
  send('cancel','active');
  const exit = await wait('exit','active',2);
  assert.equal(exit.signal,'SIGKILL');
  send('release','active');
  await wait('rejected','active');
  send('release','peer');
  await wait('commit','peer');
  for (let i=0; i<2; i++) {
    await shutdown();
    await boot();
    add('active');
    await wait('rejected','active');
    add(i?'fresh':'extra');
    await wait('commit',i?'fresh':'extra');
  }
  const {jobs,events} = snapshot();
  assert.equal(jobs.active.versions.length,1);
  assert(!existsSync(path('active-v2.md')));
  assert.equal(jobs.queued.attempt,0);
  for (const id of ['active','queued']) {
    assert.equal(jobs[id].state,'cancelled');
    const cancelled = events.find(e => e.event==='cancel' && e.id===id);
    assert(!events.some(e => e.id===id && e.event==='launch' && e.seq>cancelled.seq));
  }
  return {reboots:2, retained:1, postCancelStarts:0, exit:exit.signal};
});

const fail = {mode:'fail'};
const crash = {mode:'crash'};
const hang = {mode:'hang'};
for (const [id,policy,plan,retained,known,expected] of [
  ['timeout',{timeout:650,tokens:1},[{},hang],1,0,null],
  ['stalled',{stall:420},[{},hang],1,0,null],
  ['repeat',{},[{},fail,fail],1,0,null],
  ['consecutive',{},[{},fail,crash],1,0,null],
  ['budget',{tokens:10},[{tokens:4},{tokens:7}],2,11,11],
  ['mixed',{tokens:10},[{}, {tokens:10}],2,10,null],
  ['rounds',{rounds:3,tokens:1},[{}, {}, {}],3,0,null],
]) {
  await scenario(id,async ({add,wait,shutdown,boot,snapshot,until,log}) => {
    const reason = id==='mixed' ? 'budget' : id;
    add(id,{steps:8,policy,plan});
    const stop = await until(() => log.find(e => e.event==='stop' ||
      (e.event==='launch' && e.attempt>plan.length)), 'stop or unexpected retry');
    assert.equal(stop.event,'stop',id+' launched attempt '+stop.attempt+' after limit');
    const exit = await wait('exit',id,plan.length);
    assert.equal(stop.reason,reason);
    assert.equal(stop.tokens,expected);
    assert.equal(stop.retained,retained);
    await shutdown();
    await boot();
    const {jobs,events} = snapshot();
    const job = jobs[id];
    const alert = events.find(e => e.event==='alert' && e.reason===reason);
    assert(alert && alert.seq<stop.seq);
    assert.equal(job.attempt,plan.length);
    assert.equal(job.known,known);
    assert.equal(job.state,'blocked');
    assert.deepEqual(job.alerts.filter(x => x!=='worker-exit'),[reason]);
    if (reason==='timeout' || reason==='stalled') {
      assert.equal(exit.signal,'SIGKILL');
      assert(alert.beats>0);
      assert(reason==='timeout' ? alert.elapsed>=policy.timeout : alert.idle>=policy.stall);
    }
    return {reason,tokens:job.tokens,known,retained,attempts:job.attempt,elapsedMs:alert.elapsed,
      lastProgressAgoMs:alert.idle,heartbeats:alert.beats,exit:exit.signal ?? exit.code};
  });
}

await scenario('deadline',async ({add,wait,send,snapshot}) => {
  add('due',{policy:{deadline:2500,warning:2100},plan:[hold]});
  await wait('writing','due');
  const alert = await wait('alert','due');
  assert.equal(alert.reason,'deadline');
  assert(alert.elapsed>=400 && alert.elapsed<2500);
  await sleep(90);
  send('release','due');
  const done = await wait('commit','due');
  const {jobs,events} = snapshot();
  assert.equal(jobs.due.state,'done');
  assert.equal(events.filter(e=>e.event==='alert').length,1);
  return {alertAtMs:alert.elapsed,deadlineMs:2500,completedAfterAlertMs:done.at-alert.at};
});

await scenario('worker',async ({add,wait,snapshot,path}) => {
  add('recover',{steps:3,plan:[crash,{},crash,{},{}]});
  await wait('commit','recover',3);
  const {jobs,events} = snapshot();
  assert.equal(jobs.recover.state,'done');
  const codes = events.filter(e=>e.event==='exit').map(e=>e.code);
  assert.deepEqual(codes,[73,0,73,0,0]);
  assert.equal(read(path('recover-3.part')),'recover v2\n');
  const versions = events.filter(e=>e.event==='launch').map(e=>e.version);
  assert.deepEqual(versions,[1,1,2,2,3]);
  return {codes,versions,committed:jobs.recover.versions.length};
});

await scenario('restart',async ({add,send,wait,boot,shutdown,path,snapshot,until}) => {
  add('draft',{steps:2,plan:[{},hold]});
  add('peer',{plan:[hold]});
  const peer = await wait('writing','peer');
  const first = await wait('commit','draft');
  const partial = await wait('writing','draft',2);
  send('feedback','draft',{text:'remove cost'});
  await wait('feedback','draft');
  add('pending',{priority:'high'});
  await wait('enqueue','pending');
  await shutdown('kill');
  for (const e of [peer,partial]) {
    const marker = path(e.file+'.disconnected');
    await until(()=>existsSync(marker) && read(marker)===String(e.pid),'worker disconnected');
  }
  assert(!existsSync(path('draft-v2.md')));
  assert.equal(read(path(partial.file)),'draft v2\n');
  const before = snapshot().jobs;
  assert.deepEqual(before.draft.feedback,['remove cost']);
  assert.equal(before.pending.state,'queued');
  await boot();
  for (const id of ['draft','peer','pending']) await wait('commit',id);
  await shutdown();
  await boot();
  const {jobs,events} = snapshot();
  assert.equal(jobs.pending.attempt,1);
  assert.equal(jobs.peer.attempt,2);
  assert.equal(jobs.draft.attempt,3);
  assert.equal(digest(read(path('draft-v1.md'))),first.hash);
  assert.equal(read(path('draft-v2.md')),'draft v2\nremove cost\n');
  assert.deepEqual(jobs.draft.feedback,[]);
  const versions = events.filter(e=>e.event==='launch' && e.id==='draft').map(e=>e.version);
  assert.deepEqual(versions,[1,2,2]);
  assert(Object.values(jobs).every(j=>j.state==='done'));
  return {versions,unchanged:first.hash,feedbackApplied:1,pendingStarts:1,
    disconnectedWorkers:2,servicePids:events.filter(e=>e.event==='boot').map(e=>e.service)};
});

for (const conflict of [false,true]) {
  await scenario(conflict?'conflict':'ackgap',async ({add,boot,shutdown,path,snapshot}) => {
    add('gap',{fault:'after-publish',plan:[{tokens:4}]});
    await shutdown('self');
    const file = path('gap-v1.md');
    const prepared = snapshot().jobs.gap;
    assert.equal(prepared.versions.length,0);
    assert.equal(digest(read(file)),prepared.prepared.hash);
    if (conflict) writeFileSync(file,'external change\n');
    await boot();
    const job = snapshot().jobs.gap;
    assert.equal(job.attempt,1);
    if (conflict) {
      assert.equal(job.reason,'conflict');
      assert.equal(read(file),'external change\n');
      assert.equal(job.versions.length,0);
    } else {
      assert.equal(job.state,'done');
      assert.equal(job.tokens,4);
      assert.equal(job.versions.length,1);
      assert.equal(snapshot().events.find(e=>e.event==='commit').created,false);
    }
    return {starts:job.attempt,versions:job.versions.length,result:job.reason ?? job.state};
  });
}

await scenario('suspend',async ({add,wait,signal,snapshot,path}) => {
  add('late',{steps:2,policy:{timeout:700},plan:[{}, {ms:280}]});
  await wait('writing','late',2);
  const before = Date.now();
  signal('SIGSTOP');
  await sleep(810);
  assert.equal(read(path('late-2.part')),'late v2\ninitial\n');
  signal('SIGCONT');
  const stop = await wait('stop','late');
  await wait('exit','late',2);
  assert.equal(stop.reason,'timeout');
  assert.equal(snapshot().jobs.late.versions.length,1);
  assert(!existsSync(path('late-v2.md')));
  return {serviceOnly:true,elapsedToStopMs:stop.at-before,retained:1};
});

report.end = new Date().toISOString();
const body = trace.join('\n')+'\n';
report.traceSha256 = digest(body);
writeFileSync(join(root,'events.jsonl'),body);
writeFileSync(join(root,'summary.json'),JSON.stringify(report,null,2)+'\n');
console.log('PASS',Object.keys(report.cases).length,'runtime cases',root);
