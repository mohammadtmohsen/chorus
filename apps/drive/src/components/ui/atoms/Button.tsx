import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cx } from '../utils/cx'
import { Tooltip } from './Tooltip'

export type ButtonVariant =
  'primary' | 'secondary' | 'ghost' | 'ghost-danger' | 'ghost-success' | 'danger'
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  fullWidth?: boolean | undefined
  tooltip?: string | undefined
}

const sizeClasses: Record<ButtonSize, string> = {
  xs: 'min-h-8 px-2 py-1.5 text-xs',
  sm: 'min-h-8 px-3 py-1.5 text-sm',
  md: 'min-h-8 px-3 py-1.5 text-sm',
  lg: 'min-h-10 px-3 py-2 text-base',
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'border border-primary/55 bg-primary/15 text-primary shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-primary/20 hover:text-textPrimary',
  secondary:
    'border border-border bg-background/70 text-textSecondary hover:border-primary/45 hover:bg-surfaceLight/55 hover:text-textPrimary',
  ghost: 'text-textSecondary hover:bg-primary/10 hover:text-primary',
  'ghost-danger': 'text-textMuted hover:bg-danger/10 hover:text-danger',
  'ghost-success': 'text-textMuted hover:bg-success/10 hover:text-success',
  danger:
    'border border-danger/55 bg-danger/15 text-danger shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-danger/20 hover:text-textPrimary',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      fullWidth = false,
      size = 'md',
      variant = 'primary',
      type = 'button',
      tooltip,
      'aria-label': ariaLabel,
      ...props
    },
    ref
  ) => {
    const btn = (
      <button
        ref={ref}
        type={type}
        aria-label={ariaLabel ?? tooltip}
        className={cx(
          'inline-flex items-center justify-center gap-2 rounded-md font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/35 disabled:cursor-not-allowed disabled:opacity-40',
          sizeClasses[size],
          variantClasses[variant],
          fullWidth && 'w-full',
          className
        )}
        {...props}
      />
    )
    if (!tooltip) return btn
    return (
      <Tooltip label={tooltip} className={fullWidth ? 'w-full' : undefined}>
        {btn}
      </Tooltip>
    )
  }
)

Button.displayName = 'Button'
