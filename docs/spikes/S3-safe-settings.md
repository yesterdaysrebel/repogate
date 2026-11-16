# Spike S3: safe-settings compatibility

- **Task:** S0-06 (#10)
- **Date run:** _to fill_
- **Run by:** _to fill_
- **safe-settings version:** _release or commit_
- **Organization:** _Team test org (trial)_
- **Runbook:** [spikes/s3-safe-settings/RUNBOOK.md](../../spikes/s3-safe-settings/RUNBOOK.md)

## Questions and answers

| # | Question | Case | Want | Result | Time to take effect |
| --- | --- | --- | --- | --- | --- |
| 1 | Does safe-settings ignore `repogate/ledger/` in the settings repository? | 1 | yes | _ | – |
| 2 | Does it keep a collaborator or team change the bot made and also committed to the safe-settings files? | 3 | keeps it | _ | – |
| 3 | Does it remove a temporary grant written only to our ledger? | 2 | removes it (expected) | _ | _ |
| 4 | Does it keep a temporary grant written into its own files, and remove it when the entry is deleted? | 3, 4 | keeps, then removes | _ | _ (push event or full sync?) |
| 4b | When the entry is changed back to the earlier permission, is prior access restored rather than removed? | 4 | restored | _ | _ |
| 5 | Does committing before applying cause a race where safe-settings applies first? Is that harmful? | 5 | harmless | _ | – |

## Race test (case 5)

| Try | Gap between commit and API call | Who applied first | API response | End state |
| --- | --- | --- | --- | --- |
| 1 | none | _ | _ | _ |
| 2 | 5 s | _ | _ | _ |
| 3 | 30 s | _ | _ | _ |
| 4 | none | _ | _ | _ |
| 5 | 5 s | _ | _ | _ |

## Answer

_Pass or fail against the spike's pass line: questions 1, 2 and 4 behave as needed; question 5 is harmless or has a workaround._

## What this changes

_Changes to design record 5 (temporary access) and the executor. In particular: whether expiry can rely on safe-settings removing the grant, or must also call the API; and any API error the executor must treat as success._
