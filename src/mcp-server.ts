import crypto from "node:crypto";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  resolveHerdrSocketPathForSession,
  type ServerConfig,
} from "./config.ts";
import { HerdrEventBuffer } from "./event-buffer.ts";
import { HerdrClient } from "./herdr-client.ts";
import { OwnershipRegistry } from "./ownership.ts";
import { createToolExecutor, HERDR_TOOLS } from "./tools.ts";

const SERVER_NAME = "herdr-mcp-server";
const SERVER_VERSION = "0.2.0";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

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

function isAuthorized(
  req: IncomingMessage,
  url: URL,
  expectedToken: string | null,
): boolean {
  if (!expectedToken) {
    return true;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice("Bearer ".length).trim();
    if (constantTimeTokenMatch(expectedToken, provided)) {
      return true;
    }
  }
  const queryToken = url.searchParams.get("token")?.trim();
  if (queryToken && constantTimeTokenMatch(expectedToken, queryToken)) {
    return true;
  }
  return false;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(normalized)) {
    return true;
  }
  // Strip port from hostname:port or [::1]:port
  if (normalized.startsWith("[")) {
    const endBracket = normalized.indexOf("]");
    if (endBracket !== -1) {
      return LOOPBACK_HOSTS.has(normalized.slice(0, endBracket + 1));
    }
    return false;
  }
  const colonIdx = normalized.lastIndexOf(":");
  const hostname = colonIdx === -1 ? normalized : normalized.slice(0, colonIdx);
  return LOOPBACK_HOSTS.has(hostname);
}

function checkLoopbackSecurity(
  req: IncomingMessage,
  config: ServerConfig,
): { ok: true } | { ok: false; status: number; reason: string } {
  if (config.allowRemoteOrigin || !isLoopbackHost(config.host)) {
    return { ok: true };
  }

  const hostHeader = req.headers.host;
  if (hostHeader && !isLoopbackHost(hostHeader)) {
    return {
      ok: false,
      status: 403,
      reason: `Forbidden Host header '${hostHeader}' on loopback server`,
    };
  }

  const originHeader = req.headers.origin;
  if (originHeader) {
    let originHost: string;
    try {
      originHost = new URL(originHeader).hostname;
    } catch {
      return {
        ok: false,
        status: 403,
        reason: `Forbidden malformed Origin header '${originHeader}'`,
      };
    }
    if (!isLoopbackHost(originHost)) {
      return {
        ok: false,
        status: 403,
        reason: `Forbidden cross-origin request from '${originHeader}'`,
      };
    }
  }

  return { ok: true };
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
  eventBuffer: HerdrEventBuffer;
  ownership: OwnershipRegistry;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export interface CreatedMcpServer {
  httpServer: http.Server;
  eventBuffer: HerdrEventBuffer;
  ownership: OwnershipRegistry;
}

export function createMcpHttpServerWithRuntime(config: ServerConfig): CreatedMcpServer {
  const defaultClient = new HerdrClient({
    socketPath: config.socketPath,
    defaultTimeoutMs: config.requestTimeoutMs,
  });
  const clientsBySocket = new Map<string, HerdrClient>([[config.socketPath, defaultClient]]);
  const ownership = new OwnershipRegistry({
    allowUnownedClose: config.allowUnownedClose,
  });
  const eventBuffer = new HerdrEventBuffer({
    socketPath: config.socketPath,
    maxEvents: config.eventBufferSize,
  });

  function resolveClientForRequest(url: URL): { client: HerdrClient; isDefault: boolean } {
    const sessionParam = url.searchParams.get("session")?.trim();
    if (!sessionParam) {
      return { client: defaultClient, isDefault: true };
    }
    const targetSocketPath = resolveHerdrSocketPathForSession(sessionParam);
    let client = clientsBySocket.get(targetSocketPath);
    if (!client) {
      client = new HerdrClient({
        socketPath: targetSocketPath,
        defaultTimeoutMs: config.requestTimeoutMs,
      });
      clientsBySocket.set(targetSocketPath, client);
    }
    return { client, isDefault: targetSocketPath === config.socketPath };
  }

  async function handleJsonRpcMessage(
    message: unknown,
    executeTool: (name: string, rawArgs: unknown) => Promise<unknown>,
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

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    const security = checkLoopbackSecurity(req, config);
    if (!security.ok) {
      sendJson(res, security.status, { error: security.reason });
      return;
    }

    if (url.pathname === "/health" && req.method === "GET") {
      try {
        const { client } = resolveClientForRequest(url);
        const pong = await client.request("ping", {}, 3_000);
        sendJson(res, 200, {
          ok: true,
          server: SERVER_NAME,
          version: SERVER_VERSION,
          socketPath: client.socketPath,
          herdr: pong,
          events: eventBuffer.status(),
          ownership: ownership.summary(),
        });
      } catch (err) {
        sendJson(res, 503, {
          ok: false,
          server: SERVER_NAME,
          version: SERVER_VERSION,
          socketPath: config.socketPath,
          events: eventBuffer.status(),
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "Not Found. Use POST /mcp or GET /health." });
      return;
    }

    if (!isAuthorized(req, url, config.token)) {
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

    let requestClient: HerdrClient;
    let isDefaultSocket: boolean;
    try {
      const resolved = resolveClientForRequest(url);
      requestClient = resolved.client;
      isDefaultSocket = resolved.isDefault;
    } catch (err) {
      sendJson(
        res,
        400,
        jsonRpcError(null, -32602, err instanceof Error ? err.message : "Invalid session parameter"),
      );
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

    const executeTool = createToolExecutor({
      client: requestClient,
      maxWaitMs: config.maxWaitMs,
      ownership,
      eventBuffer: isDefaultSocket ? eventBuffer : undefined,
    });

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        sendJson(res, 400, jsonRpcError(null, -32600, "Invalid Request: empty batch"));
        return;
      }
      const responses = (
        await Promise.all(parsed.map((item) => handleJsonRpcMessage(item, executeTool)))
      ).filter((item): item is JsonRpcResponse => item !== null);
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, responses);
      return;
    }

    const response = await handleJsonRpcMessage(parsed, executeTool);
    if (response === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    sendJson(res, 200, response);
  });

  return { httpServer, eventBuffer, ownership };
}

export function createMcpHttpServer(config: ServerConfig): http.Server {
  return createMcpHttpServerWithRuntime(config).httpServer;
}

export async function startMcpHttpServer(config: ServerConfig): Promise<RunningMcpServer> {
  const { httpServer, eventBuffer, ownership } = createMcpHttpServerWithRuntime(config);
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(config.port, config.host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  if (config.enableEvents) {
    eventBuffer.start();
  }

  const address = httpServer.address();
  const actualPort =
    address && typeof address === "object" ? address.port : config.port;

  return {
    httpServer,
    eventBuffer,
    ownership,
    host: config.host,
    port: actualPort,
    url: `http://${config.host}:${actualPort}/mcp`,
    close: async () => {
      eventBuffer.stop();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
