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

  const server = net.createServer((conn) => {
    let buf = "";
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      const req = JSON.parse(buf.slice(0, idx).trim()) as RecordedRequest;
      recorded.push(req);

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
        case "workspace.rename":
        case "tab.rename":
        case "pane.rename":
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
        case "pane.send_input":
        case "pane.send_text":
        case "pane.send_keys":
          response = { id: req.id, result: { type: "ok" } };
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
    close: async () => {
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
  it("handles healthcheck, MCP lifecycle, tools/list, and orchestration tool calls", async () => {
    const mock = await startMockHerdr();
    const running = await startMcpHttpServer({
      host: "127.0.0.1",
      port: 0,
      token: "test-token",
      socketPath: mock.socketPath,
      requestTimeoutMs: 5_000,
      maxWaitMs: 60_000,
    });

    const headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    };

    try {
      // 1. Healthcheck
      const healthRes = await fetch(`http://${running.host}:${running.port}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean; herdr: { protocol: number } };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.herdr.protocol, 22);

      // 2. Auth enforcement
      const unauthRes = await fetch(running.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      assert.equal(unauthRes.status, 401);

      // 3. Initialize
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
      const initBody = (await initRes.json()) as {
        result: { protocolVersion: string; serverInfo: { name: string } };
      };
      assert.equal(initBody.result.protocolVersion, "2025-03-26");
      assert.equal(initBody.result.serverInfo.name, "herdr-mcp-server");

      // 4. Notification returns 202 Accepted
      const notifRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.equal(notifRes.status, 202);

      // 5. tools/list exposes all orchestration tools and excludes destructive tools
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
      assert.equal(names.size, 28);
      assert.ok(names.has("herdr_workspace_create"));
      assert.ok(names.has("herdr_tab_create"));
      assert.ok(names.has("herdr_pane_split"));
      assert.ok(names.has("herdr_pane_send_text"));
      assert.ok(names.has("herdr_pane_send_keys"));
      assert.ok(names.has("herdr_session_snapshot"));
      assert.ok(names.has("herdr_pane_process_info"));
      assert.ok(names.has("herdr_notification_show"));
      assert.ok(names.has("herdr_agent_prompt"));
      assert.ok(names.has("herdr_agent_start"));
      assert.ok(!names.has("herdr_server_stop"));
      assert.ok(!names.has("herdr_pane_close"));
      assert.ok(!names.has("herdr_workspace_close"));
      for (const tool of listBody.result.tools) {
        assert.equal(
          tool.annotations?.destructiveHint,
          false,
          `${tool.name} should declare destructiveHint: false`,
        );
      }
      const pingTool = listBody.result.tools.find((t) => t.name === "herdr_ping");
      assert.equal(pingTool?.annotations?.readOnlyHint, true);

      // 6. herdr_pane_split forces focus=false by default
      const splitRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "herdr_pane_split",
            arguments: { target_pane_id: "w1:p1", direction: "right", cwd: "/tmp" },
          },
        }),
      });
      const splitBody = (await splitRes.json()) as {
        result: { isError: boolean; structuredContent: { pane: { pane_id: string } } };
      };
      assert.equal(splitBody.result.isError, false);
      assert.equal(splitBody.result.structuredContent.pane.pane_id, "w1:p2");
      const splitCall = mock.recorded.find((r) => r.method === "pane.split");
      assert.equal(splitCall?.params.focus, false);

      // 7. herdr_agent_prompt with wait=true clamps timeout to maxWaitMs
      const promptRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "herdr_agent_prompt",
            arguments: {
              target: "reviewer",
              text: "Check status",
              wait: true,
              timeout_ms: 999_999,
            },
          },
        }),
      });
      const promptBody = (await promptRes.json()) as { result: { isError: boolean } };
      assert.equal(promptBody.result.isError, false);
      const promptCall = mock.recorded.find((r) => r.method === "agent.prompt");
      assert.deepEqual(promptCall?.params.wait, { timeout_ms: 60_000 });

      // 8. herdr_agent_read defaults to recent_unwrapped + 120 lines
      const readRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "herdr_agent_read",
            arguments: { target: "reviewer" },
          },
        }),
      });
      const readBody = (await readRes.json()) as {
        result: { structuredContent: { read: { text: string } } };
      };
      assert.equal(readBody.result.structuredContent.read.text, "All tests passed.");
      const readCall = mock.recorded.find((r) => r.method === "agent.read");
      assert.equal(readCall?.params.source, "recent_unwrapped");
      assert.equal(readCall?.params.lines, 120);

      // 8b. herdr_pane_send_text with submit=true sends pane.send_text then pane.send_keys ['Enter']
      const sendTextRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "herdr_pane_send_text",
            arguments: {
              pane_id: "w1:p2",
              text: "Analyze the repo",
              submit: true,
              submit_delay_ms: 10,
            },
          },
        }),
      });
      const sendTextBody = (await sendTextRes.json()) as {
        result: { isError: boolean; structuredContent: { submitted: boolean } };
      };
      assert.equal(sendTextBody.result.isError, false);
      assert.equal(sendTextBody.result.structuredContent.submitted, true);
      const textIdx = mock.recorded.findIndex((r) => r.method === "pane.send_text");
      const keysIdx = mock.recorded.findIndex((r) => r.method === "pane.send_keys");
      assert.ok(textIdx >= 0 && keysIdx > textIdx);
      assert.deepEqual(mock.recorded[keysIdx]?.params, { pane_id: "w1:p2", keys: ["Enter"] });

      // 8c. herdr_pane_send_keys sends explicit keys directly
      const sendKeysRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "herdr_pane_send_keys",
            arguments: { pane_id: "w1:p2", keys: ["esc"] },
          },
        }),
      });
      const sendKeysBody = (await sendKeysRes.json()) as { result: { isError: boolean } };
      assert.equal(sendKeysBody.result.isError, false);

      // 8d. Full topology chain: workspace_create -> tab_create -> pane_split
      const wsCreateRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: {
            name: "herdr_workspace_create",
            arguments: { label: "demo-ws", cwd: "/tmp" },
          },
        }),
      });
      const wsCreateBody = (await wsCreateRes.json()) as {
        result: { isError: boolean; structuredContent: { workspace: { workspace_id: string } } };
      };
      assert.equal(wsCreateBody.result.isError, false);
      const createdWsId = wsCreateBody.result.structuredContent.workspace.workspace_id;
      assert.equal(createdWsId, "w9");
      assert.equal(mock.recorded.find((r) => r.method === "workspace.create")?.params.focus, false);

      const tabCreateRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "herdr_tab_create",
            arguments: { workspace_id: createdWsId, label: "cbc-tab", cwd: "/tmp" },
          },
        }),
      });
      const tabCreateBody = (await tabCreateRes.json()) as {
        result: { isError: boolean; structuredContent: { root_pane: { pane_id: string } } };
      };
      assert.equal(tabCreateBody.result.isError, false);
      const tabRootPaneId = tabCreateBody.result.structuredContent.root_pane.pane_id;
      assert.equal(tabRootPaneId, "w9:p2");
      assert.equal(mock.recorded.find((r) => r.method === "tab.create")?.params.focus, false);

      const splitNewTabRes = await fetch(running.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "herdr_pane_split",
            arguments: { target_pane_id: tabRootPaneId, direction: "right", cwd: "/tmp" },
          },
        }),
      });
      const splitNewTabBody = (await splitNewTabRes.json()) as {
        result: { isError: boolean; structuredContent: { pane: { pane_id: string } } };
      };
      assert.equal(splitNewTabBody.result.isError, false);
      assert.equal(splitNewTabBody.result.structuredContent.pane.pane_id, "w9:p3");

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
