/**
 * HTTP client for the EverOS REST API (Node 18+ built-in fetch).
 * Includes retry with exponential backoff and circuit breaker.
 */

import {
  EverOSMemoryAddRequest,
  EverOSMemoryAddResponse,
  EverOSMemoryFlushRequest,
  EverOSMemoryFlushResponse,
  EverOSMemorySearchRequest,
  EverOSMemorySearchResponse,
  EverOSMemoryGetRequest,
  EverOSMemoryGetResponse,
  EverOSApiResponse,
} from "./types.js";

export class EverOSApiError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "EverOSApiError";
    this.statusCode = statusCode;
  }
}

export class EverOSUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EverOSUnavailableError";
  }
}

interface CircuitBreaker {
  failures: number;
  lastFailure: number;
  open: boolean;
}

export interface EverOSClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs: number;
  maxRetries: number;
  circuitBreakerThreshold: number;
  circuitBreakerRecoverySeconds: number;
}

export class EverOSClient {
  private options: EverOSClientOptions;
  private breaker: CircuitBreaker = { failures: 0, lastFailure: 0, open: false };

  constructor(options: Partial<EverOSClientOptions> & { baseUrl: string }) {
    this.options = {
      timeoutMs: 30000,
      maxRetries: 3,
      circuitBreakerThreshold: 5,
      circuitBreakerRecoverySeconds: 60,
      ...options,
    };
  }

  private get isCircuitOpen(): boolean {
    if (!this.breaker.open) return false;
    const elapsed = Date.now() - this.breaker.lastFailure;
    if (elapsed > this.options.circuitBreakerRecoverySeconds * 1000) {
      // Half-open: allow one attempt
      this.breaker.open = false;
      this.breaker.failures = 0;
      return false;
    }
    return true;
  }

  private recordFailure(): void {
    this.breaker.failures++;
    this.breaker.lastFailure = Date.now();
    if (this.breaker.failures >= this.options.circuitBreakerThreshold) {
      this.breaker.open = true;
    }
  }

  private recordSuccess(): void {
    this.breaker.failures = 0;
    this.breaker.open = false;
  }

  private authHeaders(): Record<string, string> {
    if (this.options.apiKey) {
      return { Authorization: `Bearer ${this.options.apiKey}` };
    }
    return {};
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (this.isCircuitOpen) {
      throw new EverOSUnavailableError("Circuit breaker is open");
    }

    let lastError: Error | undefined;
    const url = `${this.options.baseUrl.replace(/\/$/, "")}${path}`;

    for (let attempt = 0; attempt < this.options.maxRetries; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), this.options.timeoutMs);

        const init: RequestInit = {
          method,
          headers: {
            "Content-Type": "application/json",
            ...this.authHeaders(),
          },
          signal: controller.signal,
        };

        if (body !== undefined && method === "POST") {
          init.body = JSON.stringify(body);
        }

        const resp = await fetch(url, init);
        clearTimeout(timeoutId);

        if (resp.status >= 400 && resp.status < 500) {
          this.recordFailure();
          const text = await resp.text().catch(() => "");
          throw new EverOSApiError(
            `EverOS API error ${resp.status}: ${text.slice(0, 500)}`,
            resp.status,
          );
        }

        if (!resp.ok) {
          lastError = new Error(`HTTP ${resp.status}`);
          if (attempt < this.options.maxRetries - 1) {
            await this.sleep(attempt);
          }
          continue;
        }

