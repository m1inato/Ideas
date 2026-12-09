import React from 'react'
import type { MetricEntry } from '../../../shared/types'

function deltaClass(delta?: string): string {
  if (!delta) return ''
  const d = delta.trim()
  if (d.startsWith('+')) return 'is-up'
  if (d.startsWith('-') || d.startsWith('−')) return 'is-down'
  return ''
}

export const MetricChips: React.FC<{ metrics: MetricEntry[]; max?: number; className?: string }> = ({
  metrics,
  max = 3,
  className = ''
}) => {
  if (metrics.length === 0) return null
  const shown = metrics.slice(0, max)
  return (
    <div className={`metric-chips ${className}`}>
      {shown.map((m, i) => (
        <span key={`${m.key}-${i}`} className="metric-chip" title={`${m.key}: ${m.value}${m.delta ? ` (${m.delta})` : ''}`}>
          {m.key && <span className="metric-key">{m.key}</span>}
          <span className="metric-value">{m.value}</span>
          {m.delta && <span className={`metric-delta ${deltaClass(m.delta)}`}>{m.delta}</span>}
        </span>
      ))}
      {metrics.length > max && <span className="metric-more">+{metrics.length - max}</span>}
    </div>
  )
}
