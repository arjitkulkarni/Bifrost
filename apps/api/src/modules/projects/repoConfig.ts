import { repoConfigSchema, parseRepoConfig, type BifrostRepoConfig } from '@bifrost/shared';
import type { FileMap } from '@bifrost/engine';
import type { IComponent } from '../../db/models';
import { redact } from '../ai/redact';

/**
 * bifrost.config.json as Bifröst uses it: what the file says, plus the components people added by
 * hand, minus the values someone may have pasted into it.
 */

export const CONFIG_FILE = 'bifrost.config.json';
const MAX_ISSUES = 20;
const MAX_ISSUE_LENGTH = 300;

export interface ConfigFile {
  status: 'valid' | 'missing' | 'invalid';
  /** Problems with the file, safe to store and to show. */
  issues: string[];
  /** Sanitised. Null unless the file is valid. */
  config: BifrostRepoConfig | null;
}

export type ManualComponent = Pick<
  IComponent,
  'componentKey' | 'name' | 'kind' | 'paths' | 'criticality'
>;

const nameOnly = (entry: string) => entry.split('=', 1)[0]!.trim();
const namesOnly = (entries: string[]) => [...new Set(entries.map(nameOnly).filter(Boolean))];

/** Cuts pasted values (`KEY=value`) out of every list of environment variable names. */
export function sanitizeConfig(config: BifrostRepoConfig): BifrostRepoConfig {
  const { required, optional, environments } = config.env;
  return {
    ...config,
    env: {
      required: namesOnly(required),
      optional: namesOnly(optional),
      environments: Object.fromEntries(
        Object.entries(environments)
          .map(([name, keys]) => [nameOnly(name), namesOnly(keys)] as const)
          .filter(([name]) => name),
      ),
    },
  };
}

/** An issue can quote the file, and the file can contain a secret. */
export function describeIssues(issues: string[]): string[] {
  const shown = issues
    .slice(0, MAX_ISSUES)
    .map((issue) => redact(issue).slice(0, MAX_ISSUE_LENGTH));
  const rest = issues.length - shown.length;
  return rest > 0 ? [...shown, `and ${rest} more problems`] : shown;
}

export function readConfigFile(files: FileMap): ConfigFile {
  const raw = Object.hasOwn(files, CONFIG_FILE) ? files[CONFIG_FILE] : undefined;
  if (raw === undefined) return { status: 'missing', issues: [], config: null };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    // The message of the parser quotes the text around the mistake, so only its position is kept.
    const at = /line (\d+) column (\d+)/.exec(err instanceof Error ? err.message : '');
    const where = at ? ` (line ${at[1]}, column ${at[2]})` : '';
    return { status: 'invalid', issues: [`The file is not valid JSON${where}`], config: null };
  }
  const result = parseRepoConfig(json);
  if (!result.ok) return { status: 'invalid', issues: describeIssues(result.issues), config: null };
  const ids = result.config.components.map((c) => c.id);
  const repeated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  const issues = repeated.map(
    (id) => `components: "${id}" is declared more than once; the first declaration counts`,
  );
  return { status: 'valid', issues: describeIssues(issues), config: sanitizeConfig(result.config) };
}

/**
 * Adds the components that people created here. They come first, because the first component that
 * matches a file owns it, and someone who names files by hand wants exactly those. The same id in
 * the file gives way for the same reason.
 */
export function withManualComponents(
  config: BifrostRepoConfig | null,
  manual: ManualComponent[],
): { config: BifrostRepoConfig; replaced: string[] } {
  const own = manual.map(({ componentKey, name, kind, paths, criticality }) => ({
    id: componentKey,
    name,
    kind,
    paths,
    criticality,
  }));
  const keys = new Set(own.map((c) => c.id));
  const declared = config?.components ?? [];
  const replaced = [...new Set(declared.map((c) => c.id).filter((id) => keys.has(id)))];
  const components = [...own, ...declared.filter((c) => !keys.has(c.id))];
  return {
    config: config ? { ...config, components } : repoConfigSchema.parse({ components }),
    replaced,
  };
}
