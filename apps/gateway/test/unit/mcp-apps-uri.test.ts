import { describe, expect, test } from "bun:test";
import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import { exposeMcpAppsInCallResult, exposeMcpAppsInTool } from "../../src/aggregate/mcp-apps-uri.ts";

describe("mcp apps uri rewrite", () => {
  test("prefixes _meta.ui.resourceUri on tools/list", () => {
    const tool = {
      name: "agents__celebreak_games_ui",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://celebreak/games", extra: { resourceUri: "ui://celebreak/nested" } } }
    } as Tool;
    const exposed = exposeMcpAppsInTool("agents", tool);
    expect(exposed._meta).toEqual({
      ui: { resourceUri: "agents+ui://celebreak/games", extra: { resourceUri: "agents+ui://celebreak/nested" } }
    });
  });

  test("leaves an already prefixed uri alone", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "agents+ui://celebreak/games" } }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({
      ui: { resourceUri: "agents+ui://celebreak/games" }
    });
  });

  test("rewrites tools/call _meta and resource_link content", () => {
    const result: CallToolResult = {
      content: [
        { type: "text", text: "ok" },
        { type: "resource_link", uri: "ui://celebreak/games", name: "Games" }
      ],
      _meta: { ui: { resourceUri: "ui://celebreak/games" } }
    };
    const exposed = exposeMcpAppsInCallResult("agents", result);
    expect(exposed._meta).toEqual({ ui: { resourceUri: "agents+ui://celebreak/games" } });
    expect(exposed.content?.[1]).toEqual({
      type: "resource_link",
      uri: "agents+ui://celebreak/games",
      name: "Games"
    });
  });

  test("passes tools through when _meta is absent", () => {
    const tool = { name: "plain", inputSchema: { type: "object" } } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)).toBe(tool);
  });
});
