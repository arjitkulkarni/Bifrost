/**
 * Minimal, allocation-free tar reader for GitHub source tarballs.
 *
 * Why not only nanotar's `parseTar`: GitHub tarballs are produced by `git archive`, which
 * stores paths of 101–255 characters in the ustar `prefix` field, and longer ones in pax
 * extended headers. nanotar ignores the `prefix` field and splits pax records on spaces, so
 * deep monorepo paths would come back truncated or wrong — silently dropping files from the
 * analysis. This reader handles ustar prefix, pax `path`/`size` records and GNU long names,
 * and yields entries lazily so callers can skip content they do not need. Tests still build
 * fixtures with nanotar's `createTar`, which keeps the two implementations honest.
 */
import { upstreamError } from '../../lib/errors';

export interface TarEntry {
  /** Full path as recorded in the archive (POSIX separators, no leading "./"). */
  path: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  size: number;
  /** View into the archive bytes (no copy). Only present for regular files. */
  data?: Uint8Array;
}

const BLOCK = 512;
const decoder = new TextDecoder('utf-8');

function readString(buf: Uint8Array, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return decoder.decode(nul === -1 ? slice : slice.subarray(0, nul));
}

function readOctal(buf: Uint8Array, offset: number, length: number): number {
  // GNU base-256 encoding for very large sizes (high bit set on the first byte).
  if ((buf[offset]! & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < length; i++) value = value * 256 + buf[offset + i]!;
    return value;
  }
  const text = readString(buf, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}

/** Parse pax records: "<len> <key>=<value>\n" where len counts the whole record in bytes. */
export function parsePaxRecords(data: Uint8Array): Record<string, string> {
  const records: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    let space = pos;
    while (space < data.length && data[space] !== 0x20) space++;
    const len = parseInt(decoder.decode(data.subarray(pos, space)), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = decoder.decode(data.subarray(space + 1, pos + len - 1)); // drop trailing \n
    const eq = record.indexOf('=');
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    pos += len;
  }
  return records;
}

function isZeroBlock(buf: Uint8Array, offset: number): boolean {
  for (let i = offset; i < offset + BLOCK; i++) if (buf[i] !== 0) return false;
  return true;
}

/** Files that are missing because an archive is damaged would look like files that do not exist. */
const damaged = () => upstreamError('github', 'the source archive is damaged');

/** Iterate entries of an uncompressed tar archive. Throws when the archive is damaged or cut off. */
export function* readTar(archive: Uint8Array): Generator<TarEntry> {
  let offset = 0;
  let pending: { path?: string; size?: number } = {};
  let globalPax: Record<string, string> = {};

  while (offset + BLOCK <= archive.length) {
    if (isZeroBlock(archive, offset)) break;
    const name = readString(archive, offset, 100);
    let size = readOctal(archive, offset + 124, 12);
    const typeFlag = String.fromCharCode(archive[offset + 156] || 0x30);
    const magic = readString(archive, offset + 257, 6);
    const prefix = magic.startsWith('ustar') ? readString(archive, offset + 345, 155) : '';
    const dataStart = offset + BLOCK;
    if (!Number.isFinite(size) || size < 0) throw damaged();

    const isExtension = typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L';
    if (isExtension && dataStart + size > archive.length) throw damaged();
    if (typeFlag === 'x' || typeFlag === 'g') {
      const records = parsePaxRecords(archive.subarray(dataStart, dataStart + size));
      if (typeFlag === 'g') globalPax = { ...globalPax, ...records };
      else {
        const size = records.size === undefined ? undefined : Number(records.size);
        pending = { path: records.path, size };
      }
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }
    if (typeFlag === 'L') {
      pending = { ...pending, path: readString(archive, dataStart, size) };
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }

    if (pending.size !== undefined && Number.isFinite(pending.size)) size = pending.size;
    let path = pending.path ?? globalPax.path ?? (prefix ? `${prefix}/${name}` : name);
    pending = {};
    path = path
      .replace(/\\/g, '/')
      .replace(/^(\.\/)+/, '')
      .replace(/^\/+/, '');

    const type: TarEntry['type'] =
      typeFlag === '0' || typeFlag === '\0' || typeFlag === '7'
        ? 'file'
        : typeFlag === '5'
          ? 'directory'
          : typeFlag === '2'
            ? 'symlink'
            : 'other';
    const end = dataStart + size;
    if (end > archive.length) throw damaged();
    yield type === 'file'
      ? { path, type, size, data: archive.subarray(dataStart, end) }
      : { path, type, size };
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
}

/** GitHub tarballs wrap everything in "<owner>-<repo>-<sha>/": drop that first segment. */
export function stripTopLevel(path: string): string | null {
  const slash = path.indexOf('/');
  if (slash < 0) return null;
  const rest = path.slice(slash + 1);
  return rest.length ? rest : null;
}
