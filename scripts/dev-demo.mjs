#!/usr/bin/env node
/**
 * Starts Bifröst with two example repositories, for trying it without GitHub or a database.
 *
 *   npm run dev:demo
 *   npm run dev:demo -- --web-port 5183 --api-port 4010
 *
 * The settings below count for this process only and win over .env. Tokens in .env are still used.
 * Unlike "npm run dev", the API does not restart when a file changes, because its database is in
 * memory and would be empty again.
 */
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import concurrently from 'concurrently';
import { createDemoRepositories } from './lib/demo.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPOSITORIES = path.join(ROOT, '.demo');

const { values } = parseArgs({
  options: {
    'web-port': { type: 'string', default: '5173' },
    'api-port': { type: 'string', default: '4000' },
  },
});
const web = { port: Number(values['web-port']), url: `http://localhost:${values['web-port']}` };
const api = { port: Number(values['api-port']), url: `http://localhost:${values['api-port']}` };

for (const { port } of [web, api]) {
  if (!(await isInUse(port))) continue;
  console.error(
    `Port ${port} is in use. Stop what runs there, for example "npm run dev", or choose others with --web-port and --api-port.`,
  );
  process.exit(1);
}

createDemoRepositories(REPOSITORIES);

const { result } = concurrently(
  [
    {
      name: 'api',
      prefixColor: 'blue',
      command: 'npx tsx src/server.ts',
      cwd: path.join(ROOT, 'apps/api'),
      env: {
        NODE_ENV: 'development',
        PORT: String(api.port),
        PUBLIC_API_URL: api.url,
        APP_URL: web.url,
        MONGODB_URI: 'memory',
        LOG_LEVEL: 'warn',
        ALLOW_LOCAL_REPOS: 'true',
        ALLOW_LOCAL_RUNNER: 'true',
        LOCAL_REPOS_ROOT: REPOSITORIES,
      },
    },
    {
      name: 'web',
      prefixColor: 'cyan',
      // Vite wants to be the only one for this folder. "npm run dev" may stay open on other ports.
      command: `npx vite --port ${web.port} --strictPort --bypass-lock`,
      cwd: path.join(ROOT, 'apps/web'),
      env: { BIFROST_API: api.url },
    },
  ],
  { killOthersOn: ['failure', 'success'] },
);
const ended = result.then(
  () => 0,
  () => 1,
);

if (await Promise.race([answers(`${api.url}/api/v1/meta`), ended.then(() => false)])) {
  console.log(`
Bifröst is ready, with two example repositories in ${REPOSITORIES}

  1. Open ${web.url}/register and create an account. It is kept in memory until you stop this.
  2. On the overview, choose "Use the example repositories".
  3. Open the blocked pull request that renames a field. Run "npm run demo:setup -- --fix" to push
     a compatible version, then choose "Run checks again".

Checks of connected repositories run on this computer, so connect only repositories you trust.
`);
}
// Not only the exit code: if the API never came up, the loop below is still asking for it.
process.exit(await ended);

/** Asks by connecting: a server on one address of this computer does not stop us from listening. */
function isInUse(port) {
  return new Promise((resolve) => {
    const socket = connect({ port, host: 'localhost' })
      .once('connect', () => resolve(true))
      .once('error', () => resolve(false));
    socket.once('connect', () => socket.destroy());
  });
}

/** The first start downloads a MongoDB for tests, which can take a few minutes. */
async function answers(url) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}
