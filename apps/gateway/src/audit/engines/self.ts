import { existsSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR } from "../../aot.ts";
import type { AuditTarget, Unsupported } from "../types.ts";

export { APP_DIR };

const NO_LOCKFILE = "bun.lock is not shipped in this image, the gateway cannot audit itself";

export function selfTarget(appDir: string | null = APP_DIR): AuditTarget | Unsupported {
  if (appDir === null) return { kind: "unsupported", reason: NO_LOCKFILE };
  if (!existsSync(join(appDir, "package.json"))) {
    return { kind: "unsupported", reason: "package.json is not next to the gateway sources" };
  }
  if (!existsSync(join(appDir, "bun.lock"))) {
    return { kind: "unsupported", reason: NO_LOCKFILE };
  }
  return { kind: "self", appDir };
}
