// Local contract test. Only callers holding the trusted coordinator identity may open its store.
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {intakeMessage} from '../intake-adapter.mjs';
import {questions} from '../policies.mjs';

const nonempty = s=>typeof s==='string' && s.trim().length>0;
const id = s=>nonempty(s) && /^[\p{L}\p{N}_:.-]{1,160}$/u.test(s);
const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const controls = new Map([
  ['暂停任务',{action:'pause'}],['继续任务',{action:'resume'}],['取消任务',{action:'cancel'}],
  ['重跑任务',{action:'rerun'}],['别再展示成本数据',{action:'restrict',constraint:'omitCost'}],
  ['停用周报周期',{action:'schedule',schedule:null}],
]);
const queries = new Map([
  ['各项目怎么样了','all'],['谁在等我','waiting'],['哪些没有新进展','stale'],['查进度','project'],
]);

export function parseCommand(request){
  if(request?.source!=='codex'||request.origin!=='explicit'||!nonempty(request.instruction))return null;
  const {project,requestId,target,revision}=request;
  const instruction=request.instruction.trim().replace(/^请[ \t　]*/u,'').replace(/[。！.!？?]$/u,'').trim();
  const filter=queries.get(instruction);
  if(filter)return filter==='project'&&!id(project)?null:{action:'query',filter,project:filter==='project'?project:null};
  if(!id(project)||!id(requestId)||/[?？]$/u.test(request.instruction.trim()))return null;
  const base={project,requestId,idempotencyKey:digest([project,requestId])};
  if(target===undefined){
    const legacy=intakeMessage(request);
    let kind=legacy?(legacy.title==='整理本周周报'?'weekly':'case'):null;
    if(instruction==='开展内部调研')kind='research';
    if(instruction==='把这件事交给 Co-Worker'){
      if(!id(request.contextRef))return null;
      return {...base,action:'dispatch',kind:'investigation',contextRef:request.contextRef};
    }
    return kind?{...base,action:'dispatch',kind}:null;
  }
  if(!id(target)||!Number.isSafeInteger(revision)||revision<0)return null;
  const scoped={...base,target,revision};
  const operation=controls.get(instruction);
  if(operation)return {...scoped,...operation};
  const priority=/^优先级调为(紧急|高|普通|低)$/u.exec(instruction);
  if(priority)return {...scoped,action:'priority',priority:{紧急:'urgent',高:'high',普通:'normal',低:'low'}[priority[1]]};
  const template=/^周报模板改为(风险优先|收益优先)$/u.exec(instruction);
  if(template)return {...scoped,action:'template',template:template[1]};
  const weekday=/^每周([一二三四五六日])上午([1-9]|1[01])点整理周报（上海时间）$/u.exec(instruction);
  if(weekday)return {...scoped,action:'schedule',schedule:{timezone:'Asia/Shanghai',
    cron:'0 '+weekday[2]+' * * '+'日一二三四五六'.indexOf(weekday[1])}};
  return null;
}

// Format only authenticated, already-filtered observations. Never fetch URLs or read file paths.
export function summarize(rows,{now=Date.now(),staleMs=15*60000}={}){
  const timestamp = s=>nonempty(s)&&Number.isFinite(Date.parse(s))?s:null;
  const string = s=>nonempty(s)?s:null;
  const count = n=>Number.isSafeInteger(n)&&n>=0;
  return rows.map(row=>{
    const updatedAt=timestamp(row.updatedAt),lastEventAt=timestamp(row.lastEventAt);
    const evidence=string(row.evidence),artifact=string(row.artifact),runId=string(row.runId);
    const usage=count(row.usage?.input)&&count(row.usage?.output)?
      {input:row.usage.input,output:row.usage.output}:null;
    const alerts=[];
    if(!updatedAt||!string(row.issue)||!string(row.project)||!string(row.status))alerts.push('missing-record');
    if(!lastEventAt||!(evidence||runId))alerts.push('unknown-progress');
    if(row.status==='done'&&(!artifact||row.artifactVerified!==true))alerts.push('unverified-output');
    if([lastEventAt,updatedAt].some(t=>t&&Date.parse(t)>now))alerts.push('clock-skew');
    if(['in_progress','running'].includes(row.status)&&lastEventAt&&now-Date.parse(lastEventAt)>staleMs)alerts.push('stale');
    return {project:string(row.project),issue:string(row.issue),reportedStatus:string(row.status),
      status:alerts.length?'unknown':row.status,updatedAt,lastEventAt,runId,artifact,evidence,usage,alerts,
      pending:string(row.pending),next:string(row.next),blockedBy:string(row.blockedBy)};
  });
}

function plan(task){
  const {version,revision,branches,questions:all,answers}=task;
  const questions=all.filter(q=>!Object.hasOwn(answers,q.id));
  const onHold=all.filter(q=>q.holdOptions.includes(answers[q.id]));
  const waiting=branches.filter(b=>questions.some(q=>q.branches.includes(b))||onHold.some(q=>q.branches.includes(b)));
  const ready=task.state==='active'?branches.filter(b=>!waiting.includes(b)):[];
  return {version,revision,questions,onHold,answers,ready,waiting,state:task.state};
}

