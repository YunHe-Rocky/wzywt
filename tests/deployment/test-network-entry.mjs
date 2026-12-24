import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { releaseWebResources, trustedRequestHandler } from "../../scripts/runtime/web-application.mjs";
import { socketRequestIp, trustedProxyList, assertProxyConfiguration, verifiedRequestIp } from "../../src/lib/request-ip.ts";

test("shutdown stops admission and releases persistent Redis and Prisma clients", async () => {
  const order = [];
  await releaseWebResources({
    resourceGovernor: { stop: () => order.push("governor") },
    redis: { disconnect: () => order.push("redis") },
    prisma: { $disconnect: async () => { await Promise.resolve(); order.push("prisma"); } },
  });
  assert.deepEqual(order, ["governor", "redis", "prisma"]);
  await releaseWebResources({});
});

test("socket peer overrides forged forwarding headers and internal identity proof", async () => {
  const secret = randomBytes(32).toString("hex");
  process.env.WZYWT_IP_HEADER_SECRET = secret;
  const server = createServer(trustedRequestHandler((req, res) => {
    res.end(JSON.stringify({ ip: verifiedRequestIp(new Headers(req.headers)), xff: req.headers["x-forwarded-for"] || null }));
  }, { secret }));
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    const result = await fetch("http://127.0.0.1:" + server.address().port, { headers: {
      "x-real-ip": "203.0.113.88", "x-forwarded-for": "203.0.113.99", "x-wzywt-client-ip": "203.0.113.55", "x-wzywt-ip-proof": "a".repeat(64),
    } });
    assert.deepEqual(await result.json(), { ip: "127.0.0.1", xff: null });
    assert.equal(verifiedRequestIp(new Headers({ "x-wzywt-client-ip": "127.0.0.1", "x-wzywt-ip-proof": "a".repeat(64) })), null);
  } finally { await new Promise(done => server.close(done)); }
});

test("only explicitly trusted socket peers can supply a single proxy client IP", () => {
  const trusted = trustedProxyList("127.0.0.1/32,::1/128,172.20.0.1/32");
  assert.equal(socketRequestIp("::ffff:127.0.0.1", "198.51.100.10", trusted), "198.51.100.10");
  assert.equal(socketRequestIp("172.20.0.2", "198.51.100.10", trusted), "172.20.0.2");
  assert.equal(socketRequestIp("::1", "2001:db8::1", trusted), "2001:db8::1");
  assert.equal(socketRequestIp("127.0.0.1", undefined, trusted), "127.0.0.1", "local probes retain their own IP");
  assert.throws(() => socketRequestIp("127.0.0.1", "198.51.100.10, 203.0.113.9", trusted));
  for (const value of ["0.0.0.0/0", "127.0.0.1/33", "*", "proxy.example", "::1/129"]) assert.throws(() => trustedProxyList(value));
  assert.throws(() => assertProxyConfiguration({ DEPLOY_ENVIRONMENT: "production" }), /TRUSTED_PROXY_CIDRS/);
  assertProxyConfiguration({ DEPLOY_ENVIRONMENT: "local" });
  assertProxyConfiguration({ DEPLOY_ENVIRONMENT: "production", TRUSTED_PROXY_CIDRS: "127.0.0.1/32" });
});

test("six direct clients keep separate registration limits; a client cannot rotate its headers to reset its own limit", async () => {
  process.env.DATABASE_URL ||= "mysql://fixture:fixture@127.0.0.1:1/network_test";
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { prisma } = require("../../src/lib/db.ts");
  const { consumeRegistrationLimits, getRequestIp } = require("../../src/lib/auth-rate-limit.ts");
  const original = prisma.$transaction;
  const records = new Map();
  prisma.$transaction = async work => work({ authRateLimit: {
    findUnique: async ({ where }) => records.get(JSON.stringify(where.scope_keyHash)),
    upsert: async ({ where, create, update }) => {
      const key = JSON.stringify(where.scope_keyHash);
      records.set(key, records.has(key) ? { ...records.get(key), ...update } : create);
    },
  } });
  const secret = randomBytes(32).toString("hex");
  process.env.WZYWT_IP_HEADER_SECRET = secret;
  const entry = trustedRequestHandler(async (req, res) => {
    try { await consumeRegistrationLimits(getRequestIp(new Headers(req.headers))); res.end("ok"); }
    catch (error) { res.writeHead(error.name === "RateLimitError" ? 429 : 500); res.end("limited"); }
  }, { secret });
  const send = (peer, forged) => new Promise(done => {
    const response = { statusCode: 200, writeHead(code) { this.statusCode = code; }, end() { done(this.statusCode); } };
    entry({ socket: { remoteAddress: peer }, headers: { "x-real-ip": forged, "x-forwarded-for": forged } }, response);
  });
  try {
    for (let i = 1; i <= 6; i++) assert.equal(await send("192.168.1." + i, "203.0.113.1"), 200);
    for (let i = 0; i < 4; i++) assert.equal(await send("192.168.1.1", "203.0.113." + i), 200);
    assert.equal(await send("192.168.1.1", "203.0.113.200"), 429);
    assert.equal(await send("192.168.1.6", "203.0.113.1"), 200);
  } finally { prisma.$transaction = original; await prisma.$disconnect(); }
});

test("Next development env reload preserves the server-issued IP proof key", () => {
  const program = [
    'import { createRequire } from "node:module";',
    'import { initializeIpSecret } from "./scripts/runtime/web-application.mjs";',
    'import { ipProof, verifiedRequestIp } from "./src/lib/request-ip.ts";',
    'const env = createRequire(import.meta.url)("@next/env");',
    'env.loadEnvConfig(process.cwd(), true);',
    'const secret = initializeIpSecret(env);',
    'env.loadEnvConfig(process.cwd(), true, console, true);',
    'const headers = new Headers({"x-wzywt-client-ip":"127.0.0.1","x-wzywt-ip-proof":ipProof("127.0.0.1",secret)});',
    'if(verifiedRequestIp(headers)!=="127.0.0.1")throw new Error("IP proof lost on reload");',
  ].join("\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8", windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
});
