import { count } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import type { ToolMode } from "@junctio/schema";
import { loadConfig, type Config } from "../src/config.ts";
import { createCore, type Core, type CoreOptions } from "../src/core.ts";
import { createApp } from "../src/server/app.ts";
import { setLogLevel } from "../src/log.ts";
import { apiKeys, endpoints, namespaceServers, namespaces, servers } from "../src/db/schema.ts";
import { createApiKey } from "../src/auth/downstream/apikey.ts";
import { randomId } from "../src/crypto.ts";
import type { RemoteJwtVerifier } from "../src/auth/downstream/jwt.ts";

setLogLevel("error");

export const MOCK_STDIO = new URL("./fixtures/mock-stdio-server.ts", import.meta.url).pathname;

export type Harness = {
  core: Core;
  config: Config;
  url: string;
  stop(): Promise<void>;
};

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    JUNCTIO_SECRET: "test-secret-value-0123456789abcdef",
    JUNCTIO_DATA_DIR: "/tmp/junctio-test",
    LOG_LEVEL: "error",
    ...overrides
  });
}

export async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
}

export type HarnessOptions = {
  verifier?: RemoteJwtVerifier | null;
  env?: Record<string, string>;
  withBaseUrl?: boolean;
  refreshIntervalMs?: number;
  fetchImpl?: typeof fetch;
  registryTimeoutMs?: number;
  audit?: CoreOptions["audit"];
  sandbox?: CoreOptions["sandbox"];
};

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "junctio-test-"));
  const port = options.withBaseUrl ? await freePort() : 0;
  const config = testConfig({
    JUNCTIO_DATA_DIR: dir,
    ...(options.withBaseUrl ? { JUNCTIO_BASE_URL: `http://127.0.0.1:${port}` } : {}),
    ...(options.env ?? {})
  });
  const core = createCore({
    config,
    dbFile: join(dir, "junctio.db"),
    ...(options.refreshIntervalMs !== undefined ? { refreshIntervalMs: options.refreshIntervalMs } : {}),
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.registryTimeoutMs !== undefined ? { registryTimeoutMs: options.registryTimeoutMs } : {}),
    ...(options.audit !== undefined ? { audit: options.audit } : {}),
    ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {})
  });
  const app = createApp({ core, verifier: options.verifier ?? null, publicDir: null });
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: (request, bunServer) => app.fetch(request, { ip: bunServer.requestIP(request)?.address ?? null })
  });
  return {
    core,
    config,
    url: `http://127.0.0.1:${server.port}`,
    async stop() {
      await server.stop(true);
      await core.shutdown();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

export async function seedStdioServer(
  core: Core,
  options: { name?: string; env?: Record<string, string>; idleTimeoutSec?: number; fixture?: string } = {}
): Promise<string> {
  const id = randomId();
  const env = {
    PATH: Bun.env.PATH ?? "/usr/bin",
    HOME: Bun.env.HOME ?? "/tmp",
    MOCK_NAME: options.name ?? "mock",
    ...(options.env ?? {})
  };
  core.db
    .insert(servers)
    .values({
      id,
      name: options.name ?? "mock",
      transport: "stdio",
      runtime: "custom",
      args: ["bun", options.fixture ?? MOCK_STDIO],
      envEnc: await core.cipher.encrypt(JSON.stringify(env)),
      cwd: null,
      url: null,
      headersEnc: null,
      authMode: "none",
      oauthScope: null,
      enabled: true,
      warm: false,
      idleTimeoutSec: options.idleTimeoutSec ?? 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    .run();
  return id;
}

export async function seedHttpServer(
  core: Core,
  options: {
    name: string;
    url: string;
    authMode?: "none" | "header" | "oauth";
    transport?: "http" | "sse";
    headers?: Record<string, string>;
  }
): Promise<string> {
  const id = randomId();
  core.db
    .insert(servers)
    .values({
      id,
      name: options.name,
      transport: options.transport ?? "http",
      runtime: "custom",
      args: [],
      cwd: null,
      url: options.url,
      headersEnc: options.headers ? await core.cipher.encrypt(JSON.stringify(options.headers)) : null,
      authMode: options.authMode ?? "none",
      oauthScope: null,
      enabled: true,
      warm: false,
      idleTimeoutSec: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    .run();
  return id;
}

export function seedNamespace(
  core: Core,
  name: string,
  members: { serverId: string; prefix?: string; description?: string }[],
  description: string | null = null
): string {
  const id = randomId();
  core.db.insert(namespaces).values({ id, name, description, createdAt: Date.now() }).run();
  for (const member of members) {
    core.db
      .insert(namespaceServers)
      .values({
        namespaceId: id,
        serverId: member.serverId,
        prefix: member.prefix ?? null,
        description: member.description ?? null,
        enabled: true
      })
      .run();
  }
  return id;
}

export function seedEndpoint(
  core: Core,
  options: {
    slug: string;
    namespaceId: string;
    authMode?: "none" | "api_key" | "oauth" | "any";
    protocolMin?: string;
    toolMode?: ToolMode;
  }
): string {
  const id = randomId();
  core.db
    .insert(endpoints)
    .values({
      id,
      slug: options.slug,
      namespaceId: options.namespaceId,
      authMode: options.authMode ?? "api_key",
      protocolMin: options.protocolMin ?? "2025-06-18",
      rateLimit: { perMinute: 0 },
      toolMode: options.toolMode ?? "full",
      enabled: true,
      createdAt: Date.now()
    })
    .run();
  return id;
}

export async function seedApiKey(
  core: Core,
  endpointId: string | null,
  options: { expiresAt?: number | null } = {}
): Promise<string> {
  const { token } = await createApiKey(core.db, {
    name: "test",
    endpointId,
    expiresAt: options.expiresAt ?? null
  });
  return token;
}

export function keyCount(core: Core): number {
  return core.db.select({ total: count() }).from(apiKeys).get()?.total ?? 0;
}

export async function withHarness<T>(options: HarnessOptions, fn: (harness: Harness) => Promise<T>): Promise<T> {
  const harness = await startHarness(options);
  try {
    return await fn(harness);
  } finally {
    await harness.stop();
  }
}

export function adminApi(target: Harness | (() => Harness)): (path: string, init?: RequestInit) => Promise<Response> {
  let cookie = "";
  return async (path, init = {}) => {
    const harness = typeof target === "function" ? target() : target;
    const headers = new Headers(init.headers);
    if (cookie) headers.set("cookie", cookie);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(`${harness.url}/api${path}`, { ...init, headers });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0] ?? cookie;
    return response;
  };
}

export async function connectClient(
  url: string,
  token: string | null,
  mode: VersionNegotiationMode = "legacy"
): Promise<Client> {
  const client = new Client(
    { name: "test-client", version: "1.0.0" },
    { capabilities: {}, versionNegotiation: { mode } }
  );
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : undefined
  });
  await client.connect(transport);
  return client;
}

export const MOCK_STDIO_MODERN = new URL("./fixtures/mock-stdio-modern.ts", import.meta.url).pathname;
