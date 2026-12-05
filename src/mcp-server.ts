import crypto from "node:crypto";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ServerConfig } from "./config.ts";
import { HerdrClient } from "./herdr-client.ts";
import { createToolExecutor, HERDR_TOOLS } from "./tools.ts";

const SERVER_NAME = "herdr-mcp-server";
const SERVER_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

interface JsonRpcError {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcError {
  const err: JsonRpcError = { jsonrpc: "2.0", id, error: { code, message } };
  if (data !== undefined) {
    err.error.data = data;
  }
  return err;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function constantTimeTokenMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function isAuthorized(req: IncomingMessage, expectedToken: string | null): boolean {
  if (!expectedToken) {
    return true;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const provided = authHeader.slice("Bearer ".length).trim();
  return constantTimeTokenMatch(expectedToken, provided);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeds maximum allowed size"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", reject);
  });
}

function negotiateProtocolVersion(params: unknown): string {
  if (params && typeof params === "object" && !Array.isArray(params)) {
    const requested = (params as Record<string, unknown>).protocolVersion;
    if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.has(requested)) {
      return requested;
    }
  }
  return DEFAULT_PROTOCOL_VERSION;
}

export interface RunningMcpServer {
  httpServer: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export function createMcpHttpServer(config: ServerConfig): http.Server {
  const client = new HerdrClient({
    socketPath: config.socketPath,
    defaultTimeoutMs: config.requestTimeoutMs,
  });
  const executeTool = createToolExecutor({
    client,
    maxWaitMs: config.maxWaitMs,
  });

  async function handleJsonRpcMessage(
    message: unknown,
  ): Promise<JsonRpcResponse | null> {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return jsonRpcError(null, -32600, "Invalid Request");
    }

    const req = message as Partial<JsonRpcRequest>;
    const hasId = Object.prototype.hasOwnProperty.call(req, "id");
    const id = hasId ? (req.id ?? null) : null;

    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return jsonRpcError(id, -32600, "Invalid Request: expected jsonrpc '2.0' and string method");
    }

    // Notifications (no id) must not receive a JSON-RPC response body.
    if (!hasId) {
      return null;
    }

    switch (req.method) {
      case "initialize": {
        const protocolVersion = negotiateProtocolVersion(req.params);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
          },
        };
      }

      case "ping": {
        return {
          jsonrpc: "2.0",
          id,
          result: {},
        };
      }

      case "tools/list": {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: HERDR_TOOLS,
          },
        };
      }

      case "tools/call": {
        if (!req.params || typeof req.params !== "object" || Array.isArray(req.params)) {
          return jsonRpcError(id, -32602, "Invalid params: expected object with 'name'");
        }
        const params = req.params as Record<string, unknown>;
        if (typeof params.name !== "string" || params.name.trim() === "") {
          return jsonRpcError(id, -32602, "Invalid params: 'name' must be a non-empty string");
        }
        const result = await executeTool(params.name, params.arguments);
        return {
          jsonrpc: "2.0",
          id,
          result,
        };
      }

      default:
        return jsonRpcError(id, -32601, `Method not found: ${req.method}`);
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (url.pathname === "/health" && req.method === "GET") {
      try {
        const pong = await client.request("ping", {}, 3_000);
        sendJson(res, 200, {
          ok: true,
          server: SERVER_NAME,
          version: SERVER_VERSION,
          socketPath: config.socketPath,
          herdr: pong,
        });
      } catch (err) {
        sendJson(res, 503, {
          ok: false,
          server: SERVER_NAME,
          version: SERVER_VERSION,
          socketPath: config.socketPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "Not Found. Use POST /mcp or GET /health." });
      return;
    }

    if (!isAuthorized(req, config.token)) {
      res.writeHead(401, {
        "Content-Type": "application/json; charset=utf-8",
        "WWW-Authenticate": 'Bearer realm="herdr-mcp-server"',
      });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET") {
      // Stateless Streamable HTTP server does not keep standalone SSE streams.
      res.writeHead(405, { Allow: "POST, DELETE" });
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST, DELETE" });
      res.end();
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readBody(req);
    } catch (err) {
      sendJson(
        res,
        413,
        jsonRpcError(null, -32600, err instanceof Error ? err.message : "Body read failed"),
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, jsonRpcError(null, -32700, "Parse error: invalid JSON"));
      return;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        sendJson(res, 400, jsonRpcError(null, -32600, "Invalid Request: empty batch"));
        return;
      }
      const responses = (await Promise.all(parsed.map((item) => handleJsonRpcMessage(item)))).filter(
        (item): item is JsonRpcResponse => item !== null,
      );
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, responses);
      return;
    }

    const response = await handleJsonRpcMessage(parsed);
    if (response === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    sendJson(res, 200, response);
  });
}

export async function startMcpHttpServer(config: ServerConfig): Promise<RunningMcpServer> {
  const httpServer = createMcpHttpServer(config);
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.port, config.host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const actualPort =
    address && typeof address === "object" ? address.port : config.port;

  return {
    httpServer,
    host: config.host,
    port: actualPort,
    url: `http://${config.host}:${actualPort}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
