# Workflows for n8n

Bifröst sends signed events and has an API with keys, so any tool that speaks HTTP can work with it.
These two workflows are a start for [n8n](https://n8n.io). Import them with "Import from file".

| File                        | What it does                                                                      |
| --------------------------- | --------------------------------------------------------------------------------- |
| `blocked-pull-request.json` | Receives an event, checks its signature and sends a message to your chat.         |
| `background-work.json`      | Calls Bifröst every five minutes, for hosts without a process that stays running. |

## A message for every blocked pull request

1. Import the file and open the node "Event from Bifröst". Copy its production URL.
2. In Bifröst, open Automations and add a webhook with this URL and the event `pull_request.blocked`.
   Copy the secret, which is shown only once.
3. Paste the secret into the node "Check the signature".
4. Enter the address of your chat in "Send the message". Slack, Mattermost and Rocket.Chat accept
   `{ "text": "..." }` at an incoming webhook.
5. Activate the workflow, then choose "Send a test" in Bifröst.

A self-hosted n8n has to allow the module that the check needs: `NODE_FUNCTION_ALLOW_BUILTIN=crypto`.
n8n Cloud allows it already.

The workflow answers only after the message was sent. When the chat is down, n8n answers with an error
and Bifröst tries again: after 10 seconds, 1, 5 and 30 minutes, and 2 hours. A receiver that must not
act twice can remember the header `X-Bifrost-Delivery`, which stays the same for every attempt.

## Background work without a running server

On a serverless host nothing runs between two requests, so a retry that is due in five minutes needs
somebody to ask for it. Create an API key with the scope `jobs:sweep`, and in n8n a credential of the
type "Header Auth" with the name `Authorization` and the value `Bearer <your key>`. Choose it in the
node "Start waiting jobs" and enter the address of your API.

## What was tested

The code of "Check the signature" runs in the test suite of the API against requests that the API has
really signed (`apps/api/test/automations.n8n.test.ts`). The workflows were written against the node
versions in the n8n source, but they were not run inside of n8n yet.
