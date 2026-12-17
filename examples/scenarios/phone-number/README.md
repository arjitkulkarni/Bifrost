# Show a phone number: the break that starts in the web app

A pull request for the web app in `examples/demo-web`. The user card shows `user.phone`, and the
type and the test stub are extended to match. The API has never sent that field.

Everything inside the web repository is green, because its tests answer with the response the web
app expects. On the page the number would be empty.

`npm run demo:setup` puts it on the branch `phone-number` of the example web app.

## Expected result

**BLOCKED**, with both repositories connected. The contract check names the line in
`UserCard.tsx` that reads `phone` and the response in `src/services/userService.ts` without it.
