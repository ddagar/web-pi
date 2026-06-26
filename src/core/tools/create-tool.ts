// The create_tool meta-tool: lets the agent author a new, reusable tool.
// CREATE_TOOL_DEF describes it to the model; buildGeneratedTool validates the
// supplied arguments and constructs a GeneratedTool record for persistence.

import { PRIMITIVES } from '@/src/core/constants';
import type { GeneratedTool, JSONSchema, ToolDef } from '@/src/core/types';

/** Reserved names that a generated tool may not shadow. */
const RESERVED = new Set<string>(['create_tool', ...PRIMITIVES]);

/** Names must look like a sane identifier-ish tool name. */
const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

export const CREATE_TOOL_DEF: ToolDef = {
  name: 'create_tool',
  description:
    'Author a new reusable tool — do this proactively whenever a task involves a repeatable ' +
    'capability, a multi-step routine, or integrating an external/MCP service; building the right ' +
    'tool is the work, not overhead. Provide a name, a description, a JSON Schema for its ' +
    'parameters, and a JS body. The code runs sandboxed as `async (args, host) => { ... }` and may ' +
    'only call the allowlisted primitives via `host.<primitive>(args)` ' +
    `(${PRIMITIVES.join(', ')}). Use host.http_fetch to reach HTTP/JSON-RPC APIs and MCP servers. ` +
    'It must return JSON-serializable data. Once created, invoke the new tool by its name like any other tool.',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Unique tool name (identifier-like: letters, digits, underscores).',
      },
      description: {
        type: 'string',
        description: 'What the tool does and when to use it.',
      },
      parameters: {
        type: 'object',
        description: 'JSON Schema (type:"object") describing the tool\'s parameters.',
      },
      code: {
        type: 'string',
        description:
          'JS body for `async (args, host) => { ... }`. Use `await host.<primitive>(args)` to act; return JSON-serializable data.',
      },
    },
    required: ['name', 'description', 'parameters', 'code'],
  },
};

/**
 * Validate the create_tool arguments and build a GeneratedTool.
 * Throws with a clear message when any field is invalid.
 */
export function buildGeneratedTool(args: Record<string, unknown>): GeneratedTool {
  const { name, description, parameters, code } = args;

  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new Error(
      'create_tool: "name" must be an identifier-like string (letters, digits, underscores; starting with a letter).',
    );
  }
  if (RESERVED.has(name)) {
    throw new Error(`create_tool: "${name}" is a reserved name and cannot be used.`);
  }
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new Error('create_tool: "description" must be a non-empty string.');
  }
  if (
    parameters === null ||
    typeof parameters !== 'object' ||
    Array.isArray(parameters) ||
    (parameters as Record<string, unknown>).type !== 'object'
  ) {
    throw new Error('create_tool: "parameters" must be a JSON Schema object with type "object".');
  }
  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new Error('create_tool: "code" must be a non-empty string.');
  }

  // Normalize the schema so downstream consumers always get a well-formed shape.
  const raw = parameters as Record<string, unknown>;
  const normalized: JSONSchema = {
    ...raw,
    type: 'object',
    properties:
      raw.properties && typeof raw.properties === 'object'
        ? (raw.properties as Record<string, unknown>)
        : {},
  };

  return {
    name,
    description,
    parameters: normalized,
    code,
    createdAt: Date.now(),
  };
}
