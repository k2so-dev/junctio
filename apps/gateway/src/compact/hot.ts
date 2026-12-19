import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { requestLog } from "../db/schema.ts";

export const HOT_TOOLS = 15;
export const HOT_WINDOW_MS = 30 * 86_400_000;

export const HYBRID_PREAMBLE = `The tools this endpoint calls most are listed directly once it has a call history: call them as usual. Every other tool is reachable through search and execute: search runs JavaScript against the full tool catalog and returns signatures, execute runs JavaScript that calls any tool, so several calls fit in one step.`;

export function hybridInstructions(instructions: string | undefined): string {
  return instructions ? `${HYBRID_PREAMBLE}\n\n${instructions}` : HYBRID_PREAMBLE;
}

export function hotToolNames(db: Db, endpointId: string, candidates: string[], limit = HOT_TOOLS): string[] {
  if (candidates.length === 0) return [];
  const calls = sql<number>`count(*)`;
  return db
    .select({ tool: requestLog.tool, calls })
    .from(requestLog)
    .where(
      and(
        eq(requestLog.endpointId, endpointId),
        eq(requestLog.method, "tools/call"),
        eq(requestLog.status, "ok"),
        inArray(requestLog.tool, candidates),
        gte(requestLog.ts, Date.now() - HOT_WINDOW_MS)
      )
    )
    .groupBy(requestLog.tool)
    .orderBy(desc(calls), requestLog.tool)
    .limit(limit)
    .all()
    .flatMap((row) => (row.tool ? [row.tool] : []));
}
