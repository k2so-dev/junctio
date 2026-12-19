import { and, eq } from "drizzle-orm";
import type {
  CallToolResult,
  GetPromptResult,
  Prompt,
  ReadResourceResult,
  Resource,
  ResourceTemplateType,
  Tool
} from "@modelcontextprotocol/client";
import type { Db } from "../db/index.ts";
import { namespaceServers, namespaces, servers, toolOverrides } from "../db/schema.ts";
import type { ToolOverrideRow } from "../db/schema.ts";
import { getSetting } from "../db/settings.ts";
import type { Logger } from "../log.ts";
import { EMPTY_CATALOG, type UpstreamPool } from "../upstream/pool.ts";
import { UpstreamError } from "../upstream/types.ts";
import { composeInstructions } from "./instructions.ts";
import { exposeMcpAppsInCallResult, exposeMcpAppsInTool } from "./mcp-apps-uri.ts";
import {
  assertUniquePrefixes,
  assertUniqueToolNames,
  exposedToolName,
  exposedUri,
  splitToolName,
  splitUri,
  uriPrefix
} from "./naming.ts";

export type NamespaceMember = {
  serverId: string;
  serverName: string;
  prefix: string;
  description: string | null;
  enabled: boolean;
  quarantined: boolean;
};

export type AggregatedTool = {
  tool: Tool;
  serverId: string;
  originalName: string;
};

export type ServerNote = {
  serverId: string;
  prefix: string;
  quarantined: boolean;
  text: string | null;
};

export class Aggregator {
  constructor(
    private readonly db: Db,
    private readonly pool: UpstreamPool,
    private readonly logger: Logger
  ) {}

  get separator(): string {
    return getSetting(this.db, "tool_separator");
  }

  members(namespaceId: string, onlyEnabled = true): NamespaceMember[] {
    const rows = this.db
      .select({
        serverId: servers.id,
        serverName: servers.name,
        prefix: namespaceServers.prefix,
        description: namespaceServers.description,
        enabled: namespaceServers.enabled,
        serverEnabled: servers.enabled,
        quarantinedAt: servers.quarantinedAt
      })
      .from(namespaceServers)
      .innerJoin(servers, eq(servers.id, namespaceServers.serverId))
      .where(eq(namespaceServers.namespaceId, namespaceId))
      .all();
    return rows
      .filter((row) => (onlyEnabled ? row.enabled && row.serverEnabled : true))
      .map((row) => ({
        serverId: row.serverId,
        serverName: row.serverName,
        prefix: row.prefix ?? row.serverName,
        description: row.description,
        enabled: row.enabled && row.serverEnabled,
        quarantined: row.quarantinedAt !== null
      }));
  }

  overrides(namespaceId: string): Map<string, ToolOverrideRow> {
    const rows = this.db.select().from(toolOverrides).where(eq(toolOverrides.namespaceId, namespaceId)).all();
    const map = new Map<string, ToolOverrideRow>();
    for (const row of rows) map.set(`${row.serverId} ${row.toolName}`, row);
    return map;
  }

  namespaceIdByName(name: string): string | null {
    const row = this.db.select().from(namespaces).where(eq(namespaces.name, name)).get();
    return row?.id ?? null;
  }

  private applyOverride(tool: Tool, override: ToolOverrideRow | undefined, exposed: string): Tool | null {
    if (override && !override.enabled) return null;
    const next: Tool = { ...tool, name: exposed };
    if (override?.displayName) next.title = override.displayName;
    if (override?.description) next.description = override.description;
    if (override?.annotations) next.annotations = { ...(tool.annotations ?? {}), ...override.annotations };
    return next;
  }

  private async catalogs(namespaceId: string) {
    const members = this.members(namespaceId);
    return Promise.all(
      members.map(async (member) => ({
        member,
        catalog: member.quarantined ? EMPTY_CATALOG : await this.pool.safeCatalog(member.serverId)
      }))
    );
  }

  async instructions(namespaceId: string): Promise<string | undefined> {
    const namespace = this.db.select().from(namespaces).where(eq(namespaces.id, namespaceId)).get();
    const entries = await this.catalogs(namespaceId);
    return composeInstructions(
      namespace?.description,
      entries.map(({ member, catalog }) => ({
        prefix: member.prefix,
        text: member.quarantined ? null : (member.description ?? catalog.instructions)
      }))
    );
  }

