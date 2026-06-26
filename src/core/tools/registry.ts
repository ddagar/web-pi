// ToolRegistry: the single source of truth for what tools the agent can call.
// It exposes builtin primitives + the create_tool meta-tool + any agent-generated
// tools (loaded from / persisted to chrome.storage.local), and executes calls.

import { PRIMITIVES, STORAGE_KEYS } from '@/src/core/constants';
import { runGeneratedTool } from '@/src/core/sandbox-bridge';
import type {
  GeneratedTool,
  Skill,
  ToolCall,
  ToolDef,
  ToolResult,
  ToolSummary,
} from '@/src/core/types';
import { loadCommands, saveCommands } from '@/src/core/commands';
import { loadHooks, saveHooks } from '@/src/core/hooks';
import { loadSkills, saveSkills } from '@/src/core/skills';
import { BUILTIN_DEFS, PRIMITIVE_NAMES, runPrimitive, type PrimitiveContext } from './builtins';
import { buildGeneratedTool, CREATE_TOOL_DEF } from './create-tool';
import {
  META_TOOL_DEFS,
  buildCommand,
  buildHook,
  buildSkill,
} from './meta-tools';

/** Cap on stringified tool-result size fed back to the model. */
const RESULT_LIMIT = 16000;

export class ToolRegistry {
  private readonly ctx: PrimitiveContext;
  /** Agent-generated tools, keyed by name. */
  private generated = new Map<string, GeneratedTool>();
  /** Tools from skills activated this session, keyed by name. */
  private activeSkillTools = new Map<string, GeneratedTool>();
  /** Name of the most recently activated skill, if any. */
  private activeSkillName: string | null = null;

  constructor(ctx: PrimitiveContext) {
    this.ctx = ctx;
  }

  /** Activate a skill: register its bundled tools so they become callable this session. */
  activateSkill(skill: Skill): void {
    this.activeSkillName = skill.name;
    for (const t of skill.tools ?? []) {
      if (t && typeof t.name === 'string') {
        this.activeSkillTools.set(t.name, t);
      }
    }
  }

  /** Names of tools registered by activated skills. */
  activeSkillToolNames(): string[] {
    return [...this.activeSkillTools.keys()];
  }

