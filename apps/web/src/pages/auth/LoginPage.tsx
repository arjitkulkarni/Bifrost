import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { useAuth, type SessionEnd } from '@/app/auth';
import { authHref, safeRedirect } from '@/app/redirect';
import { Button, Field, Input } from '@/components/ui';
import { useApiMeta } from './ApiNote';
import { AuthLayout } from './AuthLayout';
import { PasswordInput } from './PasswordInput';
import { useAuthForm } from './useAuthForm';
import { validateLogin } from './validate';

const NOTICE: Record<SessionEnd, string> = {
  signed_out: 'You are signed out.',
  expired: 'Your session has ended. Sign in to go on where you were.',
};

export default function LoginPage() {
  const { status, login } = useAuth();
  const ended = useEndOfSession();
  const [params] = useSearchParams();
  const destination = safeRedirect(params.get('next'));
  // The registration page hands over the address when it turns out to be registered already.
  const { email = '' } = (useLocation().state ?? {}) as { email?: string };
  const meta = useApiMeta();

  const form = useAuthForm({
    initial: { email, password: '' },
    validate: validateLogin,
    submit: login,
  });

  // Covers both a successful submit and visiting this page while signed in.
  if (status === 'authenticated') return <Navigate to={destination} replace />;

  return (
    <AuthLayout
      title="Sign in"
      description="Go on to the projects and pull requests of your organisation."
      notice={ended && NOTICE[ended]}
      formError={
        form.formError && (
          <>
            {form.formError}
            {meta.data?.features.inMemoryDatabase &&
              ' If the API has restarted since you registered, create the account again.'}
          </>
        )
      }
      switchPrompt={
        <>
          No account yet?{' '}
          <Link
            to={authHref('/register', destination)}
            className="font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Create one
          </Link>
        </>
      }
    >
      <form {...form.formProps} className="space-y-4">
        <Field label="Email" error={form.errors.email} required>
          <Input
            {...form.field('email')}
            type="email"
            autoComplete="username"
            autoCapitalize="none"
          />
        </Field>
        <Field label="Password" error={form.errors.password} required>
          <PasswordInput {...form.field('password')} autoComplete="current-password" />
        </Field>
        <Button type="submit" variant="primary" loading={form.busy} className="w-full">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}

/** How the last session ended. Read once: the next visit to this page has nothing to explain. */
function useEndOfSession(): SessionEnd | null {
  const { ended, acknowledgeEnd } = useAuth();
  const [shown] = useState(ended);
  useEffect(() => acknowledgeEnd(), [acknowledgeEnd]);
  return shown;
}
