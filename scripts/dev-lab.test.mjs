import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateTrial,developmentEvidence} from './dev-lab/check.mjs';
import {pendingReason} from './dev-lab/pending.mjs';

test('开发验证可复核，上一轮产品门槛独立保留',()=>developmentEvidence());
test('详情缺失时不把未知原因报成退回',()=>{
  const issue={status:'in_review',assigneeUserId:'u'};
  assert.equal(pendingReason(issue,'u'),'审核原因待核实');
  assert.equal(pendingReason(issue,'v'),null);
  issue.executionState={currentStageType:'review',changesRequestedCount:2};
  issue.executionPolicy={maxReviewRounds:3};
  assert.equal(pendingReason(issue,'u'),'审核原因待核实');
  issue.executionState.changesRequestedCount++;
  assert.equal(pendingReason(issue,'u'),'返工超限待处理');
  assert.equal(pendingReason({status:'blocked',id:'a'},'u',{task:'b',modelStop:'budget'}),'阻塞原因待核实');
});

const folder='dev-lab/replay/';
function reject(description,change){
  test(description,()=>{
    const records=['report','confirmed','continuity'].map(name=>JSON.parse(
      readFileSync(new URL('../docs/evidence/'+folder+name+'.json',import.meta.url))));
    change(...records);
    assert.throws(()=>validateTrial(...records,folder),{code:'ERR_ASSERTION'});
  });
}
function both(change){return (a,b)=>[a,b].forEach(r=>change(r.projects))}
reject('不接受匿名访问成功',a=>{a.auth.anonymous=200});
reject('不能自行复审',both(p=>{p[0].job.review=p[0].job.pm}));
reject('执行者不得访问对方资料',both(p=>{p[1].records[0].peerStatus=200}));
reject('受限进程无法访问管理端',both(p=>{p[1].records[0].isolation.checks.loopback='allowed'}));
reject('未回答的分支不得放行',a=>a.gate.partial.ready.push('publish'));
reject('不接受进度查询追加评论',a=>a.progress[2].observations[1].comments.push('extra'));
reject('不接受两次模型计量',both(p=>{p[0].meter.modelCalls++}));
reject('不能隐藏预检拦截后的调用',(a,b)=>{for(const r of [a,b])r.limited.meter.modelCalls++});
reject('返工超限不可结单',(a,b)=>{for(const r of [a,b])r.final.observations[1].observation.status='done'});
reject('不可丢失复核版本',both(p=>{p[0].records.at(-1).sha='wrong'}));
reject('不能在重启后丢掉历史',(a,b)=>b.handoff.record.history.pop());
reject('取消后不得重跑',(a,b,c)=>{c.cancelRuns++});
reject('不得重复补跑',(a,b)=>{b.portfolio.occurrences=2});
reject('周期计划必须停用',(a,b,c)=>{c.retired.disabled=[]});
reject('周期任务也必须留给人终审',(a,b,c)=>{c.status='done'});
reject('汇总数量对但原因错也应失败',(a,b)=>{
  b.portfolio.views[1].results.find(r=>r.pending==='客户稿待终审').pending='返工超限待处理';
});
