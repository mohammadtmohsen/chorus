import type { ReactNode } from 'react'

interface ToolbarRowProps {
  children: ReactNode
  ribbon?: boolean
  noBorder?: boolean
}

export const ToolbarRow = ({ children, ribbon = false, noBorder = false }: ToolbarRowProps) => (
  <div
    className={[
      'flex items-center gap-0.5 py-1.5 pl-2 pr-14',
      noBorder ? '' : 'border-b border-border',
      ribbon ? 'hub-rt-ribbon-row' : '',
    ].join(' ')}
  >
    {children}
  </div>
)
