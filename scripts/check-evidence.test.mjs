// Only substitute the selected archived record in memory, never write the fixtures.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {checkEvidence} from './check-evidence.mjs';

const original=path=>readFileSync(new URL('../docs/evidence/'+path,import.meta.url));
const quiet=()=>{};

test('原始存档一致，仍有未通过的首版验收项',()=>{
  assert.equal(checkEvidence(original,quiet),false);
});

function reject(label,file,mutate,reason){
  test(label,()=>{
    const read=path=>{
      const bytes=original(path);
      if(path!==file)return bytes;
      if(file.endsWith('.md'))return Buffer.from(mutate(bytes.toString()));
      const data=JSON.parse(bytes);
      mutate(data);
      return Buffer.from(JSON.stringify(data));
    };
    assert.throws(()=>checkEvidence(read,quiet),{code:'ERR_ASSERTION',message:reason});
  });
}

const review='platform/review.json',recovery='platform/recovery.json',streams='platform/streams.json';
reject('不能删空复核回执',review,a=>a.splice(0),/review cases/);
reject('不得多出第四轮返工',review,a=>{a[1]['author-4']=a[1]['author-3']},/review rounds/);
reject('不能删掉三稿指纹',recovery,r=>{
  delete r.modelFiles['weekly-v3.md'];
  delete r.modelFiles['case-v3.md'];
},/model file set/);
reject('重复通过编号不能凑齐八项','review/model-v3.md',
  s=>s.replace('| W-B |','| W-A |'),/review items v3/);
reject('二稿退回不得改为通过','review/model-v2.md',
  s=>s.replace('| W-A | 未过 |','| W-A | 通过 |'),/review items v2/);
reject('读状态时出现暂停',streams,s=>{s.normal.queries[1].rows[0].status='paused'},/query status/);
reject('建单执行人与实际执行人不符',streams,s=>{
  s.normal.weekly.job.agent=s.normal.case.job.agent;
},/execution actor/);
reject('查询执行人错配',streams,s=>{
  s.normal.queries[2].rows[0].assignee=s.normal.case.job.agent;
},/query actor/);
reject('查询指向另一项目',streams,s=>{
  s.normal.queries[2].rows[0].project=s.normal.case.job.project;
},/query project/);
reject('改稿指向另一项目',streams,s=>{
  s.normal.revised.rows[0].project=s.normal.case.job.project;
},/revision project/);
reject('紧急任务顺序反转','runtime/summary.json',s=>s.cases.priority.order.reverse(),/priority order/);
reject('取消后自行重启','runtime/retest/summary.json',s=>{s.cases.cancel.postCancelStarts=10},/cancel starts/);
reject('手动恢复后未完成','runtime/summary.json',s=>{s.cases.manual.afterResume='waiting'},/manual resume/);
reject('续跑关联无关运行',recovery,r=>{r.retryEvents[0].runId='unrelated-id'},/retry run IDs/);
reject('等量错误请求不能充作本机生成',recovery,r=>r.localRequests.fill('internal error'),/local generation log/);
reject('请求数量正确但时段错误',recovery,r=>{r.localRequests[0]=r.localRequests.at(-1)},/local generation time/);

reject('两期不得复用上期工单','platform/periods.json',
  a=>{a.ticks[1].issue=a.ticks[0].issue},/duplicate tick issue/);
reject('到点调度不能被同一分钟的第二次启动替代','platform/periods.json',
  a=>{a.ticks[1].createdAt=a.ticks[0].createdAt},/schedule time/);
reject('周期复测后不能放行客户稿','platform/final-state.json',
  a=>{a.rows.find(r=>r.issue==='COW-9').status='done'},/old task COW-9/);
