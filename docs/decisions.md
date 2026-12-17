# How a decision is made

Bifröst answers one question for every commit of a pull request: can this be released? The answer is
calculated. The same inputs always give the same answer, and the report lists every number, so you
can check the result by hand.

| Decision              | Meaning                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `BLOCKED`             | A gate failed, or the score reached 75.                                                                            |
| `INCOMPLETE`          | Proof is missing: a required check did not run, another repository could not be read, or nothing was checked.      |
| `READY_WITH_WARNINGS` | Nothing blocks, but something needs a look: a warning, a failed check without a gate, or a score of 25 and higher. |
| `READY`               | At least one check ran, nothing failed, nothing required is missing, and the score is below 25.                    |

The rules are applied in this order, and the first one that fits decides. The thresholds, weights and
gates on this page are the default policy, which every project can change. The points are fixed.

## Evidence

Every check leaves a record with a number (`E-001`), a status, a severity, whether it is required, and
the place in the code it is about. The decision is calculated from these records, the list of affected
components with their criticality, and the policy. Nothing else goes in.

| Status    | Meaning                                                    |
| --------- | ---------------------------------------------------------- |
| `passed`  | The check ran and found no problem.                        |
| `failed`  | The check ran and found one.                               |
| `warning` | The check ran, and a person should look at the result.     |
| `not_run` | The check was planned and did not run. The reason is kept. |
| `unknown` | The check could not come to a result.                      |
| `skipped` | Left out on purpose. It does not count in either way.      |

**A check that did not run is never shown as passed.** A test command that succeeds without running a
test counts as not run as well.

| Category                                    | Where it comes from                                                                              | Factor |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------ |
| API contract                                | Compares what an endpoint returns before and after with the fields that other code reads from it | C      |
| Impact                                      | Follows the dependency graph from the changed code, also into other repositories                 | D      |
| Tests, type check, build, integration tests | Run in your repository by the [runner](../runner/README.md)                                      | T      |
| Database migration                          | Reads migrations and models, and runs the migration up, down and up again                        | M      |
| Environment                                 | Compares the variables that the code reads with those that are declared                          | E      |
| Security                                    | Looks for credentials in the changed files                                                       | E      |
| Preview                                     | Calls the declared routes of a preview deployment                                                | P      |

Contracts, impact, environment and security are found by reading, without starting anything. What has to
run, runs in GitHub Actions of your repository and never on the server of Bifröst.

## Gates

A failed gate blocks, whatever the score says. A low score elsewhere cannot make up for it. By default
there is one gate each for a breaking API contract, required tests, the type check, the build, the
migration and the security check. Each looks only at required evidence that failed.

## Score

```
R = 0.25 C + 0.20 D + 0.20 T + 0.15 M + 0.10 E + 0.10 P        every factor from 0 to 100
```

The score is a weighted sum of risk points and not a probability. It is meant for comparing changes and
for seeing what a score consists of.

**C, T, M, E and P** come from the evidence of their categories. A record counts with the points of its
severity, times a share that depends on its status:

| Severity | Points |     | Status               | Required | Optional |
| -------- | -----: | --- | -------------------- | -------: | -------: |
| critical |    100 |     | `failed`             |     100% |     100% |
| high     |     75 |     | `not_run`, `unknown` |      60% |      25% |
| medium   |     45 |     | `warning`            |      50% |      50% |
| low      |     20 |     | `passed`, `skipped`  |       0% |       0% |
| info     |      5 |     |                      |          |          |

A required check that failed counts for at least 75 points. The worst record of a factor counts in full,
every other one adds a tenth of its points, up to 100. So ten failures are never averaged into something
harmless.

**T** is at least 50 as long as something is affected and no test has passed, because nobody has shown
then that it still works.

**D** looks at what else the change reaches. A component adds points by how critical it is (low 10, medium
20, high 35, critical 50) if code in it depends on the change. A component in which only the edited code
itself is affected adds nothing. Every other repository that the change reaches adds 10.

Bands: below 25 is low, from 25 moderate, from 50 high, from 75 critical.

## An example

The branch `rename-full-name` of the [example repositories](../examples) renames the field `name` to
`fullName` in the answers of an API. Its tests pass. Another repository still reads `name`.

| Factor |                                                                                                            Points | Weight |     Adds |
| ------ | ----------------------------------------------------------------------------------------------------------------: | -----: | -------: |
| C      |                                       Two endpoints no longer return a field that is read: 100 + 10% of 100 → 100 |   0.25 |    25.00 |
| D      | Other code of the API uses the changed code (35), and so does the web app (35). It is another repository (10): 80 |   0.20 |    16.00 |
| T      |                                                                                    Type check and tests passed: 0 |   0.20 |     0.00 |
| M      |                                           The migration changes existing data: a warning, medium, 45 × 50% = 22.5 |   0.15 |     3.38 |
| E      |                                                                            No credentials in the changed files: 0 |   0.10 |     0.00 |
| P      |                                                                                         No preview is declared: 0 |   0.10 |     0.00 |
|        |                                                                                                                   |        | **44.4** |

The gate for API contracts failed, so the decision is `BLOCKED`. The second version of the branch keeps
`name` next to `fullName`. C becomes 0, the score 19.4, and the decision `READY_WITH_WARNINGS`, because
the migration still touches existing data.

## What the calculation guarantees

These are tested with generated inputs (`packages/engine/test/risk/properties.test.ts`):

- Another failure never lowers the score.
- A failed gate always means `BLOCKED`.
- Losing proof, from passed to not run, never improves the score or the decision.
- `READY` needs at least one check that really ran.
- The order in which checks finish makes no difference.

Every result stores a hash of its inputs and the version of the formula. The same hash with the same
version gives the same result.

## What people decide

- **Approvals.** The policy says how many are needed. Only approvals for the current commit count: a new
  commit makes earlier ones stale.
- **Overrides.** An admin can accept a `BLOCKED` or `INCOMPLETE` result, with a reason. The override is
  tied to the problems that were known at that time. If a later run finds another one, it no longer
  counts.
- **Objections.** One person who blocks or asks for changes holds the release until they act again or
  the commit changes.
- **The policy.** Weights, bands, the blocking and warning score, gates and the number of approvals can
  be changed per project. Before saving, the app shows which open pull requests would get another
  decision.

## What the AI does

It explains. The model receives the stored evidence, the factors and the decision, and writes a text
about them. It does not get source code. It cannot change a decision: a text that claims another one is
thrown away, and so is every reference to evidence that does not exist. Without an API key the
explanation is put together from the evidence by fixed rules.

## What the analysis cannot see

Reading code has limits. Where the engine knows that it missed something, the report says so under
"limitations", and a gap in required evidence makes the decision `INCOMPLETE`.

- It reads TypeScript and JavaScript. Endpoints: Express, Next.js route handlers and OpenAPI documents.
  Requests: `fetch`, axios, React Query, SWR and the clients named in `bifrost.config.json`. Data:
  Mongoose models, migrations in JavaScript and SQL.
- It does not read GraphQL, tRPC and RTK Query. Projects that use them get a note in the report.
- Only connected repositories count. A consumer that nobody connected cannot be found.
- Other repositories are compared at the last commit of their default branch. The report names that
  commit and says when the branch has moved on since.
- The results of tests come from code of the pull request itself. Someone who may push to the repository
  can forge them, so a review by a person stays necessary.
