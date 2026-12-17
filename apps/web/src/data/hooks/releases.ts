import type { AnalyticsOverviewDTO, Paginated, ReleaseDTO } from '@bifrost/shared';
import { api } from '@/lib/api';
import { recordOutcome, type OutcomeInput } from '../actions/projects';
import { buildAnalytics } from '../analytics';
import { listReleases } from '../queries';
import { useChange, useRead } from '../source';
import type { ReleaseFilters } from '../types';
import { workspace } from '../workspace';

/** Releases, how they went, and the numbers that follow from both. */

export const useReleases = (filters: ReleaseFilters = {}) =>
  useRead<Paginated<ReleaseDTO>>(
    ['releases', filters],
    {
      sample: (s) => listReleases(s, filters),
      live: (signal) => api.get('/releases', { query: { ...filters }, signal }),
    },
    { keepPrevious: true },
  );

/** mutate({ id, outcome, note?, incidentUrl? }) where id is the release id. */
export const useRecordOutcome = () =>
  useChange<OutcomeInput, ReleaseDTO>({
    sample: recordOutcome,
    live: ({ id, outcome, note, incidentUrl }) =>
      api.post(`/releases/${encodeURIComponent(id)}/outcome`, {
        outcome,
        ...(note ? { note } : {}),
        ...(incidentUrl ? { incidentUrl } : {}),
      }),
  });

export const useAnalytics = ({
  projectId,
  days = 30,
}: { projectId?: string | null; days?: number } = {}) =>
  useRead<AnalyticsOverviewDTO>(
    ['analytics', projectId ?? null, days],
    {
      sample: (s) => buildAnalytics(s, { projectId, days }, workspace.now()),
      live: (signal) => api.get('/analytics/overview', { query: { projectId, days }, signal }),
    },
    { keepPrevious: true },
  );
