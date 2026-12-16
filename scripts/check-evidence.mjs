// Offline cross-check of the archived, synthetic run. No agent or service is started.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const readArchive = path => readFileSync(new URL('../docs/evidence/'+path,import.meta.url));
function verifyScheduling({priority,manual,cancel},events){
  const priorityLog=events.filter(e=>e.scenario==='priority');
  assert.deepEqual(priority.order,['urgent','high','low'],'priority order');
  assert.deepEqual(priorityLog.filter(e=>e.event==='commit'&&e.done).map(e=>e.id),
    [...priority.order,'normal'],'priority events');
  assert(priorityLog.some(e=>e.event==='enqueue'&&e.id==='urgent'&&e.occupied===2));
  assert(priorityLog.some(e=>e.event==='pause'&&e.id==='low'&&e.for==='urgent'&&e.checkpoint===1));
  assert.deepEqual([manual.beforeResume,manual.afterResume],['waiting','done'],'manual resume');
  const manualLog=events.filter(e=>e.scenario==='manual'&&e.id==='manual');
  assert.deepEqual(manualLog.filter(e=>['launch','commit','user-pause','user-resume'].includes(e.event))
    .map(e=>e.event),['launch','commit','user-pause','user-resume','launch','commit']);
  assert.equal(cancel.postCancelStarts,0,'cancel starts');
  const cancelled=new Set();
  for(const e of events.filter(e=>e.scenario==='cancel')){
    if(e.event==='cancel')cancelled.add(e.id);
    if(e.event==='launch')assert(!cancelled.has(e.id),'launch after cancel');
  }
  assert.deepEqual(cancelled,new Set(['queued','active']));
}

