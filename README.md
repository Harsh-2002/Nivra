# Nivra

**Your thoughts, together.**

Nivra brings notes, journals, tasks, bookmarks and files into one quiet workspace. Plan with Calendar and Kanban, organize with smart tagging, find things with keyword or semantic search, and connect your agents through MCP.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/overview-mobile-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/images/overview-mobile.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/overview.webp">
  <img alt="Nivra Overview with tasks, upcoming events and recent workspace items, using demonstration content" src="docs/images/overview.webp">
</picture>

- **Write:** rich-text notes, reusable templates, daily/weekly/monthly journals, linked tasks, drawings and attachments.
- **Plan:** dated and scheduled tasks, checklists, recurrence, Kanban boards, calendar events, and push reminders.
- **Read and collect:** bookmarks with link previews and reading state; searchable artifacts with background OCR and thumbnails.
- **Books:** read PDF, EPUB, Markdown, text, HTML, DOCX and CBZ in a private library with progress, highlights and notes.
- **Pages:** make a private interactive page from self-contained HTML. Compatible browser uploads also keep the original in Artifacts. Only the owner can publish a saved Page revision.
- **Capture:** save through Quick, or review shared links and passages through the supported PWA share menu and browser bookmarklet.
- **Collect responses:** build and publish forms with text, choices, amounts and file uploads; review versioned responses, summaries and CSV/JSON exports.
- **Organize and find:** optional smart tagging uses your existing tags and examples you approve. Review suggestions by default, or opt into automatic tagging, where recurring topics can become reusable tags. Optional semantic search finds related content by meaning alongside keyword search, including extracted document and OCR text.
- **Connect:** [MCP](docs/mcp.md) at `/mcp` requires protocol `2026-07-28`. Use OAuth or an API key with read-only or read/write access.
- **Keep it yours:** one owner, passkey or password login, optional TOTP, encryption at rest and encrypted backups. Use the browser or install the PWA. Editing requires a connection.

Smart tagging and semantic search are currently in preview on `main`.

See the [website](https://harsh-2002.github.io/Nivra/) for more workflows.
See [Books and Reader migration](docs/architecture.md#books-and-reader-migration) for importing an existing reading library.
See [architecture](docs/architecture.md#writing-journals-and-linked-tasks) for writing and task behavior, and [capture](docs/architecture.md#capture) for share flows.

## Get started with Docker

Run the published image with Docker. For unreleased changes, use a [source build](CONTRIBUTING.md).

```sh
docker run -d --name nivra \
  --restart unless-stopped --init \
  -p 3000:3000 \
  -v nivra-data:/data \
  ghcr.io/harsh-2002/nivra:latest
```

Open **<http://localhost:3000>** and complete onboarding. The data volume holds the database, local files and generated keys. Docker selects AMD64 or ARM64 automatically.

For Compose, use [docker-compose.yaml](docker-compose.yaml) and run `docker compose up -d`.

For HTTPS behind a reverse proxy, add `-e NIVRA_PUBLIC_URL=https://notes.example.com` to `docker run`, or with Compose:

```sh
NIVRA_PUBLIC_URL=https://notes.example.com docker compose up -d
```

Change the host port with `-p 3001:3000`, or `NIVRA_PORT=3001` in Compose. Complete onboarding before exposing the installation, and save the recovery code. Passkeys and notifications require HTTPS or localhost.

Upgrade with `docker compose pull && docker compose up -d`. Back up first and keep the existing data volume. Releases use `vYYYY.MM.DD` with one active release and the Docker tag `latest`. The running release and commit are printed when the server starts (`docker logs nivra`) and shown in **Settings → System → Version**, where **Check for updates** compares them with the latest GitHub release when you ask.

## Browser extension

A Chrome-compatible extension (Chrome, Edge, Brave) saves the current page to your Nivra in one click and shows whether the bookmark was new or already saved. Use **Add note** or **Edit details** to add a note, collection or tags. Install it from the latest release:

1. Download `nivra-extension-<version>.zip` from the [latest release](https://github.com/Harsh-2002/Nivra/releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the unzipped folder.
3. Click the Nivra icon, enter your instance address, and approve the connection on your own Nivra sign-in page.

The extension never sees your password. You can revoke it any time in **Settings → API & MCP**. It is not in a browser store, so update it by repeating these steps after a new release. See [Browser extension](docs/architecture.md#browser-extension) for permissions and security.

## Configuration

All three deployment settings are optional. Copy [.env.example](.env.example) to `.env` when needed.

| Variable                    | Default                          | Purpose                                       |
| --------------------------- | -------------------------------- | --------------------------------------------- |
| `NIVRA_PORT`                | `3000`                           | Host port published by Compose.               |
| `NIVRA_PUBLIC_URL`          | Address saved during setup       | Explicit public origin for a reverse proxy.   |
| `NIVRA_ENCRYPTION_KEY_FILE` | Generated key in the data volume | Mounted external key containing 32 raw bytes. |

Encryption defaults on and is chosen once during onboarding. **Settings → System** manages storage, upload limits, backups and smart features. **Settings → Account → Single sign-on** configures Pocket ID or another OpenID Connect provider; link the owner account before using the sign-in button. S3 files and backups can share one connection and bucket. See [architecture and recovery](docs/architecture.md) for storage details.

The container runs as `nivra` (UID/GID 1000), listens on port 3000 and stores persistent data in `/data`. For a host directory:

```yaml
volumes:
  - /srv/nivra:/data
```

The directory must be writable by UID 1000. Mount an external encryption key read-only and set `NIVRA_ENCRYPTION_KEY_FILE` to its container path. Reverse proxies must preserve the host and serve Nivra at the domain root; subpath hosting is unsupported.

## Development

Nivra is built with Next.js, TypeScript, shadcn/ui, Tailwind CSS, BlockNote, SQLite/FTS5, Drizzle and Better Auth.

Requires **Node.js 24** and npm. From a cloned checkout:

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run ai:assets # Prepare the pinned model for AI tests; Docker bundles it
npm run dev
```

Open <http://localhost:3000>. Install FFmpeg on the host for video thumbnails; Docker includes it. For hot reload behind a domain, set `NIVRA_PUBLIC_URL` and forward WebSocket upgrades through the proxy.

```sh
npm run typecheck
npm run lint
npm run format:check
npm run verify:branding
npm run verify:api
npm test
npm run build
```

To build the browser extension from source, run `npm run extension:build`, then load the `extension/` folder with **Load unpacked**. `npm run extension:package` checks the release archive.

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidance and API examples.

[Architecture and recovery](docs/architecture.md) · [MCP](docs/mcp.md) · [OpenAPI contract](docs/openapi.json) · [Testing](docs/testing.md)

MIT licensed. See [LICENSE](LICENSE) and [third-party notices](docs/third-party.md).
