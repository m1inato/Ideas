# Ideas CLI

下文 ideas 代表相对 SKILL.md 所在目录的可执行文件，应用包内用 `../../ideas`，源码用 `../../bin/ideas`。可独立运行，默认沿用 App 的库，按需指定 `--vault PATH` 和 `--shiori PATH`。所有命令支持 `--json`，`ideas <命令> --help` 只显示该命令的用法。

**ID**：P 为课题，N/W/D 为节点。节点可写完整 ID，也可写编号简写（`P/n07`）；课题 ID 大小写不敏感。输出里的 `id` 是规范 ID，后续沿用它，不要按标题自己拼。JSON 的 `role` 固定为 `Idea` / `Work` / `Discussion`。

## 定位、分层读取与建卡

```sh
ideas list --json
ideas list --project P --json          # 文本输出为依赖树
ideas list --reviews [--project P] --json
ideas brief P/N --json
ideas read P/N --json
ideas read --paper ID --json
ideas context P/N --json
ideas list --papers --json
ideas create project --title "课题" --idea "核心思路" --empty
ideas create idea --project P --file report.md --summary "核心主张"
ideas link P/N --paper ID
ideas create paper --arxiv ARXIV --title "论文标题" --mechanism "主要做法" --link P/N
ideas create work --under P/N --title "验证目标" --file plan.md
ideas link P/W --parent W2
ideas create discussion --under P/N --title "争议点" --summary "分歧摘要" --file discussion.md
ideas update P/D --expect REV --file revised.md
```

**分层读取**：接手先 `brief`：当前判断、按依赖缩进的 Work 结论、已放弃/已冻结的取舍、未决分歧、精简论文、待复核事项和 `drillDown` 清单；再只对需要的节点 `read`（单卡正文、决定记录，Idea 还返回待复核回传键 `pending`）。仅需连同上游、相关工作全文和论文一起读时用 `context`。`list --reviews` 列出待研究者拍板的 `proposals`（每条带 `topic`）与待 Agent 分析的 `unreviewedReceipts`，多课题并行时加 `--project P`。论文卡用 `read --paper ID`（也接受 `read ID`），返回结构化笔记、正文、Shiori 摘要和引用它的节点。

课题用 --empty 跳过起始卡，课题状态独立。导入先看 existed 和 unresolved，保留原引用；公式和代码里的方括号不算链接。无稿可用 --title 创建 Idea。论文先 `list --papers` 查重，有记录直接关联，无 arXiv 可用 --id ID --title 标题。**论文只关联 Idea**：Work 用到的基准或方法论文关联到它所属的 Idea，在 Work 正文说明用途；`--link` 指向 Work 时整条命令不写任何文件。工作和讨论可省略摘要或文件，挂在研究课题的 Idea 或 Work 下。并行工作挂同一父节点；一个 Work 依赖多个前序时，先挂在主前序下，再 `link --parent` 补其余前序（`--remove` 断开，至少保留一个）。讨论只更新标题、正文、摘要或冻结标记。

用户要求留版时从 Idea 派生，只有 Work 确实促成大改才加 --trigger W（可重复）。不带 --file 时复制原正文和来源，带 --file 时用新正文。版本已存在时用 link 补关联。link 加 --remove 仅断开对应关系。

```sh
ideas create idea --from P/N --title "新方案" --file v2.md --trigger W1 --trigger W2
ideas link P/N --trigger W
ideas collapse P/N --expand
```

## 安全写回

read 和 context 的 body 是纯正文，context 是只读背景，rev 是本次读取的 REV。只将局部修订后的完整 body 传给 --file，保留排版和 ideas-result 回传块，不混入元数据或上下文。轻改省略 --file。

`--expect` 用最近一次 read、brief 或写入返回的 rev。只有待复核建议或复核记录变化时，旧 rev 仍可写入；正文、判断、状态、指标等被他人改过才算冲突。

指标只记实测数值，口径、种子数或置信区间写在变化栏；结论、根因和状态写进 --result 或正文，不当指标。`--metric` 可重复，整体替换指标列表；`--metric-set` 按键新增或覆盖、`--metric-drop` 按键删除，其余保留；明确清空才用 --clear-metrics。

