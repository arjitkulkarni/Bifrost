# Architecture

Bifröst reads the code of connected repositories, works out what a pull request touches, collects
evidence for every affected part, and calculates a release decision from it.

```mermaid
flowchart LR
  GH[GitHub] -- signed events --> API
  API[API<br/>Express] --> DB[(MongoDB<br/>data and job queue)]
  DB --> JOBS[Jobs]
  JOBS -- reads code at exact commits --> GH
  JOBS --> ENGINE[Analysis engine<br/>pure functions]
  JOBS -- starts checks --> ACTIONS[Runner in<br/>GitHub Actions]
  ACTIONS -- results --> JOBS
  JOBS -- status and comment --> GH
  JOBS -- signed events --> OUT[n8n, chat, others]
  WEB[Web app<br/>React] <--> API
```

| Folder            | What it is                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | The contracts: types, request schemas (zod), answers of the API, the default policy. Used by everything else. |
| `packages/engine` | The analysis: reads source code, builds the graph, finds breaking changes, calculates the decision.           |
| `apps/api`        | REST API, GitHub webhooks, job queue, approvals, audit log, analytics.                                        |
| `apps/web`        | The web app and the landing page.                                                                             |
| `runner`          | The program and the workflow that run checks in a connected repository.                                       |
| `examples`        | Two small repositories that belong together, and changes to them that go wrong in different ways.             |
| `automations`     | Workflows for n8n.                                                                                            |

## What happens with a pull request

1. **GitHub reports it.** The signature is checked over the exact bytes of the request. Every event is
   handled once, however often it is delivered. The answer goes out at once, the work is queued.
2. **`pr.analyse` reads the code.** The changed repository is read at the merge base and at the new
   commit, all other repositories of the project at their default branch. The engine derives the
   endpoints, the code that calls them, models, migrations and variables, connects them in one graph,
   follows the change through it and compares what each endpoint returns with what others read from it.
3. **The checks run.** `validation.dispatch` starts the workflow in the repository, `validation.poll`
   waits for it, and `validation.ingest` turns the results into evidence. Results have to name the same
   run, repository and commit, otherwise they are refused. When a preview deployment is reported,
   `preview.check` calls its declared routes.
4. **`risk.assess` decides**, as described in [decisions.md](decisions.md). The result is stored
   together with a hash of everything it was calculated from.
5. **The result goes out**: as commit status and as one comment that is updated in place
   (`github.publish`), as signed events (`outbound.deliver`) and in the web app. `ai.explain` adds the
   explanation when it is ready. Nothing waits for it.
6. **People decide.** They approve, ask for changes or override. A merge creates a release. How it went
   is recorded afterwards, so that the analytics can compare scores with outcomes.

## The engine

The engine is a set of functions without network, file system or clock: source files go in, a model, a
graph and evidence come out. It uses the TypeScript compiler to read code and never runs any of it.
That makes it possible to test it with whole repositories as input, and to repeat a decision later.

It follows values through the code. `res.json(toDto(user))` leads to the fields that `toDto` returns, and
`const { data } = useUser(id); return <b>{data.name}</b>` leads to the endpoint that the hook calls and to
the field `name`. What it cannot follow becomes "unknown" and is reported, never guessed.

## The queue

Jobs live in MongoDB. A process takes a job by marking it with a lease of six minutes. If the process
dies, the lease runs out and another process takes over. So a job can run twice, and every handler is
written for that: results have natural keys, and a job that finds a newer commit stops.

Failed jobs are tried again with growing pauses. After the last attempt the pull request is marked as
failed with a reason that a person can act on. Two jobs for the same target wait for each other.

This works with a process that stays alive, which looks for jobs every 1.5 seconds, and on a serverless
host, where requests and a schedule start the work. See [deploy.md](deploy.md).

## Security

- **Foreign code** does not run on the server. It runs in GitHub Actions of the repository it belongs
  to, with a read-only token and without secrets. Pull requests from forks are not executed at all.
- **Organisations** are separated in every query. Something that belongs to another organisation is
  answered like something that does not exist.
- **Sessions** are cookies that scripts cannot read. They last 15 minutes and are renewed with a token
  that works once. If an old one is used again, the whole session ends. Every change needs a second
  token in a header.
- **Stored secrets** are encrypted (AES-256-GCM) or kept as a hash, shown once, and left out of logs,
  the audit log and everything that goes to the model.
- **Addresses that users enter** are only called if they lead to a public address. The connection goes to
  the address that was checked, and redirects are not followed.
- **The audit log** is a chain: every entry contains the hash of the one before it, so a change in the
  past is visible. The web app can repeat the calculation in the browser.
- **The model** gets no source code. Texts from repositories are marked as data, and its answer is
  checked: evidence that does not exist and other decisions are removed.

## Why it is built this way

| Decision                                         | Reason                                                                        | Price                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Rules decide, the model explains                 | A release decision has to be repeatable and open to question.                 | The rules have to be good. The policy can be changed, and analytics show how it does. |
| Gates come before the score                      | In an average, one broken contract disappears among ten passed checks.        | One wrong gate stops everybody. An admin can override it, with a reason.              |
| Read the code instead of asking for contracts    | Works on the first day, and finds consumers that nobody wrote down.           | TypeScript and JavaScript only. What cannot be read is unknown.                       |
| Checks run in the repository of the team         | No foreign code on the server, and the environment is the one the team knows. | Two files to copy. Results come from a place that the team controls.                  |
| The queue is in MongoDB                          | One database to run. It works on a serverless host as well.                   | Made for hundreds of jobs an hour, not for thousands a second.                        |
| The graph is replaced as a whole                 | Nobody ever sees half a graph, and there is no state that can drift.          | Every push to a default branch reads the project again.                               |
| The web app asks again instead of being notified | No connection that has to stay open, so it works everywhere.                  | A result appears a few seconds late.                                                  |

## Data

| Collections                                                                                        | Content                                           |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `User`, `Organization`, `Membership`, `Session`, `ApiKey`                                          | Who may do what                                   |
| `Project`, `Repository`, `Component`, `IntegrationConfig`                                          | What is connected, with the policy of the project |
| `GraphNode`, `DependencyEdge`                                                                      | The dependency graph, one generation per project  |
| `PullRequest`, `ChangeAnalysis`, `ValidationRun`, `EvidenceRecord`, `RiskAssessment`, `AiAnalysis` | One pull request, its evidence and every decision |
| `Approval`, `Release`, `Deployment`, `AuditLog`                                                    | What people decided and what became of it         |
| `Job`, `WebhookDelivery`, `OutboundWebhook`, `OutboundDelivery`, `RateLimitBucket`                 | Operation                                         |

Analyses, runs and evidence of closed pull requests are deleted after the retention period of the
organisation. The final decision, approvals, releases and the audit log stay.
