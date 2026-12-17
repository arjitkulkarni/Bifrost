import { describe, expect, it } from 'vitest';
import { authHref, DEFAULT_DESTINATION, safeRedirect } from './redirect';

describe('safeRedirect', () => {
  it.each([
    ['/app/pull-requests?decision=BLOCKED#evidence'],
    ['/app'],
    ['/app/projects/65f?tab=graph'],
    // A colon or a second URL inside the query is data, not a destination.
    ['/app/audit?q=https://example.com'],
  ])('keeps the same-origin path %s', (next) => {
    expect(safeRedirect(next)).toBe(next);
  });

  it.each([
    ['missing', null],
    ['empty', ''],
    ['an absolute URL', 'https://evil.example/app'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash the browser reads as a slash', '/\\evil.example'],
    ['a tab the browser strips', '/\t/evil.example'],
    ['a newline the browser strips', '/\n/evil.example'],
    ['dot segments that collapse to a protocol-relative path', '/.//evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['a relative path', 'app/projects'],
    ['the login page', '/login?next=/app/projects'],
    ['the registration page', '/register/'],
  ])('falls back to the overview for %s', (_case, next) => {
    expect(safeRedirect(next)).toBe(DEFAULT_DESTINATION);
  });
});

describe('authHref', () => {
  it('carries the current page, query included, and survives a round trip', () => {
    const from = '/app/pull-requests?decision=BLOCKED&page=2';
    const href = authHref('/login', from);
    const next = new URL(href, window.location.origin).searchParams.get('next');
    expect(safeRedirect(next)).toBe(from);
  });

  it('stays clean when the destination is the default', () => {
    expect(authHref('/register', '/app')).toBe('/register');
  });
});
