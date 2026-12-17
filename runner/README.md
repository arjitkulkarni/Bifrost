# Bifröst runner

Bifröst does not run the code of your pull requests on its own server. It asks your repository to do
that: a GitHub Actions workflow runs the checks that `bifrost.config.json` declares, and Bifröst
turns the results into evidence.

| File                             | What it does                                                        |
| -------------------------------- | ------------------------------------------------------------------- |
| `bifrost-runner.mjs`             | Runs the checks and writes `bifrost-results.json`. No dependencies. |
| `templates/bifrost-validate.yml` | The workflow that starts it for one commit.                         |

## Set it up

1. Copy both files to the **default branch** of the repository:

   ```sh
   cp runner/templates/bifrost-validate.yml <your repository>/.github/workflows/bifrost-validate.yml
   cp runner/bifrost-runner.mjs             <your repository>/.github/bifrost-runner.mjs
   ```

2. Declare the commands in `bifrost.config.json`. All of them are optional.

   ```json
   {
     "version": 1,
     "checks": {
       "typecheck": { "command": "npm run typecheck" },
       "test": { "command": "npm test", "timeoutSeconds": 300 },
       "build": { "command": "npm run build" },
       "integration": { "command": "npm run test:integration", "required": false },
       "migrateUp": { "command": "npm run migrate:up" },
       "migrateDown": { "command": "npm run migrate:down" }
     }
   }
   ```

3. Give the GitHub token of Bifröst (Settings, Integrations) access to the repository. A fine-grained
   token needs **Actions: read and write** to start the workflow and to read its artifact, besides
   the permissions for reading code and writing statuses. A classic token needs the scope `repo`.

The name of the workflow file can be another one. Then set `RUNNER_WORKFLOW_FILE` in Bifröst.

## What a command may look like

Commands start without a shell. Quotes group words, and everything else that only a shell
understands (`&&`, `|`, `>`, `$NAME`, `NAME=value command`) is refused with a message, because it
would otherwise be ignored silently. Put such a command into a script of `package.json` and declare
`npm run <script>`.

A check sees the usual variables of the system, `CI=true`, and nothing else. To pass on more, name
them in the step "Run the checks":

```yaml
env:
  MONGODB_URI: mongodb://localhost:27017/test
  BIFROST_PASS_ENV: MONGODB_URI
```

That is also how checks reach a database: add a `services:` block to the job and pass on its address.
Name only values that everybody who can open a pull request may know. Do not add secrets.

## What is reported

- The exit code decides. A test run that succeeded without running a test is reported as not run, and
  so is a check whose program is missing or whose dependencies could not be installed.
- Test counts and failures are read from the output of `node --test`, Vitest and Jest. For other tools
  the counts are left out.
- A check that exceeds its `timeoutSeconds` has no result. Everything it started is stopped, and so is
  whatever a finished command leaves running.
- Migrations go up, down and up again. Without `migrateDown` only the first step runs, and the evidence
  says so.
- Output is cleaned of colours and of what looks like a secret, and cut to 8,000 characters, 50
  failures and 2,000 characters per message.

Runs that need longer: raise `timeout-minutes` and `BIFROST_MAX_MINUTES` in the workflow, and
`RUNNER_TIMEOUT_MINUTES` in Bifröst, which has to stay the largest of the three.

## Security

The workflow and the runner come from the default branch, so a pull request cannot change them. The
commands, the tests and the installed packages do come from the pull request. Treat the job as a
machine that somebody else controls:

- It has a read-only token, no secrets, and no credentials left in the checkout. Keep it that way.
- Pull requests from forks are not executed at all.
- It runs for the default branch, so hostile code in it could try to write into the Actions cache that
  this branch uses. Do not restore caches in workflows that release or deploy.
- Results are what the code of the pull request says about itself. Someone who may push to the
  repository can forge a green test run, so reviews stay necessary.

## On your own machine

For repositories that are connected by path, Bifröst starts the same program locally. That needs
`ALLOW_LOCAL_RUNNER=true` and is meant for development only.

It creates the files of the exact commit in a temporary folder, links the packages that are installed
for your working copy, and removes the folder afterwards. Uncommitted changes are not part of it. If
the commit asks for other packages than the installed ones, the checks are not run: install them with
the branch checked out and start the checks again.

This is a separate process, **not a sandbox**: the commands of the repository run with your rights and
can read and change whatever you can. Use it only for code that you would also start yourself. The
commands do see an empty home folder and few environment variables, so that they neither use your
logins by accident nor leave files behind. It also means that a check cannot count on downloads that
tools keep there, such as browsers for tests.

When a check ends or runs out of time, everything that it started is stopped. Two kinds of processes
can escape: those that another service starts for the command, such as a scheduled task, and on macOS
also those that detach themselves from it.

The program can be started by hand as well, inside a checkout of the commit that the request names:

```sh
node runner/bifrost-runner.mjs request.json results.json
```

## When it does not work

| Bifröst says                              | What to do                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The workflow was not found                | Copy it to the default branch, not only to a feature branch.                                            |
| The token may not start or read workflows | Give it "Actions: read and write" for this repository. An organisation may also have to approve it.     |
| The run ended before it handed over…      | Open the run on GitHub. Its first red step names the reason.                                            |
| The results do not have the expected form | Copy the current `bifrost-runner.mjs` to the default branch.                                            |
| Commands run without a shell              | Move the command into a script of `package.json`.                                                       |
| A program was not found                   | Install it in the repository, or add a step to the workflow that installs it.                           |
| The installed packages do not match       | Only on your own machine: install the dependencies with the branch checked out.                         |
| No result within 30 minutes               | See "Runs that need longer" above. If GitHub shows no run at all, compare `run-name` with the template. |

Submodules and files in Git LFS are not fetched. If a check needs them, set `submodules` or `lfs` in
the step "Get the commit to check".
