import type { mongo } from 'mongoose';
import { nodeId, type ComponentConfig } from '@bifrost/shared';
import { Component, Repository, type IComponent, type IRepository } from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';
import type { ConfigFile } from '../projects/repoConfig';
import type { ProjectRef } from './store';

/**
 * Brings the stored components of a repository in line with its config file. What people decided
 * stays: components created by hand, and a criticality that somebody set.
 */

type Operation = mongo.AnyBulkWriteOperation<IComponent>;

/** One entry per id. Files of a repeated declaration belong to the first one, as in the graph. */
function distinctComponents(declared: ComponentConfig[]): ComponentConfig[] {
  const byId = new Map<string, ComponentConfig>();
  for (const component of declared) {
    const first = byId.get(component.id);
    const paths = [...new Set([...(first?.paths ?? []), ...component.paths])];
    byId.set(component.id, { ...(first ?? component), paths });
  }
  return [...byId.values()];
}

const isSame = (row: IComponent, declared: ComponentConfig) =>
  row.name === declared.name &&
  row.kind === declared.kind &&
  row.paths.length === declared.paths.length &&
  row.paths.every((path, i) => path === declared.paths[i]);

/**
 * Returns whether the criticality of a component changed, which is an input of every decision.
 * An invalid file says nothing about the components, so they stay as they were.
 */
export async function syncComponents(
  repository: Pick<IRepository, '_id' | 'organizationId' | 'projectId' | 'repoKey'>,
  configFile: ConfigFile,
): Promise<boolean> {
  if (configFile.status === 'invalid') return false;
  const { _id: repositoryId, organizationId, projectId, repoKey } = repository;
  const owner = { organizationId, projectId, repositoryId };
  const rows = await Component.find(owner).lean<IComponent[]>();
  const stored = new Map(rows.map((row) => [row.nodeId, row]));
  const declared = new Map(
    distinctComponents(configFile.config?.components ?? []).map((component) => [
      nodeId.component(repoKey, component.id),
      component,
    ]),
  );

  const operations: Operation[] = [];
  let isScoreAffected = false;
  for (const [id, component] of declared) {
    const row = stored.get(id);
    if (row?.source === 'manual') continue;
    const now = new Date();
    if (!row || !isSame(row, component)) {
      const { name, kind, paths, criticality } = component;
      operations.push({
        updateOne: {
          filter: { ...owner, nodeId: id, source: 'config' },
          update: {
            $set: { name, kind, paths, updatedAt: now },
            $setOnInsert: {
              repoKey,
              componentKey: component.id,
              criticality,
              criticalityOverridden: false,
              createdAt: now,
            },
          },
          upsert: true,
        },
      });
    }
    if (!row) isScoreAffected = true;
    else if (!row.criticalityOverridden && row.criticality !== component.criticality) {
      isScoreAffected = true;
      operations.push({
        updateOne: {
          // Asked again here: somebody may have set a value since the rows were read.
          filter: { _id: row._id, organizationId, criticalityOverridden: { $ne: true } },
          update: { $set: { criticality: component.criticality, updatedAt: now } },
        },
      });
    }
  }
  const gone = rows.filter((row) => row.source === 'config' && !declared.has(row.nodeId));
  if (gone.length > 0) {
    isScoreAffected = true;
    const ids = gone.map((row) => row._id);
    operations.push({ deleteMany: { filter: { ...owner, _id: { $in: ids }, source: 'config' } } });
  }
  if (operations.length > 0) await write(operations);
  return isScoreAffected;
}

/**
 * A duplicate key means that someone created the same component by hand at this moment. Theirs
 * stays, as it does when it was there before.
 */
async function write(operations: Operation[]): Promise<void> {
  try {
    const collection = Component.collection as unknown as mongo.Collection<IComponent>;
    await collection.bulkWrite(operations, { ordered: false });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
  }
}

/** Removes components whose repository was disconnected while a rebuild was writing them. */
export async function deleteOrphanedComponents(ref: ProjectRef): Promise<void> {
  const used = await Component.distinct('repositoryId', ref);
  const { organizationId } = ref;
  const connected = await Repository.distinct('_id', { _id: { $in: used }, organizationId });
  const known = new Set(connected.map(String));
  const gone = used.filter((id) => !known.has(String(id)));
  if (gone.length > 0) await Component.deleteMany({ ...ref, repositoryId: { $in: gone } });
}
