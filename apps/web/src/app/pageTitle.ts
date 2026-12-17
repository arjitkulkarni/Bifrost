import { useEffect, useSyncExternalStore } from 'react';
import { useMatches } from 'react-router';

/**
 * Page titles. Each route declares a static title in its `handle`; a page whose title depends on
 * data (one pull request, one project) calls `usePageTitle(title)` and the document title and the
 * last breadcrumb follow.
 */

export interface RouteHandle {
  /** Document title and breadcrumb label. */
  title?: string;
}

const SITE_TITLE = 'Bifröst: know what a change will break before you release it';

let override: string | null = null;
const listeners = new Set<() => void>();

function setOverride(next: string | null) {
  override = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Replace the route's static title while this component is mounted. Pass null until data loads. */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    setOverride(title);
    return () => setOverride(null);
  }, [title]);
}

export interface Crumb {
  label: string;
  to: string;
}

/** The matched routes that have a title, outermost first. */
export function useCrumbs(): Crumb[] {
  const dynamicTitle = useSyncExternalStore(subscribe, () => override);
  const crumbs = useMatches().flatMap((match) => {
    const title = (match.handle as RouteHandle | undefined)?.title;
    return title ? [{ label: title, to: match.pathname }] : [];
  });
  const last = crumbs.at(-1);
  if (last && dynamicTitle) last.label = dynamicTitle;
  return crumbs;
}

/** Called once, by the root layout. */
export function useDocumentTitle() {
  const title = useCrumbs().at(-1)?.label;
  useEffect(() => {
    document.title = title ? `${title} · Bifröst` : SITE_TITLE;
  }, [title]);
}