function applyControl(task,c){
  assert.equal(task.project,c.project,'wrong project');
  assert.equal(task.revision,c.revision,'stale revision');
  assert.notEqual(task.state,'cancelled','cancelled');
  switch(c.action){
    case 'pause':assert.equal(task.state,'active');task.state='paused';break;
    case 'resume':assert.equal(task.state,'paused');task.state='active';break;
    case 'cancel':task.state='cancelled';task.schedule=null;break;
    case 'priority':task.priority=c.priority;break;
    case 'restrict':task.omitCost=true;task.answers={};break;
    case 'schedule':
      assert.equal(task.kind,'weekly');task.schedule=c.schedule;break;
    case 'template':
      assert.equal(task.kind,'weekly');task.template=c.template;task.answers={};break;
    case 'rerun':
      assert.equal(task.state,'paused','pause before rerun');
      task.attempt++;task.answers={};task.state='active';break;
    default:throw Error('unsupported action');
  }
  task.revision++;
}

// One local coordinator owns the ledger. The remote dispatcher also uses the stable key.
export function openCoordinator(dbPath,projects){
  assert(Array.isArray(projects)&&projects.length>0&&projects.every(id));
  const allowed=new Set(projects);
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS tasks (key TEXT PRIMARY KEY, body TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS commands (key TEXT PRIMARY KEY, body TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, task TEXT NOT NULL, body TEXT NOT NULL);');
  function load(key){
    const row=db.prepare('SELECT body FROM tasks WHERE key=?').get(key);
    assert(row,'unknown task');
    const task=JSON.parse(row.body);
    assert(allowed.has(task.project),'unbound project');
    return task;
  }
  function change(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result}
    catch(error){db.exec('ROLLBACK');throw error}
  }
  function save(task,action){
    db.prepare('INSERT OR REPLACE INTO tasks VALUES (?,?)').run(task.key,JSON.stringify(task));
    db.prepare('INSERT INTO events(task,body) VALUES (?,?)').run(task.key,JSON.stringify({action,at:new Date(),task}));
  }
  function submit(request){
    const c=parseCommand(request);
    if(!c||c.project&&!allowed.has(c.project))return null;
    if(c.action==='query')return {command:c};
    return change(()=>{
      const {idempotencyKey:key}=c;
      const prior=db.prepare('SELECT body FROM commands WHERE key=?').get(key);
      if(prior){
        assert.deepEqual(JSON.parse(prior.body),c,'request key conflict');
        return {command:c,task:load(c.target??key),duplicate:true};
      }
      const task=c.action==='dispatch'?
        {key,project:c.project,kind:c.kind,contextRef:c.contextRef??null,state:'active',priority:'normal',
          schedule:null,template:null,omitCost:false,attempt:1,version:0,revision:0,questions:[],answers:{},branches:[]}
        :load(c.target);
      if(c.target)applyControl(task,c);
      db.prepare('INSERT INTO commands VALUES (?,?)').run(key,JSON.stringify(c));
      save(task,c);
      return {command:c,task,duplicate:false};
    });
  }
  function stage(key,{version,revision=0,branches,findings}){
    return change(()=>{
      const task=load(key);
      assert.equal(task.state,'active');
      assert.equal(version,task.version+1,'stale version');
      assert.equal(revision,task.revision,'stale revision');
      assert(Array.isArray(branches)&&branches.length&&branches.every(nonempty)&&new Set(branches).size===branches.length);
      const options=new Map();
      for(const f of findings){
        assert(f.project===undefined||f.project===task.project,'wrong project');
        assert(branches.includes(f.branch)&&[f.key,f.source,f.suggestion,f.impact].every(nonempty));
        assert(Array.isArray(f.options)&&f.options.length>1&&f.options.every(nonempty));
        assert.equal(new Set(f.options).size,f.options.length);
        const choices={options:f.options,holdOptions:f.holdOptions??[]};
        assert(Array.isArray(choices.holdOptions)&&choices.holdOptions.every(o=>f.options.includes(o)));
        if(options.has(f.key))assert.deepEqual(options.get(f.key),choices,'conflicting options');
        options.set(f.key,choices);
      }
      const grouped=questions(findings.map(f=>({...f,project:task.project})));
      task.questions=grouped.map(q=>({...q,id:digest([task.key,version,q.key]),...options.get(q.key)}));
      if(task.version>0)task.revision++;
      task.version=version;
      task.branches=branches;
      task.answers={};
      save(task,'stage');
      return plan(task);
    });
  }
  function answer(key,{version,revision,answers}){
    return change(()=>{
      const task=load(key);
      assert.notEqual(task.state,'cancelled');
      assert.equal(version,task.version,'stale version');
      assert.equal(revision,task.revision,'stale revision');
      assert(answers&&Object.getPrototypeOf(answers)===Object.prototype&&Object.keys(answers).length);
      for(const [questionId,value] of Object.entries(answers)){
        const q=task.questions.find(q=>q.id===questionId);
        assert(q?.options.includes(value)&&!Object.hasOwn(task.answers,questionId),'invalid answer');
      }
      task.answers={...task.answers,...answers};task.revision++;
      save(task,'answer');
      return plan(task);
    });
  }
  function query(request,rows,options){
    const c=parseCommand(request);
    assert(c?.action==='query','read only');
    const visible=rows.filter(r=>allowed.has(r.project)&&(!c.project||c.project===r.project));
    return summarize(visible,options).filter(r=>{
      if(c.filter==='waiting')return !!r.pending||r.reportedStatus==='in_review';
      if(c.filter==='stale')return r.alerts.some(x=>['unknown-progress','stale','unverified-output'].includes(x));
      return true;
    });
  }
  return {submit,stage,answer,query,view:load,plan:key=>plan(load(key)),close:()=>db.close()};
}
