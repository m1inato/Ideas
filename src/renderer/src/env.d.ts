/// <reference types="vite/client" />
import type { IdeasApi } from '../../preload/index'

declare global {
  interface Window {
    ideas: IdeasApi
  }
}

export {}
