import { useState } from 'react';
import { Building2, Check, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import type { MeDTO } from '@bifrost/shared';
import { useAuth } from '@/app/auth';
import { Badge, Button, Code, CopyButton, ErrorState, Skeleton } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { ApiNote } from '../auth/ApiNote';
import { ROLE_LABEL } from './roles';
import { FactRow, Section } from './Section';
import { SignInPrompt } from './SignInPrompt';
import { SourceNote } from './SourceNote';

/** The one tab about a real person, in both workspaces. */
export function AccountTab() {
  const { status, me, unreachable, refresh } = useAuth();
  if (me) return <Account me={me} />;
  if (status === 'loading') {
    return (
      <div aria-busy className="space-y-6">
        <Skeleton className="h-10" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (unreachable) {
    return (
      <ErrorState
        title="Your session could not be checked"
        error={new Error('The API did not answer. The sample workspace still works without it.')}
        onRetry={() => void refresh()}
      />
    );
  }
  return <SignInPrompt />;
}

function Account({ me }: { me: MeDTO }) {
  const live = useIsLive();
  return (
    <>
      {!live && (
        <SourceNote kind="live" className="mb-7">
          from the API: the account you signed in with. What you change in the sample workspace is
          recorded there under this name.
        </SourceNote>
      )}

      <Section
        title="You"
        description="Set when the account was created. Bifröst cannot change them yet."
      >
        <dl>
          <FactRow name="Name">{me.user.name}</FactRow>
          <FactRow name="Email">{me.user.email}</FactRow>
          <FactRow name="Account created">{formatDateTime(me.user.createdAt)}</FactRow>
          <FactRow name="User id">
            <span className="inline-flex flex-wrap items-center gap-1">
              <Code wrap>{me.user.id}</Code>
              <CopyButton value={me.user.id} what="user id" />
            </span>
          </FactRow>
        </dl>
      </Section>

      <Organisations me={me} />

      <Section title="Session" description="In this browser, for all its tabs.">
        <div className="max-w-[64ch] space-y-3 text-sm leading-6 text-ink-4">
          <p>
            The session lives in cookies that scripts on the page cannot read. It is renewed with a
            token that works once. If an old one is ever used again, the API ends the session,
            because that means somebody has a copy.
          </p>
          <p>Signing out ends it here. The API keeps no list of your sessions in other browsers.</p>
          <ApiNote />
        </div>
        <SignOut />
      </Section>
    </>
  );
}

function Organisations({ me }: { me: MeDTO }) {
  const { switchOrg } = useAuth();
  /** The organisation being switched to. */
  const [busy, setBusy] = useState<string | null>(null);

  const change = async (id: string, name: string) => {
    setBusy(id);
    try {
      await switchOrg(id);
      toast.success(`Now working in ${name}`);
    } catch (error) {
      toast.error('Could not switch organisation', { description: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title="Your organisations"
      description={
        me.memberships.length > 1
          ? 'Switching changes the organisation in every tab of this browser.'
          : 'An admin of another organisation can add you with your address. It then appears here.'
      }
    >
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {me.memberships.map((membership) => {
          const { organizationId: id, organizationName: name } = membership;
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <Building2 aria-hidden className="size-5 shrink-0 text-ink-muted" />
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-medium text-ink [overflow-wrap:anywhere]">{name}</p>
                <p className="font-mono text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]">
                  {membership.organizationSlug}
                </p>
              </div>
              <Badge>{ROLE_LABEL[membership.role]}</Badge>
              {id === me.activeOrganizationId ? (
                <span className="inline-flex items-center gap-1.5 text-sm text-ink-3">
                  <Check aria-hidden className="size-4 text-success-fg" />
                  Working here
                </span>
              ) : (
                <Button
                  size="sm"
                  loading={busy === id}
                  disabled={busy !== null && busy !== id}
                  onClick={() => void change(id, name)}
                >
                  Switch to this one
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function SignOut() {
  const { logout } = useAuth();
  const live = useIsLive();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    try {
      await logout();
      // Leaving a real workspace ends on the sign-in page, which says the same.
      if (!live) toast.success('Signed out');
    } catch (error) {
      toast.error('Could not sign out', { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      className="mt-4"
      icon={<LogOut aria-hidden />}
      loading={busy}
      onClick={() => void signOut()}
    >
      Sign out
    </Button>
  );
}
