import React from 'react'

interface State {
  error: Error | null
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Ideas ErrorBoundary]', error, info.componentStack)
  }

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 32,
          background: 'hsl(var(--background))',
          color: 'hsl(var(--foreground))'
        }}
      >
        <div
          style={{
            maxWidth: 460,
            padding: 24,
            borderRadius: 12,
            border: '1px solid hsl(var(--border-strong))',
            background: 'hsl(var(--card))',
            boxShadow: 'var(--shadow-md)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600 }}>界面渲染出现异常</div>
          <div
            style={{
              fontSize: 12.5,
              lineHeight: 1.55,
              color: 'hsl(var(--muted-foreground))',
              fontFamily: 'var(--font-mono)',
              wordBreak: 'break-word'
            }}
          >
            {this.state.error.message || String(this.state.error)}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button
              className="btn btn-primary btn-xs"
              onClick={() => this.setState({ error: null })}
            >
              重试渲染
            </button>
            <button
              className="btn btn-secondary btn-xs"
              onClick={() => window.location.reload()}
            >
              重新加载窗口
            </button>
          </div>
        </div>
      </div>
    )
  }
}
