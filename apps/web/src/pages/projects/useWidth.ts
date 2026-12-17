import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Size of an element in CSS pixels, so that drawings use real sizes and text is never scaled.
 * The height is 0 until it is known.
 */
export function useWidth<E extends HTMLElement>(fallback = 640) {
  const ref = useRef<E>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Without layout (tests, hidden tabs) the width is 0. Drawing at a plausible size beats NaN.
  return [ref, width || fallback, height] as const;
}
