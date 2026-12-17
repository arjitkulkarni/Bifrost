import { describe, expect, it } from 'vitest';
import { code, link, prose, text } from '../src/modules/github/markdown';
import { HOSTILE } from './ai.fixtures';
import { activeParts } from './githubPublish.support';

/** Text from a repository or a model, written so that GitHub shows it and does nothing else. */

describe('the checker that the tests rely on', () => {
  it.each([
    '[a](https://evil.example)',
    '![a](https://evil.example/x.png)',
    '<b>bold</b>',
    '@ada',
    'see #12',
    'GH-12',
    'https://evil.example',
    'www.evil.example',
    '&#64;ada',
    '[a][b]',
    '# Approved',
    '- [x] done',
    // An escaped backslash leaves the bracket after it active.
    '\\\\[a](https://evil.example)',
    // The second backtick closes the code, and the link is outside of it.
    '`a` [b](https://evil.example)',
  ])('finds what acts in %s', (markdown) => {
    expect(activeParts(markdown)).not.toEqual([]);
  });

  it.each(['plain words', '`[a](https://evil.example) @ada`', '\\[a\\]\\(b\\)', '&lt;b&gt;'])(
    'finds nothing in %s',
    (markdown) => {
      expect(activeParts(markdown)).toEqual([]);
    },
  );
});

describe('text', () => {
  it.each(Object.entries(HOSTILE))('takes the effect out of: %s', (_name, value) => {
    expect(activeParts(text(value))).toEqual([]);
    expect(activeParts(`- ${text(value)}`)).toEqual([]);
    expect(text(value)).not.toMatch(/\n/);
  });

  it('keeps what a person reads', () => {
    expect(text('The total is 3 of 4, and nothing else.')).toBe(
      'The total is 3 of 4, and nothing else.',
    );
    expect(text('snake_case and 2 * 3')).toBe('snake\\_case and 2 \\* 3');
    expect(text('a < b && c')).toBe('a &lt; b &amp;&amp; c');
  });

  it.each([
    ['# heading', '\\# heading'],
    ['- item', '\\- item'],
    ['+ item', '\\+ item'],
    ['1. item', '1\\. item'],
    ['2) item', '2\\) item'],
    ['> quote', '&gt; quote'],
  ])('does not let %s start a block', (value, expected) => {
    expect(text(value)).toBe(expected);
  });

  it('does not let a bot read a command', () => {
    expect(text('/merge')).not.toMatch(/^\//);
  });

  it('removes characters that nobody can see', () => {
    expect(text(HOSTILE.invisible)).toBe('ready');
  });
});

describe('code', () => {
  it('cannot be ended by its content', () => {
    for (const value of ['a`b', '``', '`', 'a``` [x](https://evil.example) ```b', '`@ada`']) {
      expect(activeParts(code(value))).toEqual([]);
      expect(activeParts(`before ${code(value)} after`)).toEqual([]);
    }
    expect(code('a`b')).toBe('``a`b``');
    expect(code('`a`')).toBe('`` `a` ``');
  });

  it('stays on one line and is empty for nothing', () => {
    expect(code('a\n\nb')).toBe('`a b`');
    expect(code('  ')).toBe('');
  });
});

describe('prose', () => {
  it('shows names as code and escapes the rest', () => {
    expect(prose('The field `user_name` of *acme* is gone.')).toBe(
      'The field `user_name` of \\*acme\\* is gone.',
    );
  });

  it('does not take a lone backtick for the start of a name', () => {
    expect(prose('It is ` [x](https://evil.example)')).not.toMatch(/`(?!.*\\`)/);
    expect(activeParts(prose('It is ` [x](https://evil.example)'))).toEqual([]);
    expect(activeParts(prose('`a` and ` <b>x</b> @ada'))).toEqual([]);
  });

  it.each(Object.entries(HOSTILE))('takes the effect out of: %s', (_name, value) => {
    expect(activeParts(prose(value))).toEqual([]);
    expect(activeParts(prose(`The test \`${value}\` fails. ${value}`))).toEqual([]);
  });
});

describe('link', () => {
  it('keeps brackets in an address from ending it', () => {
    expect(link('`a`', 'https://github.com/acme/web/blob/main/a(1).ts#L2')).toBe(
      '[`a`](https://github.com/acme/web/blob/main/a%281%29.ts#L2)',
    );
  });

  it('refuses something that is no address', () => {
    expect(() => link('a', 'not an address')).toThrow();
  });
});
