# Contributing

Read [AGENTS.md](AGENTS.md), [product scope](PRODUCT.md), and [design guidance](DESIGN.md). During initial development, the owner may push verified changes directly to `main`. External contributors should open a pull request describing the problem, resulting behavior, and relevant validation.

Use Node.js 24 and `npm ci`. Run `npm run ai:assets` once to prepare the pinned model pack before the full local test suite; inference itself never downloads assets. Run the checks in the [testing guide](docs/testing.md). Check desktop and mobile when changing the interface, and Docker persistence when changing storage or packaging. Tests create disposable data outside the repository; never point them at a real installation.

Keep code comments minimal and concise. Preserve the monochrome interface and single-owner model. Do not commit private notes, credentials, generated secrets, recovery codes, or data directories. Put detailed documentation in `docs/`; keep the README focused on getting started.

## Before pushing

Run `npm run verify:push` (types, extension build, lint, formatting, branding and API contract; about two minutes) and the tests for the area you changed with `npx tsx --test tests/<name>.test.ts`. CI repeats these as the `static` job, runs the full suite, and runs the Chromium, Firefox and WebKit browser harnesses in parallel `browser` jobs; those harnesses and the container builds are CI-only checks unless you changed UI behavior. A failed engine job can be rerun on its own.

## Releases

CI verifies every `main` push and pull request. For the first release on a UTC date, wait for CI on the current `main` commit, then push an annotated date tag to trigger [.github/workflows/release.yml](.github/workflows/release.yml):

```sh
git tag -a "v$(date -u +%Y.%m.%d)" -m "Nivra release"
git push origin "v$(date -u +%Y.%m.%d)"
```

The release action requires that exact commit's successful main CI run, builds on native AMD64/ARM64 runners, verifies encrypted and plaintext container onboarding and persistence, and publishes `ghcr.io/harsh-2002/nivra:latest`. The GitHub release lists the commit and immutable image digest and attaches the browser-extension ZIP from that commit. Container verification checks `NIVRA_VERSION` and `NIVRA_COMMIT` in startup logs and Settings. Only `latest` is tagged in the registry. There is one published GitHub release: on a new UTC day, the previous release and tag are retired only after the replacement is public.

For another release on the same UTC date, open **Actions → Release → Run workflow** on `main`, enter today's published tag, and enable **Update today's published tag and release after all checks pass**. The workflow verifies the new `main` commit and both native images before updating that tag, its existing release and `latest`. Do not move the tag by hand. An existing tag can be retried without that option when the source commit is unchanged.

GitHub initially creates GHCR packages as private. On the first publication, the maintainer must change the package's visibility to **Public** in its GitHub package settings. The release action checks anonymous access before publishing the GitHub release; retry its failed publication job after changing visibility. No registry login is required for users.

To verify a source build locally, use disposable container data:

```sh
docker build -t nivra:test .
node scripts/smoke-container.mjs nivra:test
```

The smoke check uses disposable volumes and loopback ports to verify onboarding, backups and persistence. It removes only its test resources.

## Browser extension

`extension/` holds the Chromium extension. Run `npm run extension:build` and load `extension/` with **Load unpacked** in `chrome://extensions`; `npm run extension:typecheck` checks it without writing output. The manifest `key` pins the extension ID that the server accepts; set `NIVRA_EXTENSION_IDS` to a comma-separated list to accept a different ID. The release workflow builds the extension from the verified commit and attaches `nivra-extension-vYYYY.MM.DD.zip` to the single published release with its SHA-256 in the notes; the manifest version is stamped from the tag without zero padding (`v2026.10.05` becomes `2026.10.5`). `npm run extension:package` runs the same manifest and source audit, which fails on any added permission, host permission, content script, web-accessible resource, remote resource or dynamic code. There is no browser-store listing.

## HTTP API

The versioned content API is at `/api/v1`; readiness is at `/health`. The [OpenAPI contract](docs/openapi.json) is maintained in this repository and is not served by the instance. Browser sessions and bearer API keys use the same content services as [MCP](docs/mcp.md). Create a Read or Read & write key in **Settings → API & MCP**; OAuth stays at `/mcp`, which requires MCP `2026-07-28`.

```sh
curl -H 'Authorization: Bearer YOUR_API_KEY' 'http://localhost:3000/api/v1/notes?limit=20'
curl -H 'Authorization: Bearer YOUR_API_KEY' 'http://localhost:3000/api/v1/counts'
curl -H 'Authorization: Bearer YOUR_API_KEY' 'http://localhost:3000/api/v1/search?q=meeting&limit=20'
curl -X POST -H 'Authorization: Bearer YOUR_API_KEY' -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: create-note-001' -d '{"title":"Meeting"}' 'http://localhost:3000/api/v1/notes'
```

Lists return `items` and `next`; pass the cursor as `after` with the same filters. Changes to items with revisions require the current `revision`. Content deletion moves items to Trash; restoring or permanently deleting requires the owner session. File and publication responses include canonical URLs. Queued processing returns `jobs` with IDs, status and lookup URLs. The web app listens to `/api/v1/completions` for session-authenticated SSE invalidations, then reloads affected content. JSON creation retries can use `Idempotency-Key`; multipart uploads and bundle transfers do not support that header.
