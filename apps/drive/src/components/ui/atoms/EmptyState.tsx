import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../utils/cx'
import { Card } from './Card'

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode
  description: ReactNode
  action?: ReactNode
}

export const EmptyState = ({
  action,
  className,
  description,
  title,
  ...props
}: EmptyStateProps) => {
  return (
    <Card
      borderStyle="dashed"
      padding="sm"
      tone="background"
      className={cx('text-left', className)}
      {...props}
    >
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-textPrimary">{title}</h3>
        <p className="text-sm leading-6 text-textSecondary">{description}</p>
        {action && <div className="pt-2">{action}</div>}
      </div>
    </Card>
  )
}
