# Answers of the real API

These files were recorded from a running API, not written by hand. One organisation connected the two
example repositories (`npm run demo:setup`) and went through every state a pull request can have.
Only folder names of the computer and parts of secrets were replaced.

Use them in tests through `index.ts`, which gives each one its type from `@bifrost/shared`:

```ts
import { reports, repositories } from '@/testing/fixtures';
fakeApi({ 'GET /pull-requests/:id': reports.blocked });
```

Never edit a file to make a test pass. Make a changed copy in the test instead. All times are from
15 December 2026, so anything that depends on "just now" needs a copy with a new time.

| Report               | What happened                                                              |
| -------------------- | -------------------------------------------------------------------------- |
| `blocked`            | A renamed field that the web app reads. Two failed contract checks.        |
| `checking`           | The same pull request earlier: static checks are in, the runner works.     |
| `checkingNewCommit`  | After the fix was pushed: no score yet, the decision before is BLOCKED.    |
| `readyWithWarnings`  | The fix. One warning about the migration, no approval yet.                 |
| `approved`, `merged` | The same one later.                                                        |
| `ready`              | A field was added. Nothing that reads the API is affected.                 |
| `blockedConsumer`    | The web app starts to read a field that the API never sends.               |
| `incomplete`         | Two required checks could not run, because a package is not installed.     |
| `docsOnly`           | Only a text file changed, so nothing had to run.                           |
| `failed`             | The repository could not be read. No decision, and `pipelineError` is set. |
