import { CRITICALITIES, nodeId, type BifrostRepoConfig } from '@bifrost/shared';
import { componentMatcher } from '../extract/core/config';
import { listText, plural } from './common';
import { commonPath, examplesOf, folderOf, globsOf, type Glob } from './globExamples';
import { shown, type WeakerRule } from './manifestRules';

/**
 * Does the risk model see less of the repository after a change of the manifest? That happens when
 * files lose their component, or when they count for a less critical one than before.
 *
 * Files are compared and not names: a component that was renamed, split or merged protects the same
 * files and is no weaker. The files themselves are not known here, so example paths stand for them.
 */

type Component = BifrostRepoConfig['components'][number];

const rank = (component: Component): number => CRITICALITIES.indexOf(component.criticality);

export function weakerComponents(
  repoKey: string,
  base: BifrostRepoConfig,
  head: BifrostRepoConfig,
): WeakerRule[] {
  const candidates = base.components.slice(firstDifference(base.components, head.components));
  if (candidates.length === 0) return [];
  const examples = exampleFiles(candidates, base, head);
  if (!examples) return [notCompared(base, head)];

  const byId = firstByKey(head.components.map((c) => [c.id, c]));
  const idNow = componentMatcher(head);
  const files: Files = {
    examples,
    ownerBefore: componentMatcher(base),
    ownerNow: (file) => byId.get(idNow(file) ?? ''),
    withPattern: firstByKey(
      head.components.flatMap((c) => c.paths.map((p): [string, Component] => [p, c])),
    ),
  };
  return candidates.flatMap((before) => compare(repoKey, before, byId.get(before.id), files));
}

function compare(
  repoKey: string,
  before: Component,
  after: Component | undefined,
  files: Files,
): WeakerRule[] {
  const { id, criticality } = before;
  const { isSmaller, demoted } = followFiles(before, files);
  const nodeIds = after ? [nodeId.component(repoKey, id)] : [];
  const found: WeakerRule[] = [];

  if (isSmaller) {
    const ownerless = 'Files that matched nothing else belong to no component now.';
    found.push(
      after
        ? {
            rule: `paths-removed:${id}`,
            change: `component ${id} covers fewer files`,
            detail: `${pathChange(before.paths, after.paths)} ${ownerless}`,
            nodeIds,
          }
        : {
            rule: `component-removed:${id}`,
            change: `component ${id} was removed`,
            detail: `It had the criticality ${criticality} and the paths ${pathText(before.paths)}. ${ownerless}`,
          },
    );
  }
  if (after && rank(after) < rank(before)) {
    found.push({
      rule: `criticality-lowered:${id}`,
      change: `the criticality of component ${id} was lowered from ${criticality} to ${after.criticality}`,
      nodeIds,
    });
  }
  for (const owner of demoted) {
    found.push({
      rule: `criticality-lowered:${id}:${owner.id}`,
      change: `files of component ${id} (criticality ${criticality}) now belong to component ${owner.id} (criticality ${owner.criticality})`,
      detail: `The paths of ${owner.id} are ${pathText(owner.paths)}.`,
      nodeIds: [...nodeIds, nodeId.component(repoKey, owner.id)],
    });
  }
  return found;
}

interface Files {
  /** Files that could belong to a component, by its patterns. */
  examples: ReadonlyMap<Component, ReadonlyMap<string, string[]>>;
  ownerBefore: (file: string) => string | undefined;
  ownerNow: (file: string) => Component | undefined;
  /** Components of the new version by the text of their patterns. */
  withPattern: ReadonlyMap<string, Component>;
}

