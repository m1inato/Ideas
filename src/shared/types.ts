export type ThemeMode = 'sepia' | 'dark'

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

export type ProposalAction = 'freeze' | 'unfreeze' | 'adopt' | 'abandon' | 'keep' | 'branch' | 'revisit' | 'review'

export interface DecisionEntry {
  at: string
  action: string
  note?: string
  proposals?: NodeProposal[]
  chosen?: number
  previousJudgment?: string
  judgment?: string
}

export interface NodeProposal {
  id?: string
  topic?: string
  title?: string
  author?: string
  action: ProposalAction
  summary: string
  basis?: string[]
  createdAt: string
}

export interface AppSettings {
  vaultPath: string
  shioriPath: string
  theme: ThemeMode
  /** Show image / video thumbnails on canvas cards (otherwise only an attachment count) */
  showCardMedia: boolean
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
  /** Shiori PDF, or a PDF imported into Vault/papers/files */
  pdfPath?: string
  /** Shiori summary.md exists — load it lazily with getPaperSummary() */
  hasShioriSummary: boolean
  // Structured Idea fields stored in Vault/papers/<id>.md
  idea: PaperIdeaFields
  notesBody: string
  hasVaultNote: boolean
  vaultFilePath?: string
  updatedAt?: string
  /** Content hash of the vault note ('' when there is no note yet) — used for conflict detection */
  rev: string
}

export interface MetricEntry {
  key: string
  value: string
  delta?: string
}

export interface MediaAttachment {
  label: string
  /** Relative to the project folder (e.g. assets/rollout.mp4) or an http(s) link */
  path: string
  kind: 'image' | 'video' | 'link'
}

export interface ResearchNode {
  id: string
  projectId: string
  title: string
  type: NodeType
  status: NodeStatus
  /** Visual & agent-level pause orthogonal to status: keeps history/status intact while signalling not to expand right now */
  frozen?: boolean
  /** Concise 1–3 sentence current judgment maintained by Agent on an Idea */
  judgment?: string
  judgmentAt?: string
  /** Pending Agent suggestion awaiting researcher decision */
  proposal?: NodeProposal
  parents: string[]
  /** Work nodes whose results/findings triggered this Idea revision (rendered as dashed arrows, kept separate from solid `parents`) */
  triggeredBy?: string[]
  papers: string[]
  gitBranch?: string
  gitCommit?: string
  failureReason?: string
  metrics: MetricEntry[]
  media: MediaAttachment[]
  body: string
  filePath: string
  createdAt: string
  updatedAt: string
  /** Legacy creation stamp if explicitly recorded (never the mtime fallback). */
  authoredAt?: string
  /** Content hash of the .md file this node was read from — used for conflict detection */
  rev: string
  /** Frontmatter keys Ideas does not know about (round-tripped untouched) */
  extra?: Record<string, unknown>
}

export interface CanvasNodePosition {
  x: number
  y: number
}

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}

export interface CanvasState {
  positions: Record<string, CanvasNodePosition>
  pinnedPapers: string[]
  collapsedNodes: string[]
  sections?: CanvasSection[]
  direction?: 'LR' | 'TB'
  viewport?: CanvasViewport
}

export type ProjectStatus = 'idea' | 'exploring' | 'experimenting' | 'writing' | 'paused' | 'done'

export type ProjectKind = 'research' | 'mindmap'

export interface FileTreeNode {
  name: string
  path: string
  relPath: string
  isDir: boolean
  ext: string
}

export interface ListDirResult {
  entries: FileTreeNode[]
  /** Number of entries not returned because the directory is very large */
  truncated: number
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
  /** The bound code folder was chosen by the user in this app (or explicitly authorised) */
  repoTrusted: boolean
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
  isBinary: boolean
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
  /** Source path of a rename / copy */
  origPath?: string
  untracked: boolean
  /** Untracked directory collapsed by git (path ends with "/") */
  isDir: boolean
  /** Why this file is not pre-selected for a commit */
  flag?: 'secret' | 'large' | 'artifact'
  sizeBytes?: number
}

export interface GitRepoSummary {
  isRepo: boolean
  repoPath: string
  branch: string
  detached: boolean
  headHash: string
  headShortHash: string
  branches: string[]
  dirtyFiles: GitStatusFile[]
  commits: GitCommitInfo[]
  error?: string
  /** The folder is bound but has not been authorised for access on this machine */
  needsTrust?: boolean
}

export interface GitCommitFile {
  status: string
  path: string
  origPath?: string
  additions?: number
  deletions?: number
}

export interface GitCommitDetail {
  hash: string
  shortHash: string
  subject: string
  body: string
  author: string
  date: string
  files: GitCommitFile[]
}

/** Which repository a git call targets: the notes vault, or a project's bound code folder */
export type RepoRef = { kind: 'vault' } | { kind: 'code'; projectId: string }

