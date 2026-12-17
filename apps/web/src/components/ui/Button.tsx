import type { ComponentPropsWithRef, MouseEvent, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { buttonClass, type ButtonSize, type ButtonVariant } from './buttonClass';
import { renderAsChild } from './slot';
import { Spinner } from './Spinner';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  /** Default `secondary`. Use one `primary` per view. `danger` is for destructive actions. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Square, for a lone icon. Prefer `IconButton`, which also requires a label. */
  iconOnly?: boolean;
  /** Shows a spinner and ignores clicks, but keeps the button focusable so focus is not lost. */
  loading?: boolean;
  /** Icon before the label. */
  icon?: ReactNode;
  /** Icon after the label. */
  iconRight?: ReactNode;
  /** Render the child element (usually a router `Link`) with the button's look. */
  asChild?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  iconOnly = false,
  loading = false,
  icon,
  iconRight,
  asChild = false,
  className,
  children,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  const classes = cn(buttonClass(variant, iconOnly ? `icon-${size}` : size), className);
  const decorate = (inner: ReactNode) => (
    <>
      {loading ? <Spinner /> : icon}
      {inner}
      {iconRight}
    </>
  );

  if (asChild) return renderAsChild(children, { ...props, onClick, className: classes }, decorate);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    // preventDefault also stops a second submit, including one triggered by Enter in a field.
    if (loading) return e.preventDefault();
    onClick?.(e);
  };
  return (
    <button
      type={type}
      className={classes}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
      {...props}
    >
      {decorate(children)}
    </button>
  );
}
