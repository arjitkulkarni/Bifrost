import { useEffect, useReducer, useRef } from 'react';

const PROBLEM = '[aria-invalid="true"], [data-invalid] input:enabled';

/**
 * After a rejected submit, puts the cursor in the first field that has a problem. Its message is
 * tied to the field, so this is also what makes a screen reader say it. A group of choices cannot
 * be invalid in ARIA, so it carries `data-invalid` and its first choice takes the focus.
 */
export function useInvalidFocus<T extends HTMLElement = HTMLFormElement>() {
  const form = useRef<T>(null);
  const [rejections, reject] = useReducer((n: number) => n + 1, 0);
  // An effect, because the field is only marked once the error has rendered.
  useEffect(() => {
    if (rejections) form.current?.querySelector<HTMLElement>(PROBLEM)?.focus();
  }, [rejections]);
  return { form, reject };
}
