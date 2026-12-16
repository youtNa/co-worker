# 开源方案调研与需求覆盖矩阵

2026-12-15 · 文档调研与本机只读检查 · [需求](requirements.md) · [验证步骤](acceptance.md)

**首版选用 Paperclip 的项目与工作区模型，配合本机 Codex 和 Lark CLI，先用隔离样例验证。** 项目长期记忆由各项目 PM 维护在本地工作区。Co-Worker 只维护组织配置、交办与交付 Skill、权限和审核规则及必要适配。暂不自研记忆服务、向量检索或独立工作台。

决定是否采用的首要条件是能否限制 Agent 权限、在现有额度内执行、让两项任务独立推进，并让查询不打断执行。[首轮本机试验](validation-2026-12-15.md)已验证部分能力。临时实例使用虚构材料，未接入飞书或客户任务。

## 第三轮验证后的决定

[完整回归](validation-suite.md)保留 Paperclip 负责任务、工作区、审核和周期调度。通过 process 执行固定程序，模型只返回待核对的字段。改稿要有与该版本对应的独立复核记录。工作区按项目保存带来源的记录，验证样例采用 Node 内置 SQLite，不额外部署记忆服务。独立的模型调用进程不接收平台令牌。

本机 Ollama 可执行受限合成测试，曾提取出错误字段。原件核对必须保留。第二轮 Codex 路径尚未通过更严格的隔离条件。工作台的本机信任模式仍需要隔离其他同机进程，不能直接交给任意可执行命令的 Agent。

## 第二轮执行路径决定

[2026-12-16 实测](validation-2026-12-16.md)后，优先用 Paperclip 的 process 适配器调度受限的本机 Codex CLI。正式交办沿用平台审核策略。原生 codex_local 通过了连接探测，但隔离的托管目录缺少执行凭据。保留诊断脚本，暂不把个人登录文件交给本地信任模式的服务。当前备用路径仍需补上项目隔离、任务计量及恢复测试。

## 项目记忆决策

原方案将“项目记忆”整体归给 Co-Worker，容易重复维护项目、进度与知识。首版拆开三个问题，分别确定查阅和更新的位置。

| 要回答的问题 | 以哪里为准 | 写入规则 |
| --- | --- | --- |
| 现在做到哪了，谁在等我？ | Paperclip 任务、活动、审核结果及实际产物 | 工作过程留在原任务。总助按需只读查询，缺证据标明未知，不把实时状态复制进长期记忆 |
| 这个客户已经确认了什么，下次还要沿用什么？ | 项目主工作区的长期记录 | PM 汇总各角色提出的变更，核实来源后串行更新。专业角色只读授权内容 |
| 原话、原件或数据在哪里？ | 获准的飞书消息、文档、本地文件及用户确认记录 | 保存定位信息和必要摘要。冲突时回看原件，重要歧义请用户确认 |

### 官方能力的适用范围

