import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { startMcpHttpServer } from "../src/mcp-server.ts";

interface RecordedRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

async function startMockHerdr() {
  const socketPath = path.join(
    os.tmpdir(),
    `herdr-mcp-e2e-${process.pid}-${Math.random().toString(16).slice(2, 8)}.sock`,
  );
  const recorded: RecordedRequest[] = [];
  const subscribers: net.Socket[] = [];

  const server = net.createServer((conn) => {
    let buf = "";
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      const req = JSON.parse(buf.slice(0, idx).trim()) as RecordedRequest;
      recorded.push(req);

      if (req.method === "events.subscribe") {
        conn.write(`${JSON.stringify({ id: req.id, result: { type: "subscription_started" } })}\n`);
        subscribers.push(conn);
        return;
      }

      let response: unknown;
      switch (req.method) {
        case "ping":
          response = {
            id: req.id,
            result: { type: "pong", version: "0.9.3", protocol: 22 },
          };
          break;
        case "agent.list":
          response = {
            id: req.id,
            result: {
              type: "agent_list",
              agents: [
                {
                  terminal_id: "t1",
                  name: "reviewer",
                  agent: "codex",
                  agent_status: "idle",
                  workspace_id: "w1",
                  tab_id: "w1:t1",
                  pane_id: "w1:p1",
                  focused: true,
                  revision: 5,
                },
              ],
            },
          };
          break;
        case "workspace.create":
          response = {
            id: req.id,
            result: {
              type: "workspace_created",
              workspace: {
                workspace_id: "w9",
                number: 9,
                label: (req.params.label as string) ?? "new-ws",
                focused: Boolean(req.params.focus),
                pane_count: 1,
                tab_count: 1,
                active_tab_id: "w9:t1",
                agent_status: "unknown",
              },
              tab: {
                tab_id: "w9:t1",
                workspace_id: "w9",
                number: 1,
                label: "main",
                focused: false,
                pane_count: 1,
                agent_status: "unknown",
              },
              root_pane: {
                pane_id: "w9:p1",
                terminal_id: "t91",
                workspace_id: "w9",
                tab_id: "w9:t1",
                focused: false,
                agent_status: "unknown",
                revision: 1,
              },
            },
          };
          break;
        case "tab.create":
          response = {
            id: req.id,
            result: {
              type: "tab_created",
              tab: {
                tab_id: "w9:t2",
                workspace_id: (req.params.workspace_id as string) ?? "w9",
                number: 2,
                label: (req.params.label as string) ?? "tab-2",
                focused: Boolean(req.params.focus),
                pane_count: 1,
                agent_status: "unknown",
              },
              root_pane: {
                pane_id: "w9:p2",
                terminal_id: "t92",
                workspace_id: (req.params.workspace_id as string) ?? "w9",
                tab_id: "w9:t2",
                focused: false,
                agent_status: "unknown",
                revision: 1,
              },
            },
          };
          break;
        case "worktree.list":
          response = {
            id: req.id,
            result: {
              type: "worktree_list",
              source: {
                repo_key: "/tmp/repo/.git",
                repo_name: "repo",
                repo_root: "/tmp/repo",
                source_checkout_path: "/tmp/repo",
              },
              worktrees: [],
            },
          };
          break;
        case "worktree.create":
          response = {
            id: req.id,
            result: {
              type: "worktree_created",
              workspace: { workspace_id: "w10", label: "wt-feat" },
              tab: { tab_id: "w10:t1" },
              root_pane: { pane_id: "w10:p1" },
              worktree: { path: "/tmp/repo-feat", branch: "feat", label: "feat" },
            },
          };
          break;
        case "agent.explain":
          response = {
            id: req.id,
            result: { type: "agent_explain", explain: { agent: "codex", state: "idle" } },
          };
          break;
        case "workspace.rename":
        case "workspace.focus":
        case "workspace.close":
        case "tab.rename":
        case "tab.close":
        case "pane.rename":
        case "pane.focus":
        case "pane.close":
        case "pane.send_input":
        case "pane.send_text":
        case "pane.send_keys":
          response = { id: req.id, result: { type: "ok" } };
          break;
        case "pane.process_info":
          response = {
            id: req.id,
            result: {
              type: "pane_process_info",
              process_info: { pane_id: req.params.pane_id, shell_pid: 1234, foreground_processes: [] },
            },
          };
          break;
        case "session.snapshot":
          response = { id: req.id, result: { type: "session_snapshot", snapshot: { workspaces: [] } } };
          break;
        case "notification.show":
          response = { id: req.id, result: { type: "notification_show", shown: true, reason: "shown" } };
          break;
        case "pane.split":
          response = {
            id: req.id,
            result: {
              type: "pane_info",
              pane: {
                pane_id: req.params.target_pane_id === "w9:p2" ? "w9:p3" : "w1:p2",
                terminal_id: "t2",
                workspace_id: req.params.target_pane_id === "w9:p2" ? "w9" : "w1",
                tab_id: req.params.target_pane_id === "w9:p2" ? "w9:t2" : "w1:t1",
                focused: false,
                agent_status: "unknown",
                revision: 1,
              },
            },
          };
          break;
        case "agent.prompt":
          response = {
            id: req.id,
            result: {
              type: "agent_prompted",
              agent: {
                terminal_id: "t1",
                name: "reviewer",
                agent: "codex",
                agent_status: "done",
                workspace_id: "w1",
                tab_id: "w1:t1",
                pane_id: "w1:p1",
                focused: true,
                revision: 6,
              },
            },
          };
          break;
        case "agent.read":
          response = {
            id: req.id,
            result: {
              type: "pane_read",
              read: {
                pane_id: "w1:p1",
                workspace_id: "w1",
                tab_id: "w1:t1",
                source: "recent_unwrapped",
                format: "text",
                text: "All tests passed.",
                revision: 6,
                truncated: false,
              },
            },
          };
          break;
        default:
          response = {
            id: req.id,
            error: { code: "unhandled", message: `Unhandled mock method ${req.method}` },
          };
      }

      conn.write(`${JSON.stringify(response)}\n`);
      conn.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    socketPath,
    recorded,
    pushEvent: (evt: Record<string, unknown>) => {
      const line = `${JSON.stringify(evt)}\n`;
      for (const s of subscribers) {
        if (!s.destroyed) {
          s.write(line);
        }
      }
    },
    close: async () => {
      for (const s of subscribers) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // ignore
      }
    },
  };
}

