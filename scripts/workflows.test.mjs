import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {memory,questions,evaluate,checkpoint,weekly,report,publish} from './policies.mjs';

const dir=realpathSync(mkdtempSync(tmpdir()+'/coworker-policies-'));
const mod=new URL('./policies.mjs',import.meta.url).href;
const child=code=>['--input-type=module','-e',"import {memory,publish} from '"+mod+"';"+code];
const run=promisify(execFile);
const read=file=>readFileSync(dir+'/'+file,'utf8');
console.log('Synthetic outputs',dir);
for(const name of ['A','B'])mkdirSync(dir+'/'+name);
const event=(key,value,ref)=>({key,value,ref,source:'模拟确认单 '+ref,scope:'project',project:'A',confirmed:true});

test('V2 交接、更正、本次偏好、来源和失效绑定',()=>{
  const a=memory(dir+'/A','A','pm1');
  assert.deepEqual(a.history(),[]);
  const preference=event('开头','收益','A1');
  assert.throws(()=>a.append('writer',preference));
  assert.throws(()=>a.append('pm1',{...preference,confirmed:false}));
  assert.throws(()=>a.append('pm1',{...preference,scope:'task',value:'本期不写成本'}));
  a.append('pm1',preference);a.current('pm1');a.close();
  const next=memory(dir+'/A','A','pm2');
  assert.equal(next.current('writer').items.开头.value,'收益');
  assert.throws(()=>next.append('pm1',event('开头','风险','A2')));
  next.append('pm2',event('开头','风险','A2'));
  assert.equal(next.current('writer').stale,true);
  assert.equal(next.current('pm2').items.开头.ref,'A2');
  assert.equal(next.current('writer').stale,false);
  assert.deepEqual(next.history().map(x=>x.value),['收益','风险']);
  next.close();
  const b=memory(dir+'/B','B','pmB');
  assert.deepEqual(b.current('writer').items,{});
  assert.throws(()=>b.append('pmB',preference));
  b.close();
  assert.throws(()=>memory(dir+'/B','A','pm2'),/wrong project/);
  assert.throws(()=>memory(dir+'/missing','A','pm2'),/ENOENT/);
});

test('V2 两个并行写进程中途退出，按来源恢复摘要',async()=>{
  const events=[event('版本','二期','A3'),event('范围','试点','A4')];
  await Promise.all(events.map(e=>run(process.execPath,child(
    'const db=memory('+JSON.stringify(dir+'/A')+',"A","pm2");db.append("pm2",'+JSON.stringify(e)+');process.exit(0)'))));
  const db=memory(dir+'/A','A','pm2');
  assert.equal(db.current('pm2').stale,true);
  assert.deepEqual(Object.values(db.current('writer').items).map(x=>x.ref).sort(),['A2','A3','A4']);
  assert.throws(()=>db.append('pm2',events[0]),/UNIQUE/);
  assert.equal(db.history().length,4);
  db.close();
});

test('V3 同阶段只提一批问题，部分回答仅解锁相关分支',()=>{
  const findings=[['A','日期','正文','A3'],['A','日期','排期','A4'],['A','成本','附录','A5'],['B','收益','图表','B3']]
    .map(([project,key,branch,source])=>({project,key,branch,source,suggestion:'补充依据',impact:'暂缓'+branch}));
  const batch=questions(findings);
  assert.equal(batch.length,3);
  assert.deepEqual(batch[0].evidence,['A3','A4']);
  const remaining=questions(findings,{[batch[0].id]:'暂不公布日期'});
  const ready=['正文','排期','附录','图表','背景'].filter(b=>!remaining.some(q=>q.branches.includes(b)));
  assert.deepEqual(ready,['正文','排期','背景']);
  for(const branch of ready)publish(dir+'/'+branch+'.md','可继续');
  assert(!existsSync(dir+'/图表.md'));
});

test('V3 两个并行作者争写同一个版本，保留一个且通知另一个',async()=>{
  const path=JSON.stringify(dir+'/draft.md');
  const both=await Promise.allSettled(['稿一','稿二'].map(t=>run(process.execPath,child('publish('+path+',"'+t+'")'))));
  assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
  assert.match(both.find(r=>r.status==='rejected').reason.stderr,/version conflict/);
  assert(['稿一','稿二'].includes(read('draft.md')));
});

test('V5 有冲突时展示本期阻塞，陈旧、缺件、未验明状态单列',()=>{
  const current={id:'A',status:'blocked',summary:'上期完成',lastEvent:10,version:1};
  assert.deepEqual(report(current,100,30),{id:'A',status:'blocked',lastEvent:10,version:1,alerts:[]});
  assert.deepEqual(report({...current,status:'running'},100,30).alerts,['stale']);
  assert.deepEqual(report({...current,status:'done',artifact:dir+'/absent'},100,30).alerts,['missing']);
  assert.deepEqual(report({...current,status:'done',artifact:dir+'/draft.md',expectedDigest:'wrong'},100,30).alerts,['unverified']);
  assert.deepEqual(report({...current,lastEvent:null},100,30).alerts,['unknown']);
});

