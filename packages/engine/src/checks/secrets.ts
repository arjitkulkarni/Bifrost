import {
  nodeId,
  type EvidenceDraft,
  type EvidenceSource,
  type SecurityEvidenceDetails,
} from '@bifrost/shared';
import type { FileChange } from '../types';
import { toPosix } from '../util/paths';
import {
  changesForRepo,
  compareText,
  listText,
  MAX_DETAIL_ITEMS,
  plural,
  sortedUnique,
} from './common';
import { placeOf } from './secretSamples';
import { findSecrets, HIDDEN, hideSecrets, type SecretHit } from './secretScan';

/**
 * Secret scan: does a changed file hold a credential in plain text?
 *
 * The whole file is searched and not only the changed lines: a credential that is still there has
 * to be revoked as well. Evidence names the place and the kind. The value itself must not leave
 * this check, because evidence is stored, shown to people and sent to a language model.
 */

export interface SecretsCheckInput {
  repoKey: string;
  /** Changed files at the head commit, by path. Null or no entry: the file could not be read. */
  files: Readonly<Record<string, string | null | undefined>>;
  changes: FileChange[];
  headSha: string;
}

type Finding = SecurityEvidenceDetails['findings'][number] & { label: string };

/** Far more than any file people write, but a generated file must not stop the analysis. */
const MAX_FILE_LENGTH = 5_000_000;
const MAX_TOTAL_LENGTH = 20_000_000;

const SCRIPT = /\.[cm]?[jt]sx?$/i;

interface Scan {
  scannedFiles: number;
  findings: Finding[];
  /** Places of values that could be credentials but are marked as test data, public or local. */
  excused: string[];
  /** Changed files without readable content. */
  unread: string[];
  /** Files of which only the beginning was searched, and files that were left out. */
  shortened: string[];
  leftOut: string[];
}

export function checkSecrets(input: SecretsCheckInput): EvidenceDraft | null {
  const scan = scanFiles(input);
  if (scan.scannedFiles === 0) return null;
  return scan.findings.length > 0 ? failedEvidence(scan, input) : passedEvidence(scan, input);
}

function scanFiles({ repoKey, files, changes }: SecretsCheckInput): Scan {
  const contents = new Map(Object.entries(files).map(([path, text]) => [toPosix(path), text]));
  const present = changesForRepo(changes, repoKey).filter((c) => c.status !== 'removed');
  const readable: Array<{ path: string; text: string }> = [];
  const scan: Scan = {
    scannedFiles: 0,
    findings: [],
    excused: [],
    unread: [],
    shortened: [],
    leftOut: [],
  };
  for (const path of new Set(present.map((c) => c.path))) {
    const text = contents.get(path);
    if (typeof text === 'string') readable.push({ path, text });
    else scan.unread.push(hideSecrets(path));
  }

  // Small files first: if the limit is reached, a generated file is left out and not the code.
  readable.sort((a, b) => a.text.length - b.text.length || compareText(a.path, b.path));
  let total = 0;
  for (const { path, text } of readable) {
    const length = Math.min(text.length, MAX_FILE_LENGTH);
    if (total + length > MAX_TOTAL_LENGTH) {
      scan.leftOut.push(hideSecrets(path));
      continue;
    }
    total += length;
    scan.scannedFiles += 1;
    if (text.length > MAX_FILE_LENGTH) scan.shortened.push(hideSecrets(path));
    scanFile(path, text.slice(0, MAX_FILE_LENGTH), scan);
  }
  scan.findings.sort(
    (a, b) => compareText(a.file, b.file) || a.line - b.line || compareText(a.rule, b.rule),
  );
  for (const list of [scan.excused, scan.unread, scan.shortened, scan.leftOut]) {
    list.sort(compareText);
  }
  return scan;
}

function scanFile(path: string, content: string, scan: Scan): void {
  // PowerShell writes UTF-16 by default. Read as UTF-8, that is the text with a NUL after each sign.
  const text = content.includes('\0') ? content.replaceAll('\0', '') : content;
  const file = hideSecrets(path);
  const seen = new Set<string>();
  const add = (hit: SecretHit, line: number, where: string): void => {
    if (hit.verdict === 'placeholder') return;
    if (hit.verdict === 'excused') {
      scan.excused.push(`${file}:${line}`);
      return;
    }
    const id = `${line} ${hit.rule}`;
    if (seen.has(id)) return;
    seen.add(id);
    const { rule, label } = hit;
    scan.findings.push({ file, line, rule, message: `${capitalized(label)} ${where}.`, label });
  };

  for (const hit of findSecrets(path, path)) add(hit, 1, 'in the name of the file');
  let line = 1;
  let lineEnd = text.indexOf('\n');
  for (const hit of findSecrets(text, path)) {
    while (lineEnd !== -1 && lineEnd < hit.start) {
      line += 1;
      lineEnd = text.indexOf('\n', lineEnd + 1);
    }
    add(hit, line, 'in plain text');
  }
}

