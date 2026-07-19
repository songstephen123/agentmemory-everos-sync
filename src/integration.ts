/**
 * Integration script: bridges agentmemory → EverOS.
 *
 * Polls agentmemory's REST API for new observations and pushes
 * them to EverOS as memory messages. Designed to run as a
 * sidecar process alongside both services.
 *
 * Usage:
 *   npx tsx src/integration.ts [--once] [--interval-ms 30000]
 */

import { EverOSClient } from "./client.js";
import { SyncConfig, resolveConfig } from "./config.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

// ── Config ──────────────────────────────────────────────────────────

const AGENTMEMORY_URL = process.env.AGENTMEMORY_URL || "http://localhost:3111";
const EVEROS_URL = process.env.EVEROS_URL || "http://localhost:3131";
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || "30000", 10);

function loadConfig(): SyncConfig {
  const configPath = resolve(
    process.env.HOME || "~",
    ".agentmemory/everos-sync.json",
  );
  let fileConfig: Partial<SyncConfig> = {};
  try {
    fileConfig = JSON.parse(readFileSync(configPath, "utf-8"));
  } catch {
    console.warn(`[bridge] No config file at ${configPath}, using defaults`);
  }
  return resolveConfig({
    ...fileConfig,
    everosUrl: EVEROS_URL,
    enabled: true,
  });
}

// ── Agentmemory API types ───────────────────────────────────────────

interface AmSession {
  id: string;
  project?: string;
  cwd?: string;
  observationCount?: number;
  startedAt?: string;
  status?: string;
  endedAt?: string;
  updatedAt?: string;
}

interface AmObservation {
  id: string;
  sessionId: string;
  timestamp: string;
  type: string;
  title: string;
  subtitle?: string;
  facts?: string[];
  narrative?: string;
  concepts?: string[];
  files?: string[];
  importance?: number;
  confidence?: number;
  agentId?: string;
  project?: string;
  hookType?: string;
  raw?: Record<string, unknown>;
}

interface AmSessionsResponse {
  sessions: AmSession[];
}

interface AmObservationsResponse {
  observations: AmObservation[];
}

// ── Agentmemory API helpers ─────────────────────────────────────────

async function fetchSessions(): Promise<AmSession[]> {
  const res = await fetch(`${AGENTMEMORY_URL}/agentmemory/sessions`);
  if (!res.ok) throw new Error(`Sessions fetch failed: ${res.status}`);
  const data: AmSessionsResponse = await res.json();
  return (data.sessions || []).filter((s) => s.id);
}

async function fetchObservations(sessionId: string): Promise<AmObservation[]> {
  const res = await fetch(
    `${AGENTMEMORY_URL}/agentmemory/observations?sessionId=${encodeURIComponent(sessionId)}`,
  );
  if (!res.ok) throw new Error(`Observations fetch failed: ${res.status}`);
  const data: AmObservationsResponse = await res.json();
  return data.observations || [];
}

// ── Format helpers ──────────────────────────────────────────────────

function formatObservationContent(obs: AmObservation): string {
  switch (obs.type) {
    case "conversation":
      return obs.narrative || obs.title;

    case "command_run": {
      const label = obs.subtitle || obs.title;
      const detail = obs.narrative
        ? obs.narrative.slice(0, 600)
        : "";
      return `[Tool: ${label}]\n${detail}`.trim();
    }

    case "file_read":
    case "file_write":
    case "file_edit": {
      const files = (obs.files && obs.files.length > 0)
        ? obs.files.map((f) => `\`${f}\``).join(", ")
        : obs.subtitle || "";
      const detail = obs.narrative
        ? obs.narrative.slice(0, 400)
        : "";
      return `[${obs.type}: ${files}]\n${detail}`.trim();
    }

    case "error": {
      const label = obs.subtitle || obs.title;
      const detail = obs.narrative
        ? obs.narrative.slice(0, 600)
        : "";
      return `[Error: ${label}]\n${detail}`.trim();
    }

    default: {
      const label = obs.subtitle || obs.title;
      const detail = obs.narrative
        ? obs.narrative.slice(0, 400)
        : (obs.facts || []).slice(0, 3).join("; ");
      return `[${obs.type}: ${label}]\n${detail}`.trim();
    }
  }
}

// ── Sync state ──────────────────────────────────────────────────────

interface SyncState {
  lastSyncedAt: string;
  syncedObservationIds: string[];
}

function loadState(): SyncState {
  try {
    const raw = readFileSync(
      resolve(process.env.HOME || "~", ".agentmemory/sync-state.json"),
      "utf-8",
    );
    const parsed = JSON.parse(raw);
    return {
      lastSyncedAt: parsed.lastSyncedAt || "1970-01-01T00:00:00Z",
      syncedObservationIds: parsed.syncedObservationIds || [],
    };
  } catch {
    return {
      lastSyncedAt: "1970-01-01T00:00:00Z",
      syncedObservationIds: [],
    };
  }
}

