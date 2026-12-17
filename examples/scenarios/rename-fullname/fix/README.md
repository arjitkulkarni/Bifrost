# Rename `name` to `fullName`: the compatible version

The same change as `../breaking`, made in a way that existing consumers survive. The API
responds with `fullName` and keeps `name` as a deprecated alias with the same value, so
`examples/demo-web` works before and after it switches to the new field. A test keeps the two
values equal. The model and the migration are the same as in the breaking version.

## Use it

Copy the three folders (not this README) over a checkout of the demo API, or over the branch
that already holds the breaking version. Both give the same files:

```sh
cp -r src migrations tests /path/to/demo-api/
```

```powershell
Copy-Item -Recurse -Force src, migrations, tests C:\path\to\demo-api\
```

## Expected result

**READY_WITH_WARNINGS**, once type check, tests and the migration check have passed. Until they
have run the result is INCOMPLETE.

- Both contract checks pass: every field the web app reads is still in the response.
- The one remaining warning is the migration, because it rewrites stored documents. Instances
  of the old version that are still running would look for `name` in the database.

Remove the alias in a later pull request, when no consumer reads `name` any more.
