import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { buildGatewayProgram, checkGatewayProgram, checkSandboxProgram } from "../../scripts/build-aot.ts";
import {
  APP_DIR,
  aotPrograms,
  gatewayHop,
  type HopContext,
  programsFor,
  sourceFingerprint,
  workspaceRoot
} from "../../src/aot.ts";
import { createCore, databaseFile } from "../../src/core.ts";
import { VERSION } from "../../src/version.ts";
import {
  connectClient,
  freePort,
  seedApiKey,
  seedEndpoint,
  seedNamespace,
  seedStdioServer,
  testConfig
} from "../helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "junctio-gateway-aot-"));
const program = join(dir, "junctio.aot");
const SECRET = "test-secret-value-0123456789abcdef";

beforeAll(async () => {
  await buildGatewayProgram(program);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the hop to the compiled gateway", () => {
  const install = join(dir, "install");
  const nested = join(install, "apps", "gateway");
  const outside = join(dir, "outside");
  const installed = join(install, "junctio.aot");
  mkdirSync(nested, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(install, "bun.lock"), "");
  writeFileSync(installed, "");

  const context = (overrides: Partial<HopContext> = {}): HopContext => ({
    mode: "all",
    runtime: "jit",
    execArgv: [],
    execPath: "/usr/local/bin/bun",
    cwd: nested,
    appDir: install,
    program: installed,
    ...overrides
  });

  test("programs are named after the junctio version, the bun build and the sources", () => {
    const build = `${VERSION}-${Bun.version}-${Bun.revision.slice(0, 12)}-${sourceFingerprint(APP_DIR!)}`;
    expect(aotPrograms()).toEqual({
      gateway: join(APP_DIR!, "apps", "gateway", "dist", "aot", `junctio-${build}.aot`),
      sandbox: join(APP_DIR!, "apps", "gateway", "dist", "aot", `sandbox-child-${build}.aot`)
    });
  });

  test("no programs match when the sources cannot be read", () => {
    const broken = join(dir, "broken");
    mkdirSync(join(broken, "tsconfig.json"), { recursive: true });
    writeFileSync(join(broken, "bun.lock"), "");
    expect(programsFor(broken)).toBeNull();
    expect(programsFor(null)).toBeNull();
  });

  test("a change to the sources or the lockfile changes the fingerprint", () => {
    const source = join(install, "apps", "gateway", "src", "core.ts");
    const schema = join(install, "packages", "schema", "src", "index.ts");
    const lock = join(install, "bun.lock");
    mkdirSync(join(install, "apps", "gateway", "src", "cli"), { recursive: true });
    mkdirSync(join(install, "packages", "schema", "src"), { recursive: true });
    mkdirSync(join(install, "apps", "gateway", "dist"), { recursive: true });
    writeFileSync(source, "export const core = 1;");
    writeFileSync(schema, "export const schema = 1;");
    writeFileSync(join(install, "packages", "schema", "package.json"), "{}");
    writeFileSync(join(install, "tsconfig.base.json"), "{}");
    const before = sourceFingerprint(install);
    expect(sourceFingerprint(install)).toBe(before);

    writeFileSync(join(install, "apps", "gateway", "dist", "notes.txt"), "built");
    expect(sourceFingerprint(install)).toBe(before);

    const changed = (edit: () => void, undo: () => void) => {
      edit();
      const after = sourceFingerprint(install);
      undo();
      expect(sourceFingerprint(install)).toBe(before);
      return after;
    };
    const seen = new Set([
      before,
      changed(
        () => writeFileSync(source, "export const core = 2;"),
        () => writeFileSync(source, "export const core = 1;")
      ),
      changed(
        () => writeFileSync(schema, "export const schema = 2;"),
        () => writeFileSync(schema, "export const schema = 1;")
      ),
      changed(
        () => writeFileSync(lock, "{}"),
        () => writeFileSync(lock, "")
      ),
      changed(
        () => writeFileSync(join(install, "tsconfig.base.json"), '{"compilerOptions":{}}'),
        () => writeFileSync(join(install, "tsconfig.base.json"), "{}")
      ),
      changed(
        () => writeFileSync(join(install, "apps", "gateway", "src", "cli", "index.ts"), ""),
        () => rmSync(join(install, "apps", "gateway", "src", "cli", "index.ts"))
      )
    ]);
    expect(seen.size).toBe(6);
  });

  test("finds the install directory from below and nothing outside it", () => {
    expect(workspaceRoot(nested)).toBe(install);
    expect(workspaceRoot(outside)).toBeNull();
  });

  test("replaces the process with the program when everything is in place", () => {
    expect(gatewayHop(["serve"], context())).toEqual({
      command: ["/usr/local/bin/bun", "--aot-program-file", installed, "serve"]
    });
    expect(gatewayHop([], context({ cwd: install }))).toEqual({
      command: ["/usr/local/bin/bun", "--aot-program-file", installed]
    });
  });

  test("stays put unless all is asked for, and never hops twice", () => {
    for (const mode of [undefined, "off", "sandbox", "ALL"])
      expect(gatewayHop(["serve"], context({ mode }))).toBeNull();
    expect(gatewayHop(["serve"], context({ runtime: "aot" }))).toBeNull();
  });

  test("says why it stays on jit", () => {
    const reason = (overrides: Partial<HopContext>) => {
      const hop = gatewayHop(["serve"], context(overrides));
      return hop !== null && "skipped" in hop ? hop.skipped : null;
    };
    expect(reason({ execArgv: ["--watch"] })).toBe("the gateway was started with --watch");
    expect(reason({ execArgv: ["--smol", "--hot"] })).toBe("the gateway was started with --hot");
    expect(reason({ program: join(install, "missing.aot") })).toContain("build it with bun run build:aot");
    expect(reason({ program: null })).toBe(`the sources under ${install} cannot be read to match a compiled gateway`);
    expect(reason({ cwd: outside })).toContain(`the working directory ${outside} is outside the install directory`);
    expect(reason({ appDir: null })).toContain("is outside the install directory");
  });
});

