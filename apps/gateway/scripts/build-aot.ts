import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AOT_PROGRAMS } from "../src/aot.ts";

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

export async function buildSandboxProgram(outfile: string = AOT_PROGRAMS.sandbox): Promise<void> {
  const compact = join(GATEWAY_DIR, "src", "compact");
  const wasm = Bun.resolveSync("@jitl/quickjs-ng-wasmfile-release-sync/wasm", compact);
  await compile(join(compact, "sandbox-child.ts"), [wasm], outfile);
}

export async function buildGatewayProgram(outfile: string = AOT_PROGRAMS.gateway): Promise<void> {
  await compile(join(GATEWAY_DIR, "src", "cli", "index.ts"), [join("src", "db", "migrations")], outfile);
}

if (import.meta.main) {
  await Promise.all([buildSandboxProgram(), buildGatewayProgram()]);
  console.log(`aot programs written to ${AOT_PROGRAMS.gateway} and ${AOT_PROGRAMS.sandbox}`);
}