function saveState(state: SyncState): void {
  const dir = resolve(process.env.HOME || "~", ".agentmemory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "sync-state.json"), JSON.stringify(state, null, 2));
}

// ── Sync logic ──────────────────────────────────────────────────────

function resolveAppId(project: string | undefined, config: SyncConfig): string {
  if (project && config.appMapping[project]) return config.appMapping[project];
  return "agentmemory";
}

function resolveProjectId(project: string | undefined, _config: SyncConfig): string {
  if (project) {
    const segments = project.replace(/\/$/, "").split("/");
    return segments[segments.length - 1] || "default";
  }
  return "default";
}

function resolveUserId(config: SyncConfig): string {
  return config.userIdMapping["claude-code"] || "oao";
}

/** Map observation type to conversation role for agent trajectory structure. */
function obsRole(obsType: string): "user" | "assistant" {
  if (obsType === "conversation") return "user";
  return "assistant";
}

/** Max observations per memcell to keep LLM processing under timeout. */
const CHUNK_SIZE = 20;

async function syncOnce(): Promise<number> {
  const config = loadConfig();
  const client = new EverOSClient({
    baseUrl: config.everosUrl,
    apiKey: config.everosApiKey,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    circuitBreakerThreshold: config.circuitBreakerThreshold,
    circuitBreakerRecoverySeconds: config.circuitBreakerRecoverySeconds,
  });

  const state = loadState();
  const syncedIds = new Set(state.syncedObservationIds);
  let synced = 0;

  try {
    const sessions = await fetchSessions();

    for (const session of sessions) {
      if ((session.observationCount ?? 1) === 0) continue;

      const observations = await fetchObservations(session.id);
      if (observations.length === 0) continue;

      const newObs = observations.filter(
        (o) => !syncedIds.has(o.id) && config.syncTypes.includes(o.type as any),
      );
      if (newObs.length === 0) continue;

      const appId = resolveAppId(session.project, config);
      const projectId = resolveProjectId(session.project, config);
      const userId = resolveUserId(config);

      // Sort by timestamp to preserve causal order within a memcell.
      newObs.sort((a, b) => {
        const ta = new Date(a.timestamp).getTime();
        const tb = new Date(b.timestamp).getTime();
        return isNaN(ta) || isNaN(tb) ? 0 : ta - tb;
      });

      // Build multi-turn messages: one memcell per session-sync-cycle that
      // preserves the user / assistant turn structure EverOS's
      // AgentCaseExtractor expects. Chunk into smaller batches so the LLM
      // pipeline stays under the HTTP timeout.
      const messages = newObs.map((obs) => {
        const role = obsRole(obs.type);
        let timestampMs: number;
        try {
          timestampMs = new Date(obs.timestamp).getTime();
          if (isNaN(timestampMs)) timestampMs = Date.now();
        } catch {
          timestampMs = Date.now();
        }
        return {
          senderId: userId,
          role,
          timestampMs,
          content: formatObservationContent(obs),
        };
      });

      let sessionFailed = false;
      for (let i = 0; i < messages.length; i += CHUNK_SIZE) {
        const chunk = messages.slice(i, i + CHUNK_SIZE);
        try {
          await client.addMemories(session.id, chunk, { appId, projectId });
        } catch (err) {
          console.warn(
            `[bridge] Failed to sync chunk for session ${session.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
          sessionFailed = true;
          break;
        }
      }

      if (sessionFailed) continue;

      for (const obs of newObs) syncedIds.add(obs.id);
      synced += newObs.length;

      try {
        await client.flushMemory(session.id, appId, projectId);
      } catch {
        // best-effort
      }
    }

    state.lastSyncedAt = new Date().toISOString();
    state.syncedObservationIds = Array.from(syncedIds);
    saveState(state);
  } catch (err) {
    console.error(
      `[bridge] Sync error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return synced;
}

// ── Main ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const once = args.includes("--once");

  console.log("[bridge] agentmemory ↔ EverOS sync bridge starting");
  console.log(`[bridge] Agentmemory: ${AGENTMEMORY_URL}`);
  console.log(`[bridge] EverOS: ${EVEROS_URL}`);

  if (once) {
    const n = await syncOnce();
    console.log(`[bridge] Single sync complete: ${n} observations synced`);
    return;
  }

  const interval = parseInt(
    args.find((a) => a.startsWith("--interval-ms="))?.split("=")[1] ||
      String(POLL_INTERVAL_MS),
    10,
  );

  console.log(`[bridge] Polling every ${interval}ms`);

  const tick = async () => {
    try {
      const n = await syncOnce();
      if (n > 0) console.log(`[bridge] Tick: ${n} observations synced`);
    } catch {
      // Errors logged in syncOnce
    }
  };

  await tick();

  setInterval(tick, interval);
}

main().catch((err) => {
  console.error("[bridge] Fatal error:", err);
  process.exit(1);
});
