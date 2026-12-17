import { ArrowUpRight } from 'lucide-react';
import type { EvidenceRecordDTO } from '@bifrost/shared';
import { Code } from '@/components/ui';
import { useIsLive } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { shortSha } from '@/lib/format';
import { compareUrl } from './codeUrls';
import { Section } from './parts';

/** How somebody can get the same result without this product, starting from a terminal. */
export function Reproduce({
  record,
  report,
}: {
  record: EvidenceRecordDTO;
  report: PullRequestReport;
}) {
  const live = useIsLive();
  const { reproduce, source, executor } = record;
  if (!reproduce) return null;
  const { command } = reproduce;
  // The commits of the sample exist in no repository, so nobody could check them out.
  const commands = !live
    ? [command]
    : command && executor === 'runner'
      ? [`git checkout ${record.headSha}`, installFor(command), command]
      : [command ?? differenceOf(record, report)];
  const steps = commands.filter((step) => typeof step === 'string');
  const compare =
    source?.baseSha && compareUrl(report, source.baseSha, source.headSha ?? record.headSha);

  return (
    <Section title="Check it yourself">
      <p className="max-w-[68ch] text-sm text-ink-4 [overflow-wrap:anywhere]">
        {reproduce.description}
      </p>
      {steps.length > 0 && (
        <Code block copy={steps.length > 1 ? 'commands' : 'command'} className="mt-2">
          {steps.join('\n')}
        </Code>
      )}
      {compare && (
        <a
          href={compare}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-accent-fg underline-offset-4 hover:underline"
        >
          Compare the two commits on GitHub
          <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      )}
    </Section>
  );
}

/** A clean checkout has no packages yet, and the command says which tool installs them. */
const installFor = (command: string) => {
  const [, tool] = /^(npm|pnpm|yarn|bun)\b/.exec(command) ?? [];
  return tool ? `${tool} install` : null;
};

/** What was read is the difference between two commits, which git can show to anybody. */
function differenceOf({ source, category }: EvidenceRecordDTO, report: PullRequestReport) {
  if (!source?.baseSha || !source.headSha || source.repoKey !== report.pullRequest.repoFullName)
    return null;
  const commits = `${shortSha(source.baseSha)} ${shortSha(source.headSha)}`;
  if (source.file) return `git diff ${commits} -- ${quoted(source.file)}`;
  return category === 'impact' ? `git diff --stat ${commits}` : null;
}

/** File names come from the repository: without quotes a space or a "$(" would change the command. */
const quoted = (file: string) =>
  /^[\w./@+-]+$/.test(file) ? file : `'${file.replaceAll("'", `'\\''`)}'`;
