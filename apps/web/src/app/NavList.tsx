import { Compass } from 'lucide-react';
import { Link, NavLink } from 'react-router';
import { cn } from '@/lib/cn';
import { Logo } from './Logo';
import { NAV_GROUPS } from './navigation';
import { preloadPage } from './pages';

const LINK_CLASS =
  'group flex h-9 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors duration-150 [&_svg]:size-4 [&_svg]:shrink-0';

/** Contents of the left rail, shared by the desktop rail and the mobile drawer. */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col overflow-y-auto px-3 pb-4">
      <div className="flex h-14 shrink-0 items-center px-3">
        <Link
          to="/app"
          onClick={onNavigate}
          aria-label="Bifröst overview"
          className="-mx-1 block rounded px-1 py-1"
        >
          <Logo />
        </Link>
      </div>
      <nav aria-label="Main" className="mt-3 space-y-6">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <p className="px-3 pb-1.5 text-xs text-ink-muted">{group.label}</p>
            <ul className="space-y-0.5">
              {group.items.map(({ to, label, icon: Icon, page, end }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    end={end}
                    onClick={onNavigate}
                    onPointerEnter={() => preloadPage(page)}
                    onFocus={() => preloadPage(page)}
                    className={({ isActive }) =>
                      cn(
                        LINK_CLASS,
                        isActive
                          ? 'bg-accent-tint text-ink [&_svg]:text-accent-fg'
                          : 'text-ink-4 hover:bg-surface-3 hover:text-ink [&_svg]:text-ink-muted',
                      )
                    }
                  >
                    <Icon aria-hidden />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="mt-auto pt-6">
        <Link
          to="/"
          onClick={onNavigate}
          className={cn(
            LINK_CLASS,
            'text-ink-4 hover:bg-surface-3 hover:text-ink [&_svg]:text-ink-muted',
          )}
        >
          <Compass aria-hidden />
          About Bifröst
        </Link>
      </div>
    </div>
  );
}
