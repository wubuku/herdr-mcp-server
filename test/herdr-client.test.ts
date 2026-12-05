import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { loadConfig, resolveHerdrSocketPath } from "../src/config.ts";
import {
  HerdrApiError,
  HerdrClient,
  HerdrTransportError,
} from "../src/herdr-client.ts";

function tempSocketPath(name: string): string {
  return path.join(
    os.tmpdir(),
    `herdr-mcp-${name}-${process.pid}-${Math.random().toString(16).slice(2, 8)}.sock`,
  );
}

async function startMockHerdrSocket(
  handler: (req: { id: string; method: string; params: Record<string, unknown> }) => unknown,
): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const socketPath = tempSocketPath("client");
  const server = net.createServer((conn) => {
    let buf = "";
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      const req = JSON.parse(line) as {
        id: string;
        method: string;
        params: Record<string, unknown>;
      };
      const resp = handler(req);
      if (resp !== undefined) {
        conn.write(`${JSON.stringify(resp)}\n`);
      }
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

describe("config & socket path resolution", () => {
  it("resolves default, named session, XDG_CONFIG_HOME, and explicit HERDR_SOCKET_PATH", () => {
    assert.equal(
      resolveHerdrSocketPath({ XDG_CONFIG_HOME: "/tmp/xdg" }),
      path.join("/tmp/xdg", "herdr", "herdr.sock"),
    );
    assert.equal(
      resolveHerdrSocketPath({ XDG_CONFIG_HOME: "/tmp/xdg", HERDR_SESSION: "work" }),
      path.join("/tmp/xdg", "herdr", "sessions", "work", "herdr.sock"),
    );
    assert.equal(
      resolveHerdrSocketPath({
        XDG_CONFIG_HOME: "/tmp/xdg",
        HERDR_SESSION: "work",
        HERDR_SOCKET_PATH: "/tmp/override.sock",
      }),
      "/tmp/override.sock",
    );

    const cfg = loadConfig({
      HERDR_MCP_HOST: "127.0.0.1",
      HERDR_MCP_PORT: "9999",
      HERDR_MCP_TOKEN: "secret",
      HERDR_SOCKET_PATH: "/tmp/test.sock",
    });
    assert.equal(cfg.port, 9999);
    assert.equal(cfg.token, "secret");
    assert.equal(cfg.socketPath, "/tmp/test.sock");
  });
});

describe("HerdrClient over Unix Domain Socket", () => {
  it("sends ping and parses result", async () => {
    const mock = await startMockHerdrSocket((req) => ({
      id: req.id,
      result: { type: "pong", version: "0.9.3", protocol: 22 },
    }));
    try {
      const client = new HerdrClient({ socketPath: mock.socketPath });
      const res = await client.request("ping", {});
      assert.deepEqual(res, { type: "pong", version: "0.9.3", protocol: 22 });
    } finally {
      await mock.close();
    }
  });

  it("maps Herdr JSON error responses to HerdrApiError", async () => {
    const mock = await startMockHerdrSocket((req) => ({
      id: req.id,
      error: { code: "agent_blocked", message: "agent is waiting for approval" },
    }));
    try {
      const client = new HerdrClient({ socketPath: mock.socketPath });
      await assert.rejects(
        () => client.request("agent.prompt", { target: "reviewer", text: "hi" }),
        (err: unknown) => {
          assert(err instanceof HerdrApiError);
          assert.equal(err.code, "agent_blocked");
          assert.match(err.message, /approval/);
          return true;
        },
      );
    } finally {
      await mock.close();
    }
  });

  it("throws HerdrTransportError when socket does not exist", async () => {
    const client = new HerdrClient({ socketPath: tempSocketPath("missing") });
    await assert.rejects(
      () => client.request("ping", {}),
      (err: unknown) => err instanceof HerdrTransportError,
    );
  });

  it("polls agent.get until interactive_ready on startAgent", async () => {
    let getCalls = 0;
    const mock = await startMockHerdrSocket((req) => {
      if (req.method === "agent.start") {
        return {
          id: req.id,
          result: {
            type: "agent_started",
            argv: ["codex"],
            agent: {
              terminal_id: "term-1",
              name: "reviewer",
              agent: "codex",
              agent_status: "working",
              workspace_id: "w1",
              tab_id: "w1:t1",
              pane_id: "w1:p2",
              focused: false,
              launch_pending: true,
              interactive_ready: false,
              revision: 1,
            },
          },
        };
      }
      if (req.method === "agent.get") {
        getCalls += 1;
        return {
          id: req.id,
          result: {
            type: "agent_info",
            agent: {
              terminal_id: "term-1",
              name: "reviewer",
              agent: "codex",
              agent_status: getCalls >= 2 ? "idle" : "working",
              workspace_id: "w1",
              tab_id: "w1:t1",
              pane_id: "w1:p2",
              focused: false,
              launch_pending: getCalls < 2,
              interactive_ready: getCalls >= 2,
              revision: getCalls + 1,
            },
          },
        };
      }
      return { id: req.id, error: { code: "unexpected", message: req.method } };
    });

    try {
      const client = new HerdrClient({ socketPath: mock.socketPath });
      const res = await client.startAgent({
        name: "reviewer",
        kind: "codex",
        pane_id: "w1:p2",
        timeout_ms: 5000,
      });
      assert.equal(res.agent.agent_status, "idle");
      assert.equal(res.agent.interactive_ready, true);
      assert.ok(getCalls >= 2);
    } finally {
      await mock.close();
    }
  });

  it("fails immediately with agent_not_ready when started agent becomes blocked", async () => {
    const mock = await startMockHerdrSocket((req) => {
      if (req.method === "agent.start") {
        return {
          id: req.id,
          result: {
            type: "agent_started",
            argv: ["claude"],
            agent: {
              terminal_id: "term-2",
              name: "helper",
              agent: "claude",
              agent_status: "working",
              workspace_id: "w1",
              tab_id: "w1:t1",
              pane_id: "w1:p3",
              focused: false,
              launch_pending: true,
              interactive_ready: false,
              revision: 1,
            },
          },
        };
      }
      return {
        id: req.id,
        result: {
          type: "agent_info",
          agent: {
            terminal_id: "term-2",
            name: "helper",
            agent: "claude",
            agent_status: "blocked",
            workspace_id: "w1",
            tab_id: "w1:t1",
            pane_id: "w1:p3",
            focused: false,
            launch_pending: true,
            interactive_ready: false,
            revision: 2,
          },
        },
      };
    });

    try {
      const client = new HerdrClient({ socketPath: mock.socketPath });
      await assert.rejects(
        () =>
          client.startAgent({
            name: "helper",
            kind: "claude",
            pane_id: "w1:p3",
            timeout_ms: 5000,
          }),
        (err: unknown) => err instanceof HerdrApiError && err.code === "agent_not_ready",
      );
    } finally {
      await mock.close();
    }
  });
});
