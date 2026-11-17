# Releases and verifying images

Pushing a tag that starts with `v` runs [the release workflow](../.github/workflows/release.yml). It:

1. Builds the image for `linux/amd64` and `linux/arm64`.
2. Pushes it to `ghcr.io/<owner>/repogate` with the tag name (and the semantic version, for tags like `v1.2.3`).
3. Attaches an SBOM (SPDX) and build provenance to the image.
4. Signs the image digest with [cosign](https://github.com/sigstore/cosign) keyless signing. The signing identity is the release workflow itself, so no signing key exists to leak.

## Verify the signature

Install cosign, then:

```bash
IMAGE=ghcr.io/yesterdaysrebel/repogate:v0.1.0

cosign verify "$IMAGE" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/yesterdaysrebel/repogate/\.github/workflows/release\.yml@refs/tags/v'
```

A valid signature prints the verified claims as JSON and exits 0. Anything else means the image was not built by this repository's release workflow from a version tag; do not run it.

While the repository is private, the image is private too: run `docker login ghcr.io` with a token that can read packages first.

## Read the SBOM

```bash
docker buildx imagetools inspect "$IMAGE" --format '{{ json (index .SBOM "linux/amd64").SPDX }}'
```

## Make a release

```bash
git tag -s v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

The workflow summary shows the pushed tags and the image digest.

## Transparency log

Keyless signing records each signature in Sigstore's public transparency log (Rekor). The entry includes the repository name and the workflow path, and it cannot be deleted. While the product name is not public, signing a release publishes the working name.
