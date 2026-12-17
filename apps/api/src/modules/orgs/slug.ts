import { isDuplicateKeyError } from '../../lib/errors';

/**
 * URL-safe slugs for organisations and projects.
 *
 * Slugs are derived from human names and must be unique within their scope (globally for
 * organisations, per organisation for projects). Collisions get a deterministic numeric suffix
 * ("acme", "acme-2", ...) so slugs stay readable; the unique index on the collection remains the
 * source of truth, so a concurrent writer that wins the race simply makes us try the next one.
 */

const MAX_SLUG_LENGTH = 60;

export function slugify(input: string, fallback = 'item'): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining diacritics (é → e)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug || fallback;
}

/** Candidate slugs in the order they are tried: base, base-2, base-3, ... */
export function slugCandidate(base: string, attempt: number): string {
  return attempt <= 1 ? base : `${base}-${attempt}`;
}

/**
 * Create a document under the first free slug. `isTaken` is a cheap pre-check; `create` must
 * insert with the slug and is retried with the next candidate if the unique index rejects it.
 */
export async function createWithUniqueSlug<T>(
  base: string,
  isTaken: (slug: string) => Promise<boolean>,
  create: (slug: string) => Promise<T>,
  maxAttempts = 50,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const slug = slugCandidate(base, attempt);
    if (await isTaken(slug)) continue;
    try {
      return await create(slug);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      // Lost a race for this slug — try the next candidate.
    }
  }
  throw new Error(`Could not allocate a unique slug for "${base}"`);
}
