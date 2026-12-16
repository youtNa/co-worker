// Use detail records only. A queue label is not proof of a review decision.
export function pendingReason(issue,owner,meter){
  if(issue.status==='blocked'){
    return meter?.task===issue.id&&meter.modelStop==='budget'?'预算待复核':'阻塞原因待核实';
  }
  if(!owner||issue.assigneeUserId!==owner||issue.status!=='in_review')return null;
  const state=issue.executionState;
  if(state?.currentStageType==='approval')return '客户稿待终审';
  const cap=issue.executionPolicy?.maxReviewRounds;
  if(state?.currentStageType==='review'&&Number.isInteger(cap)&&cap>0&&
     Number.isInteger(state.changesRequestedCount)&&state.changesRequestedCount>=cap)return '返工超限待处理';
  return '审核原因待核实';
}
