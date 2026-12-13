import React, { useEffect, useRef, useState } from 'react'
import { Check, ClipboardCopy, Command, FileCode2, Sparkles, Terminal, X } from 'lucide-react'

interface HelpGuideModalProps {
  activeTargetLabel?: string
  onCopyInstruction: (instruction: string, withHandoff: boolean) => Promise<void>
  onOpenAgentConfig: (tab: 'skill' | 'cli') => void
  onClose: () => void
}

interface PromptExample {
  id: string
  title: string
  badge: string
  text: string
}

const EXAMPLES: PromptExample[] = [
  {
    id: 'organize',
    title: '整理长文成研究图',
    badge: '导入与抽象',
    text: '把这份报告整理进当前课题：提炼一句核心主张，只挂真正影响判断的关键论文，把有独立判据的实验建成 Work，不要按章节机械拆分。'
  },
  {
    id: 'review',
    title: '深度评审（只读，不改画布）',
    badge: '只读',
    text: '只评审，不写回。找最可能推翻当前方案的前提、最接近的撞车原始文献，以及一个最低成本的证伪实验。'
  },
  {
    id: 'external-review',
    title: '核实外部 Review 并留分歧',
    badge: '吸收反馈',
    text: '逐条核实下面这段评审意见：有原文或数据依据的局部修订，保留我手写的推导；未决分歧挂成侧边讨论卡。'
  },
  {
    id: 'archive-result',
    title: '归档实验结果并判断去留',
    badge: '实验回收',
    text: '把这份实验结果归档到原 Work，对照下发方案核对口径，说明对上游 Idea 判断的影响、下一步以及去留建议。'
  },
  {
    id: 'resume',
    title: '换会话恢复研究上下文',
    badge: '只读',
    text: '先只读恢复这个方向的上下文：做到哪了、有哪些已否决路线和依据、当前遗留问题和最值得推进的一步是什么。'
  }
]

const SHORTCUT_GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    title: '全局',
    rows: [
      ['⌘P', '全局搜索（课题、节点、论文、Prompt 看板；选中提示词直接复制）'],
      ['⌘1 / ⌘2', '在总表与当前画布之间切换'],
      ['⌘\\', '展开或收起右侧 Git 边栏'],
      ['⌘Z / ⇧⌘Z', '撤销或重做画布与节点操作']
    ]
  },
  {
    title: '研究课题画布',
    rows: [
      ['Enter', '向下开展工作（在 Work 上继续向下推进下一轮）'],
      ['Tab', '向右留新版本 Idea（在 Work 上向右新建平行工作）'],
      ['⇧Tab', '在 Work 上触发下一轮 Idea 修订（虚线触发）'],
      ['D', '挂独立讨论卡片（Idea 上方、Work 侧边，虚线关联当前节点）'],
      ['框选 + 右键', '批量冻结 / 解冻所选节点（保留原有状态，支持 ⌘Z 撤销）'],
      ['F', '聚焦阅读当前节点（再按 F 或 Esc 返回原视野）'],
      ['Space / 双击', '打开 Markdown 与 KaTeX 编辑器'],
      ['⇧⌘C / ⇧⌘V', '复制分支上下文给网页 AI / 粘贴剪贴板为讨论卡'],
      ['⌘G / ⌘F', '将选中卡片打包成分组 / 画布内搜索定位']
    ]
  },
  {
    title: '学习导图',
    rows: [
      ['Tab', '向右新建子节点'],
      ['Enter', '下方新建同级主题节点'],
      ['Space / 双击', '打开精简 Markdown 与 KaTeX 笔记弹窗'],
      ['F', '聚焦当前节点（再按 F 或 Esc 恢复）'],
      ['Delete', '删除选中节点（移到系统废纸篓，可 ⌘Z 撤销）']
    ]
  }
]

