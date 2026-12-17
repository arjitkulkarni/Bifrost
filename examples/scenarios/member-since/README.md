# Add `memberSince`: a change that breaks nobody

A pull request for the API in `examples/demo-api`. The user responses get one more field, taken
from the creation date that the database already stores. Nothing is renamed or removed.

`npm run demo:setup` puts it on the branch `member-since` of the example API.

## Expected result

**READY**, once type check and tests have passed. Until they have run the result is INCOMPLETE.

- The contract checks pass: the web app reads none of the fields that changed.
