import type { ReactNode } from 'react';
import { DecisionMark, MarkIcon, StatusMark } from '../icons';
import { PLAIN_CHECKS } from '../plain';
import { DECISIONS, RESULTS } from '../recorded';
import { Mono, Rows, type Row } from './Rows';

/**
 * The eight steps, each with what it left behind for pull request #1 of acme/customer-api. `at` is
 * the recorded time in seconds after the pull request was opened.
 */
export interface Step {
  id: string;
  name: string;
  at: number;
  /** The step in words that need no technical knowledge, and then what it found. */
  title: string;
  what: string;
  shows: ReactNode;
  /** Two short lines on the sheet that stands up from the deck. */
  sheet: [big: string, small: string];
  tone?: 'danger' | 'success' | 'warning';
  /** The same step for developers, as it was recorded. */
  record: { name: string; what: string; body: ReactNode };
}

/** Parts that depend on the change, by the number of steps between them and it. */
export const REACHED: Array<[steps: number, repository: string, files: string[]]> = [
  [1, 'customer-api', ['src/routes/users.ts']],
  [
    1,
    'customer-web',
    ['src/api/users.ts', 'src/components/UserCard.tsx', 'src/components/UserList.tsx'],
  ],
  [2, 'customer-api', ['src/app.ts']],
  [2, 'customer-web', ['src/components/App.tsx']],
  [3, 'customer-api', ['src/server.ts']],
  [3, 'customer-web', ['src/main.tsx']],
];

/** Score and weight of each factor. Preview validation had nothing to look at. */
export const FACTORS: Array<[name: string, score: number, weight: number, adds: number]> = [
  ['Contract risk', 100, 25, 25],
  ['Dependency impact', 80, 20, 16],
  ['Test evidence', 0, 20, 0],
  ['Migration risk', 22.5, 15, 3.4],
  ['Environment risk', 0, 10, 0],
];

const { renamed, both } = DECISIONS;
const tally = (status: string) => RESULTS.filter((r) => r.renamed[0] === status).length;
const commands = RESULTS.filter((r) => r.command);

const verdict = ({ decision, score }: typeof renamed | typeof both) => (
  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <DecisionMark decision={decision} />
    <span className="nums">risk {score}</span>
  </span>
);

const lines = (items: string[]) =>
  items.map((item) => (
    <span key={item} className="block font-mono text-xs leading-5">
      {item}
    </span>
  ));

