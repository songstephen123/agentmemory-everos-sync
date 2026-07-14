# @agentmemory/everos-sync

Bidirectional sync bridge between [agentmemory](https://github.com/rohitg00/agentmemory) and [EverOS](https://github.com/EverMind-AI/EverOS).

**agentmemory** auto-captures your coding agent's every action (12 hooks, 20+ agent support).  
**EverOS** stores memories as portable, human-readable Markdown files.

This bridge connects them: observations flow from agentmemory → EverOS automatically, giving you the best of both worlds — zero-friction capture + Markdown-backed, Git-versionable storage.

## Architecture

```
Coding Agent (Claude Code, Cursor, Codex...)
    │  hooks
    ▼
agentmemory engine ──observations──▶ EverOSSyncBridge ──HTTP──▶ EverOS
    │                               (this package)              │
    │  BM25+Vector+Graph                                       │  Markdown + LanceDB
    │  (search stays here)                                     │  (durable storage)
```

## Install

```bash
npm install @agentmemory/everos-sync
```

Requires Node.js 18+ (uses built-in `fetch`).

## Prerequisites

- A running [agentmemory](https://github.com/rohitg00/agentmemory) server (`npx @agentmemory/agentmemory`)
- A running [EverOS](https://github.com/EverMind-AI/EverOS) server (`everos server start`)

## Quick Start

```typescript
import { EverOSSyncBridge } from "@agentmemory/everos-sync";

const bridge = new EverOSSyncBridge({
  enabled: true,
  everosUrl: "http://localhost:8000",
  userIdMapping: {
    "claude-code": "your-name",
    cursor: "your-name",
  },
  batchSize: 50,        // flush every 50 observations
  flushIntervalMs: 30000, // or every 30 seconds
});

// Subscribe to events
bridge.on((event) => {
  switch (event.type) {
    case "flush":
      console.log(`Synced ${event.count} observations to EverOS`);
      break;
    case "error":
      console.error("Sync error:", event.error?.message);
      break;
  }
});

bridge.start();

// Feed observations from agentmemory
await bridge.onObservation(observation);

// On session end
await bridge.onSessionEnd(sessionId, sessionSummary);

// On shutdown
await bridge.stop();
```

## Configuration

```typescript
interface SyncConfig {
  enabled: boolean;                    // Master toggle
  everosUrl: string;                   // Default: http://localhost:8000
  everosApiKey?: string;               // Bearer token for auth
  batchSize: number;                   // Default: 50
  flushIntervalMs: number;             // Default: 30000 (30s)
  syncTypes: ObservationType[];        // Which types to sync (default: all)
  userIdMapping: Record<string, string>;    // agentId → EverOS user_id
  appMapping: Record<string, string>;       // projectPath → app_id
  projectMapping: Record<string, string>;   // projectPath → project_id
  timeoutMs: number;                   // Default: 30000
  maxRetries: number;                  // Default: 3
  circuitBreakerThreshold: number;     // Default: 5
  circuitBreakerRecoverySeconds: number; // Default: 60
}
```

Config can also be loaded from JSON (`~/.agentmemory/everos-sync.json`) or environment variables (prefix `EVEROS_SYNC_`).

## How Data is Mapped

```
agentmemory Observation          EverOS Episode (Markdown)
─────────────────────────        ───────────────────────────────
obs.agentId               →      sender_id
"assistant"               →      role (hardcoded)
formatted Markdown block  →      content
obs.timestamp (ISO 8601)  →      timestamp_ms (unix epoch)
config.userIdMapping      →      user_id (for retrieval scoping)
config.appMapping         →      app_id
config.projectMapping     →      project_id
```

The formatted content includes: observation type icon, title, subtitle, narrative/facts, file paths, concept tags, and confidence/importance metadata — all as readable Markdown.

## Where Memories Land

```
~/.everos/
  agentmemory/                        # app_id
    my-project/                       # project_id
      users/
        oao/                          # user_id (from mapping)
          episodes/
            episode-2026-07-14.md      # daily log of observations
```

You can `cd ~/.everos && git init && git add .` to version-control your agent's entire memory.

## Graceful Degradation

If EverOS is unreachable:
- The buffer holds observations and retries on the next flush
- agentmemory continues operating normally (sync is a consumer, not a dependency)
- After 5 consecutive failures, the circuit breaker opens for 60 seconds
- Events are emitted for monitoring/logging

## Development

```bash
npm install
npm run build
npm test
```

## License

Apache 2.0 — same as both agentmemory and EverOS.
