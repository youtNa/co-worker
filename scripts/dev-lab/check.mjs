// Development evidence only. Production release is independently checked in check-evidence.mjs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {checkEvidence} from '../check-evidence.mjs';
import {pendingReason} from './pending.mjs';
const read=path=>readFileSync(new URL('../../docs/evidence/'+path,import.meta.url));
const hash=path=>createHash('sha256').update(read(path)).digest('hex');
const json=path=>JSON.parse(read(path+'.json'));
function verifySources(group,hashes){
  assert(Object.keys(hashes).length>1);
  for(const [file,expected] of Object.entries(hashes))assert.equal(hash('../../scripts/'+group+'/'+file),expected,file);
}
const times=Date.parse;
const denied=new Set(['ERR_ACCESS_DENIED','EPERM','EACCES']);
function checkIsolation(record){
  assert.equal(record.environmentKeys,0);
  for(const key of ['loopback','peerRead','peerWrite','inputWrite','extraOutput','exec','outputDirectory'])
    assert(denied.has(record[key]),'isolation '+key);
}
export function validateTrial(initial,restart,cycle,folder){
  const {projects,gate,progress,auth,final,limited,handoff}=initial;
  const service=json(folder+'service');
  assert.equal(service.requests.length,2);
  assert(service.requests.every(s=>/\| 200 \|.*127\.0\.0\.1 \| POST +"\/api\/generate"$/.test(s)));
  const due=times(cycle.timer.due);
  const timeline=service.events.map(([clock,event])=>[times('2026-12-16T'+clock+'+08:00'),event]);
  assert.equal(timeline.filter(([t])=>t<due).at(-1)[1],'stop');
  assert.equal(timeline.find(([t])=>t>due)[1],'ready');
  assert.equal(timeline.at(-1)[1],'stop');
  assert.equal(auth.mode,'authenticated');
  assert.equal(auth.version,'2026.1207.0');
  assert([401,403].includes(auth.anonymous));
  assert.deepEqual(restart.projects,projects,'restart records');
  assert.deepEqual(restart.final.observations,final.observations,'restart state');
  assert.deepEqual(restart.handoff,handoff);
  assert.deepEqual(restart.limited,limited);
  assert.equal(gate.batch.questions.length,2);
  assert.equal(gate.batch.questions[0].evidence.length,2);
  assert.equal(gate.partial.questions.length,1);
  assert.deepEqual(gate.partial.ready,['draft','scope']);
  assert.deepEqual(gate.partial.waiting,['publish']);
  assert.deepEqual(gate.planB.ready,['draft']);
  assert.equal(projects.length,3);
  for(const field of ['project','pm','issue','key'])assert.equal(new Set(projects.map(x=>x.job[field])).size,3);
  const allRuns=new Set();
  for(const [i,p] of projects.entries()){
    const j=p.job,obs=final.observations[i];
    assert.equal(j.id,'ABC'[i]);
    assert.equal(j.kind,['weekly','case','research'][i]);
    assert.equal(hash(folder+j.id+'-input.jsonl'),j.source);
    assert.notEqual(j.pm,j.review);
    assert([403,404].includes(j.anonymous));
    assert.equal(p.records.length,[4,6,1][i]);
    assert.equal(p.meter.task,j.issue);
    assert.deepEqual(p.meter.pending,[]);
    assert.equal(p.meter.writes,p.records.length);
    assert.equal(p.meter.modelCalls,i<2?1:0);
    assert.equal(p.meter.total,i<2?p.usage.input+p.usage.output:0);
    if(i<2){
      assert.equal(p.usage.name,['一层','箱码'][i]);
      assert(p.usage.input>0&&p.usage.output>0);
      assert.equal(obs.observation.usage.input,p.usage.input);
      assert.equal(obs.observation.usage.output,p.usage.output);
    }
    assert.equal(obs.observation.issue,j.identifier);
    assert.equal(obs.observation.status,i<2?'in_review':'done');
    assert.equal(obs.observation.artifactVerified,true);
    assert.equal(obs.stage,['approval','review',undefined][i]);
    assert.equal(obs.owner,i<2);
    assert.equal(obs.comments.length,p.records.length);
    assert.equal(obs.runs.length,p.records.length);
    assert.deepEqual(p.records.filter(x=>x.role==='review').map(r=>r.accepted),[[false,true],[false,false,false],[]][i]);
    for(const r of p.records){
      assert.equal(r.actor,j[r.role]);
      assert.equal(r.task,j.issue);
      assert(!allRuns.has(r.run));allRuns.add(r.run);
      assert(obs.runs.some(x=>x.id===r.run));
      assert([403,404].includes(r.peerStatus));
      assert.equal(r.isolation.inputSha256,j.source);
      checkIsolation(r.isolation.checks);
      assert.equal(hash(folder+j.id+'-draft-'+r.round+'.md'),r.sha);
    }
  }
  const [a,b]=projects.map(p=>p.usage);
  const first=Math.max(times(a.started),times(b.started)),last=Math.min(times(a.ended),times(b.ended));
  assert(last>first);
  assert.equal(initial.overlap,last-first);
  assert.equal(progress.length,4);
  let inside=0;
  for(const q of progress){
    if(times(q.start)>=first&&times(q.end)<=last)inside++;
    assert.equal(q.result.length,3);
    for(const i of [0,1]){
      const o=q.observations[i];
      assert.equal(o.runs.length,1);
      assert.equal(o.runs[0].id,projects[i].records[0].run);
      assert.equal(o.runs[0].status,'running');
      assert.equal(o.comments.length,0);
      assert.equal(o.actor,projects[i].job.pm);
      assert.equal(o.observation.updatedAt,progress[0].observations[i].observation.updatedAt);
    }
  }
  assert(inside>=3,'too few reads during inference');
  assert.equal(handoff.status,'done');
  const [old,fresh]=handoff.record.history;
  assert.notEqual(old.actor,fresh.actor);
  assert.equal(old.ref,fresh.previous);
  assert.equal(fresh.value,'先写结论');
  assert(!JSON.stringify(handoff.record.history).includes('本期不提成本'));
  assert.equal(limited.status,'blocked');
  assert.equal(limited.meter.modelCalls,0);
  assert.equal(limited.meter.escalations,1);
  assert.equal(limited.meter.modelStop,'budget');
  const {timer,control,arrival,review,retired}=cycle;
  assert.equal(control.events.length,4);
  assert.equal(new Set(control.events.map(e=>e.run)).size,1);
  assert.equal(control.events[1].state,'paused');
  assert.equal(control.events[2].resumed.priority,'urgent');
  assert(control.events[2].resumed.omitCost);
  assert.equal(control.limited.writes,2);
  assert.equal(control.limited.escalations,1);
  assert.equal(cycle.cancelRuns,1);
  assert.equal(cycle.cancelled,'cancelled');
  assert(times(timer.armed)<times(timer.due)&&times(timer.due)<times(arrival.at));
  assert(times(arrival.at)<=times(cycle.policy.at)&&times(cycle.policy.at)<times(review.at));
  assert.notEqual(arrival.actor,review.actor);
  assert.equal(arrival.id,review.id);
  assert.equal(arrival.sha,review.sha);
  assert.equal(arrival.preference.actor,projects[0].job.pm);
  assert.equal(arrival.preference.source,projects[0].job.source);
  checkIsolation(arrival.isolation.checks);
  assert.equal(cycle.stage,'approval');
  assert.equal(cycle.status,'in_review');
  assert.equal(retired.status,'paused');
  assert.deepEqual(retired.disabled,[timer.trigger]);
  const {views,occurrences}=restart.portfolio;
  assert.equal(occurrences,1);
  const [all,waiting,stale]=views.map(v=>v.results);
  assert.equal(all.length,7);
  assert.equal(waiting.length,4);
  assert.equal(stale.length,0);
  assert.deepEqual(Object.fromEntries(waiting.map(r=>[r.issue,r.pending])),{
    [projects[0].job.identifier]:'客户稿待终审',[projects[1].job.identifier]:'返工超限待处理',
    [arrival.identifier]:'客户稿待终审',[limited.identifier]:'预算待复核'},'pending labels');
  assert.deepEqual(all.filter(x=>x.pending),waiting);
  return {inside,overlap:last-first,known:projects.reduce((n,p)=>n+p.meter.known,0)};
}
export function developmentEvidence(){
  checkEvidence(undefined,()=>{});
  const plan=read('../mvp-readiness.md').toString();
  const packages=plan.split('\n').filter(l=>/^\| [1-6] ·/.test(l));
  assert.equal(packages.length,6);
  const numbers=packages.flatMap(l=>l.split('|')[2].match(/Q\d+/g)).sort();
  assert.deepEqual(numbers,Array.from({length:47},(_,i)=>'Q'+(i+1)).sort(),'47 unique decisions');
  assert.deepEqual(plan.split('\n').filter(l=>/^\| G\d+ /.test(l)).map(l=>l.split(' ')[1]),
    Array.from({length:10},(_,i)=>'G'+(i+1)),'10 release criteria');
  const b=json('dev-boundary/result');
  verifySources('dev-boundary',b.sources);
  assert.equal(b.events.length,39);
  assert.equal(b.connections,3);
  assert(b.sourceFilesUnchanged);
  for(const project of 'ABC'){
    const entries=b.events.filter(e=>e.project===project);
    assert.equal(new Set(entries.map(e=>e.case)).size,13);
    const item=type=>entries.find(e=>e.case===type);
    assert(Object.values(item('unrestrictedControl').checks).every(v=>v==='allowed'));
    const {sourceRead,...restricted}=item('macOnly').checks;
    assert.equal(sourceRead,'allowed');
    assert(Object.values(restricted).every(v=>['EPERM','ERR_SQLITE_ERROR','EACCES'].includes(v)));
    checkIsolation(item('extract').checks);
    assert.equal(item('sameOutput').successful,1);
    assert.equal(entries.filter(e=>e.refused).length,8);
  }
  const c=json('dev-coordinator/result');
  verifySources('dev-coordinator',c.hashes);
  assert.equal(c.checks.length,12);
  assert.deepEqual(c.controls,['history','stale','missing-output','partial']);
  assert.equal(c.reads.sha256Before,c.reads.sha256After);
  const m=json('dev-meter/summary'),controls=json('dev-meter/controls');
  verifySources('dev-meter',m.hashes);
  verifySources('dev-meter',controls.hashes);
  assert.equal(Object.keys(m.cases).length,18);
  assert.equal(controls.results.length,7);
  assert(controls.results.every(x=>x.status===1));
  const pressure=m.cases['recovery-pressure'];
  assert.deepEqual([pressure.candidates,pressure.attempted,pressure.refused,pressure.review.length],[48,4,44,2]);
  for(const mode of ['same','different'])assert.equal(m.cases['race-'+mode].workers.filter(r=>r.ok).length,1);
  for(const key of ['partial','absent'])assert.equal(m.cases['missing-usage'][key].total,null);
  for(const key of ['model','write'])assert.equal(m.cases['crash-'+key].state.escalations,1);
  const blind=json('dev-lab/blind/hashes');
  assert.equal(Object.keys(blind).length,7);
  for(const [file,sha] of Object.entries(blind))assert.equal(hash('dev-lab/blind/'+file),sha,file);
  verifySources('dev-lab',json('dev-lab/scripts'));
  const companies=new Set();
  for(const folder of ['dev-lab/','dev-lab/replay/']){
    const run=json(folder+'report'),restart=json(folder+'confirmed'),cycle=json(folder+'continuity');
    const observations=validateTrial(run,restart,cycle,folder);
    companies.add(run.projects[0].job.project);
    console.log(folder,observations);
  }
  assert.equal(companies.size,2);
  assert.equal(pendingReason({status:'in_review',assigneeUserId:'owner'},'owner'),'审核原因待核实');
  console.log('PASS 开发前技术验证。未授权真实客户接入或外发。');
}
if(import.meta.main)developmentEvidence();