  async overview(namespaceId: string): Promise<{ tools: AggregatedTool[]; notes: ServerNote[] }> {
    const entries = await this.catalogs(namespaceId);
    const notes = entries.map(({ member, catalog }) => ({
      serverId: member.serverId,
      prefix: member.prefix,
      quarantined: member.quarantined,
      text: member.description ?? catalog.instructions
    }));
    return { tools: this.exposeTools(namespaceId, entries), notes };
  }

  async listTools(namespaceId: string): Promise<AggregatedTool[]> {
    return this.exposeTools(namespaceId, await this.catalogs(namespaceId));
  }

  cachedToolCount(namespaceId: string): { exposed: number; complete: boolean } {
    const entries = this.members(namespaceId).map((member) => ({
      member,
      catalog: member.quarantined ? EMPTY_CATALOG : this.pool.cachedCatalog(member.serverId)
    }));
    const known = entries.map(({ member, catalog }) => ({ member, catalog: catalog ?? EMPTY_CATALOG }));
    return {
      exposed: this.exposeTools(namespaceId, known).length,
      complete: entries.every(({ catalog }) => catalog !== null)
    };
  }

  private exposeTools(namespaceId: string, entries: Awaited<ReturnType<Aggregator["catalogs"]>>): AggregatedTool[] {
    const overrides = this.overrides(namespaceId);
    const separator = this.separator;
    const out: AggregatedTool[] = [];
    const seen = new Set<string>();
    for (const { member, catalog } of entries) {
      for (const tool of catalog.tools) {
        const exposed = exposedToolName(member.prefix, tool.name, separator);
        if (seen.has(exposed)) {
          this.logger.warn("duplicate exposed tool name skipped", { tool: exposed, server: member.serverName });
          continue;
        }
        const mapped = this.applyOverride(tool, overrides.get(`${member.serverId} ${tool.name}`), exposed);
        if (!mapped) continue;
        const withAppsUri = exposeMcpAppsInTool(member.prefix, mapped);
        seen.add(exposed);
        out.push({ tool: withAppsUri, serverId: member.serverId, originalName: tool.name });
      }
    }
    return out;
  }

  private resolveTool(namespaceId: string, exposed: string): { serverId: string; toolName: string; prefix: string } {
    const split = splitToolName(exposed, this.separator);
    if (!split) throw new UpstreamError(`unknown tool: ${exposed}`, "unknown_tool", "");
    const member = this.members(namespaceId).find((m) => m.prefix === split.prefix);
    if (!member) throw new UpstreamError(`unknown tool: ${exposed}`, "unknown_tool", "");
    const override = this.db
      .select()
      .from(toolOverrides)
      .where(
        and(
          eq(toolOverrides.namespaceId, namespaceId),
          eq(toolOverrides.serverId, member.serverId),
          eq(toolOverrides.toolName, split.tool)
        )
      )
      .get();
    if (override && !override.enabled) {
      throw new UpstreamError(`unknown tool: ${exposed}`, "unknown_tool", member.serverId);
    }
    return { serverId: member.serverId, toolName: split.tool, prefix: member.prefix };
  }

