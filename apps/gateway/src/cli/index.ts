import { gatewayHop } from "../aot.ts";
import { VERSION } from "../version.ts";

const USAGE = `junctio ${VERSION}

Usage:
  junctio serve                 Start the gateway (default)
  junctio --version             Print the version
  junctio --help                Print this message

Environment:
  JUNCTIO_SECRET        Required. Encryption key for stored credentials, 32+ characters.
  JUNCTIO_BASE_URL      Public base url. Required for any oauth flow.
  JUNCTIO_ADMIN_TOKEN   Optional bearer token for headless admin access.
  JUNCTIO_OAUTH_ISSUER  Optional issuer url for resource server mode.
  JUNCTIO_DATA_DIR      Directory for junctio.db. Defaults to ./data.
  JUNCTIO_DOCKER_SOCKET Socket of the docker daemon that runs container servers.
  JUNCTIO_TRUST_PROXY   Set to true only behind a proxy that rewrites x-forwarded-for.
  JUNCTIO_AOT           off, sandbox or all: what runs as a program compiled ahead of time.
  PORT, HOST, LOG_LEVEL  Listener and logging configuration.
`;

function hopToAot(argv: string[]): string | null {
  const hop = gatewayHop(argv);
  if (hop === null) return null;
  if ("skipped" in hop) return hop.skipped;
  const [file = process.execPath] = hop.command;
  if (!process.execve) return "this bun has no process.execve";
  try {
    process.execve(file, hop.command, process.env);
  } catch (error) {
    return `execve failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return null;
}

export async function runCli(argv: string[]): Promise<void> {
  const [command] = argv;

  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return;
  }

  if (command === undefined || command === "serve") {
    const aotSkipped = hopToAot(argv);
    const { serve } = await import("../index.ts");
    await serve({ aotSkipped });
    return;
  }

  process.stderr.write(`unknown command: ${command}\n\n${USAGE}`);
  process.exit(1);
}

if (import.meta.main) await runCli(process.argv.slice(2));
