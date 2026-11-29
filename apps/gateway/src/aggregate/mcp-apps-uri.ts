import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import { exposedUri } from "./naming.ts";

const FLAT_URI_KEYS = new Set(["ui/resourceUri", "openai/outputTemplate"]);
const WEB_URI = /^https?:/i;

function exposedLinkUri(prefix: string, uri: string): string {
  return WEB_URI.test(uri) ? uri : exposedUri(prefix, uri);
}

function rewriteUiFields(prefix: string, value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => rewriteUiFields(prefix, item));
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === "resourceUri" && typeof child === "string"
        ? exposedLinkUri(prefix, child)
        : rewriteUiFields(prefix, child)
    ])
  );
}

function rewriteMeta(prefix: string, meta: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(meta).map(([key, child]) => {
      if (key === "ui") return [key, rewriteUiFields(prefix, child)];
      if (FLAT_URI_KEYS.has(key) && typeof child === "string") return [key, exposedLinkUri(prefix, child)];
      return [key, child];
    })
  );
}

function rewriteResourceLinkUri(prefix: string, block: { type: string; [key: string]: unknown }): typeof block {
  if (block.type === "resource_link" && typeof block.uri === "string") {
    return { ...block, uri: exposedLinkUri(prefix, block.uri) };
  }
  const resource = block.resource;
  if (block.type === "resource" && typeof resource === "object" && resource !== null && "uri" in resource) {
    const uri = resource.uri;
    if (typeof uri === "string") return { ...block, resource: { ...resource, uri: exposedLinkUri(prefix, uri) } };
  }
  return block;
}

export function exposeMcpAppsInTool(prefix: string, tool: Tool): Tool {
  if (!tool._meta) return tool;
  return { ...tool, _meta: rewriteMeta(prefix, tool._meta) as Tool["_meta"] };
}

export function exposeMcpAppsInCallResult(prefix: string, result: CallToolResult): CallToolResult {
  let next = result;
  if (result._meta) {
    next = { ...next, _meta: rewriteMeta(prefix, result._meta) as CallToolResult["_meta"] };
  }
  if (result.content?.length) {
    next = {
      ...next,
      content: result.content.map((block) =>
        typeof block === "object" && block !== null && "type" in block
          ? rewriteResourceLinkUri(prefix, block as { type: string; [key: string]: unknown })
          : block
      ) as CallToolResult["content"]
    };
  }
  return next;
}
