# Connecting your own repositories

Everything below is done in the web app by an admin of the organisation. Only the first three steps are
needed for a first decision.

## 1. A GitHub token

Open **Settings, Integrations** and enter a token. The organisation uses it for all its repositories. It
is checked, stored encrypted and never shown again.

A fine-grained token needs access to the repositories you want to connect, with these permissions:

| Permission      | Access         | Used for                                  |
| --------------- | -------------- | ----------------------------------------- |
| Contents        | Read           | Reading both sides of a change            |
| Pull requests   | Read and write | Reading them, and writing one comment     |
| Commit statuses | Read and write | Putting the decision at the commit        |
| Actions         | Read and write | Starting the checks and reading results   |
| Webhooks        | Read and write | Hearing about new commits and deployments |

A classic token needs the scope `repo`.

## 2. A project with its repositories

Create a project and connect every repository that belongs to the same product: the API, and all the
applications that use it. A consumer that is not connected cannot be found.

Bifröst registers a webhook in each repository. This needs `PUBLIC_API_URL` to be an address that GitHub
can reach. On your own computer use a tunnel, or start every analysis by hand with **Analyse a pull
request**.

## 3. `bifrost.config.json`

Put this file into the root of the default branch. Without it the code is still read, but nothing is
assigned to a component and no check can run.

```json
{
  "version": 1,
  "components": [
    {
      "id": "api",
      "name": "Accounts API",
      "kind": "backend",
      "criticality": "high",
      "paths": ["src/**", "tests/**", "migrations/**"]
    }
  ],
  "checks": {
    "typecheck": { "command": "npm run typecheck" },
    "test": { "command": "npm test" }
  }
}
```

| Setting                    | Meaning                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `components`               | Required. `kind` is `frontend`, `backend`, `database`, `shared`, `service` or `infra`. `paths` are patterns.                |
| `components[].criticality` | `low`, `medium` (default), `high` or `critical`. Counts in the score when the component is affected.                        |
| `components[].apiBasePath` | Prefix of the routes, such as `/api`, if it cannot be seen in the code.                                                     |
| `api.clients`              | Names of functions that send requests, besides `fetch` and `axios`.                                                         |
| `api.baseUrlIdentifiers`   | Names that stand for the address of the API in the code, such as `API_URL`.                                                 |
| `api.openapi`              | Path of an OpenAPI document, if there is one.                                                                               |
| `database`                 | `kind` is `mongodb` (default) or `sql`, `migrationsDir` is `migrations` unless you say otherwise.                           |
| `env.required`, `optional` | Names of the variables that the code needs. Never values.                                                                   |
| `env.environments`         | Names of the variables that each environment has, such as `{ "production": ["MONGODB_URI"] }`.                              |
| `checks`                   | `typecheck`, `test`, `build`, `integration`, `migrateUp`, `migrateDown`, each with `command`, `required`, `timeoutSeconds`. |
| `preview`                  | `{ "provider": "vercel", "routes": [{ "path": "/api/health", "expectStatus": 200 }] }`                                      |

A required check that does not run makes the decision `INCOMPLETE`. Set `"required": false` for a check
that should not do that.

## 4. The runner

The checks run in GitHub Actions of the repository. Copy two files to the default branch, as described in
[runner/README.md](../runner/README.md). Until they are there, the checks are listed as not run, with the
reason.

## 5. More, if you want it

- **Preview deployments.** Declare routes under `preview` in the settings file. When GitHub reports a
  finished deployment for the commit, Bifröst calls them and compares status and JSON fields. Vercel
  reports its deployments to GitHub by itself.
- **Vercel.** With a token under Settings, Integrations and the project named at the repository, the
  variables that the code needs are compared with those that exist in Vercel. Only names are read.
- **Grok.** Set `XAI_API_KEY` on the server, and explanations are written by the model. Without it they
  are built from the evidence by fixed rules. An organisation can switch the model off.
- **Messages and automations.** Under **Automations** you create signed webhooks and API keys. Two
  workflows for n8n are in [automations/n8n](../automations/n8n).
- **More people.** They register first, then an admin adds them under Settings, Members, as viewer,
  developer, reviewer or admin.

## Trying it without GitHub

With `ALLOW_LOCAL_REPOS=true` Bifröst reads git repositories on your own computer, and with
`ALLOW_LOCAL_RUNNER=true` it also runs their checks there, with your rights. This is what
`npm run dev:demo` does with two example repositories. Both settings are refused in production.
