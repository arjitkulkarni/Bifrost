import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * `cn()` joins class names (clsx) and resolves Tailwind conflicts (tailwind-merge), so a
 * component's defaults can be overridden by a caller's `className` (`cn('px-4', 'px-2')` -> `px-2`).
 *
 * tailwind-merge is told about Bifröst's custom theme keys (shadows, animations, the 2xs text
 * size); without that, `shadow-card` would be mistaken for a shadow *colour* and would not
 * replace `shadow-none`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      shadow: ['card', 'pop'],
      text: ['2xs'],
      animate: [
        'fade-in',
        'fade-out',
        'pop-in',
        'pop-out',
        'slide-in-left',
        'slide-out-left',
        'pulse-dot',
        'shimmer',
        'progress',
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
