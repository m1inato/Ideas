import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppSettings,
  BranchContext,
  CanvasPatch,
  CanvasViewport,
  ChangeRecord,
  ConfirmOptions,
  CreateNodeInput,
  CreateNodeResult,
  ExternalChange,
  FileTreeNode,
  GitCommitDetail,
  GitFileVersions,
  GitRepoSummary,
  ImportPaperResult,
  ListDirResult,
  MediaAttachment,
  MutationResult,
  NodePatch,
  PaperPatch,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  RepoRef,
  ResearchNode,
  RevertResult,
  SaveNodeResult,
  SavePaperIdeaInput,
  SavePaperResult,
  StylePreset,
  ThemeMode
} from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

const themeArg = process.argv.find((a) => a.startsWith('--ideas-theme='))
const initialTheme = (themeArg ? themeArg.slice('--ideas-theme='.length) : 'dark') as 'dark' | 'light' | 'sepia'
const styleArg = process.argv.find((a) => a.startsWith('--ideas-style='))
const initialStyle = (styleArg ? styleArg.slice('--ideas-style='.length) : 'classic') as StylePreset

export const ideasApi = {
  /** Theme & visual style resolved by the main process before the first paint (no flash) */
  initialTheme,
  initialStyle,

  agentPaths: () => invoke<{ cli: string; skill: string }>('agent:paths'),

  // Settings
  getSettings: () => invoke<AppSettings>('settings:get'),
  setTheme: (theme: ThemeMode) => invoke<AppSettings>('settings:setTheme', theme),
  setStyle: (style: StylePreset) => invoke<AppSettings>('settings:setStyle', style),
  setShowCardMedia: (value: boolean) => invoke<AppSettings>('settings:setShowCardMedia', value),
  pickVault: () => invoke<AppSettings | null>('settings:pickVault'),
  pickShiori: () => invoke<AppSettings | null>('settings:pickShiori'),

  // Native dialogs
  confirm: (opts: ConfirmOptions) => invoke<number>('dialog:confirm', opts),

  // Shell & clipboard
  openPath: (absPath: string) => invoke<void>('shell:openPath', absPath),
  showInFolder: (absPath: string) => invoke<void>('shell:showInFolder', absPath),
  openExternal: (url: string) => invoke<void>('shell:openExternal', url),
  openInVSCode: (absPath: string) => invoke<boolean>('shell:openInVSCode', absPath),
  copyText: (text: string) => invoke<boolean>('clipboard:write', text),
  readClipboard: () => invoke<string>('clipboard:read'),
  nativeEdit: (action: 'undo' | 'redo') => invoke<void>('edit:native', action),
  onEditAction: (cb: (action: 'undo' | 'redo') => void): (() => void) => {
    const handler = (_e: unknown, action: 'undo' | 'redo'): void => cb(action)
    ipcRenderer.on('app:editAction', handler)
    return () => {
      ipcRenderer.removeListener('app:editAction', handler)
    }
  },

  // Papers
  listPapers: () => invoke<PaperRecord[]>('papers:list'),
  getPaperSummary: (paperId: string) => invoke<string | null>('papers:getSummary', paperId),
  savePaper: (input: SavePaperIdeaInput, baseRev: string) =>
    invoke<SavePaperResult>('papers:save', input, baseRev),
  patchPaper: (paperId: string, patch: PaperPatch) => invoke<PaperRecord>('papers:patch', paperId, patch),
  importArxiv: (raw: string) => invoke<ImportPaperResult>('papers:importArxiv', raw),
  importPdf: (bytes: Uint8Array, fileName: string) => invoke<ImportPaperResult>('papers:importPdf', bytes, fileName),

  // Projects
  listProjects: () => invoke<ProjectRecord[]>('projects:list'),
  getProject: (projectId: string) => invoke<ProjectRecord | null>('projects:get', projectId),
  createProject: (input: { title: string; kind?: ProjectKind; coreIdea?: string; status?: ProjectStatus; papers?: string[] }) =>
    invoke<ProjectRecord>('projects:create', input),
  updateProject: (
    projectId: string,
    patch: { title?: string; description?: string; coreIdea?: string; status?: ProjectStatus; papers?: string[]; tags?: string[] }
  ) => invoke<ProjectRecord>('projects:update', projectId, patch),
  bindRepo: (projectId: string) => invoke<ProjectRecord | null>('projects:bindRepo', projectId),
  trustRepo: (projectId: string) => invoke<ProjectRecord | null>('projects:trustRepo', projectId),
  unbindRepo: (projectId: string) => invoke<ProjectRecord>('projects:unbindRepo', projectId),
  deleteProject: (projectId: string) => invoke<boolean>('projects:delete', projectId),
  saveProjectAsset: (projectId: string, bytes: Uint8Array, ext: string, nameHint?: string) =>
    invoke<string>('projects:saveAsset', projectId, bytes, ext, nameHint),
  pickMediaAsset: (projectId: string) => invoke<MediaAttachment | null>('projects:pickMedia', projectId),

  // Nodes & canvas (all return the ChangeRecord used for undo / redo)
  importIdea: (project: string, file: File, position: CreateNodeInput['position']) =>
    invoke<CreateNodeResult & { existed: boolean }>('nodes:import', project, webUtils.getPathForFile(file), position),
  createNode: (input: CreateNodeInput) => invoke<CreateNodeResult>('nodes:create', input),
  patchNode: (projectId: string, nodeId: string, patch: NodePatch, label?: string) =>
    invoke<MutationResult>('nodes:patch', projectId, nodeId, patch, label),
  preserveDraft: (node: ResearchNode, expect: string) => invoke<string>('nodes:draft', node, expect),
  saveNode: (projectId: string, node: ResearchNode, baseRev: string) =>
    invoke<SaveNodeResult>('nodes:save', projectId, node, baseRev),
  compileBranchContext: (projectId: string, nodeId: string) => invoke<BranchContext>('nodes:compileContext', projectId, nodeId),
  updateCanvas: (projectId: string, patch: CanvasPatch, label?: string) =>
    invoke<MutationResult>('canvas:update', projectId, patch, label),
  setViewport: (projectId: string, viewport: CanvasViewport) => invoke<void>('canvas:setViewport', projectId, viewport),
  deleteCanvasItems: (projectId: string, items: { nodeIds?: string[]; paperIds?: string[]; sectionIds?: string[] }) =>
    invoke<MutationResult>('canvas:deleteItems', projectId, items),
  revertChange: (projectId: string, record: ChangeRecord) => invoke<RevertResult>('history:revert', projectId, record),

  // Git (by repository reference, never by raw path)
  gitSummary: (ref: RepoRef, limit?: number) => invoke<GitRepoSummary>('git:summary', ref, limit),
  gitCommitDetail: (ref: RepoRef, hash: string) => invoke<GitCommitDetail>('git:commitDetail', ref, hash),
  gitFileVersions: (ref: RepoRef, hash: string, filePath: string, origPath?: string) =>
    invoke<GitFileVersions>('git:fileVersions', ref, hash, filePath, origPath),
  gitInit: (ref: RepoRef) => invoke<GitRepoSummary>('git:init', ref),
  gitCommit: (ref: RepoRef, message: string, files?: string[]) =>
    invoke<{ committed: boolean; output: string }>('git:commit', ref, message, files),
  gitCreateBranch: (ref: RepoRef, name: string, startPoint?: string) => invoke<string>('git:createBranch', ref, name, startPoint),
  gitCheckout: (ref: RepoRef, branch: string) => invoke<string>('git:checkout', ref, branch),
  gitWriteFile: (ref: RepoRef, relPath: string, content: string, original: string) => invoke<boolean>('git:writeFile', ref, relPath, content, original),

  // Files in a project's bound folder
  listDir: (projectId: string, relDir = '') => invoke<ListDirResult>('fs:listDir', projectId, relDir),
  searchFiles: (projectId: string, query: string) => invoke<FileTreeNode[]>('fs:search', projectId, query),
  readRepoFile: (projectId: string, relPath: string) =>
    invoke<{ content: string; isBinary: boolean; size: number; tooLarge?: boolean }>('fs:readFile', projectId, relPath),
  writeRepoFile: (projectId: string, relPath: string, content: string) => invoke<boolean>('fs:writeFile', projectId, relPath, content),

  onExternalChange: (cb: (change: ExternalChange) => void): (() => void) => {
    const handler = (_e: unknown, change: ExternalChange): void => cb(change)
    ipcRenderer.on('vault:externalChanged', handler)
    return () => {
      ipcRenderer.removeListener('vault:externalChanged', handler)
    }
  },

  fileUrl: (absPath: string): string => `ideas-file://local/?path=${encodeURIComponent(absPath)}`
}

contextBridge.exposeInMainWorld('ideas', ideasApi)

export type IdeasApi = typeof ideasApi
