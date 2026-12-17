import type { Types } from 'mongoose';
import { z } from 'zod';
import {
  CRITICALITIES,
  nodeId,
  updateComponentSchema,
  type BifrostRepoConfig,
  type ComponentDTO,
  type createComponentSchema,
} from '@bifrost/shared';
import { Component, Repository, type IComponent, type IRepository } from '../../db/models';
import { badRequest, conflict, isDuplicateKeyError, notFound } from '../../lib/errors';
import { toObjectId } from '../../lib/validation';
import { requestGraphSync, requestReassessment } from '../pipeline/service';
import type { Caller } from './caller';
import { pathProblem } from './componentPaths';
import { toComponentDTO } from './mappers';
import { CONFIG_FILE } from './repoConfig';
import { findRepository } from './repositories';
import { findProject } from './service';

/**
 * Components of a project. Most come from the config file of their repository, which stays the one
 * place to change them; only their criticality can be set here as well. The others are added here.
 */

type Id = Types.ObjectId;
type Editable = Pick<IComponent, 'componentKey' | 'name' | 'kind' | 'paths' | 'criticality'>;

/**
 * Without the default of the shared schema, which is meant for new components: it would reset the
 * criticality whenever something else is edited.
 */
export const componentChangesSchema = updateComponentSchema.extend({
  criticality: z.enum(CRITICALITIES).optional(),
});

export async function listComponents(organizationId: Id, projectId: Id): Promise<ComponentDTO[]> {
  await findProject(organizationId, projectId);
  const components = await Component.find({ organizationId, projectId })
    .sort({ repoKey: 1, name: 1, _id: 1 })
    .lean<IComponent[]>();
  return components.map(toComponentDTO);
}

async function findComponent(organizationId: Id, projectId: Id, componentId: Id) {
  const own = { _id: componentId, organizationId, projectId };
  const component = await Component.findOne(own).lean<IComponent>();
  if (!component) throw notFound('Component');
  return component;
}

/** Trimmed and without repetitions. A pattern that nothing could match safely is refused. */
function checkedPaths(input: string[]): string[] {
  const paths = [...new Set(input.map((path) => path.trim()))];
  const problems = paths.flatMap((path) => {
    const problem = pathProblem(path);
    return problem ? [{ path: 'paths', message: `"${path.slice(0, 100)}" ${problem}` }] : [];
  });
  if (problems.length > 0) throw badRequest('A path pattern cannot be used', problems);
  return paths;
}

const inFile = (what: string) => `${what} is declared in ${CONFIG_FILE}.`;

async function keyTaken(
  ref: Pick<IComponent, 'organizationId' | 'projectId' | 'nodeId'>,
  key: string,
) {
  const other = await Component.findOne(ref).select('source').lean<Pick<IComponent, 'source'>>();
  return conflict(
    other?.source === 'config'
      ? `${inFile(`The component "${key}"`)} Change it there, or choose another key.`
      : `This repository already has a component "${key}". Choose another key.`,
  );
}

export async function createComponent(
  caller: Caller,
  projectId: Id,
  input: z.infer<typeof createComponentSchema>,
): Promise<ComponentDTO> {
  const { organizationId } = caller;
  const repositoryId = toObjectId(input.repositoryId);
  const repository = await findRepository(organizationId, projectId, repositoryId);
  const { repoKey, fullName } = repository;
  const { componentKey, name, kind, criticality } = input;
  const paths = checkedPaths(input.paths);
  const ref = { organizationId, projectId, nodeId: nodeId.component(repoKey, componentKey) };
  let component: IComponent;
  try {
    const created = await Component.create({
      ...ref,
      repositoryId,
      repoKey,
      componentKey,
      name,
      kind,
      paths,
      criticality,
      source: 'manual',
    });
    component = created.toObject();
  } catch (err) {
    throw isDuplicateKeyError(err) ? await keyTaken(ref, componentKey) : err;
  }
  const target = { type: 'component', id: component._id } as const;
  const metadata = { component: componentKey, repository: fullName, criticality };
  await caller.audit('component.created', target, metadata);
  await applyChange(projectId, { isGraphAffected: true, isScoreAffected: true });
  return toComponentDTO(component);
}

