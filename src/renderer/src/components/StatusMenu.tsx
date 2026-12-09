import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { StatusOption } from '../../../shared/status'

interface StatusMenuProps<T extends string> {
  value: T
  options: StatusOption<T>[]
  onChange: (value: T) => void
  /** pill: dot + label; dot: just the coloured dot */
  variant?: 'pill' | 'dot'
  title?: string
  className?: string
}

/** Small popover to pick any status (the old 3-colour toggle could only reach half of them). */
export function StatusMenu<T extends string>({
  value,
  options,
  onChange,
  variant = 'pill',
  title,
  className = ''
}: StatusMenuProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const toggle = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      const menuH = options.length * 30 + 10
      const top = r.bottom + 4 + menuH > window.innerHeight ? Math.max(8, r.top - menuH - 4) : r.bottom + 4
      setPos({ left: Math.min(r.left, window.innerWidth - 170), top })
    }
    setOpen((v) => !v)
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`status-trigger ${variant === 'dot' ? 'is-dot' : 'is-pill'} light-${current.light} nodrag ${className}`}
        onClick={toggle}
        onDoubleClick={(e) => e.stopPropagation()}
        title={title ?? `状态：${current.label}（点击修改）`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className={`status-dot light-${current.light}`} />
        {variant === 'pill' && (
          <>
            <span className="status-label">{current.label}</span>
            <ChevronDown size={11} className="status-caret" />
          </>
        )}
      </button>
      {open && pos && (
        <div
          ref={menuRef}
          className="status-menu nodrag nowheel"
          role="listbox"
          style={{ left: pos.left, top: pos.top }}
          onClick={(e) => e.stopPropagation()}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`status-menu-item ${o.value === value ? 'active' : ''}`}
              onClick={() => {
                setOpen(false)
                if (o.value !== value) onChange(o.value)
              }}
            >
              <span className={`status-dot light-${o.light}`} />
              <span>{o.label}</span>
              {o.value === value && <Check size={12} className="status-check" />}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
