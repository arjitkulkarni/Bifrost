import { Check, Circle } from 'lucide-react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '@/app/auth';
import { authHref, DEFAULT_DESTINATION, safeRedirect } from '@/app/redirect';
import { Button, Field, Input } from '@/components/ui';
import { cn } from '@/lib/cn';
import { AuthLayout } from './AuthLayout';
import { PasswordInput } from './PasswordInput';
import { useAuthForm } from './useAuthForm';
import { PASSWORD_RULES, validateRegister } from './validate';

export default function RegisterPage() {
  const { status, register } = useAuth();
  const [params] = useSearchParams();
  // Only for somebody who turns out to have an account: a new organisation is empty, so whatever
  // address they came from leads nowhere in it.
  const loginHref = authHref('/login', safeRedirect(params.get('next')));

  const form = useAuthForm({
    initial: { name: '', email: '', password: '', organizationName: '' },
    validate: validateRegister,
    submit: async (values) => {
      await register(values);
      toast.success('Account created', {
        description: `You are the owner of ${values.organizationName.trim()}.`,
      });
    },
  });

  if (status === 'authenticated') return <Navigate to={DEFAULT_DESTINATION} replace />;

  const taken = form.errors.email?.includes('already exists');
  return (
    <AuthLayout
      title="Create an account"
      description="You get an organisation of your own, where you connect repositories and decide how strict their gates are."
      formError={form.formError}
      switchPrompt={
        <>
          Already registered?{' '}
          <Link
            to={loginHref}
            className="font-medium text-accent-fg underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <form {...form.formProps} className="space-y-4">
        <Field label="Your name" error={form.errors.name} required>
          <Input {...form.field('name')} autoComplete="name" />
        </Field>
        <Field
          label="Email"
          required
          error={
            taken ? (
              <>
                This address already has an account.{' '}
                <Link
                  to={loginHref}
                  state={{ email: form.values.email }}
                  className="font-medium underline"
                >
                  Sign in with it
                </Link>
                , or use another one.
              </>
            ) : (
              form.errors.email
            )
          }
        >
          <Input
            {...form.field('email')}
            type="email"
            autoComplete="username"
            autoCapitalize="none"
          />
        </Field>
        <Field
          label="Password"
          error={form.errors.password}
          hint={<PasswordChecklist password={form.values.password} />}
          required
        >
          <PasswordInput {...form.field('password')} autoComplete="new-password" />
        </Field>
        <Field
          label="Organisation"
          error={form.errors.organizationName}
          hint="Your team or company. You become its owner."
          required
        >
          <Input {...form.field('organizationName')} autoComplete="organization" />
        </Field>
        <Button type="submit" variant="primary" loading={form.busy} className="w-full">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}

function PasswordChecklist({ password }: { password: string }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-0.5">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        const Icon = met ? Check : Circle;
        return (
          <li
            key={rule.id}
            className={cn(
              'flex items-center gap-1.5 transition-colors duration-150',
              met && 'text-success-fg',
            )}
          >
            <Icon aria-hidden className={met ? 'size-3.5' : 'mx-0.5 size-2.5'} />
            {rule.label}
            <span className="sr-only">{met ? '(done)' : '(needed)'}</span>
          </li>
        );
      })}
    </ul>
  );
}