function failedEvidence(scan: Scan, input: SecretsCheckInput): EvidenceDraft {
  const { repoKey, headSha } = input;
  const { findings } = scan;
  const first = findings[0]!;
  const files = sortedUnique(findings.map((f) => f.file));
  const isOne = findings.length === 1;
  const places = findings.map((f) => `${f.label} at ${f.file}:${f.line}`);
  const mayBeTestData = files.some((f) => placeOf(f).isTest || placeOf(f).isExample);

  return {
    ...commonParts(scan, input, { repoKey, file: first.file, line: first.line, headSha }),
    status: 'failed',
    severity: 'critical',
    title: isOne
      ? `${capitalized(first.label)} in ${first.file}`
      : `${plural(findings.length, 'credential')} in ${plural(files.length, 'changed file')}`,
    summary: sentences(
      `Found in plain text: ${listText(places)}. ${isOne ? 'The value is' : 'The values are'} neither shown nor stored here.`,
      isOne
        ? 'Revoke it first, because it stays in the Git history. Then read the new one from the environment.'
        : 'Revoke them first, because they stay in the Git history. Then read the new ones from the environment.',
      'Changed files are searched as a whole, so a credential can be older than this pull request.',
      mayBeTestData &&
        'If a value is only test data, use one that is visibly made up, or say so in its name, for example fakeToken.',
      findings.length > MAX_DETAIL_ITEMS &&
        `The details list the first ${MAX_DETAIL_ITEMS} of ${findings.length} findings.`,
      ...coverageSentences(scan),
    ),
    relatedNodeIds: sortedUnique([
      nodeId.repository(repoKey),
      // A masked name is no file of the graph.
      ...files
        .filter((f) => SCRIPT.test(f) && !f.includes(HIDDEN))
        .map((f) => nodeId.module(repoKey, f)),
    ]),
    reproduce: {
      description: `Open ${first.file} at commit ${headSha.slice(0, 7)} and look at line ${first.line}.`,
    },
  };
}

function passedEvidence(scan: Scan, input: SecretsCheckInput): EvidenceDraft {
  const { repoKey, headSha } = input;
  return {
    ...commonParts(scan, input, { repoKey, headSha }),
    status: 'passed',
    severity: 'info',
    title: 'No credentials found in the changed files',
    summary: sentences(
      `${plural(scan.scannedFiles, 'changed file')} ${scan.scannedFiles === 1 ? 'was' : 'were'} searched for credentials of a known format: access tokens, API keys, private keys, signed web tokens and connection strings with a password. None was found. A password or key without such a format is not recognised.`,
      ...coverageSentences(scan),
    ),
    // The scan says nothing about whether the code works, so it must not count for a component.
    relatedNodeIds: [nodeId.repository(repoKey)],
    reproduce: {
      description: `Search the changed files at commit ${headSha.slice(0, 7)} for access tokens, private keys and passwords in addresses.`,
    },
  };
}

function commonParts(scan: Scan, { repoKey }: SecretsCheckInput, source: EvidenceSource) {
  const details: SecurityEvidenceDetails = {
    scannedFiles: scan.scannedFiles,
    findings: scan.findings
      .slice(0, MAX_DETAIL_ITEMS)
      .map(({ file, line, rule, message }) => ({ file, line, rule, message })),
  };
  return {
    key: `secrets:${repoKey}`,
    category: 'security',
    checkName: 'Secret scan',
    required: true,
    executor: 'static',
    source,
    details: { ...details },
  } as const;
}

/** What was not searched or not counted. Without this, a pass would claim more than was done. */
function coverageSentences({ excused, unread, shortened, leftOut }: Scan): string[] {
  const said: string[] = [];
  if (excused.length > 0) {
    const places = listText(sortedUnique(excused));
    said.push(
      excused.length === 1
        ? `One value looks like a credential, but its name or place says that it is test data, public or local, so it was not counted: ${places}.`
        : `${excused.length} values look like credentials, but their names or places say that they are test data, public or local, so they were not counted: ${places}.`,
    );
  }
  if (unread.length > 0) {
    const was = unread.length === 1 ? 'was' : 'were';
    said.push(
      `${plural(unread.length, 'changed file')} could not be read as text and ${was} not searched: ${listText(unread)}.`,
    );
  }
  const million = (length: number) => `${length / 1_000_000} million characters`;
  if (shortened.length > 0) {
    said.push(
      `Only the first ${million(MAX_FILE_LENGTH)} of ${listText(shortened)} were searched.`,
    );
  }
  if (leftOut.length > 0) {
    said.push(
      `${plural(leftOut.length, 'large file')} ${leftOut.length === 1 ? 'was' : 'were'} not searched, because one check reads at most ${million(MAX_TOTAL_LENGTH)}: ${listText(leftOut)}.`,
    );
  }
  return said;
}

const capitalized = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

const sentences = (...parts: Array<string | false>): string => parts.filter(Boolean).join(' ');
