import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_DIR, type AotPrograms, aotPrograms } from "../src/aot.ts";
import { buildCatalog } from "../src/compact/catalog.ts";
import { Sandbox } from "../src/compact/sandbox.ts";
import { VERSION } from "../src/version.ts";

const GATEWAY_DIR = join(import.meta.dir, "..");

async function compile(entry: string, assets: string[], outfile: string): Promise<void> {
  const staging = `${outfile}.${process.pid}.tmp`;
  const build = Bun.spawn(
    [
      process.execPath,
      "compile",
      entry,
      "--no-compile-runtime",
      ...assets.flatMap((asset) => ["--asset", asset]),
      "--outfile",
      staging
    ],
    { cwd: GATEWAY_DIR, stdout: "pipe", stderr: "pipe", env: { ...Bun.env, DO_NOT_TRACK: "1" } }
  );
  const [code, stdout, stderr] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text()
  ]);
  if (code !== 0) {
    rmSync(staging, { force: true });
    throw new Error(`bun compile ${entry} exited with ${code}\n${stdout}${stderr}`);
  }
  renameSync(staging, outfile);
}

function programs(): AotPrograms {
  const found = aotPrograms();
  if (found === null)
    throw new Error(`the sources under ${APP_DIR ?? GATEWAY_DIR} cannot be read to name the aot programs`);
  return found;
}

export async function buildSandboxProgram(outfile: string = programs().sandbox): Promise<void> {
  const compact = join(GATEWAY_DIR, "src", "compact");
  const wasm = Bun.resolveSync("@jitl/quickjs-ng-wasmfile-release-sync/wasm", compact);
  await compile(join(compact, "sandbox-child.ts"), [wasm], outfile);
}

export async function buildGatewayProgram(outfile: string = programs().gateway): Promise<void> {
  await compile(join(GATEWAY_DIR, "src", "cli", "index.ts"), [join("src", "db", "migrations")], outfile);
}

export async function checkSandboxProgram(program: string): Promise<void> {
  const sandbox = new Sandbox({ program });
  const outcome = await sandbox.run({
    mode: "execute",
    code: "async () => 6 * 7",
    catalog: buildCatalog([], [])
  });
  sandbox.close();
  if (!outcome.ok || outcome.value !== 42) {
    throw new Error(`the compiled sandbox does not run: ${JSON.stringify(outcome)}`);
  }
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  await server.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}

export async function checkGatewayProgram(program: string): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "junctio-aot-check-"));
  const port = await freePort();
  const gateway = Bun.spawn([process.execPath, "--aot-program-file", program, "serve"], {
    cwd: GATEWAY_DIR,
    env: {
      PATH: Bun.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: Bun.env.HOME ?? "/tmp",
      DO_NOT_TRACK: "1",
      JUNCTIO_SECRET: crypto.randomUUID() + crypto.randomUUID(),
      JUNCTIO_DATA_DIR: dataDir,
      HOST: "127.0.0.1",
      PORT: String(port),
      LOG_LEVEL: "warn"
    },
    stdout: "pipe",
    stderr: "pipe"
  });
  const output = Promise.all([new Response(gateway.stdout).text(), new Response(gateway.stderr).text()]);
  let health: { runtime?: string; version?: string } | null = null;
  const deadline = Date.now() + 10_000;
  while (health === null && gateway.exitCode === null && gateway.signalCode === null && Date.now() < deadline) {
    health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })
      .then((response) => response.json() as Promise<{ runtime?: string; version?: string }>)
      .catch(() => null);
    if (health === null) await Bun.sleep(25);
  }
  gateway.kill("SIGKILL");
  await gateway.exited;
  rmSync(dataDir, { recursive: true, force: true });
  if (health?.runtime !== "aot" || health.version !== VERSION) {
    throw new Error(`the compiled gateway does not run: ${JSON.stringify(health)}\n${(await output).join("")}`);
  }
}

if (import.meta.main) {
  await Promise.all([buildSandboxProgram(), buildGatewayProgram()]);
  const { gateway, sandbox } = programs();
  await Promise.all([checkSandboxProgram(sandbox), checkGatewayProgram(gateway)]);
  console.log(`aot programs written to ${gateway} and ${sandbox}, both run`);
}
