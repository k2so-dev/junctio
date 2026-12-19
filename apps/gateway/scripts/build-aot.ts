import { join } from "node:path";
import { AOT_PROGRAM } from "../src/compact/sandbox.ts";

const COMPACT_DIR = join(import.meta.dir, "..", "src", "compact");

export async function buildSandboxProgram(outfile: string = AOT_PROGRAM): Promise<void> {
  const wasm = Bun.resolveSync("@jitl/quickjs-ng-wasmfile-release-sync/wasm", COMPACT_DIR);
  const build = Bun.spawn(
    [
      process.execPath,
      "compile",
      join(COMPACT_DIR, "sandbox-child.ts"),
      "--no-compile-runtime",
      "--asset",
      wasm,
      "--outfile",
      outfile
    ],
    { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", env: { ...Bun.env, DO_NOT_TRACK: "1" } }
  );
  const [code, stdout, stderr] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text()
  ]);
  if (code !== 0) throw new Error(`bun compile exited with ${code}\n${stdout}${stderr}`);
}

if (import.meta.main) {
  const outfile = process.argv[2] ?? AOT_PROGRAM;
  await buildSandboxProgram(outfile);
  console.log(`sandbox program written to ${outfile}`);
}
