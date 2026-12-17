import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

/**
 * Keeps the page where it is while its children mount or update.
 *
 * The tab list scrolls its active tab into view. That is meant for the list itself, but it moves
 * the whole page when the tabs start below the fold, so a report opened on a phone began in the
 * middle. Layout effects run in tree order: the note is taken just before the children run theirs,
 * and the position is put back just after, before anything is painted.
 */
export function SteadyPage({ children }: { children: ReactNode }) {
  const top = useRef(0);
  useLayoutEffect(() => {
    if (window.scrollY !== top.current) window.scrollTo({ top: top.current, behavior: 'instant' });
  });
  return (
    <>
      <Note into={top} />
      {children}
    </>
  );
}

function Note({ into }: { into: RefObject<number> }) {
  useLayoutEffect(() => {
    into.current = window.scrollY;
  });
  return null;
}
