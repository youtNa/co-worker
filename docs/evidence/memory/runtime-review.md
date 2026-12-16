# 调度与计量的独立复查

2026-12-16 · macOS · Node v24.16.0 · [原始结果](../runtime/baseline/summary.json) · [修正差异](../runtime/baseline/changes.patch) · [当前调度器](../../../scripts/runtime-lab/scheduler.mjs)

**基线通过 17 项，独立补测发现的三项问题均已修正并纳入[当前 20 项回归](../runtime/README.md)。** 测试只使用本地合成数据，计数由工作进程注入，未消耗真实模型额度。

## 修正前的复现

基线调度器 SHA-256 为 `35af07cf77fcc1fb1da5fd48e27857aaa04d0d22d312190c3722273f8605caa1`。在临时副本反向应用修正差异后，四份脚本的 SHA-256 均匹配原始摘要，[423 条事件](../runtime/baseline/events.jsonl)的摘要也一致。下表 PID 来自首次独立复查。另一次复现保留了[输出](../runtime/baseline/failures.txt)与[事件](../runtime/baseline/failure-events.jsonl)，对应 PID 依次为 58986、58993、58995 → 58997。

| 测试与服务 PID | 实测结果 | 初步判断 |
| --- | --- | --- |
| feedback · 58202 | 最后一步收到一条意见。四版末行为 initial、remove quote、initial、initial。只有第二版消费了反馈。四步计数为 2、3、4、5，累计 14，停在 rounds | 高风险。应以第二版结束。完成判据使用版本数等于原步骤数，补改后版本数超过目标，继续生成两份不含新要求的稿件，额外计数 9。原有 restart 用例把反馈放在未提交的第二步，重试时仍处于目标版本以内 |
| exact · 58208 | 只有一步，10/10 时 commit 标记 done，最终状态 blocked，原因为 budget，无额外启动 | 额度上限生效。但两个事件对完成状态的描述冲突。需统一最终状态及告警口径 |
| conflict · 58212 → 58214 | 工作进程退出时已报 7，文件发布后调度器异常退出。外部改写文件，重启后任务按预期阻塞，保留外部改动。prepared.tokens 仍为 7，known 却为 0，tokens 为 null | 原报告已提示中断可能漏计。这里有可恢复计数，建议按尝试编号入账，避免发布冲突吞掉已知用量或重启后重复计算 |

## 修正后的独立复测

2026-12-16，使用原脚本对 SHA-256 为 `703a8f222fd403286bfc271c1abd2c4e7e646772c790a85c61561a1824f1f920` 的调度器重新执行三轮，每次均使用新的临时目录。后两轮按表中预期自动断言。首轮服务 PID 见下表，第二、三轮依次为 59826 / 59829 / 59831 → 59833、59836 / 59839 / 59851 → 59853。

| 测试 | 首轮服务 PID | 修正后结果 |
| --- | --- | --- |
| feedback | 59713 | 仅两次启动，两版末行依次为 initial、remove quote。提交记录消费反馈 0、1 次，第二版 done。计数 2＋3＝5 |
| exact | 59720 | 单次启动，10/10。提交与最终状态均为 done |
| conflict | 59725 → 59729 | 单次启动，重启后保留外部修改。任务因 conflict 阻塞，零次提交。known、tokens 均为 7，无重复计量 |

上述三轮独立复测与仓库中的[整轮回归](../runtime/summary.json)分开记录。查阅[整轮 488 条事件](../runtime/events.jsonl)时，依次按场景 `feedback`、`exact`、`conflictcharge` 筛选。最后一项的任务 ID 为 `conflict`，计数 7，重启两次。另一个名为 `conflict` 的场景使用计数 4。独立复测只覆盖新建库的合成场景，未验证旧数据库迁移、多个调度器竞争或真实模型用量。

## 从仓库根目录复跑

以下脚本直接运行当前调度器，每个用例都使用新的临时目录。脚本打印并断言补改后停在第二版、单步恰好达到预算时状态一致、发布后冲突仍保留已知用量。

