import { Router } from 'express';
import { receiveFromGithub } from './service';

/**
 * /api/v1/webhooks: requests from GitHub.
 *
 * There is no session here. The signature says who is calling, and app.ts hands over the body as
 * the exact bytes that were signed.
 */
export const webhooksRouter: Router = Router();

webhooksRouter.post('/github', async (req, res) => {
  const answer = await receiveFromGithub({
    header: (name) => req.get(name),
    body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
  });
  // The analysis itself runs in the background, so all this can say is that it was accepted.
  res.status(req.get('x-github-event') === 'ping' ? 200 : 202).json(answer);
});
