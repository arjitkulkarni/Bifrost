import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';
import { Job, PullRequest } from '../src/db/models';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { passTime } from './pipeline.helpers';

/**
 * Plays a server that dies in the middle of its work.
 *
 * Every write is counted. From a chosen one on, nothing of that server reaches the database any
 * more, neither reading nor writing. What it has started stays dead, also when another server goes
 * on with the same job later.
 */

const WRITES = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'deleteOne',
  'deleteMany',
  'bulkWrite',
] as const;
const READS = ['find', 'findOne', 'aggregate', 'countDocuments', 'distinct'] as const;

interface Server {
  /** The writes it has begun, by the method of the driver. */
  writes: string[];
  diesAt: number;
  /** Dies in the middle of a write that stores several rows, and not before it. */
  isHalfWay: boolean;
  isDead: boolean;
}

const server = new AsyncLocalStorage<Server>();

class ServerDied extends Error {}

type Method = (this: unknown, ...args: unknown[]) => unknown;
const collection = mongoose.mongo.Collection.prototype as unknown as Record<string, Method>;

for (const name of WRITES) {
  const write = collection[name]!;
  collection[name] = async function (...args) {
    const own = server.getStore();
    if (own?.isDead) throw new ServerDied();
    // Some methods of the driver use others of it. Only the outer call is a write of the server.
    if (!own) return write.apply(this, args);
    own.writes.push(name);
    if (own.writes.length < own.diesAt) return server.exit(() => write.apply(this, args));
    own.isDead = true;
    const [rows, ...rest] = args;
    if (own.isHalfWay && name === 'insertMany' && Array.isArray(rows) && rows.length > 1) {
      const some = rows.slice(0, Math.floor(rows.length / 2));
      await server.exit(() => write.apply(this, [some, ...rest]));
    }
    throw new ServerDied();
  };
}
for (const name of READS) {
  const read = collection[name]!;
  collection[name] = function (...args) {
    if (server.getStore()?.isDead) throw new ServerDied();
    return read.apply(this, args);
  };
}

/** Lets a server work that is gone before its n-th write. False when it was done before that. */
export async function dieAt(
  n: number,
  work: () => Promise<unknown>,
  { isHalfWay = false } = {},
): Promise<boolean> {
  const own: Server = { writes: [], diesAt: n, isHalfWay, isDead: false };
  await server.run(own, work).catch((err: unknown) => {
    if (!own.isDead) throw err;
  });
  return own.isDead;
}

/** The writes of a server that comes to its end. */
export async function listWrites(work: () => Promise<unknown>): Promise<string[]> {
  const own: Server = { writes: [], diesAt: Infinity, isHalfWay: false, isDead: false };
  await server.run(own, work);
  return own.writes;
}

const LEASE_IS_OVER_MS = 7 * 60_000;

/** Another server starts when the leases of the dead one are over. It remembers nothing. */
export async function startAnotherServer(): Promise<void> {
  clearModelCache();
  await passTime(LEASE_IS_OVER_MS);
  await Job.updateMany({ status: 'running' }, { $set: { lockedUntil: new Date(0) } });
  // The times that tell how long ago a row was written belong to the real clock, which cannot be
  // put forward. So the rows get older instead.
  const older = (field: string) => ({ [field]: { $subtract: [`$${field}`, LEASE_IS_OVER_MS] } });
  await Job.collection.updateMany({}, [{ $set: older('createdAt') }]);
  await PullRequest.collection.updateMany({}, [{ $set: older('updatedAt') }]);
}
