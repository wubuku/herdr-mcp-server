import { loadConfig } from "./config.ts";
import { startMcpHttpServer } from "./mcp-server.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const running = await startMcpHttpServer(config);

  const authMode = config.token ? "bearer-or-query-token" : "disabled (local-only)";
  process.stderr.write(
    `[herdr-mcp-server] listening on ${running.url}\n` +
      `[herdr-mcp-server] healthcheck: http://${running.host}:${running.port}/health\n` +
      `[herdr-mcp-server] herdr socket: ${config.socketPath}\n` +
      `[herdr-mcp-server] auth: ${authMode}\n` +
      `[herdr-mcp-server] events: ${config.enableEvents ? `enabled (buffer=${config.eventBufferSize})` : "disabled"}\n` +
      `[herdr-mcp-server] close guard: ${config.allowUnownedClose ? "unowned-allowed" : "owned-only"}\n`,
  );

  const shutdown = async (signal: string) => {
    process.stderr.write(`[herdr-mcp-server] received ${signal}, shutting down...\n`);
    try {
      await running.close();
      process.exit(0);
    } catch (err) {
      process.stderr.write(
        `[herdr-mcp-server] shutdown error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  process.stderr.write(
    `[herdr-mcp-server] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
