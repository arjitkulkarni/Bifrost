import { useEffect, useState, type RefObject } from 'react';

/** Whether the visitor asked for less motion. Scenes then show their last picture at once. */
export const prefersStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Turns true once, when enough of the element is on the screen to follow what happens in it. */
export function useSeen(place: RefObject<Element | null>, share = 0.6): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !place.current) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setSeen(true);
      },
      { threshold: share },
    );
    watch.observe(place.current);
    return () => watch.disconnect();
  }, [place, seen, share]);
  return seen;
}
