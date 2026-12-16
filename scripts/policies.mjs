// Reference policies for synthetic validation. No automatic installation into Paperclip.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {linkSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// Publish immutable versions. Incomplete writes are invisible and retries must agree byte for byte.
export function publish(file, text, beforeCommit=()=>{}){
  const temp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,text,{flag:'wx',flush:true,mode:0o600});
  try{
    beforeCommit();
    try{linkSync(temp,file)}
    catch(e){
      if(e.code!=='EEXIST')throw e;
      assert.equal(readFileSync(file,'utf8'),text,'version conflict');
      return false;
    }
    return true;
  }finally{unlinkSync(temp)}
}

// The caller must establish identity and workspace. No default directory or shared fallback.
export function memory(dir,project,manager){
  assert.equal(realpathSync(dir),dir);
  assert(project&&manager);
  const db=new DatabaseSync(join(dir,'history.sqlite'));
  db.exec('PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1), project TEXT);'+
    'CREATE TABLE IF NOT EXISTS facts(seq INTEGER PRIMARY KEY, ref TEXT UNIQUE, body TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS summary(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER, body TEXT);');
  db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?)').run(project);
  if(db.prepare('SELECT project FROM binding').get().project!==project){db.close();throw Error('wrong project')}
  const history=()=>db.prepare('SELECT body FROM facts ORDER BY seq').all().map(x=>JSON.parse(x.body));
  function append(actor,event){
    assert.equal(actor,manager);
    assert(event.project===project&&event.source&&event.ref&&event.key&&event.value&&event.confirmed===true);
    assert.equal(event.scope,'project');
    const body=JSON.stringify({...event,actor,at:new Date().toISOString()});
    db.prepare('INSERT INTO facts(ref,body) VALUES(?,?)').run(event.ref,body);
  }
  function current(actor){
    const rows=history();
    const cache=db.prepare('SELECT * FROM summary').get();
    if(cache?.version===rows.length)return {stale:false,items:JSON.parse(cache.body)};
    const items=Object.fromEntries(rows.map(r=>[r.key,r]));
    if(actor===manager)db.prepare('INSERT OR REPLACE INTO summary VALUES(1,?,?)').run(rows.length,JSON.stringify(items));
    return {stale:true,items};
  }
  return {append,history,current,close:()=>db.close()};
}

export function questions(findings,answers={}){
  const groups=new Map();
  for(const {project,key,branch,source,suggestion,impact} of findings){
    const id=JSON.stringify([project,key]);
    if(Object.hasOwn(answers,id)&&answers[id]?.trim())continue;
    const q=groups.get(id)??{id,project,key,branches:[],evidence:[],suggestions:[],impact:[]};
    for(const [list,value] of [[q.branches,branch],[q.evidence,source],[q.suggestions,suggestion],[q.impact,impact]]){
      assert(value);
      if(!list.includes(value))list.push(value);
    }
    groups.set(id,q);
  }
  return [...groups.values()];
}

export function report(task,now,staleMs){
  const {id,status,lastEvent,version,artifact,expectedDigest}=task;
  const alerts=[];
  if(!Number.isFinite(lastEvent))alerts.push('unknown');
  else if(now-lastEvent>staleMs&&status==='running')alerts.push('stale');
  if(status==='done'){
    try {
      const digest=createHash('sha256').update(readFileSync(artifact)).digest('hex');
      if(expectedDigest!==digest)alerts.push('unverified');
    }catch{alerts.push('missing')}
  }
  return {id,status:alerts.length?'unverified':status,lastEvent,version,alerts};
}

export function evaluate(events,limits,now){
  const missing=events.some(e=>!Number.isSafeInteger(e.tokens)||e.tokens<0);
  const known=events.reduce((n,e)=>n+(Number.isSafeInteger(e.tokens)&&e.tokens>=0?e.tokens:0),0);
  const alerts=[];
  if(now>=limits.until)alerts.push('timeout');
  if(now-limits.deadline>=-limits.warning)alerts.push('deadline');
  if(now-(events.findLast(x=>x.progress)?.at??limits.start)>=limits.stall)alerts.push('stalled');
  if(known>=limits.tokens)alerts.push('budget');
  if(events.length>=limits.rounds)alerts.push('rounds');
  if(events.length>=2&&events.at(-1).error&&events.at(-1).error===events.at(-2).error)alerts.push('repeat');
  return {tokens:missing?null:known,alerts,stop:alerts.some(a=>a!=='deadline')};
}

// Re-evaluate a single slot only after a completed checkpoint, never during a write.
export function checkpoint(queue){
  const rank=['urgent','high','normal','low'];
  const next=queue.filter(item=>!['cancelled','done','blocked'].includes(item.state));
  for(const item of next)assert(rank.includes(item.priority));
  next.sort((a,b)=>rank.indexOf(a.priority)-rank.indexOf(b.priority));
  for(const x of next)x.state=x===next[0]?'running':x.state==='running'?'paused':x.state;
  return next[0];
}

export function weekly(records,asOf,template){
  const end=Date.parse(asOf+'T00:00:00Z');
  const start=end-((new Date(end).getUTCDay()+6)%7)*86400000;
  const inWeek=records.filter(x=>{
    const t=Date.parse(x.date+'T00:00:00Z');
    return t>=start&&t<=end&&x.readable;
  });
  const byKind=kind=>inWeek.filter(x=>x.kind===kind);
  const dates=byKind('release');
  const pending=[...new Set(dates.map(x=>x.value))].length>1;
  const parts={plan:byKind('plan'),result:byKind('result'),release:pending?[]:dates};
  const included=template.flatMap(k=>parts[k]);
  const body=template.flatMap(k=>parts[k].map(x=>x.value)).join('\n\n');
  const evidence=included.map(x=>'- '+x.id+' '+x.date+' '+x.value).join('\n');
  const questions=[...(pending?['上线日期冲突。'+dates.map(x=>x.id+' '+x.value).join('，')]:[]),
    ...records.filter(x=>!x.readable&&Date.parse(x.date)>=start&&Date.parse(x.date)<=end).map(x=>'请补充 '+x.id)];
  return {body,evidence,questions:questions.join('\n')};
}

// Fixture capability boundary. The caller owns the operation table. Task data cannot add tools.
export function toolsForProject(project,handlers){
  assert(project);
  const allowed=new Map([['read',handlers.read],['draft',handlers.draft]]);
  return request=>{
    assert.equal(request.project,project,'wrong project');
    const action=allowed.get(request.action);
    assert.equal(typeof action,'function','operation not allowed');
    return action(request.data);
  };
}

// The test vocabulary is deliberately small. Free text outside it never starts work.
export function intake({project,instruction,origin,source,requestId}){
  if(origin!=='explicit'||!instruction?.trim())return null;
  assert(project&&source&&requestId);
  const formats=new Map([['整理本周周报','Markdown'],['提炼客户案例','Markdown']]);
  if(!formats.has(instruction))return null;
  return {title:instruction,projectId:project,source,format:formats.get(instruction),
    idempotencyKey:createHash('sha256').update(JSON.stringify([project,requestId])).digest('hex')};
}
