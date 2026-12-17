import { createContext, useContext, type ReactNode } from 'react';
import { Button, type ButtonProps } from './Button';

/** True inside `Tooltip`, where the native title would show a second, duplicate hint. */
export const InsideTooltip = createContext(false);

type OwnedByIconButton = 'children' | 'icon' | 'iconRight' | 'iconOnly' | 'asChild';

export interface IconButtonProps extends Omit<ButtonProps, OwnedByIconButton> {
  /** Accessible name, also shown as a native tooltip on hover. */
  label: string;
  /** The icon. */
  children: ReactNode;
}

export function IconButton({
  label,
  children,
  variant = 'ghost',
  title,
  loading,
  ...props
}: IconButtonProps) {
  const insideTooltip = useContext(InsideTooltip);
  return (
    <Button
      iconOnly
      variant={variant}
      loading={loading}
      aria-label={label}
      title={title ?? (insideTooltip ? undefined : label)}
      {...props}
    >
      {loading ? null : children}
    </Button>
  );
}
