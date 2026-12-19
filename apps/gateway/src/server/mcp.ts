import { Hono } from "hono";
import {
  createMcpHandler,
  isLegacyRequest,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  WebStandardStreamableHTTPServerTransport
} from "@modelcontextprotocol/server";
import { latestProtocolVersion, protocolVersions, ToolMode } from "@junctio/schema";
import type { Core } from "../core.ts";
import { VERSION } from "../config.ts";
import type { EndpointRow } from "../db/schema.ts";
import {
  authenticateEndpoint,
  challengeHeader,
  endpointBySlug,
  type JwtVerifier
} from "../auth/downstream/middleware.ts";
import { byteSize, recordRequest } from "./requestlog.ts";
import { checkOrigin } from "./origin.ts";
import { EndpointLimiter, clientAddress } from "./ratelimit.ts";
import type { AppEnv } from "./env.ts";
import { UpstreamError } from "../upstream/types.ts";
import { buildCatalog } from "../compact/catalog.ts";
import { compactInstructions, compactTools } from "../compact/describe.ts";
import { compactCatalog, isCompactTool, runCompactTool } from "../compact/handler.ts";
import { hotToolNames, hybridInstructions } from "../compact/hot.ts";

export type McpRouteOptions = {
  core: Core;
  verifier: JwtVerifier | null;
};

const SOFT_ERRORS = new Set(["quarantined", "disabled", "audit_pending", "audit_error"]);

const LEGACY_PROTOCOL = "2025-03-26";
const MODERN_PROTOCOL = latestProtocolVersion;

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.clone().json();
  } catch {
    return undefined;
  }
}

function requestedMethod(body: unknown): string | null {
  const message = (Array.isArray(body) ? body[0] : body) as { method?: unknown } | undefined;
  return typeof message?.method === "string" ? message.method : null;
}

function requestedProtocol(request: Request, body: unknown): string | null {
  const header = request.headers.get("mcp-protocol-version");
  if (header) return header.trim();
  const message = (Array.isArray(body) ? body[0] : body) as
    | { method?: unknown; params?: { protocolVersion?: unknown } }
    | undefined;
  if (message?.method !== "initialize") return null;
  const version = message.params?.protocolVersion;
  return typeof version === "string" ? version : LEGACY_PROTOCOL;
}

async function serveLegacy(
  core: Core,
  endpoint: EndpointRow,
  request: Request,
  body: unknown,
  protocol: string | null,
  mode: ToolMode
): Promise<Response> {
  const server = await buildServer(core, endpoint, request, body, protocol, mode);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    void transport.close().catch(() => undefined);
    void server.close().catch(() => undefined);
  }
}

export function jsonRpcError(
  status: number,
  code: number,
  message: string,
  headers: Record<string, string> = {},
  data?: unknown
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code, message, ...(data === undefined ? {} : { data }) }, id: null }),
    {
      status,
      headers: { "content-type": "application/json", ...headers }
    }
  );
}

const HANDSHAKE_METHODS = new Set(["initialize", "server/discover"]);

export function requestedToolMode(request: Request, endpoint: EndpointRow): ToolMode | null {
  const value = new URL(request.url).searchParams.get("tools");
  if (value === null || value === "") return endpoint.toolMode;
  const parsed = ToolMode.safeParse(value);
  return parsed.success ? parsed.data : null;
}

async function handshakeInstructions(core: Core, endpoint: EndpointRow, mode: ToolMode): Promise<string | undefined> {
  const instructions = await core.aggregator.instructions(endpoint.namespaceId);
  if (mode === "hybrid") return hybridInstructions(instructions);
  return mode === "compact" ? compactInstructions(instructions) : instructions;
}