export interface CreateNodeInput {
  failureReason?: string
  deriveFrom?: string
  sourcePath?: string
  sourceAssets?: Record<string, string>
  unresolved?: string[]
  summary?: string
  result?: string
  projectId: string
  title: string
  type: NodeType
  status?: NodeStatus
  parents?: string[]
  triggeredBy?: string[]
  papers?: string[]
  gitBranch?: string
  gitCommit?: string
  metrics?: MetricEntry[]
  body?: string
  media?: MediaAttachment[]
  position?: CanvasNodePosition
}

/** Field-level node update. `null` removes an optional field. */
export interface NodeFieldsPatch {
  title?: string
  type?: NodeType
  status?: NodeStatus
  frozen?: boolean
  judgment?: string | null
  judgmentAt?: string | null
  proposal?: NodeProposal | null
  body?: string
  gitBranch?: string | null
  gitCommit?: string | null
  failureReason?: string | null
  metrics?: MetricEntry[]
  media?: MediaAttachment[]
}

export interface NodePatch {
  resolveProposal?: number | 'dismiss'
  /** Restrict resolveProposal / dismiss to a single decision topic so sibling independent decisions stay intact */
  proposalTopic?: string
  /** Replace an existing pending proposal by id (or 1-based index) */
  replaceProposal?: string
  /** Silently drop an expired/superseded proposal by id (or 'all') without logging a researcher decision */
  dropProposal?: string
  decisionNote?: string
  expect?: string
  review?: string[]
  summary?: string
  result?: string | null
  set?: NodeFieldsPatch
  addParents?: string[]
  removeParents?: string[]
  addTriggers?: string[]
  removeTriggers?: string[]
  addPapers?: string[]
  removePapers?: string[]
}

/** Field-level canvas update — untouched fields are never rewritten from stale renderer state */
export interface CanvasPatch {
  positions?: Record<string, CanvasNodePosition | null>
  upsertSections?: CanvasSection[]
  removeSections?: string[]
  pinPapers?: string[]
  unpinPapers?: string[]
  collapse?: string[]
  expand?: string[]
  direction?: 'LR' | 'TB'
  viewport?: CanvasViewport
}

export interface NodeChange {
  id: string
  /** null: the node did not exist before the change */
  before: ResearchNode | null
  /** null: the node was deleted; otherwise carries the rev written to disk */
  after: ResearchNode | null
}

/** Exactly what one user action changed on disk — the unit of undo / redo */
export interface ChangeRecord {
  projectId: string
  label: string
  nodes: NodeChange[]
  canvas?: { before: CanvasState; after: CanvasState }
}

export interface MutationResult {
  record: ChangeRecord
  project: ProjectRecord
  /** Populated when resolving a `branch` proposal creates a new derived Idea node */
  createdNodeId?: string
}

export interface CreateNodeResult extends MutationResult {
  nodeId: string
}

export interface RevertResult {
  /** The inverse change (push it on the opposite stack) */
  record: ChangeRecord
  /** Titles of nodes that were modified elsewhere after the action and therefore left alone */
  conflicts: string[]
  project: ProjectRecord
}

export type SaveNodeResult =
  | ({ ok: true } & MutationResult)
  | { ok: false; conflict: true; current: ResearchNode; candidate?: string }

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

export interface PaperPatch {
  expectedIdea?: Partial<PaperIdeaFields>
  idea?: Partial<PaperIdeaFields>
  tags?: string[]
  notesBody?: string
}

export type SavePaperResult =
  | { ok: true; paper: PaperRecord }
  | { ok: false; conflict: true; current: PaperRecord; candidate: string }

export interface ImportPaperResult {
  paper: PaperRecord
  /** The paper was already in the library — nothing was overwritten */
  existed: boolean
}

export interface BranchContext {
  markdown: string
  related?: string
  pending?: string[]
  tokens: number
}

export type PromptKind = 'prompt' | 'skill'

export interface PromptRecord {
  id: string
  title: string
  kind: PromptKind
  tags: string[]
  pinned: boolean
  sourcePath?: string
  body: string
  filePath: string
  createdAt: string
  updatedAt: string
  rev: string
}

export interface SavePromptInput {
  id?: string
  title: string
  kind: PromptKind
  tags: string[]
  pinned?: boolean
  sourcePath?: string
  body: string
}

export interface ExternalChange {
  papers: boolean
  prompts?: boolean
  projects: string[] | 'all'
}

export type AgentDocKey = 'skill' | 'research'

export interface AgentDocsState {
  cliPath: string
  skillPath: string
  researchPath: string
  cliDocPath: string
  skill: string
  research: string
  cliDoc: string
  skillCustomized: boolean
  researchCustomized: boolean
}

export interface ConfirmOptions {
  message: string
  detail?: string
  buttons: string[]
  defaultId?: number
  cancelId?: number
  type?: 'none' | 'info' | 'warning' | 'question'
}
