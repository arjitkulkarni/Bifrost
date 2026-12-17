import { useRef, useState } from 'react';
import { UserPlus } from 'lucide-react';
import type { Role } from '@bifrost/shared';
import {
  Button,
  EmptyState,
  ErrorState,
  Panel,
  SearchInput,
  Skeleton,
  Table,
  TBody,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { useActingUser, useIsLive, useMembers } from '@/data/hooks';
import { pluralize } from '@/lib/format';
import { SourceNote } from '../SourceNote';
import { useReturnFocus } from '../useReturnFocus';
import { AddMemberDialog } from './AddMemberDialog';
import { MemberRow } from './MemberRow';
import { RoleMatrix } from './RoleMatrix';

/** A shorter list is read faster than it is searched. */
const SEARCH_FROM = 10;

export function MembersTab() {
  const live = useIsLive();
  const actor = useActingUser();
  const isAdmin = useIsAdmin();
  const members = useMembers();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  useReturnFocus(adding || asking, addButton);

  const all = members.data ?? [];
  const wanted = search.trim().toLowerCase();
  const shown = all.filter(({ name, email }) => `${name} ${email}`.toLowerCase().includes(wanted));

  return (
    <div className="space-y-8">
      {!live && (
        <SourceNote kind="sample">
          members, all made up. Changes stay in this browser and follow the same rules as in a real
          organisation.
        </SourceNote>
      )}

      <Panel
        title="Members"
        description={members.data && pluralize(all.length, 'person', 'people')}
        actions={
          isAdmin && (
            <Button
              ref={addButton}
              size="sm"
              variant="primary"
              icon={<UserPlus aria-hidden />}
              onClick={() => setAdding(true)}
            >
              Add member
            </Button>
          )
        }
        padded={false}
        footer={<Rules role={actor.role} />}
      >
        {members.isError ? (
          <ErrorState
            title="Could not load the members"
            error={members.error}
            onRetry={() => void members.refetch()}
          />
        ) : !members.data ? (
          <div aria-busy className="space-y-5 p-5">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        ) : (
          <>
            {all.length >= SEARCH_FROM && (
              <div className="border-b border-line px-4 py-3">
                <SearchInput
                  label="Search members"
                  placeholder="Name or email"
                  size="sm"
                  value={search}
                  onValueChange={setSearch}
                  className="max-w-xs"
                />
              </div>
            )}
            {shown.length === 0 ? (
              <EmptyState title="Nobody has this name or address" />
            ) : (
              <Table label="Members">
                <THead>
                  <TR>
                    <TH>Person</TH>
                    <TH className="hidden sm:table-cell">Joined</TH>
                    <TH className="w-36 sm:w-44">Role</TH>
                    <TH className="w-0">
                      <span className="sr-only">Remove or leave</span>
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  {shown.map((member) => (
                    <MemberRow key={member.userId} member={member} onAsking={setAsking} />
                  ))}
                </TBody>
              </Table>
            )}
          </>
        )}
      </Panel>

      <RoleMatrix own={actor.role} />
      {isAdmin && <AddMemberDialog open={adding} onOpenChange={setAdding} />}
    </div>
  );
}

/** Why some roles above cannot be changed, for the person who looks at them. */
function Rules({ role }: { role: Role }) {
  if (role === 'owner') return 'The owner keeps this role and cannot be removed.';
  if (role === 'admin')
    return 'Only the owner can make someone an admin, and change or remove an admin. Nobody can change their own role.';
  return <RoleNote what="Adding and changing members" />;
}
