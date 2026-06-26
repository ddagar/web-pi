// Meta-tools the agent can call to extend itself: load/author skills, create
// slash commands, and register lifecycle hooks. META_TOOL_DEFS describes them to
// the model; the build* helpers validate arguments and construct the persisted
// records. Skill-bundled tools reuse the same validation as create_tool.

import { buildGeneratedTool } from '@/src/core/tools/create-tool';
import type {
  Command,
  GeneratedTool,
  Hook,
  Skill,
  ToolDef,
} from '@/src/core/types';

/** Skill names look like a sane identifier (matches create_tool's convention). */
const SKILL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** Command names allow letters, digits, underscores and hyphens (slash-friendly). */
const COMMAND_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

const HOOK_EVENTS: ReadonlyArray<Hook['event']> = [
  'user_message',
  'turn_done',
  'navigation',
];

const HOOK_ACTION_TYPES: ReadonlyArray<Hook['action']['type']> = [
  'inject',
  'notify',
];

// ─────────────────────────────────────────────────────────────────────────────
// Tool definitions (advertised to the model)
// ─────────────────────────────────────────────────────────────────────────────

export const META_TOOL_DEFS: ToolDef[] = [
  {
    name: 'use_skill',
    description:
      'Load a skill by name: injects its full instructions into context and ' +
      'registers its bundled tools for this session.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name of the skill to load.',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'create_skill',
    description:
      'Author a reusable skill (capability package): instructions plus optional ' +
      'bundled tools. Do this proactively when you discover a repeatable workflow.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Unique skill name (identifier-like: starts with a letter, then letters, digits, underscores).',
        },
        description: {
          type: 'string',
          description: 'Short summary of what the skill is for and when to use it.',
        },
        instructions: {
          type: 'string',
          description:
            'Full guidance injected into context when the skill is activated.',
        },
        autoUrlPattern: {
          type: 'string',
          description:
            'Optional substring/regex; when the active tab URL matches, auto-activate the skill.',
        },
        tools: {
          type: 'array',
          description:
            'Optional bundled tools, each like create_tool: {name, description, parameters, code}.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Unique tool name.' },
              description: {
                type: 'string',
                description: 'What the tool does and when to use it.',
              },
              parameters: {
                type: 'object',
                description: 'JSON Schema (type:"object") for the tool parameters.',
              },
              code: {
                type: 'string',
                description:
                  'JS body for `async (args, host) => { ... }`; return JSON-serializable data.',
              },
            },
            required: ['name', 'description', 'parameters', 'code'],
          },
        },
      },
      required: ['name', 'description', 'instructions'],
    },
  },
  {
    name: 'create_command',
    description:
      'Create a custom /slash command that expands a template ($ARGS = the text ' +
      'after the command).',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Command name, invoked as /name (letters, digits, underscores, hyphens).',
        },
        description: {
          type: 'string',
          description: 'Optional short description of what the command does.',
        },
        template: {
          type: 'string',
          description:
            'Prompt template; `$ARGS` is replaced with the text after the command.',
        },
      },
      required: ['name', 'template'],
    },
  },
  {
    name: 'create_hook',
    description:
      'Create a lifecycle hook. event is user_message|turn_done|navigation; ' +
      "action is {type:'inject'|'notify', value}. Hooks never run a turn on their own.",
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'A human label for the hook.',
        },
        event: {
          type: 'string',
          enum: ['user_message', 'turn_done', 'navigation'],
          description: 'Lifecycle event that triggers the hook.',
        },
        match: {
          type: 'string',
          description:
            'Optional substring/regex tested against the message text (or URL for navigation).',
        },
        action: {
          type: 'object',
          description:
            "What the hook does: {type:'inject'|'notify', value}. inject adds context; notify posts a notice.",
          properties: {
            type: {
              type: 'string',
              enum: ['inject', 'notify'],
              description: 'inject context into the turn, or notify the user.',
            },
            value: {
              type: 'string',
              description: 'The text to inject or notify.',
            },
          },
          required: ['type', 'value'],
        },
      },
      required: ['name', 'event', 'action'],
    },
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Builders / validators
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validate create_skill arguments and build a Skill.
 * Bundled tools are coerced through the same validation as create_tool.
 * Throws with a clear message when any field is invalid.
 */
