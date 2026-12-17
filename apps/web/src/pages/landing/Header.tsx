import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/app/Logo';
import { ThemeToggle } from '@/app/ThemeToggle';
import { Glyph } from '@/components/ui/Glyph';
import { buttonClass } from '@/components/ui/buttonClass';
import { SectionLink } from './SectionLink';
import { WorkspaceLink } from './WorkspaceLink';
import { SECTION_IDS, type SectionId } from './sections';
import { useHasSession } from './session';

const LABELS: Record<SectionId, string> = {
  reason: 'The problem',
  decides: 'How it works',
  playground: 'Try it',
  built: 'What is built',
  run: 'Run it',
  why: 'Design decisions',
};

export function Header() {
  const signedIn = useHasSession();
  const current = useCurrentSection();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      // The focused link is about to disappear, and the keyboard would start over at the top.
      menuButton.current?.focus();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas">
      <div className="mx-auto flex h-14 max-w-[90rem] items-center gap-4 px-4 sm:px-6 lg:px-10">
        <Link to="/" aria-label="Bifröst, top of page" onClick={() => scrollTo({ top: 0 })}>
          <Logo />
        </Link>
        <nav aria-label="On this page" className="ml-4 hidden gap-1 xl:flex">
          {SECTION_IDS.map((id) => (
            <SectionLink
              key={id}
              to={id}
              current={current === id}
              className="relative flex h-14 items-center px-3 text-sm text-ink-3 transition-colors duration-150 after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:origin-left after:scale-x-0 after:bg-accent after:transition-transform after:duration-200 hover:text-ink aria-[current]:text-ink aria-[current]:after:scale-x-100"
            >
              {LABELS[id]}
            </SectionLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <ThemeToggle />
          <Link to="/tryme" className={`max-sm:hidden ${buttonClass('ghost', 'sm')}`}>
            Guided tour
          </Link>
          {!signedIn && (
            <Link to="/login" className={`max-sm:hidden ${buttonClass('ghost', 'sm')}`}>
              Sign in
            </Link>
          )}
          <WorkspaceLink own={signedIn} size="sm" />
          <button
            ref={menuButton}
            type="button"
            aria-expanded={open}
            aria-controls="page-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen(!open)}
            className={`xl:hidden ${buttonClass('ghost', 'icon-sm')}`}
          >
            <Glyph name={open ? 'close' : 'menu'} />
          </button>
        </div>
      </div>
      <nav
        id="page-menu"
        aria-label="Page menu"
        hidden={!open}
        className="animate-fade-in absolute inset-x-0 top-full border-y border-line bg-surface px-4 py-2 shadow-pop sm:px-6 xl:hidden"
      >
        {SECTION_IDS.map((id) => (
          <SectionLink
            key={id}
            to={id}
            current={current === id}
            onNavigate={() => setOpen(false)}
            className="flex h-11 items-center border-b border-line text-[0.9375rem] text-ink-2 aria-[current]:font-medium aria-[current]:text-accent-fg"
          >
            {LABELS[id]}
          </SectionLink>
        ))}
        <Link
          to="/tryme"
          className="flex h-11 items-center border-b border-line text-[0.9375rem] text-ink-2 sm:hidden"
        >
          Guided tour
        </Link>
        {!signedIn && (
          <Link
            to="/login"
            className="flex h-11 items-center text-[0.9375rem] text-ink-2 sm:hidden"
          >
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}

/** The section that crosses a line a third of the way down the window. */
function useCurrentSection(): SectionId | null {
  const [current, setCurrent] = useState<SectionId | null>(null);
  useEffect(() => {
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target.id);
          else visible.delete(e.target.id);
        }
        setCurrent(SECTION_IDS.find((id) => visible.has(id)) ?? null);
      },
      { rootMargin: '-33% 0px -66% 0px' },
    );
    for (const id of SECTION_IDS) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, []);
  return current;
}
