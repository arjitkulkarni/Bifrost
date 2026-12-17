import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';

/**
 * Serves the built web app next to the API, so a host needs one process and one address. On Vercel
 * the platform does this; vercel.json at the root of the repository sets the same headers, and a
 * test compares the two.
 */

/** Every inline script of the page is allowed by its hash, so a script that was smuggled in is not. */
export function contentPolicy(html: string): string {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    ([, code]) => `'sha256-${createHash('sha256').update(code!).digest('base64')}'`,
  );
  return [
    "default-src 'none'",
    ["script-src 'self'", ...hashes].join(' '),
    // Dialogs and menus set styles while the page runs.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export const pageHeaders = (html: string): Record<string, string> => ({
  'Content-Security-Policy': contentPolicy(html),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
});

/** Built files carry a hash of their content in the name, so they never change. */
export const ASSET_CACHE = 'public, max-age=31536000, immutable';

/** The web app in front of the API. Everything below /api goes to the API. */
export function withWebApp(api: Express, folder: string): Express {
  const html = readFileSync(join(folder, 'index.html'), 'utf8');
  const headers = pageHeaders(html);
  const host = express();
  host.disable('x-powered-by');
  host.use((req, res, next) => {
    if (/^\/api(\/|$)/.test(req.path)) api(req, res);
    else next();
  });
  host.use((_req, res, next) => {
    res.set(headers);
    next();
  });
  host.use(
    '/assets',
    express.static(join(folder, 'assets'), {
      index: false,
      setHeaders: (res) => res.setHeader('Cache-Control', ASSET_CACHE),
    }),
    // A file of an earlier version. With the page instead of a 404 the browser would try to run HTML.
    (_req, res) => void res.status(404).type('text').send('Not found'),
  );
  host.use(express.static(folder, { index: false }));
  host.get(/.*/, (_req, res) => {
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
  host.use((_req, res) => void res.status(404).type('text').send('Not found'));
  return host;
}

/**
 * The folder with the built web app: the one that was configured, or the neighbour of this bundle.
 * While developing there is none, because Vite serves the app and an old build would only confuse.
 */
export function webAppFolder(configured: string | undefined): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  if (configured) {
    const folder = resolve(configured);
    if (existsSync(join(folder, 'index.html'))) return folder;
    throw new Error(`WEB_DIST: there is no index.html in ${folder}`);
  }
  if (basename(here) !== 'dist') return null;
  const folder = resolve(here, '../../web/dist');
  return existsSync(join(folder, 'index.html')) ? folder : null;
}
