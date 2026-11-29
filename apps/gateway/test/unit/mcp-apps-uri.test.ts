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

  test("prefixes a uri that already contains a plus", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://app/view?q=a+b" } }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({
      ui: { resourceUri: "agents+ui://app/view?q=a+b" }
    });
  });

  test("prefixes the legacy flat ui/resourceUri key", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { "ui/resourceUri": "ui://app/legacy" }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({ "ui/resourceUri": "agents+ui://app/legacy" });
  });

  test("normalizes the prefix the same way as resources/list", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://app/main" } }
    } as Tool;
    expect(exposeMcpAppsInTool("My_Agents", tool)._meta).toEqual({ ui: { resourceUri: "my-agents+ui://app/main" } });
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

  test("prefixes the apps sdk openai/outputTemplate key", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { "openai/outputTemplate": "ui://widget/board.html" }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({
      "openai/outputTemplate": "agents+ui://widget/board.html"
    });
  });

  test("rewrites embedded resource uris in tools/call content", () => {
    const result: CallToolResult = {
      content: [{ type: "resource", resource: { uri: "ui://app/inline", mimeType: "text/html", text: "<p>hi</p>" } }]
    };
    expect(exposeMcpAppsInCallResult("agents", result).content?.[0]).toEqual({
      type: "resource",
      resource: { uri: "agents+ui://app/inline", mimeType: "text/html", text: "<p>hi</p>" }
    });
  });

  test("leaves resourceUri keys outside the mcp apps fields alone", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: {
        "io.example/docs": { resourceUri: "https://example.com/docs" },
        nested: { "openai/outputTemplate": "ui://widget/other.html" }
      }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({
      "io.example/docs": { resourceUri: "https://example.com/docs" },
      nested: { "openai/outputTemplate": "ui://widget/other.html" }
    });
  });

  test("keeps a __proto__ key as an own property", () => {
    const meta = JSON.parse('{"ui":{"__proto__":{"resourceUri":"ui://app/x"},"resourceUri":"ui://app/main"}}');
    const tool = { name: "x", inputSchema: { type: "object" }, _meta: meta } as Tool;
    const ui = exposeMcpAppsInTool("agents", tool)._meta?.ui as Record<string, unknown>;
    expect(Object.hasOwn(ui, "__proto__")).toBe(true);
    expect(ui.resourceUri).toBe("agents+ui://app/main");
  });

  test("leaves web uris in tools/call content unprefixed", () => {
    const result: CallToolResult = {
      content: [
        { type: "resource_link", uri: "https://example.com/report.pdf", name: "Report" },
        { type: "resource", resource: { uri: "HTTP://example.com/a.txt", text: "a" } },
        { type: "resource_link", uri: "file:///tmp/out.csv", name: "Out" }
      ]
    };
    expect(exposeMcpAppsInCallResult("agents", result).content?.map((block) => JSON.stringify(block))).toEqual([
      JSON.stringify({ type: "resource_link", uri: "https://example.com/report.pdf", name: "Report" }),
      JSON.stringify({ type: "resource", resource: { uri: "HTTP://example.com/a.txt", text: "a" } }),
      JSON.stringify({ type: "resource_link", uri: "agents+file:///tmp/out.csv", name: "Out" })
    ]);
  });

  test("leaves a web ui uri in tool _meta unprefixed", () => {
    const tool = {
      name: "x",
      inputSchema: { type: "object" },
      _meta: { "openai/outputTemplate": "https://cdn.example/widget.html", ui: { resourceUri: "ui://app/main" } }
    } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)._meta).toEqual({
      "openai/outputTemplate": "https://cdn.example/widget.html",
      ui: { resourceUri: "agents+ui://app/main" }
    });
  });

  test("passes tools through when _meta is absent", () => {
    const tool = { name: "plain", inputSchema: { type: "object" } } as Tool;
    expect(exposeMcpAppsInTool("agents", tool)).toBe(tool);
  });
});
