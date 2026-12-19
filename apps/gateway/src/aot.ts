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

const SOURCE_FILES = ["package.json", "bun.lock", join("apps", "gateway", "package.json")];
const SOURCE_DIRS = [join("apps", "gateway", "src")];

function sourcePaths(appDir: string): string[] {
  const packages = join(appDir, "packages");
  const workspaces = existsSync(packages)
    ? readdirSync(packages, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join("packages", entry.name))
    : [];
  const files = [...SOURCE_FILES, ...workspaces.map((workspace) => join(workspace, "package.json"))];
  for (const dir of [...SOURCE_DIRS, ...workspaces.map((workspace) => join(workspace, "src"))]) {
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

const SOURCES = APP_DIR === null ? "nosources" : sourceFingerprint(APP_DIR);

const BUILD = `${VERSION}-${Bun.version}-${Bun.revision.slice(0, 12)}-${SOURCES}`;

export const AOT_PROGRAMS = {
  gateway: join(GATEWAY_DIR, "dist", "aot", `junctio-${BUILD}.aot`),
  sandbox: join(GATEWAY_DIR, "dist", "aot", `sandbox-child-${BUILD}.aot`)
};

export type HopContext = {
  mode: string | undefined;
  runtime: Runtime;
  execArgv: string[];
  execPath: string;
  cwd: string;
  appDir: string | null;
  program: string;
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
    program: AOT_PROGRAMS.gateway
  }
): Hop {
  if (context.mode !== "all" || context.runtime === "aot") return null;
  const dev = context.execArgv.find((flag) => DEV_FLAGS.includes(flag.split("=")[0] ?? flag));
  if (dev) return { skipped: `the gateway was started with ${dev}` };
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
