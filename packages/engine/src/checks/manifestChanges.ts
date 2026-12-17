import { nodeId, type BifrostRepoConfig, type PreviewRoute } from '@bifrost/shared';
import { alwaysSucceeds } from './commandOutcome';
import { compareText, listText, plural } from './common';
import { keyName } from './environmentKeys';
import { folderOf } from './globExamples';
import { weakerComponents } from './manifestComponents';
import { quoted, shown, type WeakerRule } from './manifestRules';

/**
 * Compares two versions of bifrost.config.json and lists every rule that demands or sees less than
 * before. New and stricter rules are not mentioned, and neither are changes that can only be judged
 * with the code at hand, such as another folder for migrations.
 */

type Config = BifrostRepoConfig;

export function weakenedRules(repoKey: string, base: Config, head: Config): WeakerRule[] {
  return withUniqueIds([
    ...weakerChecks(base.checks, head.checks),
    ...weakerComponents(repoKey, base, head),
    ...weakerPreview(base.preview, head.preview),
    ...weakerVariables(repoKey, base.env, head.env),
    ...removedEnvironments(base.env.environments, head.env.environments),
    ...codeCalledTests(repoKey, base, head),
  ]);
}

function weakerChecks(base: Config['checks'], head: Config['checks']): WeakerRule[] {
  const names = Object.keys(base) as Array<keyof Config['checks']>;
  return names.flatMap((name): WeakerRule[] => {
    const before = base[name];
    const after = head[name];
    if (!before) return [];
    if (!after) {
      return [
        {
          rule: `check-removed:${name}`,
          change: `checks.${name} was removed`,
          detail: `It ran ${quoted(before.command)} and was ${before.required ? 'required' : 'optional'}.`,
        },
      ];
    }
    const found: WeakerRule[] = [];
    if (before.required && !after.required) {
      found.push({
        rule: `check-optional:${name}`,
        change: `checks.${name}.required changed from true to false`,
        detail: `It runs ${quoted(after.command)}.`,
      });
    }
    if (alwaysSucceeds(after.command) && !alwaysSucceeds(before.command)) {
      found.push({
        rule: `check-cannot-fail:${name}`,
        change: `checks.${name} can no longer fail`,
        detail: `Its command changed from ${quoted(before.command)} to ${quoted(after.command)}, which is written to succeed in any case.`,
      });
    }
    return found;
  });
}

/** What all entries for one route demand together. */
interface RouteRules {
  isRequired: boolean;
  lowestStatus: number;
  jsonKeys: Set<string>;
}

function weakerPreview(base: Config['preview'], head: Config['preview']): WeakerRule[] {
  const found: WeakerRule[] = [];
  if (base.provider !== 'none' && head.provider === 'none') {
    found.push({
      rule: 'preview-disabled',
      change: `preview.provider changed from ${base.provider} to none`,
    });
  }
  const now = new Map<string, RouteRules>();
  for (const route of head.routes) {
    const known = now.get(routeName(route));
    now.set(routeName(route), {
      isRequired: route.required || (known?.isRequired ?? false),
      lowestStatus: Math.min(route.expectStatus, known?.lowestStatus ?? Infinity),
      jsonKeys: addAll(known?.jsonKeys ?? new Set(), route.expectJsonKeys),
    });
  }
  for (const route of base.routes) found.push(...weakerRoute(route, now.get(routeName(route))));
  return found;
}

const routeName = ({ method, path }: PreviewRoute): string => `${method} ${path}`;

function weakerRoute(before: PreviewRoute, after: RouteRules | undefined): WeakerRule[] {
  const name = shown(routeName(before));
  if (!after) {
    return [
      {
        rule: `preview-route-removed:${name}`,
        change: `preview route ${name} was removed`,
        detail: `It had to answer with status ${before.expectStatus} and was ${before.required ? 'required' : 'optional'}.`,
      },
    ];
  }
  const found: WeakerRule[] = [];
  if (before.required && !after.isRequired) {
    found.push({
      rule: `preview-route-optional:${name}`,
      change: `preview route ${name} is no longer required`,
    });
  }
  if (before.expectStatus < 500 && after.lowestStatus >= 500) {
    found.push({
      rule: `preview-route-error:${name}`,
      change: `preview route ${name} has to answer with status ${after.lowestStatus} instead of ${before.expectStatus}`,
      detail: 'A server error passes the check now.',
    });
  }
  const keysBefore = new Set(before.expectJsonKeys);
  const lost = [...keysBefore].filter((key) => !after.jsonKeys.has(key));
  // A key that was exchanged for another one follows a renamed field and is no less of a check.
  if (lost.length > 0 && [...after.jsonKeys].every((key) => keysBefore.has(key))) {
    found.push({
      rule: `preview-route-keys:${name}`,
      change: `preview route ${name} no longer has to contain ${listText(lost.map(shown), 10)}`,
    });
  }
  return found;
}

