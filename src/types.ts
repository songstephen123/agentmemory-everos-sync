/**
 * TypeScript types matching the EverOS REST API contract.
 * Mirrors the Pydantic models on the EverOS side (everos.memory.models).
 */

// --- API Request Types ---

export interface EverOSMemoryAddRequest {
  session_id: string;
  app_id: string;
  project_id: string;
  messages: EverOSMessage[];
}

export interface EverOSMessage {
  sender_id: string;
  sender_name?: string | null;
  role: "user" | "assistant" | "tool";
  timestamp: number; // Unix epoch MILLISECONDS
  content: string;
}

export interface EverOSMemoryFlushRequest {
  session_id: string;
  app_id?: string;
  project_id?: string;
}

export interface EverOSMemorySearchRequest {
  user_id?: string | null;
  agent_id?: string | null;
  app_id?: string;
  project_id?: string;
  query: string;
  method?: "keyword" | "vector" | "hybrid" | "agentic";
  top_k?: number;
  include_profile?: boolean;
  enable_llm_rerank?: boolean;
  filters?: Record<string, unknown> | null;
}

export interface EverOSMemoryGetRequest {
  user_id?: string | null;
  agent_id?: string | null;
  app_id?: string;
  project_id?: string;
  memory_type?: "episode" | "profile" | "agent_case" | "agent_skill";
  page?: number;
  page_size?: number;
}

// --- API Response Types ---

export interface EverOSApiResponse<T = unknown> {
  request_id?: string;
  data: T;
  error?: {
    code: string;
    message: string;
    timestamp: string;
    path: string;
  };
}

export interface EverOSMemoryAddResponse {
  message_count: number;
  status: "accumulated" | "extracted";
}

export interface EverOSMemoryFlushResponse {
  status: "extracted" | "no_extraction";
}

export interface SearchEpisodeItem {
  id: string;
  user_id: string;
  app_id: string;
  project_id: string;
  session_id: string;
  timestamp: number;
  summary?: string;
  subject?: string;
  score?: number;
  atomic_facts?: SearchAtomicFactItem[];
}

export interface SearchAtomicFactItem {
  fact: string;
}

export interface SearchProfileItem {
  id: string;
  user_id: string;
  app_id: string;
  project_id: string;
  profile_data: Record<string, unknown>;
  score?: number | null;
}

export interface SearchAgentCaseItem {
  id: string;
  agent_id: string;
  task_intent?: string;
  approach?: string;
  quality_score?: number;
  score?: number;
}

export interface SearchAgentSkillItem {
  id: string;
  agent_id: string;
  name: string;
  description?: string;
  confidence?: number;
  score?: number;
}

export interface EverOSMemorySearchResponse {
  episodes: SearchEpisodeItem[];
  profiles: SearchProfileItem[];
  agent_cases: SearchAgentCaseItem[];
  agent_skills: SearchAgentSkillItem[];
  unprocessed_messages?: unknown[];
}

export interface EverOSMemoryGetResponse {
  items: {
    id: string;
    summary?: string;
    timestamp: number;
    [key: string]: unknown;
  }[];
  total: number;
  page: number;
  page_size: number;
}

// --- agentmemory-side Observation Types (for mapping) ---

export type ObservationType =
  | "file_read"
  | "file_write"
  | "file_edit"
  | "write"
  | "edit"
  | "command_run"
  | "search"
  | "web_fetch"
  | "conversation"
  | "error"
  | "decision"
  | "discovery"
  | "subagent"
  | "notification"
  | "task"
  | "image"
  | "other";

export interface AgentMemoryObservation {
  id: string;
  sessionId: string;
  timestamp: string; // ISO 8601
  type: ObservationType;
  title: string;
  subtitle?: string;
  facts: string[];
  narrative: string;
  concepts: string[];
  files: string[];
  importance: number; // 1-10
  confidence?: number; // 0-1
  agentId?: string;
  project?: string;
}

export interface SessionSummary {
  sessionId: string;
  project: string;
  createdAt: string;
  title: string;
  narrative: string;
  keyDecisions: string[];
  filesModified: string[];
  concepts: string[];
  observationCount: number;
}
