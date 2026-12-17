import type { Role } from '@bifrost/shared';
import { RoleNote } from '@/components/domain/permissions';
import { hasRole, useActingUser, useMembers } from '@/data/hooks';
import { pluralize } from '@/lib/format';

const NAMED = 3;

/** In place of a control that the role does not allow: what it takes, and who to ask. */
export function WhoCan({ what, minimum }: { what: string; minimum: Role }) {
  const actor = useActingUser();
  const able = (useMembers().data ?? [])
    .filter((m) => hasRole({ ...actor, role: m.role }, minimum))
    .map((m) => m.name);
  const rest = able.length - NAMED;
  const names = [
    ...able.slice(0, NAMED),
    ...(rest > 0 ? [pluralize(rest, 'other person', 'other people')] : []),
  ];
  return (
    <div className="space-y-1">
      <RoleNote what={what} minimum={minimum} />
      {names.length > 0 && (
        <p className="pl-[1.375rem] text-sm text-ink-3">
          Ask {new Intl.ListFormat('en', { type: 'disjunction' }).format(names)}.
        </p>
      )}
    </div>
  );
}