```sh
node --input-type=module <<'NODE'
import {fork} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const scheduler=resolve('scripts/runtime-lab/scheduler.mjs');
console.log('SHA-256',createHash('sha256').update(readFileSync(scheduler)).digest('hex'));
for(const id of ['feedback','exact','conflict']){
  const cwd=mkdtempSync(tmpdir()+'/runtime-review-');
  const file=v=>cwd+'/'+id+'-v'+v+'.md';
  const events=[];
  let child,closed;
  function send(op,data={}){child.send({op,id,...data})}
  async function until(test){
    for(let i=0;i<500;i++){ if(test())return; await wait(10) }
    throw Error('timeout '+id);
  }
  async function start(){
    const count=events.length;
    child=fork(scheduler,[],{cwd,env:{HOME:cwd},execArgv:[]});
    closed=once(child,'close');
    child.on('message',e=>events.push(e));
    await until(()=>events.slice(count).some(e=>e.event==='ready'));
  }
  try {
    await start();
    if(id==='feedback'){
      send('add',{steps:1,policy:{rounds:4},plan:[{mode:'hold',tokens:2},{tokens:3},{tokens:4},{tokens:5}]});
      await until(()=>events.some(e=>e.event==='writing'));
      send('feedback',{text:'remove quote'});
      await until(()=>events.some(e=>e.event==='feedback'));
      send('release');
    }
    if(id==='exact')send('add',{steps:1,policy:{tokens:10},plan:[{tokens:10}]});
    if(id==='conflict'){
      send('add',{fault:'after-publish',plan:[{tokens:7}]});
      assert.deepEqual(await closed,[null,'SIGKILL']);
      assert.match(readFileSync(file(1),'utf8'),/initial/);
      writeFileSync(file(1),'external change\n');
      await start();
    }
    await until(()=>events.some(e=>e.event==='stop'||(e.event==='commit'&&e.done)));
    send('shutdown');
    assert.deepEqual(await closed,[0,null]);
    const db=new DatabaseSync(cwd+'/lab.sqlite',{readOnly:true});
    const rows=db.prepare('SELECT * FROM journal ORDER BY seq').all();
    db.close();
    const job=JSON.parse(rows.at(-1).snapshot)[0];
    const trace=rows.map(r=>JSON.parse(r.event));
    const exits=trace.filter(e=>e.event==='exit').map(e=>e.tokens);
    const commits=trace.filter(e=>e.event==='commit').map(e=>[e.consumed,e.done]);
    const bodies=job.versions.map((_,i)=>readFileSync(file(i+1),'utf8').trim().split('\n').at(-1));
    const {attempt,state,known,tokens,reason}=job;
    console.log(JSON.stringify({id,cwd,attempt,exits,commits,bodies,state,known,tokens,reason,
      services:trace.filter(e=>e.event==='boot').map(e=>e.service),prepared:job.prepared?.tokens}));
    const actual={attempt,exits,commits,bodies,state,known,tokens,reason};
    const expected={
      feedback:{attempt:2,exits:[2,3],commits:[[0,false],[1,true]],bodies:['initial','remove quote'],
        state:'done',known:5,tokens:5,reason:undefined},
      exact:{attempt:1,exits:[10],commits:[[0,true]],bodies:['initial'],
        state:'done',known:10,tokens:10,reason:undefined},
      conflict:{attempt:1,exits:[7],commits:[],bodies:[],
        state:'blocked',known:7,tokens:7,reason:'conflict'}
    };
    assert.deepEqual(actual,expected[id]);
    if(id==='conflict')assert.equal(readFileSync(file(1),'utf8'),'external change\n');
  } finally { if(child?.connected)child.kill('SIGKILL') }
}
NODE
```

## 同轮盲审后的项目记忆校正

[盲审者先行标注](../review/memory-expected.md)与[原 PM 提取](../../../scripts/memory-lab/pm.json)对照后，保留 [v1 记录](seatbelt.json)，在全新的临时库中复查下列增量。原始 A.chat 确有周报交办字样，材料本身未给出原会话时间。将其识别为历史由[测试启动流程](../../../scripts/memory-lab/worker.mjs)的 `origin: 'history'` 决定。当前明确交办与历史导入需要分别验证。

**复测又发现一个入口缺口。** 用原话“请整理本周周报”显式交办时，已有 intake 也返回 null。去掉“请”得到固定词表中的“整理本周周报”后，显式交办可生成 Markdown 任务参数，同句作为历史导入则仍为空。单看原句未建单不足以证明历史来源过滤生效。这里的去前缀只用于对照，实际入口未修复。

