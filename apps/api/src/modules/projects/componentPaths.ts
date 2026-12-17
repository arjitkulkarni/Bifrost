/**
 * Path patterns of components. They are compiled to regular expressions by the engine, which
 * refuses a whole configuration when one of them could take exponential time to match. The same
 * rule is applied here before a pattern is stored, so that it fails where someone can correct it.
 */
const MAX_LENGTH = 256;

/** Why a pattern cannot be used, or null. */
export function pathProblem(pattern: string): string | null {
  if (pattern.length > MAX_LENGTH) return `is longer than ${MAX_LENGTH} characters`;
  if (/[\u0000-\u001f\\]/.test(pattern) || /^(?:\/|[a-zA-Z]:)/.test(pattern)) {
    return 'has to be relative to the repository, with forward slashes, for example src/billing/**';
  }
  if (pattern.split('/').includes('..')) return 'must not leave the repository';
  const stars = pattern.match(/\*/g)?.length ?? 0;
  const groups = pattern.match(/[+*?@!]\(/g)?.length ?? 0;
  if (stars > 12 || groups > 4 || /[+*?@!]\([^)]*[+*(]/.test(pattern)) {
    return 'is too complex to match safely';
  }
  return null;
}