| 已有机制 | 核实结果 | 首版决定 |
| --- | --- | --- |
| [Projects](https://docs.paperclip.ing/guides/projects-workflow/projects/) 和 [Goals & Projects API](https://docs.paperclip.ing/reference/api/goals-and-projects/) | 可指定负责人 `leadAgentId`，工作区用 `cwd` 关联本地目录，支持主工作区和私有项目 | 直接使用。按项目 ID 关联主工作区，目录迁移时更新绑定。一个项目先设一个主目录 |
| [官方 PARA 文件记忆 Skill，v2026.1207.0](https://github.com/paperclipai/paperclip/blob/v2026.1207.0/skills/para-memory-files/SKILL.md) | 默认以 `$AGENT_HOME` 为根，项目事实和摘要属于 Agent 自己的记忆。它另将共享计划放在项目目录 | 复用摘要、事实条目和新决定取代旧决定的组织方式。**把共享记录放在项目目录是本方案的适配约定**，不能假定关联目录就会自动共享或自动维护 |
| [LLM Wiki 插件](https://docs.paperclip.ing/reference/plugins/llm-wiki/) | 能用本地 Markdown 保存有出处的知识，支持多个空间。目前标为 alpha，自动从 Paperclip 摄取的内容仍进入默认空间 | 不启用跨客户自动摄取。检索困难时，可先在单个脱敏项目测试手动导入 |
| [Memory Connectors](https://docs.paperclip.ing/connectors/memory-connectors/) | 处于实验阶段，默认关闭，存取由 Agent 调用工具触发，没有后台自动同步 | 暂不增加外部记忆供应商。将来需要时另验项目隔离、外传权限、成本和删除能力 |

### 最小配置与读写约定

1. **指定唯一位置。** 在 Paperclip 的项目配置中用 Set local folder 关联已有目录。优先沿用现有知识目录，没有时建议使用主工作区下的 `memory/summary.md` 和 `memory/items.yaml`。前者是可重建的简要导读，后者记录事实、决定和长期偏好。两者不在 Co-Worker 仓库或个人记忆中另存副本。目录已有同名文件时先确认用途，禁止覆盖原件。
2. **按项目读取。** PM 按实际项目和任务权限确定资料范围。角色指令要求接单时先读本项目摘要，按需读事实及原件。已有 [Codex 项目指令](https://developers.openai.com/codex/guides/agents-md/)可引用这条规则。不要依赖 Codex 自动扫描任意 `memory/`，也不要为了共享而让多个 Agent 共用一个 `AGENT_HOME`。
3. **只记可持续使用的内容。** 初始化、补料、明确反馈、任务完成或主动同步时检查是否有变化。PM 记录内容、适用范围、来源、确认时间、有效状态和替代关系。来源不明的数字留在任务待确认区。新决定生效时保留旧记录并注明失效，随后刷新摘要。若更新失败，保留待处理项并提示摘要过期。
4. **分开管理读写权限。** 仅 PM 可以写指定的项目记忆文件，其他角色通过任务提交建议。并发任务结束时按项目串行合并，写前检查是否已有新版本。PM 变更时移交同一目录及权限，不依赖前任会话。用户自行修订的内容出现冲突时保留原文待核。
5. **处理特殊目录。** [执行工作区](https://docs.paperclip.ing/guides/projects-workflow/workspaces/)可以是独立 worktree。任务获得授权的只读摘要或明确的主目录引用，不能把分支副本当成独立记忆库。若原目录只读、受版本控制或会对外同步，使用与项目 ID 一一对应的私有本地目录，避免客户信息进入代码库或共享盘。无法确认绑定时报告缺口，不能退回上一项目的记忆。
6. **验证实际隔离。** 客户项目设为私有，按需授权。Paperclip 项目可见性、进程文件权限、飞书授权和会话复用要分别测试。若共用 Agent 身份会获得多个客户的长期访问权，按项目分开执行身份，只共享岗位模板和 Skill。总助只取获准的汇报信息。

**何时值得升级。** 在[验收方案](acceptance.md)的 V2 测试中用换人、纠错和并发写入验证记忆。如果实际失败源于漏记、冲突或读错项目，先修正写入与权限规则。若事实已正确保存，仍反复出现检索漏项或读取成本过高，再用相同问题对比现成检索方案，记录命中、过期误用、跨项目泄漏和 Token 消耗。

## 为什么先试 Paperclip

以维护成本和首版验收为判断依据。表中“需要补”表示本次没有找到足以覆盖需求的现成保证，优先做小实验确认。

| 方案 | 能直接利用的机制 | 还需处理的工作 | 取舍 |
| --- | --- | --- | --- |
| [Paperclip](https://github.com/paperclipai/paperclip)（MIT） | [任务与分配](https://docs.paperclip.ing/guides/day-to-day/issues/)、[强制复核与审批](https://docs.paperclip.ing/guides/power/execution-policy/)、[待决收件箱](https://docs.paperclip.ing/guides/day-to-day/decisions/)、[周期任务](https://docs.paperclip.ing/guides/projects-workflow/routines/)、[Codex 接入](https://docs.paperclip.ing/reference/adapters/codex/) | 本地服务和数据库、角色配置、项目隔离、按阶段合并问题、产物验收 | 首选验证。最有价值的是系统可拦住未经复核的结单动作 |
| [OpenClaw](https://github.com/openclaw/openclaw)（MIT） | [Gateway 后台服务](https://docs.openclaw.ai/start/getting-started)、[多 Agent 工作区](https://docs.openclaw.ai/concepts/multi-agent)、[后台子任务](https://docs.openclaw.ai/tools/subagents)、[定时任务](https://docs.openclaw.ai/automation/cron-jobs)、[Codex 订阅接入](https://docs.openclaw.ai/providers/openai) | [Lobster](https://docs.openclaw.ai/tools/lobster) 可设置审批并恢复流程，还需把项目待办、独立审核、返工限次和交付证据组织成统一体验 | 若 Paperclip 的 Codex 接入或后台运行受阻，优先用同一组样例对照此方案 |
| [LangGraph 开源库](https://github.com/langchain-ai/langgraph)（MIT） | [中断和恢复](https://docs.langchain.com/oss/python/langgraph/interrupts)、[检查点与长期存储](https://docs.langchain.com/oss/python/langgraph/persistence/) | 需要维护流程代码、持久化、执行服务、调度与工作台集成 | 仅当复杂分支和局部恢复反复失败时，评估引入到单个流程 |
| [直接调用 Codex](https://developers.openai.com/codex/noninteractive/) | 非交互执行、JSONL 事件、结构化输出、按会话恢复 | 自行承担任务队列、审计、审批、预算和界面 | 作为对照组。先证明执行引擎本身能做，再定位平台引入的问题 |

开源许可针对对应仓库的代码。模型额度、飞书应用授权及外部服务费用单独核实。优先沿用现有额度，不自动切换到付费 API。

## 本机基线与版本选择

| 项目 | 已核实 | 尚未核实 |
| --- | --- | --- |
| 主机 | macOS 26.3.1，arm64，Node 24.16.0，npm 11.13.0。当前终端能找到 pnpm 的运行时备用入口 | 后台进程能否找到同一套工具和凭据 |
| Codex | ChatGPT.app 内置 CLI 首轮 0.177.4，第二轮 0.178.0-alpha.5。帮助列出 `exec`、`resume`、`--json`、`--output-schema`、`--sandbox` | 已用 ChatGPT 登录完成只读 CLI 测试。平台原生适配器的订阅计量、Skill 与插件依赖、关闭原对话后的行为仍待验证。运行时有 PATH 别名创建警告 |
| 其他命令 | 试验前 PATH 未找到 `paperclipai`、`openclaw` 和 `lark-cli` | 其他安装位置、飞书租户和各类资料的可读权限 |

建议以 [Paperclip v2026.1207.0 发布说明](https://github.com/paperclipai/paperclip/releases/tag/v2026.1207.0) 为可复查的版本起点。下列官方文档随产品更新，不能保证固定版本具备每个字段。首次测试先记录实际版本、支持的配置和错误，再决定是否调整版本。

- [本地安装说明](https://docs.paperclip.ing/guides/getting-started/installation/)要求 Node 24+ 和 pnpm，默认本地方案带嵌入式 PostgreSQL。Apple Silicon 有动态库加载的已知排查项，先验证启动、重启和数据持久化。
- [部署模式](https://docs.paperclip.ing/reference/deploy/overview/)及 [API 身份](https://docs.paperclip.ing/reference/api/overview/)说明本地信任模式可隐式获得管理权限。仅绑定回环地址仍需防止 Agent 直接调用管理接口替自己审批。隔离试验使用假数据，真实接入前验证身份边界，必要时改用认证模式并隔离管理凭据。
- [Codex 适配器](https://docs.paperclip.ing/reference/adapters/codex/)区分实验性 Runner、经典适配器下的 ACP 与 CLI。经典 CLI 引擎在特定默认配置下会跳过审批与沙箱。若走该引擎，显式设 `dangerouslyBypassApprovalsAndSandbox=false` 并核对实际权限。ACP 默认可联网，仍须验证网络及资料可见范围。不要假定切换引擎后配置仍然等效。
- [Lark CLI](https://github.com/larksuite/cli)（MIT）能查消息、文档、Wiki 和会议资料，也有写入能力。按实际需要申请读取权限，核对 `auth status` 和 `auth check`。只把项目批准范围内的内容交给执行者。全局飞书读权限本身不能区分两个客户。

## 需求覆盖矩阵

**复用**指官方资料有对应机制，**配置**指需定义组织或流程，**补齐**指交付规则、Skill 或少量适配工作，**实测**指文档不能替代运行验证。同一行可以同时存在多种工作。编号对应[需求索引](requirements.md)，末列对应[验证用例](acceptance.md)。

| 需求 | 编号 | 现成依据与复用方式 | 要补齐或实测的部分 | 验证 |
| --- | --- | --- | --- | --- |
| 接单与自然语言管理 | Q1、Q2、Q3、Q29、Q46 | [Issues API](https://docs.paperclip.ing/reference/api/issues/) 可建单、指定项目和父任务 | 补齐 Codex 交办 Skill，区分查询、创建和变更操作。重复请求去重，确认建单后确实唤醒 PM | V1、V2 |
| 项目与专业能力 | Q4、Q9、Q10、Q20、Q21 | [委派](https://docs.paperclip.ing/guides/org/delegation/)和[技能库](https://docs.paperclip.ing/guides/org/skills/) | 配置每项目 PM、共享岗位及按任务选择的 Skill。实测同一岗位跨项目并发是否串会话 | V2、V3 |
| 本地运行 | Q8、Q38、Q39 | [本地 Codex](https://docs.paperclip.ing/reference/adapters/codex/)与数据库 | 已用直接 CLI 续改和合成任务验证去重。仍需验证原生适配器、后台路径及休眠恢复 | V0、V1、V6 |
| 并发和优先级 | Q7、Q44 | [任务优先级与归属](https://docs.paperclip.ing/reference/api/issues/) | 排序无法证明会优先调度。实测两项并发、同文件互斥、紧急任务插队和安全暂停 | V3、V6 |
| 集中请示与局部等待 | Q5、Q12、Q13、Q14 | [阻塞关系](https://docs.paperclip.ing/reference/api/issues/)和[待决队列](https://docs.paperclip.ing/guides/day-to-day/decisions/) | PM 先汇总同阶段问题，依赖分支等待。收件箱只能证明入口集中，提问时机需另验 | V3、V4 |
| 人工审核与工作台 | Q6、Q18、Q19、Q36 | 配置[审核和人工批准阶段](https://docs.paperclip.ing/guides/power/execution-policy/)及收件箱 | 实测在原界面查看产物、采纳修改意见，Codex 备用入口与原任务一致 | V4、V7、V8 |
| 质量、成本和异常 | Q15、Q16、Q17、Q43 | [返工升级规则](https://docs.paperclip.ing/guides/power/execution-policy/)、[成本和预算](https://docs.paperclip.ing/guides/day-to-day/costs/) | 补齐场景验收、文件存在性核查、停滞检测。实测订阅下的单任务 Token 和时长限制 | V4、V6 |
| 项目记忆 | Q22、Q23、Q24、Q26 | [项目主工作区与 PARA 文件约定](#项目记忆决策) | 配置读写规则和初始化流程。验证新会话能读取，旧决定会失效，PM 更换后仍能继承，其他客户不可见 | V0、V2 |
| 工具、Skill 和权限 | Q11、Q25、Q27、Q28、Q45 | [公司 Skill](https://docs.paperclip.ing/guides/org/skills/) 与 [Lark CLI](https://github.com/larksuite/cli) | 验证实际脚本、插件依赖与授权。公司技能库与 Codex 已装能力不能假定自动互通 | V0、V2、V7 |
| 周报与周期工作 | Q30、Q31、Q32 | [Routines](https://docs.paperclip.ing/guides/projects-workflow/routines/) 支持时区、重复和漏跑处理 | 配置明确启用的周期工作，补齐统计周期、上期样稿、逐条依据和格式检查 | V6、V7 |
| 案例、PPT 和版本 | Q33、Q34、Q35 | 复用任务阶段及已装制作工具 | 补齐样页、可编辑性、逐页渲染检查、限定页修改及回退。验证本机实际渲染能力 | V8 |
| 汇报和中途调整 | Q37、Q41、Q42 | [活动日志](https://docs.paperclip.ing/guides/day-to-day/activity-log/)与任务查询 | 补齐只读摘要和产物证据，单独处理插入指令。验证查询没有唤醒或打断工作 | V5 |
| 整体验收与复用顺序 | Q40、Q47 | 按场景逐条记录验证结果 | 先以现成产品和配置复测，再决定哪些缺口值得写代码 | V0–V8 |

## 影响选型的执行细节

1. **如何做到两次返工后转人工。** 按[执行策略](https://docs.paperclip.ing/guides/power/execution-policy/)，`maxReviewRounds` 计的是审核员连续要求修改的次数。试验值设为 3，前两次交回修改，第三次留给人处理。必须有可识别的人工负责人。人主动要求修改会重置计数，任务成本和时长还要单独限制。
2. **如何不打断执行。** 总助先用 [Issues API](https://docs.paperclip.ing/reference/api/issues/) 的 `GET /api/companies/{companyId}/issues` 按项目筛选，必要时读取 `GET /api/issues/{issueId}` 和产物记录。仅在管理请求中写评论或改派，因为[任务评论可能唤醒执行者](https://docs.paperclip.ing/guides/day-to-day/issues/)。总助只接触汇报所需的项目摘要。
3. **如何避免“已交办”却无人执行。** [该版本的发布说明](https://github.com/paperclipai/paperclip/releases/tag/v2026.1207.0)明确 `pc post` 可只把工作放入积压队列。首测使用分配给 PM 的任务并检查对应运行事件。向用户区分“已接单”“已启动”“等待处理”，一次建单成功不能证明实际开工。

4. **防止同名任务串项目与重复运行。** [本机验证](validation-2026-12-15.md)发现默认标题去重可能跨项目返回旧任务。建单需结合项目和单次交办的稳定标识去重，显式区分同名工作，并核实返回的项目与负责人。每次执行都要向原任务提交评论和恰当的状态，缺少回执可能导致额外唤醒。

## 选择与退出条件

- V0 权限边界不通过，停止使用真实材料。先缩小可见文件、账号和工具范围，再验证。切换平台也要重做同一测试。
- 直接运行 Codex 成功而平台失败，先对照适配器、身份及后台环境。若仍需另购 API、放宽权限或无法满足独立并发，再对照 OpenClaw。
- 平台可用但交付质量不合格，先改项目上下文、验收标准和专业 Skill。只有分支等待与恢复本身无法可靠表达时才验证 LangGraph。
- 通过技术验证后，按周报、案例 PPT、三个真实项目并行的顺序验收。记录人实际投入时间、主动打扰次数和消耗，作为是否值得继续开发的依据。
