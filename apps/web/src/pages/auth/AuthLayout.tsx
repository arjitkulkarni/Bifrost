import type { ReactNode } from 'react';
import { ArrowRight, CircleAlert, Info } from 'lucide-react';
import { Link } from 'react-router';
import { Logo } from '@/app/Logo';
import { preloadPage } from '@/app/pages';
import { ThemeToggle } from '@/app/ThemeToggle';
import { sampleHref } from '@/app/workspaceChoice';
import { Button } from '@/components/ui';
import { ApiNote } from './ApiNote';
import { GateStack } from './GateStack';

/** Form on the left; on wide screens, a working miniature of a release decision on the right. */
export function AuthLayout({
  title,
  description,
  notice,
  formError,
  children,
  switchPrompt,
}: {
  title: string;
  description: ReactNode;
  /** Why the visitor is here, when they did not ask for this page. */
  notice?: ReactNode;
  formError: ReactNode;
  children: ReactNode;
  switchPrompt: ReactNode;
}) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[minmax(28rem,5fr)_7fr]">
      <div className="flex min-h-dvh flex-col bg-surface px-5 sm:px-10 lg:border-r lg:border-line">
        <header className="flex h-16 shrink-0 items-center justify-between">
          <Link to="/" aria-label="Bifröst start page" className="-mx-1 block rounded px-1 py-1">
            <Logo />
          </Link>
          <ThemeToggle />
        </header>
        <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-8">
          <h1 className="display-title text-[2rem]">{title}</h1>
          <p className="mt-2 text-[0.9375rem] text-ink-4">{description}</p>
          {notice && (
            <p
              role="status"
              className="mt-6 flex gap-2.5 rounded-md bg-accent-tint px-3 py-2.5 text-sm text-ink-2"
            >
              <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-fg" />
              {notice}
            </p>
          )}
          <div role="alert" className="mt-6 empty:mt-0">
            {formError && (
              <p className="flex animate-fade-in gap-2.5 rounded-md bg-danger-tint px-3 py-2.5 text-sm text-danger-fg">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>{formError}</span>
              </p>
            )}
          </div>
          <div className="mt-6">{children}</div>
          <p className="mt-5 text-sm text-ink-4">{switchPrompt}</p>
          <div className="mt-8 space-y-5 border-t border-line pt-6">
            <div>
              <Button
                asChild
                className="w-full"
                iconRight={<ArrowRight aria-hidden />}
                onPointerEnter={() => preloadPage('overview')}
              >
                <Link to={sampleHref()}>Explore the sample workspace</Link>
              </Button>
              <p className="mt-2 text-[0.8125rem] text-ink-muted">
                No account needed. Every screen runs on example data saved in your browser.
              </p>
            </div>
            <ApiNote />
          </div>
        </main>
      </div>
      <aside aria-label="How a release decision is made" className="hidden lg:block">
        <GateStack />
      </aside>
    </div>
  );
}
