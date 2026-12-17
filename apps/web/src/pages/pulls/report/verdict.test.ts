import { beforeAll, describe, expect, it } from 'vitest';
import type { PullRequestReport } from '@/data/types';
import { workspace } from '@/data/workspace';
import { gateFrom } from '@/scene/graph';
import { openReports } from '../testing';
import { buildCrossing, checkNodeId, PRODUCTION_ID } from './crossing';
import { asSentence, isMissing, mainReason, needsReviewer, nextStep } from './verdict';

let reports: Map<number, PullRequestReport>;
beforeAll(async () => {
  await workspace.reset();
  reports = await openReports();
});

describe('mainReason', () => {
  it('names the evidence that closed the gate, and counts the other causes', () => {
    expect(mainReason(reports.get(184)!)).toMatchObject({
      headline: 'customer-web still reads user.name',
      evidenceId: 'E-001',
      others: [],
    });
    expect(mainReason(reports.get(312)!).others).toEqual(['E-002', 'E-003', 'E-004']);
  });

  it('never cites evidence that contradicts the decision', () => {
    for (const report of reports.values()) {
      const { evidenceId } = mainReason(report);
      const cited = report.evidence.find((e) => e.evidenceId === evidenceId);
      if (report.risk?.decision === 'READY') expect(cited).toBeUndefined();
      if (report.risk?.decision === 'INCOMPLETE') expect(isMissing(cited!.status)).toBe(true);
      if (report.risk?.decision === 'BLOCKED') expect(cited!.status).toBe('failed');
    }
  });
});

describe('nextStep', () => {
  it.each([
    [184, 'apply_fix', true],
    [186, 'approve', true],
    [208, 'approve', true],
    [312, 'answer_review', false],
    [131, 'answer_review', false],
    [97, 'merge', false],
  ])('#%i: %s', (number, kind, reviewer) => {
    const report = reports.get(number)!;
    expect(nextStep(report).kind).toBe(kind);
    expect(needsReviewer(report)).toBe(reviewer);
  });

  it('keeps the prepared fix on offer after an override', () => {
    const report = reports.get(184)!;
    const { approvalState } = report;
    const overridden = { ...report, approvalState: { ...approvalState, approvedForRelease: true } };
    expect(nextStep(overridden)).toMatchObject({ kind: 'merge', fix: report.suggestedFix });
    expect(report.suggestedFix).not.toBeNull();
  });

  it('says when an approval was given for an older commit', () => {
    const step = nextStep(reports.get(208)!);
    expect(step.kind === 'approve' && step.stale?.user.name).toBe('Tobias Okafor');
  });
});

it('closes a typed comment like a sentence, once', () => {
  expect(asSentence(' Wait for the freeze to end ')).toBe('Wait for the freeze to end.');
  expect(asSentence('Why now?')).toBe('Why now?');
});

describe('buildCrossing', () => {
  it('only draws a gate that agrees with the decision', async () => {
    const { components } = await workspace.getState();
    const gates = {
      READY: 'ready',
      READY_WITH_WARNINGS: 'warning',
      INCOMPLETE: 'incomplete',
      BLOCKED: 'blocked',
    };
    for (const report of reports.values()) {
      const { nodes } = buildCrossing(report, components)!;
      if (!nodes.some((n) => n.id === PRODUCTION_ID)) continue;
      expect(gateFrom(nodes.map((n) => n.status))).toBe(gates[report.risk!.decision]);
    }
  });

  it('never shows a check without a result as passed', async () => {
    const { components } = await workspace.getState();
    const drawn = new Set<string | undefined>();
    for (const report of reports.values()) {
      const { nodes } = buildCrossing(report, components)!;
      for (const e of report.evidence.filter((e) => isMissing(e.status)))
        drawn.add(nodes.find((n) => n.id === checkNodeId(e.key))?.status);
    }
    // A chain only shows some of its checks, so a missing one need not be in every picture.
    drawn.delete(undefined);
    expect(drawn.size).toBeGreaterThan(0);
    expect(drawn).not.toContain('passed');
  });

  it('connects only nodes that are drawn', async () => {
    const { components } = await workspace.getState();
    for (const report of reports.values()) {
      const { nodes, edges, start } = buildCrossing(report, components)!;
      const ids = new Set(nodes.map((n) => n.id));
      expect(ids.size).toBe(nodes.length);
      for (const { from, to } of edges) expect(ids.has(from) && ids.has(to)).toBe(true);
      expect(ids.has(start!)).toBe(true);
    }
  });
});
