/**
 * Button styling without the component. Kept free of `cn` (and so of tailwind-merge, 9 KB gzip)
 * because the entry chunk and the landing page use it: `<Link className={buttonClass('primary')}>`.
 * Nothing here overlaps, so there are no conflicts to merge.
 */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

const BASE =
  'relative inline-flex shrink-0 items-center justify-center rounded-md border font-medium whitespace-nowrap ' +
  'no-underline transition-[background-color,border-color,color,translate] duration-150 ease-out-soft select-none ' +
  'active:translate-y-px disabled:pointer-events-none disabled:opacity-50 ' +
  'aria-disabled:cursor-not-allowed aria-disabled:active:translate-y-0 [&_svg]:shrink-0';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-(--ui-accent-solid) text-on-accent hover:bg-(--ui-accent-hover)',
  secondary:
    'border-(--ui-control-line) bg-surface text-ink-2 hover:border-(--ui-control-line-hover) hover:bg-surface-2 hover:text-ink',
  ghost: 'border-transparent bg-transparent text-ink-3 hover:bg-surface-3 hover:text-ink',
  danger:
    'border-[color-mix(in_oklab,var(--bf-danger-fg)_45%,var(--bf-bg-1))] bg-surface text-danger-fg hover:border-danger-fg hover:bg-danger-tint',
};

const SIZES = {
  sm: 'h-8 gap-1.5 px-3 text-[0.8125rem] [&_svg]:size-3.5',
  md: 'h-10 gap-2 px-4 text-sm [&_svg]:size-4',
  'icon-sm': 'size-8 [&_svg]:size-4',
  'icon-md': 'size-10 [&_svg]:size-[1.125rem]',
} as const;

export const buttonClass = (
  variant: ButtonVariant = 'secondary',
  size: keyof typeof SIZES = 'md',
): string => `${BASE} ${VARIANTS[variant]} ${SIZES[size]}`;
