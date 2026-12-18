// Optional contract test against the separately distributed SDK and its gRPC codec.
// The peer, token and project are test-only. No contact with the configured daemon.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startYunaxis } from "../../src/lib/yunaxis-client.mjs";
import { yunaxisBudget } from "../../src/lib/yunaxis-budget.mjs";

if (!process.argv[2]) throw Error("usage: node tests/integration/yunaxis-sdk.mjs SDK_PREFIX [--web]");
const web = process.argv.includes("--web");
const prefix = resolve(process.argv[2]);
const sdk = join(prefix, "node_modules/@yunaxis/sdk");
const { Runtime } = await import(pathToFileURL(join(sdk, "protocol.mjs")).href);
const grpc = createRequire(join(sdk, "client.mjs"))("@grpc/grpc-js");

async function until(predicate, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, "Timed out waiting for the SDK budget transition");
    await delay(25);
  }
}

const root = await mkdtemp(join(tmpdir(), "wzywt-sdk-"));
const socket = process.platform === "win32" ? "////./pipe/wzywt-axis-" + randomUUID() : join(root, "rpc.sock");
const tokenFile = join(root, "test.token");
const token = randomUUID();
const project = "arena-test";
const server = new grpc.Server();
let calls = 0, available = true, disconnect;
server.addService(Runtime.service, {
  budget(call, callback) {
    calls++;
    if (!available || call.request.project !== project || call.metadata.get("authorization")[0] !== "Bearer " + token) {
      callback({ code: grpc.status.PERMISSION_DENIED, message: "No budget available" });
      return;
    }
    callback(null, {
      level: "warm", foregroundScale: 0.5, backgroundConcurrency: 2, backgroundDelayMs: "32", reclaimIdle: false,
    });
  },
});

try {
  await writeFile(tokenFile, token + "\n", { flag: "wx", mode: 0o600 });
  await new Promise((done, fail) => server.bindAsync("unix:" + socket, grpc.ServerCredentials.createInsecure(),
    error => error ? fail(error) : done()));
  const config = {
    WZYWT_YUNAXIS_SDK_DIR: prefix, WZYWT_YUNAXIS_PROJECT: project,
    WZYWT_YUNAXIS_SOCKET: socket, WZYWT_YUNAXIS_TOKEN_FILE: tokenFile,
  };
  const origin = "http://127.0.0.1:18901";
  if (web) {
    // Exercise the actual bundled route while keeping storage and credentials
    // isolated. No database runs on the deliberately closed test port.
    Object.assign(process.env, config, {
      DATABASE_URL: "mysql://fixture:fixture@127.0.0.1:1/wzywt_test?connect_timeout=1",
      DEPLOY_ENVIRONMENT: "local", PUBLIC_ORIGIN: origin, APP_RELEASE_ID: "",
      MEDIA_STORAGE_DIR: join(root, "media"), AVATAR_DIR: join(root, "avatars"),
      SESSION_SECRET: randomUUID(), HEALTH_DETAILS_TOKEN: randomUUID(), REDIS_URL: "",
      REDIS_REQUIRED: "0", RESOURCE_GOVERNOR_ENABLED: "1", NEXT_TELEMETRY_DISABLED: "1",
    });
    const { startWeb } = await import("../../scripts/runtime/web-application.mjs");
    disconnect = (await startWeb(["--hostname", "127.0.0.1", "--port", "18901"])).shutdown;
  } else disconnect = await startYunaxis(config);
  async function snapshot() {
    const response = await fetch(origin + "/api/health", {
      headers: { "x-health-details-token": process.env.HEALTH_DETAILS_TOKEN },
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.checks.database, "failed");
    return body.metrics.runtime;
  }
  await until(() => yunaxisBudget() !== null, 8_000);
  assert.deepEqual(yunaxisBudget(), {
    level: "warm", foregroundScale: 0.5, backgroundConcurrency: 2, backgroundDelayMs: 32, reclaimIdle: false,
  });
  if (web) {
    const response = await fetch(origin + "/api/health");
    assert.equal("metrics" in await response.json(), false);
    const active = await snapshot();
    assert.deepEqual(active.yunaxis, yunaxisBudget());
    assert.ok(active.effectiveScale <= 0.5);
  }
  available = false;
  const successCount = calls;
  await until(() => calls > successCount, 3_000);
  assert.ok(yunaxisBudget(), "the previous budget must survive a transient failure");
  await until(() => yunaxisBudget() === null, 6_000);
  if (web) assert.equal((await snapshot()).yunaxis, null);
  available = true;
  await until(() => yunaxisBudget() !== null, 3_000);
  if (web) assert.deepEqual((await snapshot()).yunaxis, yunaxisBudget());
  await disconnect();
  assert.equal(yunaxisBudget(), null);
  console.log("PASS SDK authentication, Budget RPC, 64-bit delay decoding, expiry, recovery and shutdown");
} finally {
  await disconnect?.();
  server.forceShutdown();
  await unlink(tokenFile);
  if (process.platform !== "win32") await unlink(socket).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (web) for (const path of ["media", "avatars"]) await rmdir(join(root, path)).catch(error => { if (error.code !== "ENOENT") throw error; });
  await rmdir(root);
}
