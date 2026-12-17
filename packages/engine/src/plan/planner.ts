import {
  EXECUTED_STATUSES,
  nodeId,
  RUNNER_CHECK_KINDS,
  type BifrostRepoConfig,
  type DependencyGraph,
  type EvidenceCategory,
  type EvidenceDraft,
  type ImpactAnalysis,
  type PlannedCheck,
  type RunnerCheckKind,
  type ValidationPlan,
} from '@bifrost/shared';
import { alwaysSucceeds } from '../checks/commandOutcome';
import { changesForRepo, findRepo, listText, plural, sortedUnique } from '../checks/common';
import { quoted } from '../checks/manifestRules';
import { migrationFilesToRun, touchedMigrations } from '../checks/migrationFiles';
import type { FileChange, RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { previewCheck } from './previewCheck';
import { affectedScope, otherRepositories, type AffectedScope } from './scope';
import { selectTests, type TestSelection } from './testSelection';
import { unvalidatedNodes } from './unvalidated';

/**
 * Turns an impact analysis into the list of checks worth executing, with a reason for each.
 *
 * Only the pull request's own repository is executed, at its head commit. Running another
 * repository's checks would test its unchanged code without this change and look like proof of
 * compatibility, so those repositories get a note instead.
 */

export interface PlanInput {
  head: RepoModel[];
  changes: FileChange[];
  impact: ImpactAnalysis;
  graph: DependencyGraph;
  prRepoKey: string;
  previewConfigured: boolean;
  staticEvidence: EvidenceDraft[];
}

type Commands = BifrostRepoConfig['checks'];

const CHECKS: Record<
  RunnerCheckKind,
  { name: string; category: EvidenceCategory; command: keyof Commands; label: string }
> = {
  typecheck: {
    name: 'Type check',
    category: 'typecheck',
    command: 'typecheck',
    label: 'type checking',
  },
  unit_tests: { name: 'Unit tests', category: 'tests', command: 'test', label: 'unit tests' },
  integration_tests: {
    name: 'Integration tests',
    category: 'integration',
    command: 'integration',
    label: 'integration tests',
  },
  build: { name: 'Build', category: 'build', command: 'build', label: 'a build' },
  migration_up_down: {
    name: 'Migration up and down',
    category: 'database_migration',
    command: 'migrateUp',
    label: 'running migrations',
  },
};

const CONFIG_FILE = 'bifrost.config.json';

interface PlanContext {
  repo: RepoModel;
  config: BifrostRepoConfig;
  /** Affected component node ids of the PR repository. */
  componentIds: string[];
  /** Opening sentence of every reason: what in this repository is affected. */
  why: string;
  tests: TestSelection;
  /** The affected components in which a selected unit test exercises affected code. */
  testedComponentIds: string[];
  migrationFiles: string[];
  scope: AffectedScope;
}

export function planValidation(input: PlanInput): ValidationPlan {
  const { prRepoKey } = input;
  const scope = affectedScope(input);
  const repo = findRepo(input.head, prRepoKey);
  const checks: PlannedCheck[] = [];
  const notes: string[] = [];
  let tested: ReadonlySet<string> = new Set();

  const isAffected =
    scope.unownedFiles.length > 0 ||
    scope.nodes.some((n) => n.repoKey === prRepoKey && n.kind !== 'repository');
  if (!isAffected) {
    notes.push(`No code in ${prRepoKey} is affected by this change, so no checks are planned.`);
  } else if (!repo?.config) {
    notes.push(
      `${prRepoKey} has no readable ${CONFIG_FILE}, so it is not known how to run its checks and none are planned.`,
    );
  } else {
    const ctx = planContext(repo, repo.config, scope, input);
    tested = new Set([...ctx.tests.exercised, ...ctx.testedComponentIds]);
    for (const kind of RUNNER_CHECK_KINDS) {
      const check = runnerCheck(kind, ctx);
      if (check) checks.push(check);
    }
    const preview = input.previewConfigured ? previewCheck(ctx) : null;
    if (preview) checks.push(preview);
    notes.push(...repositoryNotes(ctx, input), ...checks.filter(provesNothing).map(idleNote));
  }
  const { staticEvidence } = input;
  const proving = checks.filter((check) => !provesNothing(check));
  const unvalidatedNodeIds = unvalidatedNodes({ scope, checks: proving, staticEvidence, tested });
  notes.push(...otherRepositoryNotes(scope, input, new Set(unvalidatedNodeIds)));
  return { checks, unvalidatedNodeIds, notes };
}

function planContext(
  repo: RepoModel,
  config: BifrostRepoConfig,
  scope: AffectedScope,
  input: PlanInput,
): PlanContext {
  const components = scope.components.filter((c) => c.repoKey === repo.repoKey);
  const unowned = scope.unownedFiles.length;
  const names = components.map((c) => c.name);
  const touched = touchedMigrations({
    base: undefined,
    head: repo,
    changes: input.changes,
    prRepoKey: repo.repoKey,
  });
  const tests = selectTests({
    repo,
    graph: input.graph,
    impact: input.impact,
    hasIntegrationCommand: config.checks.integration !== undefined,
  });
  const testedOwners = new Set(
    scope.nodes
      // A test file that was only selected shows nothing about other code of its own component.
      .filter((n) => n.kind !== 'testSuite' || scope.isChanged(n.id))
      .filter((n) => tests.exercised.has(n.id))
      .map((n) => n.componentId),
  );
  return {
    repo,
    config,
    componentIds: components.map((c) => c.nodeId),
    why:
      names.length > 0
        ? `${listText(names)} ${names.length === 1 ? 'is' : 'are'} affected by this change.`
        : unowned > 0
          ? `${plural(unowned, 'changed file')} ${unowned === 1 ? 'belongs' : 'belong'} to no declared component, so the whole repository is checked.`
          : 'Code in this repository that belongs to no declared component is affected.',
    tests,
    testedComponentIds: components.map((c) => c.nodeId).filter((id) => testedOwners.has(id)),
    migrationFiles: migrationFilesToRun(touched, repo, input.changes, repo.repoKey),
    scope,
  };
}

function runnerCheck(kind: RunnerCheckKind, ctx: PlanContext): PlannedCheck | null {
  const { repo, config } = ctx;
  const spec = CHECKS[kind];
  const command = config.checks[spec.command];
  if (!command) return null;
  if (kind === 'migration_up_down' && ctx.migrationFiles.length === 0) return null;

  const down = kind === 'migration_up_down' ? config.checks.migrateDown : undefined;
  const commands = {
    command: command.command,
    ...(down ? { downCommand: down.command } : {}),
  };
  const testFiles =
    kind === 'unit_tests'
      ? ctx.tests.unit
      : kind === 'integration_tests'
        ? ctx.tests.integration
        : [];
  return {
    checkId: `runner:${repo.repoKey}:${kind}`,
    category: spec.category,
    name: spec.name,
    executor: 'runner',
    repoKey: repo.repoKey,
    required: command.required || (down?.required ?? false),
    reason: reasonFor(kind, ctx),
    targetNodeIds: provesNothing(commands)
      ? [nodeId.repository(repo.repoKey)]
      : targetsOf(kind, ctx),
    runnerKind: kind,
    ...commands,
    // Left out rather than empty: an empty list could be read as "run no tests".
    ...(testFiles.length > 0 ? { testFiles } : {}),
    timeoutSeconds: command.timeoutSeconds + (down ? timeForDown(command, down) : 0),
  };
}

type Command = NonNullable<Commands[keyof Commands]>;

/**
 * The runner goes up, down and up again within one time limit. One command that is declared for both
 * directions does all of that itself and runs once.
 */
const timeForDown = (up: Command, down: Command): number =>
  down.command.trim() === up.command.trim() ? 0 : down.timeoutSeconds + up.timeoutSeconds;

/** `echo ok` passes whatever the code does. It is run all the same, but its pass counts for nothing. */
const provesNothing = ({
  command,
  downCommand,
}: Pick<PlannedCheck, 'command' | 'downCommand'>): boolean =>
  command !== undefined && [command, downCommand ?? command].every(alwaysSucceeds);

const idleNote = ({ name, repoKey, command = '' }: PlannedCheck): string =>
  `${name} in ${repoKey} runs ${quoted(command)}, which is written to succeed in any case. Its pass proves nothing and is counted for no component.`;

/**
 * What a pass of this check will be counted for. A test run counts for the components whose
 * affected code it exercises: passing tests of one service show nothing about another one.
 */
function targetsOf(kind: RunnerCheckKind, ctx: PlanContext): string[] {
  if (kind === 'migration_up_down') return migrationTargets(ctx);
  const ids = kind === 'unit_tests' ? ctx.testedComponentIds : ctx.componentIds;
  return ids.length > 0 ? [...ids] : [nodeId.repository(ctx.repo.repoKey)];
}

/** A migration run proves something about the database, not about the component that owns the file. */
function migrationTargets({ repo, migrationFiles }: PlanContext): string[] {
  const files = new Set(migrationFiles);
  const collections = repo.migrations
    .filter((m) => files.has(toPosix(m.file)))
    .flatMap((m) => m.operations.flatMap((op) => (op.collection ? [op.collection] : [])));
  return sortedUnique([
    ...migrationFiles.map((f) => nodeId.migration(repo.repoKey, f)),
    ...collections.map((c) => nodeId.collection(c)),
  ]);
}

function reasonFor(kind: RunnerCheckKind, ctx: PlanContext): string {
  const { why, config } = ctx;
  const { unit, integration, total } = ctx.tests;
  switch (kind) {
    case 'typecheck':
      return `${why} Type checking shows whether its code still fits together.`;
    case 'build':
      return `${why} A build shows whether it can still be packaged for release.`;
    case 'unit_tests':
      if (total === 0) return `${why} No test files were found in the repository.`;
      return unit.length > 0
        ? `${why} ${unit.length} of ${plural(total, 'test file')} ${unit.length === 1 ? 'reaches' : 'reach'} the affected code and should run first.${untestedText(ctx)}`
        : `${why} ${total === 1 ? 'The only test file does not reach' : `None of the ${total} test files reaches`} the affected code, so a pass says little about this change.`;
    case 'integration_tests':
      return `${why} Integration tests show whether its parts still work together.${integration.length > 0 ? ` ${plural(integration.length, 'integration test file')} ${integration.length === 1 ? 'reaches' : 'reach'} the affected code and should run first.` : ''}`;
    case 'migration_up_down': {
      const files = `This pull request changes ${listText(ctx.migrationFiles)}. Running it shows whether it applies`;
      const down = config.checks.migrateDown?.command;
      return down
        ? `${files}; "${down}" shows whether it can be reversed.`
        : `${files}. Its rollback is not run, because no migrateDown command is declared.`;
    }
  }
}

function untestedText({ scope, componentIds, testedComponentIds }: PlanContext): string {
  const untested = componentIds.filter((id) => !testedComponentIds.includes(id));
  const names = scope.components.filter((c) => untested.includes(c.nodeId)).map((c) => c.name);
  return names.length > 0 ? ` No test reaches the affected code of ${listText(names)}.` : '';
}

function repositoryNotes(ctx: PlanContext, input: PlanInput): string[] {
  const { repo, config, migrationFiles, tests } = ctx;
  const notes: string[] = [];
  const missing = RUNNER_CHECK_KINDS.filter(
    (kind) =>
      !config.checks[CHECKS[kind].command] &&
      (kind !== 'migration_up_down' || migrationFiles.length > 0),
  );
  if (missing.length > 0) {
    const labels = missing.map((kind) => CHECKS[kind].label);
    notes.push(
      `${CONFIG_FILE} in ${repo.repoKey} declares no command for ${listText(labels, labels.length)}, so ${missing.length === 1 ? 'this is' : 'these are'} not planned.`,
    );
  }
  if (migrationFiles.length > 0 && config.checks.migrateUp && !config.checks.migrateDown) {
    notes.push(
      `${repo.repoKey} declares no migrateDown command, so rolling back the changed migrations is not tested.`,
    );
  }
  if (config.checks.test && tests.total === 0) {
    notes.push(
      `No test files were found in ${repo.repoKey}. A passing test command proves nothing about this change.`,
    );
  } else if (config.checks.test && tests.unit.length === 0) {
    notes.push(
      `No unit test file in ${repo.repoKey} reaches the affected code through its imports or calls. The full suite is planned, but a pass says little about this change.`,
    );
  }
  const changes = changesForRepo(input.changes, repo.repoKey);
  if (changes.some((c) => c.path === CONFIG_FILE && c.status !== 'added')) {
    notes.push(
      `This pull request edits ${CONFIG_FILE}, which decides which checks run and which are required. Compare it with the base version.`,
    );
  }
  if (input.previewConfigured && config.preview.routes.length === 0) {
    notes.push(
      `A preview provider is connected for ${repo.repoKey}, but no preview routes are declared, so no preview check is planned.`,
    );
  } else if (!input.previewConfigured && config.preview.routes.length > 0) {
    notes.push(
      `${repo.repoKey} declares preview routes, but no preview provider is connected, so no preview check is planned.`,
    );
  }
  return notes;
}

function otherRepositoryNotes(
  scope: AffectedScope,
  input: PlanInput,
  unvalidated: ReadonlySet<string>,
): string[] {
  return otherRepositories(scope, input.prRepoKey).map(({ repoKey, nodes }) => {
    const names = scope.components.filter((c) => c.repoKey === repoKey).map((c) => c.name);
    const results = input.staticEvidence.filter(
      (e) =>
        e.category !== 'impact' &&
        EXECUTED_STATUSES.has(e.status) &&
        e.relatedNodeIds.some((id) => scope.resolve(id).repoKey === repoKey),
    ).length;
    const open = nodes.filter((n) => unvalidated.has(n.id)).length;
    const parts = open > 0 ? `all but ${plural(open, 'affected part')} of it` : 'it';
    const coverage =
      results > 0
        ? `${plural(results, 'static check result')} ${results === 1 ? 'covers' : 'cover'} ${parts} instead.`
        : 'No other check covers it.';
    return `${repoKey}${names.length > 0 ? ` (${listText(names)})` : ''} is affected, but this pull request does not change its code. Its own checks are not planned: they would run the unchanged code without this change and prove nothing about it. ${coverage}`;
  });
}
