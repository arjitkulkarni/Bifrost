/**
 * Reads the archive of a commit from GitHub.
 *
 * The content is chosen by whoever pushed the commit: a few megabytes of zeros can unpack to many
 * gigabytes. Both sizes are therefore limited while reading, before the memory is gone.
 */
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { RepoSnapshot } from '@bifrost/engine';
import { unprocessable, upstreamError, type AppError } from '../../lib/errors';
import type { SnapshotOptions } from '../types';
import {
  SnapshotBuilder,
  isSnapshotCandidate,
  resolveLimits,
  snapshotOrder,
} from './snapshotFilter';
import { readTar, stripTopLevel } from './tar';

const MB = 1024 * 1024;

export interface ArchiveLimits {
  maxArchiveBytes: number;
  maxUnpackedBytes: number;
}

/** What still fits comfortably into the memory of a serverless function. */
export const ARCHIVE_LIMITS: ArchiveLimits = {
  maxArchiveBytes: 250 * MB,
  maxUnpackedBytes: 600 * MB,
};

const unzip = promisify(gunzip);
const inMegabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / MB))} MB`;

export const archiveTooLarge = (what: string, maxBytes: number): AppError =>
  unprocessable(`${what} is too large: its archive has more than ${inMegabytes(maxBytes)}`);

/** Reads a response body, and stops as soon as it is larger than allowed. */
export async function readBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  tooLarge: () => Error,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (body) {
    for await (const chunk of body) {
      size += chunk.length;
      // Leaving the loop cancels the download.
      if (size > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

export async function readArchive(
  body: ReadableStream<Uint8Array> | null,
  what: string,
  maxBytes: number,
): Promise<Buffer> {
  const archive = await readBody(body, maxBytes, () => archiveTooLarge(what, maxBytes));
  if (archive.length === 0) throw upstreamError('github', `the archive of ${what} is empty`);
  return archive;
}

/** Unpacks outside the event loop. The checksum at the end of a gzip file is verified as well. */
export async function unpackArchive(
  archive: Uint8Array,
  what: string,
  maxBytes: number,
): Promise<Buffer> {
  try {
    return await unzip(archive, { maxOutputLength: maxBytes });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw unprocessable(
        `${what} is too large: unpacked it has more than ${inMegabytes(maxBytes)}`,
      );
    }
    throw upstreamError('github', `the archive of ${what} is not a complete gzip file`);
  }
}

/** Build a snapshot from an uncompressed GitHub tarball. */
export function snapshotFromTar(
  tar: Uint8Array,
  repoKey: string,
  sha: string,
  options?: SnapshotOptions,
): RepoSnapshot {
  const candidates: Array<{ path: string; data: Uint8Array }> = [];
  for (const entry of readTar(tar)) {
    if (entry.type !== 'file' || !entry.data) continue;
    const path = stripTopLevel(entry.path);
    if (!path || !isSnapshotCandidate(path)) continue;
    candidates.push({ path, data: entry.data });
  }
  candidates.sort((a, b) => snapshotOrder(a.path, b.path));
  const builder = new SnapshotBuilder(resolveLimits(options));
  for (const candidate of candidates) {
    if (!builder.consider(candidate.path, candidate.data.length)) continue;
    builder.add(candidate.path, candidate.data);
  }
  return builder.build(repoKey, sha, sha);
}
