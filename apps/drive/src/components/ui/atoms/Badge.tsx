import type { HTMLAttributes } from 'react'
import { cx } from '../utils/cx'

export type BadgeTone =
  | 'neutral'
  | 'primary'
  | 'accent'
  | 'reminder'
  | 'alarm'
  | 'sunrise'
  | 'sunset'
  | 'success'
  | 'warning'
  | 'danger'
export type BadgeSize = 'xs' | 'sm'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone
  size?: BadgeSize
}

const toneClasses: Record<BadgeTone, string> = {
  neutral:
    'border-border/80 bg-surfaceLight/70 text-textSecondary shadow-[inset_0_0_0_1px_var(--color-border)]',
  primary: 'border-primary/30 bg-primary/10 text-primary',
  accent: 'border-accent/30 bg-accent/10 text-accent',
  reminder: 'border-primary/30 bg-primary/10 text-primary',
  alarm: 'border-danger/30 bg-danger/10 text-danger',
  sunrise: 'border-sunrise/30 bg-sunrise/10 text-sunrise',
  sunset: 'border-sunset/30 bg-sunset/10 text-sunset',
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-accent/30 bg-accent/10 text-accent',
  danger: 'border-danger/30 bg-danger/10 text-danger',
}

const sizeClasses: Record<BadgeSize, string> = {
  xs: 'px-2 py-0.5 text-[9px] uppercase tracking-[0.18em]',
  sm: 'px-2.5 py-0.5 text-xs uppercase tracking-[0.12em]',
}

export const Badge = ({ className, tone = 'neutral', size = 'sm', ...props }: BadgeProps) => {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-medium leading-none',
        toneClasses[tone],
        sizeClasses[size],
        className
      )}
      {...props}
    />
  )
}
