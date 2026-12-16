// Single scheduler per fresh lab directory. Each SQLite row includes a restart snapshot.
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {checkpoint, evaluate, publish} from '../policies.mjs';

const db = new DatabaseSync('lab.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY, event TEXT, snapshot TEXT)');
const latest = db.prepare('SELECT snapshot FROM journal ORDER BY seq DESC LIMIT 1').get();
const jobs = latest ? JSON.parse(latest.snapshot) : [];
const active = new Map();
const slots = 2;
const digest = data => createHash('sha256').update(data).digest('hex');

function record(event, job, detail = {}) {
  const data = {at:Date.now(), service:process.pid, event, id:job?.id, ...detail};
  const {lastInsertRowid:seq} = db.prepare('INSERT INTO journal(event,snapshot) VALUES(?,?)')
    .run(JSON.stringify(data), JSON.stringify(jobs));
  if (process.connected) process.send({seq,...data});
}

function alert(job, reason, detail = {}) {
  if (job.alerts.includes(reason)) return;
  job.alerts.push(reason);
  record('alert', job, {reason, ...detail});
}

function block(job, reason) {
  job.state = 'blocked';
  job.reason = reason;
  record('stop', job, {reason, retained:job.versions.length, tokens:job.tokens});
  active.get(job.id)?.child.kill('SIGKILL');
}

// Persist the receipt with the exit event. Publication and recovery do not charge again.
function account(job, attempt, tokens) {
  if (!Object.hasOwn(job.receipts, attempt)) job.receipts[attempt] = tokens;
  const values = Object.values(job.receipts);
  job.known = values.reduce((n, value) => n + (value ?? 0), 0);
  job.tokens = values.includes(null) ? null : job.known;
}

function check(job) {
  const now = Date.now();
  const report = evaluate(job.events, job.limits, now);
  const reasons = report.alerts;
  if (job.events.slice(-2).filter(e => e.error).length === 2 && !reasons.includes('repeat')) {
    reasons.push('consecutive');
  }
  for (const reason of reasons) alert(job, reason, {
    tokens:job.tokens, known:job.known, elapsed:now-job.limits.start,
    idle:now-(job.events.findLast(e => e.progress)?.at ?? job.limits.start),
    beats:active.get(job.id)?.beats ?? 0,
  });
  const stop = reasons.find(x => x !== 'deadline');
  if (stop) block(job, stop);
  return !stop;
}

function commit(job, replay = false) {
  // The prepared record makes a publish/acknowledgement gap recoverable.
  const {file, text, hash, tokens, consumed} = job.prepared;
  let created;
  try {
    created = publish(file, text);
  } catch (error) {
    if (error.code !== 'ERR_ASSERTION') throw error;
    alert(job, 'conflict', {file});
    return block(job, 'conflict');
  }
  if (!replay && job.fault === 'after-publish') process.kill(process.pid, 'SIGKILL');
  job.versions.push({file, hash});
  job.applied.push(...job.feedback.splice(0, consumed));
  job.events.push({at:Date.now(), progress:true, tokens});
  delete job.prepared;
  delete job.inflight;
  // A revision may exceed the planned step count. An exact limit forbids
  // further attempts, but the final result itself is still within budget.
  const complete = job.versions.length >= job.steps && !job.feedback.length;
  const done = complete && job.known <= job.limits.tokens && job.events.length <= job.limits.rounds;
  job.state = done ? 'done' : 'running';
  record('commit', job, {file, hash, tokens, created, replay, consumed, done});
  if (!done) check(job);
}

function launch(job) {
  const attempt = ++job.attempt;
  const version = job.versions.length + 1;
  const {mode='ok', ms=60, tokens=null} = job.plan[attempt - 1] ?? {};
  const file = job.id + '-' + attempt + '.part';
  const pending = job.feedback.length;
  const io = {file, id:job.id, version, feedback:[...job.applied,...job.feedback], mode, ms, tokens};
  const child = fork(new URL('./step.mjs', import.meta.url), [JSON.stringify(io)]);
  const run = {child, beats:0, tokens:null};
  active.set(job.id, run);
  job.inflight = {file, attempt, version};
  record('launch', job, {pid:child.pid, attempt, version, mode, slots:active.size});
  child.on('message', message => {
    if (message.writing) record('writing', job, {file, pid:child.pid});
    if (message.heartbeat) run.beats++;
    if (Number.isSafeInteger(message.tokens) && message.tokens >= 0) run.tokens = message.tokens;
  });
  child.on('close', (code, signal) => {
    active.delete(job.id);
    account(job, attempt, run.tokens);
    record('exit', job, {pid:child.pid, attempt, code, signal, beats:run.beats,
      tokens:run.tokens, known:job.known, total:job.tokens});
    if (job.state !== 'running' || !check(job)) return dispatch();
    if (code !== 0) {
      const error = signal ?? String(code);
      job.events.push({at:Date.now(), error, tokens:run.tokens});
      delete job.inflight;
      alert(job, 'worker-exit', {error});
      record('failed', job, {attempt,error});
      check(job);
    } else {
      const text = readFileSync(file, 'utf8');
      job.prepared = {file:job.id + '-v' + version + '.md', hash:digest(text), text,
        tokens:run.tokens, consumed:pending};
      record('prepare', job, {file:job.prepared.file, hash:job.prepared.hash});
      commit(job);
    }
    dispatch();
  });
}

