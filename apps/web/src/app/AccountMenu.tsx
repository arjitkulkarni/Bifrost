import { useState } from 'react';
import { LogOut, RotateCw, Settings2 } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { toast } from 'sonner';
import type { MeDTO } from '@bifrost/shared';
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  Skeleton,
} from '@/components/ui';
import { useIsLive } from '@/data/view';
import { errorMessage } from '@/lib/api';
import { humanize } from '@/lib/format';
import { useAuth } from './auth';
import { preloadPage } from './pages';
import { authHref, sectionOf } from './redirect';

/** Who is signed in, and the organisations they can work in. */
export function AccountMenu() {
  const { status, me, unreachable, refresh } = useAuth();
  const { pathname } = useLocation();

  if (status === 'loading') {
    return (
      <div role="status">
        <span className="sr-only">Checking your session</span>
        <Skeleton className="size-8 rounded-full" />
      </div>
    );
  }
  if (me) return <SignedInMenu me={me} />;
  if (unreachable) {
    return (
      <Button
        size="sm"
        icon={<RotateCw aria-hidden />}
        title="The API did not answer, so your session could not be checked. The sample workspace still works."
        onClick={() => void refresh()}
      >
        Retry sign-in
      </Button>
    );
  }
  return (
    <Button asChild size="sm" onPointerEnter={() => preloadPage('login')}>
      <Link to={authHref('/login', sectionOf(pathname))}>Sign in</Link>
    </Button>
  );
}

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  return (
    (words[0]?.[0] ?? '?') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')
  ).toUpperCase();
};

function SignedInMenu({ me }: { me: MeDTO }) {
  const { logout, switchOrg } = useAuth();
  const isLive = useIsLive();
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>, done: string | null, failed: string) => {
    setBusy(true);
    try {
      await action();
      if (done) toast.success(done);
    } catch (error) {
      toast.error(failed, { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const changeOrg = (id: string) => {
    if (id === me.activeOrganizationId) return;
    const name = me.memberships.find((m) => m.organizationId === id)?.organizationName;
    void run(() => switchOrg(id), `Now working in ${name}`, 'Could not switch organisation');
  };

  return (
    <DropdownMenu
      className="w-64"
      trigger={
        <button
          type="button"
          aria-label={`Account: ${me.user.name}`}
          aria-busy={busy || undefined}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-surface transition-opacity duration-150 hover:opacity-85 focus-visible:rounded-full aria-busy:opacity-50"
        >
          {initials(me.user.name)}
        </button>
      }
    >
      <div className="px-2.5 pt-2 pb-2.5">
        <p className="truncate text-sm font-medium text-ink">{me.user.name}</p>
        <p className="truncate text-[0.8125rem] text-ink-muted">{me.user.email}</p>
      </div>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Organisation</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={me.activeOrganizationId}
        onValueChange={changeOrg}
        options={me.memberships.map((m) => ({
          value: m.organizationId,
          label: m.organizationName,
          hint: humanize(m.role),
        }))}
      />
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link to="/app/settings">
          <Settings2 aria-hidden />
          Settings
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem
        icon={<LogOut aria-hidden />}
        // Leaving a real workspace ends on the sign-in page, which says the same.
        onSelect={() => void run(logout, isLive ? null : 'Signed out', 'Could not sign out')}
      >
        Sign out
      </DropdownMenuItem>
    </DropdownMenu>
  );
}
