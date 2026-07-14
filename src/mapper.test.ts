/**
 * Tests for the observation-to-EverOS-payload mapper.
 * Uses Node.js built-in test runner (node --test).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mapObservationToAddPayload,
  mapSummaryToAddPayload,
  formatObservationContent,
  formatSessionSummaryContent,
  resolveUserId,
  resolveAppId,
  resolveProjectId,
} from "./mapper.js";
import { AgentMemoryObservation, SessionSummary } from "./types.js";
import { SyncConfig, DEFAULT_CONFIG } from "./config.js";

const TEST_CONFIG: SyncConfig = {
  ...DEFAULT_CONFIG,
  userIdMapping: { "claude-code": "oao", cursor: "cursor-user" },
  appMapping: { "/home/user/projects/myapp": "myapp" },
  projectMapping: { "/home/user/projects/myapp": "backend-team" },
};

function makeObservation(
  overrides: Partial<AgentMemoryObservation> = {},
): AgentMemoryObservation {
  return {
    id: "obs-test-001",
    sessionId: "session-abc",
    timestamp: "2026-07-14T10:30:00.000Z",
    type: "edit",
    title: "Updated auth middleware",
    subtitle: "Refactored JWT validation",
    facts: ["Changed token expiry to 1h", "Added refresh token rotation"],
    narrative: "Refactored the JWT auth middleware to support refresh token rotation and configurable token expiry.",
    concepts: ["auth", "jwt", "security"],
    files: ["src/middleware/auth.ts", "test/auth.test.ts"],
    importance: 8,
    confidence: 0.9,
    agentId: "claude-code",
    project: "/home/user/projects/myapp",
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    sessionId: "session-abc",
    project: "/home/user/projects/myapp",
    createdAt: "2026-07-14T11:00:00.000Z",
    title: "Auth Refactoring Session",
    narrative: "Refactored authentication to use refresh tokens.",
    keyDecisions: ["Use jose over jsonwebtoken", "1h access token expiry"],
    filesModified: ["src/middleware/auth.ts", "test/auth.test.ts"],
    concepts: ["auth", "jwt"],
    observationCount: 34,
    ...overrides,
  };
}

describe("resolveUserId", () => {
  it("returns mapped user for known agent", () => {
    assert.equal(resolveUserId("claude-code", TEST_CONFIG), "oao");
  });

  it("returns mapped user for cursor", () => {
    assert.equal(resolveUserId("cursor", TEST_CONFIG), "cursor-user");
  });

  it('returns "default" for unknown agent', () => {
    assert.equal(resolveUserId("unknown-agent", TEST_CONFIG), "default");
  });

  it('returns "default" for undefined agent', () => {
    assert.equal(resolveUserId(undefined, TEST_CONFIG), "default");
  });
});

describe("resolveAppId", () => {
  it("returns mapped app for known project path", () => {
    assert.equal(
      resolveAppId("/home/user/projects/myapp", TEST_CONFIG),
      "myapp",
    );
  });

  it('returns "agentmemory" for unknown project', () => {
    assert.equal(resolveAppId("/other/project", TEST_CONFIG), "agentmemory");
  });
});

describe("resolveProjectId", () => {
  it("returns mapped project for known path", () => {
    assert.equal(
      resolveProjectId("/home/user/projects/myapp", TEST_CONFIG),
      "backend-team",
    );
  });

  it("extracts last path segment for unknown project", () => {
    assert.equal(resolveProjectId("/home/user/other-project", TEST_CONFIG), "other-project");
  });

  it('returns "default" for undefined path', () => {
    assert.equal(resolveProjectId(undefined, TEST_CONFIG), "default");
  });
});

describe("formatObservationContent", () => {
  it("includes title with icon", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("### 🔧 Updated auth middleware"));
  });

  it("includes subtitle", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("Refactored JWT validation"));
  });

  it("includes narrative", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("refresh token rotation"));
  });

  it("includes file references", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("src/middleware/auth.ts"));
  });

  it("includes concept tags", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("#auth"));
    assert.ok(result.includes("#jwt"));
  });

  it("includes importance and confidence", () => {
    const obs = makeObservation();
    const result = formatObservationContent(obs);
    assert.ok(result.includes("confidence: 0.90"));
    assert.ok(result.includes("importance: 8/10"));
  });

  it("uses facts when narrative is empty", () => {
    const obs = makeObservation({ narrative: "" });
    const result = formatObservationContent(obs);
    assert.ok(result.includes("Changed token expiry to 1h"));
  });
});

describe("formatSessionSummaryContent", () => {
  it("includes title and narrative", () => {
    const summary = makeSummary();
    const result = formatSessionSummaryContent(summary);
    assert.ok(result.includes("Auth Refactoring Session"));
    assert.ok(result.includes("refresh tokens"));
  });

  it("includes key decisions", () => {
    const summary = makeSummary();
    const result = formatSessionSummaryContent(summary);
    assert.ok(result.includes("Use jose over jsonwebtoken"));
  });

  it("includes files modified", () => {
    const summary = makeSummary();
    const result = formatSessionSummaryContent(summary);
    assert.ok(result.includes("src/middleware/auth.ts"));
  });

  it("includes observation count", () => {
    const summary = makeSummary();
    const result = formatSessionSummaryContent(summary);
    assert.ok(result.includes("34 observations"));
  });
});

describe("mapObservationToAddPayload", () => {
  it("maps sender_id from agentId", () => {
    const obs = makeObservation();
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.senderId, "claude-code");
  });

  it("maps role to assistant", () => {
    const obs = makeObservation();
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.role, "assistant");
  });

  it("maps app_id from project path mapping", () => {
    const obs = makeObservation();
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.appId, "myapp");
  });

  it("maps project_id from project path mapping", () => {
    const obs = makeObservation();
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.projectId, "backend-team");
  });

  it("uses sessionId as-is", () => {
    const obs = makeObservation({ sessionId: "custom-session-42" });
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.sessionId, "custom-session-42");
  });

  it("parses timestamp from ISO 8601", () => {
    const obs = makeObservation({ timestamp: "2026-07-14T10:30:00.000Z" });
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    assert.equal(payload.timestampMs, new Date("2026-07-14T10:30:00.000Z").getTime());
  });

  it("falls back to user_id mapping for sender when no agentId", () => {
    const obs = makeObservation({ agentId: undefined });
    const payload = mapObservationToAddPayload(obs, TEST_CONFIG);
    // Falls back to "default" since no agentId -> resolveUserId -> default
    assert.equal(payload.senderId, "default");
  });
});

describe("mapSummaryToAddPayload", () => {
  it("maps summary to payload with session title", () => {
    const summary = makeSummary();
    const payload = mapSummaryToAddPayload(summary, TEST_CONFIG);
    assert.equal(payload.sessionId, "session-abc");
    assert.equal(payload.role, "assistant");
    assert.ok(payload.content.includes("Auth Refactoring Session"));
  });
});
