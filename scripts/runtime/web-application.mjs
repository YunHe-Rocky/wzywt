import { startYunaxis } from "../../src/lib/yunaxis-client.mjs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { socketRequestIp, trustedProxyList, ipProof, assertProxyConfiguration } from "../../src/lib/request-ip.ts";

// Route bundles share these process-wide clients. Close them only after
// draining HTTP and Next so in-flight uploads can finish their writes.
export async function releaseWebResources(runtime = globalThis) {
  runtime.resourceGovernor?.stop();
  runtime.redis?.disconnect();
  await runtime.prisma?.$disconnect();
}

export function trustedRequestHandler(handler, { proxies = "", secret } = {}) {
  if (!secret) throw new Error("IP proof secret is required");
  const trusted = trustedProxyList(proxies);
  return (request, response) => {
    try {
      const ip = socketRequestIp(request.socket.remoteAddress, request.headers["x-real-ip"], trusted);
      // Remove client-supplied identity before handing the request to Next.
      delete request.headers["x-forwarded-for"];
      delete request.headers.forwarded;
      request.headers["x-real-ip"] = ip;
      request.headers["x-wzywt-client-ip"] = ip;
      request.headers["x-wzywt-ip-proof"] = ipProof(ip, secret);
    } catch {
      response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("代理入口配置无效");
      return;
    }
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  };
}

export function initializeIpSecret(envLoader) {
  const secret = randomBytes(32).toString("hex");
  process.env.WZYWT_IP_HEADER_SECRET = secret;
  // Next dev resets process.env when env files change; keep the server-owned key.
  envLoader.updateInitialEnv({ WZYWT_IP_HEADER_SECRET: secret });
  return secret;
}

export async function startWeb(args = process.argv.slice(2)) {
  const dev = args.includes("--dev");
  process.env.NODE_ENV = dev ? "development" : "production";
  const require = createRequire(import.meta.url);
  const envLoader = require("@next/env");
  envLoader.loadEnvConfig(process.cwd(), dev);
  let hostname = process.env.HOST || "0.0.0.0", port = Number(process.env.PORT || 8001);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dev") continue;
    if (["--hostname", "-H", "--port", "-p"].includes(args[i]) && args[i + 1]) {
      if (["--port", "-p"].includes(args[i])) port = Number(args[++i]);
      else hostname = args[++i];
    } else throw new Error("Usage: node scripts/runtime/web-server.mjs [--dev] [--hostname HOST] [--port PORT]");
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535");
  const proxies = process.env.TRUSTED_PROXY_CIDRS || "";
  assertProxyConfiguration(process.env);
  // Never reuse a secret supplied by the caller or included in an env file.
  const secret = initializeIpSecret(envLoader);
  const next = require("next");
  let handler;
  const server = createServer((req, res) => handler(req, res));
  const app = next({ dev, hostname, port, httpServer: server });
  await app.prepare();
  handler = trustedRequestHandler(app.getRequestHandler(), { proxies, secret });
  // Next installs its own HMR upgrade handling when given httpServer.
  let disconnect;
  try {
    disconnect = await startYunaxis();
    await new Promise((resolveStart, reject) => {
      server.once("error", reject);
      server.listen(port, hostname, resolveStart);
    });
  } catch (error) {
    disconnect?.();
    await app.close();
    throw error;
  }
  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    disconnect();
    const deadline = setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 30_000);
    deadline.unref();
    await new Promise(done => server.close(done));
    await app.close();
    await releaseWebResources();
    clearTimeout(deadline);
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  console.log("[web] ready at " + hostname + ":" + port + (dev ? " (development)" : ""));
  return { server, app, shutdown };
}
