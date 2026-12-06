#!/usr/bin/env node
/**
 * Live HTTP end-to-end test against the real Herdr socket.
 *
 * Zero dependencies. Starts a temporary herdr-mcp-server child process on a
 * free loopback port, drives it exclusively through HTTP fetch, and cleans up
 * every temporary resource (and the child process) in a finally block.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = `e2e-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
const E2E_LABEL = `HERDR_E2E_${Date.now()}`;

interface HttpResult {
  status: number;
  text: string;
  json: any;
}

interface PostOptions {
  token?: string | null;
  path?: string;
  headers?: Record<string, string>;
}

interface ToolCall {
  result: any;
  data: Record<string, any>;
  isError: boolean;
}

interface CreatedIds {
  workspace_id?: string;
  tab_id?: string;
  pane_id?: string;
}

let base = "";
let child: ChildProcess | null = null;
let childStderr = "";
let rpcId = 0;
let passedChecks = 0;
const created: CreatedIds = {};
let foreignPaneId: string | undefined;

function log(message: string): void {
  console.log(message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passedChecks += 1;
  log(`  PASS  ${name}`);
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function authHeaders(
  token: string | null = TOKEN,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...extra,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function http(pathAndQuery: string, init: RequestInit): Promise<HttpResult> {
  const res = await fetch(`${base}${pathAndQuery}`, init);
  const text = await res.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, text, json };
}

async function post(body: unknown, opts: PostOptions = {}): Promise<HttpResult> {
  const token = opts.token === undefined ? TOKEN : opts.token;
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return http(opts.path ?? "/mcp", {
    method: "POST",
    headers: authHeaders(token, opts.headers),
    body: payload,
  });
}

async function rpc(
  method: string,
  params?: unknown,
  opts: PostOptions = {},
): Promise<HttpResult> {
  const body: Record<string, unknown> = {
    jsonrpc: "2.0",
    id: ++rpcId,
    method,
  };
  if (params !== undefined) {
    body.params = params;
  }
  return post(body, opts);
}

async function callToolRaw(
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCall> {
  const res = await rpc("tools/call", { name, arguments: args });
  assert.equal(
    res.status,
    200,
    `tools/call ${name} returned HTTP ${res.status}: ${res.text}`,
  );
  assert.ok(res.json?.result, `tools/call ${name} missing result: ${res.text}`);
  const result = res.json.result;
  return {
    result,
    data: (result.structuredContent ?? {}) as Record<string, any>,
    isError: Boolean(result.isError),
  };
}

async function tool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, any>> {
  const call = await callToolRaw(name, args);
  assert.ok(
    !call.isError,
    `tool ${name} failed: ${JSON.stringify(call.data)}`,
  );
  return call.data;
}

function collectIds(value: any, into: CreatedIds = {}): CreatedIds {
  if (!value || typeof value !== "object") {
    return into;
  }
  for (const key of ["workspace_id", "tab_id", "pane_id"] as const) {
    const candidate = value[key];
    if (!into[key] && typeof candidate === "string" && candidate.length > 0) {
      into[key] = candidate;
    }
  }
  for (const nested of Object.values(value)) {
    if (nested && typeof nested === "object") {
      collectIds(nested, into);
    }
  }
  return into;
}

async function waitForHealth(timeoutMs = 20_000): Promise<HttpResult> {
  const deadline = Date.now() + timeoutMs;
  let last: HttpResult | null = null;
  while (Date.now() < deadline) {
    if (!child || child.exitCode !== null) {
      throw new Error(`server exited before healthy (code ${child?.exitCode}): ${childStderr}`);
    }
    try {
      last = await http("/health", { method: "GET" });
      if (
        last.status === 200 &&
        last.json?.ok === true &&
        last.json?.events?.connected === true
      ) {
        return last;
      }
    } catch {
      // server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `server did not become healthy within ${timeoutMs}ms; last=${JSON.stringify(last)} stderr=${childStderr}`,
  );
}

function herdrSocketPath(): string {
  const explicit = process.env.HERDR_SOCKET_PATH?.trim();
  if (explicit) {
    return explicit;
  }
  const configDir = process.env.XDG_CONFIG_HOME?.trim()
    ? path.join(process.env.XDG_CONFIG_HOME.trim(), "herdr")
    : path.join(os.homedir(), ".config", "herdr");
  return path.join(configDir, "herdr.sock");
}

/** Direct socket fallback used only in cleanup if the HTTP layer is gone. */
function directHerdr(method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: herdrSocketPath() });
    const id = `e2e-cleanup:${method}`;
    let buffer = "";
    let settled = false;
    const finish = (err: Error | null, value?: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(
      () => finish(new Error(`direct ${method} timed out`)),
      5_000,
    );
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const idx = buffer.indexOf("\n");
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      try {
        const parsed = JSON.parse(line);
        if ("error" in parsed) {
          finish(new Error(`direct ${method} error: ${JSON.stringify(parsed.error)}`));
        } else {
          finish(null, parsed.result);
        }
      } catch (err) {
        finish(err as Error);
      }
    });
    socket.on("error", (err) => finish(err));
  });
}