async function buildServer(
  core: Core,
  endpoint: EndpointRow,
  httpRequest: Request,
  body: unknown,
  protocol: string | null,
  mode: ToolMode
): Promise<Server> {
  const method = requestedMethod(body);
  const instructions =
    method !== null && HANDSHAKE_METHODS.has(method) ? await handshakeInstructions(core, endpoint, mode) : undefined;
  const server = new Server(
    { name: "junctio", version: VERSION },
    {
      capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
      ...(instructions ? { instructions } : {})
    }
  );
  const { aggregator } = core;
  const namespaceId = endpoint.namespaceId;

  server.setRequestHandler("tools/list", async () => {
    const started = Date.now();
    const tools =
      mode === "compact"
        ? compactTools(await compactCatalog(core, namespaceId), aggregator.separator, core.sandbox.defaults)
        : mode === "hybrid"
          ? await hybridTools(core, endpoint)
          : (await aggregator.listTools(namespaceId)).map((item) => item.tool);
    recordRequest(core, {
      endpointId: endpoint.id,
      serverId: null,
      method: "tools/list",
      tool: null,
      protocol,
      durationMs: Date.now() - started,
      status: "ok",
      errorCode: null,
      responseBytes: byteSize({ tools })
    });
    return { tools };
  });

  server.setRequestHandler("tools/call", async (request, ctx) => {
    const started = Date.now();
    const name = request.params.name;
    if (mode !== "full" && isCompactTool(name)) {
      return runCompactTool(
        { core, endpoint, protocol, signal: AbortSignal.any([ctx.mcpReq.signal, httpRequest.signal]) },
        name,
        request.params.arguments as Record<string, unknown> | undefined
      );
    }
    try {
      const { result, serverId } = await aggregator.callTool(
        namespaceId,
        name,
        request.params.arguments as Record<string, unknown> | undefined
      );
      recordRequest(core, {
        endpointId: endpoint.id,
        serverId,
        method: "tools/call",
        tool: name,
        protocol,
        durationMs: Date.now() - started,
        status: result.isError ? "error" : "ok",
        errorCode: result.isError ? "tool_error" : null,
        requestBytes: byteSize(request.params.arguments),
        responseBytes: byteSize(result)
      });
      return result;
    } catch (error) {
      const code = error instanceof UpstreamError ? error.code : "upstream_error";
      const soft =
        error instanceof UpstreamError && SOFT_ERRORS.has(error.code)
          ? { content: [{ type: "text" as const, text: error.message }], isError: true }
          : undefined;
      recordRequest(core, {
        endpointId: endpoint.id,
        serverId: error instanceof UpstreamError ? error.serverId || null : null,
        method: "tools/call",
        tool: name,
        protocol,
        durationMs: Date.now() - started,
        status: "error",
        errorCode: code,
        requestBytes: byteSize(request.params.arguments),
        responseBytes: byteSize(soft)
      });
      if (error instanceof UpstreamError && error.code === "unknown_tool") {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message);
      }
      if (soft) return soft;
      throw error;
    }
  });

  server.setRequestHandler("resources/list", async () => ({
    resources: await aggregator.listResources(namespaceId)
  }));

  server.setRequestHandler("resources/templates/list", async () => ({
    resourceTemplates: await aggregator.listResourceTemplates(namespaceId)
  }));

  server.setRequestHandler("prompts/list", async () => ({
    prompts: await aggregator.listPrompts(namespaceId)
  }));

  server.setRequestHandler("prompts/get", async (request) => {
    const { result } = await aggregator.getPrompt(
      namespaceId,
      request.params.name,
      request.params.arguments as Record<string, string> | undefined
    );
    return result;
  });

  server.setRequestHandler("resources/read", async (request) => {
    const { result } = await aggregator.readResource(namespaceId, request.params.uri);
    return result;
  });

  return server;
}

