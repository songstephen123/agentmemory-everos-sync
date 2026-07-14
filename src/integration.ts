/**
 * Integration script: bridges agentmemory → EverOS.
 *
 * Polls agentmemory's REST API for new observations, maps them to EverOS
 * message format, and pushes via EverOS REST API. Designed to run as a
 * sidecar process alongside both services.
 *
 * Usage:
 *   npx tsx src/integration.ts [--once] [--interval-ms 30000]
 */

import { EverOSClient } from "./client.js";
import { mapObservationToAddPayload } from "./mapper.js";
import { resolveConfig } from "./config.js";
import type { SyncConfig } from "./config.js";
import { readFileSync } from "node:fs";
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

// ── Agentmemory API helpers ─────────────────────────────────────────

interface AmObservation {
  observationId: string;
  sessionId: string;
  type: string;
  content: string;
  project?: string;
  agentId?: string;
  timestamp?: string;
  metadata?: Record<string, unknown>;
}

interface AmSession {
  id: string;
  observationCount: number;
  project?: string;
}

async function fetchSessions(): Promise<AmSession[]> {
  const res = await fetch(`${AGENTMEMORY_URL}/agentmemory/sessions`);
  if (!res.ok) throw new Error(`Sessions fetch failed: ${res.status}`);
  return res.json();
}

async function fetchObservations(
  sessionId: string,
): Promise<AmObservation[]> {
  const res = await fetch(
    `${AGENTMEMORY_URL}/agentmemory/observations?sessionId=${sessionId}`,
  );
  if (!res.ok) throw new Error(`Observations fetch failed: ${res.status}`);
  const data = await res.json();
  return data.observations || data || [];
}

async function fetchSessionObservations(
  sessionId: string,
): Promise<AmObservation[]> {
  // Try the replay endpoint to get full session data
  const res = await fetch(
    `${AGENTMEMORY_URL}/agentmemory/replay/load`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId }),
    },
  );
  if (!res.ok) return [];
  const data = await res.json();
  return data.observations || [];
}

// ── Sync logic ──────────────────────────────────────────────────────

interface SyncState {
  lastSyncedAt: string;
  syncedObservationIds: Set<string>;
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
      syncedObservationIds: new Set(parsed.syncedObservationIds || []),
    };
  } catch {
    return {
      lastSyncedAt: "1970-01-01T00:00:00Z",
      syncedObservationIds: new Set(),
    };
  }
}

function saveState(state: SyncState): void {
  const { writeFileSync, mkdirSync } = require("node:fs");
  const dir = resolve(process.env.HOME || "~", ".agentmemory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, "sync-state.json"),
    JSON.stringify({
      lastSyncedAt: state.lastSyncedAt,
      syncedObservationIds: Array.from(state.syncedObservationIds),
    }, null, 2),
  );
}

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
  let synced = 0;

  try {
    const sessions = await fetchSessions();
    console.log(`[bridge] Found ${sessions.length} sessions`);

    for (const session of sessions) {
      if (session.observationCount === 0) continue;

      const observations = await fetchSessionObservations(session.id);
      if (observations.length === 0) continue;

      const newObs = observations.filter(
        (o) => !state.syncedObservationIds.has(o.observationId),
      );

      if (newObs.length === 0) continue;

      // Group by session and map to EverOS messages
      const messages = [];
      for (const obs of newObs) {
        try {
          const payload = mapObservationToAddPayload(obs as any, config);
          messages.push({
            sender_id: payload.senderId,
            role: payload.role as "user" | "assistant" | "tool",
            timestamp: payload.timestampMs || Date.now(),
            content: payload.content,
          });
        } catch {
          // Skip unmappable observations
        }
      }

      if (messages.length === 0) continue;

      // Push to EverOS
      const appId = config.appMapping[session.project || ""] || "agentmemory";
      const projectId =
        config.projectMapping[session.project || ""] ||
        session.project?.split("/").pop() ||
        "default";

      try {
        for (const msg of messages) {
          await client.addMemory(
            session.id,
            msg.sender_id,
            msg.content,
            {
              role: msg.role,
              appId,
              projectId,
              timestampMs: msg.timestamp,
            },
          );
        }
        await client.flushMemory(session.id, appId, projectId);

        for (const obs of newObs) {
          state.syncedObservationIds.add(obs.observationId);
        }
        synced += newObs.length;
        console.log(
          `[bridge] Synced ${newObs.length} obs from session ${session.id}`,
        );
      } catch (err) {
        console.warn(
          `[bridge] Failed to sync session ${session.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    state.lastSyncedAt = new Date().toISOString();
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

  // Continuous sync loop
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

  // Initial sync
  await tick();

  // Schedule periodic syncs
  setInterval(tick, interval);
}

main().catch((err) => {
  console.error("[bridge] Fatal error:", err);
  process.exit(1);
});
