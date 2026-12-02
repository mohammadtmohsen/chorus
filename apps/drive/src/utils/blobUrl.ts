import { fileContentUrl, notebookAssetUrl } from '@chorus/drive-protocol'
import { getFile } from '@/storage'

export const useFileObjectUrl = (
  fileId: string | null | undefined,
  enabled = true
): string | null => (fileId && enabled ? fileContentUrl(fileId) : null)
export const useNotebookAssetUrl = (
  notebookId: string | null | undefined,
  assetId: string | null | undefined
): string | null => (notebookId && assetId ? notebookAssetUrl(notebookId, assetId) : null)

export const downloadFile = async (fileId: string): Promise<boolean> => {
  const file = await getFile(fileId)
  if (!file) return false
  const anchor = document.createElement('a')
  anchor.href = fileContentUrl(fileId)
  anchor.download = file.name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  return true
}

export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 10_000)
}
