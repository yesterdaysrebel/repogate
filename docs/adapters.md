# Writing a chat adapter

RepoGate talks to people through a **chat adapter**. Slack is the first; Microsoft Teams, Mattermost or Discord can be added the same way without touching the core. This page is for someone starting a new adapter.

The contract is the `ChatAdapter` interface in [`src/adapters/chat/index.ts`](../src/adapters/chat/index.ts). Read that file alongside this page: every type is documented there. Design record [0004](decisions/0004-chat-adapter-interface.md) explains why it looks this way.

## Rules

1. **Put the adapter in `src/adapters/<name>/`.** Only the control plane imports it. `src/core`, `src/policy` and `src/agent` may import only `src/adapters/chat`; lint fails otherwise.
2. **Translate, don't decide.** The adapter turns chat events into the interface's events and the core's forms and messages into the chat app's UI. Policy, approvals and identity are the core's job.
3. **Never put chat-app types in the interface.** If the core needs something new, add a chat-neutral type to `src/adapters/chat/index.ts` and implement it in every adapter.
4. **Acknowledge fast.** Chat apps want an answer within a few seconds (Slack: 3). Acknowledge the event, then await the handler. Form submissions are the exception: the handler's `FormResponse` must go back in the acknowledgement, so form handlers only validate and return quickly.
5. **Log no secrets.** Use the logger passed in; tokens in fields named like `token` or `secret` are redacted, but don't log raw payloads.

## What to implement

| Member | Your adapter must |
| --- | --- |
| `name` | Return a short lower-case name, for example `teams`. |
| `start()` / `stop()` | Connect to and disconnect from the chat app. Handlers are registered before `start()`. |
| `onCommand(handler)` | Call `handler` when someone uses the product's command. Split the text into `subcommand` (first word) and `args` (the rest). Pass a `FormTrigger` whose `token` lets `openForm` show a form to that person. |
| `openForm(trigger, form)` | Render `form.fields` (text: single or multi-line; select: a list of choices) with `form.title` and `form.submitLabel`. Keep `form.id` and `form.metadata` so they come back unchanged on submission. |
| `onFormSubmit(handler)` | Call `handler` with the values keyed by field id; omit empty optional fields. If it returns `{ ok: false, errors }`, show each error next to its field (key `_form` for a form-level error) and keep the form open. |
| `postMessage(destination, content)` | Post to a channel, or as a direct message to a user. Render `title`, `text`, `fields` and `status`; use `summary` (or `title`) as the notification text. Return a `MessageRef` you can find again. |
| `postDecision(destination, content, request)` | Like `postMessage`, plus Approve and Deny buttons that carry `request.requestId`. |
| `onDecision(handler)` | Call `handler` when someone clicks Approve or Deny, with the clicking user, the request id and the message. Do not check who clicked; the core does. |
| `updateMessage(ref, content)` | Replace the message's content **and remove its buttons**. |
| `resolveUser(workspaceId, userId)` | Return the user's stable id and display name. Do not try to find their GitHub login; the core links accounts itself. |

### Rendering `status`

Show the status so it can be read at a glance and without colour (for example an emoji or a word in the title):

| `status` | Meaning |
| --- | --- |
| `pending` | Waiting for an approver |
| `approved` / `denied` | An approver decided |
| `applied` | Done on GitHub |
| `refused` | Not allowed by policy |
| `failed` | Allowed, but something went wrong |
| `expired` | Temporary access removed, or a request timed out |
| `info` | Help and notices |

## Identity

Policy decisions use GitHub logins, never chat identities. A person links their chat account to GitHub once (`/repogate link`, using GitHub's device flow). The core stores the link in `IdentityLinks` keyed by `workspaceId` and chat user id. That is why `workspaceId` and `user.id` must be stable: if they change, people must link again.

## Testing your adapter

- **Core behaviour** is already tested with the fake adapter in [`test/fakes/chat.ts`](../test/fakes/chat.ts). You don't need to re-test approvals or policy.
- **Your adapter** needs tests that its translation is right: a chat event becomes the right interface event, and a `Form` or `MessageContent` becomes the right chat payload. Record payloads from the real chat app once and replay them; don't call the real service in unit tests.
- The fake adapter is also a reference implementation: it is short and implements every member.

## Checklist for a new adapter

- [ ] Implements every member of `ChatAdapter`, with no chat-app types leaking out.
- [ ] Acknowledges within the chat app's deadline; form validation errors appear next to fields.
- [ ] Buttons disappear after `updateMessage`.
- [ ] Status readable without colour.
- [ ] No secrets or raw payloads in logs.
- [ ] Translation tests with recorded payloads.
- [ ] A section in the install guide: how to create the app, its permissions, its connection mode.
