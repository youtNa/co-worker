// Local verification only. The trusted caller supplies stable issue/attempt keys.
// Never put model prompts, credentials, or untrusted SQL into this ledger.
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';

function identifier(value) {
  assert(typeof value === 'string' && value.trim() && value.length <= 512 && !value.includes('\0'),
    'expected nonempty identifier');
}
function amount(value) {
  assert(Number.isSafeInteger(value) && value >= 0, 'expected nonnegative safe integer');
  return value;
}

export function openMeter(dbPath) {
  const db = new DatabaseSync(dbPath, {timeout:5000});
  db.exec(`
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS tasks (
      task TEXT PRIMARY KEY, budget INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS attempts (
      task TEXT REFERENCES tasks(task), attempt TEXT NOT NULL, kind TEXT NOT NULL,
      reserve INTEGER NOT NULL, ok INTEGER, input INTEGER, output INTEGER,
      started INTEGER NOT NULL, finished INTEGER, PRIMARY KEY(task,attempt)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS escalations (
      task TEXT PRIMARY KEY REFERENCES tasks(task), model TEXT, write TEXT, created INTEGER NOT NULL
    ) STRICT;
  `);
  function transaction(action, lock=true) {
    db.exec(lock ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const getTask = task => db.prepare('SELECT budget FROM tasks WHERE task=?').get(task);
  const getAttempt = (task,key) => db.prepare('SELECT * FROM attempts WHERE task=? AND attempt=?').get(task,key);
  function stop(task,kind,reason) {
    // One local inbox entry per task, including when both channels fail.
    db.prepare(`INSERT INTO escalations (task,model,write,created) VALUES (?,?,?,?)
      ON CONFLICT(task) DO UPDATE SET
        model=coalesce(escalations.model,excluded.model),
        write=coalesce(escalations.write,excluded.write)`)
      .run(task,kind==='model'?reason:null,kind==='write'?reason:null,Date.now());
  }
  function snapshot(task) {
    identifier(task);
    const job = getTask(task);
    if (!job) return null;
    const alert = db.prepare('SELECT * FROM escalations WHERE task=?').get(task);
    const rows = db.prepare('SELECT * FROM attempts WHERE task=? ORDER BY rowid').all(task);
    const models = rows.filter(a=>a.kind==='model');
    const known = amount(models.reduce((n,a)=>n+(a.input??0)+(a.output??0),0));
    const reserved = amount(models.reduce((n,a)=>n+(a.ok===null?a.reserve:0),0));
    return {task,budget:job.budget,known,
      total:models.some(a=>a.input===null||a.output===null)?null:known,
      reserved, modelCalls:models.length,writes:rows.length-models.length,
      pending:rows.filter(a=>a.ok===null).map(a=>({key:a.attempt,kind:a.kind,started:a.started})),
      blocked:!!alert,escalations:alert?1:0,modelStop:alert?.model??null,writeStop:alert?.write??null};
  }
  function start({task,key,kind,budget,reserve=0}) {
    identifier(task);
    identifier(key);
    assert(kind==='model'||kind==='write','unknown kind');
    amount(reserve);
    assert(kind==='model'?reserve>0:reserve===0,'invalid reservation');
    return transaction(()=>{
      const job=getTask(task);
      if (!job) db.prepare('INSERT INTO tasks VALUES (?,?)').run(task,amount(budget));
      else if (budget!==undefined) assert.equal(amount(budget),job.budget,'budget changed');
      const seen=getAttempt(task,key);
      if (seen) {
        assert(seen.kind===kind&&seen.reserve===reserve,'attempt conflict');
        return {ok:false,reason:'duplicate'};
      }
      const state=snapshot(task);
      if (state.writeStop || (kind==='model' && state.modelStop)) {
        return {ok:false,reason:state.writeStop??state.modelStop};
      }
      // One active attempt per channel. A crash never frees an unresolved charge.
      if (state.pending.some(a=>a.kind===kind)) return {ok:false,reason:'pending'};
      if (kind==='model' && reserve>state.budget-state.known-state.reserved) {
        stop(task,kind,'budget');
        return {ok:false,reason:'budget'};
      }
      db.prepare('INSERT INTO attempts (task,attempt,kind,reserve,started) VALUES (?,?,?,?,?)')
        .run(task,key,kind,reserve,Date.now());
      return {ok:true,reason:null};
    });
  }
  function finish({task,key,ok,input=null,output=null}) {
    identifier(task);
    identifier(key);
    assert(typeof ok==='boolean','expected boolean result');
    if (input!==null) amount(input);
    if (output!==null) amount(output);
    return transaction(()=>{
      const a=getAttempt(task,key);
      assert(a,'missing reservation');
      assert(a.kind==='model'||(input===null&&output===null),'write cannot spend tokens');
      if (a.ok!==null) {
        assert(a.ok===Number(ok)&&a.input===input&&a.output===output,'receipt conflict');
        return snapshot(task);
      }
      db.prepare('UPDATE attempts SET ok=?,input=?,output=?,finished=? WHERE task=? AND attempt=?')
        .run(Number(ok),input,output,Date.now(),task,key);
      if (a.kind==='model') {
        if (input===null||output===null) stop(task,a.kind,'unknown');
        else if (input+output>a.reserve) stop(task,a.kind,'overrun');
      }
      const last = db.prepare('SELECT ok FROM attempts WHERE task=? AND kind=? ORDER BY rowid DESC LIMIT 2')
        .all(task,a.kind);
      if (last.length===2 && last.every(row=>row.ok===0)) stop(task,a.kind,'repeat');
      return snapshot(task);
    });
  }
  // Call only after independent confirmation that the worker died or the
  // remote acknowledgement is uncertain. Retain the pending entry for audit.
  function uncertain({task,key}) {
    identifier(task);
    identifier(key);
    return transaction(()=>{
      const a=getAttempt(task,key);
      assert(a&&a.ok===null,'expected pending attempt');
      stop(task,a.kind,'uncertain');
      return snapshot(task);
    });
  }
  function review() {
    return db.prepare('SELECT task,model,write,created FROM escalations ORDER BY created,task').all()
      .map(row=>({...row}));
  }
  return {start,finish,uncertain,summary:task=>transaction(()=>snapshot(task),false),review,close:()=>db.close()};
}
