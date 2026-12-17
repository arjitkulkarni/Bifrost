import { useEffect, useRef } from 'react';
import { Outlet, ScrollRestoration, useLocation, useNavigation } from 'react-router';
import { useDocumentTitle } from './pageTitle';
// Here for its listener: a theme change in another tab has to reach every page, also one without
// the switch, such as the 404 page. Importing it only next to the switch would miss those.
import './theme';

/**
 * The outermost layout, shared by the landing page and the app, so it stays tiny. It owns what a
 * browser does for a full page load and a client-side router has to redo: scroll position, focus,
 * document title and a sign that something is loading.
 */
export default function RootLayout() {
  useDocumentTitle();
  useFocusOnNavigation();
  return (
    <>
      <NavigationProgress />
      <Outlet />
      <ScrollRestoration />
    </>
  );
}

/**
 * Move focus to the new page's heading so keyboard and screen reader users start there and not on
 * a link that no longer exists. Tab and filter changes only touch the query string and keep focus.
 */
function useFocusOnNavigation() {
  const { pathname, hash } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (hash) return;
    const target =
      document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main');
    if (!target) return;
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.style.outline = 'none';
    target.focus({ preventScroll: true });
  }, [pathname, hash]);
}

/** A hairline at the top of the window while the next route's code downloads. */
function NavigationProgress() {
  const busy = useNavigation().state !== 'idle';
  return (
    <div
      aria-hidden
      className={`pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden transition-opacity duration-200 ${
        busy ? 'opacity-100 delay-100' : 'opacity-0'
      }`}
    >
      {busy && <div className="h-full w-2/5 animate-progress bg-accent" />}
    </div>
  );
}
