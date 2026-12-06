import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { AuditLogger, extractSafeArgKeys } from "../src/audit.ts";
import { HerdrApiError, type HerdrClient } from "../src/herdr-client.ts";
import { MailboxError, MailboxStore, validateChannelName } from "../src/mailbox.ts";
import {
  CLI_AGENTS_FIELD_GUIDE_MARKDOWN,
  getHerdrPrompt,
  HERDR_PROMPTS,
  HERDR_RESOURCES,
  HERDR_SERVER_INSTRUCTIONS,
  readHerdrResource,
} from "../src/mcp-resources.ts";
import { OwnershipRegistry } from "../src/ownership.ts";
import { createToolExecutor } from "../src/tools.ts";

describe("MailboxStore", () => {
  it("validates channel names and enforces channel & per-channel message limits", () => {
    assert.throws(() => validateChannelName("../bad"), MailboxError);
    assert.throws(() => validateChannelName("bad/chan"), MailboxError);
    assert.throws(() => validateChannelName(".."), MailboxError);
    assert.equal(validateChannelName("task-1.ok_2"), "task-1.ok_2");

    const store = new MailboxStore({ maxChannels: 2, maxMessagesPerChannel: 2 });
    const p1 = store.post("ch1", { step: 1 }, { sender: "w1:p1" });
    const p2 = store.post("ch1", { step: 2 });
    const p3 = store.post("ch1", { step: 3 });
    assert.equal(p1.seq, 1);
    assert.equal(p2.seq, 2);
    assert.equal(p3.seq, 3);

    const read1 = store.read("ch1", { since_seq: 0, limit: 10 });
    assert.equal(read1.messages.length, 2);
    assert.equal(read1.messages[0]?.seq, 2);
    assert.equal(read1.messages[1]?.seq, 3);
    assert.equal(read1.latest_seq, 3);

    const consumed = store.read("ch1", { since_seq: 0, limit: 1, consume: true });
    assert.equal(consumed.messages.length, 1);
    assert.equal(consumed.messages[0]?.seq, 2);
    assert.equal(consumed.has_more, true);

    const remaining = store.read("ch1");
    assert.equal(remaining.messages.length, 1);
    assert.equal(remaining.messages[0]?.seq, 3);

    store.post("ch2", { ok: true });
    assert.throws(() => store.post("ch3", { overflow: true }), (err: unknown) => {
      assert.ok(err instanceof MailboxError);
      assert.equal(err.code, "channel_limit");
      return true;
    });

    const cleared = store.clear("ch1");
    assert.equal(cleared.cleared, 1);
    assert.equal(store.read("ch1").messages.length, 0);
  });
});

describe("AuditLogger", () => {
  it("redacts sensitive arg keys, Bearer tokens, and writes JSONL when configured", () => {
    const safeKeys = extractSafeArgKeys({
      target: "wF:p3",
      text: "super secret prompt body",
      token: "tok-123",
      authorization: "Bearer secret",
      payload: { secret: 1 },
      submit_delay_ms: 150,
    });
    assert.deepEqual(safeKeys, ["target", "submit_delay_ms"]);

    const tmpFile = path.join(os.tmpdir(), `herdr-audit-test-${process.pid}-${Date.now()}.jsonl`);
    try {
      const logger = new AuditLogger({ bufferSize: 2, logPath: tmpFile });
      logger.record({
        kind: "tool",
        action: "herdr_smart_prompt",
        target: "Bearer supersecret123 token=abc",
        arg_keys: safeKeys,
        duration_ms: 12,
      });
      logger.record({ kind: "http", action: "mailbox.post", target: "ch1", status: 200 });
      logger.record({ kind: "security", action: "mcp.auth_denied", status: 401, error_code: "unauthorized" });

      const tail = logger.tail({ limit: 10 });
      assert.equal(tail.latest_seq, 3);
      assert.equal(tail.dropped_count, 1);
      assert.equal(tail.entries.length, 2);
      assert.equal(tail.file_enabled, true);

      const lines = fs.readFileSync(tmpFile, "utf8").trim().split("\n");
      assert.equal(lines.length, 3);
      const first = JSON.parse(lines[0]!) as { target: string; redacted: boolean };
      assert.equal(first.redacted, true);
      assert.doesNotMatch(first.target, /supersecret123/);
      assert.doesNotMatch(first.target, /token=abc/);
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // ignore
      }
    }
  });
});

