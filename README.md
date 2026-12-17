# Bifröst

Release assurance for changes that cross repositories.

Somebody renames a field in an API. The tests of the API pass, the review looks fine, and after the
release the web app in the other repository shows an empty name. Nothing in the changed repository could
have told them.

Bifröst reads both repositories. It finds the code that still uses the old field, names the file and the
line, and blocks the pull request before it is merged. For every change it answers the same question,
whether this can be released, with evidence for each affected part and a decision that can be checked by
hand.

![The report of a blocked pull request: the missing field, the lines that read it, and the risk](docs/images/blocked.jpg)

## Try it

You need [Node.js](https://nodejs.org) 22.22, 24.11 or 26 and later versions of these, and git. No
account, no token and no database.

```sh
npm install
npm run dev:demo
```

The first start downloads a MongoDB for development, which takes a few minutes. Then:

1. Open http://localhost:5173/register and create an account. It exists only until you stop the server.
2. Choose **Use the example repositories**. Bifröst connects two small repositories and checks three
   branches. This runs real git, real type checks and real tests on your computer.

| Branch             | What it does                         | Decision                                  |
| ------------------ | ------------------------------------ | ----------------------------------------- |
| `rename-full-name` | The API renames `name` to `fullName` | `BLOCKED`: the web app still reads `name` |
| `phone-number`     | The web app shows a phone number     | `BLOCKED`: the API never sends one        |
| `member-since`     | The API sends one more field         | `READY`: nobody depends on what changed   |

3. Push a better version of the first one with `npm run demo:setup -- --fix` in a second terminal, and
   choose **Run checks again** in the app. Now the API sends both fields, and the block is gone.

Without an account, the app opens with a sample workspace that says it is one. The landing page at
http://localhost:5173 explains the idea and lets you try out how a decision comes about.

### Or watch it first

http://localhost:5173/tryme is a guided tour and a manual in one. Press play, and the autopilot goes
through the real app on the sample data in about three minutes: it opens the blocked change, pushes the
fix, waits for the checks, approves, and then forges an entry of the audit log to show that this is
noticed. After every step it reads the result from the workspace, and ends with a receipt. Click anywhere
to take over. Two more tours let you do it yourself, as the author of a change or as the person who
releases it. `/tryme/autopilot` is a link that starts playing right away.

### With a MongoDB of your own

`npm run dev:demo` keeps its data in memory. To keep it, use a MongoDB on your computer or a free cluster
of MongoDB Atlas:

1. Copy `.env.example` to `.env` and set `MONGODB_URI` to the address of the database, for example
   `mongodb://localhost:27017`.
2. Run `npm run dev` and open http://localhost:5173/register.

The collections and indexes are created at the first start. To use the example repositories here as well,
run `npm run demo:setup` and set `ALLOW_LOCAL_REPOS=true`, `LOCAL_REPOS_ROOT=.demo` and `ALLOW_LOCAL_RUNNER=true` in `.env`.

## What it does

- **Finds what a change reaches.** It reads TypeScript and JavaScript, connects endpoints with the code
  that calls them, models, migrations and variables in one graph, and follows a change through it, also
  into other repositories.
- **Finds what it breaks.** It compares what an endpoint returns before and after with the fields that
  other code really reads.
- **Runs the checks that matter**, in GitHub Actions of your repository and not on its own server: type
  check, tests, build, and the migration up and down.
- **Decides by rules.** Gates first, then a score from 0 to 100 whose every point can be traced back to a
  piece of evidence. A check that did not run is never shown as passed. See
  [docs/decisions.md](docs/decisions.md).
- **Explains.** A model (xAI Grok, optional) writes the explanation. It cannot change the decision.
- **Keeps people in charge.** Approvals for one exact commit, overrides with a reason, roles, and an audit
  log that shows if somebody altered it.
- **Reports** as commit status and comment on GitHub, as signed events to n8n or your chat, and in the
  web app with releases and analytics.

| What needs attention                       | How two repositories depend on each other           |
| ------------------------------------------ | --------------------------------------------------- |
| ![Overview page](docs/images/overview.jpg) | ![Dependency map of a project](docs/images/map.jpg) |

## Technologies

| Layer    | Used                                                                                     |
| -------- | ---------------------------------------------------------------------------------------- |
| Database | MongoDB with Mongoose. It stores the data and the queue of background jobs.              |
| API      | Node.js, Express, zod for validation                                                     |
| Web app  | React, Vite, TanStack Query, Tailwind CSS, and a WebGL scene written for this project    |
| Analysis | The TypeScript compiler, which reads code without running it                             |
| Checks   | TypeScript, Vitest, Testing Library, Prettier, GitHub Actions for connected repositories |

## Architecture

```mermaid
flowchart LR
  WEB[Web app<br/>React] <--> API[API and jobs<br/>Express]
  API <--> DB[(MongoDB)]
  API --> ENGINE[Analysis engine]
  GH[GitHub] <--> API
  API <--> RUN[Runner in<br/>GitHub Actions]
```

The web app only talks to the API, and only the API talks to the database. The engine has no network and
no database, so it can be tested with whole repositories as input.
[docs/architecture.md](docs/architecture.md) explains the rest.

## Finding your way

| Folder                             | What it is                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------- |
| [packages/engine](packages/engine) | Reads code, builds the graph, finds breaking changes, calculates the score |
| [packages/shared](packages/shared) | Types and schemas that the other parts have in common                      |
| [apps/api](apps/api)               | Express, MongoDB, job queue, GitHub webhooks                               |
| [apps/web](apps/web)               | React, Vite, Tailwind CSS and a small WebGL scene of its own               |
| [runner](runner)                   | Runs the checks in a connected repository                                  |
| [examples](examples)               | The two repositories from above and the changes to them                    |
| [automations/n8n](automations/n8n) | Workflows for n8n                                                          |

- [docs/architecture.md](docs/architecture.md): how the parts work together, and why they are built this way
- [docs/decisions.md](docs/decisions.md): how a decision is calculated, with an example
- [docs/setup.md](docs/setup.md): connecting your own repositories
- [docs/deploy.md](docs/deploy.md): running it on a server or on Vercel
- [docs/Bifrost-Project-Report.pdf](docs/Bifrost-Project-Report.pdf): the whole project on 20 pages, with what was checked and what was not

## Commands

| Command                 | What it does                                                               |
| ----------------------- | -------------------------------------------------------------------------- |
| `npm run dev:demo`      | Starts everything with the example repositories                            |
| `npm run dev`           | Starts everything with the settings in `.env` (see `.env.example`)         |
| `npm test`              | Runs the tests of all packages                                             |
| `npm run typecheck`     | Checks the types of all packages                                           |
| `npm run build`         | Builds the API and the web app                                             |
| `npm start`             | Starts the built version: one process for the API and the web app          |
| `npm run demo:simulate` | Goes the whole way through the API, from the first analysis to the release |

## What has not been proven yet

- **GitHub, Vercel and xAI** were not available while this was built. Everything that talks to them is
  tested against stand-ins that were written from their documentation. The same steps with local
  repositories run for real.
- **It has not been deployed yet.** The production build was run on one computer. For Vercel there is a
  test of the entry point, but no real deployment.
- **The n8n workflows** were not started inside n8n. The code in them that checks signatures is tested.
- **The local runner is not a sandbox.** It is a convenience for development and refuses to run in
  production.

## Licence

[MIT](LICENSE)
