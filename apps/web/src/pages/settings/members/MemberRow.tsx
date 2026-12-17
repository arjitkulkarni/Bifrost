import { X } from 'lucide-react';
import { toast } from 'sonner';
import type { MemberDTO, Role } from '@bifrost/shared';
import { useAuth } from '@/app/auth';
import { Badge, Button, ConfirmDialog, IconButton, Select, TD, TR } from '@/components/ui';
import {
  useActingUser,
  useChangeMemberRole,
  useLeaveOrganization,
  useRemoveMember,
  useWorkspaceView,
} from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { rightsOver, ROLE_LABEL, rolesToGive } from '../roles';

export interface MemberRowProps {
  member: MemberDTO;
  /** Whether the question about removing this member is open. */
  onAsking: (open: boolean) => void;
}

export function MemberRow({ member, onAsking }: MemberRowProps) {
  const actor = useActingUser();
  const live = useWorkspaceView().kind === 'live';
  const rights = rightsOver(member, actor);
  const change = useChangeMemberRole();

  const setRole = (next: Role) =>
    change.mutate(
      { userId: member.userId, role: next },
      {
        onSuccess: () => toast.success(`${member.name} is now ${ROLE_LABEL[next].toLowerCase()}`),
        onError: (error) =>
          toast.error('Could not change the role', { description: errorMessage(error) }),
      },
    );

  return (
    <TR>
      <TD className="wrap-anywhere max-sm:pr-1 sm:min-w-40">
        <p className="font-medium text-ink">
          {member.name}
          {member.userId === actor.id && <span className="font-normal text-ink-muted"> (you)</span>}
        </p>
        <p className="text-[0.8125rem] text-ink-muted">
          {/* A long address breaks before the @ first. */}
          {member.email.split('@')[0]}
          <wbr />@{member.email.split('@')[1]}
        </p>
      </TD>
      <TD className="hidden whitespace-nowrap text-ink-muted sm:table-cell">
        {formatDate(member.joinedAt)}
      </TD>
      <TD className="min-w-36">
        {rights.change ? (
          <Select
            aria-label={`Role of ${member.name}`}
            size="sm"
            options={rolesToGive(actor)}
            value={change.isPending ? change.variables.role : member.role}
            disabled={change.isPending}
            onValueChange={setRole}
          />
        ) : (
          <Badge>{ROLE_LABEL[member.role]}</Badge>
        )}
      </TD>
      <TD className="pl-0 text-right">
        {rights.change && <RemoveMember member={member} onAsking={onAsking} />}
        {rights.leave && live && <LeaveOrganization onAsking={onAsking} />}
      </TD>
    </TR>
  );
}

function RemoveMember({ member, onAsking }: MemberRowProps) {
  const remove = useRemoveMember();
  const view = useWorkspaceView();
  const live = view.kind === 'live';
  return (
    <ConfirmDialog
      onOpenChange={onAsking}
      trigger={
        <IconButton label={`Remove ${member.name}`} size="sm">
          <X aria-hidden />
        </IconButton>
      }
      title={`Remove ${member.name}?`}
      description={
        live
          ? `They lose access to ${view.organizationName} at once. Their approvals and audit entries stay. API keys they created go on working until somebody revokes them.`
          : 'They lose access to this organisation. Their reviews and audit entries stay, because history is never rewritten.'
      }
      confirmLabel="Remove member"
      onConfirm={async () => {
        await remove.mutateAsync(member.userId);
        toast.success(`${member.name} removed`);
      }}
    />
  );
}

/** An admin may end their own membership. The API ends the session with it. */
function LeaveOrganization({ onAsking }: Pick<MemberRowProps, 'onAsking'>) {
  const leave = useLeaveOrganization();
  const view = useWorkspaceView();
  const { me, logout } = useAuth();
  const name = view.kind === 'live' ? view.organizationName : 'the organisation';
  const others = (me?.memberships.length ?? 0) > 1;
  return (
    <ConfirmDialog
      onOpenChange={onAsking}
      trigger={
        <Button size="sm" variant="ghost">
          Leave
        </Button>
      }
      title={`Leave ${name}?`}
      description={`You lose access at once and are signed out. ${
        others
          ? 'After that you can sign in again for your other organisations.'
          : 'This is your only organisation, so you can only sign in again when an admin has added you to one.'
      }`}
      confirmLabel="Leave and sign out"
      cancelLabel="Stay"
      onConfirm={async () => {
        await leave.mutateAsync();
        toast.success(`You have left ${name}`);
        // The session is gone already. This takes its cookies along and leads to the sign-in page.
        await logout();
      }}
    />
  );
}