export function checkEvidence(read=readArchive, log=console.log){
  const text = path => read(path).toString();
  const json = path => JSON.parse(text(path+'.json'));
  const hash = path => createHash('sha256').update(read(path)).digest('hex');
  function verifyHashes(map, prefix=''){
    assert(Object.keys(map).length>0);
    for(const [path,expected] of Object.entries(map)) assert.equal(hash(prefix+path),expected,path);
  }
  const range = n => Array.from({length:n},(_,i)=>i+1);
  const table = (file,pattern) => text(file+'.md').split('\n').filter(line=>pattern.test(line))
    .map(line=>line.split('|').slice(1,-1).map(x=>x.trim()));
  const groups = table('../verification',/^\| [A-E]\d+ \|/);
  assert.deepEqual(groups.map(r=>r[0]),[4,3,4,5,2].flatMap((count,i)=>range(count).map(n=>'ABCDE'[i]+n)));
  const requirements=table('../requirements',/^\| Q\d+ \|/).map(r=>r[0]);
  assert.deepEqual(requirements,range(47).map(n=>'Q'+n));
  assert.deepEqual(groups.flatMap(row=>row[2].match(/Q\d+/g)).sort(),requirements.slice().sort());
  const gates=table('../verification',/^\| G\d+ \|/);
  const criteria=text('../acceptance.md').split('## 首版十项验收')[1].split('## 单次试验')[0]
    .split('\n').filter(line=>line.startsWith('| ')).slice(2).map(line=>line.split('|')[1].trim());
  assert.equal(criteria.length,10);
  assert.deepEqual(gates.map(r=>r[0]),range(10).map(n=>'G'+n));
  assert.deepEqual(gates.map(r=>r[1]),criteria);
  for(const row of [...groups,...gates]){
    assert.equal(row.length,5);
    assert(row.every(Boolean));
    assert(['通过','局部通过','未通过','待授权','待实测'].includes(row[3]),row.join(' '));
  }
  log('清单核对通过，47 项需求、18 组验证、10 项验收均有归属');

  for(const run of ['','retest/']){
    const dir='runtime/'+run;
    const summary=json(dir+'summary');
    if(run)assert.notEqual(summary.traceSha256,json('runtime/summary').traceSha256,'duplicate runtime trace');
    verifyHashes(summary.sources,'../../scripts/runtime-lab/');
    assert.equal(hash(dir+'events.jsonl'),summary.traceSha256);
    const events=text(dir+'events.jsonl').trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(Object.keys(summary.cases).length,20);
    for(const [name,test] of Object.entries(summary.cases)){
      assert.deepEqual(events.filter(e=>e.scenario===name).map(e=>e.seq),range(test.events),name);
    }
    assert.equal(events.length,Object.values(summary.cases).reduce((n,c)=>n+c.events,0));
    verifyScheduling(summary.cases,events);
    const controls=json(dir+'controls');
    assert.equal(controls.length,5);
    assert.equal(new Set(controls.map(c=>c.name)).size,5);
    assert(controls.every(c=>c.status===1&&c.failure.includes('AssertionError')));
    for(const mode of ['node','seatbelt']){
      const memory=json('memory/'+run+mode);
      assert.equal(memory.mac,mode==='seatbelt');
      if(run)assert.notEqual(memory.started,json('memory/'+mode).started,'duplicate memory run');
      verifyHashes(memory.scriptHashes,'../../scripts/memory-lab/');
      assert.equal(memory.logs.length,31);
      assert.equal(memory.isolationFailures.length,mode==='node'?6:0);
      assert.equal(memory.history.length,8);
    }
    log(dir,events.length,'条事件，20 个场景、5 个负对照，记忆隔离失败 6 → 0');
  }
  const v2=json('review/v2-checks');
  verifyHashes(json('review/v1-checks').sha256);
  verifyHashes(v2.sha256);
  assert(v2.v1AndInputsUnchanged);
  assert.deepEqual(v2.changedParts,['ppt/slides/slide2.xml','ppt/slides/slide4.xml']);
  assert.deepEqual(v2.changedPreviewPages,[2,4]);
  const receipt=json('delivery/dispatch/receipt'), routine=json('delivery/dispatch/routine');
  assert.equal(receipt.items.length,12);
  for(const item of receipt.items)assert.equal(hash('delivery/'+item.name),item.sha256);
  assert(receipt.afterExit>receipt.returnedAt&&receipt.status==='done');
  assert.equal(routine.manual.id,routine.retry.id);
  assert.equal(routine.manual.linkedIssueId,routine.retry.issue);
  assert.equal(routine.runCount,1);
  assert.equal(routine.schedule.timezone,'Asia/Shanghai');
  assert.equal(routine.stopped.status,'paused');
  assert.deepEqual(routine.stopped.disabled,[routine.schedule.id]);
  log('交付物指纹、改页、12 份盘点文件、试跑去重与停用回执一致');

  const streams=json('platform/streams'), recovery=json('platform/recovery');
  const rows=new Map(recovery.rows.map(r=>[r.issue,r]));
  assert.equal(recovery.rows.length,12);
  assert.deepEqual(new Set(rows.keys()),new Set(range(12).map(i=>'COW-'+i)));
  assert.equal(new Set(recovery.rows.map(r=>r.id)).size,12);
  assert(recovery.confirmedAt>recovery.time);
  for(const [name,id] of [['COW-11',receipt.issue],['COW-12',routine.retry.issue]]){
    assert.equal(rows.get(name).id,id);
    assert.equal(rows.get(name).status,'done');
  }
  const audits=json('platform/review');
  assert.deepEqual(audits.map(a=>a.job.mode),['fix','escalate'],'review cases');
  for(const [index,audit] of audits.entries()){
    assert(audit.job.author&&audit.job.reviewer);
    assert.deepEqual(Object.keys(audit).sort(),['job',...range(2+index)
      .flatMap(i=>['author-'+i,'reviewer-'+i])].sort(),'review rounds');
    assert.notEqual(audit.job.author,audit.job.reviewer);
    const row=rows.get('COW-'+(index+1));
    assert.equal(row.id,audit.job.issue);
    assert.equal(row.status,'in_review');
    assert.equal(row.owner,'local-board');
    for(const i of range(2+index)){
      for(const role of ['author','reviewer']){
        const entry=audit[role+'-'+i];
        assert.deepEqual([entry.role,entry.assigned,entry.round,entry.count,entry.status],
          [role,audit.job[role],i,i-1,role==='author'?'in_progress':'in_review']);
        assert(entry.comment.includes('draft-'+i+'.md'));
      }
      const fixed=audit.job.mode==='fix'&&i===2;
      assert.match(audit['reviewer-'+i].comment,fixed?/已核实.*引用 T-3/:/缺少台账 T-3 的出处/);
    }
  }
  const {normal,cap,legacy,placeholder}=streams;
  const keys=['weekly','case'];
  const calls=Object.values(streams).flatMap(trial=>keys.flatMap(k=>[trial[k],trial[k].revision].filter(Boolean)));
  assert.equal(calls.length,10);
  assert.equal(recovery.localRequests.length,calls.length);
  const requestTimes=recovery.localRequests.map(line=>{
    const match=/^\[GIN\] (\d{4}\/\d{2}\/\d{2}) - (\d{2}:\d{2}:\d{2}) \| 200 \|\s*[^|]+\|\s*127\.0\.0\.1 \| POST\s+"\/api\/generate"$/.exec(line);
    assert(match,'local generation log');
    return Date.parse(match[1].replaceAll('/','-')+'T'+match[2]+'+08:00');
  });
  // Access logs are recorded to the second. Stream end times use milliseconds.
  const ends=calls.map(c=>c.last[0]).sort((a,b)=>a-b);
  for(const [i,t] of requestTimes.entries())assert(Math.abs(t-ends[i])<1000,'local generation time');
  assert.deepEqual(['input','output'].map(field=>calls.reduce((n,r)=>n+r.usage[field],0)),[8344,4271]);
  assert.equal(recovery.retryEvents.length,48);
  for(const [i,k] of keys.entries()){
    for(const [index,trial] of [legacy,placeholder,cap,normal].entries()){
      const {job,started,first,last}=trial[k];
      assert.equal(job.identifier,'COW-'+(3+index*2+i));
      assert(job.project&&job.agent&&started.run);
      assert.equal(started.actor,job.agent,'execution actor');
      assert.equal(started.access,404);
      const row=rows.get(job.identifier);
      assert.equal(row.id,job.id);
      const blocked=trial===legacy||trial===cap;
      assert.equal(row.status,blocked?'blocked':'in_review');
      if(blocked)assert.equal(row.agent,job.agent);
      else assert.equal(row.owner,'local-board');
      assert.equal(trial.queries.length,4);
      let ordinal=0, previousEnd=first[0];
      for(const q of trial.queries){
        assert.equal(q.rows.length,2);
        const s=q.rows[i];
        assert.equal(s.issue,job.identifier);
        assert.equal(s.project,job.project,'query project');
        assert.equal(s.status,'in_progress','query status');
        assert.equal(s.assignee,started.actor,'query actor');
        assert.equal(s.updated,trial.queries[0].rows[i].updated);
        assert.deepEqual(s.comments,[]);
        assert.deepEqual(s.runs,[[started.run,'running']]);
        assert(previousEnd<q.start&&q.start<=q.end&&q.end<last[0]);
        assert(s.latest[1]>ordinal&&s.latest[1]<last[1]&&s.latest[0]<=q.end);
        ordinal=s.latest[1];
        previousEnd=q.end;
      }
      if(trial!==legacy){
        const result=trial.final.rows[i];
        assert.equal(result.issue,job.identifier);
        assert.equal(result.project,job.project,'result project');
        assert.equal(result.status,row.status);
        assert.equal(result.assignee,blocked?job.agent:'local-board');
        assert.deepEqual(result.runs,[[started.run,'succeeded']]);
        assert.deepEqual(result.usage,trial[k].usage);
        assert.deepEqual(result.latest,last);
      }
    }
    const old=rows.get(legacy[k].job.identifier);
    const retries=recovery.retryEvents.filter(e=>e.issueId===old.id);
    assert.equal(retries.length,24);
    assert.equal(new Set(retries.map(e=>e.runId)).size,24);
    assert.equal(old.byAgent.length,26);
    assert.equal(old.byAgent.filter(r=>r[1]==='failed').length,25);
    assert.equal(old.byAgent[0][1],'succeeded');
    assert.equal(new Set(old.byAgent.map(r=>r[0])).size,26);
    // Recovery events identify the preceding failed run, ordered oldest first.
    assert.deepEqual(retries.map(e=>e.runId),old.byAgent.slice(2).reverse().map(r=>r[0]),'retry run IDs');
    for(const e of retries)assert.deepEqual([e.failureCode,e.trigger,e.delivery],
      ['adapter_failed','recovery_refused','recorded']);
    assert.equal(placeholder[k].usage.output,36);
    assert.equal(cap[k].usage.output,96);
    assert.equal(cap[k].usage.reason,'length');
    assert.equal(cap.final.rows[i].status,'blocked');
    assert.equal(cap.final.rows[i].runs.length,1);
    const job=normal[k], start=job.started;
    const first=normal.final.rows[i], next=normal.revised.rows[i], rev=job.revision;
    assert.equal(first.status,'in_review');
    assert.equal(first.comments.length,1);
    assert.deepEqual(first.runs,[[start.run,'succeeded']]);
    assert.equal(rev.link.id,job.job.id);
    assert.equal(next.comments.length,3);
    assert(next.comments.includes(rev.link.comment));
    assert.equal(new Set(next.comments).size,3);
    assert(next.comments.includes(first.comments[0]));
    assert.equal(next.issue,first.issue);
    assert.equal(next.project,job.job.project,'revision project');
    assert.equal(next.status,'in_review');
    assert.equal(next.assignee,'local-board');
    assert.deepEqual(next.runs,[[rev.link.run,'succeeded'],...first.runs]);
    assert.equal(hash('platform/model/'+k+'.md'),job.sha256);
    assert.equal(hash('platform/model/'+k+'-v2.md'),rev.sha256);
  }
  assert.deepEqual(cap.stable.rows,cap.final.rows);
  assert(cap.stable.start-cap.final.end>=22000);
  for(const trial of [legacy,placeholder,cap,normal]){
    assert.notEqual(trial.weekly.job.project,trial.case.job.project);
    assert.notEqual(trial.weekly.job.agent,trial.case.job.agent);
    assert.notEqual(trial.weekly.started.run,trial.case.started.run);
  }
  const overlap=Math.min(...keys.map(k=>normal[k].last[0]))-Math.max(...keys.map(k=>normal[k].first[0]));
  assert.equal(overlap,24800);
  const modelNames=keys.flatMap(k=>[k+'.md',k+'-v2.md',k+'-v3.md']);
  assert.deepEqual(Object.keys(recovery.modelFiles).sort(),modelNames.sort(),'model file set');
  verifyHashes(recovery.modelFiles,'platform/model/');
  for(const [file,digest] of Object.entries(recovery.modelFiles)){
    const report=text('review/'+file.replace(/^(weekly|case)/,'model'));
    assert(report.split('\n').includes('| model/'+file+' | `'+digest+'` |'),'review hash '+file);
  }
  const expectedItems=['W','K'].flatMap(k=>Array.from('ABCD',letter=>k+'-'+letter));
  for(const [version,decision] of [['v2','未过'],['v3','通过']]){
    const items=table('review/model-'+version,/^\| [WK]-/);
    assert.deepEqual(items.map(r=>[r[0],r[1]]),expectedItems.map(id=>[id,decision]),'review items '+version);
  }
  log('12 张工单、48 条续跑、10 次推理、重叠 24.8 秒、4 次查询与三轮调查稿吻合');
  const offline=json('delivery/dispatch/offline-retest');
  verifyHashes(offline.sources,'../../scripts/delivery-lab/');
  verifyHashes(offline.receipts,'delivery/');
  assert.equal(offline.results.length,17);
  assert.deepEqual(offline.results.filter(t=>t.exit!==0).map(t=>t.mode),
    ['no-id','conflict','wrong-agent','wrong-routine','wrong-owner','disk-before','disk-after','no-comment']);
  const live=json('platform/periods');
  assert.equal(live.workerSha256,offline.sources['routine.mjs']);
  assert.equal(live.project,routine.project);
  assert.equal(live.trigger.timezone,'Asia/Shanghai');
  assert.equal(live.trigger.cron,'* * * * *');
  assert.equal(live.stop.status,'paused');
  assert.deepEqual(live.stop.disabled,[live.trigger.id]);
  assert.equal(live.ticks.length,2);
  for(const key of ['id','name','issue','run','comment']){
    assert(live.ticks.every(r=>r[key]));
    assert.notEqual(live.ticks[0][key],live.ticks[1][key],'duplicate tick '+key);
  }
  for(const [i,tick] of live.ticks.entries()){
    assert.notEqual(tick.issue,routine.manual.linkedIssueId);
    assert.equal(tick.triggerId,live.trigger.id);
    assert.equal(tick.status,'done');
    const delay=Date.parse(tick.createdAt)-Date.parse(live.trigger.next)-60000*i;
    assert(delay>=0&&delay<60000,'schedule time');
    assert(Date.parse(tick.finished)>=Date.parse(tick.createdAt)&&Date.parse(tick.finished)<Date.parse(live.stop.at));
  }
  const final=json('platform/final-state');
  assert(final.time>Date.parse(live.stop.at));
  const all=new Map(final.rows.map(r=>[r.issue,r]));
  assert.equal(final.rows.length,14);
  assert.equal(all.size,14);
  for(const {byAgent,...old} of rows.values()){
    assert.deepEqual(all.get(old.issue),old,'old task '+old.issue);
  }
  for(const tick of live.ticks){
    const row=all.get(tick.name);
    assert.equal(row.id,tick.issue);
    assert.equal(row.agent,live.agent);
    assert.equal(row.status,'done');
    assert.equal(row.byAgent.length,2);
    assert(row.byAgent.some(([run,status])=>run===tick.run&&status==='succeeded'));
  }
  log('周期修复，17 次离线检查、两次自然触发及最终 14 张工单一致');
  const open=gates.filter(r=>r[3]!=='通过');
  log('尚未通过首版验收的项目',open.map(r=>r[1]).join('、'));
  return open.length===0&&groups.every(r=>r[3]==='通过');
}

if(import.meta.main){
  const approved=checkEvidence();
  if(process.argv.includes('--release')&&!approved)process.exitCode=2;
}
