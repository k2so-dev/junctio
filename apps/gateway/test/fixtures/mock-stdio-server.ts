import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const name = Bun.env.MOCK_NAME ?? "mock-stdio";
const crashAfterMs = Number(Bun.env.MOCK_CRASH_AFTER_MS ?? "0");
const exitImmediately = Bun.env.MOCK_EXIT_IMMEDIATELY === "1";
const silentExit = Bun.env.MOCK_SILENT_EXIT === "1";
const garbageStdout = Bun.env.MOCK_GARBAGE_STDOUT === "1";

if (Bun.env.MOCK_IGNORE_SIGTERM === "1") process.on("SIGTERM", () => undefined);

if (silentExit) process.exit(1);

if (exitImmediately) {
  process.stderr.write("mock server refusing to start\n");
  process.exit(2);
}

if (garbageStdout) {
  process.stdout.write("Usage: mock-server <package>\n");
  process.exit(3);
}

const instructions = Bun.env.MOCK_INSTRUCTIONS;

const server = new McpServer({ name, version: "1.0.0" }, instructions ? { instructions } : undefined);

server.registerTool(
  "echo",
  {
    title: "Echo",
    description: "Echoes the provided message",
    inputSchema: { message: z.string() }
  },
  async ({ message }) => ({ content: [{ type: "text", text: `${name}: ${message}` }] })
);

server.registerTool(
  "add",
  {
    title: "Add",
    description: "Adds two numbers",
    inputSchema: { a: z.number(), b: z.number() },
    annotations: { readOnlyHint: true }
  },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] })
);

server.registerTool(
  "whoami",
  {
    title: "Who am I",
    description: "Returns the value of the MOCK_TOKEN environment variable",
    inputSchema: {}
  },
  async () => ({ content: [{ type: "text", text: Bun.env.MOCK_TOKEN ?? "none" }] })
);

if (Bun.env.MOCK_RICH === "1") {
  server.registerTool(
    "fail",
    { description: "Always fails", inputSchema: { reason: z.string().optional() } },
    async ({ reason }) => ({ content: [{ type: "text", text: reason ?? "it broke" }], isError: true })
  );

  server.registerTool("pixel", { description: "Returns a one pixel image", inputSchema: {} }, async () => ({
    content: [
      { type: "text", text: "here is a pixel" },
      {
        type: "image",
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
      }
    ]
  }));

  server.registerTool(
    "stats",
    {
      description: "Counts the words of a text",
      inputSchema: { text: z.string().describe("Text to count") },
      outputSchema: { words: z.number(), chars: z.number() },
      annotations: { readOnlyHint: true }
    },
    async ({ text }) => {
      const result = { words: text.split(/\s+/).filter(Boolean).length, chars: text.length };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    }
  );

  server.registerTool("sleep", { description: "Waits", inputSchema: { ms: z.number() } }, async ({ ms }) => {
    await Bun.sleep(ms);
    return { content: [{ type: "text", text: `slept ${ms}` }] };
  });
}

server.registerResource("readme", "mock://readme", { title: "Readme", mimeType: "text/plain" }, async (uri) => ({
  contents: [{ uri: uri.href, text: `readme of ${name}` }]
}));

if (Bun.env.MOCK_UI === "1") {
  const uiUri = "ui://mock/app";
  server.registerTool(
    "ui_app",
    {
      title: "UI App",
      description: "MCP App with a ui resource",
      inputSchema: {},
      _meta: { ui: { resourceUri: uiUri } }
    },
    async () => ({
      content: [{ type: "text", text: "rendered" }],
      _meta: { ui: { resourceUri: uiUri } }
    })
  );
  server.registerResource("ui_app", uiUri, { title: "UI App", mimeType: "text/html" }, async () => ({
    contents: [{ uri: uiUri, text: "<html>mock app</html>" }]
  }));
}

server.registerPrompt(
  "greet",
  { title: "Greet", description: "Greets a person", argsSchema: { who: z.string() } },
  ({ who }) => ({ messages: [{ role: "user", content: { type: "text", text: `Hello ${who}` } }] })
);

if (Bun.env.MOCK_EXIT_ON_PROBE === "1") {
  server.server.fallbackRequestHandler = async (request) => {
    if (request.method === "server/discover") process.exit(4);
    throw new Error(`unknown method ${request.method}`);
  };
}

process.stderr.write(`mock server ${name} ready\n`);

if (crashAfterMs > 0) {
  setTimeout(() => process.exit(3), crashAfterMs);
}

await server.connect(new StdioServerTransport());
