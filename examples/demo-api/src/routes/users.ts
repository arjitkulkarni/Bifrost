/**
 * HTTP routes for users, mounted at /api/users by app.ts.
 *
 * Handlers stay thin: they validate input, call the service and always answer through
 * `toUserResponse`, so the response contract is defined in exactly one place.
 */
import { Router } from 'express';
import mongoose from 'mongoose';
import { getUser, listUsers, sortUsers, toUserResponse } from '../services/userService.ts';

export const usersRouter = Router();

usersRouter.get('/', async (req, res) => {
  const requested = Number(req.query.limit ?? 50);
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 100) : 50;
  const users = await listUsers(limit);
  res.json({ items: sortUsers(users.map(toUserResponse)) });
});

usersRouter.get('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ error: { code: 'invalid_id', message: 'User id is not valid' } });
    return;
  }
  const user = await getUser(req.params.id);
  if (!user) {
    res.status(404).json({ error: { code: 'not_found', message: 'User not found' } });
    return;
  }
  res.json(toUserResponse(user));
});
