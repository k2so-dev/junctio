import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { hotToolNames } from "../../src/compact/hot.ts";
import { requestLog } from "../../src/db/schema.ts";
import {
  connectClient,
  seedApiKey,
  seedEndpoint,
  seedNamespace,
  seedStdioServer,
  startHarness,
  type Harness
} from "../helpers.ts";

let harness: Harness;

beforeEach(async () => {
  harness = await startHarness();
});

afterEach(async () => {
  await harness.stop();
});

async function setup(toolMode: "full" | "hybrid" = "full") {
  const serverId = await seedStdioServer(harness.core, { name: "mock" });
  const namespaceId = seedNamespace(harness.core, "default", [{ serverId }]);
  const endpointId = seedEndpoint(harness.core, { slug: "default", namespaceId, toolMode });
  return { token: await seedApiKey(harness.core, endpointId), endpointId };
}

function text(result: { content?: unknown }): string {
  const blocks = (result.content ?? []) as { type: string; text?: string }[];
  return blocks.map((block) => block.text ?? "").join("\n");
}

async function toolNames(token: string): Promise<string[]> {
  const client = await connectClient(`${harness.url}/mcp/default?tools=hybrid`, token);
  const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
  await client.close();
  return names;
}

describe("hybrid tool mode", () => {
  test("lists the tools this endpoint calls most next to search and execute", async () => {
    const { token } = await setup();
    expect(await toolNames(token)).toEqual(["execute", "search"]);

    const client = await connectClient(`${harness.url}/mcp/default?tools=hybrid`, token);
    expect(text(await client.callTool({ name: "mock__add", arguments: { a: 2, b: 3 } }))).toBe("5");
    const run = await client.callTool({
      name: "execute",
      arguments: { code: 'async () => tools.mock__echo({ message: "hi" })' }
    });
    expect(text(run)).toBe("mock: hi");
    await client.close();

    expect(await toolNames(token)).toEqual(["execute", "mock__add", "mock__echo", "search"]);
  });

  test("a hybrid tools/list reads each server catalog once", async () => {
    const { token } = await setup();
    const client = await connectClient(`${harness.url}/mcp/default?tools=hybrid`, token);
    const pool = harness.core.pool;
    const original = pool.safeCatalog.bind(pool);
    let reads = 0;
    pool.safeCatalog = (serverId) => {
      reads += 1;
      return original(serverId);
    };
    await client.listTools();
    await client.close();
    expect(reads).toBe(1);
  });

  test("the request log records the sizes of a call", async () => {
    const { token } = await setup();
    const client = await connectClient(`${harness.url}/mcp/default?tools=full`, token);
    await client.listTools();
    await client.callTool({ name: "mock__echo", arguments: { message: "hi" } });
    await expect(client.callTool({ name: "nope__missing", arguments: { a: 1 } })).rejects.toThrow();
    await client.close();
    const listed = harness.core.db
      .select()
      .from(requestLog)
      .all()
      .find((row) => row.method === "tools/list");
    expect(listed?.responseBytes).toBeGreaterThan(100);
    const call = harness.core.db
      .select()
      .from(requestLog)
      .all()
      .find((row) => row.tool === "mock__echo");
    expect(call?.requestBytes).toBe(16);
    expect(call?.responseBytes).toBeGreaterThan(20);
    const failed = harness.core.db
      .select()
      .from(requestLog)
      .all()
      .find((row) => row.tool === "nope__missing");
    expect(failed?.status).toBe("error");
    expect(failed?.requestBytes).toBe(7);
    expect(failed?.responseBytes).toBeNull();
  });

  test("tools that are no longer listed do not take hot slots", async () => {
    const { endpointId } = await setup();
    const row = (tool: string) => ({
      endpointId,
      serverId: null,
      method: "tools/call",
      tool,
      protocol: null,
      durationMs: 1,
      status: "ok" as const,
      errorCode: null
    });
    harness.core.db
      .insert(requestLog)
      .values([...Array.from({ length: 5 }, () => row("old__gone")), row("mock__echo")])
      .run();
    expect(hotToolNames(harness.core.db, endpointId, ["mock__echo", "mock__add"], 1)).toEqual(["mock__echo"]);
  });

  test("an endpoint set to hybrid serves hybrid without the query parameter", async () => {
    const { token } = await setup("hybrid");
    const client = await connectClient(`${harness.url}/mcp/default`, token);
    expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual(["execute", "search"]);
    expect(text(await client.callTool({ name: "mock__add", arguments: { a: 1, b: 1 } }))).toBe("2");
    expect(client.getInstructions()).toStartWith("The tools this endpoint calls most are listed directly");
    await client.close();
  });
});
