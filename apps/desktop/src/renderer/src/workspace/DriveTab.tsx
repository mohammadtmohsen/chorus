import { useTranslation } from 'react-i18next'
import { useWorkspaceActions } from './hooks.js'
import { useWorkspaceStore } from './store.js'

export function DriveTab(): React.JSX.Element {
  const { t } = useTranslation()
  const driveOpen = useWorkspaceStore((state) => state.driveOpen)
  const { showDrive } = useWorkspaceActions()
  return (
    <div className="workspace-tab drive-tab" data-active={driveOpen}>
      <button
        type="button"
        className="workspace-tab-main"
        data-drive-tab
        role="tab"
        aria-selected={driveOpen}
        title={t('drive.title')}
        onClick={showDrive}
      >
        <svg className="workspace-tab-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h7l2 2h9v11H3V7Z" />
          <path d="M3 7V4h7l2 3h8v2" />
        </svg>
        <span className="workspace-tab-title">{t('drive.title')}</span>
      </button>
    </div>
  )
}
