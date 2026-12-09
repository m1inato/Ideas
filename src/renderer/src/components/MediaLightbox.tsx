import React, { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { CardMediaItem } from '../lib/cardMedia'

interface MediaLightboxProps {
  items: CardMediaItem[]
  index: number
  onClose: () => void
}

/** Full-size preview of a card's images / videos (← → to browse, Esc to close). */
export const MediaLightbox: React.FC<MediaLightboxProps> = ({ items, index, onClose }) => {
  const [i, setI] = useState(index)
  const item = items[i]

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') setI((v) => Math.min(items.length - 1, v + 1))
      else if (e.key === 'ArrowLeft') setI((v) => Math.max(0, v - 1))
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [items.length, onClose])

  if (!item) return null
  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {item.kind === 'video' ? (
          <video key={item.url} src={item.url} controls autoPlay className="lightbox-media" />
        ) : (
          <img key={item.url} src={item.url} alt={item.label} className="lightbox-media" />
        )}
        <div className="lightbox-caption">
          <span className="truncate">{item.label}</span>
          {items.length > 1 && (
            <span className="mono-meta">
              {i + 1} / {items.length}
            </span>
          )}
        </div>
      </div>
      {items.length > 1 && i > 0 && (
        <button
          className="lightbox-nav is-prev"
          onClick={(e) => {
            e.stopPropagation()
            setI(i - 1)
          }}
          title="上一张 (←)"
        >
          <ChevronLeft size={22} />
        </button>
      )}
      {items.length > 1 && i < items.length - 1 && (
        <button
          className="lightbox-nav is-next"
          onClick={(e) => {
            e.stopPropagation()
            setI(i + 1)
          }}
          title="下一张 (→)"
        >
          <ChevronRight size={22} />
        </button>
      )}
      <button className="lightbox-close" onClick={onClose} title="关闭 (Esc)">
        <X size={18} />
      </button>
    </div>
  )
}
