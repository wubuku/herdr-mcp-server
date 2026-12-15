import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveHerdrSocketPathForSession } from "../src/config.ts";
import { HerdrEventBuffer } from "../src/event-buffer.ts";
import { HerdrApiError, type HerdrClient } from "../src/herdr-client.ts";
import { OwnershipRegistry } from "../src/ownership.ts";
import { createToolExecutor, HERDR_TOOLS } from "../src/tools.ts";

describe("OwnershipRegistry", () => {
  it("tracks created resources and blocks unowned close by default", () => {
    const reg = new OwnershipRegistry();
    assert.equal(reg.canClose("pane", "w1:p1"), false);
    assert.equal(reg.canClose("tab", "w1:t1"), false);
    assert.equal(reg.canClose("workspace", "w1"), false);

    reg.trackFromCreateResult({
      workspace: { workspace_id: "w9" },
      tab: { tab_id: "w9:t1" },
      root_pane: { pane_id: "w9:p1" },
    });
    assert.equal(reg.canClose("workspace", "w9"), true);
    assert.equal(reg.canClose("tab", "w9:t1"), true);
    assert.equal(reg.canClose("pane", "w9:p1"), true);

    reg.untrack("pane", "w9:p1");
    assert.equal(reg.canClose("pane", "w9:p1"), false);
  });

  it("allows unowned close when explicitly enabled", () => {
    const reg = new OwnershipRegistry({ allowUnownedClose: true });
    assert.equal(reg.canClose("pane", "w1:p1"), true);
    assert.equal(reg.canClose("workspace", "w1"), true);
  });
});

describe("HerdrEventBuffer", () => {
  it("synthesizes agent.status_changed from pane.updated transitions and supports filtering", () => {
    const buf = new HerdrEventBuffer({ socketPath: "/tmp/unused.sock", maxEvents: 3 });

    buf.ingestWireLine(JSON.stringify({ id: "sub1", result: { type: "subscription_started" } }));
    assert.equal(buf.status().connected, true);

    buf.ingestWireLine(
      JSON.stringify({
        event: "pane.updated",
        data: {
          pane: {
            pane_id: "w1:p1",
            workspace_id: "w1",
            tab_id: "w1:t1",
            agent: "codebuddy",
            agent_status: "working",
            revision: 1,
          },
        },
      }),
    );
    assert.equal(buf.poll().events.length, 0);

    buf.ingestWireLine(
      JSON.stringify({
        event: "pane.updated",
        data: {
          pane: {
            pane_id: "w1:p1",
            workspace_id: "w1",
            tab_id: "w1:t1",
            agent: "codebuddy",
            agent_status: "done",
            terminal_title_stripped: "Finished tests",
            revision: 2,
          },
        },
      }),
    );

    buf.ingestWireLine(
      JSON.stringify({
        event: "pane.exited",
        data: { pane_id: "w2:p5", workspace_id: "w2" },
      }),
    );

    const all = buf.poll();
    assert.equal(all.events.length, 2);
    assert.equal(all.events[0]?.event, "agent.status_changed");
    assert.equal(all.events[0]?.data.previous_status, "working");
    assert.equal(all.events[0]?.data.agent_status, "done");
    assert.equal(all.events[1]?.event, "pane.exited");
    assert.equal(all.latest_seq, 2);

    const filtered = buf.poll({
      since_seq: 0,
      types: ["agent.status_changed"],
      pane_id: "w1:p1",
    });
    assert.equal(filtered.events.length, 1);

    buf.ingestWireLine(JSON.stringify({ event: "pane.exited", data: { pane_id: "w3:p1", workspace_id: "w3" } }));
    buf.ingestWireLine(JSON.stringify({ event: "pane.exited", data: { pane_id: "w3:p2", workspace_id: "w3" } }));
    const afterOverflow = buf.poll();
    assert.equal(afterOverflow.events.length, 3);
    assert.equal(afterOverflow.dropped_count, 1);
  });
});

