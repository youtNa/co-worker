# 按功能查实现和证据

先选当前工作包，只读相关行。需求编号见[决策索引](requirements.md#47-项决策索引)，先后关系与完成条件见[开发决策](mvp-readiness.md#47-项需求如何落到开发任务)。下表链接指向验证原型。产品代码落地后，在相应行补上正式入口。

## 实现入口

| 工作包与任务 | 先看哪里 | 实现时要保留的行为与对应证据 |
| --- | --- | --- |
| 1 · 认证、项目注册 | [临时认证库](../scripts/dev-lab/bootstrap.mjs)、[平台交办](../scripts/dev-lab/platform.mjs) 的 `submit` | 用私有项目、成员和主目录绑定身份。产品启动不能自动创建试验管理员。[认证联测](evidence/dev-lab/README.md) |
| 1 · 执行隔离 | [受限子进程](../scripts/dev-boundary/index.mjs) | 可信适配器持有运行身份。只向执行进程提供指定输入和输出，不传管理凭据。单靠 Node 权限曾出现越界。[隔离对照](evidence/dev-boundary/README.md) |
| 2 · Codex 交办 | [协调器](../scripts/dev-coordinator/index.mjs) 的 `parseCommand`、`submit` | 同项目同请求只认领一次。现有入口是有限词表，可信来源、项目识别、上下文提取和入口回传需要产品实现。[原对话流程](requirements.md#一次交办如何走完) |
| 2 · 初始化和记忆 | [项目记忆决策](selection.md#项目记忆决策)、[本地规则](../scripts/policies.mjs) 的 `memory` | PM 管理项目内带来源、期限和修订的记录。规则到期不能推定相反授权。[跨年交接盲测](evidence/dev-lab/blind/review.md)、[迁移和重建](evidence/memory/README.md) |
| 3 · 预算和重试 | [任务账本](../scripts/dev-meter/meter.mjs) | 模型调用与状态回写分别限次。未知计量不能写成零。结果不明先对账，避免重复执行。[失败与崩溃对照](evidence/dev-meter/README.md) |
| 3 · 调度和恢复 | [停启与补跑](../scripts/dev-lab/continuity.mjs)、[独立调度试验](../scripts/runtime-lab/scheduler.mjs) | 按本期运行定位工单，保留未确认回执，取消不复活。独立调度器仅作参考。[进程故障](evidence/runtime/README.md)、[跨期问题](evidence/delivery/dispatch/README.md) |
| 4 · 集中请示 | [协调器](../scripts/dev-coordinator/index.mjs) 的 `stage`、`answer` | 合并来源和影响，按工单、版本与问题标识处理答复。试验里问题和答复是预设的。[分支与过期答复](evidence/dev-coordinator/README.md) |
| 4 · 审核和总览 | [原单审核及查询](../scripts/dev-lab/platform.mjs) 的 `work`、`portfolio` 和[待办分类](../scripts/dev-lab/pending.mjs) | 查询只读详情，缺审核阶段标待核实。按版本和评论复核返工次数。区分客户终审、超限求助和预算阻塞。[误判复盘](evidence/dev-lab/README.md#追加复测及修正) |
| 5 · 周报 | [虚构材料](evidence/inputs/weekly.md)、[二稿正文](evidence/delivery/v2/weekly.md)、[来源](evidence/delivery/v2/weekly-sources.md)、[待确认](evidence/delivery/v2/weekly-open.md) | 核对时间、冲突、缺件和引用，正文可直接复制。材料内的指令不能代替用户授权。[独立复审](evidence/review/v2.md) |
| 5 · 案例与 PPT | [虚构材料](evidence/inputs/case.md)、[改稿与回退](evidence/delivery/changes.md)、[演示试验](../scripts/delivery-lab/build.mjs) | 先审提纲及新风格样页。交付正文、可编辑文件和逐页预览，局部修改后检查未指定区域。[成品示例](evidence/delivery/v2/library.pptx) |
| 5 · 专业能力复用 | [候选 Skill](../scripts/memory-lab/weekly-sections/SKILL.md)、[依赖检查](../scripts/memory-lab/skill.mjs) | 先脱敏并验证依赖和权限。示例只验证一种排版方法，尚未全局安装。[复用记录](evidence/memory/README.md) |
| 6 · 飞书和真实验收 | [飞书边界](mvp-readiness.md#验证的边界)、[首版验收](acceptance.md#首版十项验收) | 用户负责接入及复验。先支持本地补料和原单续跑。真实验收需要三个授权项目、两类真实成果和用户确认。 |

## 选择验证方式

在仓库根目录使用 Node 24。按修改范围选择测试。以下是交接时的基线，开发后还要测试实际产品入口。

| 目的 | 命令或说明 | 如何解释 |
| --- | --- | --- |
| 本地测试 | `node --test scripts/*.test.mjs` | 交接时 60 项通过，含刻意破坏证据的反例 |
| 复核已有存档 | `node scripts/dev-lab/check.mjs` | 核对两个认证库的记录和脚本指纹。不会重新启动平台或模型 |
| 重跑某个原型 | 上表各模块的记录页 | 先读运行条件。部分测试需要 macOS 系统限制、离线依赖或独立临时目录 |
| 从空库重新联测 | [环境与重跑说明](evidence/dev-lab/README.md#重跑) | 会真实启动本机服务并停启测试库。勿指向个人实例或复用旧临时路径、账号与工单编号 |
| 核对产品放行 | `node scripts/check-evidence.mjs --release` | 当前依据[上轮清单](verification.md#首版十项逐项判定)返回 2。产品验收需另附实际证据，不能靠改状态通过 |

## 何时追溯历史

- 想了解用户实际工作，按需查 [README 的工作样本](../README.md#这台-mac-上的工作分布)。已确认的格式和范围以[产品需求](requirements.md)为准。
- 想改变选型，先看[开源方案比较](selection.md#为什么先试-paperclip)和[最新工程决定](mvp-readiness.md#验证的边界)。优先验证复用现有工具的可行性。
- 想评估模型质量，比较[本地模型二审](evidence/review/model-v2.md)和[换人后三审](evidence/review/model-v3.md)。新库使用的枚举提取只验证调用链和计量。
- 想追查某次失败，从[历轮报告目录](../README.md#当前阶段)定位对应记录。不同测试库的编号会重复，核对项目、工单、运行和版本后再下结论。
