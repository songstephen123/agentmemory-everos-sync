/**
 * EverOSSyncBridge — subscribes to agentmemory events and forwards
 * observations to EverOS for Markdown-backed persistent storage.
 *
 * Key design constraints:
 *   - Read-only consumer: does not modify the agentmemory observation pipeline
 *   - Graceful degradation: agentmemory continues normally if EverOS is down
 *   - Async batching: does not block the agent's main workflow
 *   - Config-driven: all mapping controlled via SyncConfig
 */

import { AgentMemoryObservation, SessionSummary } from "./types.js";
import { SyncConfig, resolveConfig } from "./config.js";
import { EverOSClient, EverOSUnavailableError } from "./client.js";
import {
  mapObservationToAddPayload,
  mapSummaryToAddPayload,
} from "./mapper.js";

export interface BridgeStats {
  observationsSynced: number;
  summariesSynced: number;
  batchesFlushed: number;
  failures: number;
  lastFlushTime: number | null;
  circuitOpen: boolean;
}

export type BridgeEventType = "observation" | "sessionEnd" | "error" | "flush";

export type BridgeEventHandler = (event: {
  type: BridgeEventType;
  sessionId?: string;
  observation?: AgentMemoryObservation;
  summary?: SessionSummary;
  error?: Error;
  count?: number;
}) => void;

export class EverOSSyncBridge {
  private config: SyncConfig;
  private client: EverOSClient;
  private buffer: AgentMemoryObservation[] = [];
  private summaries: SessionSummary[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private listeners: BridgeEventHandler[] = [];
  private _stats: BridgeStats = {
    observationsSynced: 0,
    summariesSynced: 0,
    batchesFlushed: 0,
    failures: 0,
    lastFlushTime: null,
    circuitOpen: false,
  };

  constructor(config: Partial<SyncConfig>) {
    this.config = resolveConfig(config);
    this.client = new EverOSClient({
      baseUrl: this.config.everosUrl,
      apiKey: this.config.everosApiKey,
      timeoutMs: this.config.timeoutMs,
      maxRetries: this.config.maxRetries,
      circuitBreakerThreshold: this.config.circuitBreakerThreshold,
      circuitBreakerRecoverySeconds: this.config.circuitBreakerRecoverySeconds,
    });
  }

  get stats(): Readonly<BridgeStats> {
    return this._stats;
  }

  /** Start the bridge. Begins the periodic flush timer if enabled. */
  start(): void {
    if (!this.config.enabled) {
      this.emit("error", undefined, undefined, new Error("Bridge is disabled"));
      return;
    }

    if (this.config.flushIntervalMs > 0) {
      this.flushTimer = setInterval(() => {
        this.flushBatch().catch((err) => {
          this.emit("error", undefined, undefined, err as Error);
        });
      }, this.config.flushIntervalMs);
    }
  }

  /** Stop the bridge. Flushes any remaining buffer items. */
  async stop(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flushBatch();
  }

  /** Subscribe to bridge events. Returns an unsubscribe function. */
  on(handler: BridgeEventHandler): () => void {
    this.listeners.push(handler);
    return () => {
      const idx = this.listeners.indexOf(handler);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  /**
   * Called when agentmemory captures a new observation.
   * Adds to the buffer; flushes if buffer exceeds batch size.
   */
  async onObservation(obs: AgentMemoryObservation): Promise<void> {
    if (!this.config.enabled) return;
    if (!this.config.syncTypes.includes(obs.type)) return;

    this.buffer.push(obs);

    if (this.buffer.length >= this.config.batchSize) {
      await this.flushBatch();
    }
  }

  /**
   * Called when an agent session ends.
   * Optionally syncs the session summary.
   */
  async onSessionEnd(sessionId: string, summary?: SessionSummary): Promise<void> {
    if (!this.config.enabled) return;

    // Flush remaining observations for this session first
    await this.flushBatch();

    if (summary) {
      this.summaries.push(summary);
      try {
        const payload = mapSummaryToAddPayload(summary, this.config);
        await this.client.addMemory(
          payload.sessionId,
          payload.senderId,
          payload.content,
          {
            role: payload.role,
            appId: payload.appId,
            projectId: payload.projectId,
            timestampMs: payload.timestampMs,
          },
        );
        await this.client.flushMemory(payload.sessionId, payload.appId, payload.projectId);
        this._stats.summariesSynced++;
      } catch (err) {
        this._stats.failures++;
        if (!(err instanceof EverOSUnavailableError)) {
          this.emit("error", sessionId, summary, err as Error);
        }
      }
    }
  }

  /** Flush all buffered observations to EverOS. */
  async flushBatch(): Promise<void> {
    const batch = this.buffer.splice(0);
    if (batch.length === 0) return;

    try {
      // Group observations by session for efficient batching
      const bySession = new Map<string, AgentMemoryObservation[]>();
      for (const obs of batch) {
        const existing = bySession.get(obs.sessionId);
        if (existing) {
          existing.push(obs);
        } else {
          bySession.set(obs.sessionId, [obs]);
        }
      }

      for (const [sessionId, observations] of bySession) {
        for (const obs of observations) {
          const payload = mapObservationToAddPayload(obs, this.config);

          await this.client.addMemory(
            payload.sessionId,
            payload.senderId,
            payload.content,
            {
              role: payload.role,
              appId: payload.appId,
              projectId: payload.projectId,
              timestampMs: payload.timestampMs,
            },
          );
        }

        // Flush each session after adding its observations
        await this.client
          .flushMemory(
            sessionId,
            this.resolveAppIdForSession(observations[0]),
            this.resolveProjectIdForSession(observations[0]),
          )
          .catch(() => {
            /* flush is best-effort */
          });
      }

      this._stats.observationsSynced += batch.length;
      this._stats.batchesFlushed++;
      this._stats.lastFlushTime = Date.now();
      this._stats.circuitOpen = false;

      this.emit("flush", undefined, undefined, undefined, batch.length);
    } catch (err) {
      // Re-buffer the batch so we don't lose data
      this.buffer.unshift(...batch);
      this._stats.failures++;

      if (err instanceof EverOSUnavailableError) {
        this._stats.circuitOpen = true;
      }

      this.emit("error", undefined, undefined, err as Error);
    }
  }

  private resolveAppIdForSession(obs: AgentMemoryObservation): string {
    if (obs.project && this.config.appMapping[obs.project]) {
      return this.config.appMapping[obs.project];
    }
    return "agentmemory";
  }

  private resolveProjectIdForSession(obs: AgentMemoryObservation): string {
    if (obs.project && this.config.projectMapping[obs.project]) {
      return this.config.projectMapping[obs.project];
    }
    if (obs.project) {
      const segments = obs.project.replace(/\/$/, "").split("/");
      return segments[segments.length - 1] || "default";
    }
    return "default";
  }

  private emit(
    type: BridgeEventType,
    sessionId?: string,
    summary?: SessionSummary,
    error?: Error,
    count?: number,
  ): void {
    const event = { type, sessionId, observation: undefined as AgentMemoryObservation | undefined, summary, error, count };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Swallow listener errors to avoid breaking the bridge
      }
    }
  }
}
