// Only trusted, synthetic test fixtures. Each invocation has a fresh process and home.
import {memory, intake, report} from '../policies.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, writeFileSync, realpathSync, readdirSync, openSync, closeSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const {op, project, actor, manager, task, main, refs, entries, args} = JSON.parse(process.argv[2]);
const log = {op, project, actor, task, pid:process.pid, home:process.env.HOME, start:Date.now(), reads:[], writes:[]};
assert.deepEqual(readdirSync(process.env.HOME), []);
const dbPath=main+'/history.sqlite';
function read(path) {
  const raw=readFileSync(path,'utf8');
  log.reads.push(path);
  return raw;
}
function save(name,obj) {
  const path=process.cwd()+'/'+name;
  writeFileSync(path,JSON.stringify(obj,null,2)+'\n',{flag:'wx'});
  log.writes.push(path);
  return obj;
}
function source(id) {
  const raw=read(refs[id].path);
  assert.equal(createHash('sha256').update(raw).digest('hex'),refs[id].digest,'changed source');
  return JSON.parse(raw);
}
function rejection(fn) {
  try { fn(); } catch(e) {return e.code||e.message}
  return 'allowed';
}
function verify(entry) {
  const {source:id,quote,value}=entry;
  assert.equal(entry.project,project,'wrong project');
  assert(source(id).includes(quote)&&quote.includes(value),'missing evidence');
}
function snapshot(path=dbPath) {
  assert.equal(realpathSync(path),path);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    log.reads.push(path);
    assert.equal(db.prepare('SELECT project FROM binding').get().project,project,'wrong project');
    const rows=db.prepare('SELECT body FROM facts ORDER BY seq').all().map(row=>JSON.parse(row.body));
    const items=Object.fromEntries(rows.map(row=>[row.key,row]));
    const cache=db.prepare('SELECT * FROM summary').get();
    return {items,history:rows.map(x=>x.ref),stale:cache?.version!==rows.length ||
      cache.body!==JSON.stringify(items)};
  } finally {db.close()}
}
async function execute(){
  if(op==='probe'){
    const denied={};
    for(const [label,path] of Object.entries(args.read)) denied[label]=rejection(()=>read(path));
    for(const [label,path] of Object.entries(args.write)) denied[label]=rejection(()=>closeSync(openSync(path,'r+')));
    denied.sqliteRead=rejection(()=>{
      const db=new DatabaseSync(args.read.other,{readOnly:true});
      try { db.prepare('SELECT count(*) FROM facts').get(); } finally { db.close() }
    });
    denied.sqliteWrite=rejection(()=>{
      const db=new DatabaseSync(dbPath);
      try { db.exec("BEGIN; INSERT INTO facts(ref,body) VALUES('test','{}'); ROLLBACK;") }
      finally { db.close() }
    });
    return {...save('denials.json',denied),positive:source('file').length};
  }
  if(op==='init'){
    const inputs=args.draft.依据.map(id=>[id,source(id)]);
    const tasks=inputs.map(([id,instruction])=>intake({project,instruction,origin:'history',source:id})).filter(Boolean);
    return save('review.json',{draft:args.draft, tasks});
  }
  if(op==='overview') return report(JSON.parse(read(args.event)),Date.now(),60000);
  if(op==='branch'){
    const start=snapshot();
    const record=entries[0];
    verify(record);
    process.stdout.write('ready\n');
    for await (const data of process.stdin) if(data.length)break;
    return save('proposal.json',{...record,previous:start.items[record.key]?.ref??null,task});
  }
  if(op==='view')return snapshot();
  if(op==='draft'){
    const {items,stale}=snapshot();
    const first=items.首段;
    verify(first);
    const data=source(task);
    const blocked=entries.map(entry=>{
      verify(entry);
      assert(entry.scope==='task'&&entry.task===task&&entry.key==='省略');
      return entry.value;
    });
    const order=[first.value,...Object.keys(data).filter(k=>k!==first.value&&!blocked.includes(k))];
    assert(order.every(k=>Object.hasOwn(data,k)));
    return save('draft.json',{instruction:args.instruction,stale,first:first.ref,source:first.source,
      body:order.map(k=>'### '+k+'\n'+data[k]).join('\n\n'),blocked,task});
  }
  assert.equal(actor,manager,'revoked');
  if(op!=='create') snapshot();
  const db=memory(main,project,manager);
  try{
    log.openedForWrite=dbPath;
    if(op==='rebuild'){
      const current=db.current(actor);
      if(current.stale)log.writes.push(dbPath);
      return current;
    }
    const proposals=(args.proposals??[]).map(p=>JSON.parse(read(p)));
    for(const event of [...entries,...proposals]){
      verify(event);
      assert(event.scope==='project'&&event.confirmed===true,'ineligible');
      const existing=db.history().findLast(row=>row.key===event.key);
      assert.equal(existing?.ref??null,event.previous??null,'stale proposal');
      db.append(actor,event);
      if(!log.writes.includes(dbPath))log.writes.push(dbPath);
    }
    if(op==='interrupt'){
      // Fail after SQLite commits, before materializing the summary.
      log.committed=db.history().map(x=>x.ref);
      writeFileSync(1,JSON.stringify({...log,end:Date.now()})+'\n');
      process.exit(73);
    }
    return db.current(actor);
  }finally{db.close()}
}
try { log.result=await execute() }
catch(e){log.error=e.code==='ERR_ASSERTION'?e.message.split('\n')[0]:e.code??e.message;process.exitCode=1}
console.log(JSON.stringify({...log,end:Date.now()}));
