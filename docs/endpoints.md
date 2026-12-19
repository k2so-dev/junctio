# Endpoints

## Aggregation

Tools from an upstream are exposed as `<prefix>__<tool>`. The prefix defaults to the server name and is set per namespace membership; the separator is global. Name collisions are rejected when you save the configuration, not at request time. Per namespace you can hide a tool, rename it, rewrite its description or add annotations.

How the tools reach a client depends on the endpoint's tool mode. Full lists every exposed tool; compact, the default on a new installation, gives the client `search` and `execute` instead and keeps the list on the gateway. See [Tool modes](tool-modes.md).

Resources are prefixed in the URI scheme, so `mock://readme` from a server prefixed `alpha` becomes `alpha+mock://readme`. The same form is used wherever a tool points at a resource: the MCP Apps UI URI in a tool's `_meta` (`ui.resourceUri`, `ui/resourceUri`, `openai/outputTemplate`) and the URIs of `resource_link` and embedded resource blocks in tool results, so a client can pass them straight to `resources/read`. `http` and `https` links are left untouched because the client fetches them directly. A bare upstream URI is still accepted by `resources/read` when exactly one server in the namespace lists it, so a client that skipped the prefix keeps working; if several servers list it, use the prefixed form.

An endpoint also answers with `instructions`, the prose a client reads before it calls anything. It is composed rather than written: the namespace description first, then one `## <prefix>` section per enabled server carrying the instructions that server announced on connect. A server that announces nothing contributes no section, a quarantined one is left out, and when nothing contributes the field is omitted entirely. Per namespace membership you can replace what a server says with your own text, which is what the Instructions column in Namespaces edits; clearing it goes back to the upstream wording. `GET /v1/namespaces/:id/instructions` and the `preview_namespace_instructions` tool of [the management server](management-mcp.md) return the composed text, and the Namespaces page previews it behind one button.

The Tools table in Namespaces loads up to 50 tools at a time, with numbered pages. The filter searches tool names, server names, and descriptions across the namespace. The count of exposed tools reflects the entire namespace.

The admin API at `GET /v1/namespaces/:id/tools` accepts optional `page` (one-based, defaults to 1), `limit` (1–100, defaults to 50), and `search` (up to 200 characters) parameters. With any of these parameters, it returns `{ items, total, enabledCount }`. The total counts matching tools and `enabledCount` counts enabled tools across the namespace. Requests without these parameters return the full array for compatibility. Both forms list tools sorted by exposed name. `enabledCount` also counts tools of disabled or quarantined members; `GET /v1/namespaces/:id/tool-count` returns `{ exposed, complete }`, the number of tools an endpoint of the namespace actually lists in full mode, which is the figure the endpoint page shows next to the tool modes. It counts from the catalogs the gateway already holds and never starts a server, so `complete` is `false` while the gateway has not yet fetched the tools of a member, for instance after a restart before any client has used it.

A dead upstream does not take the rest down. `tools/list` queries every server in parallel with a five second per-server timeout and returns what it has.

## Authentication

An endpoint accepts `none`, `api_key`, `oauth` or `any`.

API keys are sent as `Authorization: Bearer jn_...` or `X-API-Key`. Only an argon2id hash is stored and the key is shown once. A key can be bound to a single endpoint. The query parameter form is off unless you enable it for clients that cannot send headers.

An endpoint can cap requests per minute. The budget is counted per API key, or per client address when the endpoint needs no key, and a request over the limit gets a 429 with `Retry-After`. Zero means no limit.

**The gateway is its own authorization server.** You do not need an identity provider. Set `JUNCTIO_BASE_URL`, switch an endpoint to OAuth, and a browser client can connect: the gateway publishes RFC 8414 metadata, accepts RFC 7591 dynamic client registration, runs authorization code with PKCE and issues its own tokens. This is what claude.ai and Claude Desktop connectors need, because they cannot send an API key header.

Every authorization stops at a consent screen that requires the admin password. Registering a client grants nothing on its own. Access tokens live one hour, refresh tokens thirty days and rotate on every use, and a client secret never expires. Revoke a client from Settings and its tokens die with it.

If you already run Keycloak, Authentik, Auth0 or similar, set `JUNCTIO_OAUTH_ISSUER` instead. The gateway then stops being an authorization server and validates your provider's JWTs against its JWKS, checking that the audience matches the endpoint URL.

Either way the discovery documents under `/.well-known/` are served **only** for endpoints whose auth mode includes OAuth, and for [the management server](management-mcp.md) when it is switched on; anything else returns 404. A 401 always carries a correct `WWW-Authenticate` header with the resource metadata URL.

## Protocol

Streamable HTTP, stateless: no `Mcp-Session-Id`, no session state to lose across restarts. The gateway speaks both protocol eras on the same URL. A `2026-07-28` client sends its version and capabilities in `_meta` on every request and never calls `initialize`; a `2025-11-25` or `2025-06-18` client gets the classic handshake, served per request. The check runs on the `initialize` body and on the `MCP-Protocol-Version` header.

Each endpoint declares the oldest revision it accepts, and a new one accepts **`2026-07-28` only**. That refuses the handshake era outright, which is what a modern-only client fleet wants; a client stuck on an older revision gets `-32022 Unsupported protocol version` naming the revisions the endpoint does accept. Every refusal is logged, and the endpoint page lists the revisions its clients actually spoke and warns when it is turning someone away, so lowering the minimum is an informed decision rather than a guess.

Upstreams are negotiated the same way. The gateway probes each server once with `server/discover`, talks `2026-07-28` to servers that answer, and falls back to `initialize` for everything else. A stdio server that dies on the probe is respawned and spoken to as legacy from then on; the verdict is cached for a day and dropped when the server config changes. The negotiated revision is shown on the server page and in the connection test.

Legacy SSE is never exposed; it is spoken only to upstreams configured as `sse`. `Origin` is checked on every POST. JSON-RPC batching is not supported, matching the specification.

## Client compatibility

Verified by hand before each release.

| Client | Version | Status |
|---|---|---|
| Claude Code | | verified, API key and OAuth |
| Codex | | verified, API key and OAuth |
| Cursor | | pending |
| Claude Desktop | | verified, OAuth |
| claude.ai connector | | verified, OAuth |
