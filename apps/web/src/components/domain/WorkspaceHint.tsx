import { useAuth } from '@/app/auth';
import { chooseSample } from '@/app/workspaceChoice';
import { useIsLive } from '@/data/hooks';

/**
 * Goes into every "not found" state. An address from the sample workspace leads nowhere in a live
 * one, and the other way round, so this offers to look in the other workspace when there is one.
 */
export function WorkspaceHint() {
  const { me } = useAuth();
  const isLive = useIsLive();
  // Without an account there is only the sample.
  if (!isLive && !me) return null;
  return (
    <p className="mt-4 text-center text-sm text-ink-muted">
      {isLive
        ? 'You are in your own workspace. If the link comes from the sample, '
        : 'You are in the sample workspace. If the link comes from your own, '}
      <button
        type="button"
        onClick={() => chooseSample(isLive)}
        className="font-medium text-accent-fg underline underline-offset-4"
      >
        look there
      </button>
      .
    </p>
  );
}