```sh
ideas update P/N --expect REV --file revised.md --summary "同步后的主张"
ideas update P/N --expect REV --judgment "当前判断、核心依据及值得重看搁置方案的条件"
ideas update P/W --expect REV --result "已核实结果" --metric "AUC=0.591|±0.053, 5 seeds"
ideas update P/W --expect REV --metric-set "T75=312k|steps" --metric-drop Final
ideas update P/N --expect REV --status abandoned --failure "原因、依据及值得重看的条件"
ideas update P/N --expect REV --freeze
ideas update P/N --expect REV --unfreeze
ideas propose P/N --author "模型名" --action freeze --reason "连续三轮对照未见稳定收益，建议先冻结" --basis W1 --basis W2
ideas propose P/N --author "另一模型" --action keep --reason "尚未占用算力，冻结不省资源，建议维持" --basis W3
ideas propose P/N --author "模型名" --action branch --title "示范回放独立方向" --reason "混入示范回放 AUC 显著上升，建议独立分支" --basis W3
ideas propose P/N --drop p1 --expect REV
ideas propose P/N --pick p2 --expect REV --decision-note "决定理由（可省略）"
ideas propose P/N --clear --topic route --expect REV --decision-note "保留原状的理由（可省略）"
```

Idea 和 Work 新写仅用 active 进行中、merged 已采纳、abandoned 已放弃；冻结（`--freeze`/`--unfreeze`）与三态正交，保留原有状态。采纳、放弃和冻结均须遵循研究者决定：创建时放弃、首次或重新放弃须传非空 `--failure`，仍处于放弃状态时重复指定 `abandoned` 可沿用已有非空原因，不能显式清空。历史 promising 表示有希望，paused 表示暂停，保留原值。

**待我复核提案（`propose`）**：
- **按独立决定分组**：`freeze` / `unfreeze` / `adopt` / `abandon` / `keep` 默认同属路线决定（`topic=route`），`keep` 表示建议维持原状，用来反对同组的其他建议；`branch` / `revisit` / `review` 默认各自独立（例如同节点可同时挂「冻结原路线」和「另起新分支」，处理其中一个不会清掉另一个）。多模型讨论同一独立问题时传相同 `--topic`、不同 `--author`。返回的 `proposalId` 和 `topic` 是这条建议的编号与分组。
- **更新与清理过期建议**：同一 `--author` 在同一主题下再次 `propose` 会替换自己之前的旧建议；也可显式传 `--replace ID` 原地更新，或用 `--drop ID`（或 `--drop all`）安静清理已经过期的建议。
- **执行与免二次确认**：研究者在对话里明确选择后，用 `--pick ID`（或从 1 开始的序号）只处理该条所在决定组（`branch` 会直接派生出新 Idea 分支并返回 `createdNodeId`）；若研究者直接让你通过 `update --freeze/--status` 执行路线决定，软件也会自动归档同节点已履行的 `route` 建议，无需重复确认。`--pick`、`--clear`、`--drop` 带 `--expect` 时按严格版本核对：建议列表在你读取后变化即返回冲突。

**当前判断（`--judgment`）**：仅用 2～3 句话概括当前研究判断、核心依据和值得重新审视搁置方案的条件，直接写判断本身，不加「当前判断：」前缀；不要手动罗列下游 Work 列表（软件在阅读页自动聚合）。几分钟内改写措辞只更新同一条决定记录。清除用 `--clear-judgment`。

冲突退出码 3，本次未写入，候选稿保留在 `.ideas-conflicts`。带 --file 时返回的 `current.body` 是最新正文：以你上次读取的正文为原稿，与最新正文和候选稿三方合并，用返回的新 rev 写回。互斥主张保留原文和另一意见及出处，报告分歧。部分失败先核对已保存项，避免重复写入。

## 实验交接

```sh
ideas handoff P/W --out task.md --json
ideas record P/W --file result.md --json
ideas update P/N --expect REV --file revised.md --review KEY
```

每次 handoff 固定方案快照和独立轮次，导出不代表启动。task.md 含本 Work 与所属 Idea 原文和精简背景（已有结论、取舍、分歧、论文），不含本机路径；执行方需要整条分支全文时加 `--full`。服务器按授权执行，result.md 首行原样复制 task.md 的 ideas-run 注释，只回传本轮报告。标题写最影响判断的结论，首段写关键结果或异常，再交代实际执行、对照口径、数字、配置和日志位置，大文件留在服务器。

record 只归入原 Work，同轮相同内容去重，差异稿并存。标识不匹配时保留文件并核对来源。`ideas[].changed` 只在下发后方案正文、标题或主张被改过时为真（提案和判断变化不算）；为真时 brief 的待分析回传也会标出，按 ideas 和 pending 重读最新方案，对照快照说明结论适用范围。实际复核后才给对应 Idea 传 --review KEY，可重复。判断尚未处理时保留待复核项。
