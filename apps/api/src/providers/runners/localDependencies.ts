import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  stat,
  symlink,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

/**
 * Gives a temporary checkout the packages that are installed for the repository, without network.
 *
 * One link to the node_modules folder that Node.js finds would be shorter, but the checks would then
 * work on the original: `npm ci` would empty it, tools would leave their caches in it, and the
 * packages of a workspace would come from the working copy instead of the commit. Therefore
 * node_modules is a real folder here, and only the packages inside it are links.
 */

export interface Place {
  /** Real path of the repository, for which the packages were installed. */
  repository: string;
  /** Temporary folder with the files of the commit. */
  checkout: string;
}

const MAX_LISTED = 5;
const PACKAGE_NAME = /^(?:@[\w.~-]{1,100}\/)?[\w~-][\w.~-]{0,200}$/;

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );
const isFolder = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );

/**
 * Links the packages for every folder of the commit that has a package.json (`manifests`, paths
 * relative to the root). Returns the folders of packages that belong to the repository itself.
 */
export async function linkInstalledPackages(place: Place, manifests: string[]): Promise<string[]> {
  const own = new Set<string>();
  await mirror(await installedFor(place.repository), place.checkout, place, own);
  for (const folder of manifests.map((file) => dirname(file)).filter((dir) => dir !== '.')) {
    const installed = join(place.repository, folder, 'node_modules');
    if (await isFolder(installed)) {
      await mirror([installed], join(place.checkout, folder), place, own);
    }
  }
  return [...own];
}

/** The folders in which Node.js looks for the packages of `dir`, nearest first. */
async function installedFor(dir: string): Promise<string[]> {
  const folders: string[] = [];
  for (let at = dir; ; at = dirname(at)) {
    const folder = join(at, 'node_modules');
    if (await isFolder(folder)) folders.push(folder);
    if (dirname(at) === at) return folders;
  }
}

/** Several sources become one folder. The nearest package of a name hides the others, as usual. */
async function mirror(sources: string[], dir: string, place: Place, own: Set<string>) {
  const target = join(dir, 'node_modules');
  // Some repositories contain their packages. Then the commit says what is in them.
  if (sources.length === 0 || (await exists(target))) return;
  await mkdir(join(target, '.bin'), { recursive: true });
  for (const source of sources) {
    for (const name of await packagesIn(source)) {
      const link = join(target, name);
      if (await exists(link)) continue;
      // A link that leads nowhere belongs to a package that has been removed.
      const original = await realpath(join(source, name)).catch(() => null);
      if (!original || !(await isFolder(original))) continue;
      const inRepository = ownFolder(original, place);
      if (inRepository !== null && !(await isFolder(join(place.checkout, inRepository)))) continue;
      if (inRepository !== null) own.add(inRepository);
      await mkdir(dirname(link), { recursive: true });
      // Junctions need no special rights on Windows. Other systems ignore the type.
      await symlink(
        inRepository === null ? original : join(place.checkout, inRepository),
        link,
        'junction',
      );
    }
    await copyPrograms(join(source, '.bin'), join(target, '.bin'));
  }
}

/** Names that start with a dot are caches and notes of package managers, not packages. */
async function packagesIn(folder: string): Promise<string[]> {
  const names = (await readdir(folder)).filter((name) => !name.startsWith('.'));
  const scoped = names
    .filter((name) => name.startsWith('@'))
    .map(async (scope) => (await readdir(join(folder, scope))).map((name) => `${scope}/${name}`));
  return [...names.filter((name) => !name.startsWith('@')), ...(await Promise.all(scoped)).flat()];
}

/**
 * Packages of a workspace are links into the repository. The path of such a folder is returned, so
 * that the link can lead to the same folder of the commit. Null for everything else.
 */
function ownFolder(original: string, { repository }: Place): string | null {
  const path = relative(repository, original);
  const isOutside = path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path);
  return isOutside || path.split(sep).includes('node_modules') ? null : path;
}

/** Small files that start a program of a package by its relative path, so copies work as well. */
async function copyPrograms(from: string, to: string): Promise<void> {
  for (const name of await readdir(from).catch(() => [])) {
    const [file, copy] = [join(from, name), join(to, name)];
    if (await exists(copy)) continue;
    const info = await lstat(file);
    if (info.isSymbolicLink()) await symlink(await readlink(file), copy);
    else if (info.isFile()) await copyFile(file, copy);
  }
}

/**
 * Compares what the commit asks for with what is installed. Without this, a pull request that adds
 * or updates a package would get a failed check, or a passed one for another version of the package.
 * Returns what to tell people, or null when everything fits.
 */
export async function findMismatch(checkout: string, own: string[]): Promise<string | null> {
  const lock = (await readJson(join(checkout, 'package-lock.json'))) as Lockfile | null;
  const differences = new Set<string>();
  for (const folder of new Set(['', ...own])) {
    const manifest = (await readJson(join(checkout, folder, 'package.json'))) as Manifest | null;
    const names = Object.keys({ ...manifest?.dependencies, ...manifest?.devDependencies });
    for (const name of names.filter((text) => PACKAGE_NAME.test(text))) {
      const installed = await installedVersion(checkout, folder, name);
      const locked = lockedVersion(lock, folder, name);
      if (installed === null) differences.add(`${name} is not installed`);
      else if (locked && installed !== locked) {
        differences.add(`${name} is ${installed} instead of ${locked}`);
      }
    }
  }
  if (differences.size === 0) return null;
  const listed = [...differences].slice(0, MAX_LISTED).join(', ');
  const more = differences.size > MAX_LISTED ? ` and ${differences.size - MAX_LISTED} more` : '';
  return `The installed packages do not match this commit: ${listed}${more}. Check out the branch in the working copy, install its dependencies there and start the checks again.`;
}

interface Manifest {
  version?: unknown;
  dependencies?: object;
  devDependencies?: object;
}
interface Lockfile {
  packages?: Record<string, { version?: unknown } | undefined>;
}

const versionText = (value: unknown): string =>
  typeof value === 'string' && /^[\w.+-]{1,100}$/.test(value) ? value : '';

/** Null when there is no such package; an empty text when it does not say its version. */
async function installedVersion(
  checkout: string,
  folder: string,
  name: string,
): Promise<string | null> {
  for (let dir = folder; ; dir = dirname(dir)) {
    const place = join(checkout, dir, 'node_modules', name);
    if (await isFolder(place)) {
      return versionText(
        ((await readJson(join(place, 'package.json'))) as Manifest | null)?.version,
      );
    }
    if (dir === '' || dir === '.') return null;
  }
}

/** npm writes down the exact version of every package. Links to own packages have none. */
function lockedVersion(lock: Lockfile | null, folder: string, name: string): string {
  const nested = `${folder.split(sep).join('/')}/node_modules/${name}`;
  const entry = lock?.packages?.[nested] ?? lock?.packages?.[`node_modules/${name}`];
  return versionText(entry?.version);
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}