  async callTool(
    namespaceId: string,
    exposed: string,
    args: Record<string, unknown> | undefined,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{ result: CallToolResult; serverId: string; toolName: string }> {
    const { serverId, toolName, prefix } = this.resolveTool(namespaceId, exposed);
    const timeout = Math.min(options.timeoutMs ?? this.pool.callTimeoutMs, this.pool.callTimeoutMs);
    const result = await this.pool.withClient(serverId, (client) =>
      client.callTool(
        { name: toolName, arguments: args },
        { timeout, ...(options.signal ? { signal: options.signal } : {}) }
      )
    );
    return { result: exposeMcpAppsInCallResult(prefix, result), serverId, toolName };
  }

  async listResources(namespaceId: string): Promise<Resource[]> {
    const entries = await this.catalogs(namespaceId);
    const out: Resource[] = [];
    for (const { member, catalog } of entries) {
      for (const resource of catalog.resources) {
        out.push({
          ...resource,
          uri: exposedUri(member.prefix, resource.uri),
          name: `${member.prefix}/${resource.name}`
        });
      }
    }
    return out;
  }

  async listResourceTemplates(_namespaceId: string): Promise<ResourceTemplateType[]> {
    return [];
  }

  private async resolveUri(
    namespaceId: string,
    requested: string
  ): Promise<{ serverId: string; uri: string; prefix: string | undefined }> {
    const split = splitUri(requested);
    const member = split ? this.members(namespaceId).find((m) => uriPrefix(m.prefix) === split.prefix) : undefined;
    if (split && member) return { serverId: member.serverId, uri: split.uri, prefix: member.prefix };
    const owners = (await this.catalogs(namespaceId))
      .filter(({ catalog }) => catalog.resources.some((resource) => resource.uri === requested))
      .map(({ member }) => member);
    if (owners.length > 1) {
      throw new UpstreamError(
        `ambiguous resource: ${requested} is listed by several servers, use the prefixed uri from resources/list`,
        "unknown_resource",
        ""
      );
    }
    const owner = owners[0];
    if (!owner) throw new UpstreamError(`unknown resource: ${requested}`, "unknown_resource", "");
    return { serverId: owner.serverId, uri: requested, prefix: undefined };
  }

  async readResource(
    namespaceId: string,
    requested: string
  ): Promise<{ result: ReadResourceResult; serverId: string }> {
    const { serverId, uri, prefix } = await this.resolveUri(namespaceId, requested);
    const result = await this.pool.withClient(serverId, (client) =>
      client.readResource({ uri }, { timeout: this.pool.callTimeoutMs })
    );
    if (prefix === undefined) return { result, serverId };
    const contents = result.contents.map((content) => ({ ...content, uri: exposedUri(prefix, content.uri) }));
    return { result: { ...result, contents }, serverId };
  }

  async listPrompts(namespaceId: string): Promise<Prompt[]> {
    const separator = this.separator;
    const entries = await this.catalogs(namespaceId);
    const out: Prompt[] = [];
    for (const { member, catalog } of entries) {
      for (const prompt of catalog.prompts) {
        out.push({ ...prompt, name: exposedToolName(member.prefix, prompt.name, separator) });
      }
    }
    return out;
  }

  async getPrompt(
    namespaceId: string,
    exposed: string,
    args: Record<string, string> | undefined
  ): Promise<{ result: GetPromptResult; serverId: string }> {
    const split = splitToolName(exposed, this.separator);
    if (!split) throw new UpstreamError(`unknown prompt: ${exposed}`, "unknown_prompt", "");
    const member = this.members(namespaceId).find((m) => m.prefix === split.prefix);
    if (!member) throw new UpstreamError(`unknown prompt: ${exposed}`, "unknown_prompt", "");
    const result = await this.pool.withClient(member.serverId, (client) =>
      client.getPrompt({ name: split.tool, arguments: args }, { timeout: this.pool.callTimeoutMs })
    );
    return { result, serverId: member.serverId };
  }

  checkPrefixes(namespaceId: string): void {
    const members = this.members(namespaceId, false);
    assertUniquePrefixes(members.map((m) => ({ serverId: m.serverId, serverName: m.serverName, prefix: m.prefix })));
  }

  namespacesOf(serverId: string): string[] {
    return this.db
      .select({ namespaceId: namespaceServers.namespaceId })
      .from(namespaceServers)
      .where(eq(namespaceServers.serverId, serverId))
      .all()
      .map((row) => row.namespaceId);
  }

  validate(namespaceId: string): void {
    const members = this.members(namespaceId, false);
    assertUniquePrefixes(members.map((m) => ({ serverId: m.serverId, serverName: m.serverName, prefix: m.prefix })));
    const separator = this.separator;
    const names: { exposed: string; serverName: string }[] = [];
    for (const member of members) {
      const catalog = this.pool.cachedCatalog(member.serverId);
      if (!catalog) continue;
      for (const tool of catalog.tools) {
        names.push({ exposed: exposedToolName(member.prefix, tool.name, separator), serverName: member.serverName });
      }
    }
    assertUniqueToolNames(names);
  }
}
