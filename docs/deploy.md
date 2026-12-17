# Deploying

You need a MongoDB, for example a free cluster of MongoDB Atlas, and an address with https, so that
GitHub can deliver its events.

| Setting             | Value                                                                            |
| ------------------- | -------------------------------------------------------------------------------- |
| `MONGODB_URI`       | Connection string of the database                                                |
| `JWT_ACCESS_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `ENCRYPTION_KEY`    | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`       |
| `APP_URL`           | The address under which people open Bifröst                                      |

In production the server does not start while one of them is missing. Keep `ENCRYPTION_KEY`: without it
the stored tokens cannot be read any more. All other settings are explained in
[.env.example](../.env.example).

## On a host with a process that stays running

```sh
npm ci
npm run build
NODE_ENV=production PORT=8080 npm start
```

This one process serves the web app and the API and does the background work. `GET /api/health` says
that it is alive, `GET /api/ready` that the database answers as well.

For more load, set `WORKER_MODE=external` for this process and start `npm run worker` next to it, as
often as you like.

## On Vercel

[vercel.json](../vercel.json) contains the whole setup: the web app as static files, and the API as one
function.

1. Import the repository as one project. Leave the build settings as they are.
2. Set `MONGODB_URI`, `JWT_ACCESS_SECRET` and `ENCRYPTION_KEY` as environment variables, and
   `NODEJS_HELPERS=0`, so that the signature of a webhook is checked over the original bytes. `APP_URL`
   is only needed if it should differ from the address of the project.
3. Allow access from everywhere in the network settings of the database (`0.0.0.0/0`), because functions
   have no fixed address. The password is what protects it then.
4. Let something call `POST /api/v1/jobs/sweep` every few minutes, with an API key that has the scope
   `jobs:sweep`. Nothing runs on this host between two requests, so a retry would otherwise wait for the
   next visitor. There is a [workflow for n8n](../automations/n8n/README.md), and any other scheduler
   works too. The one of Vercel only runs once a day on the free plan.

A function may run for 300 seconds on the free plan, and a request may have 4.5 MB.

## Afterwards

1. Open `/api/ready`. It says `ready`.
2. Register. The first account of an organisation is its owner. Everybody can register, and everybody
   gets an organisation of their own, so nobody sees your data.
3. Connect GitHub and a repository, as described in [setup.md](setup.md).
4. Open **Settings, System**. It shows whether the queue moves.
