import { useEffect } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/app/Logo';
import { ThemeToggle } from '@/app/ThemeToggle';
import { sampleHref } from '@/app/workspaceChoice';
import { buttonClass } from '@/components/ui/buttonClass';
import { Guide } from './Guide';
import { Start } from './Start';

const PARTS = [
  ['workflow', 'The workflow'],
  ['pages', 'Page by page'],
  ['reading', 'Read a report'],
  ['own-code', 'Your own code'],
  ['questions', 'Questions'],
] as const;

/**
 * The way in for somebody who has never seen the app: watch it, try it in one of two roles, or read
 * how everything works. The tours themselves play in the app, see src/tour.
 */
export default function TryMePage() {
  // The browser looked for the part in the address before this page had been downloaded.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id && window.scrollY === 0) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <>
      <a
        href="#main"
        className="fixed top-2 left-2 z-50 -translate-y-16 rounded-md bg-ink px-3 py-2 text-sm font-medium text-surface focus-visible:translate-y-0"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-line bg-canvas">
        <div className="mx-auto flex h-14 max-w-[78rem] items-center gap-4 px-4 sm:px-6 lg:px-8">
          <Link to="/" aria-label="Bifröst, start page">
            <Logo />
          </Link>
          <nav aria-label="On this page" className="ml-4 hidden gap-1 lg:flex">
            {PARTS.map(([id, label]) => (
              <Link
                key={id}
                to={`#${id}`}
                className="flex h-14 items-center px-3 text-sm text-ink-3 transition-colors duration-150 hover:text-ink"
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            <ThemeToggle />
            <Link to={sampleHref()} className={buttonClass('secondary', 'sm')}>
              Open the sample
            </Link>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="scroll-mt-14 outline-none">
        <Start />
        <Guide />
      </main>
    </>
  );
}
