import {
  MISSING_STATUSES,
  type EvidenceDraft,
  type EvidenceStatus,
  type PlannedCheck,
  type RunnerEvidenceDetails,
  type RunnerResults,
  type Severity,
} from '@bifrost/shared';
import { dataText } from '../ai/safeText';
import { sentence } from './failures';
import { logText } from './logText';

/**
 * Turns the answer of a runner into evidence.
 *
 * The answer was written by a program that ran next to the code of the pull request, so it can
 * claim anything. It is believed where that makes the result worse. A pass has to fit the exit
 * code and the test counts; what was asked, under which name and with which command comes from the
 * plan and never from the answer.
 */

export type CheckResult = RunnerResults['checks'][number];
type TestCounts = NonNullable<CheckResult['tests']>;

const MAX_FAILURES = 50;
const MAX_NAME = 500;
const MAX_MESSAGE = 2_000;
const MAX_SUMMARY = 1_000;

const COUNTS_TESTS: ReadonlySet<PlannedCheck['runnerKind']> = new Set([
  'unit_tests',
  'integration_tests',
]);

const severityOf = (check: PlannedCheck, status: EvidenceStatus): Severity => {
  if (status === 'failed') return check.runnerKind === 'migration_up_down' ? 'critical' : 'high';
  if (status === 'warning') return 'medium';
  if (MISSING_STATUSES.has(status)) return check.required ? 'high' : 'low';
  return 'info';
};

/** Everything the runner executes for a check, written as one line. */
export function commandOf({ command = '', downCommand }: PlannedCheck): string {
  if (!downCommand || downCommand.trim() === command.trim()) return command;
  return [command, downCommand, command].join(' && ');
}

const evidenceOf = (
  check: PlannedCheck,
  headSha: string,
  result: Pick<EvidenceDraft, 'status' | 'title' | 'summary'> & {
    details: Omit<RunnerEvidenceDetails, 'command'>;
  },
): EvidenceDraft => {
  const command = commandOf(check);
  const { details, ...shown } = result;
  return {
    ...shown,
    key: check.checkId,
    category: check.category,
    checkName: check.name,
    severity: severityOf(check, result.status),
    required: check.required,
    executor: 'runner',
    source: { repoKey: check.repoKey, headSha },
    details: { command, ...details },
    relatedNodeIds: check.targetNodeIds,
    reproduce: { command, description: `Run it in a clean checkout of ${check.repoKey}.` },
  };
};

/** A check nobody has a result for. The reason tells what would have to change. */
export const missingEvidence = (
  check: PlannedCheck,
  headSha: string,
  reason: string,
): EvidenceDraft =>
  evidenceOf(check, headSha, {
    status: 'not_run',
    title: `${check.name}: no result`,
    summary: sentence(reason),
    details: { exitCode: null },
  });

export function resultEvidence(
  check: PlannedCheck,
  headSha: string,
  result: CheckResult,
  runUrl: string | null,
): EvidenceDraft {
  if (result.kind !== check.runnerKind) {
    return missingEvidence(
      check,
      headSha,
      `The runner answered with the result of another kind of check (${result.kind})`,
    );
  }
  const { status, because } = judge(check, result);
  // Numbers that contradict each other say nothing, so they are not shown either.
  const tests = result.tests && addsUp(result.tests) ? result.tests : undefined;
  const failures = result.tests?.failures ?? [];
  const listed = failures.slice(0, MAX_FAILURES);
  const failed = Math.max(tests?.failed ?? 0, failures.length);
  const log = logText(result.logExcerpt ?? '');
  const summary = [
    because,
    sentence(dataText(result.summary, MAX_SUMMARY)),
    listed.length < failed && listed.length > 0
      ? `${listed.length} of ${failed} failures are listed.`
      : '',
  ];
  return {
    ...evidenceOf(check, headSha, {
      status,
      title: titleOf(check, status, tests),
      summary: summary.filter((part) => part && part !== '.').join(' '),
      details: {
        exitCode: result.exitCode ?? null,
        ...(tests
          ? {
              total: tests.total,
              passed: tests.passed,
              failed: tests.failed,
              skipped: tests.skipped,
            }
          : {}),
        ...(listed.length > 0 ? { failures: listed.map(toFailure) } : {}),
        ...(log ? { logExcerpt: log } : {}),
      },
    }),
    ...timesOf(result),
    ...(runUrl ? { runUrl } : {}),
  };
}

const addsUp = ({ total, passed, failed, skipped }: TestCounts): boolean =>
  total === passed + failed + skipped;

function judge(
  check: PlannedCheck,
  { status, exitCode = null, tests }: CheckResult,
): { status: EvidenceStatus; because?: string } {
  if (status === 'skipped' && check.required) {
    return {
      status: 'not_run',
      because: 'The runner skipped this check, although it is required.',
    };
  }
  if (status !== 'passed' && status !== 'warning') return { status };

  if (exitCode === null) {
    return {
      status: 'unknown',
      because: 'The runner did not say how the command ended, so a pass is not proven.',
    };
  }
  if (exitCode !== 0) {
    return {
      status: 'failed',
      because: `The command ended with exit code ${exitCode}, although the runner did not report a failure.`,
    };
  }
  if (!tests) return { status };
  if (tests.failed > 0 || tests.failures.length > 0) {
    return { status: 'failed', because: 'Tests failed, although the runner reported no failure.' };
  }
  if (!addsUp(tests)) {
    return {
      status: 'unknown',
      because: 'The test counts of the runner contradict each other, so a pass is not proven.',
    };
  }
  if (!COUNTS_TESTS.has(check.runnerKind)) return { status };
  if (tests.total === 0) {
    return { status: 'not_run', because: 'The command succeeded but ran no tests.' };
  }
  if (tests.passed === 0) {
    return { status: 'not_run', because: 'Every test was skipped, so nothing was tested.' };
  }
  return { status };
}

function titleOf(check: PlannedCheck, status: EvidenceStatus, tests?: TestCounts): string {
  const { name } = check;
  switch (status) {
    case 'passed':
      return tests ? `${name}: ${tests.passed} of ${tests.total} passed` : `${name}: passed`;
    case 'failed':
      return tests?.failed
        ? `${name}: ${tests.failed} of ${tests.total} failed`
        : `${name}: failed`;
    case 'warning':
      return `${name}: passed with a warning`;
    case 'skipped':
      return `${name}: skipped`;
    case 'unknown':
      return `${name}: no clear result`;
    case 'not_run':
      return `${name}: no result`;
  }
}

const toFailure = ({ file, name, message }: TestCounts['failures'][number]) => ({
  file: dataText(file ?? '', MAX_NAME),
  name: dataText(name, MAX_NAME) || 'Unnamed test',
  message: dataText(message, MAX_MESSAGE),
});

function timesOf({ startedAt, finishedAt, durationMs }: CheckResult) {
  const time = (text: string | undefined) => {
    const at = text ? Date.parse(text) : NaN;
    return Number.isNaN(at) ? undefined : new Date(at).toISOString();
  };
  const [started, finished] = [time(startedAt), time(finishedAt)];
  return {
    ...(started ? { startedAt: started } : {}),
    ...(finished ? { finishedAt: finished } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}
