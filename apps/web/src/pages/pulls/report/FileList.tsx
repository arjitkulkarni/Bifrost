import type { ChangedFileDTO } from '@bifrost/shared';

const STATUS_WORD: Record<ChangedFileDTO['status'], string> = {
  added: 'Added',
  modified: 'Changed',
  removed: 'Removed',
  renamed: 'Renamed',
};

/** Changed files with their line counts. */
export function FileList({ files }: { files: readonly ChangedFileDTO[] }) {
  return (
    <ul className="divide-y divide-line text-[0.8125rem]">
      {files.map((file) => (
        <li
          key={`${file.repoKey}:${file.path}`}
          className="flex items-baseline gap-3 px-4 sm:px-5 py-2.5"
        >
          <span className="min-w-0 flex-1 font-mono break-all text-ink-2">
            {file.path}
            {file.previousPath && (
              <span className="block text-ink-muted">was {file.previousPath}</span>
            )}
          </span>
          <span className="text-ink-muted">{STATUS_WORD[file.status]}</span>
          <span className="nums w-20 text-right font-mono whitespace-nowrap">
            <span className="text-success-fg">+{file.additions}</span>{' '}
            <span className="text-danger-fg">−{file.deletions}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