function weakerVariables(repoKey: string, base: Config['env'], head: Config['env']): WeakerRule[] {
  const namesIn = (keys: readonly string[]) => new Set(keys.map(keyName).filter(Boolean));
  const required = namesIn(head.required);
  const optional = namesIn(head.optional);
  return [...namesIn(base.required)]
    .filter((name) => !required.has(name))
    .map((name) => {
      const isOptional = optional.has(name);
      return {
        rule: `env-not-required:${shown(name)}`,
        change: `env.required no longer lists ${shown(name)}`,
        detail: `${isOptional ? 'It is listed under env.optional now. ' : ''}An environment without it does not fail the check any more.`,
        // A name that is declared nowhere may be missing in the graph.
        nodeIds: isOptional ? [nodeId.envVar(repoKey, name)] : [],
      };
    });
}

type Environments = Config['env']['environments'];

function removedEnvironments(base: Environments, head: Environments): WeakerRule[] {
  const listOf = (keys: readonly string[]) => JSON.stringify([...keys].sort(compareText));
  const added = Object.entries(head).filter(([name]) => !Object.hasOwn(base, name));
  const addedLists = new Set(added.map(([, keys]) => listOf(keys)));
  return (
    Object.entries(base)
      .filter(([name]) => !Object.hasOwn(head, name))
      // The same list under a new name.
      .filter(([, keys]) => !addedLists.has(listOf(keys)))
      .map(([name, keys]) => ({
        rule: `environment-removed:${shown(name)}`,
        change: `env.environments no longer lists ${shown(name)}`,
        detail: `It named ${plural(keys.length, 'variable')}. Required variables are compared with that environment only if a deployment provider reports its names.`,
      }))
  );
}

/** `**`, `*`, `*.ts`, `*.{ts,tsx}`: the last part of a pattern that takes every file of a kind. */
const EVERY_FILE = /(?:^|\/)\*{1,2}(?:\.(?:\w{1,5}|\{[\w,]{1,60}\}))?$/;
const TEST_NAME =
  /(?:^|[^a-z])(?:tests?|testing|specs?|e2e|integration|unit|qa|cy|cypress|playwright|smoke|stories|story|mocks?|fixtures?|bench|benchmarks?)(?:$|[^a-z])/i;
const MAX_TEST_PATTERNS = 50;

/**
 * Files that count as tests are not analysed as product code: their calls and endpoints are in no
 * contract. One test pattern such as `src/**` therefore switches most of the analysis off.
 */
function codeCalledTests(repoKey: string, base: Config, head: Config): WeakerRule[] {
  const known = new Set(base.tests.patterns);
  const added = [...new Set(head.tests.patterns)].filter(
    (p) => !known.has(p) && EVERY_FILE.test(p) && !TEST_NAME.test(p),
  );
  if (added.length > MAX_TEST_PATTERNS) {
    const change = `tests.patterns has ${added.length} new entries that take every file of a folder`;
    return [{ rule: 'tests-cover-code', change }];
  }
  return added.flatMap((pattern) => {
    const folder = folderOf(pattern);
    const ids = head.components
      .filter((c) =>
        c.paths.map(folderOf).some((own) => own.startsWith(folder) || folder.startsWith(own)),
      )
      .map((c) => c.id);
    if (ids.length === 0) return [];
    return [
      {
        rule: `tests-cover-code:${shown(pattern)}`,
        change: `tests.patterns now includes ${quoted(pattern)}`,
        detail: `It covers files of ${listText(ids.map((id) => `component ${id}`))}. Files that count as tests are not analysed as product code.`,
        nodeIds: ids.map((id) => nodeId.component(repoKey, id)),
      },
    ];
  });
}

function addAll<T>(set: Set<T>, items: readonly T[]): Set<T> {
  for (const item of items) set.add(item);
  return set;
}

/** The report tells findings apart by their id, and a manifest can list the same route twice. */
function withUniqueIds(rules: readonly WeakerRule[]): WeakerRule[] {
  const seen = new Map<string, number>();
  return rules.map((found) => {
    const count = (seen.get(found.rule) ?? 0) + 1;
    seen.set(found.rule, count);
    return count === 1 ? found : { ...found, rule: `${found.rule}#${count}` };
  });
}
