import { checkSecrets, type FileChange } from '@bifrost/engine';
import type { EvidenceDraft } from '@bifrost/shared';
import { logger } from '../../lib/logger';
import { mapLimited } from '../../providers/source/mapLimited';
import type { SourceAccess } from './snapshots';

/**
 * Looks for credentials in the changed files.
 *
 * The models of the repositories do not contain file contents, and a snapshot leaves out exactly
 * the files in which people leave credentials, for example `.env`. So the files are read again.
 */

/** Every file costs a request. From here on one archive replaces most of them. */
const MAX_SINGLE_READS = 100;
/** Files that no snapshot contains, such as certificates and scripts, are still read one by one. */
const MAX_READS_BESIDE_SNAPSHOT = 300;
const PARALLEL_READS = 6;

/** Content that is no text. The scan names them as not searched. */
const BINARY =
  /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|woff2?|ttf|otf|eot|mp[34]|mov|avi|webm|wav|ogg|exe|dll|so|dylib|bin|wasm|class|pyc|sqlite|db)$/i;

export interface SecretScan {
  evidence: EvidenceDraft | null;
  limitations: string[];
}

export async function scanForSecrets(
  { source, ref }: SourceAccess,
  changes: FileChange[],
  headSha: string,
): Promise<SecretScan> {
  const { repoKey } = ref;
  const present = changes.filter((change) => change.status !== 'removed').map((c) => c.path);
  if (present.length === 0) return { evidence: null, limitations: [] };
  const files = await readFiles({ source, ref }, present, headSha);
  const evidence = checkSecrets({ repoKey, files, changes, headSha });
  return {
    evidence,
    limitations: evidence
      ? []
      : [
          `None of the changed files of ${repoKey} could be read as text, so they were not searched for credentials`,
        ],
  };
}

/** A file without an entry could not be read. The check counts and names those. */
async function readFiles(
  { source, ref }: SourceAccess,
  paths: string[],
  headSha: string,
): Promise<Record<string, string>> {
  const texts = paths.filter((path) => !BINARY.test(path));
  const files = new Map<string, string>();
  let missing = texts;
  if (texts.length > MAX_SINGLE_READS) {
    const snapshot = await source.getSnapshot(ref, headSha);
    for (const path of texts) {
      if (Object.hasOwn(snapshot.files, path)) files.set(path, snapshot.files[path]!);
    }
    missing = texts.filter((path) => !files.has(path)).slice(0, MAX_READS_BESIDE_SNAPSHOT);
  }
  await mapLimited(missing, PARALLEL_READS, async (path) => {
    const text = await readText({ source, ref }, headSha, path);
    if (text !== null) files.set(path, text);
  });
  return Object.fromEntries(files);
}

/** One file that cannot be read is reported by the check. It is no reason to lose the analysis. */
async function readText(
  { source, ref }: SourceAccess,
  headSha: string,
  path: string,
): Promise<string | null> {
  const read = () => source.readFile(ref, headSha, path);
  try {
    return await read().catch(read);
  } catch (err) {
    logger.warn({ err, repoKey: ref.repoKey }, 'a changed file could not be read');
    return null;
  }
}
