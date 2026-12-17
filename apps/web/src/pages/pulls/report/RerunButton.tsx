import { RotateCw } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { useSharedRun } from './ReportActions';
import { useRun } from './useRun';

/**
 * Reads the branch again and checks its newest commit, which can be the same one. Offer it to
 * developers and higher only. On the page of the report it belongs to the run shown there.
 */
export function RerunButton({
  report,
  ...props
}: { report: PullRequestReport } & Pick<ButtonProps, 'variant' | 'size'>) {
  const shared = useSharedRun();
  const own = useRun(report, false);
  const { start, isStarting } = shared ?? own;
  const { progress, risk, evidence, pullRequest } = report;
  const isRunning = progress !== null && !progress.stalled;
  const isFirst = !risk && evidence.length === 0 && pullRequest.pipelineState !== 'failed';
  return (
    <Button
      {...props}
      icon={<RotateCw aria-hidden />}
      loading={isStarting || isRunning}
      onClick={start}
    >
      {isRunning ? 'Checks running' : isFirst && !progress ? 'Run the checks' : 'Run checks again'}
    </Button>
  );
}
