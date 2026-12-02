import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'

export interface CardSelectToggleProps {
  selected: boolean
  selectionActive: boolean
  onToggle: () => void
}

export const CardSelectToggle = ({
  selected,
  selectionActive,
  onToggle,
}: CardSelectToggleProps) => {
  const { t: translate } = useTranslation()
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      aria-label={selected ? translate('common.deselect') : translate('common.select')}
      className={`absolute left-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-sm border transition ${
        selected
          ? 'border-primary bg-primary text-background'
          : 'border-border bg-background/80 text-transparent hover:border-primary'
      } ${selectionActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
    >
      <Check className="h-3 w-3" strokeWidth={3} />
    </button>
  )
}
