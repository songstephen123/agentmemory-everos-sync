/**
 * @agentmemory/everos-sync
 *
 * Bidirectional sync bridge between agentmemory and EverOS.
 *
 * agentmemory excels at zero-friction capture (12 hooks, 20+ agent support).
 * EverOS excels at portable, Markdown-backed storage (human-readable, Git-versionable).
 * This bridge combines them: agentmemory auto-captures, EverOS persists as Markdown.
 *
 * @example
 * ```typescript
 * import { EverOSSyncBridge } from "@agentmemory/everos-sync";
 *
 * const bridge = new EverOSSyncBridge({
 *   enabled: true,
 *   everosUrl: "http://localhost:8000",
 *   userIdMapping: { "claude-code": "oao" },
 * });
 *
 * bridge.on((event) => {
 *   if (event.type === "flush") {
 *     console.log(`Synced ${event.count} observations`);
 *   }
 * });
 *
 * bridge.start();
 *
 * // When agentmemory captures an observation:
 * await bridge.onObservation(observation);
 *
 * // When session ends:
 * await bridge.onSessionEnd(sessionId, summary);
 *
 * // On shutdown:
 * await bridge.stop();
 * ```
 */

// Re-export everything for consumers
export { EverOSSyncBridge } from "./bridge.js";
export type { BridgeStats, BridgeEventType, BridgeEventHandler } from "./bridge.js";

export { EverOSClient, EverOSApiError, EverOSUnavailableError } from "./client.js";
export type { EverOSClientOptions } from "./client.js";

export {
  resolveConfig,
  DEFAULT_CONFIG,
  loadConfigFromEnv,
} from "./config.js";
export type { SyncConfig } from "./config.js";

export {
  mapObservationToAddPayload,
  mapSummaryToAddPayload,
  formatObservationContent,
  formatSessionSummaryContent,
  resolveUserId,
  resolveAppId,
  resolveProjectId,
} from "./mapper.js";
export type { MappedMemoryPayload } from "./mapper.js";

// Re-export types for consumers
export type * from "./types.js";
