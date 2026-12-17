import type { EvidenceDraft, EvidenceStatus, Executor, Severity } from '@bifrost/shared';
import type {
  ContractDetails,
  EnvironmentDetails,
  ImpactDetails,
  MigrationDetails,
  PreviewDetails,
  RunnerDetails,
  SecurityDetails,
} from '../types';

/**
 * Evidence factories. One per category, so every record in the sample workspace has the details
 * a real check of that kind would report, and the pages can rely on their shape.
 *
 * `about` lists the graph nodes the evidence speaks for. It has to include the component ids:
 * that is how the risk model knows which affected components were validated.
 */

interface Common {
  repoKey: string;
  about: string[];
  status: EvidenceStatus;
  severity?: Severity;
  required?: boolean;
  title: string;
  summary: string;
  durationMs?: number;
  file?: string;
  line?: number;
}

const ran = (status: EvidenceStatus) =>
  status === 'passed' || status === 'failed' || status === 'warning';

function draft(
  common: Common,
  rest: Pick<EvidenceDraft, 'key' | 'category' | 'checkName' | 'executor' | 'reproduce'> & {
    details: object;
  },
): EvidenceDraft {
  return {
    key: rest.key,
    category: rest.category,
    checkName: rest.checkName,
    status: common.status,
    severity:
      common.severity ??
      (common.status === 'failed' ? 'high' : common.status === 'warning' ? 'medium' : 'info'),
    required: common.required ?? true,
    title: common.title,
    summary: common.summary,
    executor: rest.executor,
    source: {
      repoKey: common.repoKey,
      ...(common.file ? { file: common.file } : {}),
      ...(common.line ? { line: common.line } : {}),
    },
    details: { ...rest.details },
    relatedNodeIds: common.about,
    reproduce: rest.reproduce,
    ...(ran(common.status) && common.durationMs !== undefined
      ? { durationMs: common.durationMs }
      : {}),
  };
}

const repoName = (repoKey: string) => repoKey.split('/').pop() ?? repoKey;

export function contractCheck(
  input: Common & {
    contract: Partial<ContractDetails> & Pick<ContractDetails, 'endpoint' | 'producer'>;
  },
): EvidenceDraft {
  const consumer = input.contract.consumers?.[0];
  const { contract, ...common } = input;
  const details: ContractDetails = {
    before: 'unknown',
    after: 'unknown',
    removedFields: [],
    addedFields: [],
    typeChanges: [],
    possibleRenames: [],
    consumers: [],
    ...contract,
  };
  return draft(common, {
    key: `contract:${contract.endpoint}:${consumer ? `${consumer.repoKey}/${consumer.file}` : repoName(contract.producer.repoKey)}`,
    category: 'api_contract',
    checkName: 'Response contract',
    executor: 'static',
    details,
    reproduce: {
      description: consumer
        ? `Compare ${contract.producer.file}:${contract.producer.line} with ${consumer.file}:${consumer.line} in ${consumer.repoKey}.`
        : `Compare the response type in ${contract.producer.file} on the base and head commits.`,
    },
  });
}

type RunnerKind = 'tests' | 'typecheck' | 'build' | 'integration';
const RUNNER_NAMES: Record<RunnerKind, string> = {
  tests: 'Unit tests',
  typecheck: 'Type check',
  build: 'Production build',
  integration: 'Integration tests',
};

export function runnerCheck(
  kind: RunnerKind,
  input: Common & { run: RunnerDetails },
): EvidenceDraft {
  const { run, ...common } = input;
  return draft(common, {
    key: `runner:${input.repoKey}:${kind}`,
    category: kind,
    checkName: RUNNER_NAMES[kind],
    executor: 'runner',
    details: run,
    reproduce: {
      command: run.command,
      description: `Run it in a clean checkout of ${input.repoKey}.`,
    },
  });
}

export function migrationCheck(input: Common & { migration: MigrationDetails }): EvidenceDraft {
  const { migration, ...common } = input;
  return draft(
    { file: migration.file, line: migration.operations[0]?.line, ...common },
    {
      key: `migration:${input.repoKey}:${migration.file}`,
      category: 'database_migration',
      checkName: 'Migration up and down',
      executor: 'runner',
      details: migration,
      reproduce: {
        command: 'npm run migrate:check',
        description: 'Runs up, then down, against fixture documents and compares the result.',
      },
    },
  );
}

export function environmentCheck(
  input: Common & { environment: EnvironmentDetails },
): EvidenceDraft {
  const { environment, ...common } = input;
  return draft(common, {
    key: `environment:${input.repoKey}`,
    category: 'environment',
    checkName: 'Environment variables',
    executor: 'static',
    details: environment,
    reproduce: {
      description:
        'Compares the variable names the code reads with the names each environment defines. Values are never read.',
    },
  });
}

export function previewCheck(input: Common & { preview: PreviewDetails }): EvidenceDraft {
  const { preview, ...common } = input;
  return draft(common, {
    key: `preview:${input.repoKey}`,
    category: 'preview',
    checkName: 'Preview smoke test',
    executor: 'preview',
    details: preview,
    reproduce: {
      description: `Request ${preview.routes.map((r) => r.path).join(', ') || '/'} on the preview deployment.`,
    },
  });
}

export function securityCheck(
  input: Common & { security: SecurityDetails; executor?: Executor },
): EvidenceDraft {
  const { security, executor, ...common } = input;
  return draft(common, {
    key: `security:${input.repoKey}`,
    category: 'security',
    checkName: 'Security rules',
    executor: executor ?? 'static',
    details: security,
    reproduce: {
      description:
        'Runs the rule set over the changed files: secrets, missing authentication, personal data in logs.',
    },
  });
}

export function impactCheck(input: Common & { impact: ImpactDetails }): EvidenceDraft {
  const { impact, ...common } = input;
  return draft(common, {
    key: `impact:${input.repoKey}`,
    category: 'impact',
    checkName: 'Impact analysis',
    executor: 'static',
    details: impact,
    reproduce: {
      description:
        'Rebuild the dependency graph at the head commit and walk it from the changed files.',
    },
  });
}