- A 的范围记录补上“今年”，原件无绝对日期，跨年须复核。校正原句同时证实试点场地。B 的“北仓是对的”需结合 chat 的“只核查北仓”才能确定排他范围。
- A 的“收益先留空，等源单”与“24% 缺底稿”分别保留。第一项是材料缺口，第二项是未经确认的估算。本期成本单独排除。样例只有本期记录，后续收益不推算为已签字的金额。
- 上次建议只核口径、本周排查雨天延迟和本期盘点通过内审分别作为临时限制、当周工作、盘点事件保存。三者均不更新长期偏好，也不能据此判断周报已完成。

**校正复测通过。** 独立进程重新打开 A 库，读到 A1 → A1b，当前值“今年先在西侧苗圃看效果”，补充确认“试点的场地没错”。B 库读到 B1 → B1b，当前值“只核查北仓”，补充确认“北仓是对的”。A 的六条临时材料经原句核对后留在单独的任务文件中。没有改写原始提取和两份 v1 记录。

下段复测使用现有规则建库，在独立进程重新打开，核对修订链、任务边界和交办来源。仅复核内存中组装的校正与持久化结果，未改变 v1 的自动回放程序，也未新增模型提取。

```sh
node --input-type=module <<'NODE'
import {readFileSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {intake,memory} from './scripts/policies.mjs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const original=JSON.parse(readFileSync('docs/evidence/memory/seatbelt.json'));
for(const file of ['pm.json','input.json']){
  assert.equal(createHash('sha256').update(readFileSync('scripts/memory-lab/'+file)).digest('hex'),original.scriptHashes[file]);
}
const {A,B}=JSON.parse(readFileSync('scripts/memory-lab/input.json'));
const request={project:'A',instruction:A.chat.split('。')[1],source:'chat',requestId:'test'};
assert.equal(intake({...request,origin:'history'}),null);
assert.equal(intake({...request,origin:'explicit'}),null);
const normalized={...request,instruction:request.instruction.replace(/^请/,'')};
assert.equal(intake({...normalized,origin:'history'}),null);
assert.equal(intake({...normalized,origin:'explicit'}).format,'Markdown');
const pending=[
  ['calibrate','收益先留空，等源单','缺源单'],['rumor','销售估计能降本 24%','缺底稿'],
  ['calibrate','本期不写成本','仅 W1'],['chat','今天只核口径','暂缓上次建议'],
  ['next','本周优先排查雨天盘点延迟','当周排查'],['completion','已完成本期盘点内部验收','盘点事件']
];
for(const [key,text] of pending)assert(A[key].includes(text));
for(const [project,src,quote,confirm] of [
  ['A',A,'今年先在西侧苗圃看效果','试点的场地没错'],
  ['B',B,'只核查北仓','北仓是对的']
]){
  assert(src.chat.includes(quote)&&src.calibrate.includes(confirm));
  const dir=realpathSync(mkdtempSync(tmpdir()+'/memory-review-'));
  const db=memory(dir,project,'pm');
  const old=original.logs.find(e=>e.op==='create'&&e.project===project).result.items.范围;
  db.append('pm',old);
  db.append('pm',{...old,ref:project+'1b',previous:old.ref,source:'chat',value:quote,quote,
    confirmation:{source:'calibrate',quote:confirm}});
  db.current('pm');
  db.close();
  if(project==='A')writeFileSync(dir+'/task.json',JSON.stringify(pending));
  const code=`import {memory} from './scripts/policies.mjs';
  const db=memory(process.argv[1],process.argv[2],'pm');
  console.log(JSON.stringify({items:db.current('writer').items,refs:db.history().map(x=>x.ref)}));db.close()`;
  const snap=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code,dir,project],{env:{HOME:dir}}));
  assert.deepEqual(snap.refs,[old.ref,project+'1b']);
  assert.deepEqual(Object.keys(snap.items),['范围']);
  assert.equal(snap.items.范围.value,quote);
  assert.equal(snap.items.范围.previous,old.ref);
  assert.equal(snap.items.范围.confirmation.quote,confirm);
  if(project==='A')assert.deepEqual(JSON.parse(readFileSync(dir+'/task.json')),pending);
  console.log(project,snap.refs,quote,confirm);
}
NODE
```
