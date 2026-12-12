import type { KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useDialog } from './useDialog.js'

export type RepositorySettingsTab = 'capture' | 'command'

export function RepositorySettingsDialog(props: {
  readonly id: string
  readonly name: string
  readonly tab: RepositorySettingsTab
  readonly commandAvailable: boolean
  readonly onTab: (tab: RepositorySettingsTab) => void
  readonly onClose: () => void
  readonly children: ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const dialog = useDialog<HTMLElement>(dismiss)
  const tabs: readonly RepositorySettingsTab[] = props.commandAvailable
    ? ['capture', 'command']
    : ['capture']

  function dismiss(): void {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && dialog.current?.contains(field)) field.blur()
    props.onClose()
  }

  const moveTab = (event: KeyboardEvent<HTMLButtonElement>): void => {
    let next: RepositorySettingsTab
    switch (event.key) {
      case 'Home':
        next = 'capture'
        break
      case 'End':
        next = props.commandAvailable ? 'command' : 'capture'
        break
      case 'ArrowLeft':
      case 'ArrowRight':
        next = props.tab === 'capture' && props.commandAvailable ? 'command' : 'capture'
        break
      default:
        return
    }
    event.preventDefault()
    dialog.current?.querySelector<HTMLButtonElement>(`[data-settings-tab="${next}"]`)?.focus()
    props.onTab(next)
  }

  return createPortal(
    <div
      className="sheet-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <section
        ref={dialog}
        id={props.id}
        className="sheet repository-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${props.id}-title`}
      >
        <header className="repository-settings-head">
          <h2 id={`${props.id}-title`}>{t('project.repos.settingsTitle', { repo: props.name })}</h2>
          <button type="button" className="traffic-action" onClick={dismiss}>
            {t('workspace.close')}
          </button>
        </header>
        <div
          className="repository-settings-tabs"
          role="tablist"
          aria-labelledby={`${props.id}-title`}
        >
          {tabs.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`${props.id}-${tab}-tab`}
              data-settings-tab={tab}
              aria-selected={props.tab === tab}
              aria-controls={`${props.id}-${tab}-panel`}
              tabIndex={props.tab === tab ? 0 : -1}
              onClick={() => {
                props.onTab(tab)
              }}
              onKeyDown={moveTab}
            >
              {t(tab === 'command' ? 'run.customCommand' : 'project.repos.captureTab')}
            </button>
          ))}
        </div>
        {tabs.map((tab) => (
          <div
            key={tab}
            role="tabpanel"
            id={`${props.id}-${tab}-panel`}
            aria-labelledby={`${props.id}-${tab}-tab`}
            hidden={props.tab !== tab}
            className="repository-settings-body"
          >
            {props.tab === tab && props.children}
          </div>
        ))}
      </section>
    </div>,
    document.body
  )
}
