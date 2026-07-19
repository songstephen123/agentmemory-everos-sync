/**
 * SyncConfig — controls how agentmemory observations are synced to EverOS.
 *
 * Config file location: ~/.agentmemory/everos-sync.json
 * Environment variable overrides are prefixed with EVEROS_SYNC_ (e.g. EVEROS_SYNC_ENABLED=true).
 */

import { ObservationType } from "./types.js";

export interface SyncConfig {
  /** Master toggle. Disable at runtime without removing config. */
  enabled: boolean;

  /** EverOS REST API base URL. Default: http://localhost:8000 */
  everosUrl: string;

  /** Bearer token for authenticated EverOS instances. */
  everosApiKey?: string;

  /** Maximum observations to buffer before flushing. Default: 50 */
  batchSize: number;

  /** Milliseconds between automatic flushes. Default: 30000 (30s) */
  flushIntervalMs: number;

  /** Which observation types to sync. Default: all */
  syncTypes: ObservationType[];

  /** Map agent IDs to EverOS user IDs. e.g. { "claude-code": "oao" } */
  userIdMapping: Record<string, string>;

  /** Map project paths to EverOS app_id. Fallback: "agentmemory" */
  appMapping: Record<string, string>;

  /** Map project paths to EverOS project_id. Fallback: extracted from git remote. */
  projectMapping: Record<string, string>;

  /** Request timeout in milliseconds. Default: 30000 */
  timeoutMs: number;

  /** Max retries before giving up on a batch. Default: 3 */
  maxRetries: number;

  /** Circuit breaker: failures before opening. Default: 5 */
  circuitBreakerThreshold: number;

  /** Circuit breaker: seconds before half-open recovery attempt. Default: 60 */
  circuitBreakerRecoverySeconds: number;
}

export const DEFAULT_CONFIG: SyncConfig = {
  enabled: false,
  everosUrl: "http://localhost:8000",
  batchSize: 50,
  flushIntervalMs: 30000,
  syncTypes: [
    "file_read",
    "file_write",
    "file_edit",
    "write",
    "edit",
    "command_run",
    "search",
    "web_fetch",
    "conversation",
    "error",
    "decision",
    "discovery",
    "subagent",
    "notification",
    "task",
    "image",
    "other",
  ],
  userIdMapping: {},
  appMapping: {},
  projectMapping: {},
  timeoutMs: 30000,
  maxRetries: 3,
  circuitBreakerThreshold: 5,
  circuitBreakerRecoverySeconds: 60,
};

/**
 * Load config from environment variables, overriding defaults.
 * For file-based config, import and merge with JSON.parse(fs.readFileSync(...)).
 */
export function loadConfigFromEnv(): Partial<SyncConfig> {
  const prefix = "EVEROS_SYNC_";
  const overrides: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith(prefix) || value === undefined) continue;
    const configKey = key
      .slice(prefix.length)
      .toLowerCase()
      .replace(/_([a-z])/g, (_, c) => c.toUpperCase());

    // Type coercion
    if (value === "true") overrides[configKey] = true;
    else if (value === "false") overrides[configKey] = false;
    else if (/^\d+$/.test(value)) overrides[configKey] = parseInt(value, 10);
    else if (value.includes(",") && configKey === "syncTypes") {
      overrides[configKey] = value.split(",").map((s) => s.trim() as ObservationType);
    } else if (configKey === "userIdMapping" || configKey === "appMapping" || configKey === "projectMapping") {
      try {
        overrides[configKey] = JSON.parse(value);
      } catch {
        // ignore malformed JSON in env
      }
    } else {
      overrides[configKey] = value;
    }
  }

  return overrides as Partial<SyncConfig>;
}

/** Merge user config with defaults. */
export function resolveConfig(partial: Partial<SyncConfig>): SyncConfig {
  return {
    ...DEFAULT_CONFIG,
    ...partial,
    userIdMapping: { ...DEFAULT_CONFIG.userIdMapping, ...partial.userIdMapping },
    appMapping: { ...DEFAULT_CONFIG.appMapping, ...partial.appMapping },
    projectMapping: { ...DEFAULT_CONFIG.projectMapping, ...partial.projectMapping },
    syncTypes: partial.syncTypes ?? DEFAULT_CONFIG.syncTypes,
  };
}
