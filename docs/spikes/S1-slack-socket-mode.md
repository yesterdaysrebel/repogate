# Spike S1: Slack Socket Mode

- **Task:** S0-04 (#8)
- **Date run:** 2026-11-17
- **Run by:** owner (Slack actions) and Claude Code (app, network cut, log)
- **Versions:** @slack/bolt 4.7.3, Node 22.23.5 (container `node:22-alpine`)
- **Workspace:** Slack test workspace on the free plan
- **Code:** [spikes/s1-slack-socket-mode/](../../spikes/s1-slack-socket-mode/)

## Questions and answers

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | Does a Socket Mode app receive slash commands, modal submissions and button clicks with no public address? | **Yes** | All three arrived, before and after the network cut (log lines 4–6 and 10–12). The app ran in a container with no inbound port. |
| 2 | Does it reconnect by itself after a 60-second network drop? How long did it take? | **Yes, 6 seconds after the network returned** | Network cut 11:08:07, restored 11:09:07. The app noticed at 11:08:19 (missed pings, 12 s) and was connected again at 11:09:13, with no restart. |
| 3 | Can the app be created from the manifest without edits? | **Yes, with one manual step** | Slack accepted the manifest unchanged, with a warning that Socket Mode needs more setup. That setup is the app-level token (`connections:write`), which a manifest cannot create. |

## What happens to a command sent while disconnected

Slack does not queue it. The user immediately sees:

> /repogate-spike failed because the app did not respond. Please try again or contact the app developer.

The command was not delivered after reconnection. While the app was cut off, the Slack client library logged `getaddrinfo EAI_AGAIN slack.com` every few seconds and recovered on its own once the network returned.

## Answer

**Pass.** All three event types arrive; reconnection happens without a restart; the manifest works without edits.

## What this changes

- **Design record 0004:** no change to the decision. Socket Mode stays the self-hosted default.
- **Install guide (S2-05):** add the step to generate the app-level token with `connections:write`. The manifest cannot do it.
- **Docs and support:** a user who sees "failed because the app did not respond" should retry; if it repeats, the RepoGate container is down or cannot reach Slack. Add this to the troubleshooting page.
- **Health check (self-hosted):** expose the socket state (`connected` / `reconnecting`) on the container's health endpoint, so an orchestrator or monitor sees an outage before users do. Proposed as an acceptance criterion for S1-05.
- **Duplicate events:** none seen in this run, but Socket Mode can re-deliver an event after a reconnect. Handlers must stay idempotent; the job's idempotency key (record 0001) already covers approvals.

## Event log

Slack user IDs replaced with `<tester>`.

```
2026-11-17T11:06:09.494Z socket_connecting
2026-11-17T11:06:09.786Z socket_connected
2026-11-17T11:06:09.786Z app_started
2026-11-17T11:07:33.638Z slash_command user=<tester>
2026-11-17T11:07:46.523Z modal_submission user=<tester> repo=test-repo
2026-11-17T11:08:01.579Z button_click user=<tester> repo=test-repo
2026-11-17T11:08:19.850Z socket_reconnecting
2026-11-17T11:09:12.713Z socket_connecting
2026-11-17T11:09:12.999Z socket_connected
2026-11-17T11:09:44.539Z slash_command user=<tester>
2026-11-17T11:09:51.141Z modal_submission user=<tester> repo=tes-repo
2026-11-17T11:09:52.857Z button_click user=<tester> repo=tes-repo
```