export const STEPS: Step[] = [
  {
    id: 'receive',
    name: 'Receive',
    at: 0,
    title: 'Somebody proposes a change',
    what: 'A developer wants to rename “Name” to “Full name” in the records system. Customers do not see it yet. First the change has to get a yes.',
    sheet: ['1 change', '4 files'],
    shows: (
      <Rows
        rows={[
          ['What changes', 'A label, from “Name” to “Full name”'],
          ['Where', 'In the records system, in 4 files'],
          ['Who relies on it?', 'Nobody knows yet'],
        ]}
        wide
      />
    ),
    record: {
      name: 'the pull request',
      what: 'GitHub reports it with a signed message. The signature is checked before the message is read, and a message that arrives twice is handled once. For this recording somebody picked a branch of a local repository instead.',
      body: (
        <Rows
          rows={[
            ['Repository', <Mono key="r">acme/customer-api</Mono>],
            ['Title', 'Rename name to fullName in user responses'],
            ['Commit', <Mono key="c">{renamed.commit} on rename-full-name, into main</Mono>],
            [
              'Files',
              lines([
                'src/services/userService.ts +8 −6',
                'src/models/User.ts +2 −2',
                'tests/users.test.ts +5 −5',
                'migrations/20261212090000-rename-user-name.js +17 −0',
              ]),
            ],
          ]}
        />
      ),
    },
  },
  {
    id: 'read',
    name: 'Read',
    at: 1.6,
    title: 'Bifröst reads both programs',
    what: 'It reads the records system and the website, and draws a map of what relies on what. It only reads. Nothing is started and nothing is changed.',
    sheet: ['35 parts', '63 links'],
    shows: (
      <Rows
        rows={[
          ['On the map', '35 parts and the 63 links between them'],
          [
            'One of the links',
            'The customer page of the website gets its name from the records system',
          ],
        ]}
        wide
      />
    ),
    record: {
      name: 'one path through the map, from one repository into the other',
      what: 'The API is read before and after the change, the web app at the tip of its main branch. The source is parsed and never run. Files, endpoints, collections and calls become parts and links. What cannot be worked out is listed in the report.',
      body: (
        <Rows
          rows={[
            ['Reads name', <Mono key="1">customer-web src/components/UserCard.tsx:8</Mono>],
            ['Loaded by', <Mono key="2">customer-web src/api/users.ts:26</Mono>],
            ['Calls', <Mono key="3">GET /api/users/:param</Mono>],
            ['Served by', <Mono key="4">customer-api src/routes/users.ts:20</Mono>],
            ['Returns', <Mono key="5">customer-api src/services/userService.ts:13</Mono>],
          ]}
        />
      ),
    },
  },
  {
    id: 'trace',
    name: 'Trace',
    at: 1.6,
    title: 'It follows the change to everything it touches',
    what: 'Like following a pipe through a house, it goes from the part that changes to everything connected to it, and on into the other program.',
    sheet: ['7 changed', '8 reached'],
    shows: (
      <Rows
        rows={[
          ['Changed', '7 parts of the records system'],
          ['Connected', '3 more parts of the records system'],
          [
            'Connected',
            <strong key="w">5 parts of the website, which nobody had mentioned</strong>,
          ],
        ]}
        wide
      />
    ),
    record: {
      name: 'what depends on the change',
      what: 'From each changed part the map is walked against the direction of dependency, until nothing new turns up. Seven parts changed. Eight more depend on them, and five of those are in the other repository.',
      body: (
        <Rows
          rows={REACHED.map(([steps, repository, files]): Row => [
            `${steps} ${steps === 1 ? 'step' : 'steps'}`,
            <span key={repository} className="flex flex-wrap justify-between gap-x-4">
              <span>{lines(files)}</span>
              <span className="text-[0.8125rem] text-ink-muted">{repository}</span>
            </span>,
          ])}
        />
      ),
    },
  },
  {
    id: 'plan',
    name: 'Plan',
    at: 1.7,
    title: 'It picks the checks that matter',
    what: 'It plans only checks that can prove something about this change. What no check covers is written down, so that nobody is surprised by a gap later.',
    sheet: ['3 to run', '6 by reading'],
    shows: (
      <Rows
        rows={[
          ['Tried out', 'Code check, automatic tests, data update'],
          ['Read closely', 'What the website needs, stored data, forgotten passwords'],
          ['Not covered', '2 parts of the website, and the report says so'],
        ]}
        wide
      />
    ),
    record: {
      name: 'the validation plan',
      what: 'The tests of the web app are left out on purpose: they would run its unchanged code without this change and prove nothing about it. What no check covers is named in the plan, so a gap is visible before anything runs.',
      body: (
        <Rows
          rows={[
            ...commands.map((r): Row => [r.name, <Mono key={r.id}>{r.command}</Mono>]),
            ['By reading', 'Contracts, impact, migration, schema, credentials'],
            ['Not covered', lines(['src/components/App.tsx', 'src/main.tsx'])],
          ]}
          wide
        />
      ),
    },
  },
  {
    id: 'check',
    name: 'Check',
    at: 22.3,
    title: 'The checks run',
    what: 'Each check ends with a result: passed, failed, or worth a look. A check that did not run never counts as passed.',
    sheet: [`${tally('failed')} failed`, `${tally('passed')} passed`],
    tone: 'danger',
    shows: (
      <ul>
        {RESULTS.map(({ id, renamed: [status] }) => (
          <li key={id} className="flex gap-2.5 border-b border-line py-1.5 text-sm leading-5">
            <MarkIcon mark={status} className="mt-[3px]" />
            <span className="text-ink-2">{PLAIN_CHECKS[id]!.says[status]}</span>
          </li>
        ))}
      </ul>
    ),
    record: {
      name: 'the evidence with its numbers',
      what: 'Every reason from here on points to one of these numbers. A check that did not run is recorded as not run, with the cause. It never counts as passed.',
      body: (
        <ul>
          {RESULTS.map(({ id, renamed: [status, says, ms] }) => (
            <li
              key={id}
              className="flex gap-2.5 border-b border-line py-1.5 text-[0.8125rem] leading-5 last:border-b-0"
            >
              <MarkIcon mark={status} className="mt-[3px]" />
              <span className="font-mono text-xs leading-5 text-ink-muted">{id}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-ink-2">{says}</span>
              {ms && <span className="nums text-ink-muted">{(ms / 1000).toFixed(1)} s</span>}
            </li>
          ))}
        </ul>
      ),
    },
  },
  {
    id: 'decide',
    name: 'Decide',
    at: 22.3,
    title: 'Fixed rules give the answer',
    what: 'Two checks failed that must never fail, so the answer is no. The same facts always lead to the same answer. No AI has a say in it.',
    sheet: ['Blocked', `risk ${renamed.score}`],
    tone: 'danger',
    shows: (
      <Rows
        rows={[
          ['Answer', verdict(renamed)],
          ['Because', 'Customers would no longer see a name on the website'],
          [
            'Risk score',
            'From 0 to 100, it says how careful to be. It can never turn a no into a yes.',
          ],
        ]}
        wide
      />
    ),
    record: {
      name: 'the risk assessment',
      what: 'Six factors add up to a score from 0 to 100, and six gates look for a single failure that no average may hide. The same input always gives the same answer. A model may explain it afterwards and can never change it.',
      body: (
        <>
          <div className="border-b border-line py-2.5 text-sm text-ink-3">{verdict(renamed)}</div>
          <Rows
            rows={[
              ['Gate', 'breaking-contract failed, because of E-001 and E-002'],
              ...FACTORS.map(([name, score, weight, adds]): Row => [
                name,
                <span key={name} className="nums flex justify-between gap-4">
                  <span className="text-ink-muted">
                    {score} at a weight of {weight}%
                  </span>
                  <span className="font-medium">{adds ? `+${adds}` : 0}</span>
                </span>,
              ]),
              ['Preview', <span key="p">not assessed, because none is declared</span>],
            ]}
            wide
          />
        </>
      ),
    },
  },
  {
    id: 'approve',
    name: 'Approve',
    at: 82.7,
    title: 'The developer fixes it, and a person agrees',
    what: 'The new version keeps both labels, and the checks run again. Then a person approves exactly this version. If anything changes after that, they have to approve again.',
    sheet: ['Approved', `risk ${both.score}`],
    tone: 'success',
    shows: (
      <Rows
        rows={[
          ['First version', verdict(renamed)],
          ['Second version', verdict(both)],
          ['Robin Vance', 'Approved: “The old field stays until the web app has moved.”'],
        ]}
        wide
      />
    ),
    record: {
      name: 'both runs and both reviews',
      what: 'The reviewer asked for changes, the author kept both names, and the checks ran again. An approval belongs to one commit, so the next push makes it stale. Overriding a blocked decision takes an admin and a written reason.',
      body: (
        <Rows
          rows={[
            [<Mono key="a">{renamed.commit}</Mono>, verdict(renamed)],
            ['Robin Vance', 'Changes requested: “The web app still reads name.”'],
            [<Mono key="b">{both.commit}</Mono>, verdict(both)],
            ['Robin Vance', 'Approved: “The old field stays until the web app has moved.”'],
            ['Warning left', 'The migration renames stored data (E-004)'],
          ]}
        />
      ),
    },
  },
  {
    id: 'record',
    name: 'Record',
    at: 83.6,
    title: 'What happened next is written down',
    what: 'After the release, somebody notes how it went. Over time this shows whether the warnings were right. Every note is sealed, so a later edit does not go unnoticed.',
    sheet: ['Degraded', 'after release'],
    tone: 'warning',
    shows: (
      <Rows
        rows={[
          ['Released', 'The version with both labels'],
          ['Expected', verdict(both)],
          ['What happened', 'It worked, but more slowly for a few minutes'],
        ]}
        wide
      />
    ),
    record: {
      name: 'the release record',
      what: 'After the merge somebody records how the release went. Nothing else can show whether a low score really means a safe release, and the analytics compare the two.',
      body: (
        <Rows
          rows={[
            ['Merged', <Mono key="m">{both.commit} into main</Mono>],
            ['Predicted', verdict(both)],
            [
              'Outcome',
              <span key="o">
                <StatusMark mark="warning">Degraded</StatusMark>
                <span className="block text-ink-3">“Slower answers for a few minutes.”</span>
              </span>,
            ],
            ['Or', 'Healthy, incident, rolled back'],
            ['Audit log', 'Decision, approval, merge and outcome are four sealed entries'],
          ]}
        />
      ),
    },
  },
];
