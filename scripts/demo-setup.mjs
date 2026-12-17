#!/usr/bin/env node
/**
 * Builds two example repositories that belong together, for trying Bifröst without GitHub.
 *
 *   npm run demo:setup                 creates .demo/acme/customer-api and .demo/acme/customer-web
 *   npm run demo:setup -- --force      throws them away and creates them again
 *   npm run demo:setup -- --fix        adds the compatible version to the branch rename-full-name
 *   npm run demo:setup -- --dir <path> uses another folder
 *
 * The API reads them when ALLOW_LOCAL_REPOS is on. "npm run dev:demo" starts it that way.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { applyDemoFix, createDemoRepositories, DEMO_REPOSITORIES } from './lib/demo.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: path.join(ROOT, '.demo') },
    force: { type: 'boolean', default: false },
    fix: { type: 'boolean', default: false },
  },
});
const root = path.resolve(values.dir);

try {
  if (values.fix) {
    const commit = applyDemoFix(root);
    console.log(
      commit
        ? `rename-full-name now also keeps the old field (${commit.slice(0, 7)}). Choose "Run checks again" in the app.`
        : 'rename-full-name already keeps the old field.',
    );
  } else {
    for (const { fullName, localPath, created } of createDemoRepositories(root, values)) {
      console.log(`${fullName}: ${created ? 'created' : 'already there'}\n  ${localPath}`);
      for (const { name, title } of DEMO_REPOSITORIES.find((r) => r.fullName === fullName).branches)
        console.log(`  branch ${name}: ${title}`);
    }
  }
} catch (error) {
  console.error(error.stderr?.toString().trim() || error.message);
  process.exitCode = 1;
}
