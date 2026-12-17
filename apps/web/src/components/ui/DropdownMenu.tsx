import type { ComponentProps, ReactNode } from 'react';
import { Check } from 'lucide-react';
import { DropdownMenu as Radix } from 'radix-ui';
import { cn } from '@/lib/cn';

export const FLOATING_CLASS =
  'z-50 rounded-lg border border-line bg-surface shadow-pop outline-none data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out';

const ITEM_CLASS =
  'relative flex min-h-8 cursor-pointer items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-sm text-ink-2 outline-none select-none ' +
  'data-highlighted:bg-surface-3 data-highlighted:text-ink data-disabled:pointer-events-none data-disabled:opacity-50 ' +
  '[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-muted';

export interface DropdownMenuProps {
  /** A single button element. */
  trigger: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function DropdownMenu({
  trigger,
  align = 'end',
  side = 'bottom',
  className,
  open,
  onOpenChange,
  children,
}: DropdownMenuProps) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align={align}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            FLOATING_CLASS,
            'max-h-(--radix-dropdown-menu-content-available-height) min-w-48 overflow-y-auto p-1',
            className,
          )}
        >
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export interface DropdownMenuItemProps extends ComponentProps<typeof Radix.Item> {
  icon?: ReactNode;
  tone?: 'default' | 'danger';
}

/** Use `onSelect` for actions, or `asChild` with a router Link inside. */
export function DropdownMenuItem({
  icon,
  tone = 'default',
  className,
  children,
  asChild,
  ...props
}: DropdownMenuItemProps) {
  return (
    <Radix.Item
      asChild={asChild}
      className={cn(
        ITEM_CLASS,
        tone === 'danger' &&
          'text-danger-fg data-highlighted:bg-danger-tint data-highlighted:text-danger-fg [&_svg]:text-danger-fg',
        className,
      )}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {icon}
          {children}
        </>
      )}
    </Radix.Item>
  );
}

export const DropdownMenuLabel = ({ className, ...props }: ComponentProps<typeof Radix.Label>) => (
  <Radix.Label
    className={cn('px-2.5 pt-2 pb-1 text-xs font-medium text-ink-muted', className)}
    {...props}
  />
);

export const DropdownMenuSeparator = () => <Radix.Separator className="-mx-1 my-1 h-px bg-line" />;

export interface DropdownMenuRadioGroupProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: ReadonlyArray<{ value: V; label: ReactNode; hint?: ReactNode }>;
}

export function DropdownMenuRadioGroup<V extends string>({
  value,
  onValueChange,
  options,
}: DropdownMenuRadioGroupProps<V>) {
  return (
    <Radix.RadioGroup value={value} onValueChange={(next) => onValueChange(next as V)}>
      {options.map((option) => (
        <Radix.RadioItem key={option.value} value={option.value} className={ITEM_CLASS}>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{option.label}</span>
            {option.hint && <span className="block text-xs text-ink-muted">{option.hint}</span>}
          </span>
          <Radix.ItemIndicator>
            <Check aria-hidden className="!text-accent-fg" />
          </Radix.ItemIndicator>
        </Radix.RadioItem>
      ))}
    </Radix.RadioGroup>
  );
}

export function DropdownMenuCheckboxItem({
  checked,
  onCheckedChange,
  children,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Radix.CheckboxItem
      checked={checked}
      onCheckedChange={onCheckedChange}
      // Keep the menu open so several boxes can be changed in one visit.
      onSelect={(e) => e.preventDefault()}
      className={cn(ITEM_CLASS, 'pr-8')}
    >
      {children}
      <Radix.ItemIndicator className="absolute right-2.5">
        <Check aria-hidden className="!text-accent-fg" />
      </Radix.ItemIndicator>
    </Radix.CheckboxItem>
  );
}
