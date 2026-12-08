import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppSettings,
  CanvasState,
  CreateNodeInput,
  FileTreeNode,
  GitCommitDetail,
  GitFileVersions,
  GitRepoSummary,
  PaperRecord,
  ProjectKind,
  ProjectRecord,
  ProjectStatus,
  ResearchNode,
  SavePaperIdeaInput
} from '../shared/types'

export const ideasApi = {
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('settings:save', patch),

  pickFolder: (title?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:pickFolder', title),
  pickMedia: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickMedia'),

  openPath: (filePath: string): Promise<string> => ipcRenderer.invoke('shell:openPath', filePath),
  showInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('shell:showInFolder', filePath),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: (): Promise<string> => ipcRenderer.invoke('clipboard:read'),

  listPapers: (): Promise<PaperRecord[]> => ipcRenderer.invoke('papers:list'),
  savePaperIdea: (input: SavePaperIdeaInput): Promise<PaperRecord> =>
    ipcRenderer.invoke('papers:saveIdea', input),
  fetchArxiv: (
    rawInput: string
  ): Promise<{
    id: string
    title: string
    authors: string[]
    year: string
    arxiv: string
    abstract: string
  }> => ipcRenderer.invoke('papers:fetchArxiv', rawInput),

  listProjects: (): Promise<ProjectRecord[]> => ipcRenderer.invoke('projects:list'),
  createProject: (input: {
    title: string
    kind?: ProjectKind
    description?: string
    coreIdea?: string
    status?: ProjectStatus
    papers?: string[]
    tags?: string[]
    gitRepoPath?: string
  }): Promise<ProjectRecord> => ipcRenderer.invoke('projects:create', input),
  updateProject: (
    projectId: string,
    patch: {
      title?: string
      description?: string
      coreIdea?: string
      status?: ProjectStatus
      papers?: string[]
      tags?: string[]
      gitRepoPath?: string
    }
  ): Promise<ProjectRecord> => ipcRenderer.invoke('projects:update', projectId, patch),
  deleteProject: (projectId: string): Promise<boolean> =>
    ipcRenderer.invoke('projects:delete', projectId),

  saveCanvas: (projectId: string, canvas: CanvasState): Promise<boolean> =>
    ipcRenderer.invoke('canvas:save', projectId, canvas),
  saveProjectImageAsset: (
    projectId: string,
    bytes: Uint8Array,
    ext?: string
  ): Promise<string> => ipcRenderer.invoke('projects:saveImageAsset', projectId, bytes, ext),
  restoreProjectSnapshot: (
    projectId: string,
    nodes: ResearchNode[],
    canvas: CanvasState
  ): Promise<ProjectRecord> =>
    ipcRenderer.invoke('projects:restoreSnapshot', projectId, nodes, canvas),

  createNode: (input: CreateNodeInput): Promise<ResearchNode> =>
    ipcRenderer.invoke('nodes:create', input),
  updateNode: (node: ResearchNode): Promise<ResearchNode> =>
    ipcRenderer.invoke('nodes:update', node),
  deleteNode: (projectId: string, nodeId: string): Promise<boolean> =>
    ipcRenderer.invoke('nodes:delete', projectId, nodeId),
  compileBranchContext: (projectId: string, targetNodeId: string): Promise<string> =>
    ipcRenderer.invoke('nodes:compileContext', projectId, targetNodeId),

  getGitSummary: (repoPath: string, limit?: number): Promise<GitRepoSummary> =>
    ipcRenderer.invoke('git:summary', repoPath, limit),
  getGitCommitDetail: (repoPath: string, hash: string): Promise<GitCommitDetail> =>
    ipcRenderer.invoke('git:commitDetail', repoPath, hash),
  initGitRepo: (repoPath: string): Promise<GitRepoSummary> =>
    ipcRenderer.invoke('git:init', repoPath),
  commitAll: (repoPath: string, message: string): Promise<{ committed: boolean; output: string }> =>
    ipcRenderer.invoke('git:commitAll', repoPath, message),
  createGitBranch: (repoPath: string, branchName: string, startPoint?: string): Promise<string> =>
    ipcRenderer.invoke('git:createBranch', repoPath, branchName, startPoint),
  checkoutGitRef: (repoPath: string, ref: string): Promise<string> =>
    ipcRenderer.invoke('git:checkout', repoPath, ref),
  getGitCommitFileVersions: (
    repoPath: string,
    hash: string,
    filePath: string
  ): Promise<GitFileVersions> =>
    ipcRenderer.invoke('git:commitFileVersions', repoPath, hash, filePath),
  writeRepoFile: (repoPath: string, filePath: string, content: string): Promise<boolean> =>
    ipcRenderer.invoke('git:writeRepoFile', repoPath, filePath, content),
  openInVSCode: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:openInVSCode', targetPath),

  listDirTree: (rootPath: string, maxDepth?: number): Promise<FileTreeNode[]> =>
    ipcRenderer.invoke('fs:listTree', rootPath, maxDepth),
  readLocalFile: (
    rootPath: string,
    relPath: string
  ): Promise<{ content: string; isBinary: boolean; size: number; tooLarge?: boolean }> =>
    ipcRenderer.invoke('fs:readFile', rootPath, relPath),
  writeLocalFile: (rootPath: string, relPath: string, content: string): Promise<boolean> =>
    ipcRenderer.invoke('fs:writeFile', rootPath, relPath, content),

  onExternalChange: (cb: () => void): (() => void) => {
    const handler = () => cb()
    ipcRenderer.on('vault:externalChanged', handler)
    return () => ipcRenderer.removeListener('vault:externalChanged', handler)
  },

  fileUrl: (absPath: string): string => `ideas-file://local/?path=${encodeURIComponent(absPath)}`
}

contextBridge.exposeInMainWorld('ideas', ideasApi)

export type IdeasApi = typeof ideasApi