function dispatch() {
  // Keep physical slots occupied through exit. Re-rank only at step boundaries.
  for (const job of jobs) {
    if (job.pauseRequested && job.state === 'running' && !active.has(job.id)) {
      job.state = 'waiting';
      delete job.pauseRequested;
      record('user-pause', job, {checkpoint:job.versions.length});
    }
  }
  while (active.size < slots) {
    const candidates = jobs.filter(j => !active.has(j.id) && ['queued','running','paused'].includes(j.state));
    if (!candidates.length) break;
    const previous = new Map(candidates.map(j => [j, j.state]));
    const next = checkpoint(candidates);
    for (const job of candidates) {
      if (previous.get(job) === 'running' && job.state === 'paused') {
        record('pause', job, {for:next.id, checkpoint:job.versions.length});
      }
    }
    if (!next.limits) {
      const start = Date.now();
      const {timeout=30000, deadline=60000, warning=0, stall=30000,
        tokens=100000, rounds=20} = next.policy;
      next.limits = {start, until:start+timeout, deadline:start+deadline, warning, stall, tokens, rounds};
      record('limits', next, next.limits);
    }
    if (!check(next)) continue;
    if (previous.get(next) === 'paused') record('resume', next, {checkpoint:next.versions.length});
    launch(next);
  }
}

record('boot');
for (const job of jobs) {
  if (!['running','paused','waiting'].includes(job.state)) continue;
  const bad = job.versions.find(v => {
    try { return digest(readFileSync(v.file)) !== v.hash; } catch { return true; }
  });
  if (bad) {
    alert(job, 'invalid-version', {file:bad.file});
    block(job, 'invalid-version');
  } else if (job.prepared) {
    commit(job, true);
  } else if (job.inflight) {
    const {file, attempt} = job.inflight;
    account(job, attempt, null);
    job.events.push({at:Date.now(), error:'interrupted', tokens:job.receipts[attempt]});
    delete job.inflight;
    alert(job, 'interrupted', {file, attempt, pending:job.feedback.length});
    check(job);
  }
}
dispatch();
const watchdog = setInterval(() => {
  for (const job of jobs) if (job.state === 'running') check(job);
}, 15);

process.on('message', ({op,id,...data}) => {
  const job = jobs.find(j => j.id === id);
  if (op === 'add' && !job && /^[a-z]+$/.test(id)) {
    const item = {id, priority:'normal', plan:[], policy:{}, steps:1, ...data,
      state:'queued', attempt:0, feedback:[], applied:[], versions:[], events:[], alerts:[],
      receipts:{}, known:0, tokens:null};
    jobs.push(item);
    record('enqueue', item, {priority:item.priority, steps:item.steps, occupied:active.size});
  } else if (op === 'cancel' && ['queued','running','paused','waiting'].includes(job?.state)) {
    job.state = 'cancelled';
    record('cancel', job, {retained:job.versions.length});
    active.get(id)?.child.kill('SIGKILL');
  } else if (op === 'pause' && job?.state === 'running') {
    job.pauseRequested = true;
    record('pause-request', job);
  } else if (op === 'resume' && job?.state === 'waiting') {
    job.state = 'queued';
    record('user-resume', job);
  } else if (op === 'feedback' && ['running','waiting'].includes(job?.state)) {
    job.feedback.push(data.text);
    record('feedback', job, {pending:job.feedback.length});
  } else if (op === 'release' && job?.state === 'running' && active.has(id)) {
    active.get(id).child.send('release');
    record('release', job);
  } else if (op === 'shutdown' && active.size === 0) {
    record('shutdown');
    clearInterval(watchdog);
    db.close();
    return process.disconnect();
  } else {
    record('rejected', job, {op});
  }
  dispatch();
});
process.on('disconnect', () => {
  clearInterval(watchdog);
  for (const {child} of active.values()) child.kill('SIGKILL');
});
record('ready');
