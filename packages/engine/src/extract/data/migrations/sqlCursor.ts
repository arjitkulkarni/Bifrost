import type { SqlToken } from './sqlTokens';

/** Reads the tokens of one SQL statement from left to right. Keywords compare case-insensitively. */
export class SqlCursor {
  private at = 0;

  constructor(private readonly tokens: readonly SqlToken[]) {}

  get done(): boolean {
    return this.at >= this.tokens.length;
  }

  get line(): number {
    return (this.tokens[this.at] ?? this.tokens.at(-1))?.line ?? 1;
  }

  /** Is the next thing this sequence of keywords or symbols? Does not move. */
  is(...words: string[]): boolean {
    return words.every((word, i) => {
      const token = this.tokens[this.at + i];
      return (
        (token?.kind === 'word' || token?.kind === 'symbol') && token.text.toUpperCase() === word
      );
    });
  }

  isOneOf(...words: string[]): boolean {
    return words.some((word) => this.is(word));
  }

  accept(...words: string[]): boolean {
    if (!this.is(...words)) return false;
    this.at += words.length;
    return true;
  }

  acceptOneOf(...words: string[]): boolean {
    return words.some((word) => this.accept(word));
  }

  skip(): void {
    this.at++;
  }

  /** One possibly quoted name. */
  name(): string | undefined {
    const token = this.tokens[this.at];
    if (token?.kind !== 'word' && token?.kind !== 'name') return undefined;
    this.at++;
    return token.text;
  }

  /** `users`, `public.users` → "users"; a schema other than the default one is kept. */
  table(): string | undefined {
    let name = this.name();
    while (name !== undefined && this.accept('.')) {
      const next = this.name();
      if (next === undefined) return undefined;
      name = /^(?:public|dbo|main)$/i.test(name) ? next : `${name}.${next}`;
    }
    return name;
  }

  /** The rest of the statement divided at commas that are not inside parentheses. */
  splitAtCommas(): SqlCursor[] {
    const parts: SqlToken[][] = [[]];
    let depth = 0;
    for (const token of this.tokens.slice(this.at)) {
      if (token.kind === 'symbol' && token.text === '(') depth++;
      if (token.kind === 'symbol' && token.text === ')') depth--;
      if (token.kind === 'symbol' && token.text === ',' && depth === 0) parts.push([]);
      else parts.at(-1)!.push(token);
    }
    this.at = this.tokens.length;
    return parts.filter((p) => p.length > 0).map((p) => new SqlCursor(p));
  }

  /** The contents of the parentheses that open here, if they span the rest of the statement. */
  unwrapParentheses(): SqlCursor | undefined {
    if (!this.is('(')) return undefined;
    const last = this.tokens.at(-1);
    return last?.text === ')' ? new SqlCursor(this.tokens.slice(this.at + 1, -1)) : undefined;
  }

  /** Moves to the first of these keywords outside parentheses. */
  seek(...words: string[]): boolean {
    let depth = 0;
    for (; !this.done; this.at++) {
      const token = this.tokens[this.at]!;
      if (token.kind === 'symbol' && token.text === '(') depth++;
      if (token.kind === 'symbol' && token.text === ')') depth--;
      if (depth === 0 && this.isOneOf(...words)) return true;
    }
    return false;
  }

  /** A column type as written, up to the first keyword that starts a column constraint. */
  type(): string {
    const parts: string[] = [];
    let depth = 0;
    for (; !this.done; this.at++) {
      const token = this.tokens[this.at]!;
      if (depth === 0 && parts.length > 0 && this.isOneOf(...AFTER_TYPE)) break;
      if (token.text === '(') depth++;
      if (token.text === ')') depth--;
      const glued = /^[(),[\]]$/.test(token.text) || /[([]$/.test(parts.at(-1) ?? '');
      parts.push(glued || parts.length === 0 ? token.text : ` ${token.text}`);
      if (parts.length >= 24) break;
    }
    return parts.join('').toLowerCase().slice(0, 80);
  }
}

const AFTER_TYPE = [
  ...[
    'NOT',
    'NULL',
    'DEFAULT',
    'PRIMARY',
    'UNIQUE',
    'REFERENCES',
    'CHECK',
    'CONSTRAINT',
    'USING',
    'COLLATE',
  ],
  ...['GENERATED', 'AUTO_INCREMENT', 'IDENTITY', 'COMMENT', 'FIRST', 'AFTER', 'AS', 'ON'],
];
