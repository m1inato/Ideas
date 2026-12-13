import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, CircleDot, GitFork, Search, Sparkles } from 'lucide-react'
import type { PaperRecord, ProjectRecord, PromptRecord } from '../../../shared/types'
import { buildSearchDocs, createSearchIndex, searchIndex, type SearchHit } from '../lib/search'

interface GlobalSearchProps {
  projects: ProjectRecord[]
  papers: PaperRecord[]
  prompts: PromptRecord[]
  onOpenProject: (projectId: string) => void
  onOpenNode: (projectId: string, nodeId: string) => void
  onOpenPaper: (paperId: string) => void
  onCopyPrompt: (promptId: string) => void
  onClose: () => void
}

const KIND_LABEL: Record<SearchHit['kind'], string> = { project: '课题', node: '节点', paper: '论文', prompt: '提示词' }

/** ⌘P — full-text search across projects, canvas nodes (title + body), paper notes and prompts. */
export const GlobalSearch: React.FC<GlobalSearchProps> = ({ projects, papers, prompts, onOpenProject, onOpenNode, onOpenPaper, onCopyPrompt, onClose }) => {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const index = useMemo(() => createSearchIndex(buildSearchDocs(projects, papers, prompts)), [projects, papers, prompts])
  const hits = useMemo(() => searchIndex(index, query), [index, query])

  useEffect(() => setActive(0), [query])

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const open = (hit: SearchHit): void => {
    onClose()
    if (hit.kind === 'project') onOpenProject(hit.targetId)
    else if (hit.kind === 'node' && hit.projectId) onOpenNode(hit.projectId, hit.targetId)
    else if (hit.kind === 'paper') onOpenPaper(hit.targetId)
    else if (hit.kind === 'prompt') onCopyPrompt(hit.targetId)
  }

  const latestRef = useRef({ hits, active, open, onClose })
  latestRef.current = { hits, active, open, onClose }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      const { hits: curHits, active: curActive, open: curOpen, onClose: curClose } = latestRef.current
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        curClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActive((i) => Math.min(Math.max(0, curHits.length - 1), i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((i) => Math.max(0, i - 1))
      } else if (e.key === 'Enter' && curHits[curActive]) {
        e.preventDefault()
        curOpen(curHits[curActive])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="modal-backdrop search-backdrop" onClick={onClose}>
      <div className="global-search" onClick={(e) => e.stopPropagation()}>
        <div className="global-search-input">
          <Search size={15} className="muted-icon" />
          <input
            autoFocus
            aria-label="全局搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="global-search-results" ref={listRef}>
          {query.trim() === '' ? null : hits.length === 0 ? (
            <div className="global-search-hint">没有找到「{query}」</div>
          ) : (
            hits.map((h, i) => (
              <button
                key={h.id}
                data-idx={i}
                className={`global-search-item ${i === active ? 'active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => open(h)}
              >
                <span title={KIND_LABEL[h.kind]} aria-label={KIND_LABEL[h.kind]} className={`gs-kind kind-${h.kind}`}>
                  {h.kind === 'project' ? <GitFork size={12} /> : h.kind === 'node' ? <CircleDot size={12} /> : h.kind === 'prompt' ? <Sparkles size={12} /> : <BookOpen size={12} />}
                </span>
                <span className="gs-title truncate">{h.title}</span>
                <span className="gs-sub truncate">{h.subtitle}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
