import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'

export const SidebarSearch = ({ onOpen }: { onOpen: () => void }) => {
  const { t: translate } = useTranslation()
  return (
    <div className="flex h-[50px] shrink-0 items-center border-b border-border p-2">
      <button
        type="button"
        onClick={onOpen}
        aria-label={translate('tree.searchDriveByNameAndContents')}
        title={translate('tree.searchCommandK')}
        className="flex w-full items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1.5 text-left transition hover:border-primary/55 hover:bg-surfaceLight/60"
      >
        <Search className="h-3.5 w-3.5 shrink-0 text-textMuted" />
        <span className="min-w-0 flex-1 truncate text-sm text-textMuted">
          {translate('common.search')}
        </span>
        <kbd className="shrink-0 rounded border border-border px-1 py-px text-[10px] text-textMuted">
          ⌘K
        </kbd>
      </button>
    </div>
  )
}
