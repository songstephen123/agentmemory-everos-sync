/**
 * Maps agentmemory observations to EverOS memory-add payloads.
 *
 * Mapping strategy:
 *   sender_id  = obs.agentId (e.g. "claude-code", "cursor")
 *   role       = "assistant" (all agentmemory observations are agent-side)
 *   content    = formatted Markdown block (depends on observation type)
 *   timestamp  = parsed from obs.timestamp ISO-8601
 *   app_id     = from mapping config or "agentmemory"
 *   project_id = from mapping config or extracted from git
 *   user_id    = from mapping config or "default"
 */

import { AgentMemoryObservation, SessionSummary } from "./types.js";
import { SyncConfig } from "./config.js";

export interface MappedMemoryPayload {
  sessionId: string;
  senderId: string;
  content: string;
  role: "user" | "assistant" | "tool";
  appId: string;
  projectId: string;
  timestampMs: number;
  userId: string;
}

/**
 * Resolve the EverOS user_id for a given agent_id.
 */
export function resolveUserId(
  agentId: string | undefined,
  config: SyncConfig,
): string {
  if (agentId && config.userIdMapping[agentId]) {
    return config.userIdMapping[agentId];
  }
  return "default";
}

/**
 * Resolve app_id from project path.
 */
export function resolveAppId(
  projectPath: string | undefined,
  config: SyncConfig,
): string {
  if (projectPath && config.appMapping[projectPath]) {
    return config.appMapping[projectPath];
  }
  return "agentmemory";
}

/**
 * Resolve project_id from project path.
 * Falls back to extracting the directory name.
 */
export function resolveProjectId(
  projectPath: string | undefined,
  config: SyncConfig,
): string {
  if (projectPath && config.projectMapping[projectPath]) {
    return config.projectMapping[projectPath];
  }
  if (projectPath) {
    // Extract last path segment as project name
    const segments = projectPath.replace(/\/$/, "").split("/");
    return segments[segments.length - 1] || "default";
  }
  return "default";
}

/**
 * Format an observation's content as Markdown for EverOS storage.
 * The output is human-readable and self-contained, suitable for
 * being read directly in ~/.everos/<app>/<project>/users/<user>/episodes/.
 */
export function formatObservationContent(obs: AgentMemoryObservation): string {
  const parts: string[] = [];

  // Header with type and title
  const typeIcon = OBSERVATION_TYPE_ICONS[obs.type] || "📌";
  parts.push(`### ${typeIcon} ${obs.title}`);

  if (obs.subtitle) {
    parts.push(`_${obs.subtitle}_`);
  }

  // Main narrative or facts
  if (obs.narrative) {
    parts.push("");
    parts.push(obs.narrative);
  } else if (obs.facts.length > 0) {
    parts.push("");
    for (const fact of obs.facts) {
      parts.push(`- ${fact}`);
    }
  }

  // File references
  if (obs.files.length > 0) {
    parts.push("");
    parts.push("**Files:**");
    for (const f of obs.files.slice(0, 10)) {
      parts.push(`- \`${f}\``);
    }
    if (obs.files.length > 10) {
      parts.push(`- ... and ${obs.files.length - 10} more`);
    }
  }

  // Concepts as tags
  if (obs.concepts.length > 0) {
    parts.push("");
    const tags = obs.concepts.map((c) => `\`#${c}\``).join(" ");
    parts.push(tags);
  }

  // Confidence and importance
  if (obs.confidence !== undefined || obs.importance !== undefined) {
    const meta: string[] = [];
    if (obs.confidence !== undefined) {
      meta.push(`confidence: ${obs.confidence.toFixed(2)}`);
    }
    if (obs.importance !== undefined) {
      meta.push(`importance: ${obs.importance}/10`);
    }
    parts.push("");
    parts.push(`_${meta.join(" | ")}_`);
  }

  return parts.join("\n") + "\n";
}

/**
 * Format a session summary as a Markdown document for EverOS storage.
 */
export function formatSessionSummaryContent(summary: SessionSummary): string {
  const parts: string[] = [];

  parts.push(`## Session: ${summary.title}`);
  parts.push("");
  parts.push(summary.narrative);

  if (summary.keyDecisions.length > 0) {
    parts.push("");
    parts.push("### Key Decisions");
    for (const d of summary.keyDecisions) {
      parts.push(`- ${d}`);
    }
  }

  if (summary.filesModified.length > 0) {
    parts.push("");
    parts.push("### Files Modified");
    for (const f of summary.filesModified.slice(0, 20)) {
      parts.push(`- \`${f}\``);
    }
  }

  if (summary.concepts.length > 0) {
    parts.push("");
    parts.push("### Concepts");
    const tags = summary.concepts.map((c) => `\`#${c}\``).join(" ");
    parts.push(tags);
  }

  parts.push("");
  parts.push(
    `_${summary.observationCount} observations | created ${summary.createdAt}_`,
  );

  return parts.join("\n") + "\n";
}

/**
 * Map an agentmemory observation to an EverOS memory-add payload.
 */
export function mapObservationToAddPayload(
  obs: AgentMemoryObservation,
  config: SyncConfig,
): MappedMemoryPayload {
  const userId = resolveUserId(obs.agentId, config);
  const appId = resolveAppId(obs.project, config);
  const projectId = resolveProjectId(obs.project, config);
  const content = formatObservationContent(obs);

  let timestampMs: number;
  try {
    timestampMs = new Date(obs.timestamp).getTime();
    if (isNaN(timestampMs)) timestampMs = Date.now();
  } catch {
    timestampMs = Date.now();
  }

  return {
    sessionId: obs.sessionId,
    senderId: obs.agentId || userId,
    content,
    role: "assistant",
    appId,
    projectId,
    timestampMs,
    userId,
  };
}

/**
 * Map a session summary to an EverOS memory-add payload.
 */
export function mapSummaryToAddPayload(
  summary: SessionSummary,
  config: SyncConfig,
): MappedMemoryPayload {
  const userId = resolveUserId(undefined, config);
  const appId = resolveAppId(summary.project, config);
  const projectId = resolveProjectId(summary.project, config);
  const content = formatSessionSummaryContent(summary);

  let timestampMs: number;
  try {
    timestampMs = new Date(summary.createdAt).getTime();
    if (isNaN(timestampMs)) timestampMs = Date.now();
  } catch {
    timestampMs = Date.now();
  }

  return {
    sessionId: summary.sessionId,
    senderId: userId,
    content,
    role: "assistant",
    appId,
    projectId,
    timestampMs,
    userId,
  };
}

const OBSERVATION_TYPE_ICONS: Record<string, string> = {
  file_read: "📖",
  write: "✏️",
  edit: "🔧",
  command_run: "⚡",
  search: "🔍",
  web_fetch: "🌐",
  conversation: "💬",
  error: "❌",
  decision: "🎯",
  discovery: "💡",
  subagent: "🤖",
  notification: "🔔",
  task: "✅",
  image: "🖼️",
  other: "📌",
};
