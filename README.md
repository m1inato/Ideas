# Ideas

Ideas 是本地优先的 macOS 研究工作台。课题总表、研究画布、Shiori 论文抽屉、Markdown 与 KaTeX 编辑器、Git 侧栏和 Monaco Diff 共用本机文件。研究者维护值得保留的关系和版本，Agent 在原会话整理正文、证据与交接。

[使用说明](使用说明.md) · [共享 Skill](skills/ideas/SKILL.md) · [CLI 入口](bin/ideas)

## 从画布到会话

把 Markdown 拖进课题，或让 Agent 导入。右侧留新方案，下方开工作，论文与想法之间的虚线可从任一端拖出。卡片显示主张、工作目标或回传首段。新工作无执行记录时按未运行处理。双击看原文、停止原因、草稿出处和待复核工作。设置中的「复制给 Agent 的接手说明」提供本机可用的 CLI 和 Skill 路径。Git 侧栏第一次收起，之后记住选择。

## CLI

打包后直接调用 Ideas.app/Contents/Resources/ideas，源码目录执行 npm run build 后可调用 bin/ideas。下文以 ideas 代称。所有命令支持 --json。默认使用 macOS Ideas 的 settings.json 和默认目录。隔离库使用 --vault PATH 或 IDEAS_VAULT，Shiori 可用 --shiori PATH 或 IDEAS_SHIORI 指向指定目录，显式切换 Vault 后默认查找其下的 Shiori。CLI 不启动窗口，不初始化库，不提交 Git。

~~~sh
ideas list
ideas list --project online
ideas list --papers
ideas list --reviews --project online
ideas create idea --project online --file report.md --summary "一句核心主张"
ideas brief online/n03 --json
ideas read online/n03 --json
ideas context online/n03 --json
ideas read --paper paper-id --json
ideas link online/n03 --paper paper-id
ideas link online/n03 --paper paper-id --remove
ideas create idea --from online/n03 --title "保留的另一版"
ideas create work --under online/n03 --title "比较两种方法" --file plan.md
ideas link online/n09 --parent n05
ideas create discussion --under online/n03 --title "审稿意见与反例" --summary "记录关键质疑"
ideas create idea --from online/n03 --trigger online/n07 --title "实验后的修正版" --file v2.md
ideas handoff online/n07 --out task.md
ideas handoff online/n07 --out task-full.md --full
ideas record online/n07 --file result.md --json
ideas update online/n03 --file revised.md --expect "$REV" --review "$KEY"
~~~

节点可写完整 ID（文件名去掉 .md）或编号简写 n03，课题 ID 大小写不敏感，`ideas <命令> --help` 显示该命令的用法。先用 brief 了解判断与进展，用 read 单独读取卡片与历史决定，需完整分支时才用 context。read 和 context 的 body 仅含当前正文，context 是只读关联材料，rev 是文件指纹；只有待复核建议或复核记录变化时，旧 rev 仍可写入。把修订后的 body 写到单独文件并传回对应 rev。更新主张可加 --summary，普通修订省略 --review。归档后复核写回用 pending 中实际处理过的键，多个键重复传 --review。重复导入同一原稿返回已有 ID。同轮相同回传去重，不同内容保留为差异稿。task.md 默认只带本 Work、所属 Idea 原文和精简背景，不含本机路径，--full 附整条分支。

节点与画布由 App 和 CLI 共享跨进程锁。保存前复核内容，临时文件原子替换。旧版修订返回非零退出码与当前指纹、候选稿位置。冲突时读取新稿再合并。部分成功时先核对已保存路径。导出文件须选未占用的路径。重命名或删除交接目标后保留回传原件，先核对下发身份。用第三方编辑器时避免在保存同一瞬间写入同一份文件，外部编辑器不参与锁。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `⌘P` | 全局搜索（课题、节点正文、论文笔记、作者、标签，支持中文） |
| `⌘1` / `⌘2` | 总表 / 画布 |
| `⌘\` | 显示 / 隐藏右侧边栏 |
| `Enter` / `Tab` / `⇧Tab` | 向下开展或推进工作 / 向右派生新方案或并行工作 / 在工作卡触发下一轮想法（在想法卡建同级节点） |
| `D` / `F` / `Space` | 挂独立讨论卡（Idea 上方、Work 左右侧） / 聚焦阅读当前卡（再按 `F` 或 `Esc` 恢复） / 打开详情 |
| `⌘G` | 把选中的卡片打包成分组 |
| `⌘F` / `⌘K` | 画布内搜索并跳转 |
| `⌘Z` / `⇧⌘Z` | 撤销 / 重做（只回退这一步改动过的文件；之后被外部修改过的节点会保持不变并提示） |
| `⇧⌘V` | 把剪贴板内容粘贴为子节点 |
| `⇧⌘C` | 复制当前正文、上游、文献、证据和待复核项给 AI |

## 本地存储目录

默认位于 `~/Documents/ResearchVault/`（可在设置中修改）：

```text
~/Documents/ResearchVault/
├── papers/                  # 论文 Idea 笔记（Markdown + YAML Frontmatter）
│   └── files/               # 拖入 / 导入的 PDF
└── projects/
    └── <project-folder>/    # 文件夹名就是课题 ID
        ├── project.yaml     # 课题名称、核心 Idea、状态、关联论文与绑定代码仓
        ├── canvas.json      # 画布坐标、分组框、固定论文与视口
        ├── handoffs/        # 导出任务的本机快照，独立于 Git
        ├── assets/          # 粘贴 / 拖入的图片、视频与附件
        └── nodes/           # 每个节点一个 .md 文件，文件名就是节点 ID
```

- 文件名即 ID：复制一个节点文件会得到一个新节点；在 Finder 里重命名节点文件，子节点连线会自动跟随。
- 正文修改保留未知字段与用户排版。新想法与工作沿用 hypothesis 和 experiment 类型，保留旧讨论和里程碑。导入的作者原稿整体作为正文，YAML 不会接管目标节点的关系。
- 删除课题 / 节点会移到系统废纸篓。

## 安全

- 应用窗口只会显示应用本身：Markdown 里的链接用系统浏览器打开，拖放文件不会让窗口跳转；渲染进程运行在沙箱中，打包版本带 CSP。
- 渲染进程不能指定任意路径读写文件：代码目录只有在你通过文件夹选择器选中（或在授权对话框中确认）后才能访问；从其他电脑同步来的 `project.yaml` 里的路径需要重新授权一次。

## 开发

```bash
npm ci
npm run dev       # 开发模式启动
npm run typecheck # TypeScript 类型检查（含测试）
npm test          # Vitest 单元测试（Vault、论文、Git、路径安全、搜索、Markdown）
npm run build     # 编译主进程 / 预加载 / 渲染进程
npm run pack      # 打包 macOS .app 到 dist/mac-arm64/Ideas.app
```

开发需要 Node 22+ 与 git。macOS 本地构建可在打包后运行 codesign --force --deep --sign - dist/mac-arm64/Ideas.app。
