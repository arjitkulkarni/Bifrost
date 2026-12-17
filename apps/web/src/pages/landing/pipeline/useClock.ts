import { useEffect, useRef, useState } from 'react';

const RUN_MS = 900;

/** Runs to the new time instead of jumping there, so that 1.7 and 22.3 seconds feel different. */
export function useClock(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);

  useEffect(() => {
    const start = from.current;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let began = 0;
    const tick = (now: number) => {
      began ||= now;
      const done = still ? 1 : Math.min(1, (now - began) / RUN_MS);
      from.current = start + (target - start) * done;
      setShown(from.current);
      if (done < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return shown;
}
