import type { ReactNode } from 'react'
import { ToolbarSeparator } from './ToolbarSeparator'

interface ToolbarGroupProps {
  children: ReactNode
  first?: boolean
}

export const ToolbarGroup = ({ children, first = false }: ToolbarGroupProps) => (
  <>
    {!first && <ToolbarSeparator />}
    {children}
  </>
)
