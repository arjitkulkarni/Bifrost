import type {
  AiAnalysisResponseDTO,
  AnalysisCandidateDTO,
  AnalyticsOverviewDTO,
  ApiKeyDTO,
  AuditLogDTO,
  AuditVerifyDTO,
  ComponentDTO,
  CreatedSecretDTO,
  DecisionInputDTO,
  IntegrationDTO,
  JobsHealthDTO,
  LocalRepositoryDTO,
  MeDTO,
  MemberDTO,
  MetaDTO,
  OrganizationDTO,
  OutboundDeliveryDTO,
  OutboundWebhookDTO,
  Paginated,
  ProjectDTO,
  ProjectGraphDTO,
  PullRequestReportDTO,
  PullRequestSummaryDTO,
  ReleaseDTO,
  RepositoryDTO,
  WebhookTestDTO,
} from '@bifrost/shared';
import aiFile from './ai.json';
import analyseAcceptedFile from './analyse.accepted.json';
import analyticsFile from './analytics.json';
import apiKeyCreatedFile from './api-key.created.json';
import apiKeysFile from './api-keys.json';
import auditFile from './audit.json';
import auditVerifyFile from './audit-verify.json';
import candidatesFile from './candidates.json';
import componentsFile from './components.json';
import decisionInputsFile from './decision-inputs.json';
import emptyAnalyticsFile from './empty.analytics.json';
import emptyGraphFile from './empty.graph.json';
import emptyProjectFile from './empty.project.json';
import graphFile from './graph.json';
import integrationsFile from './integrations.json';
import jobsHealthFile from './jobs-health.json';
import localRepositoriesFile from './local-repositories.json';
import meFile from './me.json';
import membersFile from './members.json';
import metaFile from './meta.json';
import organizationFile from './organization.json';
import projectFile from './project.json';
import projectsFile from './projects.json';
import pullRequestsFile from './pull-requests.json';
import releasePendingFile from './release.pending.json';
import releasesFile from './releases.json';
import approvedFile from './report.approved.json';
import blockedFile from './report.blocked.json';
import blockedConsumerFile from './report.blocked-consumer.json';
import checkingFile from './report.checking.json';
import checkingNewCommitFile from './report.checking-new-commit.json';
import docsOnlyFile from './report.docs-only.json';
import failedFile from './report.failed.json';
import incompleteFile from './report.incomplete.json';
import mergedFile from './report.merged.json';
import readyFile from './report.ready.json';
import readyWithWarningsFile from './report.ready-with-warnings.json';
import repositoriesFile from './repositories.json';
import repositoriesReadingFile from './repositories.reading.json';
import webhookCreatedFile from './webhook.created.json';
import webhookDeliveriesFile from './webhook.deliveries.json';
import webhookTestDeliveredFile from './webhook.test.delivered.json';
import webhookTestRefusedFile from './webhook.test.refused.json';
import webhookTestUnreachableFile from './webhook.test.unreachable.json';
import webhooksFile from './webhooks.json';

/** Recorded answers of the API with the types of the contract. See README.md. */

const as = <T>(file: unknown) => file as T;

export const me = as<MeDTO>(meFile);
export const meta = as<MetaDTO>(metaFile);
export const organization = as<OrganizationDTO>(organizationFile);
export const members = as<MemberDTO[]>(membersFile);
export const integrations = as<IntegrationDTO[]>(integrationsFile);
export const jobsHealth = as<JobsHealthDTO>(jobsHealthFile);

export const project = as<ProjectDTO>(projectFile);
export const projects = as<ProjectDTO[]>(projectsFile);
export const repositories = as<RepositoryDTO[]>(repositoriesFile);
/** Connected a moment ago and not read yet. */
export const repositoriesReading = as<RepositoryDTO[]>(repositoriesReadingFile);
export const localRepositories = as<LocalRepositoryDTO[]>(localRepositoriesFile);
export const components = as<ComponentDTO[]>(componentsFile);
export const graph = as<ProjectGraphDTO>(graphFile);
export const candidates = as<AnalysisCandidateDTO[]>(candidatesFile);
export const decisionInputs = as<DecisionInputDTO[]>(decisionInputsFile);

export const pullRequests = as<Paginated<PullRequestSummaryDTO>>(pullRequestsFile);
/** What POST /pull-requests/analyse answers. */
export const analyseAccepted = as<PullRequestSummaryDTO>(analyseAcceptedFile);
export const reports = {
  blocked: as<PullRequestReportDTO>(blockedFile),
  checking: as<PullRequestReportDTO>(checkingFile),
  checkingNewCommit: as<PullRequestReportDTO>(checkingNewCommitFile),
  readyWithWarnings: as<PullRequestReportDTO>(readyWithWarningsFile),
  approved: as<PullRequestReportDTO>(approvedFile),
  merged: as<PullRequestReportDTO>(mergedFile),
  ready: as<PullRequestReportDTO>(readyFile),
  blockedConsumer: as<PullRequestReportDTO>(blockedConsumerFile),
  incomplete: as<PullRequestReportDTO>(incompleteFile),
  docsOnly: as<PullRequestReportDTO>(docsOnlyFile),
  failed: as<PullRequestReportDTO>(failedFile),
};
export const explanation = as<AiAnalysisResponseDTO>(aiFile);

export const releases = as<Paginated<ReleaseDTO>>(releasesFile);
/** Merged, and nobody has said yet how it went. */
export const releasePending = as<ReleaseDTO>(releasePendingFile);
export const analytics = as<AnalyticsOverviewDTO>(analyticsFile);

export const audit = as<Paginated<AuditLogDTO>>(auditFile);
export const auditVerify = as<AuditVerifyDTO>(auditVerifyFile);

export const webhooks = as<OutboundWebhookDTO[]>(webhooksFile);
export const webhookCreated = as<CreatedSecretDTO<OutboundWebhookDTO>>(webhookCreatedFile);
export const webhookDeliveries = as<Paginated<OutboundDeliveryDTO>>(webhookDeliveriesFile);
export const webhookTests = {
  delivered: as<WebhookTestDTO>(webhookTestDeliveredFile),
  refused: as<WebhookTestDTO>(webhookTestRefusedFile),
  unreachable: as<WebhookTestDTO>(webhookTestUnreachableFile),
};
export const apiKeys = as<ApiKeyDTO[]>(apiKeysFile);
export const apiKeyCreated = as<CreatedSecretDTO<ApiKeyDTO>>(apiKeyCreatedFile);

/** An organisation that has just been created. */
export const empty = {
  project: as<ProjectDTO>(emptyProjectFile),
  graph: as<ProjectGraphDTO>(emptyGraphFile),
  analytics: as<AnalyticsOverviewDTO>(emptyAnalyticsFile),
};
