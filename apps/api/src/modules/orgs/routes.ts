import { Router } from 'express';
import { addMemberSchema, updateMemberRoleSchema, updateOrgSettingsSchema } from '@bifrost/shared';
import { getUser, requireRole } from '../../middleware/auth';
import { objectIdParam, parseBody } from '../../lib/validation';
import { auditRequest } from '../auth/requestContext';
import { addMember, changeRole, listMembers, removeMember } from './members';
import { getOrganization, updateOrganization } from './service';

/** /api/v1/org: the organisation the session works in, its settings and its members. */
export const orgsRouter: Router = Router();

orgsRouter.get('/', requireRole('viewer'), async (req, res) => {
  res.json(await getOrganization(getUser(req).organizationId));
});

orgsRouter.patch('/', requireRole('admin'), async (req, res) => {
  const { organizationId } = getUser(req);
  const patch = parseBody(req, updateOrgSettingsSchema);
  const { organization, changed } = await updateOrganization(organizationId, patch);
  if (Object.keys(changed).length) {
    await auditRequest(req, {
      organizationId,
      action: 'organization.updated',
      target: { type: 'organization', id: organization.id },
      metadata: changed,
    });
  }
  res.json(organization);
});

orgsRouter.get('/members', requireRole('viewer'), async (req, res) => {
  res.json(await listMembers(getUser(req).organizationId));
});

orgsRouter.post('/members', requireRole('admin'), async (req, res) => {
  const actor = getUser(req);
  const member = await addMember(actor.organizationId, actor, parseBody(req, addMemberSchema));
  await auditRequest(req, {
    organizationId: actor.organizationId,
    action: 'member.added',
    target: { type: 'member', id: member.userId },
    metadata: { email: member.email, role: member.role },
  });
  res.status(201).json(member);
});

orgsRouter.patch('/members/:userId', requireRole('admin'), async (req, res) => {
  const { organizationId, userId: actorId } = getUser(req);
  const userId = objectIdParam(req, 'userId', 'Member');
  const { role } = parseBody(req, updateMemberRoleSchema);
  const { member, from, to } = await changeRole(organizationId, actorId, userId, role);
  if (from !== to) {
    await auditRequest(req, {
      organizationId,
      action: 'member.role_changed',
      target: { type: 'member', id: member.userId },
      metadata: { email: member.email, from, to },
    });
  }
  res.json(member);
});

orgsRouter.delete('/members/:userId', requireRole('admin'), async (req, res) => {
  const { organizationId, userId: actorId } = getUser(req);
  const userId = objectIdParam(req, 'userId', 'Member');
  const { email, role, activeApiKeys } = await removeMember(organizationId, actorId, userId);
  await auditRequest(req, {
    organizationId,
    action: 'member.removed',
    target: { type: 'member', id: String(userId) },
    metadata: { email, role, ...(activeApiKeys.length ? { activeApiKeys } : {}) },
  });
  res.status(204).end();
});
