import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/instrument-serif/400.css'
import '@fontsource/instrument-serif/400-italic.css'
import '@fontsource/cormorant-garamond/500-italic.css'
import 'katex/dist/katex.min.css'
import './styles/app.css'
import './styles/themes.css'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { installDropGuard, installGlobalLinkHandler } from './lib/links'

// Theme & visual style resolved by the main process — applied before the first React render (no flash)
document.documentElement.dataset.theme = window.ideas.initialTheme
document.documentElement.dataset.style = window.ideas.initialStyle
installGlobalLinkHandler()
installDropGuard()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
