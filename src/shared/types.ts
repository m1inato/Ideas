export type ThemeMode = 'system' | 'light' | 'dark' | 'sepia'

export type MainViewMode = 'papers' | 'canvas'

export interface CanvasSection {
  id: string
  title: string
  color: 'blue' | 'green' | 'amber' | 'purple' | 'neutral'
  x: number
  y: number
  width: number
  height: number
}

export type NodeType = 'hypothesis' | 'discussion' | 'experiment' | 'milestone'

export type NodeStatus = 'active' | 'promising' | 'paused' | 'abandoned' | 'merged'

export interface AppSettings {
  vaultPath: string
  shioriPath: string
  theme: ThemeMode
}

export interface PaperIdeaFields {
  coreProblem: string
  keyMechanism: string
  limitations: string
  reusableComponents: string
}

export interface PaperRecord {
  id: string
  source: 'shiori' | 'vault'
  title: string
  titleZh?: string
  authors: string[]
  venue?: string
  year?: string
  arxiv?: string
  abstract?: string
  tags: string[]
  progress?: number
  // Shiori local asset paths (read-only)
  shioriDir?: string
  thumbPath?: string
  pdfPath?: string
  shioriSummary?: string
  // Structured Idea fields stored in Vault/papers/<id>.md
  idea: PaperIdeaFields
  notesBody: string
  hasVaultNote: boolean
  vaultFilePath?: string
  updatedAt?: string
}

export interface MetricEntry {
  key: string
  value: string
  delta?: string
}

export interface MediaAttachment {
  label: string
  path: string
  kind: 'image' | 'video' | 'link'
}

export interface ResearchNode {
  id: string
  projectId: string
  title: string
  type: NodeType
  status: NodeStatus
  parents: string[]
  papers: string[]
  gitBranch?: string
  gitCommit?: string
  wandbUrl?: string
  failureReason?: string
  metrics: MetricEntry[]
  media: MediaAttachment[]
  body: string
  filePath: string
  createdAt: string
  updatedAt: string
}

export interface CanvasNodePosition {
  x: number
  y: number
}

export interface CanvasState {
  positions: Record<string, CanvasNodePosition>
  pinnedPapers: string[]
  collapsedNodes: string[]
  sections?: CanvasSection[]
  direction?: 'LR' | 'TB'
  viewport?: { x: number; y: number; zoom: number }
}

export type ProjectStatus = 'idea' | 'exploring' | 'experimenting' | 'writing' | 'paused' | 'done'

export type ProjectKind = 'research' | 'mindmap'

export interface FileTreeNode {
  name: string
  path: string
  relPath: string
  isDir: boolean
  ext: string
  children?: FileTreeNode[]
}

export interface ProjectRecord {
  id: string
  kind: ProjectKind
  title: string
  description: string
  coreIdea: string
  status: ProjectStatus
  papers: string[]
  tags: string[]
  gitRepoPath?: string
  createdAt: string
  updatedAt: string
  dirPath: string
  nodes: ResearchNode[]
  canvas: CanvasState
}

export interface GitFileVersions {
  original: string
  modified: string
  workingTree: string | null
  fileExists: boolean
}

export interface GitCommitInfo {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  date: string
  relativeDate: string
  subject: string
  refs: string[]
}

export interface GitStatusFile {
  code: string
  path: string
}

export interface GitRepoSummary {
  isRepo: boolean
  repoPath: string
  branch: string
  headHash: string
  headShortHash: string
  branches: string[]
  dirtyFiles: GitStatusFile[]
  commits: GitCommitInfo[]
  error?: string
}

export interface GitCommitDetail {
  hash: string
  shortHash: string
  subject: string
  body: string
  author: string
  date: string
  stat: string
  diff: string
  files: { status: string; path: string; additions?: number; deletions?: number }[]
}

export interface CreateNodeInput {
  projectId: string
  title: string
  type: NodeType
  status?: NodeStatus
  parents?: string[]
  papers?: string[]
  gitBranch?: string
  gitCommit?: string
  body?: string
  position?: CanvasNodePosition
}

export interface SavePaperIdeaInput {
  id: string
  title: string
  titleZh?: string
  authors?: string[]
  venue?: string
  year?: string
  arxiv?: string
  tags: string[]
  idea: PaperIdeaFields
  notesBody: string
}
