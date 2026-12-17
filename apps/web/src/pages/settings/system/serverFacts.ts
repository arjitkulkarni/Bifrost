import type { MetaDTO } from '@bifrost/shared';
import { humanize } from '@/lib/format';

/** One thing about the server: what it is, and what follows from it for the reader. */
export interface ServerFact {
  name: string;
  value: string;
  meaning?: string;
  /** A tab of these settings where the reader can do something about it. */
  tab?: { value: 'integrations' | 'organisation'; label: string };
}

const WORKER: Record<string, Pick<ServerFact, 'value' | 'meaning'>> = {
  inline: {
    value: 'Inside the API',
    meaning: 'Changes are analysed by the same process that answers here.',
  },
  external: {
    value: 'In a separate process',
    meaning: 'When that process stops, the API still answers but no change is analysed.',
  },
  off: {
    value: 'Switched off',
    meaning: 'New work is only written down and waits until somebody starts a worker.',
  },
};

/**
 * The flags of the API in words. Which tokens may be used depends on the organisation, so without
 * one the API cannot say, and those lines are left out.
 */
export function serverFacts(
  { environment, features: f }: MetaDTO,
  signedIn: boolean,
): ServerFact[] {
  const serverToken = (name: 'GitHub' | 'Vercel', allowed: boolean): ServerFact => ({
    name: `${name} token of the server`,
    value: allowed ? 'May be used here' : 'Not for this organisation',
    meaning: allowed
      ? 'It is used until this organisation adds a token of its own.'
      : 'Each organisation connects its own.',
    tab: { value: 'integrations', label: 'Integrations' },
  });
  return [
    f.inMemoryDatabase
      ? { name: 'Data is kept', value: 'In memory', meaning: 'A restart erases all of it.' }
      : { name: 'Data is kept', value: 'In MongoDB', meaning: 'It survives a restart.' },
    { name: 'Background work runs', ...(WORKER[f.workerMode] ?? { value: f.workerMode }) },
    {
      name: 'Repositories on its disk',
      value: f.localRepositories ? 'Can be connected' : 'Cannot be connected',
      meaning: f.localRepositories
        ? 'That is how to try Bifröst without GitHub.'
        : 'Repositories come from GitHub.',
    },
    {
      name: 'Checks of those repositories',
      value: f.localRunner ? 'Run on this server' : 'Do not run on this server',
      meaning: f.localRunner
        ? 'Their tests start here with the rights of the server, so connect only code you trust.'
        : 'The checks of a repository on GitHub run in GitHub Actions.',
    },
    ...(signedIn
      ? [serverToken('GitHub', f.githubServerToken), serverToken('Vercel', f.vercelServerToken)]
      : []),
    {
      name: 'Key for xAI',
      value: f.grokConfigured ? 'Set' : 'Not set',
      meaning: f.grokConfigured
        ? 'Grok may write explanations where an organisation allows it.'
        : 'Fixed rules write every explanation.',
    },
    { name: 'Environment', value: humanize(environment) },
  ];
}
