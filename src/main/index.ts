import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import type {
  AppSettings,
  CanvasPatch,
  CanvasViewport,
  ChangeRecord,
  ConfirmOptions,
  CreateNodeInput,
  ExternalChange,
  NodePatch,
  PaperPatch,
  ProjectKind,
  ProjectStatus,
  RepoRef,
  ResearchNode,
  SavePaperIdeaInput,
  ThemeMode
} from '../shared/types'
import { compileBranchContext } from './context'
import { registerFileProtocol, registerFileSchemePrivileges } from './fileProtocol'
import { listDirectory, readLocalTextFile, searchFiles, writeLocalTextFile } from './fsTree'
import { insideAnyRoot } from './fsutil'
import {
  checkoutBranch,
  commitChanges,
  createBranchFrom,
  getGitCommitDetail,
  getGitCommitFileVersions,
  getGitRepoSummary,
  initGitRepo,
  writeRepoFile
} from './git'
import { getPaperSummary, importArxiv, importPdf, listPapers, patchPaper, savePaper, type PaperCtx } from './papers'
import {
  isRepoTrusted,
  loadSettings,
  migrateTrustedRepos,
  saveSettings,
  trustedRepos,
  trustRepo
} from './settings'
import {
  createNode,
  createProject,
  deleteCanvasItems,
  deleteProject,
  ensureVault,
  getProjectRepoPath,
  importFileAsAsset,
  listBoundRepoPaths,
  listProjects,
  loadProject,
  patchNode,
  revertChange,
  saveNode,
  saveProjectAsset,
  setProjectRepo,
  setViewport,
  updateCanvas,
  updateProject,
  type VaultCtx
} from './vault'
import { startWatching } from './watcher'

registerFileSchemePrivileges()

let mainWindow: BrowserWindow | null = null
let stopWatching: (() => void) | null = null

/* ------------------------------------------------------------------ */
/* Contexts                                                             */
/* ------------------------------------------------------------------ */

function vaultCtx(): VaultCtx {
  return { vaultPath: loadSettings().vaultPath, trash: (p) => shell.trashItem(p), isRepoTrusted }
}

function paperCtx(): PaperCtx {
  const s = loadSettings()
  // net.fetch goes through Chromium's network stack and therefore honours the macOS system proxy
  return { vaultPath: s.vaultPath, shioriPath: s.shioriPath, fetch: (url, init) => net.fetch(url, init) }
}

function allowedRoots(): string[] {
  const s = loadSettings()
  return [s.vaultPath, s.shioriPath, ...trustedRepos()]
}

function resolvedTheme(theme: ThemeMode): 'dark' | 'light' | 'sepia' {
  if (theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  return theme
}

function windowBg(theme: ThemeMode): string {
  const t = resolvedTheme(theme)
  if (t === 'sepia') return '#f6f1e7'
  return t === 'dark' ? '#131315' : '#fcfdfe'
}

/* ------------------------------------------------------------------ */
/* Security                                                             */
/* ------------------------------------------------------------------ */

const rendererRoot = (): string => pathToFileURL(join(__dirname, '../renderer/')).href

function isAppUrl(url: string): boolean {
  if (!url) return false
  const dev = process.env.ELECTRON_RENDERER_URL
  if (dev && !app.isPackaged) {
    try {
      return new URL(url).origin === new URL(dev).origin
    } catch {
      return false
    }
  }
  return url.startsWith(rendererRoot())
}

function openExternalSafely(url: string): void {
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) void shell.openExternal(url)
}

/** The window may only ever show the app itself; links open in the browser, drops are ignored. */
function hardenWebContents(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    if (isAppUrl(event.url)) return
    event.preventDefault()
    openExternalSafely(event.url)
  })
  contents.on('will-redirect', (event) => {
    if (!isAppUrl(event.url)) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? ''
  if (!isAppUrl(url)) throw new Error('拒绝来自非应用页面的请求')
}

type Handler = (...args: never[]) => unknown

function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    assertTrustedSender(event)
    return (fn as (...a: unknown[]) => unknown)(...args)
  })
}