export const HelpGuideModal: React.FC<HelpGuideModalProps> = ({
  activeTargetLabel,
  onCopyInstruction,
  onOpenAgentConfig,
  onClose
}) => {
  const [tab, setTab] = useState<'ai' | 'shortcuts'>('ai')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [onClose])

  const copy = async (key: string, text: string, withHandoff: boolean): Promise<void> => {
    await onCopyInstruction(text, withHandoff)
    setCopiedKey(key)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card help-guide-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="help-modal-head-left">
            <h3>使用指南</h3>
            <div className="segmented-control">
              <button type="button" className={`seg-btn ${tab === 'ai' ? 'active' : ''}`} onClick={() => setTab('ai')}>
                <Sparkles size={12} /> 与 AI 协作
              </button>
              <button type="button" className={`seg-btn ${tab === 'shortcuts' ? 'active' : ''}`} onClick={() => setTab('shortcuts')}>
                <Command size={12} /> 快捷键
              </button>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body help-modal-body">
          {tab === 'ai' ? (
            <>
              <section className="help-section">
                <h4 className="help-section-title">一、两种协作入口</h4>
                <div className="help-two-col">
                  <div className="help-info-box">
                    <div className="help-info-head">本地 Agent（Codex / Antigravity / Claude Code）</div>
                    <p>
                      选中目标卡点顶栏 <strong>交给 Agent</strong> 粘贴到会话即可。Agent 会先用 <code>ideas brief</code> 读取当前判断、工作结论与历史取舍，再按需深读单卡正文；路线建议会写入「待我复核」等你拍板。
                    </p>
                  </div>
                  <div className="help-info-box">
                    <div className="help-info-head">网页 AI（ChatGPT / Gemini / Claude 网页版）</div>
                    <p>
                      选中卡片按 <code>⇧⌘C</code> 复制纯 Markdown 上下文直接讨论；带回结论后，选中节点按 <code>⇧⌘V</code> 贴成讨论卡，或交本地 Agent 写回。
                    </p>
                  </div>
                </div>
              </section>

              <section className="help-section">
                <div className="help-section-head-row">
                  <h4 className="help-section-title">二、开口说清「做什么 + 写不写回」</h4>
                  {activeTargetLabel && <span className="help-target-pill">当前目标：{activeTargetLabel}</span>}
                </div>
                <p className="help-lead-note">
                  默认只在明确授权后写回文件；改核心主张、保留新版本、采纳或放弃路线均由你决定。常用指令可直接复制后发给 AI：
                </p>

                <div className="help-example-list">
                  {EXAMPLES.map((ex) => {
                    const plainKey = `${ex.id}:plain`
                    const fullKey = `${ex.id}:full`
                    return (
                      <div key={ex.id} className="help-example-card">
                        <div className="help-example-head">
                          <div className="help-example-title-row">
                            <span className="help-example-title">{ex.title}</span>
                            <span className="help-example-badge">{ex.badge}</span>
                          </div>
                          <div className="help-example-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => void copy(plainKey, ex.text, false)}
                            >
                              {copiedKey === plainKey ? <Check size={11} /> : <ClipboardCopy size={11} />}
                              {copiedKey === plainKey ? '已复制' : '复制指令'}
                            </button>
                            {activeTargetLabel && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-xs"
                                onClick={() => void copy(fullKey, ex.text, true)}
                                title="附带当前节点、SKILL 与 CLI 接手说明一起复制"
                              >
                                {copiedKey === fullKey ? <Check size={11} /> : <Sparkles size={11} />}
                                {copiedKey === fullKey ? '已复制' : '带当前目标复制'}
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="help-example-text">{ex.text}</p>
                      </div>
                    )
                  })}
                </div>
              </section>
            </>
          ) : (
            <div className="help-shortcuts-wrap">
              {SHORTCUT_GROUPS.map((group) => (
                <section key={group.title} className="help-section">
                  <h4 className="help-section-title">{group.title}</h4>
                  <div className="help-shortcut-table">
                    {group.rows.map(([keys, desc]) => (
                      <div key={keys} className="help-shortcut-row">
                        <kbd className="help-kbd">{keys}</kbd>
                        <span>{desc}</span>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        <div className="prompt-modal-footer">
          <div className="prompt-modal-foot-left">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => {
                onClose()
                onOpenAgentConfig('skill')
              }}
            >
              <FileCode2 size={12} /> 编辑 Vault 中的 SKILL 规则
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => {
                onClose()
                onOpenAgentConfig('cli')
              }}
            >
              <Terminal size={12} /> 查看 CLI 路径与参考
            </button>
          </div>
          <div className="prompt-modal-foot-right">
            <button type="button" className="btn btn-secondary btn-xs" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
