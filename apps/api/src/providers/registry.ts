import { registerDefaultProviders } from '../context';
import { createGitHubGateway } from './github/gateway';
import { GitHubSourceProvider } from './source/githubSource';
import { LocalGitSourceProvider } from './source/localGitSource';
import { createVercelGateway } from './vercel/gateway';
import { GitHubActionsRunner } from './runners/githubActionsRunner';
import { LocalRunner } from './runners/localRunner';
import { GrokProvider } from '../modules/ai/grokProvider';
import { guardedFetch } from '../lib/safeHttp';

/**
 * Wires the real provider implementations. Imported once for its side effect by app startup
 * (server.ts, worker.ts, vercel.ts) and by the test setup before overrides are applied.
 */
const githubSource = new GitHubSourceProvider();
const localSource = new LocalGitSourceProvider();
const githubRunner = new GitHubActionsRunner();
const localRunner = new LocalRunner();
const grok = new GrokProvider();

registerDefaultProviders({
  source: (kind) => (kind === 'local' ? localSource : githubSource),
  github: (token) => createGitHubGateway(token),
  vercel: (token, teamId) => createVercelGateway(token, teamId ?? undefined),
  runner: (kind) => (kind === 'local' ? localRunner : githubRunner),
  ai: () => grok,
  fetch: guardedFetch,
  now: () => new Date(),
});