const OPENABLE = new Set([
  '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.mp4', '.mov', '.m4v', '.webm',
  '.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.html', '.htm', '.ipynb',
  '.docx', '.pptx', '.xlsx', '.key', '.pages', '.numbers', '.tex', '.bib', '.log'
])

/** Only documents / folders inside the vault, Shiori or an authorised code folder. */
async function checkedPath(p: unknown, { openable = false } = {}): Promise<string> {
  if (typeof p !== 'string' || !p) throw new Error('路径无效')
  const real = await insideAnyRoot(p, allowedRoots())
  if (!real) throw new Error('只能打开课题库、Shiori 或已授权代码目录中的文件')
  if (openable) {
    const st = await stat(real)
    if (!st.isDirectory() && !OPENABLE.has(extname(real).toLowerCase())) {
      throw new Error('出于安全考虑，不直接运行该类型的文件；请在 Finder 中查看')
    }
  }
  return real
}

/* ------------------------------------------------------------------ */
/* Repositories                                                         */
/* ------------------------------------------------------------------ */

async function codeRoot(projectId: unknown): Promise<string> {
  if (typeof projectId !== 'string') throw new Error('非法课题 ID')
  const repo = await getProjectRepoPath(vaultCtx(), projectId)
  if (!repo) throw new Error('该课题尚未绑定代码目录')
  if (!isRepoTrusted(repo)) throw new Error('该代码目录尚未在本机授权')
  return repo
}

async function repoPathOf(ref: unknown): Promise<{ path: string; kind: 'vault' | 'code' }> {
  const r = ref as RepoRef | undefined
  if (r?.kind === 'vault') return { path: loadSettings().vaultPath, kind: 'vault' }
  if (r?.kind === 'code') return { path: await codeRoot(r.projectId), kind: 'code' }
  throw new Error('非法仓库引用')
}

/* ------------------------------------------------------------------ */
/* Watching                                                             */
/* ------------------------------------------------------------------ */

function sendExternalChange(change: ExternalChange): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('vault:externalChanged', change)
}

function restartWatchers(): void {
  stopWatching?.()
  const s = loadSettings()
  stopWatching = startWatching(s.vaultPath, s.shioriPath, sendExternalChange)
}

let lastFocusSync = 0
function syncOnFocus(): void {
  // Cheap now (mtime-cached), but avoid hammering on rapid focus changes
  if (Date.now() - lastFocusSync < 1500) return
  lastFocusSync = Date.now()
  sendExternalChange({ papers: true, projects: 'all' })
}

/* ------------------------------------------------------------------ */
/* Window                                                               */
/* ------------------------------------------------------------------ */

/** Packaged builds get the icon from the app bundle; in `npm run dev` use the source PNG. */
function devIconPath(): string | undefined {
  return app.isPackaged ? undefined : join(__dirname, '../../resources/icon.png')
}

