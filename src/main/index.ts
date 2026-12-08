import { execFile } from 'node:child_process'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, net, protocol, shell } from 'electron'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  AppSettings,
  CanvasState,
  CreateNodeInput,
  ProjectKind,
  ProjectStatus,
  ResearchNode,
  SavePaperIdeaInput
} from '../shared/types'
import { listDirectoryTree, readLocalTextFile, writeLocalTextFile } from './fsTree'
import {
  checkoutRef,
  commitAll,
  createBranchFrom,
  getGitCommitDetail,
  getGitCommitFileVersions,
  getGitRepoSummary,
  initGitRepo,
  writeRepoFile
} from './git'
import { loadSettings, saveSettings } from './settings'
import {
  compileBranchContextMarkdown,
  createNode,
  createProject,
  deleteNode,
  deleteProject,
  ensureVault,
  fetchArxivMetadata,
  loadPapers,
  loadProjects,
  restoreProjectSnapshot,
  saveCanvasState,
  savePaperIdea,
  saveProjectImageAsset,
  updateNode,
  updateProject
} from './vault'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ideas-file',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
])

let mainWindow: BrowserWindow | null = null
let activeWatchers: FSWatcher[] = []
let lastInternalWriteAt = 0
let notifyTimer: ReturnType<typeof setTimeout> | null = null

function markInternalWrite(): void {
  lastInternalWriteAt = Date.now()
}

function scheduleExternalChangeNotify(): void {
  if (Date.now() - lastInternalWriteAt < 700) return
  if (notifyTimer) clearTimeout(notifyTimer)
  notifyTimer = setTimeout(() => {
    notifyTimer = null
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vault:externalChanged')
    }
  }, 450)
}

function setupWatchers(): void {
  for (const w of activeWatchers) {
    try {
      w.close()
    } catch {
      // ignore
    }
  }
  activeWatchers = []

  const s = loadSettings()
  const targets = [s.vaultPath, join(s.shioriPath, 'papers')]
  for (const dir of targets) {
    if (!dir || !existsSync(dir)) continue
    try {
      const watcher = watch(dir, { recursive: true }, (_event, filename) => {
        if (!filename) return
        if (filename.includes('.git/') || filename === '.git' || filename.endsWith('.DS_Store')) {
          return
        }
        scheduleExternalChangeNotify()
      })
      activeWatchers.push(watcher)
    } catch {
      // ignore unsupported watcher paths
    }
  }
}

function getWindowBg(settings: AppSettings): string {
  const dark =
    settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
  if (settings.theme === 'sepia') return '#f6f1e7'
  return dark ? '#131315' : '#fcfdfe'
}

