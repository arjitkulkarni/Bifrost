import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Text of a search box that also lives in the URL.
 *
 * The box keeps its own state and the URL follows a moment later: navigation updates are
 * low priority in React, so a box bound straight to the URL would drop fast typing.
 * `resets` lists parameters that stop making sense when the text changes, such as the page number.
 */
export function useSearchText(param = 'q', resets: readonly string[] = []) {
  const [params, setParams] = useSearchParams();
  const inUrl = params.get(param) ?? '';
  const [text, setText] = useState(inUrl);
  const written = useRef(inUrl);

  const write = useEffectEvent((value: string) => {
    written.current = value;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(param, value);
        else next.delete(param);
        for (const name of resets) next.delete(name);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  });

  useEffect(() => {
    if (text === written.current) return;
    const timer = setTimeout(() => write(text), 200);
    return () => clearTimeout(timer);
  }, [text]);

  // Back, a link or "clear filters" changed the URL: the box follows.
  useEffect(() => {
    if (inUrl === written.current) return;
    written.current = inUrl;
    setText(inUrl);
  }, [inUrl]);

  return [text, setText] as const;
}
