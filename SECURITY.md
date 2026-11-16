# Security policy

RepoGate changes access to GitHub organizations, so we treat security reports as our highest priority. Security fixes are always free, in every edition.

## Reporting a vulnerability

Please do not report security problems in public issues, discussions or pull requests.

Report privately using GitHub's **Report a vulnerability** button on this repository's **Security** tab. This creates a private advisory that only the maintainers can see.

Please include:

- What the problem is and what an attacker could do with it.
- Steps to reproduce, or a proof of concept.
- The version or commit affected.
- Whether you would like to be credited.

## What happens next

- We acknowledge your report within 3 working days.
- We confirm whether it is a vulnerability, and how severe, within 10 working days.
- We agree a disclosure date with you. Our default is 90 days from the report, or sooner once a fix is released.
- We credit you in the advisory unless you ask us not to.

## Supported versions

Before 1.0, only the latest release receives security fixes. After 1.0, the latest minor release of each supported major version does.

## Scope

In scope: the RepoGate code in this repository, its container images and its Helm chart.

Out of scope: vulnerabilities in GitHub, Slack or other third-party services themselves; findings that need an already-compromised host or administrator account; denial of service by flooding.

## Our security design

The threat model will be published in `docs/security/` and kept current. It describes what the GitHub Apps can do, where credentials live, and how the policy file is protected.
