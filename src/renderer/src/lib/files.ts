export function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name)
  return m ? m[1].toLowerCase() : ''
}

export const isImageFile = (f: File): boolean => f.type.startsWith('image/') || /^(png|jpe?g|gif|webp|svg|bmp)$/.test(extOf(f.name))
export const isVideoFile = (f: File): boolean => f.type.startsWith('video/') || /^(mp4|mov|webm|m4v)$/.test(extOf(f.name))
export const isPdfFile = (f: File): boolean => f.type === 'application/pdf' || extOf(f.name) === 'pdf'

export function imageExt(f: File): string {
  const fromType = f.type.startsWith('image/') ? f.type.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg') : ''
  return extOf(f.name) || fromType || 'png'
}

export async function fileBytes(f: File): Promise<Uint8Array> {
  return new Uint8Array(await f.arrayBuffer())
}

export function hasFiles(e: { dataTransfer: DataTransfer | null }): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

export function errMsg(err: unknown, fallback = '操作失败'): string {
  if (err instanceof Error) {
    // Errors thrown in the main process arrive as "Error invoking remote method 'x': Error: msg"
    return err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback
  }
  return fallback
}