function createWindow(): void {
  const settings = loadSettings()
  mainWindow = new BrowserWindow({
    icon: devIconPath(),
    width: 1420,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    title: 'Ideas',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 13 },
    backgroundColor: windowBg(settings.theme),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--ideas-theme=${resolvedTheme(settings.theme)}`]
    }
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('focus', syncOnFocus)
  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

/* ------------------------------------------------------------------ */
/* IPC                                                                  */
/* ------------------------------------------------------------------ */

async function pickFolder(title: string, defaultPath?: string): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = { title, defaultPath, properties: ['openDirectory', 'createDirectory'] }
  const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
  return res.canceled ? null : (res.filePaths[0] ?? null)
}

function registerIpc(): void {
  // Settings — folders can only be changed through a native picker
  handle('settings:get', () => loadSettings())
  handle('settings:setTheme', async (theme: ThemeMode) => {
    const next = await saveSettings({ theme })
    mainWindow?.setBackgroundColor(windowBg(next.theme))
    return next
  })
  handle('settings:setShowCardMedia', (value: boolean) => saveSettings({ showCardMedia: Boolean(value) }))
  handle('settings:pickVault', async (): Promise<AppSettings | null> => {
    const folder = await pickFolder('选择 Markdown Vault 目录', loadSettings().vaultPath)
    if (!folder) return null
    const next = await saveSettings({ vaultPath: folder })
    const icon = devIconPath()
    if (icon && process.platform === 'darwin') app.dock?.setIcon(icon)

    await ensureVault(vaultCtx())
    await migrateTrustedRepos(await listBoundRepoPaths(vaultCtx()))
    restartWatchers()
    return next
  })
  handle('settings:pickShiori', async (): Promise<AppSettings | null> => {
    const folder = await pickFolder('选择 Shiori 论文库目录', loadSettings().shioriPath)
    if (!folder) return null
    const next = await saveSettings({ shioriPath: folder })
    restartWatchers()
    return next
  })

  handle('dialog:confirm', async (opts: ConfirmOptions) => {
    const buttons = Array.isArray(opts?.buttons) ? opts.buttons.map(String).slice(0, 4) : ['确定', '取消']
    const options: Electron.MessageBoxOptions = {
      type: opts?.type ?? 'question',
      message: String(opts?.message ?? ''),
      detail: opts?.detail ? String(opts.detail) : undefined,
      buttons,
      defaultId: Number.isInteger(opts?.defaultId) ? opts.defaultId : 0,
      cancelId: Number.isInteger(opts?.cancelId) ? opts.cancelId : buttons.length - 1,
      noLink: true
    }
    const res = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options)
    return res.response
  })

  // Shell
  handle('shell:openPath', async (p: string) => {
    const real = await checkedPath(p, { openable: true })
    const err = await shell.openPath(real)
    if (err) throw new Error(err)
  })
  handle('shell:showInFolder', async (p: string) => shell.showItemInFolder(await checkedPath(p)))
  handle('shell:openExternal', (url: string) => openExternalSafely(String(url ?? '')))
  handle('shell:openInVSCode', async (p: string) => {
    const real = await checkedPath(p)
    const run = (cmd: string, args: string[]): Promise<boolean> =>
      new Promise((resolveRun) => execFile(cmd, args, (err) => resolveRun(!err)))
    if (process.platform === 'darwin' && (await run('open', ['-a', 'Visual Studio Code', real]))) return true
    return run('code', [real])
  })
  handle('clipboard:write', (text: string) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  handle('clipboard:read', () => clipboard.readText())

  // Papers
  handle('papers:list', () => listPapers(paperCtx()))
  handle('papers:getSummary', (id: string) => getPaperSummary(paperCtx(), String(id)))
  handle('papers:save', (input: SavePaperIdeaInput, baseRev: string, force?: boolean) =>
    savePaper(paperCtx(), input, String(baseRev ?? ''), Boolean(force))
  )
  handle('papers:patch', (id: string, patch: PaperPatch) => patchPaper(paperCtx(), String(id), patch ?? {}))
  handle('papers:importArxiv', (raw: string) => importArxiv(paperCtx(), String(raw ?? '')))
  handle('papers:importPdf', (bytes: Uint8Array, fileName: string) => importPdf(paperCtx(), bytes, String(fileName ?? '')))

  // Projects
  handle('projects:list', () => listProjects(vaultCtx()))
  handle('projects:get', (id: string) => loadProject(vaultCtx(), String(id)))
  handle(
    'projects:create',
    (input: { title: string; kind?: ProjectKind; coreIdea?: string; status?: ProjectStatus; papers?: string[] }) =>
      createProject(vaultCtx(), {
        title: String(input?.title ?? ''),
        kind: input?.kind,
        coreIdea: input?.coreIdea,
        status: input?.status,
        papers: input?.papers
      })
  )
  handle(
    'projects:update',
    (id: string, patch: { title?: string; description?: string; coreIdea?: string; status?: ProjectStatus; papers?: string[]; tags?: string[] }) =>
      updateProject(vaultCtx(), String(id), {
        title: patch?.title,
        description: patch?.description,
        coreIdea: patch?.coreIdea,
        status: patch?.status,
        papers: patch?.papers,
        tags: patch?.tags
      })
  )
  handle('projects:bindRepo', async (id: string) => {
    const project = await loadProject(vaultCtx(), String(id))
    if (!project) throw new Error('课题不存在')
    const folder = await pickFolder('选择实验代码 / 文档目录', project.gitRepoPath)
    if (!folder) return null
    await trustRepo(folder)
    return setProjectRepo(vaultCtx(), project.id, folder)
  })
  handle('projects:trustRepo', async (id: string) => {
    const project = await loadProject(vaultCtx(), String(id))
    if (!project?.gitRepoPath) throw new Error('该课题未绑定代码目录')
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      message: '允许 Ideas 读写这个目录吗？',
      detail: `${project.gitRepoPath}\n\n这个路径来自 project.yaml（可能由其他电脑同步或外部工具写入）。只有你确认后，Ideas 才会浏览、编辑和提交其中的文件。`,
      buttons: ['允许', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    }
    const res = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
    if (res.response !== 0) return null
    await trustRepo(project.gitRepoPath)
    return loadProject(vaultCtx(), project.id)
  })
  handle('projects:unbindRepo', (id: string) => setProjectRepo(vaultCtx(), String(id), ''))
  handle('projects:delete', async (id: string) => {
    await deleteProject(vaultCtx(), String(id))
    return true
  })
  handle('projects:saveAsset', (id: string, bytes: Uint8Array, ext: string, nameHint?: string) =>
    saveProjectAsset(vaultCtx(), String(id), bytes, String(ext ?? 'png'), String(nameHint ?? ''))
  )
  handle('projects:pickMedia', async (id: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: '选择实验图片、视频或文件附件（会复制到课题 assets/ 目录）',
      properties: ['openFile'],
      filters: [
        { name: '媒体文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp4', 'mov', 'webm', 'm4v'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    }
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    return importFileAsAsset(vaultCtx(), String(id), res.filePaths[0])
  })

  // Nodes & canvas — every mutation returns the exact ChangeRecord used for undo / redo
  handle('nodes:create', (input: CreateNodeInput) => createNode(vaultCtx(), input))
  handle('nodes:patch', (projectId: string, nodeId: string, patch: NodePatch, label?: string) =>
    patchNode(vaultCtx(), String(projectId), String(nodeId), patch ?? {}, label ? String(label) : undefined)
  )
  handle('nodes:save', (projectId: string, node: ResearchNode, baseRev: string, force?: boolean) =>
    saveNode(vaultCtx(), String(projectId), node, String(baseRev ?? ''), Boolean(force))
  )
  handle('nodes:compileContext', async (projectId: string, nodeId: string) => {
    const project = await loadProject(vaultCtx(), String(projectId))
    if (!project) return { markdown: '', tokens: 0 }
    return compileBranchContext(project, String(nodeId), await listPapers(paperCtx()))
  })
  handle('canvas:update', (projectId: string, patch: CanvasPatch, label?: string) =>
    updateCanvas(vaultCtx(), String(projectId), patch ?? {}, label ? String(label) : undefined)
  )
  handle('canvas:setViewport', (projectId: string, viewport: CanvasViewport) => setViewport(vaultCtx(), String(projectId), viewport))
  handle('canvas:deleteItems', (projectId: string, items: { nodeIds?: string[]; paperIds?: string[]; sectionIds?: string[] }) =>
    deleteCanvasItems(vaultCtx(), String(projectId), items ?? {})
  )
  handle('history:revert', (projectId: string, record: ChangeRecord) => revertChange(vaultCtx(), String(projectId), record))

  // Git — the renderer names a repository, never a path
  handle('git:summary', async (ref: RepoRef, limit?: number) => {
    if ((ref as RepoRef)?.kind === 'code') {
      const projectId = (ref as { projectId: string }).projectId
      const repo = await getProjectRepoPath(vaultCtx(), String(projectId))
      if (!repo) return { isRepo: false, repoPath: '', branch: '', detached: false, headHash: '', headShortHash: '', branches: [], dirtyFiles: [], commits: [], error: '未绑定代码仓库' }
      if (!isRepoTrusted(repo)) return { isRepo: false, repoPath: repo, branch: '', detached: false, headHash: '', headShortHash: '', branches: [], dirtyFiles: [], commits: [], error: '该目录尚未在本机授权', needsTrust: true }
    }
    const { path } = await repoPathOf(ref)
    return getGitRepoSummary(path, Number(limit) || 120)
  })
  handle('git:commitDetail', async (ref: RepoRef, hash: string) => getGitCommitDetail((await repoPathOf(ref)).path, String(hash)))
  handle('git:fileVersions', async (ref: RepoRef, hash: string, filePath: string, origPath?: string) =>
    getGitCommitFileVersions((await repoPathOf(ref)).path, String(hash), String(filePath), origPath ? String(origPath) : undefined)
  )
  handle('git:init', async (ref: RepoRef) => {
    const { path, kind } = await repoPathOf(ref)
    await initGitRepo(path, kind === 'vault' ? ['.DS_Store', '*.tmp', '.ideas-trash/'] : undefined)
    if (kind === 'vault') await commitChanges(path, 'Initial snapshot', 'all')
    return getGitRepoSummary(path)
  })
  handle('git:commit', async (ref: RepoRef, message: string, files?: string[]) => {
    const { path, kind } = await repoPathOf(ref)
    if (kind === 'vault') return commitChanges(path, String(message ?? ''), 'all')
    if (!Array.isArray(files)) throw new Error('请选择要提交的文件')
    return commitChanges(path, String(message ?? ''), files.map(String))
  })
  handle('git:createBranch', async (ref: RepoRef, name: string, startPoint?: string) =>
    createBranchFrom((await repoPathOf(ref)).path, String(name ?? ''), startPoint ? String(startPoint) : undefined)
  )
  handle('git:checkout', async (ref: RepoRef, branch: string) => checkoutBranch((await repoPathOf(ref)).path, String(branch ?? '')))
  handle('git:writeFile', async (ref: RepoRef, relPath: string, content: string) => {
    await writeRepoFile((await repoPathOf(ref)).path, String(relPath ?? ''), content)
    return true
  })

  // Files of a project's bound folder
  handle('fs:listDir', async (projectId: string, relDir: string) => listDirectory(await codeRoot(projectId), String(relDir ?? '')))
  handle('fs:search', async (projectId: string, query: string) => searchFiles(await codeRoot(projectId), String(query ?? '')))
  handle('fs:readFile', async (projectId: string, relPath: string) => readLocalTextFile(await codeRoot(projectId), String(relPath ?? '')))
  handle('fs:writeFile', async (projectId: string, relPath: string, content: string) => {
    await writeLocalTextFile(await codeRoot(projectId), String(relPath ?? ''), content)
    return true
  })
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                            */
/* ------------------------------------------------------------------ */

if (!app.requestSingleInstanceLock()) {
  // Two instances writing the same Markdown files would race each other
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents))

  app.whenReady().then(async () => {
    const allowedPermissions = new Set(['fullscreen', 'clipboard-sanitized-write'])
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(allowedPermissions.has(permission)))
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission))

    await ensureVault(vaultCtx())
    await migrateTrustedRepos(await listBoundRepoPaths(vaultCtx()))
    registerFileProtocol(allowedRoots)
    registerIpc()
    restartWatchers()
    createWindow()

    nativeTheme.on('updated', () => {
      const s = loadSettings()
      if (s.theme === 'system') mainWindow?.setBackgroundColor(windowBg(s.theme))
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
