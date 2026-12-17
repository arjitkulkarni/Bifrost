import { nodeId, type EvidenceDraft } from '@bifrost/shared';
import type { RepoModel } from '../types';
import { toPosix } from '../util/paths';
import { listText, sortedUnique } from './common';
import type { TouchedMigration } from './migrationFiles';
import { diffModels, riskCoverage, type ModelChange } from './modelChanges';

/**
 * One evidence item per Mongoose model whose schema changes in the pull request: does existing
 * data still fit, and if not, does the pull request bring a migration for it?
 */

export interface SchemaCheckInput {
  base: RepoModel | undefined;
  head: RepoModel;
  touched: TouchedMigration[];
  prRepoKey: string;
  baseSha: string;
  headSha: string;
}

export function schemaChangeEvidence(input: SchemaCheckInput): EvidenceDraft[] {
  // Without a base there is nothing to compare with, and calling every model "new" would be a guess.
  if (!input.base) return [];
  const changes = diffModels(input.base, input.head);
  const perCollection = new Map<string, number>();
  for (const { collection } of changes) {
    perCollection.set(collection, (perCollection.get(collection) ?? 0) + 1);
  }
  return changes.map((change) =>
    schemaEvidence(change, perCollection.get(change.collection)! > 1, input),
  );
}

function schemaEvidence(
  change: ModelChange,
  sharesCollection: boolean,
  input: SchemaCheckInput,
): EvidenceDraft {
  const { prRepoKey, baseSha, headSha } = input;
  const model = (change.head ?? change.base)!;
  const file = toPosix(model.file);
  // An edit to a migration that already existed does not reach databases that have run it.
  const migrations = input.touched.filter((m) => m.edited === null || m.edited === 'renamed');
  const operations = migrations.flatMap((m) => m.head?.operations ?? []);
  // A migration whose content could not be read might handle any of these changes.
  const someUnreadable = migrations.some((m) => !m.head || m.head.operations.length === 0);

  const risks = change.risks.map((risk) => {
    const coverage = riskCoverage(risk, change, operations);
    return { risk, coverage: coverage === 'none' && someUnreadable ? 'not_visible' : coverage };
  });
  const uncovered = risks.filter((r) => r.coverage === 'none').map((r) => r.risk);
  const unclear = risks.filter((r) => r.coverage === 'not_visible').map((r) => r.risk);
  const status = uncovered.length > 0 ? 'warning' : unclear.length > 0 ? 'unknown' : 'passed';

  return {
    // Discriminators put several models in one collection; the file tells same-named ones apart.
    key: `schema:${prRepoKey}/${change.collection}${sharesCollection ? `/${file}#${model.name}` : ''}`,
    category: 'database_migration',
    checkName: 'Schema change review',
    status,
    severity: status === 'passed' ? 'info' : 'medium',
    required: false,
    title:
      status === 'warning'
        ? `${model.name} schema changes without a migration`
        : status === 'unknown'
          ? `${model.name} schema change may not be covered by the migration`
          : `${model.name} schema change fits existing data`,
    summary: summaryFor(status, change, uncovered.length > 0 ? uncovered : unclear),
    executor: 'static',
    source: { repoKey: prRepoKey, file, line: model.location.line, baseSha, headSha },
    details: {
      executed: false,
      model: model.name,
      collection: change.collection,
      ...(change.base && change.base.collection !== change.collection
        ? { previousCollection: change.base.collection }
        : {}),
      changeKind: !change.base ? 'added' : !change.head ? 'removed' : 'modified',
      addedFields: change.addedFields,
      removedFields: change.removedFields,
      risks: risks.map(({ risk, coverage }) => ({ ...risk, migration: coverage })),
    },
    relatedNodeIds: sortedUnique([
      nodeId.collection(change.collection),
      ...(change.base ? [nodeId.collection(change.base.collection)] : []),
      // A clean comparison says nothing about the rest of the module, so only problems link to it.
      ...(status === 'passed' ? [] : [nodeId.module(prRepoKey, file)]),
    ]),
    reproduce: {
      description: `Compare the ${model.name} schema in ${file} with documents already stored in ${change.base?.collection ?? change.collection}.`,
    },
  };
}

function summaryFor(
  status: 'warning' | 'unknown' | 'passed',
  change: ModelChange,
  risks: ReadonlyArray<{ message: string }>,
): string {
  const list = risks.slice(0, 3).map((r) => `${r.message}.`);
  if (risks.length > 3) list.push(`The details list ${risks.length - 3} more.`);
  if (status === 'warning') {
    return `${list.join(' ')} No new migration in this pull request handles this. A default in the schema may make it safe; Bifröst does not check defaults.`;
  }
  if (status === 'unknown') {
    return `${list.join(' ')} The pull request has a migration, but its content does not show whether it handles this.`;
  }
  if (change.risks.length > 0) {
    return 'A migration in this pull request changes the same data. Both were read, not executed.';
  }
  if (!change.base)
    return 'This model is new, so it has no earlier schema that stored documents could follow.';
  if (!change.head)
    return 'The model is removed. Documents already stored are not changed by that.';
  const parts = [
    ...(change.addedFields.length > 0 ? [`adds optional ${listText(change.addedFields)}`] : []),
    ...(change.removedFields.length > 0
      ? [`no longer declares ${listText(change.removedFields)}`]
      : []),
  ];
  const what = parts.length > 0 ? `The schema ${parts.join(' and ')}` : 'A field becomes optional';
  return `${what}. Existing documents still fit. The schemas were compared; nothing was executed.`;
}
