import { useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useHostCapabilities } from './host-context.js'
import { useWorkspaceActions } from './workspace/hooks.js'
import { useWorkspaceStore } from './workspace/store.js'

const TIP_DELAY_MS = 300

export interface MastheadButtonsProps {
  readonly onAddProject: () => Promise<void>
  readonly onAddRemoteProject: () => void
  readonly onOpenHistory: () => void
  readonly onOpenSettings: () => void
}

export function MastheadButtons(props: MastheadButtonsProps): React.JSX.Element {
  const capabilities = useHostCapabilities()
  const { t } = useTranslation()
  const driveOpen = useWorkspaceStore((state) => state.driveOpen)
  const terminalOpen = useWorkspaceStore((state) => state.globalTerminal.open)
  const { showDrive, showProjects, toggleGlobalTerminal } = useWorkspaceActions()
  const terminalLabel = terminalOpen ? t('terminal.closeGlobal') : t('terminal.openGlobal')

  const [tip, setTip] = useState<{ label: string; left: number; top: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const warmUntil = useRef(0)

  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    []
  )

  useEffect(() => {
    if (tip === null) return undefined
    const hide = (): void => {
      setTip(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') hide()
    }
    window.addEventListener('blur', hide)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', hide)
      document.removeEventListener('keydown', onKey)
    }
  }, [tip])

  const showTip = (label: string, target: HTMLElement): void => {
    clearTimeout(timer.current)
    const place = (): void => {
      const box = target.getBoundingClientRect()
      setTip({
        label,
        left: Math.round(box.left + box.width / 2),
        top: Math.round(box.bottom + 4),
      })
    }
    if (tip !== null || Date.now() < warmUntil.current) place()
    else timer.current = setTimeout(place, TIP_DELAY_MS)
  }

  const hideTip = (): void => {
    clearTimeout(timer.current)
    if (tip !== null) warmUntil.current = Date.now() + TIP_DELAY_MS
    setTip(null)
  }

  const tipFor = (label: string): ButtonHTMLAttributes<HTMLButtonElement> => ({
    'aria-label': label,
    onPointerEnter: (event) => {
      showTip(label, event.currentTarget)
    },
    onPointerLeave: hideTip,
    onPointerDown: () => {
      clearTimeout(timer.current)
      setTip(null)
    },
    onFocus: (event) => {
      if (event.currentTarget.matches(':focus-visible')) showTip(label, event.currentTarget)
    },
    onBlur: hideTip,
  })

  return (
    <div className="masthead-buttons">
      {capabilities.drive && (
        <button
          type="button"
          className="masthead-button"
          data-rail-drive
          aria-pressed={driveOpen}
          {...tipFor(t('drive.title'))}
          onClick={driveOpen ? showProjects : showDrive}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7h7l2 2h9v11H3V7Z" />
            <path d="M3 7V4h7l2 3h8v2" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="masthead-button"
        data-rail-add-project
        {...tipFor(t('rail.addProject'))}
        onClick={() => {
          void props.onAddProject()
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </button>
      <button
        type="button"
        className="masthead-button"
        data-rail-add-remote-project
        {...tipFor(t('rail.addRemoteProject'))}
        onClick={props.onAddRemoteProject}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v10H4zM9 19h6M12 15v4" />
        </svg>
      </button>
      {capabilities.globalTerminal && (
        <button
          type="button"
          className="masthead-button"
          data-rail-terminal
          aria-pressed={terminalOpen}
          {...tipFor(terminalLabel)}
          onClick={toggleGlobalTerminal}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 7l4 4-4 4M12 15h7" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="masthead-button"
        data-rail-history
        {...tipFor(t('history.open'))}
        onClick={props.onOpenHistory}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4.8a7.2 7.2 0 1 1-6.8 9.6" />
          <path d="M4.8 8.85V5.1m0 3.75h3.75" />
          <path d="M12 8.4V12l2.7 1.65" />
        </svg>
      </button>
      <button
        type="button"
        className="masthead-button"
        data-rail-settings
        {...tipFor(t('settings.open'))}
        onClick={props.onOpenSettings}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
      {tip !== null &&
        createPortal(
          <div className="masthead-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
            {tip.label}
          </div>,
          document.body
        )}
    </div>
  )
}
