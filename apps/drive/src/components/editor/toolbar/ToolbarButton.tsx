import type { ReactNode } from 'react'
import { Tooltip } from '@/components/ui/atoms/Tooltip'

interface ToolbarButtonProps {
  label: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}

export const ToolbarButton = ({
  label,
  active,
  disabled,
  onClick,
  children,
}: ToolbarButtonProps) => (
  <Tooltip label={label}>
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault()
      }}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      className={[
        'flex h-8 w-8 items-center justify-center rounded transition',
        disabled ? 'cursor-not-allowed opacity-40' : '',
        active
          ? 'bg-primary/15 text-primary'
          : 'text-textSecondary hover:bg-surfaceLight hover:text-textPrimary',
      ].join(' ')}
    >
      {children}
    </button>
  </Tooltip>
)
