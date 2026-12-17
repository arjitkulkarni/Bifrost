import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface OutsideLinkProps {
  href: string;
  children: ReactNode;
  className?: string;
}

const NEW_TAB = { target: '_blank', rel: 'noreferrer' } as const;

const Mark = () => (
  <>
    <ExternalLink aria-hidden className="inline size-3.5 shrink-0 align-[-0.125em]" />
    <span className="sr-only"> (opens in a new tab)</span>
  </>
);

/** A link to another service. It opens a new tab, so that what was typed here is still there. */
export const OutsideLink = ({ href, children, className }: OutsideLinkProps) => (
  <a
    href={href}
    {...NEW_TAB}
    className={cn('font-medium text-accent-fg underline-offset-4 hover:underline', className)}
  >
    {children} <Mark />
  </a>
);

/** The same as a button, for the one thing to do next. */
export const OutsideButton = ({ href, children, className }: OutsideLinkProps) => (
  <Button asChild size="sm" iconRight={<Mark />} className={className}>
    <a href={href} {...NEW_TAB}>
      {children}
    </a>
  </Button>
);