function createWindow(): void {
  const settings = loadSettings()
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    title: 'Ideas',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 13 },
    backgroundColor: getWindowBg(settings),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  mainWindow.on('focus', () => {
    // Lightweight sync when returning from Shiori / VS Code / Terminal
    scheduleExternalChangeNotify()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function registerProtocols(): void {
  // Safe read-only local asset loader (covers Shiori thumbnails, Vault media, local videos/images)
  protocol.handle('ideas-file', (request) => {
    try {
      const url = new URL(request.url)
      const filePath = decodeURIComponent(url.searchParams.get('path') || '')
      if (!filePath) return new Response('Missing path', { status: 400 })
      const resolved = resolve(filePath)
      if (!existsSync(resolved)) return new Response('Not found', { status: 404 })
      return net.fetch(pathToFileURL(resolved).toString())
    } catch {
      return new Response('Bad request', { status: 400 })
    }
  })
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:save', (_e, patch: Partial<AppSettings>) => {
    const next = saveSettings(patch)
    ensureVault(next.vaultPath)
    setupWatchers()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(getWindowBg(next))
    }
    return next
  })

  ipcMain.handle('dialog:pickFolder', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: title || '选择文件夹',
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle('dialog:pickMedia', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: '选择实验图片或视频附件',
      properties: ['openFile'],
      filters: [
        { name: '媒体文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle('shell:openPath', (_e, filePath: string) => {
    if (filePath && existsSync(filePath)) return shell.openPath(filePath)
    return ''
  })

  ipcMain.handle('shell:showInFolder', (_e, filePath: string) => {
    if (filePath && existsSync(filePath)) shell.showItemInFolder(filePath)
  })

  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (/^https?:/.test(url)) return shell.openExternal(url)
    return Promise.resolve()
  })

  ipcMain.handle('clipboard:write', (_e, text: string) => {
    clipboard.writeText(text)
    return true
  })

  ipcMain.handle('clipboard:read', () => clipboard.readText())

  // Papers & Shiori
  ipcMain.handle('papers:list', () => {
    const s = loadSettings()
    return loadPapers(s.vaultPath, s.shioriPath)
  })

  ipcMain.handle('papers:saveIdea', (_e, input: SavePaperIdeaInput) => {
    markInternalWrite()
    const s = loadSettings()
    return savePaperIdea(s.vaultPath, s.shioriPath, input)
  })

  ipcMain.handle('papers:fetchArxiv', (_e, rawInput: string) => fetchArxivMetadata(rawInput))

  // Projects & Nodes
  ipcMain.handle('projects:list', () => {
    const s = loadSettings()
    return loadProjects(s.vaultPath)
  })

  ipcMain.handle(
    'projects:create',
    (
      _e,
      input: {
        title: string
        kind?: ProjectKind
        description?: string
        coreIdea?: string
        status?: ProjectStatus
        papers?: string[]
        tags?: string[]
        gitRepoPath?: string
      }
    ) => {
      markInternalWrite()
      const s = loadSettings()
      return createProject(s.vaultPath, input)
    }
  )

  ipcMain.handle(
    'projects:update',
    (
      _e,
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
    ) => {
      markInternalWrite()
      const s = loadSettings()
      return updateProject(s.vaultPath, projectId, patch)
    }
  )

  ipcMain.handle('projects:delete', (_e, projectId: string) => {
    markInternalWrite()
    const s = loadSettings()
    deleteProject(s.vaultPath, projectId)
    return true
  })

  ipcMain.handle('canvas:save', (_e, projectId: string, canvas: CanvasState) => {
    markInternalWrite()
    const s = loadSettings()
    saveCanvasState(s.vaultPath, projectId, canvas)
    return true
  })

  ipcMain.handle(
    'projects:saveImageAsset',
    (_e, projectId: string, bytes: Uint8Array, ext?: string) => {
      markInternalWrite()
      const s = loadSettings()
      return saveProjectImageAsset(s.vaultPath, projectId, bytes, ext)
    }
  )

  ipcMain.handle(
    'projects:restoreSnapshot',
    (_e, projectId: string, nodes: ResearchNode[], canvas: CanvasState) => {
      markInternalWrite()
      const s = loadSettings()
      return restoreProjectSnapshot(s.vaultPath, projectId, nodes, canvas)
    }
  )

  ipcMain.handle('nodes:create', (_e, input: CreateNodeInput) => {
    markInternalWrite()
    const s = loadSettings()
    return createNode(s.vaultPath, input)
  })

  ipcMain.handle('nodes:update', (_e, node: ResearchNode) => {
    markInternalWrite()
    const s = loadSettings()
    return updateNode(s.vaultPath, node)
  })

  ipcMain.handle('nodes:delete', (_e, projectId: string, nodeId: string) => {
    markInternalWrite()
    const s = loadSettings()
    deleteNode(s.vaultPath, projectId, nodeId)
    return true
  })

  ipcMain.handle('nodes:compileContext', (_e, projectId: string, targetNodeId: string) => {
    const s = loadSettings()
    const projects = loadProjects(s.vaultPath)
    const project = projects.find((p) => p.id === projectId)
    if (!project) return ''
    const papers = loadPapers(s.vaultPath, s.shioriPath)
    return compileBranchContextMarkdown(project, targetNodeId, papers)
  })

  // Git (works for both Code Repo and Vault Repo)
  ipcMain.handle('git:summary', (_e, repoPath: string, limit?: number) =>
    getGitRepoSummary(repoPath, limit)
  )

  ipcMain.handle('git:commitDetail', (_e, repoPath: string, hash: string) =>
    getGitCommitDetail(repoPath, hash)
  )

  ipcMain.handle('git:init', async (_e, repoPath: string) => {
    await initGitRepo(repoPath)
    return getGitRepoSummary(repoPath)
  })

  ipcMain.handle('git:commitAll', async (_e, repoPath: string, message: string) =>
    commitAll(repoPath, message)
  )

  ipcMain.handle('git:createBranch', (_e, repoPath: string, branchName: string, startPoint?: string) =>
    createBranchFrom(repoPath, branchName, startPoint)
  )

  ipcMain.handle('git:checkout', (_e, repoPath: string, ref: string) => checkoutRef(repoPath, ref))

  ipcMain.handle('git:commitFileVersions', (_e, repoPath: string, hash: string, filePath: string) =>
    getGitCommitFileVersions(repoPath, hash, filePath)
  )

  ipcMain.handle('git:writeRepoFile', (_e, repoPath: string, filePath: string, content: string) => {
    writeRepoFile(repoPath, filePath, content)
    return true
  })

  ipcMain.handle('shell:openInVSCode', (_e, targetPath: string) => {
    return new Promise<boolean>((resolvePromise) => {
      execFile('open', ['-a', 'Visual Studio Code', targetPath], (err) => {
        resolvePromise(!err)
      })
    })
  })

  // Workspace Directory Tree & File Preview/Edit
  ipcMain.handle('fs:listTree', (_e, rootPath: string, maxDepth?: number) =>
    listDirectoryTree(rootPath, maxDepth)
  )

  ipcMain.handle('fs:readFile', (_e, rootPath: string, relPath: string) =>
    readLocalTextFile(rootPath, relPath)
  )

  ipcMain.handle('fs:writeFile', (_e, rootPath: string, relPath: string, content: string) => {
    writeLocalTextFile(rootPath, relPath, content)
    return true
  })
}

app.whenReady().then(() => {
  const s = loadSettings()
  ensureVault(s.vaultPath)
  registerProtocols()
  registerIpc()
  setupWatchers()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