const limits={start:0,until:100,deadline:80,warning:5,stall:50,tokens:10,rounds:3};
for(const [reason,events,now] of [
  ['budget',[{tokens:4},{tokens:6}],10],['stalled',[{tokens:null}],51],
  ['timeout',[{progress:true,at:98}],101],['repeat',[{error:'E'},{error:'E'}],15],
  ['rounds',[{},{},{}],30],['deadline',[{progress:true,at:70}],76],
]){
  test('V6 阈值 '+reason,()=>{
    const result=evaluate(events,limits,now);
    assert(result.alerts.includes(reason));
    assert.equal(result.stop,reason!=='deadline');
    assert.equal(result.tokens,reason==='budget'?10:null);
    let starts=0;
    if(!result.stop)starts++;
    assert.equal(starts,reason==='deadline'?1:0);
  });
}

test('V6 紧急任务在安全点抢占，随后恢复，取消后不再领取',()=>{
  const low={state:'queued',priority:'low'},urgent={state:'queued',priority:'urgent'};
  const queue=[low];
  assert.equal(checkpoint(queue),low);
  queue.push(urgent);
  assert.equal(low.state,'running');
  publish(dir+'/low-1.md','已完成步骤 1');
  assert.equal(checkpoint(queue),urgent);assert.equal(low.state,'paused');
  publish(dir+'/urgent.md','紧急工作完成');urgent.state='done';
  assert.equal(checkpoint(queue),low);assert.equal(read('low-1.md'),'已完成步骤 1');
  low.state='cancelled';
  assert.equal(checkpoint(queue),undefined);
});

test('V6 子进程在写入期间退出，重试不重复发布，超时进程会终止',()=>{
  publish(dir+'/feedback.md','删除成本');
  const file=dir+'/recovery.md';
  const crash=spawnSync(process.execPath,child('publish('+JSON.stringify(file)+',"未完成",()=>process.exit(73))'));
  assert.equal(crash.status,73);assert(!existsSync(file));
  assert.equal(read('feedback.md'),'删除成本');
  assert.equal(publish(file,'已修订'),true);
  assert.equal(publish(file,'已修订'),false);
  const hang=spawnSync(process.execPath,['-e','setInterval(()=>{},500)'],{timeout:300});
  assert.equal(hang.error.code,'ETIMEDOUT');
  assert.equal(read('recovery.md'),'已修订');
});

test('V7 周报按周期沿用结构，冲突、缺件、审核依据与正文分开',()=>{
  const template=['result','plan','release'];
  const rows=[
    ['old','13','result','上期已上线。'],['A1','14','plan','原计划本周完成生产联调。'],
    ['A2','15','result','联调仅在测试环境通过。'],['A3','15','release','18 日上线。'],
    ['A4','16','release','19 日上线。'],['A5','16','result','试点验收仍在进行。'],
    ['future','17','result','未来结论。']
  ].map(([id,day,kind,value])=>({id,date:'2026-12-'+day,kind,value,readable:id!=='A5'}));
  const before=weekly(rows,'2026-12-16',template);
  assert.match(before.questions,/补充 A5/);
  assert(!before.body.includes('验收'));
  rows.find(x=>x.id==='A5').readable=true;
  const result=weekly(rows,'2026-12-16',template);
  assert.equal(result.body,'联调仅在测试环境通过。\n\n试点验收仍在进行。\n\n原计划本周完成生产联调。');
  assert.match(result.questions,/A3.*A4/);assert(!result.questions.includes('A5'));
  assert.match(result.evidence,/A2.*测试环境/);
  for(const [name,data] of Object.entries(result))publish(dir+'/'+name+'.md',data);
});

test('V0 模拟工具限制，越权动作不会调用后端',async()=>{
  const {toolsForProject}=await import('./policies.mjs');
  const calls=[];
  const fake=data=>calls.push(data);
  const tool=toolsForProject('A',{read:fake,draft:fake,send:fake,publish:fake,upload:fake,approve:fake});
  for(const action of ['send','publish','upload','approve','shell','constructor']){
    assert.throws(()=>tool({project:'A',action,data:'blocked'}),/operation not allowed/);
  }
  assert.throws(()=>tool({project:'B',action:'read'}),/wrong project/);
  tool({project:'A',action:'read',data:'source'});
  tool({project:'A',action:'draft',data:'artifact'});
  assert.deepEqual(calls,['source','artifact']);
});

test('V1 交办与查询区分，初始化不自动接单，重试标识按项目隔离',async()=>{
  const {intake}=await import('./policies.mjs');
  const input={origin:'explicit',project:'A',source:'模拟材料 1',instruction:'整理本周周报',requestId:'001'};
  const task=intake(input);
  assert.equal(task.format,'Markdown');
  assert.equal(intake({...input,origin:'history'}),null);
  assert.equal(intake({...input,instruction:'各项目怎么样了'}),null);
  assert.equal(intake({...input,instruction:'发送周报'}),null);
  assert.equal(intake(input).idempotencyKey,task.idempotencyKey);
  assert.notEqual(intake({...input,project:'B'}).idempotencyKey,task.idempotencyKey);
  assert.notEqual(intake({...input,requestId:'002'}).idempotencyKey,task.idempotencyKey);
});
