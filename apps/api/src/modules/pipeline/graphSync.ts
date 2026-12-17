import type { Types } from 'mongoose';
import { Project } from '../../db/models';
import { enqueue } from '../../jobs/queue';
import { toObjectId } from '../../lib/validation';

/**
 * Asks for a new dependency graph. While one is being built, a second request stays in the queue:
 * the change that caused it may have come too late for the first. More than that is never needed.
 */
export async function requestGraphSync(projectId: string): Promise<void> {
  const project = await Project.findById(toObjectId(projectId))
    .select('organizationId')
    .lean<{ organizationId: Types.ObjectId }>();
  if (!project) return;
  const add = (dedupeKey: string) =>
    enqueue(
      'graph.sync',
      { projectId },
      { organizationId: String(project.organizationId), dedupeKey },
    );
  if (!(await add(`graph:${projectId}`))) await add(`graph:${projectId}:next`);
}
