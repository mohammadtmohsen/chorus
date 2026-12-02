import { useEffect, type ReactNode, type RefObject, type CSSProperties } from 'react'
import {
  clearEditorStatus,
  setEditorRetry,
  setEditorStatus,
  type EditorSavingState,
} from './editorStatus'
import './EditorShell.css'

export type { EditorSavingState } from './editorStatus'

interface EditorShellProps {
  savingState: EditorSavingState
  errorMsg?: string | null
  onRetrySave?: (() => void) | undefined
  toolbar?: ReactNode
  overscrollContain?: boolean
  scrollable?: boolean
  scrollRef?: RefObject<HTMLDivElement | null>
  bodyStyle?: CSSProperties
  embedded?: boolean | undefined
  children: ReactNode
}

export const EditorShell = ({
  savingState,
  errorMsg,
  onRetrySave,
  toolbar,
  overscrollContain = false,
  scrollable = false,
  scrollRef,
  bodyStyle,
  embedded = false,
  children,
}: EditorShellProps) => {
  useEffect(() => {
    if (!overscrollContain) return undefined
    const html = document.documentElement
    const body = document.body
    const prevHtml = html.style.overscrollBehaviorX
    const prevBody = body.style.overscrollBehaviorX
    html.style.overscrollBehaviorX = 'contain'
    body.style.overscrollBehaviorX = 'contain'
    return () => {
      html.style.overscrollBehaviorX = prevHtml
      body.style.overscrollBehaviorX = prevBody
    }
  }, [overscrollContain])

  useEffect(() => {
    if (embedded) return undefined
    setEditorStatus({ savingState, errorMsg: errorMsg ?? null })
  }, [embedded, savingState, errorMsg])

  useEffect(() => {
    if (embedded) return undefined
    setEditorRetry(onRetrySave ?? null)
  }, [embedded, onRetrySave])

  useEffect(() => {
    if (embedded) return undefined
    return () => {
      clearEditorStatus()
      setEditorRetry(null)
    }
  }, [embedded])

  return (
    <div
      className={
        embedded
          ? 'relative flex h-full w-full flex-col bg-background'
          : 'absolute inset-0 z-40 flex flex-col bg-background'
      }
      style={overscrollContain ? { overscrollBehavior: 'contain' } : undefined}
    >
      {toolbar}
      <div
        ref={scrollRef}
        className={scrollable ? 'flex-1 overflow-auto' : 'flex-1 overflow-hidden'}
        style={bodyStyle}
      >
        {children}
      </div>
    </div>
  )
}

export default EditorShell