describe("MCP Resources, Prompts & Built-in CLI Agent Field Guide", () => {
  it("exposes 5 resources, 2 prompts, and includes all 5 CLI agent operational tips", async () => {
    assert.equal(HERDR_RESOURCES.length, 5);
    assert.equal(HERDR_PROMPTS.length, 2);

    // Verify all 5 user operational tips appear in instructions & CLI agents field guide
    for (const text of [HERDR_SERVER_INSTRUCTIONS, CLI_AGENTS_FIELD_GUIDE_MARKDOWN]) {
      assert.match(text, /herdr_pane_send_text/i);
      assert.match(text, /Enter/i);
      assert.match(text, /Enter to select/);
      assert.match(text, /Do you want to proceed/);
      assert.match(text, /\/model/);
      assert.match(text, /ctrl\+s/i);
      assert.match(text, /esc/i);
    }

    const fakeClient = {
      request: async (method: string) => {
        if (method === "agent.list") {
          return {
            agents: [
              { pane_id: "w1:p1", name: "a1", agent: "codex", agent_status: "idle", workspace_id: "w1", revision: 2, focused: true },
              { pane_id: "w2:p1", agent: "codebuddy", agent_status: "working", workspace_id: "w2", revision: 9, focused: false },
            ],
          };
        }
        return {};
      },
    } as unknown as HerdrClient;

    const mailbox = new MailboxStore();
    mailbox.post("cb-1", { done: true });
    const ownership = new OwnershipRegistry();
    ownership.trackCreated({ pane_id: "w9:p1" });

    const guideRes = await readHerdrResource("herdr://guide/cli-agents", {
      client: fakeClient,
      mailbox,
      ownership,
    });
    assert.equal(guideRes?.contents[0]?.mimeType, "text/markdown");
    assert.match(guideRes?.contents[0]?.text ?? "", /Kimi Code/);

    const digestRes = await readHerdrResource("herdr://agents/digest", {
      client: fakeClient,
      mailbox,
      ownership,
    });
    const digestJson = JSON.parse(digestRes?.contents[0]?.text ?? "{}") as { total: number };
    assert.equal(digestJson.total, 2);

    const channelsRes = await readHerdrResource("herdr://mailbox/channels", {
      client: fakeClient,
      mailbox,
      ownership,
    });
    const channelsJson = JSON.parse(channelsRes?.contents[0]?.text ?? "{}") as {
      channels: Array<{ channel: string }>;
    };
    assert.equal(channelsJson.channels[0]?.channel, "cb-1");

    const promptRes = getHerdrPrompt(
      "herdr_delegate_with_callback",
      { target: "wF:p3", task: "Run npm test", callback_channel: "cb-1" },
      "http://127.0.0.1:8787",
    );
    assert.ok(promptRes);
    assert.match(promptRes.messages[0]!.content.text, /http:\/\/127\.0\.0\.1:8787\/mailbox\/cb-1/);
  });
});

describe("v0.3.0 Orchestration & Mailbox Tools", () => {
  it("supports mailbox tools, agents_digest, spawn_worker (with ownership), fanout_prompt isolation, and audit_tail", async () => {
    const calls: string[] = [];
    const fakeClient = {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push(method);
        if (method === "agent.list") {
          return {
            agents: [
              { pane_id: "w1:p1", name: "alpha", agent: "codex", agent_status: "idle", workspace_id: "w1", revision: 1, focused: false },
              { pane_id: "w2:p2", agent: "codebuddy", agent_status: "working", workspace_id: "w2", revision: 4, focused: true },
            ],
          };
        }
        if (method === "tab.create") {
          return {
            tab: { tab_id: "w2:t9", workspace_id: "w2" },
            root_pane: { pane_id: "w2:p9", workspace_id: "w2", tab_id: "w2:t9" },
          };
        }
        if (method === "agent.get") {
          if (params.target === "bad-target") {
            throw new HerdrApiError("not_found", "no such agent", "req-bad");
          }
          if (params.target === "blocked-pane") {
            return { agent: { pane_id: "w3:p1", agent_status: "blocked" } };
          }
          return { agent: { pane_id: "w1:p1", name: "alpha", agent_status: "idle" } };
        }
        if (method === "pane.get") {
          throw new HerdrApiError("not_found", "no such pane", "req-bad-pane");
        }
        if (method === "pane.read") {
          return { read: { pane_id: "w3:p1", revision: 2, text: "Do you want to proceed?" } };
        }
        return { type: "ok" };
      },
    } as unknown as HerdrClient;

    const ownership = new OwnershipRegistry();
    const mailbox = new MailboxStore();
    const audit = new AuditLogger();
    audit.record({ kind: "tool", action: "herdr_ping", duration_ms: 1 });

    const exec = createToolExecutor({
      client: fakeClient,
      maxWaitMs: 60_000,
      ownership,
      mailbox,
      audit,
    });

    // Mailbox tools
    const postRes = await exec("herdr_mailbox_post", { channel: "run-1", payload: { ok: true } });
    assert.equal(postRes.isError, false);
    const readRes = await exec("herdr_mailbox_read", { channel: "run-1" });
    assert.equal((readRes.structuredContent?.messages as unknown[]).length, 1);
    const clearRes = await exec("herdr_mailbox_clear", { channel: "run-1" });
    assert.equal(clearRes.structuredContent?.cleared, 1);

    // Digest tool with filter
    const digestRes = await exec("herdr_agents_digest", { include_idle: false });
    assert.equal(digestRes.isError, false);
    assert.equal(digestRes.structuredContent?.total, 1);

    // Spawn worker in existing workspace with custom command + ownership tracking
    const spawnRes = await exec("herdr_spawn_worker", {
      workspace_id: "w2",
      label: "worker-cbc",
      command: "cbc",
    });
    assert.equal(spawnRes.isError, false);
    assert.equal(spawnRes.structuredContent?.topology, "tab");
    assert.equal(spawnRes.structuredContent?.launch_mode, "command");
    assert.equal(spawnRes.structuredContent?.pane_id, "w2:p9");
    assert.equal(ownership.canClose("tab", "w2:t9"), true);
    assert.equal(ownership.canClose("pane", "w2:p9"), true);
    assert.ok(calls.includes("pane.send_input"));

    // Fanout prompt isolates succeeded / blocked / failed
    const fanoutRes = await exec("herdr_fanout_prompt", {
      targets: ["alpha", "blocked-pane", "bad-target"],
      text: "check status",
      concurrency: 2,
    });
    assert.equal(fanoutRes.isError, false);
    assert.equal(fanoutRes.structuredContent?.total, 3);
    assert.equal(fanoutRes.structuredContent?.succeeded, 1);
    assert.equal(fanoutRes.structuredContent?.blocked, 1);
    assert.equal(fanoutRes.structuredContent?.failed, 1);

    // Audit tail
    const auditRes = await exec("herdr_audit_tail", { limit: 5 });
    assert.equal(auditRes.isError, false);
    assert.equal((auditRes.structuredContent?.entries as unknown[]).length, 1);
  });
});
