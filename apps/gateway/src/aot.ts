import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { VERSION } from "./version.ts";

export type AotMode = "off" | "sandbox" | "all";
export type Runtime = "jit" | "aot";

export const RUNTIME: Runtime = Bun.isStandaloneExecutable ? "aot" : "jit";

export function workspaceRoot(from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, "bun.lock"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export const APP_DIR = workspaceRoot(RUNTIME === "aot" ? process.cwd() : import.meta.dir);

const GATEWAY_DIR =
  RUNTIME === "aot" ? join(APP_DIR ?? process.cwd(), "apps", "gateway") : resolve(import.meta.dir, "..");

export const SANDBOX_SOURCE = join(GATEWAY_DIR, "src", "compact", "sandbox-child.ts");

const ROOT_FILES = ["package.json", "bun.lock", "bunfig.toml", "tsconfig.json", "tsconfig.base.json"];
const WORKSPACE_FILES = ["package.json", "bunfig.toml", "tsconfig.json"];

function sourcePaths(appDir: string): string[] {
  const packages = join(appDir, "packages");
  const workspaces = [
    join("apps", "gateway"),
    ...(existsSync(packages)
      ? readdirSync(packages, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join("packages", entry.name))
      : [])
  ];
  const files = [
    ...ROOT_FILES,
    ...workspaces.flatMap((workspace) => WORKSPACE_FILES.map((file) => join(workspace, file)))
  ];
  for (const dir of workspaces.map((workspace) => join(workspace, "src"))) {
    if (!existsSync(join(appDir, dir))) continue;
    for (const entry of readdirSync(join(appDir, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(relative(appDir, join(entry.parentPath, entry.name)));
    }
  }
  return files.filter((file) => existsSync(join(appDir, file))).sort();
}

export function sourceFingerprint(appDir: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const file of sourcePaths(appDir)) {
    const content = readFileSync(join(appDir, file));
    hasher.update(`${file}\0${content.byteLength}\0`);
    hasher.update(content);
  }
  return hasher.digest("hex").slice(0, 12);
}

export type AotPrograms = { gateway: string; sandbox: string };

export function programsFor(appDir: string | null): AotPrograms | null {
  if (appDir === null) return null;
  let sources: string;
  try {
    sources = sourceFingerprint(appDir);
  } catch {
    return null;
  }
  const build = `${VERSION}-${Bun.version}-${Bun.revision.slice(0, 12)}-${sources}`;
  const dir = join(appDir, "apps", "gateway", "dist", "aot");
  return { gateway: join(dir, `junctio-${build}.aot`), sandbox: join(dir, `sandbox-child-${build}.aot`) };
}

let programs: AotPrograms | null | undefined;

export function aotPrograms(): AotPrograms | null {
  if (programs === undefined) programs = programsFor(APP_DIR);
  return programs;
}

export type HopContext = {
  mode: string | undefined;
  runtime: Runtime;
  execArgv: string[];
  execPath: string;
  cwd: string;
  appDir: string | null;
  program: string | null;
};

export type Hop = { command: string[] } | { skipped: string } | null;

const DEV_FLAGS = ["--watch", "--hot"];

export function gatewayHop(
  argv: string[],
  context: HopContext = {
    mode: Bun.env.JUNCTIO_AOT,
    runtime: RUNTIME,
    execArgv: process.execArgv,
    execPath: process.execPath,
    cwd: process.cwd(),
    appDir: APP_DIR,
    get program() {
      return aotPrograms()?.gateway ?? null;
    }
  }
): Hop {
  if (context.mode !== "all" || context.runtime === "aot") return null;
  const dev = context.execArgv.find((flag) => DEV_FLAGS.includes(flag.split("=")[0] ?? flag));
  if (dev) return { skipped: `the gateway was started with ${dev}` };
  if (context.program === null) {
    return {
      skipped: `the sources under ${context.appDir ?? "the install directory"} cannot be read to match a compiled gateway`
    };
  }
  if (!existsSync(context.program)) {
    return {
      skipped: `no compiled gateway for this version and these sources at ${context.program}, build it with bun run build:aot`
    };
  }
  if (context.appDir === null || workspaceRoot(context.cwd) !== context.appDir) {
    const install = context.appDir ? `the install directory ${context.appDir}` : "the install directory";
    return {
      skipped: `the working directory ${context.cwd} is outside ${install}, and the compiled gateway finds its files from the working directory`
    };
  }
  return { command: [context.execPath, "--aot-program-file", context.program, ...argv] };
}
