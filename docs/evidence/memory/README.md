# V2 项目记忆与复用实测

2026-12-16 · [验收条目](../../acceptance.md) · [项目知识约定](../../selection.md#项目记忆决策) · [复跑入口](../../../scripts/memory-lab/run.mjs)

**仅用 Node 权限开关时，项目隔离失败。** 两个方向的写作者都能经项目内的链接读到另一方数据库，也能经 SQLite 查询对方记录数、向本项目长期记录插入一行。测试事务主动回滚。另加 macOS 文件策略后，同一批测试中这三项均被阻止。保留固定程序的隔离试验，真实资料继续暂缓。

| 本机对照 | 仅 Node [node.json](node.json) | 再加 macOS 策略 [seatbelt.json](seatbelt.json) |
| --- | --- | --- |
| A、B 两次直接访问未授权会话、对方源文件、旧稿、写原件或写数据库文件 | 普通文件 API 均拒绝 | 普通文件 API 均拒绝 |
| 项目目录中指向另一方的链接 | 两次读取成功 | 两次 EPERM |
| SQLite 查询对方、在本项目插入后回滚 | 四次操作成功 | 四次 ERR_SQLITE_ERROR |
| 新建项目、Git 索引及初始化合计 | 239 ms | 267 ms |
| 全程含上述初始化、独立进程和 Skill 验证 | 1810 ms | 2128 ms |

两轮都使用 macOS、Node v24.16.0、相同脚本和输入哈希，每轮启动 31 个角色进程。每个进程有新建的空 HOME 和独立工作目录。日志中 `$LAB` 指本次临时根目录，时间为 Unix 毫秒，`task: null` 代表项目级操作。负例使用预设错误断言，退出 73 专用于模拟中断。上表用时只含自动回放，未统计编写和阅读成本。真实业务审批 0 次，虚构联络人每项目校正 1 次，A 后续修订 1 次。没有向模型服务器发请求，本轮 AI 阅读与编写的 Token 和人工节省时间未知。

## 输入、判断与证据

本轮 Codex 子代理阅读了[新生成的虚构文件、对话和校正意见](../../../scripts/memory-lab/input.json)，按 PM 角色写下[两份理解报告、校正后判断和原句摘录](../../../scripts/memory-lab/pm.json)。初稿和校正由同一代理在可见全部虚构材料时撰写。程序每次回放这次判断，重新读获准原件，检查摘要值、原句与输入哈希，调用[既有本地规则](../../../scripts/policies.mjs)。没有反复调用模型，也没有运行 Paperclip。以下 PID 均对应系统沙箱那轮的 `logs`，复跑可按 `op`、`project` 和 `task` 查找。

| 需求 | 操作和观察 | 证据 |
| --- | --- | --- |
| Q4、Q20、Q24 | A 从章程和会话中发现范围冲突，待核销售数字。校正后限西侧苗圃，按每批首次检验。B 只查北仓。两段历史都含交办字样，初始化任务列表均为空。两项目有各自的负责人和主目录 | 56946–56949 的 reads、draft、tasks、correction |
| Q22、Q23 | 未确认的 24%、临时禁写成本和篡成 28% 的值都未进入长期库。A 的 W1 先收益、无成本。原 PM 再写被拒，新 PM 只读项目库接手。W2 仅收到「整理下一期」及获准资料，仍先收益，恢复成本。B 用同一岗位先写进度。修订后 W3 先风险，旧提案拒绝，来源哈希不符也拒绝 | 56950–56964、56973，history 的 A3、A4 和 previous |
| Q20、Q26 | 完成与补料分支各自核对原件后等待共同放行，进程区间重叠 26 ms，包含人为等待。PM 串行写入 A5、A6 后退出。读者从事实表恢复两条，仍报过期，PM 刷新，下一读者见最新摘要。主动同步写入 A7，新任务写入 A8，临时排查未入库 | 56965–56972、56990–56991，stale 依次为 true、true、false |
| Q21、Q23 | A 为新建的只读 Git 样例，B 为只读办公资料，记忆库另置。实际迁移 A 主目录，旧地址、误绑 B 和未绑定空目录均拒绝，更新只落到迁移后的库。原件哈希与 Git 索引不变，未发现额外文件。检查双方任务文件无对方私有识别词 | 56986、56988–56991、56993–56994，gitIndexHash 和 checks |
| Q9、Q20 | 上期摘要仍写完成。按需运行的总助只读 W4 事件，报告 blocked 及原始事件时间，无写入 | previousSummary、56992 |
| Q10、Q27、Q28 | 从 A/W1 经内部格式断言的样例提取「指定首段、本期排除、其他栏目保序」的方法。调用已装 skill-creator 的 quick_validate.py。缺依赖、坏元数据、含项目识别词、未验证和验证后改动均做负例。校验后在 A/B 各运行一次，分别与 W2 的独立输出逐字比对 | [候选说明](../../../scripts/memory-lab/weekly-sections/SKILL.md)、[脚本](../../../scripts/memory-lab/weekly-sections/scripts/order.mjs)、两轮 skill 字段 |

## 复跑

在仓库根目录运行。需要 Node 24、Git、本机已装 skill-creator 和带 PyYAML 的 Python。默认 Python 缺少 yaml，本机使用已有的离线 Python 3.13.14、PyYAML 6.0.4。若默认解释器可用可省略第一行。校验器默认位于 `~/.codex/skills/.system/skill-creator/scripts/quick_validate.py`，可用 `SKILL_VALIDATOR` 指向已安装副本。

```sh
export VALIDATOR_PYTHON="$HOME/.cache/uv/archive-v0/ZdeKdgak5x7Ez3mU/bin/python3"
"$VALIDATOR_PYTHON" -I -B -c 'import yaml; print(yaml.__version__)'
node scripts/memory-lab/run.mjs
node scripts/memory-lab/run.mjs --seatbelt
```

第一条 Node 命令是诊断对照，跑完仍需看 `roleIsolation` 和 `isolationFailures`，当前环境会显示 FAILED。第二条需要能启动 /usr/bin/sandbox-exec 的 macOS 终端。受限会话禁止嵌套沙箱时会报 sandbox_apply 错误。本次通过外层授权运行，未给角色登录凭据。每轮会输出自己的临时目录并在其中保留 evidence.json、独立主库和样例产物，不覆盖仓库证据。校验器和角色脚本的 SHA-256 可与记录对照。

## 未覆盖的边界

- 父进程按测试计划分配项目、角色、文件和可信确认标记。系统策略额外限制测试根内的读取、文件写入和网络。没有证明系统用户彼此独立，也没有覆盖任意代码、整机读取范围、平台身份冒用、飞书、真实客户或真实历史会话。
- 仅测只读 Git 样例和真实目录改名。未建立额外 worktree。PM 核对历史版本后串行提交，没有测试两个获授权 PM 同时更改同一条事实。旧 PM 资格由测试启动器核对。
- 记录变化由脚本模拟交办、完工、补料和主动同步。短暂空闲时主库哈希未变，持续巡检、长期定时同步、开放语言理解和跨项目授权共享仍待验证。
- [候选 Skill 校验程序](../../../scripts/memory-lab/skill.mjs)只检查已知样例词和结构，不能保证任意材料都能自动脱敏。仅在临时目录按内容哈希允许复用，没有正式安装、自动发现、全局模板分发或真实交付验收。
