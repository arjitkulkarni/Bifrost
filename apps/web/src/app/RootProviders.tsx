import { useEffect, useRef } from 'react';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { Outlet } from 'react-router';
import { Toaster } from 'sonner';
import { LIVE_ROOT } from '@/data/view';
import { queryClient } from '@/lib/queryClient';
import { AuthProvider, useAuth } from './auth';
import { useTheme } from './theme';

/**
 * Providers for the sign-in pages and the app. They sit on a lazy layout route instead of around
 * the router because the landing page needs none of them and should not download them.
 */
export default function RootProviders() {
  const { theme } = useTheme();
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ForgetOldAnswers />
        <Outlet />
        <Toaster
          theme={theme}
          position="bottom-right"
          gap={8}
          toastOptions={{
            classNames: {
              toast:
                '!rounded-lg !border !border-line !bg-surface !font-sans !text-sm !text-ink !shadow-pop',
              description: '!text-ink-muted',
              success: '[&_[data-icon]]:!text-success-fg',
              error: '[&_[data-icon]]:!text-danger-fg',
              warning: '[&_[data-icon]]:!text-warning-fg',
              actionButton: '!bg-accent !text-on-accent !font-medium',
            },
          }}
        />
      </AuthProvider>
    </QueryClientProvider>
  );
}

/**
 * What one account has loaded must not be there for the next one on the same computer, and an
 * organisation somebody left behind does not have to stay in memory.
 *
 * An effect and not a cleanup function: at this point the pages of the old organisation are gone,
 * so no mounted query loses the data under it.
 */
function ForgetOldAnswers() {
  const { me } = useAuth();
  const client = useQueryClient();
  const user = me?.user.id ?? null;
  const organization = me?.activeOrganizationId ?? null;
  const before = useRef({ user, organization });
  useEffect(() => {
    const previous = before.current;
    before.current = { user, organization };
    if (previous.user === user && previous.organization === organization) return;
    client.removeQueries({
      queryKey: [LIVE_ROOT],
      predicate: ({ queryKey }) => previous.user !== user || queryKey[1] !== organization,
    });
  }, [client, user, organization]);
  return null;
}
