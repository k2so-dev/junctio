import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSandboxProgram } from "../../scripts/build-aot.ts";
import { buildCatalog } from "../../src/compact/catalog.ts";
import { AOT_PROGRAM, childEnv, Sandbox, sandboxProgram, type SandboxRequest } from "../../src/compact/sandbox.ts";
import type { Logger } from "../../src/log.ts";
import { startHarness } from "../helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "junctio-aot-"));
const program = join(dir, "sandbox-child.aot");

beforeAll(async () => {
  await buildSandboxProgram(program);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const catalog = buildCatalog(
  Array.from({ length: 40 }, (_, index) => ({
    serverId: "s1",
    originalName: `tool_${index}`,
    tool: {
      name: `svc__tool_${index}`,
      description: `Reads record ${index} of the remote service`,
      inputSchema: { type: "object" as const, properties: { id: { type: "string" } }, required: ["id"] }
    }
  })),
  [{ serverId: "s1", prefix: "svc", quarantined: false, text: null }]
);

async function call(name: string, input: unknown) {
  if (name === "svc__tool_3") throw new Error("upstream refused the call");
  return { content: [{ type: "text", text: JSON.stringify({ name, input }) }] };
}

type Scenario = { request: Omit<SandboxRequest, "catalog">; expected: Record<string, unknown> };

const scenarios: Record<string, Scenario> = {
  value: {
    request: { mode: "execute", code: "async () => ({ answer: 42, list: [1, 2, 3], text: 'ok' })" },
    expected: { ok: true, value: { answer: 42, list: [1, 2, 3], text: "ok" } }
  },
  calls: {
    request: {
      mode: "execute",
      code: "async () => Promise.all([tools.svc__tool_1({ id: 'a' }), tools.svc__tool_2({ id: 'b' })])",
      call
    },
    expected: {
      ok: true,
      calls: [
        { name: "svc__tool_1", ok: true },
        { name: "svc__tool_2", ok: true }
      ]
    }
  },
  failing_call: {
    request: { mode: "execute", code: "async () => tools.svc__tool_3({ id: 'c' })", call },
    expected: { ok: false, kind: "code", calls: [{ name: "svc__tool_3", ok: false }] }
  },
  search: {
    request: { mode: "search", code: "async () => find('record 17', 1).map((tool) => tool.name)" },
    expected: { ok: true, value: ["svc__tool_17"] }
  },
  logs: {
    request: {
      mode: "execute",
      code: "async () => { console.log('first', { a: 1 }); console.warn('second'); return 1; }"
    },
    expected: { ok: true, value: 1 }
  },
  thrown: {
    request: { mode: "execute", code: "async () => { throw new TypeError('bad input'); }" },
    expected: { ok: false, kind: "code", error: { name: "TypeError", message: "bad input" } }
  },
  syntax: {
    request: { mode: "execute", code: "async () => {\n  const a = ;\n}" },
    expected: { ok: false, kind: "code", error: { name: "SyntaxError" } }
  },
  timeout: {
    request: { mode: "execute", code: "async () => { while (true) {} }", limits: { timeoutMs: 1_500 } },
    expected: { ok: false, kind: "timeout" }
  },
  memory: {
    request: {
      mode: "execute",
      code: "async () => { const kept = []; for (let i = 0; ; i++) kept.push({ i, text: 'value ' + i }); }",
      limits: { memoryBytes: 4 * 1024 * 1024 }
    },
    expected: { ok: false, kind: "code" }
  }
};

async function outcome(sandbox: Sandbox, request: Omit<SandboxRequest, "catalog">) {
  const { durationMs: _durationMs, ...rest } = await sandbox.run({ ...request, catalog });
  return rest;
}

describe("aot sandbox", () => {
  for (const [name, { request, expected }] of Object.entries(scenarios)) {
    test(`${name} behaves the same on jit and aot`, async () => {
      const jit = new Sandbox();
      const aot = new Sandbox({ program });
      try {
        expect(aot.runtime).toBe("aot");
        const compiled = await outcome(aot, request);
        expect(compiled).toMatchObject(expected);
        expect(compiled).toEqual(await outcome(jit, request));
      } finally {
        jit.close();
        aot.close();
      }
    }, 30_000);
  }

  test("a missing program keeps the sandbox on jit and says so", () => {
    const warnings: string[] = [];
    const logger = { warn: (msg: string) => warnings.push(msg) } as unknown as Logger;
    expect(sandboxProgram("off", logger, program)).toBeNull();
    expect(sandboxProgram("sandbox", logger, program)).toBe(program);
    expect(warnings).toEqual([]);
    expect(sandboxProgram("sandbox", logger, join(dir, "missing.aot"))).toBeNull();
    expect(warnings).toEqual(["no aot sandbox program for this bun build, the sandbox runs on jit"]);
  });

  test("the program is looked up for the running bun build, so a stale build is not used", () => {
    expect(AOT_PROGRAM.endsWith(`/dist/aot/sandbox-child-${Bun.version}-${Bun.revision.slice(0, 12)}.aot`)).toBe(true);
  });

  test("the child gets only the temp dir and the telemetry opt-out from the gateway", () => {
    expect(childEnv({ TMPDIR: "/cache/tmp", DO_NOT_TRACK: "1", JUNCTIO_SECRET: "leak", PATH: "/bin" })).toEqual({
      TMPDIR: "/cache/tmp",
      DO_NOT_TRACK: "1"
    });
  });

  test("health reports the sandbox runtime", async () => {
    for (const [options, runtime] of [
      [{}, "jit"],
      [{ sandbox: { program } }, "aot"]
    ] as const) {
      const harness = await startHarness(options);
      try {
        const health = (await (await fetch(`${harness.url}/health`)).json()) as { sandbox: string };
        expect(health.sandbox).toBe(runtime);
      } finally {
        await harness.stop();
      }
    }
  });
});