export function buildSkill(args: Record<string, unknown>): Skill {
  const { name, description, instructions, autoUrlPattern, tools } = args;

  if (typeof name !== 'string' || !SKILL_NAME_RE.test(name)) {
    throw new Error(
      'create_skill: "name" must be an identifier-like string (letters, digits, underscores; starting with a letter).',
    );
  }
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new Error('create_skill: "description" must be a non-empty string.');
  }
  if (typeof instructions !== 'string' || instructions.trim().length === 0) {
    throw new Error('create_skill: "instructions" must be a non-empty string.');
  }

  let coercedAutoUrlPattern: string | undefined;
  if (autoUrlPattern !== undefined && autoUrlPattern !== null) {
    if (typeof autoUrlPattern !== 'string') {
      throw new Error('create_skill: "autoUrlPattern" must be a string when provided.');
    }
    const trimmed = autoUrlPattern.trim();
    if (trimmed.length > 0) {
      coercedAutoUrlPattern = trimmed;
    }
  }

  let coercedTools: GeneratedTool[] | undefined;
  if (tools !== undefined && tools !== null) {
    if (!Array.isArray(tools)) {
      throw new Error('create_skill: "tools" must be an array when provided.');
    }
    coercedTools = tools.map((tool, i) => {
      if (tool === null || typeof tool !== 'object' || Array.isArray(tool)) {
        throw new Error(`create_skill: "tools[${i}]" must be a tool object.`);
      }
      return buildGeneratedTool(tool as Record<string, unknown>);
    });
  }

  const skill: Skill = {
    id: crypto.randomUUID(),
    name,
    description,
    instructions,
    enabled: true,
    createdAt: Date.now(),
  };
  if (coercedTools !== undefined) skill.tools = coercedTools;
  if (coercedAutoUrlPattern !== undefined) skill.autoUrlPattern = coercedAutoUrlPattern;
  return skill;
}

/**
 * Validate create_command arguments and build a Command.
 * Throws with a clear message when any field is invalid.
 */
export function buildCommand(args: Record<string, unknown>): Command {
  const { name, description, template } = args;

  if (typeof name !== 'string' || !COMMAND_NAME_RE.test(name)) {
    throw new Error(
      'create_command: "name" must be a string of letters, digits, underscores or hyphens.',
    );
  }
  if (typeof template !== 'string' || template.trim().length === 0) {
    throw new Error('create_command: "template" must be a non-empty string.');
  }

  let coercedDescription: string | undefined;
  if (description !== undefined && description !== null) {
    if (typeof description !== 'string') {
      throw new Error('create_command: "description" must be a string when provided.');
    }
    const trimmed = description.trim();
    if (trimmed.length > 0) {
      coercedDescription = trimmed;
    }
  }

  const command: Command = {
    id: crypto.randomUUID(),
    name,
    template,
    createdAt: Date.now(),
  };
  if (coercedDescription !== undefined) command.description = coercedDescription;
  return command;
}

/**
 * Validate create_hook arguments and build a Hook.
 * Throws with a clear message when any field is invalid.
 */
export function buildHook(args: Record<string, unknown>): Hook {
  const { name, event, match, action } = args;

  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('create_hook: "name" must be a non-empty string.');
  }
  if (typeof event !== 'string' || !HOOK_EVENTS.includes(event as Hook['event'])) {
    throw new Error(
      `create_hook: "event" must be one of ${HOOK_EVENTS.join(', ')}.`,
    );
  }
  if (action === null || typeof action !== 'object' || Array.isArray(action)) {
    throw new Error('create_hook: "action" must be an object {type, value}.');
  }

  const { type, value } = action as Record<string, unknown>;
  if (typeof type !== 'string' || !HOOK_ACTION_TYPES.includes(type as Hook['action']['type'])) {
    throw new Error(
      `create_hook: "action.type" must be one of ${HOOK_ACTION_TYPES.join(', ')}.`,
    );
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('create_hook: "action.value" must be a non-empty string.');
  }

  let coercedMatch: string | undefined;
  if (match !== undefined && match !== null) {
    if (typeof match !== 'string') {
      throw new Error('create_hook: "match" must be a string when provided.');
    }
    const trimmed = match.trim();
    if (trimmed.length > 0) {
      coercedMatch = trimmed;
    }
  }

  const hook: Hook = {
    id: crypto.randomUUID(),
    name,
    event: event as Hook['event'],
    action: { type: type as Hook['action']['type'], value },
    enabled: true,
    createdAt: Date.now(),
  };
  if (coercedMatch !== undefined) hook.match = coercedMatch;
  return hook;
}