        this.recordSuccess();
        return (await resp.json()) as T;
      } catch (err) {
        if (err instanceof EverOSApiError) throw err;
        if (err instanceof EverOSUnavailableError) throw err;
        // Check for AbortError (timeout)
        if (err instanceof DOMException && err.name === "AbortError") {
          lastError = new Error("Request timeout");
        } else {
          lastError = err instanceof Error ? err : new Error(String(err));
        }
        if (attempt < this.options.maxRetries - 1) {
          await this.sleep(attempt);
        }
      }
    }

    this.recordFailure();
    throw new EverOSUnavailableError(
      `EverOS unreachable after ${this.options.maxRetries} retries: ${lastError?.message}`,
    );
  }

  private sleep(attempt: number): Promise<void> {
    const delay = Math.min(2 ** attempt * 500, 5000);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  // --- Public API methods ---

  async healthCheck(): Promise<{ status: string }> {
    return this.request<{ status: string }>("GET", "/health");
  }

  async addMemory(
    sessionId: string,
    senderId: string,
    content: string,
    options?: {
      role?: "user" | "assistant" | "tool";
      appId?: string;
      projectId?: string;
      timestampMs?: number;
      senderName?: string;
      userId?: string;
    },
  ): Promise<EverOSApiResponse<EverOSMemoryAddResponse>> {
    const body: EverOSMemoryAddRequest = {
      session_id: sessionId,
      app_id: options?.appId ?? "default",
      project_id: options?.projectId ?? "default",
      messages: [
        {
          sender_id: senderId,
          sender_name: options?.senderName ?? null,
          role: options?.role ?? "assistant",
          timestamp: options?.timestampMs ?? Date.now(),
          content,
        },
      ],
    };
    return this.request<EverOSApiResponse<EverOSMemoryAddResponse>>(
      "POST",
      "/api/v1/memory/add",
      body,
    );
  }

  async addMemories(
    sessionId: string,
    messages: {
      senderId: string;
      senderName?: string | null;
      role: "user" | "assistant" | "tool";
      timestampMs: number;
      content: string;
    }[],
    options?: {
      appId?: string;
      projectId?: string;
    },
  ): Promise<EverOSApiResponse<EverOSMemoryAddResponse>> {
    const body: EverOSMemoryAddRequest = {
      session_id: sessionId,
      app_id: options?.appId ?? "default",
      project_id: options?.projectId ?? "default",
      messages: messages.map((m) => ({
        sender_id: m.senderId,
        sender_name: m.senderName ?? null,
        role: m.role,
        timestamp: m.timestampMs,
        content: m.content,
      })),
    };
    return this.request<EverOSApiResponse<EverOSMemoryAddResponse>>(
      "POST",
      "/api/v1/memory/add",
      body,
    );
  }

  async flushMemory(
    sessionId: string,
    appId = "default",
    projectId = "default",
  ): Promise<EverOSApiResponse<EverOSMemoryFlushResponse>> {
    const body: EverOSMemoryFlushRequest = {
      session_id: sessionId,
      app_id: appId,
      project_id: projectId,
    };
    return this.request<EverOSApiResponse<EverOSMemoryFlushResponse>>(
      "POST",
      "/api/v1/memory/flush",
      body,
    );
  }

  async searchMemory(
    query: string,
    options?: {
      userId?: string | null;
      agentId?: string | null;
      appId?: string;
      projectId?: string;
      method?: "keyword" | "vector" | "hybrid" | "agentic";
      topK?: number;
      includeProfile?: boolean;
    },
  ): Promise<EverOSApiResponse<EverOSMemorySearchResponse>> {
    const body: EverOSMemorySearchRequest = {
      query,
      app_id: options?.appId ?? "default",
      project_id: options?.projectId ?? "default",
      method: options?.method ?? "hybrid",
      top_k: options?.topK ?? 5,
      include_profile: options?.includeProfile ?? false,
    };
    if (options?.userId) body.user_id = options.userId;
    if (options?.agentId) body.agent_id = options.agentId;

    return this.request<EverOSApiResponse<EverOSMemorySearchResponse>>(
      "POST",
      "/api/v1/memory/search",
      body,
    );
  }

  async getMemories(
    options?: {
      userId?: string | null;
      agentId?: string | null;
      appId?: string;
      projectId?: string;
      memoryType?: "episode" | "profile" | "agent_case" | "agent_skill";
      page?: number;
      pageSize?: number;
    },
  ): Promise<EverOSApiResponse<EverOSMemoryGetResponse>> {
    const body: EverOSMemoryGetRequest = {
      app_id: options?.appId ?? "default",
      project_id: options?.projectId ?? "default",
      memory_type: options?.memoryType ?? "episode",
      page: options?.page ?? 1,
      page_size: options?.pageSize ?? 20,
    };
    if (options?.userId) body.user_id = options.userId;
    if (options?.agentId) body.agent_id = options.agentId;

    return this.request<EverOSApiResponse<EverOSMemoryGetResponse>>(
      "POST",
      "/api/v1/memory/get",
      body,
    );
  }
}