describe("MCP Streamable HTTP server", () => {
  it("handles healthcheck, auth, origin guard, events, worktrees, ownership close, and orchestration calls", async () => {
    const mock = await startMockHerdr();
    const running = await startMcpHttpServer({
      host: "127.0.0.1",
      port: 0,
      token: "test-token",
      socketPath: mock.socketPath,
      requestTimeoutMs: 5_000,
      maxWaitMs: 60_000,
      allowUnownedClose: false,
      allowRemoteOrigin: false,
      enableEvents: true,
      eventBufferSize: 100,
      mailboxMaxChannels: 64,
      mailboxMaxMessages: 100,
      auditBufferSize: 200,
      auditLogPath: null,
    });

    const headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    };

    try {
      // Wait briefly for background event subscription handshake
      await new Promise((r) => setTimeout(r, 50));

      // 1. Healthcheck includes events + ownership summary
      const healthRes = await fetch(`http://${running.host}:${running.port}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as {
        ok: boolean;
        herdr: { protocol: number };
        events: { connected: boolean };
      };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.herdr.protocol, 22);
      assert.equal(healthJson.events.connected, true);

      // 2. Auth enforcement (Bearer & ?token=) + Origin CSRF protection
      const unauthRes = await fetch(running.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(unauthRes.status, 401);

      const queryAuthRes = await fetch(`${running.url}?token=test-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(queryAuthRes.status, 200);

      const csrfRes = await fetch(running.url, {
        method: "POST",
        headers: { ...headers, Origin: "https://evil.example.com" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(csrfRes.status, 403);

      // 3. Initialize & notification
      const initRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test-client", version: "1.0.0" },
          },
        }),
      });
      assert.equal(initRes.status, 200);
      const notifRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.equal(notifRes.status, 202);

      // 4. tools/list exposes all 39 tools with destructiveHint=false and excludes server_stop/worktree_remove
      const listRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listBody = (await listRes.json()) as {
        result: {
          tools: Array<{
            name: string;
            annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
          }>;
        };
      };
      const names = new Set(listBody.result.tools.map((t) => t.name));
      assert.equal(names.size, 46);
      assert.ok(names.has("herdr_mailbox_post"));
      assert.ok(names.has("herdr_agents_digest"));
      assert.ok(names.has("herdr_spawn_worker"));
      assert.ok(names.has("herdr_fanout_prompt"));
      assert.ok(names.has("herdr_audit_tail"));
      assert.ok(names.has("herdr_events_poll"));
      assert.ok(names.has("herdr_smart_prompt"));
      assert.ok(names.has("herdr_worktree_create"));
      assert.ok(names.has("herdr_pane_close"));
      assert.ok(!names.has("herdr_server_stop"));
      assert.ok(!names.has("herdr_worktree_remove"));
      for (const tool of listBody.result.tools) {
        assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} destructiveHint`);
      }

      // 5. Full topology chain + ownership-gated close
      // Closing an unowned pane is denied
      const deniedCloseRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "herdr_pane_close", arguments: { pane_id: "w1:p1" } },
        }),
      });
      const deniedCloseBody = (await deniedCloseRes.json()) as {
        result: { isError: boolean; structuredContent: { error: { code: string } } };
      };
      assert.equal(deniedCloseBody.result.isError, true);
      assert.equal(deniedCloseBody.result.structuredContent.error.code, "ownership_denied");

      // Create workspace -> tab -> split -> close all owned resources
      const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
        const res = await fetch(running.url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        return (await res.json()) as {
          result: { isError: boolean; structuredContent: Record<string, unknown> };
        };
      };

      const wsRes = await callTool(4, "herdr_workspace_create", { label: "demo", cwd: "/tmp" });
      assert.equal(wsRes.result.isError, false);
      const tabRes = await callTool(5, "herdr_tab_create", { workspace_id: "w9", label: "cbc" });
      assert.equal(tabRes.result.isError, false);
      const splitRes = await callTool(6, "herdr_pane_split", {
        target_pane_id: "w9:p2",
        direction: "right",
      });
      assert.equal(splitRes.result.isError, false);

      const closePaneRes = await callTool(7, "herdr_pane_close", { pane_id: "w9:p3" });
      assert.equal(closePaneRes.result.isError, false);
      const closeTabRes = await callTool(8, "herdr_tab_close", { tab_id: "w9:t2" });
      assert.equal(closeTabRes.result.isError, false);
      const closeWsRes = await callTool(9, "herdr_workspace_close", { workspace_id: "w9" });
      assert.equal(closeWsRes.result.isError, false);

      // 6. Worktree create tracks ownership & agent_explain works
      const wtRes = await callTool(10, "herdr_worktree_create", { branch: "feat" });
      assert.equal(wtRes.result.isError, false);
      const closeWtWs = await callTool(11, "herdr_workspace_close", { workspace_id: "w10" });
      assert.equal(closeWtWs.result.isError, false);

      const explainRes = await callTool(12, "herdr_agent_explain", { target: "reviewer" });
      assert.equal(explainRes.result.isError, false);

      // 7. Live event subscription -> herdr_events_poll
      mock.pushEvent({
        event: "pane.updated",
        data: { pane: { pane_id: "w1:p1", workspace_id: "w1", agent_status: "working" } },
      });
      mock.pushEvent({
        event: "pane.updated",
        data: { pane: { pane_id: "w1:p1", workspace_id: "w1", agent_status: "done" } },
      });
      await new Promise((r) => setTimeout(r, 50));

      const pollRes = await callTool(13, "herdr_events_poll", {
        types: ["agent.status_changed"],
      });
      assert.equal(pollRes.result.isError, false);
      const events = pollRes.result.structuredContent.events as Array<{
        event: string;
        data: { agent_status: string };
      }>;
      assert.equal(events.length, 1);
      assert.equal(events[0]?.event, "agent.status_changed");
      assert.equal(events[0]?.data.agent_status, "done");

      // 8. v0.3.0: Resources, Prompts, Bidirectional Mailbox HTTP + MCP, Audit Tail
      const resList = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 14, method: "resources/list" }),
      });
      const resListBody = (await resList.json()) as { result: { resources: Array<{ uri: string }> } };
      assert.equal(resListBody.result.resources.length, 5);

      const guideRead = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 15,
          method: "resources/read",
          params: { uri: "herdr://guide/cli-agents" },
        }),
      });
      const guideReadBody = (await guideRead.json()) as {
        result: { contents: Array<{ text: string }> };
      };
      assert.match(guideReadBody.result.contents[0]!.text, /Do you want to proceed/);

      const promptsList = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 16, method: "prompts/list" }),
      });
      const promptsListBody = (await promptsList.json()) as { result: { prompts: unknown[] } };
      assert.equal(promptsListBody.result.prompts.length, 2);

      const mbPost = await fetch(`http://${running.host}:${running.port}/mailbox/demo-ch`, {
        method: "POST",
        headers,
        body: JSON.stringify({ payload: { status: "done", count: 3 }, meta: { from: "worker" } }),
      });
      assert.equal(mbPost.status, 200);

      const mbReadTool = await callTool(17, "herdr_mailbox_read", { channel: "demo-ch" });
      assert.equal(mbReadTool.result.isError, false);
      assert.equal((mbReadTool.result.structuredContent.messages as unknown[]).length, 1);

      const auditTail = await callTool(18, "herdr_audit_tail", { limit: 20 });
      assert.equal(auditTail.result.isError, false);
      assert.ok((auditTail.result.structuredContent.entries as unknown[]).length >= 3);

      // 9. GET /mcp -> 405, DELETE /mcp -> 204
      const getRes = await fetch(running.url, { method: "GET", headers });
      assert.equal(getRes.status, 405);
      const delRes = await fetch(running.url, { method: "DELETE", headers });
      assert.equal(delRes.status, 204);
    } finally {
      await running.close();
      await mock.close();
    }
  });
});
