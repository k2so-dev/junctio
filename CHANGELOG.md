# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.5] - 2026-12-22

### Added

- **`JUNCTIO_AOT` runs parts of the gateway as programs compiled ahead of time: `sandbox` makes `search` and `execute` up to three times faster at half the memory per run, `all` also halves the gateway's own startup time and memory.** On a 200-tool catalog an `execute` run drops from about 33 ms to 11 ms, on 2,000 tools from 68 ms to 39 ms; with `all` the gateway starts in about 100 ms instead of 200 ms and idles at about 48 MiB instead of 74 MiB. The default stays `off`, Bun's JIT, while the compiler is new; `/health` reports `runtime` for the gateway and `sandbox` for the sandbox. An existing `compose.yml` needs the line `JUNCTIO_AOT: ${JUNCTIO_AOT:-off}` under `environment` before the variable reaches the container. See [Tool modes](docs/tool-modes.md#compiled-runtime).

### Changed

- **The gateway runs on Bun 1.5.0, which takes 10 to 20% less memory and runs compact-mode code up to 10% faster.** The image sets `DO_NOT_TRACK=1`, so Bun never uploads crash reports.
- **The image runs Node.js 22.24.0 and uv 0.14.0**, picking up the December Node security release. uv 0.14 validates wheels more strictly and caches them by content; servers started with `uvx` keep working, and the existing `/cache/uv` is reused as is.
- **The MCP SDK moves to 2.6.0.** A request with invalid parameters for a spec method now gets `-32602` instead of `-32603` from the gateway, as the SDK changed the code it answers with.

## [0.3.4] - 2026-12-19

### Added

- **A third tool mode, hybrid, lists the tools an endpoint calls most next to `search` and `execute`, so a namespace with many tools costs a fraction of full mode without a lookup for the usual ones.** The listed tools are the 15 with the most successful calls over the last 30 days in the endpoint's request log, among the tools the namespace exposes now; every other tool stays reachable through the catalog. A new endpoint starts like compact and fills the list as it is used. Pick it on the endpoint page, as `toolMode: "hybrid"` in the API and the management server, as the default for new endpoints in Settings, or per client with `?tools=hybrid`. The endpoint page now shows how many tools the namespace exposes, from the new `GET /v1/namespaces/:id/tool-count`, and suggests hybrid from 50 tools up; the count reads the catalogs of servers already running and never starts one. See [Tool modes](docs/tool-modes.md).
- **The request log records the size of each call's arguments and result in bytes, and the size of every `tools/list` answer** (`requestBytes`, `responseBytes` in `GET /v1/request-log` and the management server), and the Request log page shows them in two columns. The migration adds two empty columns; rows written before the upgrade have no sizes.

### Changed

- **Results of `execute` reach the model as compact JSON without indentation**, which saves tokens on every structured result. The data is unchanged.

## [0.3.3] - 2026-12-10

### Changed

- **The Tools table in Namespaces loads one page of 50 tools at a time, so a namespace with thousands of tools opens without loading them all into the browser.** Pages are numbered, the filter runs on the gateway across the whole namespace, and the count of exposed tools still covers every tool. Toggling a tool no longer reloads the table. `GET /v1/namespaces/:id/tools` takes optional `page`, `limit` and `search` parameters and then answers with `{ items, total, enabledCount }`; without them it returns the full array as before. Both forms now list tools sorted by exposed name. See [Endpoints](docs/endpoints.md).

## [0.3.2] - 2026-12-03

### Security

- **`cross-spawn` moves to 7.1.2**, closing GHSA-ghv9-86vm-4v8m (CVE-2026-137199), GHSA-w3gc-668g-rf8f (CVE-2026-137197) and GHSA-m6qr-m48x-3xhh (CVE-2026-137198), command and argument injections on Windows. The gateway was not exposed: the image runs on Linux, and upstreams are started with `Bun.spawn`, not the stdio transport of the MCP SDK that pulls `cross-spawn` in.

## [0.3.1] - 2026-11-29

### Fixed

- **MCP Apps load their UI through the gateway.** The UI resource URIs a tool advertises in full mode (`_meta.ui.resourceUri`, the legacy `ui/resourceUri` and the Apps SDK `openai/outputTemplate`) and, in both tool modes, the URIs of `resource_link` and embedded resource blocks in tool results now carry the same `<prefix>+` form as `resources/list`, so a client such as ChatGPT can read them back with `resources/read` instead of failing with `unknown resource`. `http(s)` links stay as they are, since the client opens those itself. `resources/read` now returns its contents under prefixed URIs too, and also accepts a bare upstream URI when exactly one server in the namespace lists it.

## [0.3.0] - 2026-11-26

### Added

- **An endpoint can hand out its tools in compact mode: two tools, `search` and `execute`, instead of every tool of every server.** The model searches the catalog with a line of JavaScript, reads each tool as a TypeScript signature that carries its descriptions, and calls several tools from one short function whose result is the only thing that reaches its context. The code runs in QuickJS compiled to WebAssembly, in a short-lived child process with no network, no file system, a 64 MiB memory cap for the code on top of the catalog, a 64 MiB catalog limit and a 120 second limit. Hidden, renamed and annotated tools, the audit gate, resources, prompts and the request log behave as before, and a tool can still be called directly by its name. See [Tool modes](docs/tool-modes.md).
- **New installations start in compact mode; an upgraded gateway keeps full mode.** The migration sets every existing endpoint to full and the default for new endpoints to full, so no client sees a change until you switch. The mode is set per endpoint on its page or with `toolMode`, the default in Settings → General or with `defaultToolMode`, and a client can override it with `?tools=compact` or `?tools=full` on the URL.

### Security

- **`hono` moves to 4.13.22 and `@hono/node-server` to 2.1.11**, closing GHSA-h7mg-cq63-vhpq, GHSA-4m76-xfj5-7975, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-3gg2-335m-rxc6, GHSA-qv5m-9pm6-hqp3 and GHSA-jpvv-r467-5p4w. The admin API guards every route with wildcard middleware, but no route uses the patterns that let RegExpRouter skip it, so none of these was an authentication bypass in the gateway.
- **`@modelcontextprotocol/sdk` moves to 1.32.2, `@modelcontextprotocol/client`, `core` and `server` to 2.4.0, and `@hono/mcp` to 0.3.5.**
- **The image ships Bun 1.4.5, npm 12.2.3 and uv 0.13.9 on Node 22.23.5**, closing GHSA-c8m5-c952-6cm4 in the rustls copy inside uv, the `undici` and `ip-address` copies bundled inside npm, and the apt advisory in the Debian base. Only `glob` and `minimatch` inside npm stay flagged, as their fixes are new majors npm has not adopted yet; npm only launches `npx` servers. The Node base image is now pinned to an exact version. uv 0.13 downloads Python 3.15 when a server asks for no particular version; servers already cached keep their interpreter.

## [0.2.6] - 2026-10-26

### Security

- **`zod` moves to 4.6.7**, closing CVE-2023-54404 (denial of service through validation of an unbounded array). Every request body the gateway accepts, including the MCP and OAuth endpoints, is validated with zod, so this was reachable.
- **The image is rebuilt on a patched Debian base and ships uv 0.12.19, Bun 1.4.4 and npm 12.2.1**, closing the OpenSSL advisories (CVE-2026-84782 and four medium ones), CVE-2026-104843 and GHSA-2mjx-qc3c-rqvc in uv.
- **`hono` moves to 4.13.13; `body-parser`, `fast-uri`, `ip-address` and `qs` are bumped in the lockfile**, closing CVE-2026-111757, CVE-2026-111181, CVE-2026-110306, CVE-2026-110180 and CVE-2026-111997. None of these code paths is used by the gateway (it does not use `serveStatic` and never imports `express`), the bumps clear the scanner findings.
- **The `undici` and `ip-address` copies bundled inside npm itself stay flagged** until npm ships a release that updates them; npm only launches `npx` servers and never handles gateway traffic.

## [0.2.5] - 2026-10-08

### Security

- **`@modelcontextprotocol/sdk` moves to 1.32.1 and `@modelcontextprotocol/client`, `core` and `server` to 2.3.1**, closing [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h) (the OAuth client could send credentials to an authorization server chosen by the MCP server). Upstream OAuth goes through the client package, so the gateway was exposed when connecting to an untrusted upstream.

## [0.2.4] - 2026-10-06

### Security

- **`proxy-addr` moves to 2.0.8**, closing [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) (IP spoofing via an IPv4-mapped IPv6 trust subnet). It ships transitively through `@modelcontextprotocol/sdk`'s `express` dependency, which the gateway never imports, so the vulnerable code path was not reachable; the version bump closes the self-audit finding regardless.

## [0.2.3] - 2026-10-06

### Fixed

- **The gateway's audit of itself only reports packages the image actually ships.** `bun audit` reads the whole workspace lockfile, so the site and development tooling (`astro`, `drizzle-kit` and what they pull in) showed up as eight advisories, four of them high, against a container that does not contain them, and turned `/health` to `degraded`. Findings are now matched against `node_modules`, and "Audited N packages" counts what is installed.

### Changed

- **The `edge` image tag is no longer updated.** Images are published only for release tags, as `X.Y.Z`, `X.Y` and `latest`; anything pinned to `edge` stays on the last build from `main` and should move to `latest` or a version.

## [0.2.2] - 2026-10-05

### Security

- **The image is rebuilt on current Debian bookworm packages.** It picks up the fixed `perl-base`, `libpcre2-8-0` and `openssl` builds that Trivy flagged, including three critical Perl advisories; none of these are reached by the gateway itself, but they ship in the image. The bundled npm moves to 12.2.0, and the gateway's own `ip-address` and `fast-uri` move to 10.7.3 and 3.1.8.

### Fixed

- **The bundled compose file and the Dokploy, Coolify and Portainer snippets pull the image on every deploy.** Without `pull_policy: always` a platform that redeploys with `docker compose up` kept starting the image it had already cached, so pointing at the `latest` tag never actually updated anything. Automatic restarts are unaffected; only a deliberate deploy talks to the registry. The local build stack overrides the policy so it still builds instead of looking for `junctio:local` on a registry.

## [0.2.1] - 2026-09-16

### Added

- **An endpoint now hands its clients `instructions`.** Until now the prose an upstream server announces about itself was read and thrown away, so a well-documented server arrived as a bare list of tools. The gateway composes one text per namespace: the namespace description first, then a `## <prefix>` section per enabled server. Servers that announce nothing, and quarantined ones, contribute nothing, and an endpoint with nothing to say omits the field as before.
- **What a server contributes can be rewritten per namespace.** The Servers table in Namespaces gained an Instructions column that shows the upstream wording and takes your own instead, with the same revert button the tool descriptions have. The management MCP takes it as the `description` field of `add_namespace_server`: leave it out to keep what is stored, pass null to go back to the upstream text. Existing databases gain the `namespace_servers.description` column at startup, with no manual step.
- **The composed text can be read before a client sees it**, through `GET /v1/namespaces/:id/instructions`, the new `preview_namespace_instructions` tool, or one button on the Namespaces page.
- The sidebar links to the repository, and the version in the status menu links to its releases.

### Fixed

- The audit indicator in the servers table sat below the status as a bare shield icon. It now sits next to it, and advisories, a failed audit and a quarantine read as a compact pill rather than an icon you have to hover to understand.
- The prefix field in Namespaces was the only inline field on the page drawn as a boxed input; it now looks like every other one, borderless until you point at it.

## [0.2.0] - 2026-09-16

### Changed

- The image no longer ships `README.md` and `SECURITY.md` under `/app`; `LICENSE` stays. Documentation-only commits on `main` no longer rebuild the `edge` tag or run the test and image checks.

### Security

- The image ships uv 0.12.15 instead of 0.11.7, which closes an arbitrary file write through entry point names ([GHSA-4gg8-gxpx-9rph](https://github.com/advisories/GHSA-4gg8-gxpx-9rph)) and several denial-of-service bugs in its dependencies. uv 0.12 also rejects wheels that could replace the interpreter and unsupported archive formats.
- The image upgrades npm to 12 instead of keeping the 10.9 bundled with Node 22, and applies Debian security updates at build time. Every image on ghcr is now scanned with Trivy after publishing and weekly; findings land in the repository's Security tab.
- A registry entry can no longer make the install page link to npm or PyPI by putting `npmjs.org` or `pypi.org` somewhere inside a custom registry URL; the host is compared, not the string.

## [0.1.0] - 2026-09-16

First public release.

### Changed

- `JUNCTIO_DATA_DIR` defaults to `./data` instead of `/data`, so a source-tree run no longer tries to write to the filesystem root. The image still sets it to `/data`, which is where the named volume is mounted, so a container deployment is unaffected.

### Security

- `POST /v1/session/setup` now requires `JUNCTIO_ADMIN_TOKEN` when one is configured. A headless deployment that relied on the token no longer leaves the first-run password endpoint open to anyone who can reach it.
- OAuth tokens issued by the built-in authorization server are bound to a resource. `resource` is now required at `/oauth/authorize` per RFC 8707, and the verifier rejects a token whose audience does not match the endpoint. A token minted for one endpoint no longer works on another, nor on the management server.
- Management MCP tools validate every identifier as a UUID, so a tool argument can no longer smuggle a path segment into the REST router and reach an operation the management server does not expose, such as lifting a quarantine.
- The origin check no longer falls back to echoing the `Host` header, which closes a DNS rebinding path to every endpoint with `authMode: "none"`. With `JUNCTIO_BASE_URL` unset only loopback origins matching the host are accepted.
- Every response carries `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy`; API responses are marked `no-store`.
- The session cookie is marked `Secure` behind a TLS-terminating proxy when `JUNCTIO_TRUST_PROXY` is on, not only when `JUNCTIO_BASE_URL` is https.
- `/oauth/authorize` and `/oauth/token` are rate limited. The login limiter dropped its global bucket, which an attacker could use to lock out the real operator.
- With `JUNCTIO_TRUST_PROXY` on, the client address is taken from the right-most `x-forwarded-for` entry, the one the fronting proxy appends, instead of the client-supplied left-most one.
- Refresh token rotation keeps the original grant time, so the 30-day lifetime is now absolute rather than sliding indefinitely.
- Agents can no longer change `runtimePath` or `auditIntervalHours` through the management server, and the settings handler enforces the agent schema rather than trusting the tool definition.
- Encryption keys are derived with scrypt from `JUNCTIO_SECRET` and a random per-database salt instead of a single unsalted SHA-256. The minimum secret length is now 32 characters.
- Links coming from the public registry and from advisory data are rendered only when they are `http:` or `https:`, closing a `javascript:` injection into the admin UI.
- The `enabled` flag can no longer be flipped back on for a server the audit disabled until a fresh audit comes back clean, and editing a server in the UI no longer silently re-enables it.

### Added

- A launch gate: with the audit enabled, a server whose packages have never been checked, or whose last check failed, refuses to start and queues an audit instead of launching unverified code. The gate covers the pool, warm start, crash restart and the test button.
- CVSS v3 vectors from OSV are scored instead of being discarded, so a PyPI advisory carrying only a vector no longer collapses to `unknown`. An unknown severity now ranks as high rather than moderate.
- Biome for linting and formatting, wired into CI.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue and pull request templates, and Dependabot.

### Fixed

- `uvx` and `uv` work on a read-only root filesystem. The image sets `UV_PYTHON_INSTALL_DIR` and `XDG_DATA_HOME` inside `/cache`, without which the PyPI audit engine and every `uvx` server failed in the published configuration.
- A stop and an acquire in flight no longer overlap, which could leave a second process or container running behind the first.
- A server whose transport was closed, typically after a slow handshake, is replaced instead of being handed the same dead transport forever.
- The audit no longer resolves one set of packages while the server runs another: environment variables that redirect package resolution are dropped for audited runtimes.
- A failed lookup against osv.dev is no longer cached for a day as "no vulnerability", and a non-zero `bun audit` exit or an error payload is treated as a failure.
- The quarantine reason is refreshed when the findings change, and lifted quarantines are counted in the run summary.
- Renaming a server checks namespace prefix collisions, and a name containing the tool separator is rejected.
- PyPI and OCI installs from the registry pin the version the registry entry names.
- An unwritable `TMPDIR` is reported as an error at startup instead of passing silently.
- The admin UI handles an expired session, a failed request and a missing clipboard API instead of failing silently; the request log colours slow requests correctly; live server logs keep following past 500 lines.

### Removed

- The plaintext `servers.env` column and its backfill. Server environments have been stored encrypted for several releases.

[Unreleased]: https://github.com/k2so-dev/junctio/compare/v0.3.5...HEAD
[0.3.5]: https://github.com/k2so-dev/junctio/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/k2so-dev/junctio/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/k2so-dev/junctio/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/k2so-dev/junctio/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/k2so-dev/junctio/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/k2so-dev/junctio/compare/v0.2.6...v0.3.0
[0.2.6]: https://github.com/k2so-dev/junctio/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/k2so-dev/junctio/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/k2so-dev/junctio/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/k2so-dev/junctio/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/k2so-dev/junctio/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/k2so-dev/junctio/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/k2so-dev/junctio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/k2so-dev/junctio/releases/tag/v0.1.0
