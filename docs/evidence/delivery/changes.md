# 模拟改稿及制作方自检

本轮仅用[两项虚构交办](brief.md)做本机验证。未接入飞书、未发给客户、未取得真实用户验收。馆名披露与对外交流仍待授权。

## 周报

[模拟客户 F3](feedback.md#f3) 要求突出两类办理方式，并用一句话交代北门投产条件。[第二版正文](v2/weekly.md)沿用[第一版](v1/weekly.md)的三个标题，先报南门 90 单已办妥，再分别列明 87 单自助通过和 3 单人工办妥。交付进展说明北门测试环境已联通，生产证书仍需验证。开放日保持待定。另见[依据](v2/weekly-sources.md)和[待确认项](v2/weekly-open.md)。

## 案例与演示

[案例正文](v2/case.md)与[内部核对记录](v2/case-sources.md)沿用首版的案例事实。复核后在内部记录中补入[模拟审批原文](feedback.md#f2)，未改动案例正文。模拟客户指定只改第 2 页的馆员讲述与第 4 页的现场提问。制作时导入[第一版](v1/library.pptx)，编辑原生文字，把变动的文字写入原包副本，再验证并渲染[第二版](v2/library.pptx)。

| 页 | 预览比较 | 实际变动与画面检查 |
| --- | --- | --- |
| 1 | [首版](v1/page-1.png) / [二版](v2/page-1.png) | 无变化。纯文字封面，范围只写两馆。 |
| 2 | [首版](v1/page-2.png) / [二版](v2/page-2.png) | 依 K1 改为馆员第一人称讲收书扫码、打印标签或人工登记、夜间班车转运。三行说明各自完整。首版与[样页](sample/page-1.png)一致。 |
| 3 | [首版](v1/page-3.png) / [二版](v2/page-3.png) | 无变化。25% 对应 240 册，15% 对应 300 册。共用零起点比例轴，图表标签与脚注无重叠，标题写下降 10 个百分点，明确客流差异和工时限制。 |
| 4 | [首版](v1/page-4.png) / [二版](v2/page-4.png) | 依 K4 改为请馆长拿一本书分别比对编码、试打标签、模拟漏扫。每个问题都在同一行内。 |

两版全部页面均通过本机 Presentations 技能的包结构与布局检查，并已查看 LibreOffice 无界面渲染的各页预览。使用深蓝字、米白底和单色图表。标题 33 磅，封面标题 53 磅，操作说明 21 磅，图表标签 20 磅。未发现截断或遮挡。

## 比较与恢复实测

- PPTX 解包后，逐文件字节比较仅 `ppt/slides/slide2.xml` 和 `ppt/slides/slide4.xml` 有变化。备注、版式、图表和内嵌 Excel 工作簿一致。
- 四页文本与四张预览的 RGB 像素分别比较，均仅第 2、4 页变化。两版第 1 页 PNG 的 SHA-256 同为 `06dac66b38e0fc2da52cf3b8cde7d4001d8d8338c059ab11dd083b9e8a64fc7b`，第 3 页同为 `fdf6e3270d5bc25643510f4f10210afd317d999f8294f82bb4f3acd7caa6ef75`。
- 两版工作簿的 B2、B3 分别为 0.25、0.15，与图表缓存相符，来源见 A5。另用 Artifact Tool 在内存副本中修改封面标题、交换两个数据点，导出并重新导入后均读到修改值。未改动交付件。未在 Microsoft PowerPoint 图形界面中测试。
- 需要回退时直接取 v1 包和同目录预览。已在临时目录将 v2 副本恢复到 v1，PPTX 与首版逐字节一致，重新检查内容与像素相同。首版 SHA-256 为 `62958977f9e9db21a3337e30505fb1de1488c3cb5ee40ce7a146aaa33bc68fa6`，二版为 `7d53cf8400b84107d67b1b4d47ee325a081c58269e1c6bb7b1825042828a7215`。

## 本机复核

在仓库根目录运行。沿用仓库验证脚本的运行环境，`SLIDES_SKILL` 指向本机 Presentations 技能目录。这里使用的版本是 26.1214.11506。重建只生成 PPTX 和预览，文稿由撰稿人独立完成。

```sh
export RUNTIME="${RUNTIME:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies}"
export SLIDES_SKILL="${SLIDES_SKILL:-$HOME/.codex/plugins/cache/openai-primary-runtime/presentations/26.1214.11506/skills/presentations}"
D=docs/evidence/delivery
S=scripts/delivery-lab
"$RUNTIME/python/bin/python3" "$S/check.py" "$D/v1" "$D/v2" 2 4
"$RUNTIME/node/bin/node" --check "$S/edit-test.mjs"
"$RUNTIME/node/bin/node" "$S/edit-test.mjs" "$D/v2/library.pptx"
# 可选，另建临时副本复跑生成流程。包内自动 ID 和时间可能因运行而变化。
T=$(mktemp -d)
"$RUNTIME/node/bin/node" --check "$S/build.mjs"
for version in sample v1 v2; do
  "$RUNTIME/node/bin/node" "$S/build.mjs" "$version" "$T" || exit 1
done
"$RUNTIME/python/bin/python3" "$S/check.py" "$T/v1" "$T/v2" 2 4
```
