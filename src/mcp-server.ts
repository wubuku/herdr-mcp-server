import crypto from "node:crypto";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { AuditLogger, extractSafeArgKeys } from "./audit.ts";
import {
  resolveHerdrSocketPathForSession,
  type ServerConfig,
} from "./config.ts";
import { HerdrEventBuffer } from "./event-buffer.ts";
import { HerdrClient } from "./herdr-client.ts";
import { MailboxError, MailboxStore, validateChannelName } from "./mailbox.ts";
import {
  getHerdrPrompt,
  HERDR_PROMPTS,
  HERDR_RESOURCES,
  HERDR_SERVER_INSTRUCTIONS,
  readHerdrResource,
} from "./mcp-resources.ts";
import { OwnershipRegistry } from "./ownership.ts";
import { createToolExecutor, HERDR_TOOLS } from "./tools.ts";

const SERVER_NAME = "herdr-mcp-server";
const SERVER_VERSION = "0.3.0";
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
  mailbox: MailboxStore;
  audit: AuditLogger;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export interface CreatedMcpServer {
  httpServer: http.Server;
  eventBuffer: HerdrEventBuffer;
  ownership: OwnershipRegistry;
  mailbox: MailboxStore;
  audit: AuditLogger;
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
  const mailbox = new MailboxStore({
    maxChannels: config.mailboxMaxChannels,
    maxMessagesPerChannel: config.mailboxMaxMessages,
  });
  const audit = new AuditLogger({
    bufferSize: config.auditBufferSize,
    logPath: config.auditLogPath,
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
    ctx: {
      client: HerdrClient;
      isDefaultSocket: boolean;
      serverBaseUrl: string;
      executeTool: (name: string, rawArgs: unknown) => Promise<{
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
        content: Array<{ type: "text"; text: string }>;
      }>;
    },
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
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
            instructions: HERDR_SERVER_INSTRUCTIONS,
          },
        };
      }

      case "ping": {
        return { jsonrpc: "2.0", id, result: {} };
      }

      case "tools/list": {
        return { jsonrpc: "2.0", id, result: { tools: HERDR_TOOLS } };
      }

      case "tools/call": {
        if (!req.params || typeof req.params !== "object" || Array.isArray(req.params)) {
          return jsonRpcError(id, -32602, "Invalid params: expected object with 'name'");
        }
        const params = req.params as Record<string, unknown>;
        if (typeof params.name !== "string" || params.name.trim() === "") {
          return jsonRpcError(id, -32602, "Invalid params: 'name' must be a non-empty string");
        }
        const t0 = Date.now();
        const result = await ctx.executeTool(params.name, params.arguments);
        const errCode =
          result.isError &&
          result.structuredContent?.error &&
          typeof result.structuredContent.error === "object"
            ? String((result.structuredContent.error as Record<string, unknown>).code ?? "error")
            : undefined;
        audit.record({
          kind: "tool",
          action: params.name,
          arg_keys: extractSafeArgKeys(params.arguments),
          duration_ms: Date.now() - t0,
          ...(errCode ? { error_code: errCode } : {}),
        });
        return { jsonrpc: "2.0", id, result };
      }

      case "resources/list": {
        return { jsonrpc: "2.0", id, result: { resources: HERDR_RESOURCES } };
      }

      case "resources/read": {
        if (!req.params || typeof req.params !== "object" || Array.isArray(req.params)) {
          return jsonRpcError(id, -32602, "Invalid params: expected object with 'uri'");
        }
        const uri = (req.params as Record<string, unknown>).uri;
        if (typeof uri !== "string" || uri.trim() === "") {
          return jsonRpcError(id, -32602, "Invalid params: 'uri' must be a non-empty string");
        }
        try {
          const read = await readHerdrResource(uri, {
            client: ctx.client,
            eventBuffer: ctx.isDefaultSocket ? eventBuffer : undefined,
            mailbox,
            ownership,
          });
          if (!read) {
            return jsonRpcError(id, -32602, `Unknown resource URI: ${uri}`);
          }
          return { jsonrpc: "2.0", id, result: read };
        } catch (err) {
          return jsonRpcError(
            id,
            -32603,
            err instanceof Error ? err.message : "Failed to read resource",
          );
        }
      }

      case "prompts/list": {
        return { jsonrpc: "2.0", id, result: { prompts: HERDR_PROMPTS } };
      }

      case "prompts/get": {
        if (!req.params || typeof req.params !== "object" || Array.isArray(req.params)) {
          return jsonRpcError(id, -32602, "Invalid params: expected object with 'name'");
        }
        const params = req.params as Record<string, unknown>;
        const promptName = params.name;
        if (typeof promptName !== "string" || promptName.trim() === "") {
          return jsonRpcError(id, -32602, "Invalid params: 'name' must be a non-empty string");
        }
        const promptArgs =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : undefined;
        const prompt = getHerdrPrompt(promptName, promptArgs, ctx.serverBaseUrl);
        if (!prompt) {
          return jsonRpcError(
            id,
            -32602,
            `Unknown prompt or missing required arguments for '${promptName}'`,
          );
        }
        return { jsonrpc: "2.0", id, result: prompt };
      }

      default:
        return jsonRpcError(id, -32601, `Method not found: ${req.method}`);
    }
  }

  const httpServer = http.createServer(async (req, res) => {
    const reqStart = Date.now();
    const serverBaseUrl = `http://${req.headers.host ?? `${config.host}:${config.port}`}`;
    const url = new URL(req.url ?? "/", serverBaseUrl);

    const security = checkLoopbackSecurity(req, config);
    if (!security.ok) {
      audit.record({
        kind: "security",
        action: "loopback.denied",
        status: security.status,
        error_code: "forbidden_origin_or_host",
      });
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
          mailbox: { channels: mailbox.channels().length, max_channels: mailbox.maxChannels },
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

    // Bidirectional HTTP Mailbox endpoint: POST/GET /mailbox/:channel
    if (url.pathname.startsWith("/mailbox/")) {
      if (!isAuthorized(req, url, config.token)) {
        audit.record({
          kind: "security",
          action: "mailbox.auth_denied",
          status: 401,
          error_code: "unauthorized",
        });
        res.writeHead(401, {
          "Content-Type": "application/json; charset=utf-8",
          "WWW-Authenticate": 'Bearer realm="herdr-mcp-server"',
        });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      const rawSegment = url.pathname.slice("/mailbox/".length);
      let channel: string;
      try {
        channel = decodeURIComponent(rawSegment);
        validateChannelName(channel);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid channel";
        sendJson(res, 400, { error: { code: "invalid_channel", message: msg } });
        return;
      }

      if (req.method === "GET") {
        const sinceRaw = url.searchParams.get("since_seq");
        const limitRaw = url.searchParams.get("limit");
        const consumeRaw = url.searchParams.get("consume");

        let since_seq: number | undefined;
        let limit: number | undefined;
        let consume = false;

        if (sinceRaw !== null && sinceRaw !== "") {
          const n = Number.parseInt(sinceRaw, 10);
          if (!Number.isInteger(n) || n < 0 || String(n) !== sinceRaw) {
            sendJson(res, 400, {
              error: { code: "invalid_params", message: "since_seq must be a non-negative integer" },
            });
            return;
          }
          since_seq = n;
        }
        if (limitRaw !== null && limitRaw !== "") {
          const n = Number.parseInt(limitRaw, 10);
          if (!Number.isInteger(n) || n < 1 || n > 100 || String(n) !== limitRaw) {
            sendJson(res, 400, {
              error: { code: "invalid_params", message: "limit must be an integer between 1 and 100" },
            });
            return;
          }
          limit = n;
        }
        if (consumeRaw !== null && consumeRaw !== "") {
          if (consumeRaw === "true" || consumeRaw === "1") {
            consume = true;
          } else if (consumeRaw === "false" || consumeRaw === "0") {
            consume = false;
          } else {
            sendJson(res, 400, {
              error: { code: "invalid_params", message: "consume must be true or false" },
            });
            return;
          }
        }

        const result = mailbox.read(channel, { since_seq, limit, consume });
        audit.record({
          kind: "http",
          action: "mailbox.get",
          target: channel,
          status: 200,
          duration_ms: Date.now() - reqStart,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST") {
        let rawBody: string;
        try {
          rawBody = await readBody(req);
        } catch (err) {
          sendJson(res, 413, {
            error: { code: "body_too_large", message: err instanceof Error ? err.message : "Body read failed" },
          });
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, { error: { code: "invalid_payload", message: "Body must be valid JSON" } });
          return;
        }

        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("payload" in parsed)) {
          sendJson(res, 400, {
            error: { code: "invalid_payload", message: "Body must be a JSON object containing 'payload'" },
          });
          return;
        }

        const bodyObj = parsed as Record<string, unknown>;
        const meta =
          bodyObj.meta !== undefined && bodyObj.meta !== null
            ? typeof bodyObj.meta === "object" && !Array.isArray(bodyObj.meta)
              ? (bodyObj.meta as Record<string, unknown>)
              : null
            : undefined;
        if (meta === null) {
          sendJson(res, 400, {
            error: { code: "invalid_payload", message: "'meta' must be a JSON object if provided" },
          });
          return;
        }

        try {
          const posted = mailbox.post(channel, bodyObj.payload, meta);
          audit.record({
            kind: "http",
            action: "mailbox.post",
            target: channel,
            status: 200,
            duration_ms: Date.now() - reqStart,
          });
          sendJson(res, 200, posted);
        } catch (err) {
          const code = err instanceof MailboxError ? err.code : "mailbox_error";
          const status = code === "channel_limit" ? 429 : 400;
          audit.record({
            kind: "http",
            action: "mailbox.post",
            target: channel,
            status,
            error_code: code,
            duration_ms: Date.now() - reqStart,
          });
          sendJson(res, status, {
            error: { code, message: err instanceof Error ? err.message : String(err) },
          });
        }
        return;
      }

      res.writeHead(405, { Allow: "GET, POST" });
      res.end();
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "Not Found. Use POST /mcp, /mailbox/:channel, or GET /health." });
      return;
    }

    if (!isAuthorized(req, url, config.token)) {
      audit.record({
        kind: "security",
        action: "mcp.auth_denied",
        status: 401,
        error_code: "unauthorized",
      });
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
      mailbox,
      audit,
    });

    const rpcCtx = {
      client: requestClient,
      isDefaultSocket,
      serverBaseUrl,
      executeTool,
    };

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        sendJson(res, 400, jsonRpcError(null, -32600, "Invalid Request: empty batch"));
        return;
      }
      const responses = (
        await Promise.all(parsed.map((item) => handleJsonRpcMessage(item, rpcCtx)))
      ).filter((item): item is JsonRpcResponse => item !== null);
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, responses);
      return;
    }

    const response = await handleJsonRpcMessage(parsed, rpcCtx);
    if (response === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    sendJson(res, 200, response);
  });

  return { httpServer, eventBuffer, ownership, mailbox, audit };
}

export function createMcpHttpServer(config: ServerConfig): http.Server {
  return createMcpHttpServerWithRuntime(config).httpServer;
}

export async function startMcpHttpServer(config: ServerConfig): Promise<RunningMcpServer> {
  const { httpServer, eventBuffer, ownership, mailbox, audit } =
    createMcpHttpServerWithRuntime(config);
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
    mailbox,
    audit,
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
