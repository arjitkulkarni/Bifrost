import { Lock } from 'lucide-react';
import type { Role } from '@bifrost/shared';
import { hasRole, useActingUser } from '@/data/hooks';
import { cn } from '@/lib/cn';

/**
 * What the role of the person allows. The API and the sample workspace check it again; asking
 * here is what keeps a control from being offered that can only fail.
 */
export const useHasRole = (minimum: Role): boolean => hasRole(useActingUser(), minimum);

export const useIsAdmin = (): boolean => useHasRole('admin');

/** Says why controls are missing or disabled, next to where they would be. */
export function RoleNote({
  what,
  minimum = 'admin',
  className,
}: {
  /** Starts the sentence: "Connecting a repository". */
  what: string;
  minimum?: Role;
  className?: string;
}) {
  const { role } = useActingUser();
  return (
    <p className={cn('flex items-center gap-2 text-sm text-ink-muted', className)}>
      <Lock aria-hidden className="size-3.5 shrink-0" />
      {what} takes the {minimum} role{minimum === 'owner' ? '' : ' or higher'}. Your role is {role}.
    </p>
  );
}
