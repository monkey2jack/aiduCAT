import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpencodeAdapter } from "../../../src/agent/opencode/adapter";
import type { AgentEvent } from "../../../src/agent/types";

describe.runIf(process.env.AIDUCAT_OPENCODE_LIVE === "1")("OpencodeAdapter Live Integration", () => {
  const adapter = new OpencodeAdapter({ binary: process.env.LARK_CHANNEL_OPENCODE_BIN || "opencode" });
  const model = process.env.AIDUCAT_OPENCODE_LIVE_MODEL;
  let cwd: string;

  beforeAll(async () => {
    if (!model?.trim()) throw new Error("Set AIDUCAT_OPENCODE_LIVE_MODEL to the model to test.");
    expect(await adapter.isAvailable()).toBe(true);
    cwd = await mkdtemp(join(tmpdir(), "aiducat-opencode-live-"));
  }, 20_000);

  afterAll(async () => {
    if (cwd) await rm(cwd, { recursive: true, force: true });
  });

  it("runs opencode headlessly and streams text and done events", async () => {
    const run = adapter.run({
      runId: "test-run-1",
      prompt: "respond with pong",
      cwd,
      model,
    });

    const receivedEvents: AgentEvent[] = [];
    for await (const evt of run.events) {
      receivedEvents.push(evt);
    }

    const textEvents = receivedEvents.filter((e) => e.type === "text");
    const doneEvents = receivedEvents.filter((e) => e.type === "done");
    const systemEvents = receivedEvents.filter((e) => e.type === "system");

    expect(systemEvents.length).toBeGreaterThanOrEqual(1);
    expect(textEvents.length).toBeGreaterThanOrEqual(1);
    expect(doneEvents.length).toBe(1);

    const fullText = textEvents.map((e) => e.delta).join("");
    expect(fullText.toLowerCase()).toContain("pong");
  }, 30000);

  it("continues conversation across turns using session id", async () => {
    // Turn 1: establish context
    const run1 = adapter.run({
      runId: "turn-1",
      prompt: "Remember this secret code: BANANA42. Just say OK.",
      cwd,
      model,
    });

    let sessionId: string | undefined;
    for await (const evt of run1.events) {
      if (evt.type === "system" && evt.sessionId) {
        sessionId = evt.sessionId;
      }
      if (evt.type === "done" && evt.sessionId) {
        sessionId = evt.sessionId;
      }
    }

    expect(sessionId).toBeDefined();
    expect(sessionId).toMatch(/^ses_/);

    // Turn 2: recall context with sessionId
    const run2 = adapter.run({
      runId: "turn-2",
      sessionId,
      prompt: "What was the secret code I gave you?",
      cwd,
      model,
    });

    const textEvents: string[] = [];
    for await (const evt of run2.events) {
      if (evt.type === "text") {
        textEvents.push(evt.delta);
      }
    }

    const recalled = textEvents.join("");
    expect(recalled).toContain("BANANA42");
  }, 45000);
});