export function createMcpRoute(options: McpRouteOptions): Hono<AppEnv> {
  const { core } = options;
  const app = new Hono<AppEnv>();
  const limiter = new EndpointLimiter();

  const serveModern = async (
    endpoint: EndpointRow,
    request: Request,
    body: unknown,
    protocol: string | null,
    mode: ToolMode
  ): Promise<Response> => {
    const handler = createMcpHandler(() => buildServer(core, endpoint, request, body, protocol, mode), {
      legacy: "reject",
      onerror: (error) => core.logger.error("mcp request failed", { endpoint: endpoint.slug, error: String(error) })
    });
    return await handler.fetch(request, body === undefined ? undefined : { parsedBody: body });
  };

  app.all("/:slug", async (c) => {
    const request = c.req.raw;
    const slug = c.req.param("slug");

    if (request.method !== "POST") {
      return jsonRpcError(405, -32000, "only POST is supported, this gateway is stateless", { allow: "POST" });
    }

    const originError = checkOrigin(request, core.config.baseUrl);
    if (originError) return jsonRpcError(403, -32000, originError);

    const endpoint = endpointBySlug(core.db, slug);
    if (!endpoint?.enabled) return jsonRpcError(404, -32001, "endpoint not found");

    const audience = `${core.config.baseUrl ?? new URL(request.url).origin}/mcp/${endpoint.slug}`;
    const auth = await authenticateEndpoint(core.db, endpoint, request, options.verifier, audience);
    if (!auth.ok) {
      return jsonRpcError(auth.status, -32001, auth.description, {
        "www-authenticate": challengeHeader(endpoint, core.config.baseUrl, auth.error, auth.description)
      });
    }

    const quotaKey = auth.key
      ? `key:${auth.key.id}`
      : auth.claims
        ? `sub:${auth.claims.subject}`
        : `addr:${clientAddress(request, { ip: c.env.ip, trustProxy: core.config.trustProxy })}`;
    const quota = limiter.check(endpoint.id, endpoint.rateLimit?.perMinute ?? 0, quotaKey);
    if (!quota.allowed) {
      return jsonRpcError(429, -32000, "rate limit exceeded for this endpoint", {
        "retry-after": String(quota.retryAfterSec)
      });
    }

    const mode = requestedToolMode(request, endpoint);
    if (mode === null) return jsonRpcError(400, -32602, "the tools query parameter must be compact, full or hybrid");

    const body = await readBody(request);
    const protocol = requestedProtocol(request, body);
    if (protocol !== null && protocol < endpoint.protocolMin) {
      const supported = protocolVersions.filter((version) => version >= endpoint.protocolMin);
      recordRequest(core, {
        endpointId: endpoint.id,
        serverId: null,
        method: requestedMethod(body) ?? "unknown",
        tool: null,
        protocol,
        durationMs: 0,
        status: "error",
        errorCode: "unsupported_protocol"
      });
      return jsonRpcError(
        400,
        ProtocolErrorCode.UnsupportedProtocolVersion,
        `endpoint requires protocol version ${endpoint.protocolMin} or newer, client offered ${protocol}`,
        {},
        { supported, requested: protocol }
      );
    }

    try {
      if (endpoint.protocolMin < MODERN_PROTOCOL && (await isLegacyRequest(request, body))) {
        return await serveLegacy(core, endpoint, request, body, protocol, mode);
      }
      return await serveModern(endpoint, request, body, protocol, mode);
    } catch (error) {
      core.logger.error("mcp request failed", { endpoint: slug, error: String(error) });
      return jsonRpcError(500, -32603, "internal error");
    }
  });

  return app;
}

async function hybridTools(core: Core, endpoint: EndpointRow) {
  const { aggregator } = core;
  const { tools, notes } = await aggregator.overview(endpoint.namespaceId);
  const listed = tools.map((item) => item.tool);
  const hot = new Set(
    hotToolNames(
      core.db,
      endpoint.id,
      listed.map((tool) => tool.name)
    )
  );
  return [
    ...listed.filter((tool) => hot.has(tool.name)),
    ...compactTools(buildCatalog(tools, notes), aggregator.separator, core.sandbox.defaults)
  ];
}
