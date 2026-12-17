# Rename `name` to `fullName`: the breaking version

A pull request for the API in `examples/demo-api`. It renames `name` to `fullName` in the
response of `GET /api/users` and `GET /api/users/:id`, in the Mongoose model and, through a
migration, in the stored documents. The unit tests are updated with it.

Everything inside the API repository is green: type check, tests and the migration dry run.
The web app in `examples/demo-web` still reads `user.name`, and nothing in the API repository
can notice that.

## Use it

Copy the three folders over a checkout of the demo API (not this README) and open a pull request:

```sh
cp -r src migrations tests /path/to/demo-api/
```

```powershell
Copy-Item -Recurse -Force src, migrations, tests C:\path\to\demo-api\
```

## Expected result

**BLOCKED**, with both repositories connected.

- One failed contract check per endpoint. Each names the changed line in
  `src/services/userService.ts` and the lines in `UserCard.tsx` and `UserList.tsx` that read
  `name`, and suggests the rename `name → fullName`.
- The migration gets a warning, because it rewrites stored documents. That it runs up and down does not
  change that.
- Passing tests do not lift the block.

The same steps with `../fix` show how to make the change safely.
