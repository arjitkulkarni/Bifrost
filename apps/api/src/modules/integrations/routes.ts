import { Router, type Request } from 'express';
import { z } from 'zod';
import { connectGithubSchema, connectVercelSchema } from '@bifrost/shared';
import { getUser, requireRole } from '../../middleware/auth';
import { tokenCheckRateLimit } from '../../middleware/rateLimit';
import { parseBody } from '../../lib/validation';
import { auditRequest } from '../auth/requestContext';
import { listLocalRepositories } from './localRepositories';
import { changeVercelSettings, connectGithub, connectVercel, disconnect } from './service';
import { listIntegrations, type TokenProvider } from './status';

/**
 * /api/v1/integrations: GitHub, Vercel and xAI. Answers say whether a token works and show its last
 * four characters. The token itself never comes back.
 */
export const integrationsRouter: Router = Router();

/**
 * The shared contract with two differences: names are checked, because they end up in addresses and
 * messages, and the token may be left out to change the settings of a connection that exists.
 */
const vercelSchema = connectVercelSchema.extend({
  token: connectVercelSchema.shape.token.optional(),
  teamId: z
    .string()
    .trim()
    .max(80)
    .regex(/^[\w-]*$/, 'expected a team id such as team_abc123')
    .optional(),
  projects: z
    .record(
      z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'expected owner/name'),
      z
        .string()
        .trim()
        .regex(/^[\w.-]{1,100}$/, 'expected a Vercel project id or name'),
    )
    .refine((projects) => Object.keys(projects).length <= 50, 'at most 50 repositories')
    .default({}),
});

const audit = (
  req: Request,
  action: string,
  id: string,
  metadata: { provider: TokenProvider; account: string | null; changed?: string[] },
) =>
  auditRequest(req, {
    organizationId: getUser(req).organizationId,
    action,
    target: { type: 'integration', id },
    metadata,
  });

integrationsRouter.get('/', requireRole('viewer'), async (req, res) => {
  res.json(await listIntegrations(getUser(req).organizationId));
});

/** Empty unless the operator allows local repositories and names a folder with some. */
integrationsRouter.get('/local-repositories', requireRole('admin'), async (_req, res) => {
  res.json(await listLocalRepositories());
});

integrationsRouter.put('/github', requireRole('admin'), tokenCheckRateLimit, async (req, res) => {
  const { token } = parseBody(req, connectGithubSchema);
  const { id, account, integration } = await connectGithub(getUser(req), token);
  await audit(req, 'integration.connected', id, { provider: 'github', account });
  res.json(integration);
});

integrationsRouter.put('/vercel', requireRole('admin'), tokenCheckRateLimit, async (req, res) => {
  const { token, teamId, projects } = parseBody(req, vercelSchema);
  const settings = { teamId: teamId || null, projects };
  if (token) {
    const { id, account, integration } = await connectVercel(getUser(req), token, settings);
    await audit(req, 'integration.connected', id, { provider: 'vercel', account });
    res.json(integration);
    return;
  }
  const { id, account, integration, changed } = await changeVercelSettings(getUser(req), settings);
  if (changed.length) {
    await audit(req, 'integration.updated', id, { provider: 'vercel', account, changed });
  }
  res.json(integration);
});

for (const provider of ['github', 'vercel'] as const) {
  integrationsRouter.delete(`/${provider}`, requireRole('admin'), async (req, res) => {
    const { id, account } = await disconnect(getUser(req).organizationId, provider);
    await audit(req, 'integration.disconnected', id, { provider, account });
    res.status(204).end();
  });
}