type Running = { url: string; output: () => Promise<string>; stop: () => Promise<void> };

async function startCompiled(dataDir: string): Promise<Running> {
  const port = await freePort();
  const proc = Bun.spawn([process.execPath, "--aot-program-file", program, "serve"], {
    cwd: APP_DIR ?? process.cwd(),
    env: {
      PATH: Bun.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: Bun.env.HOME ?? "/tmp",
      TMPDIR: Bun.env.TMPDIR ?? tmpdir(),
      DO_NOT_TRACK: "1",
      JUNCTIO_SECRET: SECRET,
      JUNCTIO_DATA_DIR: dataDir,
      JUNCTIO_AOT: "off",
      HOST: "127.0.0.1",
      PORT: String(port),
      LOG_LEVEL: "warn"
    },
    stdout: "pipe",
    stderr: "pipe"
  });
  const url = `http://127.0.0.1:${port}`;
  const output = async () => (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  const stop = async () => {
    proc.kill();
    await proc.exited;
  };
  for (let attempt = 0; attempt < 200; attempt++) {
    if (proc.exitCode !== null) break;
    if (
      await fetch(`${url}/health`).then(
        (response) => response.ok,
        () => false
      )
    )
      return { url, output, stop };
    await Bun.sleep(25);
  }
  await stop();
  throw new Error(`the compiled gateway did not come up:\n${await output()}`);
}

describe("the check after a build", () => {
  test("passes a working gateway", async () => {
    await checkGatewayProgram(program);
  });

  test("fails programs that do not run", async () => {
    const broken = join(dir, "broken.aot");
    writeFileSync(broken, "not a program");
    await expect(checkGatewayProgram(broken)).rejects.toThrow("the compiled gateway does not run");
    await expect(checkSandboxProgram(broken)).rejects.toThrow("the compiled sandbox does not run");
  });
});

describe("the compiled gateway", () => {
  test("prints its version", () => {
    const run = Bun.spawnSync([process.execPath, "--aot-program-file", program, "--version"]);
    expect(run.stdout.toString().trim()).toBe(VERSION);
  });

  test("migrates an empty database from the embedded migrations and reports aot", async () => {
    const dataDir = mkdtempSync(join(dir, "fresh-"));
    const gateway = await startCompiled(dataDir);
    try {
      const health = (await (await fetch(`${gateway.url}/health`)).json()) as Record<string, unknown>;
      expect(health).toMatchObject({ status: "ok", version: VERSION, runtime: "aot", sandbox: "jit" });
    } finally {
      await gateway.stop();
    }
    expect(await gateway.output()).toBe("");
  }, 30_000);

  test("serves a compact endpoint with the sandbox from the sources", async () => {
    const dataDir = mkdtempSync(join(dir, "seeded-"));
    const config = testConfig({ JUNCTIO_SECRET: SECRET, JUNCTIO_DATA_DIR: dataDir });
    const core = createCore({ config, dbFile: databaseFile(config) });
    const serverId = await seedStdioServer(core, { name: "mock", env: { MOCK_RICH: "1" } });
    const namespaceId = seedNamespace(core, "default", [{ serverId }]);
    const endpointId = seedEndpoint(core, { slug: "default", namespaceId, toolMode: "compact" });
    const token = await seedApiKey(core, endpointId);
    await core.shutdown();

    const gateway = await startCompiled(dataDir);
    try {
      const client = await connectClient(`${gateway.url}/mcp/default`, token);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["search", "execute"]);
      const call = async (name: string, code: string) => {
        const result = (await client.callTool({ name, arguments: { code } })) as CallToolResult;
        expect(result.isError).toBeFalsy();
        const block = result.content[0];
        return JSON.parse(block?.type === "text" ? block.text : "null") as unknown;
      };
      expect(await call("search", `async () => find("count words").map((tool) => tool.name)`)).toContain("mock__stats");
      expect(
        await call(
          "execute",
          `async () => [await tools.mock__add({ a: 2, b: 3 }), await tools.mock__echo({ message: "hi" })]`
        )
      ).toEqual([5, "mock: hi"]);
      await client.close();
    } finally {
      await gateway.stop();
    }
  }, 60_000);
});
