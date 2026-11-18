# Settings repository

The record of every change RepoGate makes, and (if you use it) safe-settings' configuration.

- `.github/repos/<repo>.yml`: safe-settings files, one per repository. RepoGate edits only the entries a request names.
- `repogate/audit/`: one entry per change, denial and expiry.
- `repogate/ledger/`: temporary grants (from Sprint 3).

Keep this repository **private**, and give **write access to administrators only**: anyone who can write here can change access through safe-settings without RepoGate. RepoGate refuses to start if this repository is public.
