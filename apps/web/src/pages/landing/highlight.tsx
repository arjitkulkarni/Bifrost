import type { ReactNode } from 'react';

/** Just enough colour to read TypeScript by: strings, keywords and comments. */
const TOKENS =
  /(\/\/.*$)|('[^']*'|"[^"]*"|`[^`]*`)|\b(export|interface|return|const|import|from|function|async|await|type|if|new|throw)\b/g;

export function highlight(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKENS)) {
    const [token, comment, string] = match;
    if (match.index > last) out.push(text.slice(last, match.index));
    const tone = comment ? 'text-ink-muted' : string ? 'text-success-fg' : 'text-accent-fg';
    out.push(
      <span key={match.index} className={tone}>
        {token}
      </span>,
    );
    last = match.index + token.length;
  }
  out.push(text.slice(last));
  return out;
}
