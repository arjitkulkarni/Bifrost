import type { CSSProperties } from 'react';
import type { RiskScore } from '@bifrost/engine/risk';
import { DEFAULT_POLICY } from '@/data/policy';
import { GATE_STATE, toneOf, type Outcomes } from './model';
import './tower.css';

const vars = (values: Record<string, string | number>) => values as CSSProperties;

/**
 * The score as a stack of blocks next to the gate. Block height is the factor's contribution, so
 * the stack's height is the score. The gate moves on its own, which is the whole point: a short
 * stack does not open it.
 */
export function Tower({ result, outcomes }: { result: RiskScore; outcomes: Outcomes }) {
  const { warnAtScore, blockAtScore } = DEFAULT_POLICY;
  const gate = GATE_STATE[result.decision];
  let height = 0;
  const blocks = result.factors.map((factor) => {
    const block = { factor, from: height, tone: toneOf(factor, outcomes) };
    height += factor.contribution;
    return block;
  });

  return (
    <div
      role="img"
      aria-label={`Score ${result.score} of 100, stacked from ${blocks.filter((b) => b.factor.contribution > 0).length} factors. The gate is ${gate === 'half' ? 'half way down' : gate}.`}
      className="tw-view"
    >
      <div className="tw-world">
        <div className="tw-floor" />
        <div className="tw-road" data-decision={result.decision} />

        <div className="tw-stack">
          <div className="tw-foot" />
          {blocks.map(({ factor, from, tone }) => (
            <div
              key={factor.key}
              className="tw-block"
              data-tone={tone}
              data-empty={factor.contribution === 0 || undefined}
              style={vars({ '--from': from, '--h': factor.contribution })}
            >
              <i className="tw-front">{factor.contribution >= 6 && factor.key}</i>
              <i className="tw-side" />
              <i className="tw-top" />
            </div>
          ))}
          <div className="tw-limit" style={vars({ '--at': warnAtScore })}>
            <b>Warns at {warnAtScore}</b>
          </div>
          {blockAtScore !== null && (
            <div className="tw-limit" style={vars({ '--at': blockAtScore })}>
              <b>Blocks at {blockAtScore}</b>
            </div>
          )}
        </div>

        <div className="tw-gate" data-state={gate} data-decision={result.decision}>
          <div className="tw-post tw-post-near">
            <i className="tw-front" />
            <i className="tw-side" />
            <i className="tw-top" />
          </div>
          <div className="tw-post tw-post-far">
            <i className="tw-front" />
            <i className="tw-side" />
            <i className="tw-top" />
          </div>
          <div className="tw-window">
            <div className="tw-bars" />
          </div>
        </div>
      </div>
    </div>
  );
}
