# Ideas

面向人工智能 / 具身智能 / LLM 研究者的 macOS 本地优先研究工作台：整合 **Idea 与研究课题总表**、**Shiori 论文库**、**无限画布分支探索**、**右侧全高可视化 Git 边栏** 与 **内置 VS Code (Monaco) Diff 编辑器**。

## 核心工作流

1. **Idea 与研究课题总表（`⌘1`）**
   - 表格每一行对应一个研究课题或 Idea，直接记录状态（`Idea 灵感` / `调研中` / `实验中` / `论文撰写` / `暂停` / `已完成`）、一句话核心 Idea（单击即编辑）、关联的 Shiori 论文、画布节点统计与核心指标、绑定代码仓。
   - **单击表格任意一行**直接进入该课题的「研究画布 + 右侧 Git 边栏」。
   - 内置 **`Shiori 已读论文`** 子页：只读同步 `~/Documents/Shiori/papers/` 元数据与导读摘要，支持通过 arXiv 编号独立导入，记录 Core Idea 与 Limitations/Gap，并可一键「立项到画布」转为研究课题。

2. **研究画布 + 右侧全高可视化 Git（`⌘2`）**
   - **中间无限画布**：基于 React Flow + Dagre 自动布局，卡片直接展示 Markdown 正文摘要、指标芯片与 Git Commit 徽章；双击卡片弹出双栏 Markdown + KaTeX 编辑器；支持可缩放阶段分组框（Section）；选中连线按 `Delete` 可断开上游上下文，按 `⇧⌘C` 复制当前分支完整上游路径与论文 Idea 给任意 LLM Agent。
   - **右侧可视化 Git 边栏（`⌘\`）**：专注展示完整的 SVG 分支泳道 Commit Graph（支持切换「实验代码仓 Git」与「笔记库 Vault Git」），与画布节点双向锚定。
   - **VS Code (Monaco) Diff 编辑器**：双击右侧 Git 列表任意 Commit 或点「打开 Diff 编辑器」，弹出大窗口并排/行内 Diff 视图，左侧展示变更文件树，支持直接切换「编辑工作区 Diff」就地修改代码并 `⌘S` 保存到磁盘，也可一键在外部 VS Code 打开。

## 本地存储目录

默认位于 `~/Documents/ResearchVault/`（可在应用右上角设置中修改）：

```text
~/Documents/ResearchVault/
├── papers/                  # 论文 Idea 笔记（Markdown + YAML Frontmatter）
└── projects/
    └── <project-slug>/
        ├── project.yaml     # 课题名称、核心 Idea、状态、关联论文与绑定代码仓
        ├── canvas.json      # 无限画布坐标、分组框与固定论文列表
        └── nodes/           # 每个假设 / 讨论 / 实验节点一个独立 .md 文件
```

## 运行与打包

```bash
npm install
npm run dev       # 开发模式启动 macOS 桌面应用
npm run typecheck # TypeScript 类型检查
npm run build     # 编译主进程 / 预加载 / 渲染进程
npm run pack      # 打包 macOS .app 到 dist/mac-arm64/Ideas.app
```
