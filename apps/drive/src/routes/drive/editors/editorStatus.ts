export type EditorSavingState = 'idle' | 'saving' | 'saved' | 'error'

export interface EditorStatus {
  savingState: EditorSavingState
  errorMsg: string | null
}

const IDLE: EditorStatus = { savingState: 'idle', errorMsg: null }

let current: EditorStatus = IDLE
let retry: (() => void) | null = null
const listeners = new Set<(status: EditorStatus) => void>()

export const onEditorStatus = (listener: (status: EditorStatus) => void): (() => void) => {
  listeners.add(listener)
  listener(current)
  return () => {
    listeners.delete(listener)
  }
}

export const setEditorStatus = (next: EditorStatus): void => {
  if (next.savingState === current.savingState && next.errorMsg === current.errorMsg) {
    return undefined
  }
  current = next
  for (const listener of listeners) listener(current)
}

export const clearEditorStatus = (): void => {
  setEditorStatus(IDLE)
}

export const setEditorRetry = (fn: (() => void) | null): void => {
  retry = fn
}

export const retryEditorSave = (): void => {
  retry?.()
}
