import type { Types } from 'mongoose';
import type { z } from 'zod';
import {
  DEFAULT_RISK_POLICY,
  type createProjectSchema,
  type Decision,
  type PolicyPreviewDTO,
  type ProjectDTO,
  type UpdatedProjectDTO,
  type updateProjectSchema,
} from '@bifrost/shared';
import { Component, Project, PullRequest, Repository, type IProject } from '../../db/models';
import { conflict } from '../../lib/errors';
import { findOwnedLean } from '../../lib/tenancy';
import { createWithUniqueSlug, slugify } from '../orgs/slug';
import { previewPolicyChange, requestReassessment } from '../pipeline/service';
import type { Caller } from './caller';
import { toProjectDTO, type ProjectFacts } from './mappers';
import { changedParts, nextVersion, parsePolicy } from './policy';

type Id = Types.ObjectId;

const MAX_ATTEMPTS = 5;
/** Names that differ only in capitals are the same name to a reader. */
const IGNORE_CASE = { locale: 'en', strength: 2 };

export const findProject = (organizationId: Id, projectId: Id): Promise<IProject> =>
  findOwnedLean<IProject>(Project, organizationId, projectId, 'Project');

export async function listProjects(organizationId: Id): Promise<ProjectDTO[]> {
  const projects = await Project.find({ organizationId })
    .collation(IGNORE_CASE)
    .sort({ name: 1, _id: 1 })
    .lean<IProject[]>();
  return describeProjects(organizationId, projects);
}

export async function getProject(organizationId: Id, projectId: Id): Promise<ProjectDTO> {
  const project = await findProject(organizationId, projectId);
  return (await describeProjects(organizationId, [project]))[0]!;
}

/** Adds the numbers around each project with one query per kind, however many projects there are. */
async function describeProjects(organizationId: Id, projects: IProject[]): Promise<ProjectDTO[]> {
  const projectId = { $in: projects.map((project) => project._id) };
  const own = { organizationId, projectId };
  const count = { _id: '$projectId', count: { $sum: 1 } };
  const newest = { sortBy: { 'latest.decidedAt': -1, _id: -1 }, output: '$latest.decision' };
  const [repositories, components, open, decided] = await Promise.all([
    Repository.aggregate<{ _id: Id; count: number }>([{ $match: own }, { $group: count }]),
    Component.aggregate<{ _id: Id; count: number }>([{ $match: own }, { $group: count }]),
    PullRequest.aggregate<{ _id: Id; count: number }>([
      { $match: { ...own, githubState: 'open' } },
      { $group: count },
    ]),
    PullRequest.aggregate<{ _id: Id; decision: Decision }>([
      { $match: { ...own, 'latest.decision': { $ne: null } } },
      { $group: { _id: '$projectId', decision: { $top: newest } } },
    ]),
  ]);
  const byProject = (rows: { _id: Id; count: number }[]) =>
    new Map(rows.map((row) => [String(row._id), row.count]));
  const counts = [repositories, components, open].map(byProject);
  const decisions = new Map(decided.map((row) => [String(row._id), row.decision]));
  return projects.map((project) => {
    const id = String(project._id);
    const [repositoryCount, componentCount, openCount] = counts.map((rows) => rows.get(id) ?? 0);
    const facts: ProjectFacts = {
      repositories: repositoryCount!,
      components: componentCount!,
      openPullRequests: openCount!,
      lastDecision: decisions.get(id) ?? null,
    };
    return toProjectDTO(project, facts);
  });
}

async function assertNameIsFree(organizationId: Id, name: string, self?: Id): Promise<void> {
  const others = self ? { _id: { $ne: self } } : {};
  const taken = await Project.findOne({ organizationId, name, ...others })
    .collation(IGNORE_CASE)
    .select('_id')
    .lean();
  if (taken) {
    throw conflict(`A project called "${name}" already exists. Choose another name.`);
  }
}

export async function createProject(
  caller: Caller,
  input: z.infer<typeof createProjectSchema>,
): Promise<ProjectDTO> {
  const { organizationId, userId } = caller;
  const project = await createWithUniqueSlug(
    slugify(input.name, 'project'),
    async (slug) => {
      // Asked before every attempt: losing the race for a slug often means that the same name was
      // taken a moment ago.
      await assertNameIsFree(organizationId, input.name);
      return (await Project.exists({ organizationId, slug })) !== null;
    },
    (slug) =>
      Project.create({
        organizationId,
        name: input.name,
        slug,
        description: input.description,
        policy: DEFAULT_RISK_POLICY,
        createdBy: userId,
      }),
  );
  const target = { type: 'project', id: project._id } as const;
  await caller.audit('project.created', target, { name: project.name });
  return getProject(organizationId, project._id);
}

/**
 * Name, description and policy. The effect of another policy on open pull requests is worked out
 * before it is stored, because afterwards their decisions are already the new ones.
 */
export async function updateProject(
  caller: Caller,
  projectId: Id,
  input: z.infer<typeof updateProjectSchema>,
): Promise<UpdatedProjectDTO> {
  const { organizationId } = caller;
  const policy = input.policy === undefined ? null : parsePolicy(input.policy);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const project = await findProject(organizationId, projectId);
    const fields: Partial<Pick<IProject, 'name' | 'description' | 'policy'>> = {};
    if (input.name !== undefined && input.name !== project.name) fields.name = input.name;
    if (input.description !== undefined && input.description !== project.description) {
      fields.description = input.description;
    }
    const changed = Object.keys(fields);
    if (fields.name) await assertNameIsFree(organizationId, fields.name, projectId);

    const parts = policy ? changedParts(project.policy, policy) : [];
    let policyImpact: PolicyPreviewDTO | null = null;
    if (policy && parts.length > 0) {
      fields.policy = { ...policy, version: nextVersion(project.policy.version) };
      policyImpact = await previewPolicyChange(String(projectId), fields.policy);
    }
    if (Object.keys(fields).length > 0) {
      const stored = await Project.updateOne(
        { _id: projectId, organizationId, 'policy.version': project.policy.version },
        { $set: fields },
      );
      // Someone else saved a policy meanwhile, and the effect has to be compared with theirs.
      if (stored.matchedCount === 0) continue;
    }

    const name = fields.name ?? project.name;
    const target = { type: 'project', id: projectId } as const;
    if (changed.length > 0) await caller.audit('project.updated', target, { name, changed });
    if (policyImpact) {
      const decisionsChanged = policyImpact.changes.map((change) => change.number);
      const version = fields.policy!.version;
      const metadata = { name, changed: parts, decisionsChanged, version };
      await caller.audit('policy.updated', target, metadata);
      await requestReassessment(String(projectId));
    }
    return { ...(await getProject(organizationId, projectId)), policyImpact };
  }
  throw conflict('Someone else is changing this policy at the moment. Load it again.');
}

/** What a policy would change, without storing anything. */
export async function previewPolicy(
  organizationId: Id,
  projectId: Id,
  input: unknown,
): Promise<PolicyPreviewDTO> {
  const policy = parsePolicy(input);
  const project = await findProject(organizationId, projectId);
  const next = { ...policy, version: nextVersion(project.policy.version) };
  return previewPolicyChange(String(projectId), next);
}
