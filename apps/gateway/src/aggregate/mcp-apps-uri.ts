import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import { exposedUri, splitUri } from "./naming.ts";

function rewriteUri(prefix: string, uri: string): string {
  if (splitUri(uri) !== null) return uri;
  return exposedUri(prefix, uri);
}

function rewriteResourceUriFields(prefix: string, value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => rewriteResourceUriFields(prefix, item));
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    out[key] =
      key === "resourceUri" && typeof child === "string"
        ? rewriteUri(prefix, child)
        : rewriteResourceUriFields(prefix, child);
  }
  return out;
}

function rewriteResourceLinkUri(prefix: string, block: { type: string; [key: string]: unknown }): typeof block {
  if (block.type !== "resource_link" || typeof block.uri !== "string") return block;
  return { ...block, uri: rewriteUri(prefix, block.uri) };
}

export function exposeMcpAppsInTool(prefix: string, tool: Tool): Tool {
  if (!tool._meta) return tool;
  return { ...tool, _meta: rewriteResourceUriFields(prefix, tool._meta) as Tool["_meta"] };
}

export function exposeMcpAppsInCallResult(prefix: string, result: CallToolResult): CallToolResult {
  let next = result;
  if (result._meta) {
    next = { ...next, _meta: rewriteResourceUriFields(prefix, result._meta) as CallToolResult["_meta"] };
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
