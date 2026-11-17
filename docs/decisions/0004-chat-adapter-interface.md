# 0004: Chat adapter interface

- **Status:** Accepted at Gate A, 2026-11-17 ([note](../gates/A.md)).
- **Date:** 2026-11-16
- **Task:** S0-07 (#11)

## Context

Slack comes first, but Microsoft Teams is likely to be requested by Enterprise buyers. The request and approval flow must not depend on Slack's types, so that a second chat app is an adapter, not a rewrite.

Self-hosted installs should need no public address. Cloud serves many workspaces from one public endpoint.

## Options considered

1. **Write against Bolt directly.** Fastest for Slack; every later chat app becomes a rewrite of the flow. Rejected.
2. **A small adapter interface owned by the core (chosen).** The core works with requests, forms and approval messages; the adapter turns them into Slack blocks and back.
3. **A general chat framework (for example a multi-platform bot library).** Adds a dependency whose abstractions don't match our forms and buttons. Rejected.

## Decision

### Operations every adapter implements

| Operation | Purpose |
| --- | --- |
| `onCommand(handler)` | Receive the user's command (`/repogate access`, `/repogate repo`, …) with the chat user and channel |
| `openForm(trigger, form)` | Show a form described in core terms: text fields, choices, durations, with validation errors |
| `onFormSubmit(handler)` | Receive the values of a submitted form |
| `postApproval(target, request, actions)` | Post a request with Approve and Deny buttons to the approvers' channel or by direct message |
| `onAction(handler)` | Receive a button click with the clicking user |
| `updateMessage(ref, content)` | Change an approval message to its result (approved, denied, expired, failed) |
| `notify(user or channel, content)` | Post confirmations, refusals and expiry notices |
| `resolveUser(chatUserId)` | Return the chat user's display name and stable ID |

Message content is passed in core terms (title, fields, status); each adapter renders it. Handlers must acknowledge within the chat app's deadline (3 seconds for Slack), so the adapter acknowledges first and the core does slow work afterwards.

### Linking chat users to GitHub logins

Every policy check is done on GitHub logins, so each chat user is linked once to a GitHub login:

- The first time someone uses RepoGate, the bot asks them to run `/repogate link`. This starts GitHub's **device flow** for the access app: the bot shows a code, the person enters it at github.com/login/device, and RepoGate learns their login from the resulting user token, then discards the token.
- Device flow needs no callback URL, so it works for self-hosted installs with no public address. It must be switched on in the access app's settings ("Enable Device Flow"). App manifests cannot set it, so the install guide (S2-05) includes this step.
- The link is stored (chat workspace, chat user ID, GitHub login, linked at). Unlinking or a change of GitHub login needs the user to link again.
- Approvers are linked the same way; the agent checks the approver's GitHub team membership itself (record 0001).

Matching by email address was considered and rejected: GitHub emails are often private or differ from the work email, and a wrong match grants access to the wrong person.

### Where people talk to RepoGate (amended 17 Nov 2026, owner's decision)

People use RepoGate **inside the app's own chat** (Slack: the app's Messages tab). No channel is needed.

- They type `create-repo`, `link` or `help` there; a leading `/repogate` or `/` is accepted. The `/repogate` slash command also works, anywhere.
- Replies and later updates arrive in the same app chat.
- Chat apps only open a form in response to a click or a slash command, not a typed message. So a typed command that needs a form gets an **Open form** button; the click opens the form.
- **Approval requests go to each approver's own app chat** (S2-03), not to a shared channel. A channel can be added later as an option.

### Slack connection modes

| Edition | Mode | Why |
| --- | --- | --- |
| Community, Enterprise | Socket Mode | Outbound WebSocket only; no public address or certificate needed |
| Cloud | HTTPS endpoint with request signature check | One endpoint for many workspaces; Socket Mode is not allowed for apps in the Slack Marketplace |

Both modes use the same Bolt handlers; only the receiver differs.

## Consequences

- The Slack adapter lives in `src/adapters/slack/`; the interface in `src/adapters/chat/`. The core never imports Slack types.
- Linking adds one step the first time; the onboarding message must make it quick.
- A Teams adapter later needs: commands, adaptive-card forms and buttons, and its own user IDs. The interface above covers all of these.

## How we would know this is wrong

- Spike S1 shows Socket Mode drops events or doesn't reconnect by itself. (Then self-hosted needs an HTTPS endpoint, which raises the install effort.)
- Building the Teams adapter needs changes to the core flow, not only a new adapter.
- More than 1 in 5 first-time users abandon at the linking step in the alpha.

## Spike S1 results (Gate A)

- A command sent while the app is disconnected fails immediately in Slack ("failed because the app did not respond") and is not delivered later. The troubleshooting guide explains this, and the health endpoint reports the socket state.
- The manifest works without edits; the app-level token (`connections:write`) is created by hand, as an install-guide step.
- The app reconnected by itself 6 seconds after a 60-second network drop.