  /** Load generated tools from storage. */
  async init(): Promise<void> {
    this.generated = new Map();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.generatedTools);
    const list = stored[STORAGE_KEYS.generatedTools];
    if (Array.isArray(list)) {
      for (const t of list as GeneratedTool[]) {
        if (t && typeof t.name === 'string') {
          this.generated.set(t.name, t);
        }
      }
    }
  }

  /** Re-load generated tools from storage. */
  async reload(): Promise<void> {
    await this.init();
  }

  /** All tool definitions exposed to the model. */
  defs(): ToolDef[] {
    const toDef = (t: GeneratedTool): ToolDef => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
    // Active skill tools win over generated tools that share a name.
    const merged = new Map<string, ToolDef>();
    for (const t of this.generated.values()) merged.set(t.name, toDef(t));
    for (const t of this.activeSkillTools.values()) merged.set(t.name, toDef(t));
    return [...BUILTIN_DEFS, CREATE_TOOL_DEF, ...META_TOOL_DEFS, ...merged.values()];
  }

  /** Lightweight summaries for the panel UI. */
  summaries(): ToolSummary[] {
    const builtin: ToolSummary[] = [...BUILTIN_DEFS, CREATE_TOOL_DEF, ...META_TOOL_DEFS].map(
      (d) => ({
        name: d.name,
        description: d.description,
        source: 'builtin',
      }),
    );
    const generated: ToolSummary[] = [...this.generated.values()].map((t) => ({
      name: t.name,
      description: t.description,
      source: 'generated',
    }));
    const skill: ToolSummary[] = [...this.activeSkillTools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      source: 'skill',
    }));
    return [...builtin, ...generated, ...skill];
  }

  /** Current generated tools. */
  listGenerated(): GeneratedTool[] {
    return [...this.generated.values()];
  }

  /** Execute a tool call, always returning a ToolResult (never throws). */
  async execute(call: ToolCall): Promise<ToolResult> {
    try {
      // 1) Builtin primitive.
      if (PRIMITIVE_NAMES.has(call.name)) {
        const result = await runPrimitive(call.name, call.arguments, this.ctx);
        return this.ok(call.id, result);
      }

      // 2) create_tool meta-tool: build, register, persist.
      if (call.name === 'create_tool') {
        const tool = buildGeneratedTool(call.arguments);
        this.generated.set(tool.name, tool);
        await this.persist();
        return {
          toolCallId: call.id,
          content: `Created tool "${tool.name}". It is now available to call.`,
        };
      }

      // 2a) use_skill: load the named skill, activate its tools, surface instructions.
      if (call.name === 'use_skill') {
        const wanted = String(call.arguments.name ?? '').trim();
        const skills = await loadSkills();
        const found = skills.find(
          (s) => s.name.toLowerCase() === wanted.toLowerCase(),
        );
        if (!found) {
          return {
            toolCallId: call.id,
            content: `Unknown skill: ${wanted || '(none provided)'}`,
            isError: true,
          };
        }
        this.activateSkill(found);
        return {
          toolCallId: call.id,
          content: `Skill "${found.name}" loaded. Instructions:\n${found.instructions}`,
        };
      }

      // 2b) create_skill: validate, append, persist.
      if (call.name === 'create_skill') {
        const skill = buildSkill(call.arguments);
        const skills = await loadSkills();
        skills.push(skill);
        await saveSkills(skills);
        return {
          toolCallId: call.id,
          content: `Created skill "${skill.name}". Use it with use_skill.`,
        };
      }

      // 2c) create_command: validate, append, persist.
      if (call.name === 'create_command') {
        const command = buildCommand(call.arguments);
        const commands = await loadCommands();
        commands.push(command);
        await saveCommands(commands);
        return {
          toolCallId: call.id,
          content: `Created command "/${command.name}".`,
        };
      }

      // 2d) create_hook: validate, append, persist.
      if (call.name === 'create_hook') {
        const hook = buildHook(call.arguments);
        const hooks = await loadHooks();
        hooks.push(hook);
        await saveHooks(hooks);
        return {
          toolCallId: call.id,
          content: `Created hook "${hook.name}" on event "${hook.event}".`,
        };
      }

      // 3) Generated or active skill tool: run in the sandbox.
      const tool = this.activeSkillTools.get(call.name) ?? this.generated.get(call.name);
      if (tool) {
        const result = await runGeneratedTool(tool, call.arguments, (p, a) =>
          runPrimitive(p, a, this.ctx),
        );
        return this.ok(call.id, result);
      }

      // 4) Unknown.
      return {
        toolCallId: call.id,
        content: `Unknown tool: ${call.name}`,
        isError: true,
      };
    } catch (err) {
      return {
        toolCallId: call.id,
        content: `Error: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  }

  /** Build a success ToolResult, safely stringifying and truncating the result. */
  private ok(toolCallId: string, result: unknown): ToolResult {
    return { toolCallId, content: stringifyResult(result) };
  }

  /** Persist all generated tools to storage. */
  private async persist(): Promise<void> {
    await chrome.storage.local.set({
      [STORAGE_KEYS.generatedTools]: [...this.generated.values()],
    });
  }
}

/** JSON-stringify a tool result, tolerating non-serializable values and truncating. */
function stringifyResult(value: unknown): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length > RESULT_LIMIT) {
    text = text.slice(0, RESULT_LIMIT) + '\n…[truncated]';
  }
  return text;
}

// Re-export so callers can construct a registry with a typed context.
export type { PrimitiveContext };
export { PRIMITIVES };
