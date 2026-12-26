# Connect to Nivra

Reuse the configured Nivra connection. Call `get_instance` to confirm its `mcpUrl` when the destination is uncertain. If no connection is configured, ask for the instance URL.

Use a client that supports MCP `2026-07-28`. A client that only sends the classic `initialize` handshake cannot connect.

Add the instance's HTTPS `/mcp` URL in the client's remote MCP settings. For OAuth the owner signs in and approves the requested access. If the user supplies an API key, store it in the client's credential store and send it as bearer authorization. Keep keys out of URLs, prompts, logs, and project files. Keep an existing working credential unless the user asks to change it.

Discover live tool schemas from the confirmed connection. If the client shows an old catalog after an upgrade, refresh the existing connection and try a new conversation. Confirm the granted scope if a tool is absent.
