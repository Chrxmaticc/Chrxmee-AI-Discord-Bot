// cogs/agent/types.ts — shared types for the server agent.

export interface AgentToolCall {
  id: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: AgentToolCall[];
  tool_call_id?: string;
}

export interface AgentToolDef {
  type?: string;
  function: {
    name: string;
    description?: string;
    parameters?: {
      type?: string;
      properties?: Record<string, unknown>;
      required?: string[];
    };
  };
}

export interface AgentChatOptions {
  tools?: AgentToolDef[];
  temperature?: number;
  maxTokens?: number;
}

export interface AgentChatResult {
  content: string;
  toolCalls: AgentToolCall[];
  model: string;
}

export interface AgentUndoAction {
  type: string;
  [key: string]: unknown;
}

export interface AgentToolOutcome {
  ok: boolean;
  summary?: string;
  result?: string;
  error?: string;
  undo?: AgentUndoAction[];
}

export interface AgentProgress {
  actions: string[];
  results: string[];
  undoCount?: number;
}

export interface AgentRunResult {
  text: string;
  actions: string[];
  undo: AgentUndoAction[];
}

export interface MemoryStore {
  get(key: string): unknown;
  set(key: string, value: unknown): unknown;
  delete?(key: string): unknown;
}

export interface AgentClient {
  memory?: MemoryStore | null;
}

export interface AgentConfig {
  verified: boolean;
  enabled: boolean;
  roles: string[];
  verifiedBy: string | null;
  verifiedAt: number | null;
  updatedAt: number;
}

export interface AgentRunInput {
  userId?: string;
  prompt?: string;
  text?: string;
  actions?: string[];
  undo?: AgentUndoAction[];
  [key: string]: unknown;
}

export interface AgentRun extends AgentRunInput {
  id: string;
  at: number;
  undone: boolean;
  undoneAt?: number;
}
