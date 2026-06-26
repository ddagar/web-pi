// Web-Pi shared type contract.
// Every module codes against these types. Keep this file dependency-free.

// ─────────────────────────────────────────────────────────────────────────────
// Chat & messages
// ─────────────────────────────────────────────────────────────────────────────

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  /** Provider-assigned (or synthesized) unique id for this call. */
  id: string;
  name: string;
  /** Parsed arguments object. */
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  /** Plain text content. May be empty when an assistant message only has toolCalls. */
  content: string;
  /** Present on assistant messages that request tool execution. */
  toolCalls?: ToolCall[];
  /** Present on `tool` messages: which assistant toolCall.id this answers. */
  toolCallId?: string;
  /** Tool name, for `tool` messages (some providers require it). */
  name?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tools
// ─────────────────────────────────────────────────────────────────────────────

/** A minimal JSON Schema object describing a tool's parameters. */
export interface JSONSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  [k: string]: unknown;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: JSONSchema;
}

export interface ToolResult {
  toolCallId: string;
  /** Stringified result fed back to the model. */
  content: string;
  isError?: boolean;
}

/** A user-/agent-generated tool persisted in storage and run in the sandbox. */
export interface GeneratedTool {
  name: string;
  description: string;
  parameters: JSONSchema;
  /** JS body. Receives (args, host) and returns a JSON-serializable value.
   *  `host` exposes the allowlisted primitives (see PRIMITIVES). */
  code: string;
  createdAt: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider adapters
// ─────────────────────────────────────────────────────────────────────────────

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'deepseek'
  | 'openai-compatible';

export type StreamDelta =
  | { type: 'text'; text: string }
  /** Streamed partial JSON for a tool call's arguments. */
  | { type: 'tool_call'; id: string; name: string; argsDelta: string }
  /** A tool call finished streaming its arguments. */
  | { type: 'tool_call_done'; id: string }
  | { type: 'done'; finishReason: string }
  | { type: 'error'; error: string };

export interface ChatRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  apiKey: string;
  /** Required for openai-compatible; optional override for others. */
  baseURL?: string;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ProviderAdapter {
  id: ProviderId;
  /** Human label, e.g. "Anthropic (Claude)". */
  label: string;
  /** Default model id used when none configured. */
  defaultModel: string;
  stream(req: ChatRequest): AsyncIterable<StreamDelta>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Settings (persisted in chrome.storage.local under STORAGE_KEYS.settings)
// ─────────────────────────────────────────────────────────────────────────────

export interface ProviderSettings {
  apiKey: string;
  baseURL?: string;
  model: string;
}

/** A user-defined OpenAI-compatible provider (any base URL). Referenced as `custom:<id>`. */
export interface CustomProvider {
  id: string;
  label: string;
  baseURL: string;
  apiKey: string;
  model: string;
}

/** Auto-summarize old turns when the transcript nears the context window. */
export interface CompactionSettings {
  enabled: boolean;
  /** Approximate context window (tokens) to stay under. */
  contextTokens: number;
  /** Number of most-recent messages always kept verbatim. */
  keepRecent: number;
}

/** Per-site standing instructions (AGENTS.md analog), applied when the active URL matches. */
export interface SiteInstruction {
  /** Substring or regex tested against the active tab URL. */
  pattern: string;
  instructions: string;
}

/** A configurable keyboard shortcut handled inside the panel. */
export interface Keybinding {
  /** e.g. "Escape", "Mod+K", "Mod+/" (Mod = Cmd on macOS, Ctrl elsewhere). */
  key: string;
  /** 'send' | 'abort' | 'clear' | 'commands' | 'options' | `command:<name>`. */
  action: string;
}

export interface Settings {
  /** A builtin ProviderId, or `custom:<id>` for a CustomProvider. */
  activeProvider: string;
  providers: Record<ProviderId, ProviderSettings>;
  /** Additional user-defined OpenAI-compatible providers. */
  customProviders?: CustomProvider[];
  /** System prompt override; falls back to the built-in default when empty. */
  systemPrompt?: string;
  /** Global standing instructions, always appended to the system prompt (AGENTS.md analog). */
  instructions?: string;
  /** Per-site instructions appended when the active URL matches. */
  siteInstructions?: SiteInstruction[];
  temperature?: number;
  /** Hide the tool-call / tool-result activity log in the chat. */
  hideLogs?: boolean;
  /** Message compaction config (defaults applied when omitted). */
  compaction?: CompactionSettings;
  /** Master switch for event hooks (default true). */
  hooksEnabled?: boolean;
  /** Configurable in-panel keyboard shortcuts. */
  keybindings?: Keybinding[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Extension surface stores (each in its own chrome.storage.local key)
// ─────────────────────────────────────────────────────────────────────────────

/** A progressively-loaded capability package: instructions + optional bundled tools. */
export interface Skill {
  id: string;
  name: string;
  description: string;
  /** Full guidance, injected into context only when the skill is activated. */
  instructions: string;
  /** Tools bundled with the skill, registered when it activates. */
  tools?: GeneratedTool[];
  /** When the active tab URL matches this substring/regex, auto-activate the skill. */
  autoUrlPattern?: string;
  enabled: boolean;
  createdAt: number;
}

/** A user/agent-defined slash command that expands a template into a prompt. */
export interface Command {
  id: string;
  /** Invoked as /name. */
  name: string;
  description?: string;
  /** Prompt template; `$ARGS` is replaced with the text after the command. */
  template: string;
  createdAt: number;
}

/** A lifecycle hook. Injects context or posts a notice — never runs a turn autonomously. */
export interface Hook {
  id: string;
  name: string;
  event: 'user_message' | 'turn_done' | 'navigation';
  /** Substring/regex tested against the message text (or URL for navigation). */
  match?: string;
  action: { type: 'inject' | 'notify'; value: string };
  enabled: boolean;
  createdAt: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// @-mentions
// ─────────────────────────────────────────────────────────────────────────────

export type Mention =
  | { kind: 'tab'; tabId: number; title: string; url: string }
  | { kind: 'url'; url: string }
  | { kind: 'active' };

// ─────────────────────────────────────────────────────────────────────────────
// Sessions (tree-structured, persisted)
// ─────────────────────────────────────────────────────────────────────────────

export interface SessionNode {
  id: string;
  parentId: string | null;
  message: ChatMessage;
  createdAt: number;
}

export interface Session {
  id: string;
  title: string;
  nodes: Record<string, SessionNode>;
  /** Currently active leaf; the path root→leaf is the live transcript. */
  headId: string | null;
  createdAt: number;
  updatedAt: number;
  /** Rolling summary of compacted older messages, and how many are covered. */
  compaction?: { summary: string; coveredCount: number };
}

// ─────────────────────────────────────────────────────────────────────────────
// Panel ⇄ Background protocol (chrome.runtime port "web-pi")
// ─────────────────────────────────────────────────────────────────────────────

export type PanelToBg =
  | { type: 'user_message'; text: string; mentions: Mention[] }
  | { type: 'abort' }
  | { type: 'get_state' }
  | { type: 'set_settings'; settings: Settings }
  | { type: 'slash'; command: string; args: string };

export type BgToPanel =
  | { type: 'state'; settings: Settings; tools: ToolSummary[]; transcript: ChatMessage[] }
  | { type: 'assistant_start' }
  | { type: 'assistant_delta'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'tool_result'; result: ToolResult }
  | { type: 'turn_done' }
  | { type: 'notice'; text: string }
  | { type: 'error'; error: string };

export interface ToolSummary {
  name: string;
  description: string;
  source: 'builtin' | 'generated' | 'skill';
}

// ─────────────────────────────────────────────────────────────────────────────
// Primitive RPC (sandbox/content ⇄ background)
// ─────────────────────────────────────────────────────────────────────────────

export interface PrimitiveCall {
  id: string;
  primitive: string;
  args: Record<string, unknown>;
}

export interface PrimitiveResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}
