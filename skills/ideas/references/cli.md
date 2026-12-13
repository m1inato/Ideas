# Ideas CLI

下文 ideas 代表相对 SKILL.md 所在目录的可执行文件，应用包内用 `../../ideas`，源码用 `../../bin/ideas`。可独立运行，默认沿用 App 的库，按需指定 `--vault PATH` 和 `--shiori PATH`。所有命令支持 `--json`。用返回的实际 ID 替换课题 P、节点 N、工作 W、论文 ID 和讨论 D。

## 定位与建卡

```sh
ideas list --json
ideas list --project P --json
ideas context P/N --json
ideas list --papers --json
ideas create project --title "课题" --idea "核心思路" --empty
ideas create idea --project P --file report.md --summary "核心主张"
ideas link P/N --paper ID
ideas create paper --arxiv ARXIV --title "论文标题" --mechanism "主要做法" --link P/N
ideas create work --under P/N --title "验证目标" --file plan.md
ideas create discussion --under P/N --title "争议点" --summary "分歧摘要" --file discussion.md
ideas update P/D --expect REV --file revised.md
```

课题用 --empty 跳过起始卡，课题状态独立。导入先看 existed 和 unresolved，保留原引用。无稿可用 --title 创建 Idea。论文先查重，有记录直接关联，无 arXiv 可用 --id ID --title 标题。工作和讨论可省略摘要或文件，挂在研究课题的 Idea 或 Work 下。讨论只更新标题、正文或摘要。

用户要求留版时从 Idea 派生，只有 Work 确实促成大改才加 --trigger W。版本已存在时用 link 补关联。link 加 --remove 仅断开对应关系。

```sh
ideas create idea --from P/N --title "新方案" --trigger W
ideas link P/N --trigger W
ideas collapse P/N --expand
```

## 安全写回

context 的 body 是纯正文，context 是只读背景，rev 是本次读取的 REV。只将局部修订后的完整 body 传给 --file，保留排版和 ideas-result 回传块，不混入元数据或上下文。轻改省略 --file。--metric 可重复，整体替换指标列表，传全要保留的项，明确清空才用 --clear-metrics。

```sh
ideas update P/N --expect REV --file revised.md --summary "同步后的主张"
ideas update P/W --expect REV --result "已核实结果" --metric "指标=实测值|变化"
ideas update P/N --expect REV --status abandoned --failure "原因、依据及值得重看的条件"
```

Idea 和 Work 新写仅用 active 进行中、merged 已采纳、abandoned 已放弃，采纳和放弃遵循用户决定。创建时放弃、首次或重新放弃须传非空 --failure。仍处于放弃状态时重复指定 abandoned 可沿用已有非空原因，不能显式清空。历史 promising 表示有希望，paused 表示暂停，保留原值。

冲突退出码 3，保留候选稿。重读最新正文，与原稿、候选稿三方合并，用新 rev 写回。互斥主张保留原文和另一意见及出处，报告分歧。部分失败先核对已保存项，避免重复写入。

## 实验交接

```sh
ideas handoff P/W --out task.md --json
ideas record P/W --file result.md --json
ideas update P/N --expect REV --file revised.md --review KEY
```

每次 handoff 固定方案快照和独立轮次，导出不代表启动。服务器按授权执行，result.md 首行原样复制 task.md 的 ideas-run 注释，只回传本轮报告。首段写关键结果或异常，再交代实际执行、对照口径、数字、配置和日志位置，大文件留在服务器。

record 只归入原 Work，同轮相同内容去重，差异稿并存。标识不匹配时保留文件并核对来源。按 ideas 和 pending 重读最新方案，对照快照说明结论适用范围。实际复核后才给对应 Idea 传 --review KEY，可重复。判断尚未处理时保留待复核项。
