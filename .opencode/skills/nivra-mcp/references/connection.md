# Connect to Nivra

Confirm the instance URL with the user if none is configured. Check `opencode mcp list`; reuse an existing connection whose `get_instance.mcpUrl` matches. Do not replace a working bearer connection with OAuth unless requested.

Use a client that supports MCP `2026-07-28`. A client that only sends the classic `initialize` handshake cannot connect.

For a new connection, run `opencode mcp add nivra --url https://nivra.example/mcp` with the confirmed HTTPS URL. Add `--global` only when requested. OpenCode uses OAuth by default; the owner signs in and approves consent from `/mcps`. **Connected** alone does not prove OAuth is in use. Keep authorization headers, tokens, and secrets out of logs, prompts, and project files.

Discover the live tool schema before using a tool. If ChatGPT lists an old catalog, refresh the existing plugin and start a new conversation. Use [OpenCode's MCP guide](https://opencode.ai/docs/mcp-servers) for other client settings.
