import { useLayoutEffect, useRef, useState } from 'react';
import { prefersStill } from '../motion';

/** Quarter turns from one plank to the next. pipeline.css makes the cube a quarter plank wide. */
const TURNS = 4;
/** The cube wakes a sheet a little before it stands in front of it. */
const LEAD = 0.35;
const LAST = 7;

export const rollMs = (steps: number) => Math.min(1500, 700 + 160 * steps);

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/**
 * Rolls the cube to a step, over its edges and without slipping. Drawn straight into the elements,
 * because React has nothing to do while it moves. Says how far the sheets stand and whether the
 * cube has arrived.
 */
export function useRoll(target: number) {
  const cube = useRef<HTMLSpanElement>(null);
  const shade = useRef<HTMLSpanElement>(null);
  const trail = useRef<HTMLSpanElement>(null);
  const run = useRef(target);
  const [reached, setReached] = useState(target);
  const [landed, setLanded] = useState(true);

  useLayoutEffect(() => {
    const paint = (at: number) => {
      run.current = at;
      const quarter = Math.floor(at * TURNS);
      const part = at * TURNS - quarter;
      // The centre swings around the edge that the cube is standing on.
      const swing = ((135 - part * 90) * Math.PI) / 180;
      const x = quarter + 0.5 + Math.SQRT1_2 * Math.cos(swing);
      const z = Math.SQRT1_2 * Math.sin(swing);
      const turn = (quarter + part) * 90;

      if (cube.current) {
        cube.current.style.transform = `translate3d(calc(var(--size) * ${x}), 0, calc(var(--size) * ${z})) rotateY(${turn}deg)`;
        // The light stays above the deck while the faces turn under it.
        cube.current.querySelectorAll<HTMLElement>('[data-side]').forEach((side, i) => {
          const up = Math.cos(((i * 90 + turn) * Math.PI) / 180);
          side.style.setProperty('--lit', `${Math.max(0, up) * 34}%`);
          side.style.setProperty('--dim', `${(1 - Math.max(0, up)) * 30}%`);
        });
      }
      if (shade.current) {
        shade.current.style.transform = `translateX(calc(var(--size) * ${x})) scale(${1.9 - z})`;
      }
      if (trail.current) trail.current.style.transform = `scaleX(${at / LAST})`;
    };

    const from = run.current;
    if (from === target || prefersStill()) {
      paint(target);
      setReached(target);
      setLanded(true);
      return;
    }
    setLanded(false);
    const ms = rollMs(Math.abs(target - from));
    let began = 0;
    let frame = requestAnimationFrame(function tick(now) {
      began ||= now;
      const t = Math.min(1, (now - began) / ms);
      const at = t < 1 ? from + (target - from) * ease(t) : target;
      paint(at);
      setReached(Math.floor(at + LEAD));
      if (t < 1) frame = requestAnimationFrame(tick);
      else setLanded(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);

  return { cube, shade, trail, reached, landed };
}
