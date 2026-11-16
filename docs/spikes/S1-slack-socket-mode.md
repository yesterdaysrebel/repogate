# Spike S1: Slack Socket Mode

- **Task:** S0-04 (#8)
- **Date run:** _to fill_
- **Run by:** _to fill_
- **Versions:** @slack/bolt 4.7.3, Node 22 (container `node:22-alpine`)
- **Code:** [spikes/s1-slack-socket-mode/](../../spikes/s1-slack-socket-mode/)

## Questions and answers

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| 1 | Does a Socket Mode app receive slash commands, modal submissions and button clicks with no public address? | _yes/no_ | Log lines `slash_command`, `modal_submission`, `button_click` |
| 2 | Does it reconnect by itself after a 60-second network drop? How long did it take? | _yes/no_ | Times of `socket_reconnecting` and `socket_connected` |
| 3 | Can the app be created from the manifest without edits? | _yes/no_ | |

## What happens to a command sent while disconnected

_What Slack showed the user (for example "dispatch_failed" or a timeout), and whether it was delivered after reconnection. This sets the error message the product must show._

## Answer

_Pass / fail against the spike's pass line._

## What this changes

_Changes to design record 1 (chat adapter) or the plan, or "none"._

## Event log

```
_paste spike-events.log_
```