async function stopChild(): Promise<void> {
  if (!child) return;
  const proc = child;
  child = null;
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (proc.exitCode === null && proc.signalCode === null) {
    proc.kill("SIGKILL");
  }
}

async function cleanup(): Promise<void> {
  log("\n[cleanup] reclaiming temporary resources");
  if (base) {
    const closers: Array<[string, Record<string, unknown>]> = [];
    if (created.pane_id) closers.push(["herdr_pane_close", { pane_id: created.pane_id }]);
    if (created.tab_id) closers.push(["herdr_tab_close", { tab_id: created.tab_id }]);
    if (created.workspace_id) {
      closers.push(["herdr_workspace_close", { workspace_id: created.workspace_id }]);
    }
    for (const [name, args] of closers) {
      try {
        const call = await callToolRaw(name, args);
        log(`  closed ${name}: isError=${call.isError}`);
      } catch (err) {
        log(`  WARN ${name} cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (created.workspace_id) {
    try {
      const list = await directHerdr("workspace.list", {});
      const stillThere = (list?.workspaces ?? []).some(
        (ws: any) => ws?.workspace_id === created.workspace_id,
      );
      if (stillThere) {
        await directHerdr("workspace.close", { workspace_id: created.workspace_id });
        log(`  direct workspace.close fallback succeeded for ${created.workspace_id}`);
      } else {
        log(`  workspace ${created.workspace_id} already gone`);
      }
    } catch (err) {
      log(`  WARN direct cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // No-residue gate: a failed run must not leave a HERDR_E2E window behind.
  try {
    const list = await directHerdr("workspace.list", {});
    const leaked = (list?.workspaces ?? []).filter((ws: any) =>
      String(ws?.label ?? "").startsWith(E2E_LABEL),
    );
    if (leaked.length > 0) {
      log(`  WARN residual HERDR_E2E workspaces: ${leaked.map((w: any) => w.workspace_id).join(",")}`);
      process.exitCode = 1;
    } else {
      log("  no residual HERDR_E2E workspaces");
    }
  } catch (err) {
    log(`  WARN residue check failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  await stopChild();
  log("[cleanup] temporary server stopped");
}

async function main(): Promise<void> {
  const port = await findFreePort();
  base = `http://127.0.0.1:${port}`;
  log(`[setup] temporary server on ${base}`);

  child = spawn(process.execPath, ["src/index.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HERDR_MCP_HOST: "127.0.0.1",
      HERDR_MCP_PORT: String(port),
      HERDR_MCP_TOKEN: TOKEN,
      HERDR_MCP_ENABLE_EVENTS: "1",
      HERDR_MCP_ALLOW_UNOWNED_CLOSE: "0",
      HERDR_MCP_ALLOW_REMOTE_ORIGIN: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    childStderr += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    childStderr += chunk.toString("utf8");
  });

  const health = await waitForHealth();
  log(
    `[setup] health: ok=${health.json.ok} events.connected=${health.json.events.connected} ` +
      `herdr=${health.json.herdr?.version}/protocol ${health.json.herdr?.protocol}`,
  );

  try {
    log("\n[1] HTTP transport / auth / security");

    await check("GET /health returns ok:true and events.connected:true", async () => {
      const res = await http("/health", { method: "GET" });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.ok, true, res.text);
      assert.equal(res.json.events.connected, true, res.text);
      assert.equal(res.json.herdr.protocol, 22, res.text);
    });

    await check("POST /mcp without token -> 401", async () => {
      const res = await post({ jsonrpc: "2.0", id: ++rpcId, method: "ping" }, { token: null });
      assert.equal(res.status, 401, res.text);
    });

    await check("POST /mcp with wrong token -> 401", async () => {
      const res = await post(
        { jsonrpc: "2.0", id: ++rpcId, method: "ping" },
        { token: "definitely-wrong" },
      );
      assert.equal(res.status, 401, res.text);
    });

    await check("Bearer token -> 200", async () => {
      const res = await rpc("ping");
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.id, rpcId);
    });

    await check("?token= query auth -> 200", async () => {
      const res = await post(
        { jsonrpc: "2.0", id: ++rpcId, method: "ping" },
        { token: null, path: `/mcp?token=${encodeURIComponent(TOKEN)}` },
      );
      assert.equal(res.status, 200, res.text);
    });

    await check("cross-site Origin -> 403", async () => {
      const res = await post(
        { jsonrpc: "2.0", id: ++rpcId, method: "ping" },
        { headers: { Origin: "https://evil.example" } },
      );
      assert.equal(res.status, 403, res.text);
    });

    await check("invalid JSON -> 400 (-32700)", async () => {
      const res = await post("{ this is not json", {});
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.error.code, -32700, res.text);
    });

    await check("invalid ?session=../escape -> 400 (-32602)", async () => {
      const res = await post(
        { jsonrpc: "2.0", id: ++rpcId, method: "ping" },
        { path: `/mcp?session=${encodeURIComponent("../escape")}` },
      );
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.error.code, -32602, res.text);
    });

    await check("GET /mcp -> 405", async () => {
      const res = await http("/mcp", { method: "GET", headers: authHeaders() });
      assert.equal(res.status, 405, res.text);
    });

    await check("DELETE /mcp -> 204", async () => {
      const res = await http("/mcp", { method: "DELETE", headers: authHeaders() });
      assert.equal(res.status, 204, res.text);
    });

    await check("notification (no id) -> 202", async () => {
      const res = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
      assert.equal(res.status, 202, res.text);
      assert.equal(res.text, "");
    });

    await check("JSON-RPC batch -> 200 with 2 responses", async () => {
      const res = await post([
        { jsonrpc: "2.0", id: ++rpcId, method: "ping" },
        {
          jsonrpc: "2.0",
          id: ++rpcId,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
        },
      ]);
      assert.equal(res.status, 200, res.text);
      assert.ok(Array.isArray(res.json), res.text);
      assert.equal(res.json.length, 2, res.text);
    });

    await check("unknown method -> -32601", async () => {
      const res = await rpc("no/such/method");
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.error.code, -32601, res.text);
    });

    let tools: any[] = [];
    await check("initialize + tools/list -> 39 safe tools", async () => {
      const init = await rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "e2e-live", version: "1.0" },
      });
      assert.equal(init.status, 200, init.text);
      assert.equal(init.json.result.serverInfo.name, "herdr-mcp-server", init.text);

      const listed = await rpc("tools/list");
      assert.equal(listed.status, 200, listed.text);
      tools = listed.json.result.tools;
      assert.equal(tools.length, 39, `expected 39 tools, got ${tools.length}`);
      for (const t of tools) {
        assert.equal(t.annotations?.destructiveHint, false, `destructive hint on ${t.name}`);
      }
      const names = new Set(tools.map((t) => t.name));
      assert.ok(!names.has("server_stop"), "server_stop must not be exposed");
      assert.ok(!names.has("worktree_remove"), "worktree_remove must not be exposed");
      log(`        tools=${tools.length} destructiveHint=false for all`);
    });

    log("\n[2] Real Herdr read-only discovery");

    await check("herdr_ping / herdr_session_snapshot", async () => {
      const ping = await tool("herdr_ping");
      assert.equal(ping.protocol, 22, JSON.stringify(ping));
      const snapshot = await tool("herdr_session_snapshot");
      assert.ok(snapshot.snapshot, JSON.stringify(snapshot).slice(0, 300));
    });

    await check("workspace / tab / pane / agent / worktree lists", async () => {
      const workspaces = await tool("herdr_workspace_list");
      const tabs = await tool("herdr_tab_list");
      const panes = await tool("herdr_pane_list");
      const agents = await tool("herdr_agent_list");
      const worktrees = await tool("herdr_worktree_list");
      assert.ok(Array.isArray(workspaces.workspaces), JSON.stringify(workspaces).slice(0, 300));
      assert.ok(Array.isArray(tabs.tabs), JSON.stringify(tabs).slice(0, 300));
      assert.ok(Array.isArray(panes.panes), JSON.stringify(panes).slice(0, 300));
      assert.ok(Array.isArray(agents.agents), JSON.stringify(agents).slice(0, 300));
      assert.ok(Array.isArray(worktrees.worktrees), JSON.stringify(worktrees).slice(0, 300));
      foreignPaneId = panes.panes[0]?.pane_id;
      assert.ok(foreignPaneId, "need at least one pre-existing pane for ownership test");
      assert.ok(agents.agents.length > 0, "need at least one live agent for agent_get/explain");
      log(
        `        workspaces=${workspaces.workspaces.length} tabs=${tabs.tabs.length} ` +
          `panes=${panes.panes.length} agents=${agents.agents.length} worktrees=${worktrees.worktrees.length}`,
      );
    });

    await check("herdr_agent_get / herdr_agent_explain on a live agent", async () => {
      const agents = await tool("herdr_agent_list");
      const known = new Set(["claude", "codex", "opencode", "pi", "kimi", "qwen"]);
      const candidates: any[] = [
        ...agents.agents.filter((a: any) => known.has(String(a.agent ?? "").toLowerCase())),
        ...agents.agents.filter((a: any) => a.agent_session),
        ...agents.agents,
      ];
      let explained: Record<string, any> | null = null;
      let usedTarget = "";
      for (const candidate of candidates) {
        const target = candidate.pane_id ?? candidate.name;
        if (!target) continue;
        const got = await callToolRaw("herdr_agent_get", { target });
        if (got.isError || !got.data.agent) continue;
        const attempt = await callToolRaw("herdr_agent_explain", { target });
        if (!attempt.isError) {
          explained = attempt.data;
          usedTarget = target;
          break;
        }
      }
      assert.ok(explained, "no live agent produced a successful agent.explain");
      assert.ok(Object.keys(explained).length > 0, JSON.stringify(explained).slice(0, 300));
      log(`        explained target=${usedTarget}`);
    });

    log("\n[3] Real PTY orchestration chain");

    let rootPaneId = "";
    let tabPaneId = "";
    let workPaneId = "";
    let revision = 0;

    await check("workspace_create(focus:false) -> workspace_rename", async () => {
      const made = await tool("herdr_workspace_create", {
        label: E2E_LABEL,
        cwd: ROOT,
        focus: false,
      });
      const ids = collectIds(made);
      created.workspace_id = ids.workspace_id;
      created.tab_id = ids.tab_id;
      created.pane_id = ids.pane_id;
      rootPaneId = ids.pane_id ?? "";
      assert.ok(created.workspace_id, JSON.stringify(made).slice(0, 500));
      assert.ok(rootPaneId, JSON.stringify(made).slice(0, 500));
      const renamed = await tool("herdr_workspace_rename", {
        workspace_id: created.workspace_id,
        label: `${E2E_LABEL}_RENAMED`,
      });
      assert.ok(renamed, "workspace_rename result missing");
      log(`        workspace=${created.workspace_id} rootPane=${rootPaneId}`);
    });

    await check("tab_create(focus:false) -> tab_rename", async () => {
      const made = await tool("herdr_tab_create", {
        workspace_id: created.workspace_id,
        label: `${E2E_LABEL}_TAB`,
        cwd: ROOT,
        focus: false,
      });
      const ids = collectIds(made);
      created.tab_id = ids.tab_id;
      tabPaneId = ids.pane_id ?? (made.root_pane as any)?.pane_id ?? "";
      assert.ok(created.tab_id, JSON.stringify(made).slice(0, 500));
      assert.ok(tabPaneId, JSON.stringify(made).slice(0, 500));
      const renamed = await tool("herdr_tab_rename", {
        tab_id: created.tab_id,
        label: `${E2E_LABEL}_TAB_RENAMED`,
      });
      assert.ok(renamed, "tab_rename result missing");
      log(`        tab=${created.tab_id} rootPane=${tabPaneId}`);
    });

    await check("pane_split(focus:false) -> pane_rename", async () => {
      const split = await tool("herdr_pane_split", {
        target_pane_id: tabPaneId,
        direction: "right",
        cwd: ROOT,
        focus: false,
      });
      const ids = collectIds(split);
      workPaneId = ids.pane_id ?? (split.pane as any)?.pane_id ?? "";
      assert.ok(workPaneId, JSON.stringify(split).slice(0, 500));
      created.pane_id = workPaneId;
      const renamed = await tool("herdr_pane_rename", {
        pane_id: workPaneId,
        label: `${E2E_LABEL}_PANE`,
      });
      assert.ok(renamed, "pane_rename result missing");
      log(`        workPane=${workPaneId}`);
    });

    await check("pane_get / pane_layout / pane_process_info", async () => {
      const got = await tool("herdr_pane_get", { pane_id: workPaneId });
      assert.ok(got.pane || got.pane_id, JSON.stringify(got).slice(0, 300));
      const layout = await tool("herdr_pane_layout", { pane_id: workPaneId });
      assert.ok(Object.keys(layout).length > 0, JSON.stringify(layout).slice(0, 300));
      const info = await tool("herdr_pane_process_info", { pane_id: workPaneId });
      assert.ok(Object.keys(info).length > 0, JSON.stringify(info).slice(0, 300));
    });

    await check("pane_run + pane_wait_output(HERDR_E2E_RUN_OK)", async () => {
      await tool("herdr_pane_run", {
        pane_id: workPaneId,
        command: "echo HERDR_E2E_RUN_OK",
      });
      // Let the shell actually execute before reading: the echoed command line
      // itself already contains the marker, so an immediate wait can match it.
      await sleep(600);
      const waited = await tool("herdr_pane_wait_output", {
        pane_id: workPaneId,
        pattern: "HERDR_E2E_RUN_OK",
        timeout_ms: 3_500,
      });
      assert.equal(waited.timed_out, false, JSON.stringify(waited).slice(0, 500));
    });

    await check("pane_read(tail_lines) + since_revision -> changed:false", async () => {
      const first = await tool("herdr_pane_read", {
        pane_id: workPaneId,
        tail_lines: 5,
      });
      revision = first.read?.revision ?? 0;
      assert.ok(Number.isInteger(revision) && revision >= 0, JSON.stringify(first).slice(0, 500));
      assert.ok((first.read?.text ?? "").includes("HERDR_E2E_RUN_OK"), JSON.stringify(first).slice(0, 500));
      const second = await tool("herdr_pane_read", {
        pane_id: workPaneId,
        since_revision: revision,
      });
      assert.equal(second.changed, false, JSON.stringify(second).slice(0, 500));
      log(`        revision=${revision} changed=${second.changed}`);
    });

    await check("pane_send_text(submit:true) + pane_wait_output", async () => {
      const sent = await tool("herdr_pane_send_text", {
        pane_id: workPaneId,
        text: "echo HERDR_E2E_SEND_OK",
        submit: true,
      });
      assert.equal(sent.submitted, true, JSON.stringify(sent).slice(0, 300));
      const waited = await tool("herdr_pane_wait_output", {
        pane_id: workPaneId,
        pattern: "HERDR_E2E_SEND_OK",
        timeout_ms: 3_500,
      });
      assert.equal(waited.timed_out, false, JSON.stringify(waited).slice(0, 500));
    });

    await check("pane_send_keys + short-timeout graceful degradation", async () => {
      await tool("herdr_pane_send_keys", {
        pane_id: workPaneId,
        keys: ["Enter"],
      });
      const waited = await tool("herdr_pane_wait_output", {
        pane_id: workPaneId,
        pattern: `HERDR_E2E_NEVER_MATCH_${Date.now()}`,
        timeout_ms: 500,
      });
      assert.equal(waited.timed_out, true, JSON.stringify(waited).slice(0, 500));
      assert.ok(waited.read, "graceful timeout should include latest read");
      log(`        timed_out=${waited.timed_out}`);
    });

    await check("events_poll captures real events for the new workspace", async () => {
      let events: any[] = [];
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const polled = await tool("herdr_events_poll", {
          workspace_id: created.workspace_id,
          limit: 200,
        });
        assert.equal(polled.connected, true, JSON.stringify(polled).slice(0, 300));
        events = polled.events ?? [];
        if (events.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.ok(events.length > 0, "no events captured for the created workspace");
      const serialized = JSON.stringify(events);
      assert.ok(
        serialized.includes(created.workspace_id ?? ""),
        `events do not mention ${created.workspace_id}: ${serialized.slice(0, 500)}`,
      );
      log(`        events=${events.length} first=${events[0]?.event}`);
    });

    await check("ownership: foreign pane close -> ownership_denied", async () => {
      const call = await callToolRaw("herdr_pane_close", { pane_id: foreignPaneId });
      assert.equal(call.isError, true, JSON.stringify(call.data).slice(0, 500));
      assert.equal(
        call.data.error?.code,
        "ownership_denied",
        JSON.stringify(call.data).slice(0, 500),
      );
      log(`        protected foreign pane ${foreignPaneId}`);
    });

    await check("ownership: close own pane -> tab -> workspace", async () => {
      const paneClose = await callToolRaw("herdr_pane_close", { pane_id: workPaneId });
      assert.equal(paneClose.isError, false, JSON.stringify(paneClose.data).slice(0, 500));
      const tabClose = await callToolRaw("herdr_tab_close", { tab_id: created.tab_id });
      assert.equal(tabClose.isError, false, JSON.stringify(tabClose.data).slice(0, 500));
      const wsClose = await callToolRaw("herdr_workspace_close", {
        workspace_id: created.workspace_id,
      });
      assert.equal(wsClose.isError, false, JSON.stringify(wsClose.data).slice(0, 500));
      created.pane_id = undefined;
      created.tab_id = undefined;
      created.workspace_id = undefined;
      log("        all three owned resources reclaimed");
    });

    log(`\nE2E PASS: ${passedChecks} checks`);
  } finally {
    await cleanup();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
  console.error(`\nE2E FAIL: ${message}`);
  process.exitCode = 1;
});