/** Where the files of a component went. */
function followFiles(before: Component, files: Files) {
  const { examples, ownerBefore, ownerNow, withPattern } = files;
  /** Some files have no component any more. */
  let isSmaller = false;
  /** Less critical components that took files over. */
  const demoted = new Set<Component>();
  for (const [pattern, all] of examples.get(before)!) {
    const own = all.filter((file) => ownerBefore(file) === before.id);
    // Where components overlap the first one wins, and here it had them all.
    if (own.length === 0 && all.some((file) => ownerBefore(file) !== undefined)) continue;
    // No example fits a pattern of an unusual form. Then its text and its folder have to do.
    const owners =
      own.length > 0 || all.length === 0
        ? own.map(ownerNow)
        : [withPattern.get(pattern) ?? ownerNow(`${folderOf(pattern)}x/x.y`)];
    for (const owner of owners) {
      if (!owner) isSmaller = true;
      else if (owner.id !== before.id && rank(owner) < rank(before)) demoted.add(owner);
    }
  }
  return { isSmaller, demoted };
}

/** Every example is compared with every pattern. This many comparisons take about two seconds. */
const MAX_COMPARISONS = 10_000_000;

/**
 * For every pattern, files that only it is made for, and one that it shares with each pattern of a
 * less critical component. Null when the comparison would take too long.
 */
function exampleFiles(
  candidates: readonly Component[],
  base: BifrostRepoConfig,
  head: BifrostRepoConfig,
): Files['examples'] | null {
  const patternCount = countPaths(base) + countPaths(head);
  if (patternCount * candidates.length > MAX_COMPARISONS) return null;
  const globs = new Map<string, Glob[]>();
  for (const pattern of [...candidates, ...head.components].flatMap((c) => c.paths)) {
    const parsed = globs.get(pattern) ?? globsOf(pattern);
    if (!parsed) return null;
    globs.set(pattern, parsed);
  }

  let comparisons = 0;
  const examples = new Map<Component, Map<string, string[]>>();
  for (const component of candidates) {
    const rivals = head.components
      .filter((c) => rank(c) < rank(component))
      .flatMap((c) => c.paths.flatMap((p) => globs.get(p)!));
    const byPattern = new Map<string, string[]>();
    for (const pattern of new Set(component.paths)) {
      const own = globs.get(pattern)!;
      comparisons += own.length * rivals.length;
      if (comparisons > MAX_COMPARISONS) return null;
      const shared = own.flatMap((a) => rivals.flatMap((b) => commonPath(a, b) ?? []));
      const files = [...new Set([...examplesOf(own), ...shared])];
      comparisons += files.length * patternCount;
      byPattern.set(pattern, files);
    }
    examples.set(component, byPattern);
  }
  return comparisons > MAX_COMPARISONS ? null : examples;
}

const notCompared = (base: BifrostRepoConfig, head: BifrostRepoConfig): WeakerRule => {
  const size = (config: BifrostRepoConfig) =>
    `${plural(config.components.length, 'component')} with ${plural(countPaths(config), 'path')}`;
  return {
    rule: 'components-not-compared',
    change: 'the components changed, and they are too many to be compared here',
    detail: `There were ${size(base)} before and there are ${size(head)} now. It is not known whether files lost their component or their criticality.`,
  };
};

const countPaths = ({ components }: BifrostRepoConfig): number =>
  components.reduce((sum, c) => sum + c.paths.length, 0);

/** Components before the first difference keep their files, because the first match wins. */
function firstDifference(before: readonly Component[], after: readonly Component[]): number {
  const relevant = (c: Component | undefined) =>
    c && JSON.stringify([c.id, c.criticality, c.paths]);
  let i = 0;
  while (i < before.length && relevant(before[i]) === relevant(after[i])) i += 1;
  return i;
}

/** Nothing forbids to list an id twice, and then the first entry wins as well. */
const firstByKey = (entries: ReadonlyArray<[string, Component]>): Map<string, Component> =>
  new Map([...entries].reverse());

/** More names than usual: which path is missing is the point of this evidence. */
const MAX_NAMED = 10;

const pathText = (patterns: readonly string[]): string => listText(patterns.map(shown), MAX_NAMED);

function pathChange(before: readonly string[], after: readonly string[]): string {
  const [old, now] = [new Set(before), new Set(after)];
  const removed = [...old].filter((p) => !now.has(p));
  const added = [...now].filter((p) => !old.has(p));
  return `Removed from its paths: ${pathText(removed)}.${added.length > 0 ? ` Added: ${pathText(added)}.` : ''}`;
}