export async function updateComponent(
  caller: Caller,
  projectId: Id,
  componentId: Id,
  input: z.infer<typeof componentChangesSchema>,
): Promise<ComponentDTO> {
  const { organizationId } = caller;
  const component = await findComponent(organizationId, projectId, componentId);
  const changes = changesOf(component, input);
  const changed = Object.keys(changes) as (keyof Editable)[];
  if (changed.length === 0) return toComponentDTO(component);

  const repository = await findRepository(organizationId, projectId, component.repositoryId);
  const { componentKey: key, repoKey } = component;
  const $set: Partial<IComponent> = { ...changes };
  if (component.source === 'config') {
    const fixed = changed.filter((field) => field !== 'criticality');
    if (fixed.length > 0) {
      throw conflict(
        `${inFile(`"${component.name}"`)} Change ${fixed.map((f) => LABELS[f]).join(', ')} there; only its criticality can be set here.`,
        { fields: fixed },
      );
    }
    // Choosing the value of the file again is the way back to following the file.
    $set.criticalityOverridden = declaredCriticality(repository, key) !== changes.criticality;
  }
  if (changes.componentKey) $set.nodeId = nodeId.component(repoKey, changes.componentKey);

  const updated = await store(caller, component, $set);
  const target = { type: 'component', id: componentId } as const;
  await caller.audit('component.updated', target, {
    component: updated.componentKey,
    repository: repository.fullName,
    changed,
    ...(changes.componentKey ? { previousKey: key } : {}),
    ...(changes.criticality ? { criticality: changes.criticality } : {}),
  });
  await applyChange(projectId, {
    isGraphAffected: component.source === 'manual' && changed.some((f) => f !== 'criticality'),
    isScoreAffected: changed.includes('criticality'),
  });
  return toComponentDTO(updated);
}

const LABELS: Record<keyof Editable, string> = {
  componentKey: 'its key',
  name: 'its name',
  kind: 'its kind',
  paths: 'its paths',
  criticality: 'its criticality',
};

/** The fields that really get another value. A form sends all of them. */
function changesOf(
  component: IComponent,
  input: z.infer<typeof componentChangesSchema>,
): Partial<Editable> {
  const wanted: Partial<Editable> = { ...input };
  if (input.paths) wanted.paths = checkedPaths(input.paths);
  const isNew = ([field, value]: [string, unknown]) =>
    value !== undefined &&
    JSON.stringify(value) !== JSON.stringify(component[field as keyof Editable]);
  return Object.fromEntries(Object.entries(wanted).filter(isNew));
}

/** What the config file said at the last synchronisation. */
function declaredCriticality(repository: IRepository, key: string): string | undefined {
  const config = repository.config.raw as BifrostRepoConfig | null;
  return config?.components?.find((component) => component.id === key)?.criticality;
}

async function store(
  caller: Caller,
  component: IComponent,
  $set: Partial<IComponent>,
): Promise<IComponent> {
  const { _id, projectId, source } = component;
  const { organizationId } = caller;
  try {
    // With its origin, because a synchronisation may have replaced it since it was read.
    const updated = await Component.findOneAndUpdate(
      { _id, organizationId, projectId, source },
      { $set },
      { returnDocument: 'after', runValidators: true },
    ).lean<IComponent>();
    if (!updated) throw notFound('Component');
    return updated;
  } catch (err) {
    if (!isDuplicateKeyError(err) || !$set.nodeId || !$set.componentKey) throw err;
    const taken = { organizationId, projectId, nodeId: $set.nodeId };
    throw await keyTaken(taken, $set.componentKey);
  }
}

export async function deleteComponent(
  caller: Caller,
  projectId: Id,
  componentId: Id,
): Promise<void> {
  const { organizationId } = caller;
  const component = await findComponent(organizationId, projectId, componentId);
  if (component.source === 'config') {
    throw conflict(`${inFile(`"${component.name}"`)} Remove it there and synchronise.`);
  }
  const { repositoryId, componentKey, repoKey } = component;
  const repository = await Repository.findOne({ _id: repositoryId, organizationId, projectId })
    .select('fullName')
    .lean<Pick<IRepository, 'fullName'>>();
  const own = { _id: componentId, organizationId, projectId, source: 'manual' } as const;
  const { deletedCount } = await Component.deleteOne(own);
  if (deletedCount === 0) return;
  const target = { type: 'component', id: componentId } as const;
  // The repository may have been disconnected at the same moment, which is no reason to say nothing.
  const metadata = { component: componentKey, repository: repository?.fullName ?? repoKey };
  await caller.audit('component.deleted', target, metadata);
  await applyChange(projectId, { isGraphAffected: true, isScoreAffected: true });
}

/** Criticality is an input of every decision; paths decide which files belong to a component. */
async function applyChange(
  projectId: Id,
  change: { isGraphAffected: boolean; isScoreAffected: boolean },
): Promise<void> {
  if (change.isGraphAffected) await requestGraphSync(String(projectId));
  if (change.isScoreAffected) await requestReassessment(String(projectId));
}