describe("Tools P0-P1 logic (smart_prompt, since_revision, tail_lines, short wait, ownership)", () => {
  it("exposes 46 tools all with destructiveHint=false", () => {
    assert.equal(HERDR_TOOLS.length, 46);
    for (const tool of HERDR_TOOLS) {
      assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must have destructiveHint=false`);
    }
  });

  it("herdr_smart_prompt handles blocked guard, named agent.prompt, and unnamed pane_send_text fallback", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let currentAgent: Record<string, unknown> = {
      pane_id: "wF:p3",
      agent_status: "blocked",
    };

    const fakeClient = {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "agent.get") return { type: "agent_info", agent: currentAgent };
        if (method === "pane.read") {
          return {
            type: "pane_read",
            read: { pane_id: "wF:p3", revision: 5, text: "line1\nAllow bash? [y/n]" },
          };
        }
        return { type: "ok" };
      },
    } as unknown as HerdrClient;

    const exec = createToolExecutor({ client: fakeClient, maxWaitMs: 60_000 });

    const blockedRes = await exec("herdr_smart_prompt", { target: "wF:p3", text: "run tests" });
    assert.equal(blockedRes.isError, true);
    assert.equal(blockedRes.structuredContent?.sent, false);
    assert.equal(blockedRes.structuredContent?.blocked, true);
    assert.match(String(blockedRes.structuredContent?.screen_tail), /Allow bash/);

    calls.length = 0;
    currentAgent = { pane_id: "wF:p3", agent_status: "idle" };
    const unnamedRes = await exec("herdr_smart_prompt", {
      target: "wF:p3",
      text: "run tests",
      submit_delay_ms: 5,
    });
    assert.equal(unnamedRes.isError, false);
    assert.equal(unnamedRes.structuredContent?.mode, "pane_send_text");
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.get", "pane.send_text", "pane.send_keys"],
    );

    calls.length = 0;
    currentAgent = { pane_id: "w1:p1", name: "reviewer", agent_status: "idle" };
    const namedRes = await exec("herdr_smart_prompt", {
      target: "reviewer",
      text: "review diff",
    });
    assert.equal(namedRes.isError, false);
    assert.equal(namedRes.structuredContent?.mode, "agent_prompt");
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.get", "agent.prompt"],
    );
  });

  it("herdr_smart_prompt uses a deterministic Codex paste boundary and defaults to 300ms", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let agentGetSucceeds = true;
    const fakeClient = {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "agent.get") {
          if (!agentGetSucceeds) throw new Error("not found");
          return { agent: { pane_id: "w9:p9", agent: "codex", agent_status: "idle" } };
        }
        if (method === "pane.get") {
          return { pane: { pane_id: "w9:p9", agent: "codex", agent_status: "idle" } };
        }
        return { type: "ok" };
      },
    } as unknown as HerdrClient;
    const exec = createToolExecutor({ client: fakeClient, maxWaitMs: 60_000 });

    const res = await exec("herdr_smart_prompt", { target: "w9:p9", text: "hello codex" });
    assert.equal(res.isError, false, JSON.stringify(res.structuredContent));
    assert.equal(res.structuredContent?.mode, "pane_send_input");
    assert.equal(res.structuredContent?.submit_method, "codex_paste_boundary");
    assert.equal(res.structuredContent?.submit_delay_ms, 300);
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.get", "pane.send_input"],
    );
    const sent = calls.find((c) => c.method === "pane.send_input");
    assert.equal(sent?.params.pane_id, "w9:p9");
    assert.equal(sent?.params.text, "hello codex");
    assert.deepEqual(sent?.params.keys, ["right", "Enter"]);

    // Same detection when agent.get fails and we resolve through pane.get.
    calls.length = 0;
    agentGetSucceeds = false;
    const res2 = await exec("herdr_smart_prompt", { target: "w9:p9", text: "second" });
    assert.equal(res2.structuredContent?.mode, "pane_send_input");
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.get", "pane.get", "pane.send_input"],
    );

    // Non-Codex keeps the two-step fallback with the new 300ms default.
    calls.length = 0;
    const fakeNonCodex = {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "agent.get") throw new Error("not found");
        if (method === "pane.get") {
          return { pane: { pane_id: "w8:p8", agent: "claude", agent_status: "idle" } };
        }
        return { type: "ok" };
      },
    } as unknown as HerdrClient;
    const execNonCodex = createToolExecutor({ client: fakeNonCodex, maxWaitMs: 60_000 });
    const res3 = await execNonCodex("herdr_smart_prompt", { target: "w8:p8", text: "plain" });
    assert.equal(res3.structuredContent?.mode, "pane_send_text");
    assert.equal(res3.structuredContent?.submit_method, "delayed_enter");
    assert.equal(res3.structuredContent?.submit_delay_ms, 300);
    assert.deepEqual(
      calls.map((c) => c.method),
      ["agent.get", "pane.get", "pane.send_text", "pane.send_keys"],
    );
  });

  it("supports since_revision and tail_lines on pane_read, and graceful timeout on agent_wait", async () => {
    const fakeClient = {
      request: async (method: string) => {
        if (method === "pane.read" || method === "agent.read") {
          return {
            type: "pane_read",
            read: {
              pane_id: "w1:p1",
              revision: 10,
              text: "line1\nline2\nline3\nline4",
            },
          };
        }
        if (method === "agent.wait") {
          throw new HerdrApiError("timeout", "wait timed out", "req-1");
        }
        if (method === "agent.get") {
          return {
            type: "agent_info",
            agent: { pane_id: "w1:p1", agent_status: "working" },
          };
        }
        return { type: "ok" };
      },
    } as unknown as HerdrClient;

    const exec = createToolExecutor({ client: fakeClient, maxWaitMs: 60_000 });

    const unchanged = await exec("herdr_pane_read", { pane_id: "w1:p1", since_revision: 10 });
    assert.equal(unchanged.structuredContent?.changed, false);
    assert.equal(unchanged.structuredContent?.read, undefined);

    const trimmed = await exec("herdr_pane_read", {
      pane_id: "w1:p1",
      since_revision: 9,
      tail_lines: 2,
    });
    assert.equal(trimmed.structuredContent?.changed, true);
    assert.equal(
      (trimmed.structuredContent?.read as { text: string }).text,
      "line3\nline4",
    );

    const waited = await exec("herdr_agent_wait", { target: "w1:p1", timeout_ms: 100 });
    assert.equal(waited.isError, false);
    assert.equal(waited.structuredContent?.timed_out, true);
    assert.equal(
      (waited.structuredContent?.agent as { agent_status: string }).agent_status,
      "working",
    );
  });

  it("rejects invalid session names in resolveHerdrSocketPathForSession", () => {
    assert.throws(() => resolveHerdrSocketPathForSession("../escape"), /Invalid Herdr session/);
    assert.throws(() => resolveHerdrSocketPathForSession("bad/name"), /Invalid Herdr session/);
  });
});
