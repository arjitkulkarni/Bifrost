import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { goToSection, type SectionId } from './sections';

/**
 * Link to a part of this page. It waits for the parts above to load first, otherwise they would
 * push the target away while the page scrolls. The hash still ends up in the address bar.
 */
export function SectionLink({
  to,
  className,
  children,
  onNavigate,
  current,
}: {
  to: SectionId;
  className?: string;
  children: ReactNode;
  onNavigate?: () => void;
  current?: boolean;
}) {
  return (
    <Link
      to={`#${to}`}
      preventScrollReset
      aria-current={current ? 'true' : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        onNavigate?.();
        void goToSection(to);
      }}
      className={className}
    >
      {children}
    </Link>
  );
}
