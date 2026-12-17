import { Router } from 'express';
import { listAuditQuerySchema, type AuditVerifyDTO } from '@bifrost/shared';
import { getAuth, requireRole } from '../../middleware/auth';
import { parseQuery } from '../../lib/validation';
import { listAudit } from './queries';
import { verifyAuditChain } from './service';

/** /api/v1/audit: who changed what, and whether the record of it is intact. */
export const auditRouter: Router = Router();

auditRouter.get('/', requireRole('admin'), async (req, res) => {
  res.json(await listAudit(getAuth(req).organizationId, parseQuery(req, listAuditQuerySchema)));
});

auditRouter.get('/verify', requireRole('admin'), async (req, res) => {
  const result: AuditVerifyDTO = await verifyAuditChain(getAuth(req).organizationId);
  res.json(result);
});
