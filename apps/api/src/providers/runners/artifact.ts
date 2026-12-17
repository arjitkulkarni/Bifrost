import { inflateRawSync } from 'node:zlib';
import { unzipSync, type UnzipFileInfo } from 'fflate';
import { MAX_RESULTS_BYTES, UnusableResults } from './results';

/**
 * Takes the results file out of the archive that GitHub keeps for a workflow run.
 *
 * The archive was made by a job in which code of a pull request ran, so it may be hostile. It has to
 * be exactly what the workflow uploads: one entry with the one name we know. Everything else is
 * refused as a whole, because picking the good parts out of a strange archive helps nobody.
 */

export const RESULTS_ARTIFACT = 'bifrost-results';
const RESULTS_FILE = 'bifrost-results.json';

const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024;
/** Repeated test failures compress well, so the ratio only counts for content that is large. */
const MAX_RATIO = 200;
const LARGE_CONTENT_BYTES = 1024 * 1024;

const LOCAL_HEADER = 0x04034b50;
const LOCAL_HEADER_BYTES = 30;
const STORED = 0;
const DEFLATED = 8;

export function readResultsArchive(archive: Uint8Array): string {
  const refuse = (reason: string) =>
    new UnusableResults(`The artifact ${RESULTS_ARTIFACT} was not used, because ${reason}.`);

  if (archive.byteLength > MAX_ARCHIVE_BYTES) throw refuse('it is far larger than results can be');
  const entry = onlyEntry(archive, refuse);
  if (entry.name !== RESULTS_FILE) throw refuse(`it does not contain ${RESULTS_FILE}`);
  if (entry.originalSize > MAX_RESULTS_BYTES) throw refuse('its content is too large');

  const packed = packedContent(archive, entry);
  if (!packed) throw refuse('it is damaged');
  const content = unpack(packed, entry.compression);
  // The size in the header is a claim. Only now it is known whether it was true.
  if (!content || content.byteLength !== entry.originalSize) throw refuse('it is damaged');
  if (
    content.byteLength > LARGE_CONTENT_BYTES &&
    content.byteLength > packed.byteLength * MAX_RATIO
  ) {
    throw refuse('it unpacks to far more than its size');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    throw refuse('its content is not text');
  }
}

/** Reads the directory of the archive without unpacking anything. */
function onlyEntry(archive: Uint8Array, refuse: (reason: string) => Error): UnzipFileInfo {
  const entries: UnzipFileInfo[] = [];
  try {
    unzipSync(archive, {
      filter: (entry) => {
        // An archive of two megabytes can list tens of thousands of entries.
        if (entries.push(entry) > 1) throw new Error('more than one entry');
        return false;
      },
    });
  } catch {
    if (entries.length < 2) throw refuse('it is not a valid archive');
  }
  const [entry, ...others] = entries;
  if (!entry || others.length > 0) throw refuse('it does not contain exactly one file');
  return entry;
}

/** The only entry starts at the beginning of the archive: a fixed header, its name, extra fields. */
function packedContent(archive: Uint8Array, entry: UnzipFileInfo): Uint8Array | null {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  if (view.getUint32(0, true) !== LOCAL_HEADER) return null;
  const start = LOCAL_HEADER_BYTES + view.getUint16(26, true) + view.getUint16(28, true);
  const end = start + entry.size;
  return end <= archive.byteLength ? archive.subarray(start, end) : null;
}

/**
 * fflate trusts the size in the header. An archive that lies about it costs no memory there, but
 * keeps the process busy for seconds. zlib stops as soon as there is more than the limit.
 */
function unpack(packed: Uint8Array, compression: number): Uint8Array | null {
  if (compression === STORED) return packed;
  if (compression !== DEFLATED) return null;
  try {
    return inflateRawSync(packed, { maxOutputLength: MAX_RESULTS_BYTES });
  } catch {
    return null;
  }
}
