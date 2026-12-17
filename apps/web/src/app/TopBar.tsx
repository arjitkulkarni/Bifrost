import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ChevronRight, Menu, Search, X } from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { Link } from 'react-router';
import { IconButton, Kbd, MOD_KEY, OVERLAY_CLASS } from '@/components/ui';
import { cn } from '@/lib/cn';
import { AccountMenu } from './AccountMenu';
import { NavList } from './NavList';
import { useCrumbs } from './pageTitle';
import { ThemeToggle } from './ThemeToggle';
import { WorkspaceBadge } from './WorkspaceBadge';

const loadPalette = () => import('./CommandPalette');
const CommandPalette = lazy(loadPalette);

/** `ready`: it is known whose workspace is shown, so it can be named and searched. */
export function TopBar({ ready }: { ready: boolean }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The palette's code is fetched on first use and then stays mounted so it can animate out.
  const [paletteUsed, setPaletteUsed] = useState(false);
  const openPalette = () => {
    setPaletteUsed(true);
    setPaletteOpen(true);
  };

  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k')
        return;
      // The browser would otherwise focus its own search bar.
      e.preventDefault();
      setPaletteUsed(true);
      setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ready]);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-canvas px-2 sm:gap-3 sm:px-6 lg:px-8">
      <MobileNav />
      <Breadcrumb />
      {ready && (
        <>
          <button
            type="button"
            onClick={openPalette}
            onPointerEnter={() => void loadPalette()}
            className="hidden h-8 w-56 shrink-0 items-center gap-2 rounded-md border border-(--ui-control-line) bg-surface px-2.5 text-[0.8125rem] text-ink-muted transition-colors duration-150 hover:border-(--ui-control-line-hover) hover:text-ink md:flex xl:w-64"
          >
            <Search aria-hidden className="size-3.5" />
            <span className="whitespace-nowrap">Search or jump to</span>
            <span className="ml-auto flex gap-0.5">
              <Kbd>{MOD_KEY}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <IconButton
            label="Search or jump to"
            size="sm"
            className="md:hidden"
            onClick={openPalette}
          >
            <Search aria-hidden />
          </IconButton>
          <WorkspaceBadge />
        </>
      )}
      <div className="hidden sm:block">
        <ThemeToggle />
      </div>
      <AccountMenu />
      {ready && paletteUsed && (
        <Suspense>
          <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        </Suspense>
      )}
    </header>
  );
}

function Breadcrumb() {
  const all = useCrumbs();
  // "Overview" is the parent route of every page but not a place the others belong to.
  const crumbs = all.length > 1 ? all.slice(1) : all;
  return (
    <nav aria-label="Breadcrumb" className="mr-auto min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-sm">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li
              key={crumb.to}
              className={cn(
                'flex min-w-0 items-center gap-1.5',
                !last && 'hidden shrink-0 sm:flex',
              )}
            >
              {i > 0 && (
                <ChevronRight
                  aria-hidden
                  className="hidden size-3.5 shrink-0 text-ink-muted sm:block"
                />
              )}
              {last ? (
                <span aria-current="page" className="truncate font-medium text-ink">
                  {crumb.label}
                </span>
              ) : (
                <Link to={crumb.to} className="text-ink-muted hover:text-ink">
                  {crumb.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The rail as a drawer. Closing by following a link leaves focus to the new page's heading. */
function MobileNav() {
  const [open, setOpen] = useState(false);
  const navigated = useRef(false);
  return (
    <Radix.Root
      open={open}
      onOpenChange={(next) => {
        navigated.current = false;
        setOpen(next);
      }}
    >
      <Radix.Trigger asChild>
        <IconButton label="Open navigation" size="sm" className="lg:hidden">
          <Menu aria-hidden />
        </IconButton>
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Overlay className={cn(OVERLAY_CLASS, 'lg:hidden')} />
        <Radix.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => navigated.current && e.preventDefault()}
          className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-line bg-canvas shadow-pop outline-none data-[state=closed]:animate-slide-out-left data-[state=open]:animate-slide-in-left lg:hidden"
        >
          <Radix.Title className="sr-only">Navigation</Radix.Title>
          <NavList
            onNavigate={() => {
              navigated.current = true;
              setOpen(false);
            }}
          />
          <div className="absolute top-3 right-3 flex gap-1">
            <ThemeToggle />
            <Radix.Close asChild>
              <IconButton label="Close navigation" size="sm">
                <X aria-hidden />
              </IconButton>
            </Radix.Close>
          </div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
